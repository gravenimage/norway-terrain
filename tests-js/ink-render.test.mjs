import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { terrainPage } from './terrain-page.mjs';

// One cliff and the sheltered water below it. No viewer boot or animation loop.
test('hillside ink darkens cliff faces at both detail levels and leaves water alone', async t => {
  const tx = 23, ty = 34, size = 4062.5;
  const { page, errors } = await terrainPage(t, tx, ty, size, 'lake-tiles');
  const preview = Boolean(process.env.INK_PREVIEW);
  const result = await page.evaluate(async ({ tx, ty, size, preview }) => {
    const THREE = await import('three');
    const { createRoadTerrain } = await import('/src/client/terrain/road-terrain.js');
    const { createTerrainMaterial } = await import('/src/client/rendering/material-factory.js');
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
    const uniforms = {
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
    const renderer = new THREE.WebGLRenderer({ logarithmicDepthBuffer: true });
    renderer.setSize(w, h);
    const gl = renderer.getContext();
    const images = {};
    function draw(amount) {
      uniforms.uHillsideInk.value = amount;
      renderer.render(scene, camera);
      const pixels = new Uint8Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      if (preview && uniforms.uDetailed.value) images[amount] = renderer.domElement.toDataURL();
      return pixels;
    }
    function compare() {
      const before = draw(0), after = draw(0.75);
      let shaded = 0, sea = 0, changedSea = 0;
      for (let i = 0; i < before.length; i += 4) {
        if (before[i] - after[i] > 10) shaded++;
        if (before[i + 2] > before[i] * 2 && before[i + 2] > 40) {
          sea++;
          if (before[i + 2] !== after[i + 2]) changedSea++;
        }
      }
      return { shaded, sea, changedSea };
    }
    const near = compare();
    uniforms.uDetailed.value = false;
    mesh.geometry = new THREE.PlaneGeometry(1, 1, 64, 64);
    const grid = compare();
    return { near, grid, images, glError: gl.getError() };
  }, { tx, ty, size, preview });
  assert.deepEqual(errors, []);
  assert.equal(result.glError, 0);
  for (const [amount, image] of Object.entries(result.images)) {
    await writeFile(process.env.INK_PREVIEW + '-' + amount + '.png', Buffer.from(image.split(',')[1], 'base64'));
  }
  for (const stats of [result.near, result.grid]) {
    assert.ok(stats.shaded > 100 && stats.sea > 100, JSON.stringify(stats));
    assert.equal(stats.changedSea, 0);
  }
});
