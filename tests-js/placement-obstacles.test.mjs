import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPlacementObstacles, buildBuildingGrid, obstacleWindow } from '../src/client/services/placement-obstacles.js';

import { couldBeBlocked, isBlocked } from '../src/client/core/obstacles-query.js';

/**
 * Builds a minimal road grid with a single segment classified as the widest
 * road class (index 0, half-width 6.5 m). The grid is 1 cell × 1 cell at the
 * origin so the obstacle lookup logic for the 3x3 neighbourhood is exercised
 * without needing real OSM data.
 */
function makeSingleRoadGrid() {
  const segAx = new Float32Array([0]);
  const segAy = new Float32Array([0]);
  const segBx = new Float32Array([100]);
  const segBy = new Float32Array([0]);
  const segCls = new Uint8Array([0]);
  return {
    cellStarts: new Uint32Array([0, 1]), cellSegIdx: new Int32Array([0]),
    segAx, segAy, segBx, segBy, segCls,
    gridW: 1, gridH: 1, cellSize: 100, xMinC: 0, yMinC: 0,
  };
}

test('couldBeBlocked returns false when neither roads nor buildings are loaded', () => {
  const obs = {roads: null, buildings: null};
  assert.equal(couldBeBlocked(obs, 123, 456), false);
});

test('couldBeBlocked returns true near a road segment cell, false far away', () => {
  const obs = {roads: makeSingleRoadGrid(), buildings: null};
  // Inside the cell — 3x3 neighbourhood includes the cell with the segment
  assert.equal(couldBeBlocked(obs, 50, 50), true);
  // Far outside the grid — outside the 3x3 neighbourhood, all cells out of range
  assert.equal(couldBeBlocked(obs, 10000, 10000), false);
});

test('couldBeBlocked agrees with isBlocked semantics for clear areas (no false negatives)', () => {
  const obs = {roads: makeSingleRoadGrid(), buildings: null};
  // Any point isBlocked() flags must also satisfy couldBeBlocked() — otherwise
  // a seed near a road would skip the per-instance check and miss real hits.
  // Sample a few points inside the road's segment span:
  for (const [x, y] of [[10, 0], [50, 0], [90, 0]]) {
    if (isBlocked(obs, x, y)) {
      assert.equal(couldBeBlocked(obs, x, y), true, `couldBeBlocked must be true wherever isBlocked is, at (${x},${y})`);
    }
  }
});


test('forest placement waits for both indexes and supports worker restarts', async () => {
  const service = createPlacementObstacles();
  let ready = false;
  service.ready.then(() => { ready = true; });
  service.setRoads(makeSingleRoadGrid());
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ready, false);
  const records = {cx:[500], cy:[500], width:[4], length:[10], angle:[0]};
  service.setBuildings(buildBuildingGrid(records, 1));
  const snapshot = structuredClone(await service.ready);
  assert.equal(isBlocked(snapshot, 50, 0), true);
  assert.equal(isBlocked(snapshot, 500, 500), true);
  snapshot.roads.segAx[0] = 10;
  assert.equal((await service.ready).roads.segAx[0], 0);
});


test('placement includes road margins and rotated building corners in adjacent cells', () => {
  const roads = makeSingleRoadGrid();
  assert.equal(isBlocked({ roads }, 50, -8), true);
  assert.equal(isBlocked({ roads }, 50, -8.1), false);
  assert.equal(isBlocked({ roads }, 106, 0), true);
  roads.segAy[0] = roads.segBy[0] = 93.4;
  assert.equal(isBlocked({ roads }, 50, 101), true);
  assert.equal(isBlocked({ roads }, 50, 101.5), false);

  const records = { cx: [0], cy: [0], width: [10], length: [10], angle: [Math.PI / 4] };
  const buildings = buildBuildingGrid(records, 1, 15);
  assert.equal(isBlocked({ buildings }, 9.1, 0), true);
  assert.equal(isBlocked({ buildings }, 9.3, 0), false);
  assert.equal(isBlocked({ buildings }, 6.6, 6.6), false);
});

test('transferable obstacle windows match regional queries and keep restart data intact', async () => {
  const { buildRoadGridData } = await import('../src/client/core/road-grid.js');
  const roads = buildRoadGridData([[-600,30,600,30],[],[],[28,-600,28,600],[]], {
    centerX:0, centerY:0, src: { xMin:-2500, yMin:-2100, xMax:2500, yMax:2400 },
  }).placement;
  const records = {
    cx: new Float32Array([-2410,301,-90,2290]), cy: new Float32Array([-2000,-300,0,2100]),
    width: new Float32Array(4).fill(14), length: new Float32Array(4).fill(16),
    angle: new Float32Array([0,0.3,0.7,1]),
  };
  const full = { roads, buildings: buildBuildingGrid(records,4) };
  for (const x of [0,-2100,2100,0]) {
    const { data, transfer } = obstacleWindow(full,x,0,400);
    const local = structuredClone(data,{ transfer });
    assert.ok(local.roads.gridW < roads.gridW);
    for (let dx=-450; dx<=450; dx+=15) {
      for (let y=-450; y<=450; y+=15) {
        assert.equal(isBlocked(local,x+dx,y), isBlocked(full,x+dx,y));
        assert.equal(couldBeBlocked(local,x+dx,y), couldBeBlocked(full,x+dx,y));
      }
    }
  }
  assert.equal(isBlocked(full,0,30), true);
});
