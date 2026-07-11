/**
 * @file TIN-side instanced building renderer: eager per-8km-cell instancing of
 * BLD1 seeds (buildings.bin), adapted from the old raster viewer's
 * createBuildingSystem (src/client/features/buildings.js) per
 * docs/plans/2026-07-04-tin-wireframe/06-shaded-viewer.md "Buildings" (F2).
 * Imports THREE via the bare 'three' specifier, resolved by tin.html's import
 * map at runtime — not node-tested, matching tin-material.js/tin-roadgrid.js's
 * THREE-facing parts.
 *
 * TIN-specific adaptations: instance z sinks 1 m below ground (`bz - 1.0`, to
 * clear the TIN's up-to-0.75 m vertical error at z6 and because the house
 * geometry has no below-ground base) and buildings whose centre falls inside a
 * footprints.bin road/water polygon are dropped at load time via
 * tin-footprints.js's blockedAt() — a house standing on a flattened corridor
 * or carved stream looks broken.
 */

import { parseBuildingsBuffer } from '../client/features/buildings.js';
import { makeHouseGeometry } from '../client/features/geometry-builders.js';
import { createBuildingMaterial } from '../client/rendering/material-factory.js';
import { computeFadeRange } from '../client/core/lod-fade.js';
import { BUILDING_FADE_BAND_METRES, BUILDING_FADE_FLOOR_FRACTION } from '../client/core/constants.js';

// Wall palette and roof-colour rule copied verbatim from
// src/client/features/buildings.js (not exported there) -- keep in sync if
// that module's PAL/roofFor ever change.
const PAL = [
  [0.61, 0.16, 0.15], // 0 falu red
  [0.93, 0.90, 0.83], // 1 white
  [0.79, 0.63, 0.31], // 2 ochre
  [0.83, 0.63, 0.09], // 3 mustard
  [0.42, 0.12, 0.09], // 4 dark red
  [0.71, 0.69, 0.66], // 5 apt grey
  [0.81, 0.77, 0.68], // 6 apt beige
  [0.85, 0.78, 0.65], // 7 apt cream
  [0.61, 0.59, 0.56], // 8 commercial concrete
  [0.76, 0.74, 0.70], // 9 commercial light
  [0.48, 0.47, 0.44], // 10 commercial grey
  [0.44, 0.31, 0.17], // 11 cabin brown
];

/** Chooses a roof colour from a parsed BLD1 type index. Mirrors buildings.js's roofFor. */
function roofFor(typeIdx) {
  if (typeIdx === 0 || typeIdx === 3) return [0.16, 0.16, 0.18]; // dark slate
  if (typeIdx === 1) return [0.32, 0.30, 0.28];
  return [0.45, 0.45, 0.43];
}

// TIN adaptation: sink instances 1 m below their ground z (06-shaded-viewer.md "Buildings").
const GROUND_SINK_METRES = 1.0;

/**
 * Creates the TIN buildings system. Adds one THREE.Group (all per-cell
 * instanced meshes) to `scene`; the group's visibility is the showBld toggle.
 * `elevationMax` inflates the per-cell culling sphere the same way the old
 * building system does (see buildings.js's cull()).
 */
export function createTinBuildings({ THREE, scene, elevationMax = 1800, url = 'buildings.bin', fetchImpl = fetch } = {}) {
  const group = new THREE.Group();
  scene.add(group);

  const uniforms = {
    uExag: { value: 1.4 },
    uExtraLift: { value: 0.0 },
    uSun: { value: new THREE.Vector3(0.4, 0.7, 0.6) },
    uFogColor: { value: new THREE.Color(0x0a0e16) },
    uFogNear: { value: 4000 },
    uFogFar: { value: 60000 },
    uFadeNear: { value: 18000 },
    uFadeFar: { value: 22000 },
  };
  const material = createBuildingMaterial(uniforms);

  const cells = []; // [{ mesh, cx, cy, radius }]
  const cellCenter = new THREE.Vector3();
  const cellSphere = new THREE.Sphere();
  let stats = { total: 0, kept: 0, skippedFootprint: 0, cells: 0 };

  /**
   * Fetches buildings.bin, parses BLD1 seeds, and builds one instanced mesh
   * per 8000 m bin, skipping any instance whose centre is footprint-blocked.
   * `footprints` is the tin-footprints.js service (`{ ready, blockedAt }`,
   * optional); its `ready` promise is awaited first so the very first frame
   * never places a house mid-road while footprints.bin is still in flight.
   * Fire-and-forget: failures are caught and logged, mirroring buildings.js's
   * "never let a missing optional asset break bootstrap" convention.
   */
  async function load(footprints = null) {
    // Transfer buildings and footprint data in parallel; only the placement/build
    // phase needs the completed footprint index.
    const buildingBufferPromise = (async () => {
      const response = await fetchImpl(url);
      if (!response.ok) throw new Error(`fetch ${url} -> ${response.status}`);
      return response.arrayBuffer();
    })();
    void buildingBufferPromise.catch(() => {});
    if (footprints?.ready) {
      try { await footprints.ready; } catch { /* footprints.js already warns */ }
    }
    try {
      const ab = await buildingBufferPromise;
      const { n, records, bins } = parseBuildingsBuffer(ab);
      const houseGeom = makeHouseGeometry();
      let totalCells = 0;
      let kept = 0;
      let skipped = 0;
      for (const [, idxArr] of bins) {
        const m = idxArr.length;
        if (!m) continue;
        const iPos = new Float32Array(m * 3);
        const iSize = new Float32Array(m * 3);
        const iRot = new Float32Array(m);
        const iWallColor = new Float32Array(m * 3);
        const iRoofColor = new Float32Array(m * 3);
        const iRoofH = new Float32Array(m);
        let bxMin = Infinity, byMin = Infinity, bxMax = -Infinity, byMax = -Infinity;
        let w = 0;
        for (let k = 0; k < m; k += 1) {
          const idx = idxArr[k];
          const cx = records.cx[idx];
          const cy = records.cy[idx];
          if (footprints && footprints.blockedAt(cx, cy)) { skipped += 1; continue; }
          const bz = records.bz[idx];
          const L = records.length[idx];
          const W = records.width[idx];
          const H = records.height[idx];
          const a = records.angle[idx];
          const t = records.type[idx];
          const rf = records.roof[idx];
          const ci = records.color[idx];
          iPos[w * 3 + 0] = cx; iPos[w * 3 + 1] = cy; iPos[w * 3 + 2] = bz - GROUND_SINK_METRES;
          iSize[w * 3 + 0] = L; iSize[w * 3 + 1] = W; iSize[w * 3 + 2] = H;
          iRot[w] = a;
          const wc = PAL[ci] || PAL[1];
          iWallColor[w * 3 + 0] = wc[0]; iWallColor[w * 3 + 1] = wc[1]; iWallColor[w * 3 + 2] = wc[2];
          const rc = roofFor(t);
          iRoofColor[w * 3 + 0] = rc[0]; iRoofColor[w * 3 + 1] = rc[1]; iRoofColor[w * 3 + 2] = rc[2];
          let rh = 0;
          if (rf === 1) rh = Math.min(0.55 * W, 4.5);
          else if (rf === 2) rh = Math.min(0.40 * W, 3.5);
          iRoofH[w] = rh;
          if (cx < bxMin) bxMin = cx; if (cy < byMin) byMin = cy;
          if (cx > bxMax) bxMax = cx; if (cy > byMax) byMax = cy;
          w += 1;
        }
        kept += w;
        if (!w) continue;
        const cellCx = (bxMin + bxMax) / 2, cellCy = (byMin + byMax) / 2;
        const radius = Math.hypot(bxMax - cellCx, byMax - cellCy) + 60;
        const ig = new THREE.InstancedBufferGeometry();
        ig.setAttribute('position', houseGeom.getAttribute('position'));
        ig.setAttribute('normal', houseGeom.getAttribute('normal'));
        ig.setAttribute('aPart', houseGeom.getAttribute('aPart'));
        ig.setAttribute('iPos', new THREE.InstancedBufferAttribute(iPos, 3));
        ig.setAttribute('iSize', new THREE.InstancedBufferAttribute(iSize, 3));
        ig.setAttribute('iRot', new THREE.InstancedBufferAttribute(iRot, 1));
        ig.setAttribute('iWallColor', new THREE.InstancedBufferAttribute(iWallColor, 3));
        ig.setAttribute('iRoofColor', new THREE.InstancedBufferAttribute(iRoofColor, 3));
        ig.setAttribute('iRoofH', new THREE.InstancedBufferAttribute(iRoofH, 1));
        ig.instanceCount = w;
        const mesh = new THREE.Mesh(ig, material);
        mesh.frustumCulled = false;
        group.add(mesh);
        cells.push({ mesh, cx: cellCx, cy: cellCy, radius });
        totalCells += 1;
      }
      stats = { total: n, kept, skippedFootprint: skipped, cells: totalCells };
    } catch (e) {
      console.warn('tin-buildings: buildings.bin not loaded:', e);
    }
  }

  /** Per-cell visibility from range + frustum, mirroring the old building system's cull(). */
  function cull({ camera, frustum, rangeMetres }) {
    if (!group.visible) return;
    const exag = uniforms.uExag.value;
    for (const cell of cells) {
      cellCenter.set(cell.cx, cell.cy, elevationMax * exag * 0.5);
      cellSphere.center.copy(cellCenter);
      cellSphere.radius = cell.radius + elevationMax * exag * 0.5 + 30;
      const dist = camera.position.distanceTo(cellCenter);
      cell.mesh.visible = (dist - cell.radius) < rangeMetres && frustum.intersectsSphere(cellSphere);
    }
  }

  /** Sets the buildings group's visibility (the showBld toggle). */
  function setVisible(visible) { group.visible = visible; }

  /** Mutates the fade-far/near uniforms in place from the range slider, matching buildings.js's setRange. */
  function setRange(rangeMetres) {
    uniforms.uFadeFar.value = rangeMetres;
    uniforms.uFadeNear.value = computeFadeRange(rangeMetres, {
      bandMetres: BUILDING_FADE_BAND_METRES,
      floorFraction: BUILDING_FADE_FLOOR_FRACTION,
    });
  }

  /** Mutates the shared building exaggeration uniform in place. */
  function setExaggeration(value) { uniforms.uExag.value = value; }

  /** Returns load-time counters for the HUD: total seeds, kept/skipped-by-footprint, cell count. */
  function getStats() { return stats; }

  return { load, cull, setVisible, setRange, setExaggeration, getStats };
}
