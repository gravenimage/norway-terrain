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
    const gxCenter = Math.floor((x - xMinC) / cellSize);
    const gyCenter = Math.floor((y - yMinC) / cellSize);
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        const gx = gxCenter + dx;
        const gy = gyCenter + dy;
        if (gx < 0 || gy < 0 || gx >= gridW || gy >= gridH) continue;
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
    const gxCenter = Math.floor((x - xMin) / cellSize);
    const gyCenter = Math.floor((y - yMin) / cellSize);
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        const gx = gxCenter + dx;
        const gy = gyCenter + dy;
        if (gx < 0 || gy < 0 || gx >= gridW || gy >= gridH) continue;
        const cellIdx = gy * gridW + gx;
        const start = cellStarts[cellIdx];
        const end = cellStarts[cellIdx + 1];
        for (let k = start; k < end; k += 1) {
          const idx = cellBldIdx[k];
          const cx = recCx[idx];
          const cy = recCy[idx];
          const ang = recAngle[idx];
          const ca = Math.cos(-ang);
          const sa = Math.sin(-ang);
          const lx = ca * (x - cx) - sa * (y - cy);
          const ly = sa * (x - cx) + ca * (y - cy);
          const halfL = recLength[idx] * 0.5 + buildingMargin;
          const halfWB = recWidth[idx] * 0.5 + buildingMargin;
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
