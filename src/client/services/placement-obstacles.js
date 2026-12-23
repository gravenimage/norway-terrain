import { indexCells } from '../core/spatial-grid.js';

/** Wait for both compact indexes before expanding trees. Keep the originals
 * for worker restarts. postMessage clones the typed arrays once per worker. */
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
