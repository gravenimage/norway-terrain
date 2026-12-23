import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import test from 'node:test';
import { terrainPage } from './terrain-page.mjs';

// Fixed village fixture. No regional data, network services or animation loop.
test('denser trees and varied houses fit the previous geometry and upload budgets', async t => {
  const { page, errors } = await terrainPage(t);
  const preview = process.env.SCENERY_PREVIEW;
  const result = await page.evaluate(async preview => {
    const THREE = await import('three');
    const builders = await import('/src/client/features/geometry-builders.js');
    const { createBuildingLayer } = await import('/src/client/features/buildings.js');
    const { generateForestBins } = await import('/src/client/features/forest-generate.js');
    const { createBuildingMaterial, createTreeMaterial } = await import('/src/client/rendering/material-factory.js');
    const { createSharedRoadUniforms, installRoadGrid } = await import('/src/client/rendering/uniform-bundles.js');
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x8297ac);
    const uniforms = {
      ...createSharedRoadUniforms(THREE),
      uSun: { value: new THREE.Vector3(-0.4, -0.6, 0.85).normalize() },
      uExag: { value: 1.4 }, uExtraLift: { value: 0 },
      uFogColor: { value: scene.background }, uFogNear: { value: 250 }, uFogFar: { value: 550 },
      uFadeNear: { value: 1200 }, uFadeFar: { value: 1800 },
    };
    const material = createBuildingMaterial(uniforms);
    const layer = createBuildingLayer({ THREE, group: scene, material, uniforms, elevationMax: 1800 });
    const records = {
      cx: [-42, -19, 2, 25, 46, -36, -8, 19, 46],
      cy: [-5, -6, -4, -6, -5, 19, 20, 20, 21],
      bz: Array(9).fill(0), length: [13, 12, 12, 10, 11, 16, 12, 14, 15],
      width: [8, 9, 9, 7, 8, 10, 7, 9, 8], height: [5.5, 5.5, 5.5, 3.5, 5.5, 8, 3.5, 6, 7],
      angle: [0.17, 0, -0.22, 0.07, 0.27, 0.15, 0.38, -0.04, -0.1],
      roof: [1, 1, 2, 1, 1, 1, 1, 0, 1], type: [0, 0, 0, 3, 0, 1, 3, 2, 0],
      color: [1, 0, 2, 11, 1, 6, 4, 9, 0],
    };
    const house = builders.makeHouseGeometry();
    const count = layer.addCell(house, records, records.cx.map((_, i) => i));
    const houses = scene.children[0].geometry;
    const seeds = [];
    for (let x = -3; x <= 3; x++) {
      for (let y = 0; y < 3; y++) seeds.push([x * 48, 65 + y * 48, 12 + 3 * y]);
    }
    seeds.push([-90, 3, 12], [88, 0, 10]);
    const forestBuffer = new ArrayBuffer(8 + 24 * seeds.length);
    new Uint8Array(forestBuffer).set(new TextEncoder().encode('TRE2'));
    const view = new DataView(forestBuffer);
    view.setUint32(4, seeds.length, true);
    seeds.forEach(([x, y, height], i) => {
      const offset = 8 + 24 * i;
      new Float32Array(forestBuffer, offset, 4).set([x, y, 0, height]);
      new Uint8Array(forestBuffer, offset + 16, 3).set([i % 3, 128, i * 79 % 255]);
    });
    const tree = builders.makeTreeGeometry();
    const treeMaterial = createTreeMaterial(uniforms);
    let treeBytes = 0;
    const forest = generateForestBins({ forestBuffer, BASE_SINK: 0, onBin(bin) {
      const { geometry, bytes } = builders.buildTreeInstances(tree, bin);
      treeBytes += bytes;
      const mesh = new THREE.Mesh(geometry, treeMaterial);
      mesh.frustumCulled = false;
      scene.add(mesh);
    } });
    const camera = new THREE.PerspectiveCamera(29, 1.8, 0.2, 6000);
    camera.up.set(0, 0, 1);
    camera.position.set(45, -118, 39);
    camera.lookAt(0, 13, 5);
    const renderer = new THREE.WebGLRenderer({ logarithmicDepthBuffer: true, antialias: !!preview });
    renderer.setSize(preview ? 900 : 288, preview ? 500 : 160);
    renderer.render(scene, camera);
    const { calls, triangles } = renderer.info.render;
    const gl = renderer.getContext();
    const pixels = new Uint8Array(gl.drawingBufferWidth * gl.drawingBufferHeight * 4);
    gl.readPixels(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    let leaves = 0, paint = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i+1] > pixels[i] * 1.3 && pixels[i+1] > pixels[i+2]) leaves++;
      if (pixels[i] > 2 * pixels[i+1]) paint++;
    }
    const attributes = Object.values(houses.attributes).filter(a => a.isInstancedBufferAttribute);
    const houseBytes = attributes.reduce((n, a) => n + a.array.byteLength, 0);
    let image;
    if (preview) {
      // Add a plain ground plane to the illustration after counting scenery.
      scene.add(new THREE.Mesh(new THREE.PlaneGeometry(500, 500), new THREE.MeshBasicMaterial({ color: 0x344623 })));
      renderer.render(scene, camera);
      image = renderer.domElement.toDataURL();
    }
    // A 6.5 m half-width ends just before a cell boundary. The extra 0.5 m
    // clearing must still reach across that boundary without masking the forest.
    const { buildRoadGridData } = await import('/src/client/core/road-grid.js');
    const { roadMaskUniformsGLSL, roadMaskFunctionGLSL } = await import('/src/client/shaders/road-mask-glsl.js');
    const roads = [new Float32Array([93.4, 0, 93.4, 90]), ...Array.from({ length: 4 }, () => new Float32Array())];
    installRoadGrid(THREE, uniforms, buildRoadGridData(roads, {
      cell: 100, centerX: 0, centerY: 0, src: { xMin: 0, xMax: 200, yMin: 0, yMax: 100 },
    }));
    const check = new THREE.ShaderMaterial({
      uniforms,
      vertexShader: 'void main(){gl_Position=vec4(position,1.0);}',
      fragmentShader: roadMaskUniformsGLSL + roadMaskFunctionGLSL + `
        void main(){
          float x = gl_FragCoord.x < 1.0 ? 93.4 : (gl_FragCoord.x < 2.0 ? 100.1 : 100.6);
          vec2 p = gl_FragCoord.x < 3.0 ? vec2(x,45.0) : vec2(93.4,-6.9);
          gl_FragColor = vec4(roadFootprintHalfWidth(p, 0.5) > 0.0 ? 1.0 : 0.0);
        }`,
    });
    scene.clear();
    scene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), check));
    renderer.render(scene, camera);
    gl.readPixels(0, 0, 4, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    const mask = [pixels[0], pixels[4], pixels[8], pixels[12]];
    return { count, forest, treeBytes, houseBytes, calls, triangles, image, leaves, paint, mask, error: gl.getError() };
  }, !!preview);
  assert.deepEqual(errors, []);
  assert.equal(result.error, 0);
  assert.deepEqual(result.mask, [255, 255, 0, 255]);
  const { count, forest, treeBytes, houseBytes, calls, triangles, image } = result;
  if (preview) await writeFile(preview, Buffer.from(image.split(',')[1], 'base64'));
  assert.equal(count, 9);
  assert.equal(calls, 1 + forest.cells);
  assert.equal(forest.instances, 20 * forest.seeds);
  assert.ok(triangles <= count * 14 + forest.seeds * 16 * 26);
  assert.ok(treeBytes <= forest.seeds * 16 * 48);
  assert.ok(houseBytes <= count * 56);
  assert.ok(result.leaves > 100 && result.paint > 100);
});
