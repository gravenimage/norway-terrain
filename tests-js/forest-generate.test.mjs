import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateForestBins, generateForestCell } from '../src/client/features/forest-generate.js';
import { parseForestBuffer } from '../src/client/features/forest-parse.js';

function makeSyntheticTRE2({ seeds }) {
  const recordBytes = 24;
  const buf = new ArrayBuffer(8 + seeds.length * recordBytes);
  const view = new DataView(buf);
  // magic 'TRE2'
  view.setUint8(0, 0x54); view.setUint8(1, 0x52); view.setUint8(2, 0x45); view.setUint8(3, 0x32);
  view.setUint32(4, seeds.length, true);
  for (let i = 0; i < seeds.length; i += 1) {
    const o = 8 + i * recordBytes;
    const s = seeds[i];
    view.setFloat32(o + 0, s.cx, true);
    view.setFloat32(o + 4, s.cy, true);
    view.setFloat32(o + 8, s.bz, true);
    view.setFloat32(o + 12, s.height, true);
    view.setUint8(o + 16, s.species);
    view.setUint8(o + 17, s.sizeJitter);
    view.setUint8(o + 18, s.colorJitter);
    if (s.corners) new Int8Array(buf, o + 20, 4).set(s.corners);
  }
  return buf;
}

test('generateForestBins produces K_TREES instances per seed in unobstructed cells', () => {
  const buf = makeSyntheticTRE2({
    seeds: [
      { cx: 100, cy: 100, bz: 50, height: 12, species: 0, sizeJitter: 128, colorJitter: 64 },
      { cx: 9000, cy: 9000, bz: 80, height: 10, species: 1, sizeJitter: 200, colorJitter: 32 },
    ],
  });
  const bins = [];
  let lastProgress = { current: 0, total: 0 };
  const summary = generateForestBins({
    forestBuffer: buf,
    obstacleState: { roads: null, buildings: null },
    onBin: (b) => bins.push(b),
    onProgress: (current, total) => { lastProgress = { current, total }; },
  });
  // Two seeds at (100,100) and (9000,9000) land in different 4000 m bins.
  assert.equal(bins.length, 2);
  assert.equal(summary.cells, 2);
  assert.equal(summary.seeds, 2);
  assert.equal(summary.K_TREES, 20);
  // 2 seeds × 20 trees, none culled (empty obstacles).
  assert.equal(summary.instances, 40);
  assert.equal(summary.culled, 0);
  assert.equal(lastProgress.current, lastProgress.total);
  // Each bin's first instance must have a finite position and positive size.
  for (const bin of bins) {
    assert.equal(bin.instanceCount, 20);
    assert.ok(Number.isFinite(bin.iPos[0]));
    assert.ok(bin.iSize[0] > 0); // radius
    assert.ok(bin.iSize[1] > 0); // height
    assert.ok(bin.iFoliage instanceof Uint8Array);
    assert.ok(bin.iProfile instanceof Uint8Array);
    assert.equal(bin.iFoliage.length, 4 * bin.instanceCount);
    assert.equal(bin.iProfile.length, 4 * bin.instanceCount);
    const bytes = Object.values(bin).reduce((total, a) => total + (a.byteLength || 0), 0);
    assert.ok(bytes <= 16 * 48, 'denser seed must fit the previous upload budget');
  }
});

test('generateForestBins yields 0 instances and 0 bins for an empty TRE2 buffer', () => {
  const buf = makeSyntheticTRE2({ seeds: [] });
  const bins = [];
  const summary = generateForestBins({
    forestBuffer: buf,
    obstacleState: { roads: null, buildings: null },
    onBin: (b) => bins.push(b),
  });
  assert.equal(bins.length, 0);
  assert.equal(summary.seeds, 0);
  assert.equal(summary.instances, 0);
  assert.equal(summary.culled, 0);
});

test('only selected cells are generated and their trees keep original jitter', () => {
  const item = { cx: -100, cy: 100, bz: 200, height: 10, species: 1, sizeJitter: 90, colorJitter: 42 };
  const original = makeSyntheticTRE2({ seeds: [{ ...item, cx: 8000 }, item] });
  const part = parseForestBuffer(makeSyntheticTRE2({ seeds: [item] }));
  part.ids = new Uint32Array([1]);
  const bins = [];
  const options = { obstacleState: { roads: null, buildings: null }, onBin: bin => bins.push(bin) };
  generateForestBins({ ...options, forestBuffer: original, cellKey: -100000 });
  generateForestBins({ ...options, parsed: part, cellKey: -100000 });
  generateForestBins({ ...options, parsed: part, cellKey: 123 });
  assert.equal(bins.length, 2);
  assert.deepEqual(bins[0], bins[1]);
});

test('TIN footprints exclude whole seeds without shifting the next seed’s jitter', () => {
  const item = { cx: 50, cy: 75, bz: 100, height: 8, species: 2, sizeJitter: 31, colorJitter: 17, corners: [-4, 1, 3, 2] };
  const parsed = parseForestBuffer(makeSyntheticTRE2({ seeds: [item, { ...item, cx: 80 }] }));
  const options = { parsed, indices: [0, 1], density: 6, sink: 0.5 };
  const all = generateForestCell(options).bin;
  const { bin, excludedSeeds } = generateForestCell({ ...options, excludeSeed: x => x < 70 });
  assert.equal(excludedSeeds, 1);
  assert.equal(bin.instanceCount, 6);
  for (const attr of ['iPos', 'iSize', 'iRot', 'iFoliage', 'iProfile']) {
    const half = all[attr].length / 2;
    assert.deepEqual(bin[attr].subarray(0, half), all[attr].subarray(half));
  }
  const blocked = generateForestCell({ ...options, excludeSeed: () => true });
  assert.equal(blocked.bin, null);
  assert.equal(blocked.excludedSeeds, 2);
});

test('the worker excludes individual trees near roads and keeps the rest of the seed', () => {
  const forestBuffer = makeSyntheticTRE2({ seeds: [
    { cx: 50, cy: 50, bz: 100, height: 8, species: 2, sizeJitter: 31, colorJitter: 17 },
  ] });
  const roads = {
    cellStarts: [0, 1], cellSegIdx: [0], segAx: [0], segAy: [50], segBx: [100], segBy: [50],
    segCls: [0], gridW: 1, gridH: 1, cellSize: 100, xMinC: 0, yMinC: 0,
  };
  const bins = [];
  const summary = generateForestBins({ forestBuffer, obstacleState: { roads }, onBin: bin => bins.push(bin) });
  assert.ok(summary.culled > 0 && summary.culled < summary.K_TREES);
  const [bin] = bins;
  assert.equal(bin.instanceCount + summary.culled, summary.K_TREES);
  for (let i = 0; i < bin.instanceCount; i++) {
    assert.ok(Math.abs(bin.iPos[3*i+1] - 50) > 8);
    assert.equal(bin.iFoliage[i*4+3], 255, 'keep the road mask for overhanging branches');
  }
});

test('mixed stands use distinct crown profiles and skip road lookups in empty cells', () => {
  const seeds = Array.from({ length: 12 }, (_, i) => ({
    cx: 50, cy: 50 + 48 * i, bz: 100, height: 12, species: i % 4, sizeJitter: 99, colorJitter: i * 23,
  }));
  const roads = {
    cellStarts: new Uint32Array(11), gridW: 1, gridH: 10, cellSize: 100, xMinC: 0, yMinC: 0,
  };
  const profiles = new Set();
  generateForestBins({ forestBuffer: makeSyntheticTRE2({ seeds }), obstacleState: { roads }, onBin(bin) {
    for (let i = 0; i < bin.instanceCount; i++) {
      const p = i * 4;
      const [base, shoulder, lower, upper] = bin.iProfile.subarray(p, p + 4);
      assert.ok(base > 0 && base < shoulder && shoulder < 255);
      assert.equal(bin.iFoliage[p+3], 0);
      profiles.add(upper === 255 ? 'birch' : lower === 255 ? 'spruce' : 'pine');
    }
  } });
  assert.equal(profiles.size, 3);
});
