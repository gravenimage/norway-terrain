/**
 * @file TIN-side tree renderer: K jittered sub-trees per TRE1/TRE2 seed (K =
 * the "tree density" slider, default 6, range 1..12), lazily instanced per 4 km
 * forest-parse cell as the camera comes within range, with LRU disposal beyond
 * a live-cell cap. Imports THREE via the bare 'three' specifier, resolved by
 * tin.html's import map at runtime — not node-tested, matching tin-material.js/
 * tin-roadgrid.js's THREE-facing parts.
 *
 * USER-REPORTED ISSUE #2 ("trees too sparse/regular"): the original one-
 * instance-per-seed rendering looked obviously regular at low altitude. The
 * per-sub-tree jitter formula (grid-cell placement within the seed's quad,
 * randomized position/rotation/size/colour via a deterministic per-seed hash)
 * is copied from src/client/features/forest-generate.js's generateForestBins
 * inner loop rather than imported: that module's helpers (`jh`, the palette
 * tables) are not exported, and generateForestBins itself eagerly expands
 * *every* bin in one synchronous pass (fine for the old viewer's worker-based
 * one-shot forest build, wrong here where cells must build lazily per-camera-
 * range to keep memory/instance counts bounded) — see createTinTrees below for
 * the instance-budget clamp this lazy design needs that generateForestBins
 * doesn't have to worry about. Keep the jitter maths in sync with that file's
 * inner loop if it ever changes.
 *
 * Seeds whose ground point falls inside a footprints.bin road/water polygon
 * are dropped at cell-build time via tin-footprints.js's blockedAt() — this is
 * the durable fix for "trees must never stand on road corridors or in water".
 * The check is per-seed (all K sub-trees of a blocked seed are dropped
 * together), not per-sub-tree — cheap, and per-sub-tree culling is explicitly
 * optional per the fix's spec.
 */

import { parseForestBuffer, FOREST_CONTRACT } from '../client/features/forest-parse.js';
import { makeTreeGeometry } from '../client/features/geometry-builders.js';
import { createTreeMaterial } from '../client/rendering/material-factory.js';

// Species colour + aspect tables copied from src/client/features/forest-generate.js
// (not exported there) -- keep in sync if that module's tables ever change.
const TREE_PAL = [
  [0.12, 0.22, 0.12],
  [0.13, 0.22, 0.12],
  [0.13, 0.23, 0.12],
  [0.12, 0.21, 0.11],
];
const TREE_PAL_DARK = [
  [0.07, 0.15, 0.08],
  [0.08, 0.15, 0.08],
  [0.08, 0.16, 0.09],
  [0.07, 0.14, 0.07],
];
const TREE_ASPECT = [0.30, 0.36, 0.55, 0.40];

// TIN adaptation: sink instances 0.5 m below their ground z (06-shaded-viewer.md "Trees").
const GROUND_SINK_METRES = 0.5;
const DEFAULT_LIVE_CELL_CAP = 40;

// Sub-tree spread (metres, edge length of the square each seed's K sub-trees are jittered
// within) and jitter hash, both copied verbatim from forest-generate.js's generateForestBins
// (QUAD_M constant, jh() function) so placement matches the old viewer's look exactly.
const QUAD_M = 48.0;
const MIN_DENSITY = 1;
const MAX_DENSITY = 12;
const DEFAULT_DENSITY = 6;
// Soft cap on total live instances across all built cells (USER-REPORTED ISSUE #2's "watch
// total instance budget" requirement). Cells that would blow the budget get their effective
// per-seed sub-tree count clamped down to fit instead of being skipped outright.
const INSTANCE_BUDGET = 600000;

/**
 * Deterministic per-seed jitter hash. Copied verbatim from forest-generate.js's jh() (not
 * exported there) so sub-tree placement/size/colour jitter matches the old viewer bit-for-bit
 * given the same seed index and salt.
 */
function jh(a, b) {
  let x = (a * 374761393 ^ b * 668265263) | 0;
  x = (x ^ (x >>> 13)) * 1274126177 | 0;
  x = x ^ (x >>> 16);
  return ((x >>> 0) / 0xffffffff) * 2.0 - 1.0;
}

/**
 * Creates the TIN trees system. Adds one THREE.Group (the currently-live
 * per-cell instanced meshes) to `scene`. `roadUniforms` is the same-shape
 * bundle tin-roadgrid.js builds (uRoadGrid/uRoadRefs/uRoadCls/uRoadOrigin/...);
 * it is spread into this material's own uniforms exactly like the old app's
 * aliasRoadUniforms(roadUniforms) pattern, so tree-shader.js's fragment-side
 * road-footprint discard (a cheap belt-and-braces guard layered on top of the
 * load-time footprints.bin cull) sees live road-grid data once osm.bin loads.
 */
export function createTinTrees({
  THREE,
  scene,
  roadUniforms = {},
  elevationMax = 1800,
  url = 'forest.bin',
  fetchImpl = fetch,
  liveCellCap = DEFAULT_LIVE_CELL_CAP,
  density = DEFAULT_DENSITY,
} = {}) {
  const group = new THREE.Group();
  scene.add(group);

  const uniforms = {
    uExag: { value: 1.4 },
    uExtraLift: { value: 0.0 },
    uSun: { value: new THREE.Vector3(0.4, 0.7, 0.6) },
    uFogColor: { value: new THREE.Color(0x0a0e16) },
    uFogNear: { value: 4000 },
    uFogFar: { value: 60000 },
    uFadeNear: { value: 7000 },
    uFadeFar: { value: 8000 },
    uRoadShow: { value: 1.0 },
    uRoadReady: { value: 0.0 },
    ...roadUniforms,
  };
  const material = createTreeMaterial(uniforms);

  let treeGeom = null;
  let parsed = null; // { n, records, bins }
  let footprintsSvc = null;
  const cellList = []; // [{ key, cx, cy, radius, idxArr }]
  let forestCover = null; // { texture, bbox:[originX,originY,sizeX,sizeY] } once built

  /**
   * Build a low-resolution forest-coverage map (R8, 0..1) from every seed's
   * (cx, cy) so the terrain shader can paint a treetop canopy over dense woods —
   * the forest MASS at zero geometry cost. ~200 m texels, seed counts saturated
   * to a coverage fraction, one box-blur pass for smooth stand edges. Cheap: a
   * single linear pass over the ~4.1M seed positions plus the blur.
   */
  function buildForestCover(records, n) {
    if (!n) return null;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const { cx, cy } = records;
    for (let i = 0; i < n; i += 1) {
      const x = cx[i], y = cy[i];
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
    const pad = 400;
    minX -= pad; minY -= pad; maxX += pad; maxY += pad;
    const sizeX = maxX - minX, sizeY = maxY - minY;
    const TEXEL = 200; // metres per texel
    const W = Math.max(4, Math.min(1024, Math.round(sizeX / TEXEL)));
    const H = Math.max(4, Math.min(2048, Math.round(sizeY / TEXEL)));
    const count = new Float32Array(W * H);
    for (let i = 0; i < n; i += 1) {
      const u = ((cx[i] - minX) / sizeX) * W;
      const v = ((cy[i] - minY) / sizeY) * H;
      const ix = Math.min(W - 1, Math.max(0, u | 0));
      const iy = Math.min(H - 1, Math.max(0, v | 0));
      count[iy * W + ix] += 1;
    }
    // Saturate: a texel with SAT+ seeds reads as fully forested.
    const SAT = 6;
    const cov = new Float32Array(W * H);
    for (let i = 0; i < W * H; i += 1) cov[i] = Math.min(count[i] / SAT, 1);
    // One 3x3 box blur so stand edges are soft (linear filtering does the rest).
    const out = new Uint8Array(W * H);
    for (let y = 0; y < H; y += 1) {
      for (let x = 0; x < W; x += 1) {
        let s = 0, w = 0;
        for (let dy = -1; dy <= 1; dy += 1) {
          const yy = y + dy; if (yy < 0 || yy >= H) continue;
          for (let dx = -1; dx <= 1; dx += 1) {
            const xx = x + dx; if (xx < 0 || xx >= W) continue;
            s += cov[yy * W + xx]; w += 1;
          }
        }
        out[y * W + x] = Math.round((s / w) * 255);
      }
    }
    const texture = new THREE.DataTexture(out, W, H, THREE.RedFormat, THREE.UnsignedByteType);
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.wrapS = THREE.ClampToEdgeWrapping;
    texture.wrapT = THREE.ClampToEdgeWrapping;
    texture.needsUpdate = true;
    return { texture, bbox: [minX, minY, sizeX, sizeY] };
  }
  const builtCells = new Map(); // key -> { mesh, lastUsed }
  let culledByFootprint = 0;
  let seedsTotal = 0;
  let frameCounter = 0;
  let treeDensity = Math.max(MIN_DENSITY, Math.min(MAX_DENSITY, Math.round(density)));
  let budgetWarned = false;

  /** Sum of instanceCount across every currently-built (live) cell mesh — the instance budget's input. */
  function currentLiveInstances() {
    let total = 0;
    for (const entry of builtCells.values()) total += entry.mesh.geometry.instanceCount;
    return total;
  }

  const _center = new THREE.Vector3();
  const _sphere = new THREE.Sphere();

  /**
   * Fetches forest.bin, parses seeds, and precomputes per-cell bounds (no
   * meshes are built yet — that happens lazily in cull()). `footprints` is the
   * tin-footprints.js service; its `ready` promise is awaited first for the
   * same reason tin-buildings.js awaits it. Fire-and-forget: failures are
   * caught and logged.
   */
  async function load(footprints = null) {
    footprintsSvc = footprints;
    // Transfer forest and footprint data in parallel. Placement still waits for
    // footprints before parse/build, preserving culling without a ~100 MB network
    // waterfall after the ~88 MB footprint download.
    const forestBufferPromise = (async () => {
      const response = await fetchImpl(url);
      if (!response.ok) throw new Error(`fetch ${url} -> ${response.status}`);
      return response.arrayBuffer();
    })();
    // Footprints can take long enough that a failed forest request would otherwise
    // be reported as temporarily unhandled before the awaited placement gate settles.
    void forestBufferPromise.catch(() => {});
    if (footprints?.ready) {
      try { await footprints.ready; } catch { /* footprints.js already warns */ }
    }
    try {
      const ab = await forestBufferPromise;
      parsed = parseForestBuffer(ab);
      treeGeom = makeTreeGeometry();
      seedsTotal = parsed.n;
      for (const [, idxArr] of parsed.bins) {
        const m = idxArr.length;
        if (!m) continue;
        let bxMin = Infinity, byMin = Infinity, bxMax = -Infinity, byMax = -Infinity;
        for (let k = 0; k < m; k += 1) {
          const idx = idxArr[k];
          const cx = parsed.records.cx[idx];
          const cy = parsed.records.cy[idx];
          if (cx < bxMin) bxMin = cx; if (cy < byMin) byMin = cy;
          if (cx > bxMax) bxMax = cx; if (cy > byMax) byMax = cy;
        }
        // The bin's own indices already share one floor(cx/cellSize)/floor(cy/cellSize)
        // cell (that is how parseForestBuffer built the bin), so deriving kx/ky from
        // the first seed is safe and avoids decoding the packed Map key.
        const cx0 = parsed.records.cx[idxArr[0]];
        const cy0 = parsed.records.cy[idxArr[0]];
        const kx = Math.floor(cx0 / FOREST_CONTRACT.cellSizeMetres);
        const ky = Math.floor(cy0 / FOREST_CONTRACT.cellSizeMetres);
        const cellCx = (bxMin + bxMax) / 2, cellCy = (byMin + byMax) / 2;
        const radius = Math.hypot(bxMax - cellCx, byMax - cellCy) + 30;
        cellList.push({ key: `${kx}_${ky}`, cx: cellCx, cy: cellCy, radius, idxArr });
      }
      try {
        forestCover = buildForestCover(parsed.records, parsed.n);
      } catch (e) {
        console.warn('tin-trees: forest coverage map failed:', e);
      }
    } catch (e) {
      console.warn('tin-trees: forest.bin not loaded:', e);
    }
  }

  /** The forest coverage map for the terrain canopy shader, or null until load() completes. */
  function getForestCover() {
    return forestCover;
  }

  /**
   * Builds one cell's instanced mesh: K jittered sub-trees per seed (K = the current tree-density
   * setting, clamped down for this cell if it would blow INSTANCE_BUDGET), dropping seeds whose
   * ground point is footprint-blocked (all K sub-trees of a blocked seed are dropped together).
   * Returns null if every seed in the cell was dropped (nothing to draw). Per-sub-tree jitter
   * maths (grid-cell placement within the seed's QUAD_M square, rotation, size/colour variation)
   * is copied verbatim from forest-generate.js's generateForestBins inner loop — see this file's
   * header comment for why it isn't imported directly.
   */
  function buildCellMesh(cell) {
    const records = parsed.records;
    const idxArr = cell.idxArr;
    const m = idxArr.length;
    if (!m) return null;

    let K = treeDensity;
    const liveBefore = currentLiveInstances();
    if (liveBefore + m * K > INSTANCE_BUDGET) {
      K = Math.max(1, Math.floor((INSTANCE_BUDGET - liveBefore) / m));
      if (!budgetWarned) {
        console.warn(`tin-trees: live instance budget (~${INSTANCE_BUDGET.toLocaleString()}) reached — clamping tree density for new cells (wanted ${treeDensity}/seed, using ${K}/seed)`);
        budgetWarned = true;
      }
      if (K <= 0) return null;
    }

    const M = m * K;
    const iPos = new Float32Array(M * 3);
    const iSize = new Float32Array(M * 2);
    const iRot = new Float32Array(M);
    const iCanopyA = new Float32Array(M * 3);
    const iCanopyB = new Float32Array(M * 3);
    const nx = Math.ceil(Math.sqrt(K));
    let w = 0;
    for (let k = 0; k < m; k += 1) {
      const seedIdx = idxArr[k];
      const cx0 = records.cx[seedIdx];
      const cy0 = records.cy[seedIdx];
      if (footprintsSvc && footprintsSvc.blockedAt(cx0, cy0)) { culledByFootprint += 1; continue; }
      const bz0 = records.bz[seedIdx];
      const h0 = records.height[seedIdx];
      const sp = records.species[seedIdx];
      const sj = records.sizeJitter[seedIdx];
      const cj = records.colorJitter[seedIdx];
      const d00 = records.d00[seedIdx];
      const d10 = records.d10[seedIdx];
      const d01 = records.d01[seedIdx];
      const d11 = records.d11[seedIdx];
      const aspect = TREE_ASPECT[sp] || 0.4;
      const A = TREE_PAL[sp] || TREE_PAL[0];
      const B = TREE_PAL_DARK[sp] || TREE_PAL_DARK[0];

      for (let s = 0; s < K; s += 1) {
        const sx = s % nx;
        const sy = (s / nx) | 0;
        const baseU = (sx + 0.5) / nx - 0.5;
        const baseV = (sy + 0.5) / nx - 0.5;
        const ru = jh(seedIdx, s * 2 + 1) * (0.5 / nx) * 0.95;
        const rv = jh(seedIdx, s * 2 + 2) * (0.5 / nx) * 0.95;
        const u = baseU + ru;
        const v = baseV + rv;
        const theta = jh(seedIdx, 9991) * Math.PI;
        const ct = Math.cos(theta);
        const st = Math.sin(theta);
        const u2 = ct * u - st * v;
        const v2 = st * u + ct * v;
        const offU = jh(seedIdx, 9992) * 0.45;
        const offV = jh(seedIdx, 9993) * 0.45;
        const cx = cx0 + (u2 + offU) * QUAD_M;
        const cy = cy0 + (v2 + offV) * QUAD_M;

        const fu = Math.max(0, Math.min(1, (u2 + offU) + 0.5));
        const fv = Math.max(0, Math.min(1, (v2 + offV) + 0.5));
        const dz = (d00 * (1 - fu) * (1 - fv))
                 + (d10 * fu * (1 - fv))
                 + (d01 * (1 - fu) * fv)
                 + (d11 * fu * fv);

        const rh1 = jh(seedIdx, 100 + s);
        const rh3 = jh(seedIdx, 300 + s);
        const sizeJ = Math.max(0, Math.min(1, sj / 255 + rh1 * 0.20));
        const rJit = 0.80 + sizeJ * 0.35;
        const hJit = 0.85 + sizeJ * 0.25;

        iPos[w * 3 + 0] = cx; iPos[w * 3 + 1] = cy; iPos[w * 3 + 2] = bz0 + dz - GROUND_SINK_METRES;
        iSize[w * 2 + 0] = Math.max(0.6, h0 * aspect * rJit);
        iSize[w * 2 + 1] = Math.max(2.0, h0 * hJit);
        iRot[w] = (cj / 255 + rh3 * 0.5) * Math.PI * 2;

        const jLum = jh(seedIdx, 401 + s) * 0.05;
        const jR = jh(seedIdx, 411 + s) * 0.025;
        const jG = jh(seedIdx, 421 + s) * 0.035;
        const jB = jh(seedIdx, 431 + s) * 0.025;
        iCanopyA[w * 3 + 0] = Math.max(0.04, Math.min(0.5, A[0] + jLum + jR));
        iCanopyA[w * 3 + 1] = Math.max(0.04, Math.min(0.5, A[1] + jLum + jG));
        iCanopyA[w * 3 + 2] = Math.max(0.04, Math.min(0.5, A[2] + jLum + jB));
        iCanopyB[w * 3 + 0] = Math.max(0.03, Math.min(0.4, B[0] + jLum + jR));
        iCanopyB[w * 3 + 1] = Math.max(0.03, Math.min(0.4, B[1] + jLum + jG));
        iCanopyB[w * 3 + 2] = Math.max(0.03, Math.min(0.4, B[2] + jLum + jB));
        w += 1;
      }
    }
    if (!w) return null;
    const ig = new THREE.InstancedBufferGeometry();
    ig.setAttribute('position', treeGeom.getAttribute('position'));
    ig.setAttribute('normal', treeGeom.getAttribute('normal'));
    ig.setAttribute('aPart', treeGeom.getAttribute('aPart'));
    ig.setAttribute('iPos', new THREE.InstancedBufferAttribute(iPos, 3));
    ig.setAttribute('iSize', new THREE.InstancedBufferAttribute(iSize, 2));
    ig.setAttribute('iRot', new THREE.InstancedBufferAttribute(iRot, 1));
    ig.setAttribute('iCanopyA', new THREE.InstancedBufferAttribute(iCanopyA, 3));
    ig.setAttribute('iCanopyB', new THREE.InstancedBufferAttribute(iCanopyB, 3));
    ig.instanceCount = w;
    const mesh = new THREE.Mesh(ig, material);
    mesh.frustumCulled = false;
    return mesh;
  }

  /** Disposes a live cell's mesh/geometry and removes it from both the group and builtCells. */
  function disposeCell(key) {
    const entry = builtCells.get(key);
    if (!entry) return;
    group.remove(entry.mesh);
    entry.mesh.geometry.dispose();
    builtCells.delete(key);
  }

  /**
   * Per-frame: for each cell within `rangeMetres` and the frustum, builds its
   * mesh on first approach (evicting the least-recently-used built cell first
   * if already at `liveCellCap`) and shows it; for cells that fall outside
   * range/frustum, hides (but does not dispose) any already-built mesh so it
   * can reappear instantly without rebuilding.
   */
  function cull({ camera, frustum, rangeMetres }) {
    if (!group.visible || !parsed) return;
    frameCounter += 1;
    const exag = uniforms.uExag.value;
    for (const cell of cellList) {
      _center.set(cell.cx, cell.cy, elevationMax * exag * 0.5);
      const dist = camera.position.distanceTo(_center);
      _sphere.center.copy(_center);
      _sphere.radius = cell.radius + elevationMax * exag * 0.5 + 30;
      const within = (dist - cell.radius) < rangeMetres && frustum.intersectsSphere(_sphere);
      let entry = builtCells.get(cell.key);
      if (within) {
        if (!entry) {
          if (builtCells.size >= liveCellCap) {
            let oldestKey = null, oldestUsed = Infinity;
            for (const [k, v] of builtCells) {
              if (v.lastUsed < oldestUsed) { oldestUsed = v.lastUsed; oldestKey = k; }
            }
            if (oldestKey !== null) disposeCell(oldestKey);
          }
          const mesh = buildCellMesh(cell);
          if (!mesh) continue; // every seed in this cell was footprint-blocked
          group.add(mesh);
          entry = { mesh, lastUsed: frameCounter };
          builtCells.set(cell.key, entry);
        }
        entry.lastUsed = frameCounter;
        entry.mesh.visible = true;
      } else if (entry) {
        entry.mesh.visible = false;
      }
    }
  }

  /** Sets the trees group's visibility (the showTrees toggle). */
  function setVisible(visible) { group.visible = visible; }

  /** Mutates the fade-far/near uniforms in place from the range slider. */
  function setRange(rangeMetres) {
    uniforms.uFadeFar.value = rangeMetres;
    uniforms.uFadeNear.value = Math.max(rangeMetres - 1000, rangeMetres * 0.85);
  }

  /** Mutates the shared tree exaggeration uniform in place. */
  function setExaggeration(value) { uniforms.uExag.value = value; }

  /**
   * Sets the "tree density" (sub-trees per seed, clamped to [MIN_DENSITY, MAX_DENSITY]) and
   * rebuilds every currently-built cell so the change is visible immediately: cells are
   * disposed here (not re-added), so the next cull() pass rebuilds each still-in-range one at
   * the new density (out-of-range cells simply pick up the new density whenever they next
   * come into view — no wasted rebuild work for cells the camera isn't near).
   */
  function setDensity(value) {
    const next = Math.max(MIN_DENSITY, Math.min(MAX_DENSITY, Math.round(value)));
    if (next === treeDensity) return;
    treeDensity = next;
    budgetWarned = false;
    for (const key of [...builtCells.keys()]) disposeCell(key);
  }

  /** Returns live counters for the HUD: total parsed seeds, live cell/instance counts, footprint-culled total, current density. */
  function getStats() {
    let instancesLive = 0;
    for (const entry of builtCells.values()) instancesLive += entry.mesh.geometry.instanceCount;
    return { seeds: seedsTotal, cellsLive: builtCells.size, instancesLive, culledByFootprint, density: treeDensity };
  }

  return { load, cull, setVisible, setRange, setExaggeration, setDensity, getStats, getForestCover };
}
