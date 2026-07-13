/**
 * @file Fetches TIN1 tiles, expands them into THREE geometry, and caches built meshes
 * with an LRU policy. The cache is bounded by both entry count and a soft attribute-buffer
 * byte budget: TIN tiles vary greatly in size, so an entry-only limit can retain well over a
 * gigabyte. Availability gating and initial LRU eviction ordering are delegated to the
 * pure helpers in tin-lod.js. Imports THREE via the bare 'three' specifier, resolved by
 * tin.html's import map at runtime (same CDN importmap as viewer.html). See
 * docs/plans/2026-07-04-tin-wireframe/04-client-viewer.md (D4).
 */

import * as THREE from 'three';
import { parseTin1 } from './tin-parse.js';
import { expandTile, expandTileIndexed } from './tin-geometry.js';
import { parseAvailability, hasTile, selectLruEvictions } from './tin-lod.js';

/**
 * Formats the tile-cache/in-flight map key, matching tile-pyramid.js's tileKey format.
 */
function key(z, x, y) {
  return `${z}/${x}/${y}`;
}

const DEFAULT_CACHE_BYTE_BUDGET = 384 * 1024 * 1024;

/** Returns the CPU/GPU attribute-buffer payload retained by one expanded tile. */
function expandedByteLength(expanded) {
  return expanded.position.byteLength
    + expanded.bary.byteLength
    + expanded.matv.byteLength
    + expanded.normal.byteLength
    + (expanded.index?.byteLength ?? 0);
}

function buildGeometry(THREE, expanded, smoothSurfaceNormals = false) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(expanded.position, 3));
  geometry.setAttribute('bary', new THREE.BufferAttribute(expanded.bary, 3));
  geometry.setAttribute('matv', new THREE.BufferAttribute(expanded.matv, 1));
  geometry.setAttribute('normal', new THREE.BufferAttribute(expanded.normal, 3));
  if (expanded.index) geometry.setIndex(new THREE.BufferAttribute(expanded.index, 1));
  if (expanded.index && smoothSurfaceNormals) geometry.computeVertexNormals();
  geometry.userData.counts = expanded.counts;
  return geometry;
}

/**
 * Creates the tile source: loads tin/meta.json once, exposes an availability gate
 * (`has`), and an LRU-cached, in-flight-deduped tile loader (`request`/`getMesh`) that
 * turns a fetched TIN1 buffer into a THREE.Mesh sharing one material.
 */
export function createTinSource({
  metaUrl = 'tin/meta.json',
  metaData = null,
  tileUrl = (z, x, y) => `tin/${z}/${x}/${y}.bin`,
  material,
  cacheCapacity = 300,
  cacheByteBudget = DEFAULT_CACHE_BYTE_BUDGET,
  geometryMode = 'expanded',
  fetchImpl = fetch,
} = {}) {
  let availability = new Map();
  let centerX = 0;
  let centerY = 0;
  let meta = null;

  const metaReady = (metaData ? Promise.resolve(metaData) : fetchImpl(metaUrl).then((res) => res.json()))
    .then((json) => {
      meta = json;
      centerX = json.centerX;
      centerY = json.centerY;
      availability = parseAvailability(json.tiles);
      return json;
    });

  // key -> { mesh, geometry, lastUsed, z, x, y, counts, byteLength }
  const cache = new Map();
  let cacheBytes = 0;
  let activeGeometryMode = geometryMode;
  let activeMaterial = material;
  // Shaded mode uses derivative normals, so do not add a CPU normal pass to its
  // startup. Natural requests smooth classification normals lazily on selection.
  let smoothSurfaceNormals = false;
  // key -> { abort() }, tracks in-flight fetches for dedupe + cancellation on evict
  const inflight = new Map();

  function has(z, x, y) {
    return hasTile(availability, z, x, y);
  }

  function isCached(z, x, y) {
    return cache.has(key(z, x, y));
  }

  /**
   * Returns the cached mesh for a tile and refreshes its LRU timestamp, or null if the
   * tile is not yet built (still fetching, or never requested).
   */
  function getMesh(z, x, y) {
    const entry = cache.get(key(z, x, y));
    if (!entry) return null;
    entry.lastUsed = performance.now();
    return entry.mesh;
  }

  /**
   * Enforces both cache limits, detaching evicted meshes from their scene group before
   * disposing their geometries. The byte budget is soft for visible meshes: dropping
   * part of the current cover would cause terrain holes, so those remain until a later
   * frame makes them inactive. The byte count covers retained attribute arrays and is
   * also a useful approximation of their corresponding GPU buffer allocation.
   */
  function evict(protectedKey = null) {
    const evictions = selectLruEvictions(cache, cacheCapacity);
    const selected = new Set(evictions);
    let bytesAfterEviction = cacheBytes;
    for (const k of evictions) bytesAfterEviction -= cache.get(k)?.byteLength ?? 0;

    if (bytesAfterEviction > cacheByteBudget) {
      const remaining = [...cache.entries()]
        .filter(([k, entry]) => k !== protectedKey && !selected.has(k) && !entry.mesh.visible)
        .sort((a, b) => a[1].lastUsed - b[1].lastUsed);
      for (const [k, entry] of remaining) {
        if (bytesAfterEviction <= cacheByteBudget) break;
        evictions.push(k);
        selected.add(k);
        bytesAfterEviction -= entry.byteLength;
      }
    }

    for (const k of evictions) {
      const entry = cache.get(k);
      if (!entry) continue;
      entry.mesh.removeFromParent();
      entry.geometry.dispose();
      cacheBytes -= entry.byteLength;
      cache.delete(k);
    }
  }

  /**
   * Cancels an in-flight fetch for a tile that was never drawn before being evicted
   * from the desired set, freeing bandwidth/CPU for tiles still wanted this frame.
   */
  function abortPending(z, x, y) {
    const k = key(z, x, y);
    const pending = inflight.get(k);
    if (pending) {
      pending.abort();
      inflight.delete(k);
    }
  }

  /**
   * Fetches, parses, and expands one tile, then builds its non-indexed THREE.Mesh and
   * inserts it into the LRU cache. Fire-and-forget with in-flight dedupe: repeated
   * calls for the same tile while a fetch is outstanding are no-ops.
   */
  async function request(z, x, y) {
    const k = key(z, x, y);
    if (cache.has(k) || inflight.has(k)) return;
    if (!has(z, x, y)) return;

    const controller = new AbortController();
    inflight.set(k, { abort: () => controller.abort() });

    try {
      const res = await fetchImpl(tileUrl(z, x, y), { signal: controller.signal });
      if (!res.ok) {
        throw new Error(`tin-source: fetch failed for ${k} (status ${res.status})`);
      }
      const buf = await res.arrayBuffer();
      const parsed = parseTin1(buf);
      const expanded = activeGeometryMode === 'surface'
        ? expandTileIndexed(parsed, centerX, centerY)
        : expandTile(parsed, centerX, centerY);
      const geometry = buildGeometry(THREE, expanded, smoothSurfaceNormals);

      const mesh = new THREE.Mesh(geometry, activeMaterial);
      mesh.visible = false;
      const byteLength = expandedByteLength(expanded);
      cache.set(k, {
        mesh, geometry, lastUsed: performance.now(), z, x, y,
        counts: expanded.counts, byteLength, parsed,
      });
      cacheBytes += byteLength;
      // Do not immediately throw away the tile that just finished loading. It has not
      // had a LOD update in which it could become visible yet; the next public evict()
      // call can reclaim the ancestor it replaces.
      evict(k);
    } catch (err) {
      if (err?.name !== 'AbortError') {
        console.warn(`tin-source: failed to load tile ${k}`, err);
      }
    } finally {
      inflight.delete(k);
    }
  }

  /**
   * Switches cached tiles between the exact expanded representation required by
   * wire/fill modes and the indexed representation used by shaded/realistic modes.
   * Shaded <-> realistic is therefore free; conversion only occurs when crossing
   * the wire/surface boundary.
   */
  function setGeometryMode(mode) {
    const next = mode === 'surface' ? 'surface' : 'expanded';
    if (next === activeGeometryMode) return;
    activeGeometryMode = next;
    for (const entry of cache.values()) {
      const expanded = next === 'surface'
        ? expandTileIndexed(entry.parsed, centerX, centerY)
        : expandTile(entry.parsed, centerX, centerY);
      const geometry = buildGeometry(THREE, expanded, smoothSurfaceNormals);
      const byteLength = expandedByteLength(expanded);
      entry.geometry.dispose();
      cacheBytes += byteLength - entry.byteLength;
      entry.geometry = geometry;
      entry.mesh.geometry = geometry;
      entry.counts = expanded.counts;
      entry.byteLength = byteLength;
    }
    evict();
  }

  /** Swaps the shared material on cached meshes and all subsequently loaded tiles. */
  function setMaterial(nextMaterial) {
    if (!nextMaterial || nextMaterial === activeMaterial) return;
    activeMaterial = nextMaterial;
    for (const entry of cache.values()) entry.mesh.material = nextMaterial;
  }

  /**
   * Lazily averages indexed surface normals for Natural's ecological slope and
   * aspect decisions. Existing tiles are updated in place; future surface tiles
   * receive smooth normals during their normal geometry build. Once computed we
   * keep them—the other modes ignore this attribute, so reverting would be waste.
   */
  function ensureSmoothSurfaceNormals() {
    if (smoothSurfaceNormals) return;
    smoothSurfaceNormals = true;
    for (const entry of cache.values()) {
      if (entry.geometry.index) entry.geometry.computeVertexNormals();
    }
  }

  return {
    metaReady,
    has,
    isCached,
    getMesh,
    request,
    setGeometryMode,
    setMaterial,
    ensureSmoothSurfaceNormals,
    evict,
    abortPending,
    get cacheSize() { return cache.size; },
    get cacheBytes() { return cacheBytes; },
    get cacheByteBudget() { return cacheByteBudget; },
    get geometryMode() { return activeGeometryMode; },
    get centerX() { return centerX; },
    get centerY() { return centerY; },
    get meta() { return meta; },
  };
}
