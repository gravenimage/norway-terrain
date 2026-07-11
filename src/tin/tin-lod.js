/**
 * @file SSE-driven quadtree traversal for TIN tiles, adapted from
 * src/client/terrain/terrain-lod.js. The desired-set computation, candidate
 * substitution (cached-ancestor fallback while loading), dedupe-cover selection,
 * tile-availability parsing, and LRU eviction ordering are all exported as pure
 * functions operating on plain data (bounds, distances, callbacks) — no THREE import
 * anywhere in this file, so it loads fine under plain `node --test`. The THREE-facing
 * controller at the bottom takes THREE as an injected parameter (matching
 * createTerrainLodRenderer's convention) rather than statically importing 'three', so
 * even that part never requires the 'three' package to be installed for tests to load
 * this module.
 */

import { tileBounds, tileKey } from '../client/terrain/tile-pyramid.js';

// ---------------------------------------------------------------------------
// Pure: tile availability index (tin/meta.json's `tiles` field)
// ---------------------------------------------------------------------------

/**
 * Builds a per-zoom Set of "x_y" keys from meta.json's `tiles` availability index, so
 * `hasTile` lookups are O(1) and the LOD traversal never requests a tile the offline
 * builder didn't produce (no 404 storms).
 */
export function parseAvailability(tilesIndex) {
  const byZ = new Map();
  for (const [zStr, list] of Object.entries(tilesIndex || {})) {
    byZ.set(Number(zStr), new Set(list));
  }
  return byZ;
}

/**
 * Gates traversal/fetching to tiles present in the availability index built by
 * parseAvailability.
 */
export function hasTile(availability, z, x, y) {
  const set = availability.get(z);
  return set ? set.has(`${x}_${y}`) : false;
}

// ---------------------------------------------------------------------------
// Pure: LRU eviction ordering (mirrors terrain/tile-cache.js's evictCache policy)
// ---------------------------------------------------------------------------

/**
 * Returns the keys to evict from a Map-like collection of `[key, { lastUsed }]` entries
 * so a cache stays at or under maxEntries, oldest-lastUsed first. Pure: callers own the
 * actual disposal side effects (geometry.dispose(), aborting in-flight fetches, etc.).
 */
export function selectLruEvictions(entries, maxEntries) {
  const arr = [...entries];
  if (arr.length <= maxEntries) return [];
  arr.sort((a, b) => a[1].lastUsed - b[1].lastUsed);
  return arr.slice(0, arr.length - maxEntries).map(([key]) => key);
}

// ---------------------------------------------------------------------------
// Pure: projected screen size
// ---------------------------------------------------------------------------

/**
 * Estimates how many screen pixels a tile spans. Mirrors terrain-lod.js's
 * projectedSizePx formula but takes plain numbers (distance, fov, viewport height)
 * instead of a THREE.Camera/Vector3, so it is unit-testable without THREE.
 */
export function projectedSizePx({ size, distance, fovYDeg, viewportHeight }) {
  const halfH = Math.tan((fovYDeg * Math.PI) / 360) * Math.max(distance, 1);
  return (size / (2 * halfH)) * viewportHeight;
}

/**
 * Returns the viewport height in CSS pixels for screen-space-error calculations.
 *
 * A canvas's `height` is its backing-buffer height and therefore grows with device
 * pixel ratio. Using it for LOD selection makes a DPR-2 display refine as though the
 * viewport were twice as tall, even though the terrain occupies the same CSS-space
 * area. `clientHeight` is the displayed height; the pixel-ratio fallback also keeps
 * detached/test canvases with no layout box DPR-independent.
 */
export function cssViewportHeight(renderer) {
  const canvas = renderer.domElement;
  if (Number.isFinite(canvas.clientHeight) && canvas.clientHeight > 0) {
    return canvas.clientHeight;
  }

  const pixelRatio = typeof renderer.getPixelRatio === 'function'
    ? renderer.getPixelRatio()
    : 1;
  return canvas.height / Math.max(pixelRatio || 1, 1);
}

// Reference denominator for the SSE threshold — matches BORDER_STEP(z) = tileSize(z)/64,
// the same fixed granularity used for the tile's border lattice (00-overview.md).
const REF_DENOM = 64;

// ---------------------------------------------------------------------------
// Pure: desired-set traversal
// ---------------------------------------------------------------------------

/**
 * Computes the desired tile cover for one frame: a node refines (recurses into its 4
 * children) while `projectedSizePx / 64 > ssePx` and `z < maxZ`, but ONLY if every one
 * of its 4 children is present in the availability index — if any child is absent, the
 * parent stays desired instead (per 00-overview.md D5: "a desired tile always exists in
 * the index by construction ... if a child is absent, the parent stays desired"). This
 * guarantees refinement never opens a hole for a missing child quadrant.
 */
export function computeDesiredSet({ maxZ, hasTileFn, tileBoundsFn, inFrustumFn, projectedSizePxFn, ssePx, seeds = [[0, 0, 0]] }) {
  const desired = [];

  function visit(z, x, y) {
    if (!hasTileFn(z, x, y)) return;
    const b = tileBoundsFn(z, x, y);
    if (!inFrustumFn(b)) return;
    const screenPx = projectedSizePxFn(b);
    if (z < maxZ && screenPx / REF_DENOM > ssePx) {
      const kids = [
        [z + 1, x * 2, y * 2],
        [z + 1, x * 2 + 1, y * 2],
        [z + 1, x * 2, y * 2 + 1],
        [z + 1, x * 2 + 1, y * 2 + 1],
      ];
      if (kids.every(([cz, cx, cy]) => hasTileFn(cz, cx, cy))) {
        for (const [cz, cx, cy] of kids) visit(cz, cx, cy);
        return;
      }
    }
    desired.push({ z, x, y });
  }

  for (const [z, x, y] of seeds) visit(z, x, y);
  return desired;
}

/**
 * Traversal seeds for a possibly-sparse availability index. A full-region build
 * contains the z0 root and the default [[0,0,0]] seed works; a subset build (e.g.
 * `tin_build.py --subset byrkjedal --levels 5 6`) has NO low-z tiles, so traversal
 * must start from every tile of the shallowest populated level instead — otherwise
 * visit(0,0,0) bails at the availability gate and nothing is ever requested.
 */
export function seedTiles(availability) {
  if (hasTile(availability, 0, 0, 0)) return [[0, 0, 0]];
  const zs = [...availability.keys()].filter((z) => availability.get(z).size > 0);
  if (!zs.length) return [];
  const minZ = Math.min(...zs);
  return [...availability.get(minZ)].map((key) => {
    const [x, y] = key.split('_').map(Number);
    return [minZ, x, y];
  });
}

// ---------------------------------------------------------------------------
// Pure: candidate substitution (cached-ancestor fallback while loading)
// ---------------------------------------------------------------------------

/**
 * Maps each desired tile to a drawable candidate: itself if already cached, otherwise
 * the nearest cached ancestor. The coarsest available missing tile between that
 * ancestor (or the root) and the desired tile is requested, advancing each branch by
 * at most one level per pass so a useful fallback arrives before the final LOD. A
 * shared ancestor requested for one branch blocks its siblings from advancing farther
 * in the same pass. Sparse indexes with no ancestor hierarchy request the desired tile
 * directly.
 * Desired tiles with no cached ancestor at all (nothing loaded yet on this branch)
 * produce no candidate for this frame.
 */
export function resolveCandidates(desiredList, { isCachedFn, requestFn, hasTileFn = () => true }) {
  const candidates = [];
  const requested = new Set();

  for (const { z, x, y } of desiredList) {
    if (isCachedFn(z, x, y)) {
      candidates.push({ z, x, y, tileZ: z, tileX: x, tileY: y });
      continue;
    }

    // Walk toward the nearest cached ancestor, collecting only tiles present in sparse
    // availability indexes. A tile already scheduled during this pass is a barrier:
    // sibling branches must wait for it rather than advancing an additional level.
    const missingPath = [];
    let branchAlreadyAdvanced = false;
    let tz = z, tx = x, ty = y;
    while (true) {
      if (requested.has(tileKey(tz, tx, ty))) branchAlreadyAdvanced = true;
      if (isCachedFn(tz, tx, ty)) break;
      if (hasTileFn(tz, tx, ty)) missingPath.push([tz, tx, ty]);
      if (tz === 0) break;
      tz -= 1;
      tx >>= 1;
      ty >>= 1;
    }

    if (!branchAlreadyAdvanced && missingPath.length > 0) {
      const [rz, rx, ry] = missingPath[missingPath.length - 1];
      const key = tileKey(rz, rx, ry);
      requested.add(key);
      requestFn(rz, rx, ry);
    }

    if (isCachedFn(tz, tx, ty)) {
      candidates.push({ z, x, y, tileZ: tz, tileX: tx, tileY: ty });
    }
  }
  return candidates;
}

// ---------------------------------------------------------------------------
// Pure: dedupe cover
// ---------------------------------------------------------------------------

/**
 * Sorts candidates by substituted tile z ascending and keeps a candidate only if
 * neither its own substituted tile nor any ancestor of it is already kept. This
 * collapses several desired tiles that all fall back to the same missing-child
 * ancestor into a single kept candidate, and produces a non-overlapping cover (no
 * z-fighting in fill mode) that sharpens as fetches land.
 */
export function dedupeCover(candidates) {
  const sorted = [...candidates].sort((a, b) => a.tileZ - b.tileZ);
  const kept = [];
  const keptKeys = new Set();

  for (const cand of sorted) {
    let az = cand.tileZ, ax = cand.tileX, ay = cand.tileY;
    let covered = false;
    for (;;) {
      if (keptKeys.has(tileKey(az, ax, ay))) { covered = true; break; }
      if (az === 0) break;
      az -= 1; ax >>= 1; ay >>= 1;
    }
    if (covered) continue;
    keptKeys.add(tileKey(cand.tileZ, cand.tileX, cand.tileY));
    kept.push(cand);
  }

  return kept;
}

// ---------------------------------------------------------------------------
// THREE-facing glue: per-frame controller. THREE is injected, never imported, so this
// section is not exercised by node --test but also never breaks loading the module.
// ---------------------------------------------------------------------------

/**
 * Builds the per-frame TIN LOD controller: traverses the quadtree (computeDesiredSet),
 * substitutes cached ancestors while tiles load (resolveCandidates), dedupes the cover
 * (dedupeCover), and flips mesh.visible on the kept set. `source` must expose
 * `has/isCached/getMesh/request/evict/cacheSize` (see tin-source.js).
 */
export function createTinLodController({
  THREE,
  meta,
  centerX,
  centerY,
  camera,
  renderer,
  frustum,
  source,
  getExag,
  getSsePx,
  getMaxZ,
  elevMax,
}) {
  const availability = parseAvailability(meta.tiles);
  const seeds = seedTiles(availability);
  const rootMeta = { rootX: meta.rootX, rootY: meta.rootY, rootSize: meta.rootSize };

  let visibleMeshes = [];
  let drawn = 0;
  let verts = 0;

  const _v = new THREE.Vector3();
  const _box = new THREE.Box3();

  /**
   * Converts source tile bounds into centred world coordinates, mirroring
   * terrain-lod.js's tileBoundsWorld so LOD math stays independent of scene origin.
   */
  function worldBounds(z, x, y) {
    const b = tileBounds(rootMeta, z, x, y);
    return { xmin: b.x0 - centerX, ymin: b.y0 - centerY, xmax: b.x1 - centerX, ymax: b.y1 - centerY, size: b.size };
  }

  /**
   * Tests a conservative tile volume (including exaggerated max elevation) against the
   * current camera frustum, matching terrain-lod.js's inFrustum.
   */
  function inFrustum(b) {
    const exag = getExag();
    _box.min.set(b.xmin, b.ymin, -50);
    _box.max.set(b.xmax, b.ymax, elevMax * exag + 50);
    return frustum.intersectsBox(_box);
  }

  /**
   * Projects a tile's screen-space size using the real camera/viewport, delegating the
   * actual math to the pure projectedSizePx helper.
   */
  function projSize(b) {
    const cx = (b.xmin + b.xmax) / 2;
    const cy = (b.ymin + b.ymax) / 2;
    _v.set(cx, cy, 0);
    const distance = Math.max(camera.position.distanceTo(_v), 1);
    return projectedSizePx({ size: b.size, distance, fovYDeg: camera.fov, viewportHeight: cssViewportHeight(renderer) });
  }

  /**
   * Runs one frame of LOD selection: desired set -> candidate substitution -> dedupe
   * cover -> mesh visibility, then triggers cache eviction.
   */
  function update() {
    const maxZ = Math.min(getMaxZ(), meta.maxZ);
    const ssePx = getSsePx();

    const desired = computeDesiredSet({
      maxZ,
      hasTileFn: (z, x, y) => hasTile(availability, z, x, y),
      tileBoundsFn: worldBounds,
      inFrustumFn: inFrustum,
      projectedSizePxFn: projSize,
      ssePx,
      seeds,
    });

    const candidates = resolveCandidates(desired, {
      isCachedFn: (z, x, y) => source.isCached(z, x, y),
      requestFn: (z, x, y) => source.request(z, x, y),
      hasTileFn: (z, x, y) => source.has(z, x, y),
    });

    const kept = dedupeCover(candidates);

    for (const mesh of visibleMeshes) mesh.visible = false;
    visibleMeshes = [];
    drawn = 0;
    verts = 0;

    for (const { tileZ, tileX, tileY } of kept) {
      const mesh = source.getMesh(tileZ, tileX, tileY);
      if (!mesh) continue;
      mesh.visible = true;
      visibleMeshes.push(mesh);
      drawn += 1;
      const counts = mesh.geometry?.userData?.counts;
      if (counts) verts += counts.surfaceVerts ?? counts.tris * 3;
    }

    source.evict();
  }

  /**
   * Exposes drawn tile/vertex counts and the source's cache size for the HUD and the
   * Playwright smoke test (window.__tin.stats).
   */
  function getStats() {
    return {
      drawn,
      verts,
      cacheSize: source.cacheSize,
      cacheBytes: source.cacheBytes ?? 0,
      cacheByteBudget: source.cacheByteBudget ?? 0,
    };
  }

  return { update, getStats };
}
