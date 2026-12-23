/** @file Lazy per-cell tree instances with TIN footprint exclusions. */

import { parseForestBuffer, FOREST_CONTRACT } from '../client/features/forest-parse.js';
import { generateForestCell } from '../client/features/forest-generate.js';
import { makeTreeGeometry } from '../client/features/geometry-builders.js';
import { createTreeMaterial } from '../client/rendering/material-factory.js';

// Keep trunks in contact with sloping ground.
const GROUND_SINK_METRES = 0.5;
const DEFAULT_LIVE_CELL_CAP = 40;

const MIN_DENSITY = 1;
const MAX_DENSITY = 12;
const DEFAULT_DENSITY = 6;
// Reduce density as live cells approach the instance budget.
const INSTANCE_BUDGET = 600000;

/** Keep the live road uniforms shared with the terrain for the fragment mask. */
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

  function buildCellMesh(cell) {
    const m = cell.idxArr.length;
    let K = treeDensity;
    const liveBefore = currentLiveInstances();
    if (liveBefore + m * K > INSTANCE_BUDGET) {
      K = Math.max(1, Math.floor((INSTANCE_BUDGET - liveBefore) / m));
      if (!budgetWarned) {
        console.warn(`tin-trees: live instance budget (~${INSTANCE_BUDGET.toLocaleString()}) reached — clamping tree density for new cells (wanted ${treeDensity}/seed, using ${K}/seed)`);
        budgetWarned = true;
      }
    }

    const { bin, excludedSeeds } = generateForestCell({
      parsed, indices: cell.idxArr, density: K, sink: GROUND_SINK_METRES,
      excludeSeed: footprintsSvc && ((x, y) => footprintsSvc.blockedAt(x, y)),
    });
    culledByFootprint += excludedSeeds;
    if (!bin) return null;
    const { iPos, iSize, iRot, iCanopyA, iCanopyB, instanceCount } = bin;
    const ig = new THREE.InstancedBufferGeometry();
    ig.setAttribute('position', treeGeom.getAttribute('position'));
    ig.setAttribute('normal', treeGeom.getAttribute('normal'));
    ig.setAttribute('aPart', treeGeom.getAttribute('aPart'));
    ig.setAttribute('iPos', new THREE.InstancedBufferAttribute(iPos, 3));
    ig.setAttribute('iSize', new THREE.InstancedBufferAttribute(iSize, 2));
    ig.setAttribute('iRot', new THREE.InstancedBufferAttribute(iRot, 1));
    ig.setAttribute('iCanopyA', new THREE.InstancedBufferAttribute(iCanopyA, 3));
    ig.setAttribute('iCanopyB', new THREE.InstancedBufferAttribute(iCanopyB, 3));
    ig.instanceCount = instanceCount;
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

  /** Evict cells so the next cull rebuilds only visible ones at the new density. */
  function setDensity(value) {
    const next = Math.max(MIN_DENSITY, Math.min(MAX_DENSITY, Math.round(value)));
    if (next === treeDensity) return;
    treeDensity = next;
    budgetWarned = false;
    for (const key of [...builtCells.keys()]) disposeCell(key);
  }

  /** Returns live counters for the HUD: total parsed seeds, live cell/instance counts, footprint-culled total, current density. */
  function getStats() {
    const instancesLive = currentLiveInstances();
    return { seeds: seedsTotal, cellsLive: builtCells.size, instancesLive, culledByFootprint, density: treeDensity };
  }

  return { load, cull, setVisible, setRange, setExaggeration, setDensity, getStats, getForestCover };
}
