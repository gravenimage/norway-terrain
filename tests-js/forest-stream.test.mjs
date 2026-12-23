import assert from 'node:assert/strict';
import test from 'node:test';
import * as modules from 'node:module';
import { setImmediate as tick } from 'node:timers/promises';
import * as THREE from '../vendor/three-0.160.0/build/three.module.min.js';
import { createForestSystem } from '../src/client/features/forest.js';
import { createPlacementObstacles } from '../src/client/services/placement-obstacles.js';

// One seed and one empty canopy mesh per location. Neighbouring locations
// are far enough apart to exercise eviction without loading real GIS files.
function fixture(path) {
  if (path === 'index.json') {
    const cells = Array.from({ length: 16 }, (_, i) => [i * 16, 0]);
    return Response.json({ cells, canopy: cells.map(([x]) => x / 4 + '_0') });
  }
  const name = new URL(path).pathname;
  const x = Number(name.split('_')[1]) * 16000 + 2000;
  if (name.includes('/trees_')) {
    const data = Buffer.alloc(36);
    data.write('TRE2');
    data.writeInt32LE(1, 4);
    data.writeFloatLE(x, 8);
    data.writeFloatLE(2000, 12);
    data.writeFloatLE(15, 20);
    data.writeInt32LE(x, 32);
    return new Response(data);
  }
  assert.match(name, /canopy_/);
  const data = Buffer.alloc(48);
  data.write('CANO');
  data.writeInt32LE(2, 4);
  data.writeInt32LE(1, 8);
  data.writeFloatLE(x, 20);
  data.writeFloatLE(2000, 24);
  data.writeFloatLE(100, 36);
  return new Response(data);
}

test('forest handles worker loss, delayed obstacles, teleport and eviction without WebGL',
  { skip: !modules.registerHooks && 'requires node:module.registerHooks' }, async t => {
    const vendor = new URL('../vendor/three-0.160.0/', import.meta.url);
    const hooks = modules.registerHooks({
      resolve(name, context, next) {
        if (name === 'three') return { shortCircuit: true, url: new URL('build/three.module.min.js', vendor).href };
        if (name.startsWith('three/addons/')) {
          return { shortCircuit: true, url: new URL(name.replace('three/addons/', 'examples/jsm/'), vendor).href };
        }
        return next(name, context);
      },
    });
    t.after(() => {
      hooks.deregister();
      delete globalThis.document;
      delete globalThis.self;
      delete globalThis.Worker;
    });
    t.mock.method(globalThis, 'fetch', fixture);
    t.mock.method(console, 'warn', () => {});
    globalThis.document = { baseURI: 'http://local/viewer.html', getElementById: () => null };
    globalThis.Worker = class { constructor() { throw new Error('fixture offline'); } };
    const treesGroup = new THREE.Group(), canopyGroup = new THREE.Group();
    const obstacles = createPlacementObstacles();
    let retry, workerReady;
    const forest = createForestSystem({
      THREE, treesGroup, canopyGroup, obstacles, indexUrl: 'index.json', elevationMax: 1700,
      treeUniforms: { uExag: { value: 1.4 } },
      canopyUniforms: { uFadeNear: { value: 1200 }, uFadeFar: { value: 1800 }, uRangeFar: { value: 30000 } },
      progress: { start() {}, update() {}, finish() {}, error(id, message, fn) { retry = fn; } },
    });
    const view = { camera: { position: new THREE.Vector3() }, frustum: { intersectsSphere: () => true, intersectsBox: () => true } };
    function move(i, h = 400) {
      view.camera.position.set(i * 64000 + 2000, 2000, h);
      forest.cull(view);
    }
    await forest.load();
    move(0, 90000);
    assert.equal(treesGroup.userData.requested, 0);
    move(0);
    await tick();
    assert.equal(canopyGroup.children.length, 1);

    // Relay both directions asynchronously to the actual worker module.
    globalThis.Worker = class {
      constructor(url) {
        globalThis.self = { postMessage: data => queueMicrotask(() => this.onmessage({ data })) };
        workerReady = import(url);
      }
      postMessage(data) { queueMicrotask(() => self.onmessage({ data })); }
      terminate() {}
    };
    await retry();
    await workerReady;
    await tick();
    assert.equal(treesGroup.children.length, 0);
    obstacles.setRoads(null);
    obstacles.setBuildings(null);
    async function ready(i) {
      for (let attempt = 0; attempt < 100; attempt++) {
        move(i);
        if (treesGroup.userData.ready === treesGroup.userData.requested && treesGroup.children.some(c => c.visible)) return;
        await tick();
      }
      assert.fail('Missing tree cell at location ' + i);
    }
    await ready(0);
    const mesh = treesGroup.children[0];
    assert.equal(mesh.geometry.drawRange.count, 54);
    view.camera.position.x = 800;
    forest.cull(view);
    assert.ok(mesh.visible);
    assert.equal(mesh.geometry.drawRange.count, 36, 'far crowns reuse the same buffer');
    move(0);
    assert.equal(mesh.geometry.drawRange.count, 54, 'near crowns recover on approach');
    move(1);
    move(2);
    await ready(2);
    assert.ok(treesGroup.children.every(mesh =>
      Math.abs(mesh.geometry.getAttribute('iPos').getX(0) - 66000) > 1000), 'ignore stale response for location 1');
    for (let i = 3; i < 16; i++) await ready(i);
    await ready(0);
    assert.ok(treesGroup.children.length <= 9);
    assert.equal(treesGroup.children.filter(c => c.visible).length, 1);
    forest.updateForGeology({ bedrockVisible: true });
    move(0);
    assert.equal(treesGroup.visible, false);
    forest.updateForGeology({ bedrockVisible: false });
    await ready(0);
  });
