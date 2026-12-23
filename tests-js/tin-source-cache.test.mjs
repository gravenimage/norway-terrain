/**
 * @file Focused behavioural tests for tin-source's cache lifecycle. The production
 * module uses the browser import-map-only `three` package, so this test evaluates it
 * with tiny injected THREE/parser/geometry fakes rather than installing a second copy.
 */

import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import assert from 'node:assert/strict';

async function loadCreateTinSource() {
  const url = new URL('../src/tin/tin-source.js', import.meta.url);
  const source = await readFile(url, 'utf8');
  const executable = source
    .replace(/^import .*;\r?\n/gm, '')
    .replace('export function createTinSource', 'function createTinSource');

  class BufferAttribute {
    constructor(array, itemSize) { this.array = array; this.itemSize = itemSize; }
  }
  class BufferGeometry {
    constructor() {
      this.attributes = {};
      this.userData = {};
      this.disposed = false;
      this.vertexNormalsComputed = false;
    }
    setAttribute(name, attribute) { this.attributes[name] = attribute; }
    setIndex(attribute) { this.index = attribute; }
    computeVertexNormals() { this.vertexNormalsComputed = true; }
    dispose() { this.disposed = true; }
  }
  class Mesh {
    constructor(geometry, material) {
      this.geometry = geometry;
      this.material = material;
      this.visible = true;
      this.parent = null;
    }
    removeFromParent() { this.parent?.remove(this); }
  }
  const THREE = { BufferAttribute, BufferGeometry, Mesh };
  const parseTin1 = () => ({});
  // Four Float32 payloads totalling 120 bytes per synthetic tile.
  const expandTile = () => ({
    position: new Float32Array(9),
    bary: new Float32Array(9),
    matv: new Float32Array(3),
    normal: new Float32Array(9),
    counts: { tris: 1, skirtTris: 0 },
  });
  const expandTileIndexed = () => ({
    position: new Float32Array(6),
    bary: new Float32Array(6),
    matv: new Float32Array(2),
    normal: new Float32Array(6),
    index: new Uint16Array([0, 1, 0]),
    counts: { tris: 1, skirtTris: 0, surfaceVerts: 2 },
  });
  const parseAvailability = (tiles) => tiles;
  const hasTile = (tiles, z, x, y) => tiles[z]?.includes(`${x}_${y}`) ?? false;
  const selectLruEvictions = (cache, capacity) => [...cache.entries()]
    .sort((a, b) => a[1].lastUsed - b[1].lastUsed)
    .slice(0, Math.max(0, cache.size - capacity))
    .map(([key]) => key);

  return Function(
    'THREE', 'parseTin1', 'expandTile', 'expandTileIndexed', 'parseAvailability', 'hasTile',
    'selectLruEvictions',
    `${executable}\nreturn createTinSource;`,
  )(THREE, parseTin1, expandTile, expandTileIndexed, parseAvailability, hasTile, selectLruEvictions);
}

function makeFetch() {
  const meta = { centerX: 0, centerY: 0, tiles: { 0: ['0_0'], 1: ['0_0'] } };
  return async (url) => url === 'meta.json'
    ? { json: async () => meta }
    : { ok: true, arrayBuffer: async () => new ArrayBuffer(0) };
}

function makeGroup() {
  return {
    children: [],
    add(mesh) { this.children.push(mesh); mesh.parent = this; },
    remove(mesh) {
      this.children = this.children.filter((child) => child !== mesh);
      mesh.parent = null;
    },
  };
}

test('entry-count eviction detaches the stale mesh and disposes its geometry', async () => {
  const createTinSource = await loadCreateTinSource();
  const group = makeGroup();
  const source = createTinSource({
    group, metaUrl: 'meta.json', cacheCapacity: 1, cacheByteBudget: Infinity,
    fetchImpl: makeFetch(),
  });
  await source.metaReady;

  await source.request(0, 0, 0);
  const first = source.getMesh(0, 0, 0);
  await source.request(0, 0, 0);
  assert.deepEqual(group.children, [first]);

  await source.request(1, 0, 0);

  assert.equal(source.isCached(0, 0, 0), false);
  assert.equal(first.parent, null);
  assert.equal(first.geometry.disposed, true);
  assert.deepEqual(group.children, [source.getMesh(1, 0, 0)]);
  assert.equal(source.cacheSize, 1);
  assert.equal(source.cacheBytes, 120);
});

test('byte budget evicts LRU tiles even while below the entry cap', async () => {
  const createTinSource = await loadCreateTinSource();
  const source = createTinSource({
    metaUrl: 'meta.json', cacheCapacity: 10, cacheByteBudget: 180,
    fetchImpl: makeFetch(),
  });
  await source.metaReady;

  await source.request(0, 0, 0);
  await source.request(1, 0, 0);

  assert.equal(source.isCached(0, 0, 0), false);
  assert.equal(source.isCached(1, 0, 0), true);
  assert.equal(source.cacheSize, 1);
  assert.equal(source.cacheBytes, 120);
  assert.equal(source.cacheByteBudget, 180);
});

test('byte budget remains soft for visible cover meshes', async () => {
  const createTinSource = await loadCreateTinSource();
  const source = createTinSource({
    metaUrl: 'meta.json', cacheCapacity: 10, cacheByteBudget: 180,
    fetchImpl: makeFetch(),
  });
  await source.metaReady;

  await source.request(0, 0, 0);
  source.getMesh(0, 0, 0).visible = true;
  await source.request(1, 0, 0);
  source.getMesh(1, 0, 0).visible = true;

  // The second request can only evict the older tile, but it is visible; retaining it
  // temporarily is preferable to punching a hole in the rendered terrain cover.
  assert.equal(source.cacheSize, 2);
  assert.equal(source.cacheBytes, 240);

  source.getMesh(0, 0, 0).visible = false;
  source.evict();
  assert.equal(source.isCached(0, 0, 0), false);
  assert.equal(source.cacheBytes, 120);
});

test('surface geometry lazily smooths normals and wire-mode conversion disposes old buffers', async () => {
  const createTinSource = await loadCreateTinSource();
  const source = createTinSource({
    metaUrl: 'meta.json', geometryMode: 'surface', cacheByteBudget: Infinity,
    fetchImpl: makeFetch(),
  });
  await source.metaReady;
  await source.request(0, 0, 0);

  const mesh = source.getMesh(0, 0, 0);
  const indexedGeometry = mesh.geometry;
  assert.ok(indexedGeometry.index, 'surface representation should retain an index');
  assert.equal(indexedGeometry.vertexNormalsComputed, false,
    'shaded startup should not eagerly compute smooth normals');
  source.ensureSmoothSurfaceNormals();
  assert.equal(indexedGeometry.vertexNormalsComputed, true,
    'Natural should smooth cached normals on demand');
  await source.request(1, 0, 0);
  assert.equal(source.getMesh(1, 0, 0).geometry.vertexNormalsComputed, true,
    'surface tiles loaded after Natural selection should start with smooth normals');
  assert.equal(source.geometryMode, 'surface');

  source.setGeometryMode('expanded');
  assert.equal(indexedGeometry.disposed, true);
  assert.equal(mesh.geometry.index, undefined);
  assert.equal(source.geometryMode, 'expanded');
  assert.equal(source.cacheBytes, 240);
});

test('material swaps update cached and future tile meshes', async () => {
  const createTinSource = await loadCreateTinSource();
  const initial = { id: 'shaded' };
  const realistic = { id: 'realistic' };
  const source = createTinSource({
    metaUrl: 'meta.json', material: initial, cacheByteBudget: Infinity,
    fetchImpl: makeFetch(),
  });
  await source.metaReady;
  await source.request(0, 0, 0);
  source.setMaterial(realistic);
  assert.equal(source.getMesh(0, 0, 0).material, realistic);
  await source.request(1, 0, 0);
  assert.equal(source.getMesh(1, 0, 0).material, realistic);
});
