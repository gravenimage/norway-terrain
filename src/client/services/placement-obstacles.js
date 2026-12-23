import { indexCells } from '../core/spatial-grid.js';

/** Wait for both compact indexes before expanding trees. Keep the originals
 * for worker restarts. Transfer only a local window to the forest worker. */
export function createPlacementObstacles() {
  let setRoads, setBuildings;
  const roads = new Promise(resolve => { setRoads = resolve; });
  const buildings = new Promise(resolve => { setBuildings = resolve; });
  const ready = Promise.all([roads, buildings]).then(([roads, buildings]) => ({ roads, buildings }));
  return { ready, setRoads, setBuildings };
}

export function buildBuildingGrid(records, n, gridMetres = 200) {
  if (!n) return null;
  let xMin = Infinity, yMin = Infinity, xMax = -Infinity, yMax = -Infinity;
  for (let i = 0; i < n; i += 1) {
    const cx = records.cx[i];
    const cy = records.cy[i];
    const halfDiag = 0.5 * Math.hypot(records.length[i], records.width[i]);
    if (cx - halfDiag < xMin) xMin = cx - halfDiag;
    if (cy - halfDiag < yMin) yMin = cy - halfDiag;
    if (cx + halfDiag > xMax) xMax = cx + halfDiag;
    if (cy + halfDiag > yMax) yMax = cy + halfDiag;
  }
  const cellSize = gridMetres;
  const gridW = Math.max(1, Math.ceil((xMax - xMin) / cellSize));
  const gridH = Math.max(1, Math.ceil((yMax - yMin) / cellSize));
  const { starts, indices } = indexCells(gridW * gridH, add => {
    for (let i = 0; i < n; i += 1) {
      const cx = records.cx[i];
      const cy = records.cy[i];
      const halfDiag = 0.5 * Math.hypot(records.length[i], records.width[i]);
      let gx0 = Math.floor((cx - halfDiag - xMin) / cellSize);
      let gx1 = Math.floor((cx + halfDiag - xMin) / cellSize);
      let gy0 = Math.floor((cy - halfDiag - yMin) / cellSize);
      let gy1 = Math.floor((cy + halfDiag - yMin) / cellSize);
      if (gx0 < 0) gx0 = 0; if (gy0 < 0) gy0 = 0;
      if (gx1 >= gridW) gx1 = gridW - 1; if (gy1 >= gridH) gy1 = gridH - 1;
      for (let gy = gy0; gy <= gy1; gy += 1) {
        for (let gx = gx0; gx <= gx1; gx += 1) {
          add(gy * gridW + gx, i);
        }
      }
    }
  });
  return {
    recCx: records.cx, recCy: records.cy, recAngle: records.angle,
    recWidth: records.width, recLength: records.length,
    cellStarts: starts, cellBldIdx: indices, gridW, gridH, cellSize, xMin, yMin,
  };
}

// Copy contiguous rows of references, then gather the columns into fresh
// buffers. Duplicating a few boundary records avoids a per-record remap on
// the UI thread. Include the whole 3x3 precheck and tree jitter on each side.
function crop(grid, x, y, radius, road, transfer) {
  if (!grid) return null;
  const { cellSize, gridW, gridH, cellStarts } = grid;
  const xKey = road ? 'xMinC' : 'xMin', yKey = road ? 'yMinC' : 'yMin';
  const refs = road ? 'cellSegIdx' : 'cellBldIdx';
  const names = road ? ['segAx','segAy','segBx','segBy','segCls']
    : ['recCx','recCy','recWidth','recLength','recAngle'];
  const pad = radius + cellSize + 100;
  const left = Math.max(0, Math.floor((x-grid[xKey]-pad)/cellSize));
  const bottom = Math.max(0, Math.floor((y-grid[yKey]-pad)/cellSize));
  const width = Math.min(gridW, Math.floor((x-grid[xKey]+pad)/cellSize)+1)-left;
  const height = Math.min(gridH, Math.floor((y-grid[yKey]+pad)/cellSize)+1)-bottom;
  if (width <= 0 || height <= 0) return null;
  const starts = new Uint32Array(width*height+1);
  let count = 0;
  for (let row = 0; row < height; row++) {
    const start = (bottom+row)*gridW+left;
    const offset = count-cellStarts[start];
    for (let i = 0; i < width; i++) starts[row*width+i] = offset+cellStarts[start+i];
    count = offset+cellStarts[start+width];
  }
  starts[width*height] = count;
  const indices = new Uint32Array(count);
  const local = {
    [xKey]: grid[xKey]+left*cellSize, [yKey]: grid[yKey]+bottom*cellSize,
    gridW: width, gridH: height, cellSize, cellStarts: starts, [refs]: indices,
  };
  transfer.push(starts.buffer, indices.buffer);
  for (let row = 0; row < height; row++) {
    const start = (bottom+row)*gridW+left;
    indices.set(grid[refs].subarray(cellStarts[start],cellStarts[start+width]), starts[row*width]);
  }
  for (const name of names) {
    const values = grid[name];
    const column = new values.constructor(count);
    for (let i = 0; i < count; i++) column[i] = values[indices[i]];
    local[name] = column;
    transfer.push(column.buffer);
  }
  for (let i = 0; i < count; i++) indices[i] = i;
  return local;
}

export function obstacleWindow(state, x, y, radius) {
  const transfer = [];
  const roads = crop(state?.roads, x, y, radius, true, transfer);
  const buildings = crop(state?.buildings, x, y, radius, false, transfer);
  return { x, y, radius, transfer, data: { roads, buildings } };
}
