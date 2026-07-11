/**
 * @file Tests for the pure functions in tin-lod.js: availability-index parsing, LRU
 * eviction ordering, projected screen size, desired-set quadtree traversal, cached-
 * ancestor candidate substitution, and dedupe-cover selection. None of these import
 * THREE, so a fake index/camera/cache (plain objects and callbacks) stands in for the
 * real tile source and camera, per docs/plans/2026-07-04-tin-wireframe/04-client-viewer.md
 * (D5) and src/client/core/* testability conventions.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

test('parseAvailability + hasTile gate lookups to the meta.json tiles index', async () => {
  const { parseAvailability, hasTile } = await import('../src/tin/tin-lod.js');
  const tilesIndex = { 6: ['26_14', '26_15'], 5: ['13_7'] };
  const availability = parseAvailability(tilesIndex);

  assert.equal(hasTile(availability, 6, 26, 14), true);
  assert.equal(hasTile(availability, 6, 26, 15), true);
  assert.equal(hasTile(availability, 6, 26, 16), false);
  assert.equal(hasTile(availability, 5, 13, 7), true);
  assert.equal(hasTile(availability, 4, 0, 0), false); // z4 absent entirely
});

test('parseAvailability handles string-keyed zoom levels from JSON.parse', async () => {
  const { parseAvailability, hasTile } = await import('../src/tin/tin-lod.js');
  const tilesIndex = JSON.parse('{"6":["1_1"]}');
  const availability = parseAvailability(tilesIndex);
  assert.equal(hasTile(availability, 6, 1, 1), true);
});

test('selectLruEvictions returns the oldest-lastUsed keys beyond maxEntries', async () => {
  const { selectLruEvictions } = await import('../src/tin/tin-lod.js');
  const entries = new Map([
    ['a', { lastUsed: 100 }],
    ['b', { lastUsed: 300 }],
    ['c', { lastUsed: 200 }],
    ['d', { lastUsed: 400 }],
  ]);
  assert.deepEqual(selectLruEvictions(entries, 2), ['a', 'c']);
});

test('selectLruEvictions returns nothing when under the cap', async () => {
  const { selectLruEvictions } = await import('../src/tin/tin-lod.js');
  const entries = new Map([['a', { lastUsed: 1 }], ['b', { lastUsed: 2 }]]);
  assert.deepEqual(selectLruEvictions(entries, 5), []);
  assert.deepEqual(selectLruEvictions(entries, 2), []);
});

test('projectedSizePx matches the terrain-lod.js formula for known inputs', async () => {
  const { projectedSizePx } = await import('../src/tin/tin-lod.js');
  // fovYDeg=90 -> tan(45deg)=1 -> halfH = distance; size/(2*halfH)*viewportHeight
  const px = projectedSizePx({ size: 500, distance: 1000, fovYDeg: 90, viewportHeight: 800 });
  assert.ok(Math.abs(px - 200) < 1e-6, `expected ~200, got ${px}`);
});

test('projectedSizePx clamps distance to at least 1 to avoid division blowups', async () => {
  const { projectedSizePx } = await import('../src/tin/tin-lod.js');
  const atZero = projectedSizePx({ size: 100, distance: 0, fovYDeg: 90, viewportHeight: 800 });
  const atOne = projectedSizePx({ size: 100, distance: 1, fovYDeg: 90, viewportHeight: 800 });
  assert.equal(atZero, atOne);
});

test('CSS viewport height keeps LOD refinement independent of device pixel ratio', async () => {
  const { computeDesiredSet, cssViewportHeight, projectedSizePx } = await import('../src/tin/tin-lod.js');
  const renderers = [
    { domElement: { clientHeight: 800, height: 800 }, getPixelRatio: () => 1 },
    { domElement: { clientHeight: 800, height: 1600 }, getPixelRatio: () => 2 },
  ];
  const available = new Set([
    '0_0_0',
    '1_0_0', '1_1_0', '1_0_1', '1_1_1',
  ]);

  const desiredAtEachDpr = renderers.map((renderer) => computeDesiredSet({
    maxZ: 1,
    hasTileFn: (z, x, y) => available.has(`${z}_${x}_${y}`),
    tileBoundsFn: (z, x, y) => ({ z, x, y, size: 64 }),
    inFrustumFn: () => true,
    projectedSizePxFn: (bounds) => projectedSizePx({
      size: bounds.size,
      distance: 100,
      fovYDeg: 90,
      viewportHeight: cssViewportHeight(renderer),
    }),
    // 800 CSS px projects the root to 256 px (SSE 4), so it must not refine.
    // The old DPR-scaled 1600 px height produced SSE 8 and refined on DPR 2.
    ssePx: 5,
  }));

  assert.equal(cssViewportHeight(renderers[0]), 800);
  assert.equal(cssViewportHeight(renderers[1]), 800);
  assert.deepEqual(desiredAtEachDpr, [
    [{ z: 0, x: 0, y: 0 }],
    [{ z: 0, x: 0, y: 0 }],
  ]);
});

test('CSS viewport height falls back to backing-buffer height divided by DPR', async () => {
  const { cssViewportHeight } = await import('../src/tin/tin-lod.js');
  const renderer = {
    domElement: { clientHeight: 0, height: 1500 },
    getPixelRatio: () => 2,
  };
  assert.equal(cssViewportHeight(renderer), 750);
});

test('computeDesiredSet refines fully-covered subtrees and stops at missing children or low SSE', async () => {
  const { computeDesiredSet } = await import('../src/tin/tin-lod.js');

  // Availability index for a tiny synthetic quadtree:
  //   z0: (0,0)
  //   z1: (0,0),(1,0),(0,1),(1,1)               <- all 4 children of z0 present
  //   z2: children of z1 (0,0): (0,0),(1,0),(0,1),(1,1) all present
  //   z2: children of z1 (1,0): (2,0),(3,0),(2,1) present, (3,1) MISSING
  //   z2: children of z1 (0,1) and (1,1): none present (irrelevant, see projectedSizePxFn)
  const avail = new Set([
    '0_0_0',
    '1_0_0', '1_1_0', '1_0_1', '1_1_1',
    '2_0_0', '2_1_0', '2_0_1', '2_1_1', // children of z1 (0,0)
    '2_2_0', '2_3_0', '2_2_1',          // children of z1 (1,0), missing 2_3_1
  ]);
  const hasTileFn = (z, x, y) => avail.has(`${z}_${x}_${y}`);
  const tileBoundsFn = (z, x, y) => ({ z, x, y, size: 100 / 2 ** z });
  const inFrustumFn = () => true;

  // High screenPx for (0,0,0) and z1 (0,0) [x=0,y=0] and z1 (1,0) [x=1,y=0] so they
  // attempt to refine; low screenPx for z1 (0,1) and (1,1) so they stay leaves
  // regardless of child availability.
  const projectedSizePxFn = (b) => {
    if (b.z === 0) return 10000;
    if (b.z === 1 && b.x === 0 && b.y === 0) return 10000;
    if (b.z === 1 && b.x === 1 && b.y === 0) return 10000;
    return 1;
  };

  const desired = computeDesiredSet({
    maxZ: 2,
    hasTileFn,
    tileBoundsFn,
    inFrustumFn,
    projectedSizePxFn,
    ssePx: 10, // refine when screenPx/64 > 10, i.e. screenPx > 640
  });

  assert.deepEqual(desired, [
    { z: 2, x: 0, y: 0 },
    { z: 2, x: 1, y: 0 },
    { z: 2, x: 0, y: 1 },
    { z: 2, x: 1, y: 1 },
    { z: 1, x: 1, y: 0 }, // wanted to refine but a child (3,1) is missing -> stays desired
    { z: 1, x: 0, y: 1 }, // low SSE -> leaf
    { z: 1, x: 1, y: 1 }, // low SSE -> leaf
  ]);
});

test('computeDesiredSet never visits a tile absent from the availability index', async () => {
  const { computeDesiredSet } = await import('../src/tin/tin-lod.js');
  const desired = computeDesiredSet({
    maxZ: 6,
    hasTileFn: () => false, // root itself absent
    tileBoundsFn: (z, x, y) => ({ z, x, y, size: 1 }),
    inFrustumFn: () => true,
    projectedSizePxFn: () => 99999,
    ssePx: 1,
  });
  assert.deepEqual(desired, []);
});

test('resolveCandidates walks up to the nearest cached ancestor and advances each missing path one level', async () => {
  const { resolveCandidates } = await import('../src/tin/tin-lod.js');

  const cached = new Set(['1_0_0']); // only z1 (0,0) is cached
  const isCachedFn = (z, x, y) => cached.has(`${z}_${x}_${y}`);
  const requestCalls = [];
  const requestFn = (z, x, y) => requestCalls.push([z, x, y]);

  const desired = [
    { z: 2, x: 0, y: 0 }, // -> parent (1,0,0) cached
    { z: 2, x: 1, y: 0 }, // -> parent (1,0,0) cached (2,1,0)>>1 = (1,0,0)
    { z: 1, x: 1, y: 0 }, // -> no cached ancestor at all (walks to z0, still uncached)
  ];

  const candidates = resolveCandidates(desired, { isCachedFn, requestFn });

  assert.deepEqual(candidates, [
    { z: 2, x: 0, y: 0, tileZ: 1, tileX: 0, tileY: 0 },
    { z: 2, x: 1, y: 0, tileZ: 1, tileX: 0, tileY: 0 },
  ]);
  assert.deepEqual(requestCalls, [
    [2, 0, 0],
    [2, 1, 0],
    [0, 0, 0],
  ]);
});

test('resolveCandidates advances shared missing ancestor chains one coarse level per update', async () => {
  const { resolveCandidates } = await import('../src/tin/tin-lod.js');
  const desired = [
    { z: 3, x: 0, y: 0 },
    { z: 3, x: 1, y: 0 },
  ];
  const cached = new Set();

  function requestsForUpdate() {
    const calls = [];
    resolveCandidates(desired, {
      isCachedFn: (z, x, y) => cached.has(`${z}_${x}_${y}`),
      requestFn: (z, x, y) => calls.push([z, x, y]),
      hasTileFn: () => true,
    });
    return calls;
  }

  assert.deepEqual(requestsForUpdate(), [[0, 0, 0]]);
  cached.add('0_0_0');
  assert.deepEqual(requestsForUpdate(), [[1, 0, 0]]);
  cached.add('1_0_0');
  assert.deepEqual(requestsForUpdate(), [[2, 0, 0]]);
  cached.add('2_0_0');
  assert.deepEqual(requestsForUpdate(), [[3, 0, 0], [3, 1, 0]]);
});

test('resolveCandidates skips unavailable ancestors for sparse subset indexes', async () => {
  const { resolveCandidates } = await import('../src/tin/tin-lod.js');
  const requestCalls = [];
  resolveCandidates(
    [{ z: 5, x: 9, y: 17 }],
    {
      isCachedFn: () => false,
      requestFn: (z, x, y) => requestCalls.push([z, x, y]),
      hasTileFn: (z, x, y) => z === 5 && x === 9 && y === 17,
    },
  );
  assert.deepEqual(requestCalls, [[5, 9, 17]]);
});

test('resolveCandidates returns cached tiles directly without requesting them', async () => {
  const { resolveCandidates } = await import('../src/tin/tin-lod.js');
  const isCachedFn = () => true;
  const requestCalls = [];
  const candidates = resolveCandidates(
    [{ z: 3, x: 2, y: 1 }],
    { isCachedFn, requestFn: (...args) => requestCalls.push(args) }
  );
  assert.deepEqual(candidates, [{ z: 3, x: 2, y: 1, tileZ: 3, tileX: 2, tileY: 1 }]);
  assert.deepEqual(requestCalls, []);
});

test('dedupeCover collapses duplicate ancestor substitutions and skips descendants of a kept tile', async () => {
  const { dedupeCover } = await import('../src/tin/tin-lod.js');

  const candidates = [
    { z: 2, x: 0, y: 0, tileZ: 1, tileX: 0, tileY: 0 }, // A: kept
    { z: 2, x: 1, y: 0, tileZ: 1, tileX: 0, tileY: 0 }, // B: same substituted tile as A -> dropped
    { z: 2, x: 0, y: 0, tileZ: 2, tileX: 0, tileY: 0 }, // C: child of A's tile -> already covered -> dropped
    { z: 2, x: 5, y: 5, tileZ: 2, tileX: 5, tileY: 5 }, // D: independent -> kept
  ];

  const kept = dedupeCover(candidates);

  assert.deepEqual(kept, [
    { z: 2, x: 0, y: 0, tileZ: 1, tileX: 0, tileY: 0 },
    { z: 2, x: 5, y: 5, tileZ: 2, tileX: 5, tileY: 5 },
  ]);
});

test('dedupeCover keeps sibling tiles at the same z that share no ancestor relationship', async () => {
  const { dedupeCover } = await import('../src/tin/tin-lod.js');
  const candidates = [
    { z: 2, x: 0, y: 0, tileZ: 2, tileX: 0, tileY: 0 },
    { z: 2, x: 1, y: 0, tileZ: 2, tileX: 1, tileY: 0 },
    { z: 2, x: 0, y: 1, tileZ: 2, tileX: 0, tileY: 1 },
    { z: 2, x: 1, y: 1, tileZ: 2, tileX: 1, tileY: 1 },
  ];
  const kept = dedupeCover(candidates);
  assert.deepEqual(kept, candidates);
});

test('seedTiles returns the z0 root for a full-region index', async () => {
  const { parseAvailability, seedTiles } = await import('../src/tin/tin-lod.js');
  const availability = parseAvailability({ 0: ['0_0'], 1: ['0_0', '1_0'] });
  assert.deepEqual(seedTiles(availability), [[0, 0, 0]]);
});

test('seedTiles seeds from the shallowest populated level for a sparse subset index', async () => {
  const { parseAvailability, seedTiles } = await import('../src/tin/tin-lod.js');
  const availability = parseAvailability({ 5: ['9_17', '10_18'], 6: ['18_34'] });
  const seeds = seedTiles(availability).sort((a, b) => a[1] - b[1]);
  assert.deepEqual(seeds, [[5, 9, 17], [5, 10, 18]]);
});

test('computeDesiredSet with sparse seeds desires subset tiles without a z0 root', async () => {
  const { parseAvailability, hasTile, seedTiles, computeDesiredSet } = await import('../src/tin/tin-lod.js');
  const availability = parseAvailability({ 5: ['9_17'] });
  const desired = computeDesiredSet({
    maxZ: 6,
    hasTileFn: (z, x, y) => hasTile(availability, z, x, y),
    tileBoundsFn: () => ({ xmin: 0, ymin: 0, xmax: 100, ymax: 100, size: 100 }),
    inFrustumFn: () => true,
    projectedSizePxFn: () => 100,
    ssePx: 3,
    seeds: seedTiles(availability),
  });
  assert.deepEqual(desired, [{ z: 5, x: 9, y: 17 }]);
});
