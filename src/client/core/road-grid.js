/** Shared OSM2 parsing and compact road index for terrain, placement and TIN markings. */
import { assertMagic, concatFloat32 } from './binary.js';
import { indexCells } from './spatial-grid.js';

import { ROAD_HALF_W } from './constants.js';

export const ROAD_CONTRACT = Object.freeze({
  magic: 'OSM2',
  units: 'metres',
  classes: '0..4 roads, 5 kommune boundaries',
});

/** Compute fallback world bounds from parsed road segment endpoints. */
function boundsFromSegments(segsByClass) {
  let xMin = Infinity;
  let yMin = Infinity;
  let xMax = -Infinity;
  let yMax = -Infinity;
  for (const segs of segsByClass) {
    for (let i = 0; i < segs.length; i += 2) {
      const x = segs[i];
      const y = segs[i + 1];
      if (x < xMin) xMin = x;
      if (x > xMax) xMax = x;
      if (y < yMin) yMin = y;
      if (y > yMax) yMax = y;
    }
  }
  if (!Number.isFinite(xMin)) return { xMin: 0, yMin: 0, xMax: 1, yMax: 1 };
  return { xMin, yMin, xMax, yMax };
}

/**
 * Parse an OSM2 road/town binary with no THREE dependency.
 * Returns `{ nGroups, centerX, centerY, segsByClass, townGroups, totalSegs,
 * townSegs }`; `segsByClass[0..4]` are Float32Array road segment endpoints
 * `[ax, ay, bx, by]`, and `townGroups` keeps kommune boundary xyz vertices.
 */
export function parseRoadsBuffer(buffer) {
  const view = new DataView(buffer);
  assertMagic(view, ROAD_CONTRACT.magic);
  let off = 4;
  const nGroups = view.getUint32(off, true); off += 4;
  const centerX = view.getFloat64(off, true); off += 8;
  const centerY = view.getFloat64(off, true); off += 8;
  let totalSegs = 0;
  let townSegs = 0;
  const segsByClass = [[], [], [], [], []];
  const townGroups = [];

  for (let g = 0; g < nGroups; g += 1) {
    const cls = view.getUint8(off); off += 4;
    const n = view.getUint32(off, true); off += 4;
    const verts = new Float32Array(buffer, off, n * 3);
    off += n * 3 * 4;
    if (cls === 5) {
      townGroups.push({ cls, n, verts });
      townSegs += n / 2;
    } else if (cls >= 0 && cls <= 4) {
      const m = (n / 2) | 0;
      const out = new Float32Array(m * 4);
      for (let k = 0; k < m; k += 1) {
        out[k * 4 + 0] = verts[k * 6 + 0];
        out[k * 4 + 1] = verts[k * 6 + 1];
        out[k * 4 + 2] = verts[k * 6 + 3];
        out[k * 4 + 3] = verts[k * 6 + 4];
      }
      segsByClass[cls] = segsByClass[cls].length
        ? concatFloat32([segsByClass[cls], out])
        : out;
      totalSegs += m;
    }
  }

  return { nGroups, centerX, centerY, segsByClass, townGroups, totalSegs, townSegs };
}

export function prepareRoads(buffer, options) {
  const { segsByClass, townGroups, townSegs } = parseRoadsBuffer(buffer);
  return { ...buildRoadGridData(segsByClass, options), townGroups, townSegs };
}

/** The main viewer supplies its DEM extent. TIN uses the road extent. */
export function buildRoadGridData(segsByClass, { src, centerX, centerY, cell = 100 } = {}) {
  const fallbackBounds = src ? null : boundsFromSegments(segsByClass);
  const xMinC = src ? src.xMin - centerX : fallbackBounds.xMin;
  const yMinC = src ? src.yMin - centerY : fallbackBounds.yMin;
  const W = src ? src.xMax - src.xMin : Math.max(1, fallbackBounds.xMax - fallbackBounds.xMin);
  const H = src ? src.yMax - src.yMin : Math.max(1, fallbackBounds.yMax - fallbackBounds.yMin);
  const gridW = Math.ceil(W / cell);
  const gridH = Math.ceil(H / cell);

  let N = 0;
  for (let cls = 0; cls < 5; cls += 1) N += (segsByClass[cls].length / 4) | 0;

  const segAx = new Float32Array(N);
  const segAy = new Float32Array(N);
  const segBx = new Float32Array(N);
  const segBy = new Float32Array(N);
  const segCls = new Uint8Array(N);
  {
    let i = 0;
    for (let cls = 0; cls < 5; cls += 1) {
      const arr = segsByClass[cls];
      const m = (arr.length / 4) | 0;
      for (let k = 0; k < m; k += 1) {
        segAx[i] = arr[k * 4 + 0];
        segAy[i] = arr[k * 4 + 1];
        segBx[i] = arr[k * 4 + 2];
        segBy[i] = arr[k * 4 + 3];
        segCls[i] = cls;
        i += 1;
      }
    }
  }

  const cellCount = gridW * gridH;
  // One coverage byte per cell for the regional overview. Approximate
  // paved area with half-cell steps; near views still use exact segments.
  const overview = src ? new Uint8Array(cellCount) : null;
  if (overview) {
    for (let i = 0; i < N; i++) {
      const dx = segBx[i]-segAx[i], dy = segBy[i]-segAy[i];
      const length = Math.sqrt(dx*dx + dy*dy);
      const steps = Math.min(2*(gridW+gridH), Math.max(1, Math.ceil(2*length/cell)));
      const weight = Math.round(255 * 2*ROAD_HALF_W[segCls[i]] * length / (steps*cell*cell));
      for (let step = 0; step < steps; step++) {
        const f = (step+0.5)/steps;
        const x = Math.floor((segAx[i]+f*dx-xMinC)/cell);
        const y = Math.floor((segAy[i]+f*dy-yMinC)/cell);
        if (x<0 || y<0 || x>=gridW || y>=gridH) continue;
        const id = y*gridW+x;
        overview[id] = Math.min(255, overview[id]+weight);
      }
    }
  }
  let maxCellCount = 0;
  const { starts, indices } = indexCells(cellCount, add => {
    for (let i = 0; i < N; i += 1) {
      const cls = segCls[i];
      const hw = ROAD_HALF_W[cls];
      const minX = Math.min(segAx[i], segBx[i]) - hw;
      const maxX = Math.max(segAx[i], segBx[i]) + hw;
      const minY = Math.min(segAy[i], segBy[i]) - hw;
      const maxY = Math.max(segAy[i], segBy[i]) + hw;
      let cx0 = Math.floor((minX - xMinC) / cell);
      let cx1 = Math.floor((maxX - xMinC) / cell);
      let cy0 = Math.floor((minY - yMinC) / cell);
      let cy1 = Math.floor((maxY - yMinC) / cell);
      if (cx1 < 0 || cy1 < 0 || cx0 >= gridW || cy0 >= gridH) continue;
      if (cx0 < 0) cx0 = 0;
      if (cx1 >= gridW) cx1 = gridW - 1;
      if (cy0 < 0) cy0 = 0;
      if (cy1 >= gridH) cy1 = gridH - 1;
      for (let cy = cy0; cy <= cy1; cy += 1) {
        for (let cx = cx0; cx <= cx1; cx += 1) {
          add(cy * gridW + cx, i);
        }
      }
    }
  });
  const totalRefs = indices.length;
  const refsTexW = 2048;
  const refsTexH = Math.max(1, Math.ceil(totalRefs / refsTexW));
  const refsData = new Float32Array(refsTexW * refsTexH * 4);
  const clsData = new Uint8Array(refsTexW * refsTexH);
  const gridData = new Float32Array(gridW * gridH * 2);

  let p = 0;
  for (let c = 0; c < cellCount; c += 1) {
    const count = starts[c + 1] - starts[c];
    maxCellCount = Math.max(maxCellCount, count);
    // Segments are inserted in class order. Cap only the GPU loop.
    const lim = Math.min(count, 128);
    gridData[c * 2] = p;
    gridData[c * 2 + 1] = lim;
    for (let kk = 0; kk < lim; kk++) {
      const idx = indices[starts[c] + kk];
      refsData[p * 4 + 0] = segAx[idx];
      refsData[p * 4 + 1] = segAy[idx];
      refsData[p * 4 + 2] = segBx[idx];
      refsData[p * 4 + 3] = segBy[idx];
      clsData[p] = segCls[idx];
      p += 1;
    }
  }

  return {
    totalSegs: N, overview, gridData, refsData, clsData, gridW, gridH,
    refsTexW, refsTexH, xMinC, yMinC, cell, maxCellCount, totalRefs,
    placement: { cellStarts: starts, cellSegIdx: indices, segAx, segAy, segBx, segBy,
      segCls, gridW, gridH, cellSize: cell, xMinC, yMinC },
  };
}
