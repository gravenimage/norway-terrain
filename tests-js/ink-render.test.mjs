import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { terrainPage } from './terrain-page.mjs';

// One cliff and the sheltered water below it. No viewer boot or animation loop.
test('ink hatches cliffs and outlines ridges and skyline without marking water', async t => {
  const tx = 23, ty = 34, size = 4062.5;
  const { page, errors } = await terrainPage(t, tx, ty, size, 'lake-tiles');
  const preview = Boolean(process.env.INK_PREVIEW);
  const result = await page.evaluate(async ({ tx, ty, size, preview }) => {
    const THREE = await import('three');
    const { createRoadTerrain } = await import('/src/client/terrain/road-terrain.js');
    const { createTerrainMaterial } = await import('/src/client/rendering/material-factory.js');
    const { createRidgeInk } = await import('/src/client/rendering/ridge-ink.js');
    const { createSharedRoadUniforms } = await import('/src/client/rendering/uniform-bundles.js');
    const x = (tx - 32) * size, y = (31 - ty) * size;
    const w = preview ? 640 : 192, h = w * 9 / 16;
    const camera = new THREE.PerspectiveCamera(48, w / h, 5, 6000);
    camera.up.set(0, 0, 1);
    camera.position.set(x + 1350, y + 470, 680);
    camera.lookAt(x + 2130, y + 1550, 265);
    const geometry = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Cliff tile did not load')), 10000);
      const detail = createRoadTerrain({
        THREE, indexPath: 'lake-tiles/index.json', meta: { rootSize: size * 64, maxZ: 6, elevMax: 1800 },
        invalidate() {
          detail.update(camera.position, 1.4);
          const tile = detail.geometry(tx, ty);
          if (tile) { clearTimeout(timer); resolve(tile); }
        },
      });
      detail.update(camera.position, 1.4);
    });
    const tex = await new THREE.TextureLoader().loadAsync('/lake-tiles/6/' + tx + '/' + ty + '.png');
    tex.flipY = false;
    tex.minFilter = THREE.LinearFilter;
    const renderer = new THREE.WebGLRenderer({ logarithmicDepthBuffer: true });
    renderer.setSize(w, h);
    const ridges = createRidgeInk(THREE, renderer);
    const uniforms = {
      ...ridges.uniforms,
      ...createSharedRoadUniforms(THREE),
      uOriginXY: { value: new THREE.Vector2(x, y) }, uTileSize: { value: size },
      uUVScale: { value: new THREE.Vector2(1, 1) }, uUVOffset: { value: new THREE.Vector2() },
      uHeight: { value: tex }, uSeg: { value: 64 }, uExag: { value: 1.4 },
      uFogNear: { value: 5000 }, uFogFar: { value: 20000 },
      uSun: { value: new THREE.Vector3(-0.4, -0.6, 0.85) },
      uDetailed: { value: true }, uMappedWater: { value: true }, uHillsideInk: { value: 0 },
    };
    const mesh = new THREE.Mesh(geometry, createTerrainMaterial(uniforms));
    mesh.frustumCulled = false;
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0c1322);
    scene.add(mesh);
    const gl = renderer.getContext();
    const images = {};
    function draw(amount, outline, tiles = [mesh]) {
      uniforms.uHillsideInk.value = amount;
      ridges.prepare(camera, tiles, outline);
      renderer.render(scene, camera);
      const pixels = new Uint8Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      if (preview && uniforms.uDetailed.value && tiles.length === 1) {
        images[outline ? 'ridges' : amount] = renderer.domElement.toDataURL();
      }
      return pixels;
    }
    function compare() {
      const before = draw(0, false), hatched = draw(0.75, false), after = draw(0.75, true);
      let shaded = 0, sea = 0, changedSea = 0, skyline = 0, ridgeline = 0;
      const isSky = i => before[i] === 12 && before[i + 1] === 19 && before[i + 2] === 34;
      for (let i = 0; i < before.length; i += 4) {
        if (before[i] - hatched[i] > 10) shaded++;
        if (hatched[i] - after[i] > 15) {
          if (isSky(i + 4*w)) skyline++;
          else if (!isSky(i + 8*w)) ridgeline++;
        }
        if (before[i + 2] > before[i] * 2 && before[i + 2] > 40) {
          sea++;
          if (before[i + 2] !== after[i + 2]) changedSea++;
        }
      }
      return { shaded, sea, changedSea, skyline, ridgeline };
    }
    const near = compare();
    // The pool can return the same tiles in reverse order on the next frame.
    // Draw an off-camera grid tile alongside the detailed cliff to catch any
    // mismatch between a material's cached uniforms and its current geometry.
    const plane = new THREE.PlaneGeometry(1, 1, 64, 64);
    const distant = new THREE.Mesh(plane, createTerrainMaterial({
      ...uniforms, uDetailed: { value: false },
      uOriginXY: { value: new THREE.Vector2(x - 2 * size, y - 2 * size) },
    }));
    const first = draw(0.75, true, [mesh, distant]);
    let depthPasses = 0;
    const render = renderer.render.bind(renderer);
    renderer.render = (...args) => {
      if (renderer.getRenderTarget()) depthPasses++;
      return render(...args);
    };
    draw(0.75, true, [mesh, distant]);
    const reused = depthPasses === 0;
    const reordered = draw(0.75, true, [distant, mesh]);
    let flicker = 0;
    for (let i = 0; i < first.length; i += 4) {
      if (first[i] !== reordered[i] || first[i+1] !== reordered[i+1] || first[i+2] !== reordered[i+2]) flicker++;
    }
    uniforms.uDetailed.value = false;
    mesh.geometry = plane;
    const grid = compare();
    return { near, grid, flicker, images, reused, depthPasses, glError: gl.getError() };
  }, { tx, ty, size, preview });
  assert.deepEqual(errors, []);
  assert.equal(result.glError, 0);
  assert.ok(result.reused);
  assert.ok(result.depthPasses > 0);
  assert.equal(result.flicker, 0, 'Changing tile order must not change any pixels');
  for (const [amount, image] of Object.entries(result.images)) {
    await writeFile(process.env.INK_PREVIEW + '-' + amount + '.png', Buffer.from(image.split(',')[1], 'base64'));
  }
  for (const stats of [result.near, result.grid]) {
    assert.ok(stats.skyline > 20 && stats.ridgeline > 20, JSON.stringify(stats));
    assert.ok(stats.shaded > 100 && stats.sea > 100, JSON.stringify(stats));
    assert.equal(stats.changedSea, 0);
  }
});
