/**
 * @file Bootstrap for the "Nocturne" dream viewer (tin-nocturne.html). Reuses the
 * daytime pipeline's data path verbatim — createTinSource, createTinLodController,
 * createFrustumCuller — but swaps in the nocturne terrain material, adds an
 * aurora sky dome, and renders through an UnrealBloom composer so the emissive
 * water glows. No trees/buildings: at night the glowing hydrology is the subject.
 *
 * Kept deliberately self-contained (a trimmed sibling of tin-app.js) so the
 * experiment never touches the working daytime viewer.
 */

import { createFrustumCuller } from '../client/rendering/frustum-culler.js';
import { ELEV_MAX } from '../client/core/constants.js';
import { createTinSource } from './tin-source.js';
import { createTinLodController } from './tin-lod.js';
import { createNocturneTerrainMaterial, createNocturneSky } from './tin-nocturne-material.js';

const SUBSET_CENTER_X = -38760;
const SUBSET_CENTER_Y = -17796;
const SUBSET_ALT = 4000;

export async function initializeNocturne({ THREE, MapControls, EffectComposer, RenderPass, UnrealBloomPass }) {
  if (THREE.Object3D?.DEFAULT_UP) THREE.Object3D.DEFAULT_UP.set(0, 0, 1);

  const canvas = document.querySelector('canvas');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance', logarithmicDepthBuffer: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x05070d);

  const camera = new THREE.PerspectiveCamera(55, window.innerWidth / window.innerHeight, 5, 400000);
  camera.up.set(0, 0, 1);
  camera.position.set(SUBSET_CENTER_X, SUBSET_CENTER_Y - 2600, SUBSET_ALT);

  const controls = new MapControls(camera, renderer.domElement);
  controls.target.set(SUBSET_CENTER_X, SUBSET_CENTER_Y, 300);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.screenSpacePanning = false;
  controls.minDistance = 20;
  controls.maxDistance = 200000;
  controls.maxPolarAngle = Math.PI * 0.495;
  controls.zoomSpeed = 1.5;
  controls.update();

  const material = createNocturneTerrainMaterial();
  const sky = createNocturneSky();
  scene.add(sky);

  const culler = createFrustumCuller(THREE);
  const tinSource = createTinSource({ material });
  const meta = await tinSource.metaReady;

  const tinGroup = new THREE.Group();
  scene.add(tinGroup);
  const added = new WeakSet();
  function requestAndTrack(z, x, y) {
    tinSource.request(z, x, y).then(() => {
      const mesh = tinSource.getMesh(z, x, y);
      if (mesh && !added.has(mesh)) { added.add(mesh); tinGroup.add(mesh); }
    });
  }
  const lodSource = {
    has: (z, x, y) => tinSource.has(z, x, y),
    isCached: (z, x, y) => tinSource.isCached(z, x, y),
    getMesh: (z, x, y) => tinSource.getMesh(z, x, y),
    request: requestAndTrack,
    evict: () => tinSource.evict(),
    get cacheSize() { return tinSource.cacheSize; },
  };

  let exag = 1.6;
  let ssePx = 3;
  const tinLod = createTinLodController({
    THREE, meta, centerX: tinSource.centerX, centerY: tinSource.centerY,
    camera, renderer, frustum: culler.frustum, source: lodSource,
    getExag: () => exag, getSsePx: () => ssePx, getMaxZ: () => meta.maxZ, elevMax: ELEV_MAX,
  });

  // ---- bloom composer: only the bright (>threshold) emissive water blooms ----
  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  // Bloom is low-frequency, so run it at half resolution — much cheaper on
  // weak GPUs with no visible quality loss for a soft glow.
  const bloom = new UnrealBloomPass(
    new THREE.Vector2(window.innerWidth / 2, window.innerHeight / 2),
    1.15,  // strength
    0.7,   // radius
    0.55,  // threshold — dark land stays un-bloomed, glowing water blooms
  );
  composer.addPass(bloom);

  addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
    composer.setSize(window.innerWidth, window.innerHeight);
    bloom.setSize(window.innerWidth / 2, window.innerHeight / 2);
  });

  // ---- UI ----
  const $ = (id) => document.getElementById(id);
  const bind = (id, fn) => { const el = $(id); if (el) el.addEventListener('input', () => fn(el)); };
  bind('exag', (el) => { exag = Number(el.value); material.uniforms.uExag.value = exag; $('exagv').textContent = exag.toFixed(2); });
  bind('glow', (el) => { material.uniforms.uGlow.value = Number(el.value); $('glowv').textContent = Number(el.value).toFixed(2); });
  bind('bloom', (el) => { bloom.strength = Number(el.value); $('bloomv').textContent = Number(el.value).toFixed(2); });
  bind('sse', (el) => { ssePx = Number(el.value); $('ssev').textContent = String(ssePx); });

  window.__tin = {
    stats: { drawn: 0, fps: 0 },
    controls, camera,
    flyTo(x, y, alt = 2000, southOffset = 2600) {
      camera.position.set(x, y - southOffset, alt);
      controls.target.set(x, y, 300);
      controls.update();
    },
  };

  const tEl = $('tcount'); const fpsEl = $('fps');
  let last = performance.now(); let frames = 0; let acc = 0; let fps = 0;
  const clock = new THREE.Clock();

  function animate(now) {
    requestAnimationFrame(animate);
    const dt = now - last; last = now; frames += 1; acc += dt;
    if (acc >= 500) { fps = Math.round((frames * 1000) / acc); frames = 0; acc = 0; }

    controls.update();
    camera.updateMatrixWorld();
    culler.update(camera);
    tinLod.update();

    const t = clock.getElapsedTime();
    material.uniforms.uTime.value = t;
    sky.material.uniforms.uTime.value = t;
    sky.position.copy(camera.position);

    const stats = tinLod.getStats();
    window.__tin.stats = { drawn: stats.drawn, fps };
    if (tEl) tEl.textContent = String(stats.drawn);
    if (fpsEl) fpsEl.textContent = String(fps);

    composer.render();
  }
  requestAnimationFrame(animate);
}
