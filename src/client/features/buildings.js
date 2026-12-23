import { algardTimber } from './landmarks/algard-sites.js';
import { nearLandmarks, omitReplacedBuildings, timberPaint } from './landmarks/sites.js';
import { prepareLayer } from '../services/prepare-layer.js';
import { buildBuildingGrid } from '../services/placement-obstacles.js';
import { readAsset } from '../core/load.js';
/** @file BLD1 building parser and stateful instanced building scene system. */
import { assertMagic } from '../core/binary.js';
import { BUILDING_FADE_BAND_METRES, BUILDING_FADE_FLOOR_FRACTION } from '../core/constants.js';
import { computeFadeRange } from '../core/lod-fade.js';

export const BUILDING_CONTRACT = Object.freeze({
  magic: 'BLD1',
  units: 'metres',
  recordBytes: 32,
  cellSizeMetres: 8000,
});

// Linear RGB, packed once at cell creation. Preserve the BLD1 palette
// families while varying the timber paints and roof finishes within them.
const WALLS = [
  [142, 27, 22], [230, 223, 202], [203, 144, 53], [201, 120, 32],
  [92, 22, 19], [156, 157, 153], [197, 184, 148], [215, 203, 175],
  [135, 140, 141], [170, 175, 168], [96, 103, 107], [88, 49, 29],
];
const TIMBER = [[69, 103, 118], [92, 119, 88], [73, 78, 82], [169, 79, 45]];
const ROOFS = [
  [35, 39, 46], [57, 60, 62], [28, 35, 37], [107, 43, 29],
  [148, 61, 33], [59, 49, 43], [47, 69, 61], [83, 90, 93],
];

/**
 * Parse the BLD1 building seed binary without depending on THREE.
 * Layout is magic BLD1, uint32 record count, then 32-byte records containing
 * float32 cx/cy/bz/length/width/height/angle plus uint8 type/roof/color. Returns
 * a plain object with n, typed-array columns, and 8000 m cell bins of record
 * indices for culling.
 */
export function parseBuildingsBuffer(buffer, cellSize = BUILDING_CONTRACT.cellSizeMetres) {
  const view = new DataView(buffer);
  assertMagic(view, BUILDING_CONTRACT.magic);
  const n = view.getUint32(4, true);
  if (8 + n * BUILDING_CONTRACT.recordBytes > buffer.byteLength) throw new Error('Truncated buildings');
  const records = {
    cx: new Float32Array(n),
    cy: new Float32Array(n),
    bz: new Float32Array(n),
    length: new Float32Array(n),
    width: new Float32Array(n),
    height: new Float32Array(n),
    angle: new Float32Array(n),
    type: new Uint8Array(n),
    roof: new Uint8Array(n),
    color: new Uint8Array(n),
  };
  const bins = new Map();
  const tmp = new DataView(buffer, 8);
  for (let i = 0; i < n; i += 1) {
    const o = i * BUILDING_CONTRACT.recordBytes;
    const cx = tmp.getFloat32(o + 0, true);
    const cy = tmp.getFloat32(o + 4, true);
    records.cx[i] = cx;
    records.cy[i] = cy;
    records.bz[i] = tmp.getFloat32(o + 8, true);
    records.length[i] = tmp.getFloat32(o + 12, true);
    records.width[i] = tmp.getFloat32(o + 16, true);
    records.height[i] = tmp.getFloat32(o + 20, true);
    records.angle[i] = tmp.getFloat32(o + 24, true);
    records.type[i] = tmp.getUint8(o + 28);
    records.roof[i] = tmp.getUint8(o + 29);
    records.color[i] = tmp.getUint8(o + 30);

    const gx = Math.floor(cx / cellSize);
    const gy = Math.floor(cy / cellSize);
    const k = gx * 100000 + gy;
    let arr = bins.get(k);
    if (!arr) { arr = []; bins.set(k, arr); }
    arr.push(i);
  }
  return { n, records, bins };
}

/** Share BLD1 instance attributes and culling. Only TIN filters footprints
 * and sinks houses below ground. The main viewer drapes visible cells. */
export function createBuildingLayer({ THREE, group, uniforms, material, elevationMax, roadTerrain, invalidate = () => {} }) {
  const cells = [];
  const cellSphere = THREE.Sphere ? new THREE.Sphere() : null;

  const stats = group.userData ??= {};
  let source;
  function buildCell(houseGeom, records, idxArr, { footprints, sink = 0 } = {}) {
    const m = idxArr.length;
    if (!m) return 0;
    const iPos = new Float32Array(m * 3);
    const iSize = new Float32Array(m * 3);
    const iRot = new Float32Array(m);
    const iWallColor = new Uint8Array(m * 4);
    const iRoofColor = new Uint8Array(m * 4);
    const iRoofH = new Float32Array(m);
    let bxMin = Infinity, byMin = Infinity, bxMax = -Infinity, byMax = -Infinity;
    let w = 0;
    for (let k = 0; k < m; k += 1) {
      const idx = idxArr[k];
      const cx = records.cx[idx];
      const cy = records.cy[idx];
      if (footprints?.blockedAt(cx, cy)) continue;
      const bz = records.bz[idx];
      const L = records.length[idx];
      const W = records.width[idx];
      const H = records.height[idx];
      const a = records.angle[idx];
      const ci = records.color[idx];
      iPos[w * 3 + 0] = cx; iPos[w * 3 + 1] = cy; iPos[w * 3 + 2] = bz - sink;
      iSize[w * 3 + 0] = L; iSize[w * 3 + 1] = W; iSize[w * 3 + 2] = H;
      iRot[w] = a;
      // Use the original record index, independent of loading order or TIN filtering.
      const key = Math.imul(idx + 1, 0x9e3779b1);
      const hash = Math.imul(key ^ (key >>> 16), 0x85ebca6b) >>> 0;
      const style = (hash >>> 16) & 7;
      const paint = cx>-57400 && cx<-56700 && cy>3740 && cy<4260
        ? timberPaint(cx,cy,L,W,H,hash) : null;
      const t = paint ? 0 : records.type[idx];
      const rf = paint ? 1 : records.roof[idx];
      const timber = t === 0 || t === 3;
      const local = t===0 && cy>-20370 && cy<-18430 ? algardTimber(cx,cy,L,W,H,hash) : null;
      const wall = local?.wall || paint ||
        (timber && (hash & 3) === 0 ? TIMBER[(hash >>> 8) & 3] : WALLS[ci] || WALLS[1]);
      const roof = local?.roof || (paint ? ROOFS[cx<-57035 && (hash&3) ? 4 : 0]
        : ROOFS[rf === 0 ? (hash >>> 30) % 3 : hash >>> 29]);
      const shade = 0.85 + ((hash >>> 9) & 63) * 0.004;
      const offset = w * 4;
      for (let channel = 0; channel < 3; channel++) {
        iWallColor[offset + channel] = Math.min(255,wall[channel] * shade);
        iRoofColor[offset + channel] = roof[channel] * shade;
      }
      iWallColor[offset + 3] = t * 8 + style;
      // Shorten the ridge on hip roofs. Keep explicit flat roofs level.
      iRoofColor[offset + 3] = rf === 2 ? Math.min(249, Math.round(255 * W / L)) : 0;
      const pitch = 0.31 + ((hash >>> 20) & 63) * 0.004;
      iRoofH[w] = rf === 1 ? Math.min(pitch * W, 4.5) : rf === 2 ? Math.min(0.40 * W, 3.5) : 0;
      if (cx < bxMin) bxMin = cx; if (cy < byMin) byMin = cy;
      if (cx > bxMax) bxMax = cx; if (cy > byMax) byMax = cy;
      w += 1;
    }
    if (!w) return 0;
    const cellCx = (bxMin + bxMax) / 2, cellCy = (byMin + byMax) / 2;
    const radius = Math.hypot(bxMax - cellCx, byMax - cellCy) + 60;
    const ig = new THREE.InstancedBufferGeometry();
    ig.setIndex(houseGeom.index);
    ig.setAttribute('position', houseGeom.getAttribute('position'));
    ig.setAttribute('normal', houseGeom.getAttribute('normal'));
    ig.setAttribute('aPart', houseGeom.getAttribute('aPart'));
    for (const [name, array] of Object.entries({ iPos, iSize, iRot, iWallColor, iRoofColor, iRoofH })) {
      const size = array.length / m;
      ig.setAttribute(name, new THREE.InstancedBufferAttribute(array.subarray(0, w * size), size, array instanceof Uint8Array));
    }
    ig.instanceCount = w;
    const mesh = new THREE.Mesh(ig, material);
    mesh.frustumCulled = false;
    group.add(mesh);
    return { mesh, cx: cellCx, cy: cellCy, radius, bytes: m * 40 };
  }

  function addCell(...args) {
    const cell = buildCell(...args);
    if (!cell) return 0;
    cells.push(cell);
    return cell.mesh.geometry.instanceCount;
  }

  // Keep the compact footprint index for tree placement. Create the much
  // larger render buffers only for visible bins, nearest first.
  function stream(house, records, bins, total) {
    source = { house, records, bins, box: new THREE.Box3() };
    stats.total = total;
    invalidate();
  }

  function updateStream(camera, frustum, range) {
    const { box, bins, house, records } = source;
    const pending = [];
    const exag = uniforms.uExag.value;
    let bytes = 0, instances = 0;
    for (const bin of bins) {
      box.min.set(bin.x0, bin.y0, -100);
      box.max.set(bin.x1, bin.y1, elevationMax * exag + bin.height + 5);
      const distance = box.distanceToPoint(camera.position);
      const visible = distance < range && frustum.intersectsBox(box) &&
        !roadTerrain?.occluded?.(camera.position, bin, bin.top*exag + bin.height + 5, exag);
      if (bin.cell && distance > range + 3000) {
        group.remove(bin.cell.mesh);
        bin.cell.mesh.geometry.dispose();
        bin.cell = null;
      }
      if (!bin.cell) {
        if (visible) {
          bin.distance = distance;
          pending.push(bin);
        }
        continue;
      }
      const cell = bin.cell;
      cell.mesh.visible = visible;
      if (visible) roadTerrain?.drape(cell);
      instances += bin.ids.length;
      bytes += cell.bytes;
    }
    pending.sort((a,b) => a.distance-b.distance);
    const start = performance.now();
    let built = 0;
    for (const bin of pending) {
      if (built && (built >= 8 || performance.now()-start >= 3)) break;
      bin.cell = buildCell(house, records, bin.ids);
      roadTerrain?.drape(bin.cell);
      instances += bin.ids.length;
      bytes += bin.cell.bytes;
      built++;
    }
    stats.pending = pending.length-built;
    stats.instances = instances;
    stats.bytes = bytes;
    if (stats.pending) invalidate();
  }

  function cull({ camera, frustum, rangeMetres }) {
    if (!group.visible || !cellSphere) return;
    if (source) return updateStream(camera, frustum, rangeMetres);
    const halfHeight = elevationMax * uniforms.uExag.value * 0.5;
    for (const cell of cells) {
      cellSphere.center.set(cell.cx, cell.cy, halfHeight);
      cellSphere.radius = cell.radius + halfHeight + 30;
      const dist = camera.position.distanceTo(cellSphere.center);
      cell.mesh.visible = dist - cell.radius < rangeMetres && frustum.intersectsSphere(cellSphere);
      if (cell.mesh.visible) roadTerrain?.drape(cell);
    }
  }

  function setRange(rangeMetres) {
    uniforms.uFadeFar.value = rangeMetres;
    uniforms.uFadeNear.value = computeFadeRange(rangeMetres, {
      bandMetres: BUILDING_FADE_BAND_METRES,
      floorFraction: BUILDING_FADE_FLOOR_FRACTION,
    });
  }

  return {
    addCell, stream, cull, setRange,
    setVisible(visible) { group.visible = visible; },
    setExaggeration(value) { uniforms.uExag.value = value; },
  };
}

export function createBuildingSystem({
  roadTerrain, invalidate = () => {}, THREE, buildingsGroup, buildingUniforms,
  buildingMaterial, elevationMax = 14835, obstacles = null,
}) {
  const { addCell, stream, ...layer } = createBuildingLayer({
    THREE, group: buildingsGroup, uniforms: buildingUniforms, material: buildingMaterial,
    elevationMax, roadTerrain, invalidate,
  });
  let landmarks, loadingLandmarks;
  return {
    ...layer,
    cull(view) {
      layer.cull(view);
      if (!buildingsGroup.visible) return;
      if (landmarks) return landmarks(view);
      if (!loadingLandmarks && nearLandmarks(view)) {
        loadingLandmarks = import('./landmarks/layer.js').then(({createLandmarkLayer}) => {
          landmarks = createLandmarkLayer(THREE, buildingsGroup, buildingUniforms, roadTerrain, invalidate);
          invalidate();
        });
      }
    },
    async load() {
      const [{ makeHouseGeometry }, { n, records, bins, grid }] = await Promise.all([
        import('./geometry-builders.js'),
        readAsset('buildings.bin').then(ab => prepareLayer('buildings', ab, {}, prepareBuildings)),
      ]);
      // Forest placement only needs the grid, so it can start before the meshes.
      obstacles?.setBuildings(grid);
      stream(makeHouseGeometry(), records, bins, n);
      document.getElementById('hud').insertAdjacentHTML('beforeend',
        '<br>buildings: ' + n.toLocaleString() + ' in ' + bins.length + ' cells');
    },
  };
}

export function prepareBuildings(buffer) {
  const cellSize = 2000;
  const { n, records, bins } = parseBuildingsBuffer(buffer, cellSize);
  omitReplacedBuildings(records, bins, cellSize);
  const areas = [];
  for (const ids of bins.values()) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, height = 0, top = 0;
    for (const i of ids) {
      const pad = (records.length[i] + records.width[i]) * 0.5;
      x0 = Math.min(x0, records.cx[i]-pad);
      x1 = Math.max(x1, records.cx[i]+pad);
      y0 = Math.min(y0, records.cy[i]-pad);
      y1 = Math.max(y1, records.cy[i]+pad);
      height = Math.max(height, records.height[i]+5);
      top = Math.max(top, records.bz[i]);
    }
    areas.push({ ids: new Uint32Array(ids), x0, x1, y0, y1, height, top,
      cx: (x0+x1)/2, cy: (y0+y1)/2, radius: Math.max(x1-x0, y1-y0)/2 });
  }
  return { n, records, bins: areas, grid: buildBuildingGrid(records, n) };
}
