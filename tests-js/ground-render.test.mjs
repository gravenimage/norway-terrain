import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { terrainPage } from './terrain-page.mjs';

// A single tile with open terrain, lakes and roads, without scenery overlays.
test('open ground has stable colour variation without changing water or geology', async t => {
  const tx = 19, ty = 36, size = 4062.5;
  const { page, errors } = await terrainPage(t, tx, ty, size, 'lake-tiles');
  const preview = Boolean(process.env.GROUND_PREVIEW);
  const result = await page.evaluate(async ({ tx, ty, size, preview }) => {
    const THREE = await import('three');
    const { createRoadTerrain } = await import('/src/client/terrain/road-terrain.js');
    const { createTerrainMaterial } = await import('/src/client/rendering/material-factory.js');
    const { createRidgeInk } = await import('/src/client/rendering/ridge-ink.js');
    const { createSharedRoadUniforms } = await import('/src/client/rendering/uniform-bundles.js');
    const x = (tx - 32) * size, y = (31 - ty) * size;
    const w = preview ? 896 : 256, h = w * 9 / 16;
    let camera = new THREE.PerspectiveCamera(48, w / h, 5, 6000);
    camera.up.set(0, 0, 1);
    camera.position.set(x + 1610, y + 500, 650);
    camera.lookAt(x + 2100, y + 1730, 270);
    const geometry = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Ground tile did not load')), 10000);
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
    const { createGroundPattern } = await import('/src/client/rendering/ground-pattern.js');
    const uniforms = {
      uGroundPattern: { value: await createGroundPattern(THREE) },
      uGroundDetail: { value: 0 }, uBedShow: { value: 0 }, uQuatShow: { value: 0 },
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
    function draw(amount, name) {
      uniforms.uHillsideInk.value = 0.75;
      uniforms.uGroundDetail.value = amount;
      ridges.prepare(camera, [mesh], true);
      renderer.render(scene, camera);
      const pixels = new Uint8Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      if (preview && name) images[name] = renderer.domElement.toDataURL();
      return pixels;
    }
    const before = draw(0, 'before'), after = draw(0.75, 'after');
    const restored = draw(0);
    let changed = 0, water = 0, changedWater = 0, drift = 0;
    for (let i=0; i<before.length; i+=4) {
      const delta = Math.abs(before[i]-after[i])+Math.abs(before[i+1]-after[i+1])+Math.abs(before[i+2]-after[i+2]);
      if (delta > 12) changed++;
      if (before[i+2] > before[i]*2 && before[i+2] > 40) {
        water++;
        if (delta) changedWater++;
      }
      if (before[i] !== restored[i]) drift++;
    }
    if (preview) {
      camera.near = 0.25;
      camera.updateProjectionMatrix();
      camera.position.set(x+1467,y+236,158);
      camera.lookAt(x+1550,y+312,132);
      draw(0, 'drive-before');
      draw(0.75, 'drive');
      camera.position.set(x+1467,y+236,150.2);
      camera.lookAt(x+1490,y+250,146);
      draw(0.75, 'close');
      camera.position.set(x+1467,y+236,295);
      camera.lookAt(x+1665,y+479,180);
      draw(0.75, 'valley');
    }
    uniforms.uBedShow.value = 1;
    const geo = draw(1), plain = draw(0);
    uniforms.uBedShow.value = 0;
    // Translate by exactly one pixel over a level patch. The same world
    // point should keep its paint as the camera moves or tiles change.
    camera = new THREE.OrthographicCamera(-w/8,w/8,h/8,-h/8,1,500);
    camera.position.set(x+300,y+300,300);
    mesh.geometry = new THREE.PlaneGeometry(512,512).translate(300,300,100);
    const off = draw(0), still = draw(0.75);
    camera.position.x += 0.25;
    const moved = draw(0.75);
    let error = 0;
    for (let i=4; i<still.length; i+=4) {
      if (i % (4*w)) error += Math.abs(still[i]-moved[i-4]);
    }
    // Grid fallback uses the same world-space pattern and cannot change
    // water or the grey rock face when the strength is adjusted.
    uniforms.uDetailed.value = false;
    mesh.geometry = new THREE.PlaneGeometry(1,1,64,64);
    const gridBase = draw(0), gridPaint = draw(1);
    uniforms.uDetailed.value = true;
    mesh.geometry = new THREE.PlaneGeometry(128,128).rotateY(1.2).translate(300,300,100);
    const cliff = draw(1), grey = draw(0);
    mesh.geometry = new THREE.PlaneGeometry(512,512).translate(300,300,100);
    mesh.geometry.setAttribute('aRoadKind',new THREE.Float32BufferAttribute([3,3,3,3],1));
    const asphalt = draw(1), flat = draw(0);
    // A level plain isolates the pigment from topography. Compare pixels
    // one full field-mask period apart, both east-west and north-south.
    uniforms.uFogNear.value=65000;
    uniforms.uFogFar.value=208000;
    const period = preview ? 112 : 48;
    const step = 1373 / period;
    camera = new THREE.OrthographicCamera(-w/2*step,w/2*step,h/2*step,-h/2*step,1,18000);
    camera.position.set(x,y,4000);
    mesh.geometry = new THREE.PlaneGeometry(w*step+10,h*step+10).translate(0,0,60);
    const aerial = draw(0.75,'aerial');
    let horizontal=0, vertical=0, mean=0, variance=0;
    for (let j=0;j<h;j++) {
      for (let i=0;i<w;i++) {
        const pos=4*(j*w+i), red=aerial[pos];
        mean+=red;
        variance+=red*red;
        if (i>=period) horizontal+=(red-aerial[pos-4*period])**2;
        if (j>=period) vertical+=(red-aerial[pos-4*w*period])**2;
      }
    }
    variance=variance/(w*h)-(mean/(w*h))**2;
    // Normalized mean squared difference gives zero similarity for unrelated patches.
    const repeat = [horizontal/((w-period)*h),vertical/(w*(h-period))].map(d=>1-d/(2*variance));
    if (preview) {
      camera.zoom=0.3;
      camera.updateProjectionMatrix();
      mesh.geometry.scale(4,4,1);
      draw(0.75,'regional');
    }
    return { repeat, variance, changed, water, changedWater, drift, error: error/(w*h), roadChanged: asphalt.some((c,i) => c!==flat[i]), geologyChanged: geo.some((c,i) => c!==plain[i]),
      cliffChanged: cliff.some((c,i) => c!==grey[i]),
      levelChanged: still.some((c,i) => c!==off[i]),
      gridChanged: gridPaint.some((c,i) => c!==gridBase[i]),
      images, glError: gl.getError(), calls: renderer.info.render.calls };
  }, { tx, ty, size, preview });
  for (const [name, image] of Object.entries(result.images)) {
    await writeFile(process.env.GROUND_PREVIEW + '-' + name + '.png', Buffer.from(image.split(',')[1], 'base64'));
  }
  delete result.images;
  assert.ok(result.variance > 60, 'Aerial contrast was lost');
  assert.ok(result.repeat.every(r => Math.abs(r) < 0.4), JSON.stringify(result.repeat));
  assert.deepEqual(errors, []);
  assert.equal(result.glError, 0);
  assert.equal(result.calls, 1);
  assert.ok(result.changed > 400, JSON.stringify(result));
  assert.ok(result.water > 20, JSON.stringify(result));
  assert.equal(result.changedWater, 0);
  assert.equal(result.drift, 0);
  assert.equal(result.geologyChanged, false);
  assert.equal(result.roadChanged, false);
  assert.equal(result.cliffChanged, false);
  assert.equal(result.levelChanged, true);
  assert.equal(result.gridChanged, true);
  assert.ok(result.error < 0.1, JSON.stringify(result));
});
