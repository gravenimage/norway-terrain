/** Forest placement queries on compact road and building grids. Each cell
 * occupies [cellStarts[i], cellStarts[i+1]) in the corresponding index array. */
import { ROAD_HALF_W } from './constants.js';

function distSqPointSeg(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const L2 = Math.max(dx * dx + dy * dy, 1e-6);
  let t = ((px - ax) * dx + (py - ay) * dy) / L2;
  if (t < 0) t = 0; else if (t > 1) t = 1;
  const rx = px - (ax + dx * t);
  const ry = py - (ay + dy * t);
  return rx * rx + ry * ry;
}

/**
 * True when (x, y) is within roadMargin of any road segment (using its class
 * half-width) or within buildingMargin of any building's oriented rectangular
 * footprint.
 */
export function isBlocked(state, x, y, roadMargin = 1.5, buildingMargin = 1.5) {
  const { roads, buildings } = state;
  if (roads) {
    const { segAx, segAy, segBx, segBy, segCls, cellSegIdx, cellStarts, gridW, gridH, cellSize, xMinC, yMinC } = roads;
    // Road bounds already include the class half-width. Only the extra
    // clearing margin can cross the current grid cell. Roads on the outer
    // boundary can extend beyond the grid, so include that edge cell.
    const gx0 = Math.max(0, Math.min(gridW - 1, Math.floor((x - xMinC - roadMargin) / cellSize)));
    const gy0 = Math.max(0, Math.min(gridH - 1, Math.floor((y - yMinC - roadMargin) / cellSize)));
    const gx1 = Math.min(gridW - 1, Math.max(0, Math.floor((x - xMinC + roadMargin) / cellSize)));
    const gy1 = Math.min(gridH - 1, Math.max(0, Math.floor((y - yMinC + roadMargin) / cellSize)));
    for (let gy = gy0; gy <= gy1; gy++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const cellIdx = gy * gridW + gx;
        const start = cellStarts[cellIdx];
        const end = cellStarts[cellIdx + 1];
        for (let k = start; k < end; k += 1) {
          const idx = cellSegIdx[k];
          const halfW = ROAD_HALF_W[segCls[idx]] + roadMargin;
          const limit = halfW * halfW;
          if (distSqPointSeg(x, y, segAx[idx], segAy[idx], segBx[idx], segBy[idx]) <= limit) {
            return true;
          }
        }
      }
    }
  }
  if (buildings) {
    const { recCx, recCy, recAngle, recLength, recWidth, cellBldIdx, cellStarts, gridW, gridH, cellSize, xMin, yMin } = buildings;
    // The extra margin is applied on both local axes. A rotated corner
    // can therefore extend sqrt(2) times that distance from the footprint.
    const pad = Math.SQRT2 * buildingMargin;
    const gx0 = Math.max(0, Math.floor((x - xMin - pad) / cellSize));
    const gy0 = Math.max(0, Math.floor((y - yMin - pad) / cellSize));
    const gx1 = Math.min(gridW - 1, Math.floor((x - xMin + pad) / cellSize));
    const gy1 = Math.min(gridH - 1, Math.floor((y - yMin + pad) / cellSize));
    for (let gy = gy0; gy <= gy1; gy++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const cellIdx = gy * gridW + gx;
        const start = cellStarts[cellIdx];
        const end = cellStarts[cellIdx + 1];
        for (let k = start; k < end; k += 1) {
          const idx = cellBldIdx[k];
          const dx = x - recCx[idx], dy = y - recCy[idx];
          const halfL = recLength[idx] * 0.5 + buildingMargin;
          const halfWB = recWidth[idx] * 0.5 + buildingMargin;
          if (dx * dx + dy * dy > halfL * halfL + halfWB * halfWB) continue;
          const ca = Math.cos(recAngle[idx]), sa = Math.sin(recAngle[idx]);
          const lx = ca * dx + sa * dy;
          const ly = ca * dy - sa * dx;
          if (Math.abs(lx) <= halfL && Math.abs(ly) <= halfWB) return true;
        }
      }
    }
  }
  return false;
}

/**
 * Cheap pre-check: true if any road or building exists in the 3x3 grid
 * neighbourhood around (x, y). Skips per-segment math entirely so it is the
 * appropriate first cull for forest seeds in wilderness.
 */
export function couldBeBlocked(state, x, y) {
  const { roads, buildings } = state;
  if (roads) {
    const { cellStarts, gridW, gridH, cellSize, xMinC, yMinC } = roads;
    const gxCenter = Math.floor((x - xMinC) / cellSize);
    const gyCenter = Math.floor((y - yMinC) / cellSize);
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        const gx = gxCenter + dx;
        const gy = gyCenter + dy;
        if (gx < 0 || gy < 0 || gx >= gridW || gy >= gridH) continue;
        const cellIdx = gy * gridW + gx;
        if (cellStarts[cellIdx + 1] > cellStarts[cellIdx]) return true;
      }
    }
  }
  if (buildings) {
    const { cellStarts, gridW, gridH, cellSize, xMin, yMin } = buildings;
    const gxCenter = Math.floor((x - xMin) / cellSize);
    const gyCenter = Math.floor((y - yMin) / cellSize);
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        const gx = gxCenter + dx;
        const gy = gyCenter + dy;
        if (gx < 0 || gy < 0 || gx >= gridW || gy >= gridH) continue;
        const cellIdx = gy * gridW + gx;
        if (cellStarts[cellIdx + 1] > cellStarts[cellIdx]) return true;
      }
    }
  }
  return false;
}
