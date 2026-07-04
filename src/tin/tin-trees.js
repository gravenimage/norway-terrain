/**
 * @file TIN-side tree renderer: ONE instanced tree per TRE1/TRE2 seed (no 16x
 * sub-tree expansion or canopy far-mesh — see docs/plans/2026-07-04-tin-wireframe/
 * 06-shaded-viewer.md "Trees" for why the old forest system's extra machinery
 * is out of scope here), lazily instanced per 4 km forest-parse cell as the
 * camera comes within range, with LRU disposal beyond a live-cell cap.
 * Imports THREE via the bare 'three' specifier, resolved by tin.html's import
 * map at runtime — not node-tested, matching tin-material.js/tin-roadgrid.js's
 * THREE-facing parts.
 *
 * Seeds whose ground point falls inside a footprints.bin road/water polygon
 * are dropped at cell-build time via tin-footprints.js's blockedAt() — this is
 * the durable fix for "trees must never stand on road corridors or in water".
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
  const builtCells = new Map(); // key -> { mesh, lastUsed }
  let culledByFootprint = 0;
  let seedsTotal = 0;
  let frameCounter = 0;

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
    if (footprints?.ready) {
      try { await footprints.ready; } catch { /* footprints.js already warns */ }
    }
    try {
      const ab = await (await fetchImpl(url)).arrayBuffer();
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
    } catch (e) {
      console.warn('tin-trees: forest.bin not loaded:', e);
    }
  }

  /**
   * Builds one cell's instanced mesh (one tree per seed), dropping seeds whose
   * ground point is footprint-blocked. Returns null if every seed in the cell
   * was dropped (nothing to draw).
   */
  function buildCellMesh(cell) {
    const records = parsed.records;
    const idxArr = cell.idxArr;
    const m = idxArr.length;
    const iPos = new Float32Array(m * 3);
    const iSize = new Float32Array(m * 2);
    const iRot = new Float32Array(m);
    const iCanopyA = new Float32Array(m * 3);
    const iCanopyB = new Float32Array(m * 3);
    let w = 0;
    for (let k = 0; k < m; k += 1) {
      const idx = idxArr[k];
      const cx = records.cx[idx];
      const cy = records.cy[idx];
      if (footprintsSvc && footprintsSvc.blockedAt(cx, cy)) { culledByFootprint += 1; continue; }
      const bz = records.bz[idx];
      const h0 = records.height[idx];
      const sp = records.species[idx];
      const sj = records.sizeJitter[idx];
      const cj = records.colorJitter[idx];
      const aspect = TREE_ASPECT[sp] || 0.4;
      const sizeJ = sj / 255;
      const rJit = 0.80 + sizeJ * 0.35;
      const hJit = 0.85 + sizeJ * 0.25;
      const A = TREE_PAL[sp] || TREE_PAL[0];
      const B = TREE_PAL_DARK[sp] || TREE_PAL_DARK[0];
      iPos[w * 3 + 0] = cx; iPos[w * 3 + 1] = cy; iPos[w * 3 + 2] = bz - GROUND_SINK_METRES;
      iSize[w * 2 + 0] = Math.max(0.6, h0 * aspect * rJit);
      iSize[w * 2 + 1] = Math.max(2.0, h0 * hJit);
      iRot[w] = (cj / 255) * Math.PI * 2;
      iCanopyA[w * 3 + 0] = A[0]; iCanopyA[w * 3 + 1] = A[1]; iCanopyA[w * 3 + 2] = A[2];
      iCanopyB[w * 3 + 0] = B[0]; iCanopyB[w * 3 + 1] = B[1]; iCanopyB[w * 3 + 2] = B[2];
      w += 1;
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

  /** Returns live counters for the HUD: total parsed seeds, live cell/instance counts, footprint-culled total. */
  function getStats() {
    let instancesLive = 0;
    for (const entry of builtCells.values()) instancesLive += entry.mesh.geometry.instanceCount;
    return { seeds: seedsTotal, cellsLive: builtCells.size, instancesLive, culledByFootprint };
  }

  return { load, cull, setVisible, setRange, setExaggeration, getStats };
}
