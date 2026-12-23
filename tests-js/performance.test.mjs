import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from '../vendor/three-0.160.0/build/three.module.min.js';
import { createBuildingLayer, prepareBuildings } from '../src/client/features/buildings.js';
import { treeJobs } from '../src/client/features/forest-stream.js';
import { adaptiveQuality, createQualityController } from '../src/client/rendering/adaptive-quality.js';
import { createGpuTimer, createDriveBenchmark, summarizeFrames } from '../src/client/rendering/performance.js';
import { hiddenByTerrain } from '../src/client/terrain/occlusion.js';
import { buildRoadGridData } from '../src/client/core/road-grid.js';

test('frame statistics distinguish idle gaps, slow frames and missing GPU times', () => {
  const frames = [{cpu: 1}, ...Array.from({length: 19}, () => ({interval: 17})), {interval: 250}];
  const stats = summarizeFrames(frames);
  assert.deepEqual(stats.interval, {samples: 20, median: 17, p95: 17, max: 250});
  assert.equal(stats.gpu, undefined);
});

test('GPU queries never block, grow without bound or report disjoint measurements', () => {
  let ready = false, disjoint = false, count = 0;
  const gl = {
    getExtension: () => ({}), isContextLost: () => false,
    createQuery: () => ({ id: ++count }), deleteQuery: () => {},
    getParameter: () => disjoint, getQueryParameter: (_, key) => key === 1 ? ready : 2500000,
    QUERY_RESULT_AVAILABLE: 1, beginQuery() {}, endQuery() {},
  };
  const timer = createGpuTimer(gl);
  const frame = {};
  for (let i=0; i<10; i++) { timer.begin(frame); timer.end(); }
  assert.equal(count, 4);
  assert.equal(frame.gpu, undefined);
  disjoint = ready = true;
  const next = {};
  timer.begin(next); timer.end();
  assert.equal(frame.gpu, undefined);
  disjoint = false;
  timer.begin({}); timer.end();
  assert.equal(next.gpu, 2.5);
  assert.equal(createGpuTimer({getExtension: () => null}), null);
});

test('drive benchmark uses fixed timesteps, excludes warmup and restores controls', async () => {
  const state = { mode: 'idle', height: 8, speedKmh: 55, loaded: true, currentTripId: 'e39' };
  const drive = createDriveBenchmark({
    getState: () => ({ ...state }),
    teleport: endpoint => assert.equal(endpoint,'from'),
    startDrive() { state.mode = 'driving'; }, stop() { state.mode = 'idle'; },
    setHeight(h) { state.height = h; }, setSpeed(v) { state.speedKmh = v; },
  });
  const result = drive.start();
  for (let i=0; i<330; i++) {
    assert.equal(drive.step(0.09), 1/30);
    drive.record({ interval: i < 30 ? 200 : 25 });
  }
  const { cancelled, stats } = await result;
  assert.equal(cancelled, false);
  assert.equal(stats.interval.samples, 300);
  assert.equal(stats.interval.max, 25);
  assert.equal(state.mode, 'idle');
  assert.equal(state.height, 8);
  assert.equal(state.speedKmh, 55);
  assert.equal(drive.step(0.08), 0.08);
});

test('adaptive resolution waits for sustained pressure and recovers slowly', () => {
  const quality = createQualityController();
  const run = (n,ms) => Array.from({length:n}, () => quality.sample(ms)).at(-1);
  assert.equal(run(10,40), 1);
  assert.equal(quality.sample(500), 1);
  assert.equal(run(23,40), 0.875);
  assert.equal(run(80,45), 0.75);
  assert.equal(run(100,18), 0.75);
  assert.equal(run(50,18), 0.875);
  quality.reset();
  assert.equal(quality.sample(20), 1);
});

test('signed 1 km jobs respect original pack cells and load visible trees before prefetch', () => {
  const jobs = treeJobs(-2000, 2000, 1000, new Set(['-1_0']), 1200, 0);
  assert.ok(jobs.some(j => j.x === -4));
  assert.ok(jobs.every(j => j.x < 0 && j.x >= -4 && j.y >= 0 && j.y < 4));
  const prefetch = jobs.findIndex(j => j.distance > 1200);
  assert.ok(prefetch > 0 && jobs.slice(prefetch).every(j => j.distance > 1200));
});

test('only a solid high ridge across the entire line of sight can hide a distant cell', () => {
  const floorZ = new Float32Array(10000).fill(200);
  const tile = { x0: 0, y0: 0, surface: {size: 4000, floorZ} };
  const eye = {x: 2000, y: 2000, z: 50};
  const cell = {cx: 8000, cy: 2000, radius: 800};
  const hidden = () => hiddenByTerrain(tile, eye, cell, 300, 1);
  assert.ok(hidden());
  assert.ok(hiddenByTerrain(tile, eye, {cx: 2000, cy:-4000, radius:500}, 200, 1));
  assert.equal(hiddenByTerrain(tile, eye, cell, 3000, 1), false);
  assert.equal(hiddenByTerrain(tile, eye, {...cell, cx: 2700}, 300, 1), false);
  for (const height of [0, Infinity]) {
    floorZ.fill(height, 5000, 5100);
    assert.equal(hidden(), false);
  }
});

test('building buffers follow the view, evict on teleport and retain original styles', () => {
  const buf = new ArrayBuffer(8+32*2);
  new Uint8Array(buf).set(new TextEncoder().encode('BLD1'));
  new DataView(buf).setUint32(4,2,true);
  for (let i=0; i<2; i++) new Float32Array(buf,8+32*i,7).set([i*16000,0,80,10,8,9,0]);
  const { records, bins, n } = prepareBuildings(buf);
  const group = new THREE.Group();
  const layer = createBuildingLayer({THREE, group, elevationMax: 200, uniforms: { uExag: {value: 1} }});
  layer.stream(new THREE.BoxGeometry(), records, bins, n);
  const camera = new THREE.PerspectiveCamera();
  const view = { camera, frustum: { intersectsBox: () => true }, rangeMetres: 2000 };
  layer.cull(view);
  assert.equal(group.children.length, 1);
  assert.equal(group.userData.bytes, 40);
  const style = group.children[0].geometry.getAttribute('iWallColor').array;
  let disposed = false;
  group.children[0].geometry.addEventListener('dispose', () => { disposed = true; });
  camera.position.x = 16000;
  layer.cull(view);
  assert.ok(disposed);
  assert.equal(group.children.length, 1);
  assert.equal(group.children[0].geometry.getAttribute('iPos').getX(0), 16000);
  camera.position.x = 0;
  layer.cull(view);
  assert.deepEqual(group.children[0].geometry.getAttribute('iWallColor').array, style);
});

test('distant road coverage follows segment length without leaking into empty rows', () => {
  const data = buildRoadGridData([[0,50,300,50],[],[],[],[]], {
    src: {xMin:0, xMax:300, yMin:0, yMax:200}, centerX:0, centerY:0,
  });
  assert.deepEqual([...data.overview], [34,34,34,0,0,0]);
});

test('the final moving frame restores full resolution even when the render loop goes idle', t => {
  let now = 0, timeout, change;
  const toggle = { checked: true, addEventListener(name, fn) { change = fn; } };
  globalThis.document = { getElementById: () => toggle };
  t.after(() => { delete globalThis.document; });
  t.mock.method(performance, 'now', () => now);
  t.mock.method(globalThis, 'setTimeout', fn => { timeout = fn; return 1; });
  t.mock.method(globalThis, 'clearTimeout', () => { timeout = null; });
  const ratios = [];
  let frames = 0;
  const update = adaptiveQuality({
    getPixelRatio: () => 2, setPixelRatio: value => ratios.push(value),
  }, () => frames++);
  for (let i=0; i<24; i++) { now += 40; update(now,true); }
  assert.deepEqual(ratios, [1.75]);
  now += 400;
  timeout();
  assert.deepEqual(ratios, [1.75,2]);
  for (let i=0; i<24; i++) { now += 40; update(now,true); }
  toggle.checked = false;
  change();
  for (let i=0; i<24; i++) { now += 40; update(now,true); }
  assert.deepEqual(ratios, [1.75,2,1.75,2]);
  assert.equal(frames,4);
});

test('stationary building streaming schedules frames until the last visible bin is ready', () => {
  const n = 12;
  const buf = new ArrayBuffer(8+32*n);
  new Uint8Array(buf).set(new TextEncoder().encode('BLD1'));
  new DataView(buf).setUint32(4,n,true);
  for (let i=0; i<n; i++) new Float32Array(buf,8+32*i,7).set([(n-i)*2000,0,80,10,8,9,0]);
  const { records, bins } = prepareBuildings(buf);
  let scheduled = false;
  const group = new THREE.Group(), camera = new THREE.PerspectiveCamera();
  const layer = createBuildingLayer({ THREE, group, elevationMax: 200, uniforms: {uExag: {value:1}},
    invalidate() { scheduled = true; } });
  layer.stream(new THREE.BoxGeometry(), records, bins, n);
  let frames = 0;
  while (scheduled && frames++ <= n) {
    scheduled = false;
    layer.cull({ camera, frustum: { intersectsBox: () => true }, rangeMetres: 25000 });
  }
  assert.ok(frames > 1 && frames <= n);
  assert.equal(group.userData.instances,n);
  assert.equal(group.userData.pending,0);
  assert.equal(group.children[0].geometry.getAttribute('iPos').getX(0), 2000);
});
