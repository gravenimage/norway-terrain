import test from 'node:test';
import assert from 'node:assert/strict';
import { nearbyCells, trimCells } from '../src/client/features/forest-stream.js';
import { indexCells } from '../src/client/core/spatial-grid.js';
import { createTileCache } from '../src/client/terrain/tile-cache.js';

test('cell boundaries include adjacent seeds and respect sparse and negative keys', () => {
  const keys = new Set(['-1_0', '0_0', '1_0']);
  assert.deepEqual(nearbyCells(-1, 20, 50, 4000, keys).map(c => c.key), ['-1_0', '0_0']);
  assert.deepEqual(nearbyCells(5000, 20, 100, 4000, keys).map(c => c.key), ['1_0']);
});

test('evict unused geometry while pinning current cells', () => {
  const cache = new Map([['a', { bytes: 40 }], ['b', { bytes: 20 }], ['c', { bytes: 12 }]]);
  const removed = [];
  assert.equal(trimCells(cache, new Set(['a']), 45, item => removed.push(item.bytes)), 40);
  assert.deepEqual(removed, [20, 12]);
  assert.deepEqual([...cache.keys()], ['a']);
});

test('typed cell lists retain input order and empty spans', () => {
  const { starts, indices } = indexCells(4, add => { add(2, 1); add(0, 2); add(2, 5); });
  assert.deepEqual([...starts], [0, 1, 1, 3, 3]);
  assert.deepEqual([...indices], [2, 1, 5]);
});

test('tile queue starts coarse and forgets pending leaves after moving', () => {
  const calls = [];
  class TextureLoader { load(url, done) { calls.push({ url, done }); } }
  const cache = createTileCache({ THREE: { TextureLoader }, maxConcurrent: 1 });
  cache.getTile(6, 1, 1);
  cache.getTile(0, 0, 0);
  cache.evict();
  assert.deepEqual(calls.map(c => c.url), ['tiles/0/0/0.png']);
  calls[0].done({});
  cache.getTile(6, 5, 5);
  cache.evict();
  assert.equal(calls[1].url, 'tiles/6/5/5.png');
});

test('idle scene stops drawing, while controls, callbacks and driving schedule frames', async t => {
  const { startRenderLoop } = await import('../src/client/rendering/render-loop.js');
  const queue = [];
  const noop = () => {};
  let change, driving = false, renders = 0;
  globalThis.document = { getElementById: () => null };
  globalThis.requestAnimationFrame = callback => queue.push(callback);
  t.after(() => { delete globalThis.document; delete globalThis.requestAnimationFrame; });
  const invalidate = startRenderLoop({
    controls: { addEventListener(name, fn) { change = fn; }, update: noop },
    camera: { updateMatrixWorld: noop },
    culler: { update: noop },
    systems: {
      forest: { cull: noop }, buildings: { cull: noop },
      roadtrip: { onChange: noop, update: noop, getState: () => ({ mode: driving ? 'driving' : 'idle' }) },
    },
    renderer: { render() { renders++; } },
    terrain: { recycleAll: noop, visitRoot: noop, getDrawnCount: () => 1 },
    tileCache: { evict: noop, size: 1 }, getBldRange: () => 1, compass: { render: noop },
  });
  queue.shift()();
  assert.equal(queue.length, 0);
  change();
  invalidate();
  assert.equal(queue.length, 1);
  driving = true;
  queue.shift()();
  assert.equal(queue.length, 1);
  driving = false;
  queue.shift()();
  assert.equal(queue.length, 0);
  assert.equal(renders, 3);
});

test('a failed layer exposes retry and a successful layer stays loaded', async t => {
  const { layerLoader } = await import('../src/client/core/load.js');
  let attempts = 0, retry;
  t.mock.method(console, 'warn', () => {});
  const start = layerLoader({
    start() {}, finish() {}, error(id, message, fn) { retry = fn; },
  }, 'test', async () => { if (!attempts++) throw new Error('offline'); });
  await start();
  await retry();
  await start();
  assert.equal(attempts, 2);
});

test('shader limit keeps all road references available to placement queries', async () => {
  const { prepareRoads } = await import('../src/client/overlays/roads.js');
  const count = 130;
  const bytes = new ArrayBuffer(32 + count * 24);
  const view = new DataView(bytes);
  new Uint8Array(bytes).set(new TextEncoder().encode('OSM2'));
  view.setUint32(4, 1, true);
  view.setUint32(28, count * 2, true);
  for (let i = 0; i < count; i++) {
    new Float32Array(bytes, 32 + 24 * i, 6).set([10, 20, 0, 80, 20, 0]);
  }
  const grid = prepareRoads(bytes, {
    src: { xMin: 0, yMin: 0, xMax: 200, yMax: 100 }, centerX: 0, centerY: 0,
  });
  assert.deepEqual([...grid.gridData], [0, 128, 128, 0]);
  assert.deepEqual([...grid.placement.cellStarts], [0, 130, 130]);
  assert.equal(grid.placement.cellSegIdx[129], 129);
});

test('a missing asset is retried on a transient status but not a 404', async t => {
  const { readAsset } = await import('../src/client/core/load.js');
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    if (calls === 1) return new Response(null, { status: 503 });
    if (calls === 2) return Response.json({ ready: true });
    return new Response(null, { status: 404 });
  });
  assert.deepEqual(await readAsset('test', 'json'), { ready: true });
  await assert.rejects(readAsset('miss'), /404/);
  assert.equal(calls, 3);
});
