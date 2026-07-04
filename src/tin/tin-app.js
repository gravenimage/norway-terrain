/**
 * @file Bootstraps the TIN wireframe viewer page (`tin.html`): renderer/camera/
 * controls, the missing-tiles friendly overlay, tile source + material + LOD
 * controller wiring, UI control bindings, HUD updates, and the render loop.
 * Mirrors src/client/init.js's bootstrap style (single async entry point wrapped
 * in a try/catch that surfaces fatal errors as a fixed overlay instead of a blank
 * page) but trimmed to this package's scope — see
 * docs/plans/2026-07-04-tin-wireframe/04-client-viewer.md (D6). Read-only reuse
 * of two `src/client/` modules (frustum-culler.js, core/constants.js) per that
 * doc's ground rules; nothing under src/client/ is modified.
 */

import { createFrustumCuller } from '../client/rendering/frustum-culler.js';
import { ELEV_MAX, DEFAULT_BUILDING_RANGE_KM } from '../client/core/constants.js';
import { createTinMaterial } from './tin-material.js';
import { createTinRoadGrid } from './tin-roadgrid.js';
import { createTinFootprints } from './tin-footprints.js';
import { createTinBuildings } from './tin-buildings.js';
import { createTinTrees } from './tin-trees.js';
import { createTinSource } from './tin-source.js';
import { createTinLodController } from './tin-lod.js';

// Tree lazy-instancing range defaults (06-shaded-viewer.md "Trees"): no
// core/constants.js entry exists for this TIN-only control, so it is local
// here, matching this file's existing SUBSET_*/EXACT_COMMANDS convention.
const DEFAULT_TREE_RANGE_KM = 8;

// Byrkjedal dev-subset bbox centre in centred EPSG:25833 coords (matches
// tin_build.py --subset byrkjedal's printed "subset bbox (centred)" midpoint).
// Hardcoded per 04-client-viewer.md D6 ("hardcode a sensible position ... refine
// by eye") — there is no meta-driven subset bbox to read this from at runtime.
const SUBSET_CENTER_X = -38760;
const SUBSET_CENTER_Y = -17796;
const SUBSET_ALT = 4000;
const SUBSET_SOUTH_OFFSET = 4000; // camera sits this far south of target, looking north-ish

const EXACT_COMMANDS = [
  'uv run --with numpy --with shapely --with pyproj --with requests python water_fetch.py',
  'uv run --with numpy --with rasterio --with shapely --with scipy --with triangle python tin_build.py --subset byrkjedal --levels 5 6',
].join('\n');

/**
 * Renders a fixed-position, centered overlay explaining that TIN tiles are generated
 * on demand and never committed, with the exact commands to build the Byrkjedal dev
 * subset. Shown instead of letting a `tin/meta.json` 404 surface as a console error
 * or an empty, unexplained page. Idempotent: a second call replaces the prior message.
 */
function showMissingTilesOverlay() {
  const existing = document.getElementById('tin-missing-overlay');
  if (existing) existing.remove();
  const div = document.createElement('div');
  div.id = 'tin-missing-overlay';
  div.style.cssText = 'position:fixed;inset:0;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,0.85);color:#fff;font:14px/1.5 system-ui,sans-serif;z-index:99999;padding:24px;text-align:center;';
  div.innerHTML = `<div style="max-width:640px">
    <h2 style="margin:0 0 12px;font-size:18px;color:#f4c96b">TIN tiles not generated yet</h2>
    <p style="margin:0 0 10px;color:#ccd">This viewer reads on-demand tiles from <code>tin/</code>, which are never committed. Generate the water data and the Byrkjedal dev subset, then reload:</p>
    <pre style="white-space:pre-wrap;text-align:left;background:#111;padding:12px;border-radius:4px;overflow:auto;max-height:40vh">${EXACT_COMMANDS}</pre>
    <p style="margin:12px 0 0;color:#aaa">Full-region build (all tiles, much longer): <code>python tin_build.py</code> with no <code>--subset</code>.</p>
  </div>`;
  document.body.appendChild(div);
}

/**
 * Renders a fixed-position overlay for unexpected fatal bootstrap errors (anything
 * other than the expected "tiles not generated yet" case), mirroring init.js's
 * showBootError so the page never silently goes blank on a genuine bug.
 */
function showBootError(err) {
  try {
    const existing = document.getElementById('tin-boot-error');
    if (existing) existing.remove();
    const div = document.createElement('div');
    div.id = 'tin-boot-error';
    div.style.cssText = 'position:fixed;inset:0;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,0.85);color:#fff;font:14px/1.4 system-ui,sans-serif;z-index:99999;padding:24px;text-align:center;';
    const msg = (err && (err.message || String(err))) || 'unknown error';
    div.innerHTML = `<div style="max-width:640px"><h2 style="margin:0 0 12px;font-size:18px;color:#f88">TIN viewer failed to start</h2><pre style="white-space:pre-wrap;text-align:left;background:#111;padding:12px;border-radius:4px;overflow:auto;max-height:50vh">${msg.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]))}</pre></div>`;
    document.body.appendChild(div);
  } catch { /* nothing more we can do */ }
}

/**
 * Starts a minimal render loop with no TIN systems attached, used when the offline
 * build hasn't produced tin/meta.json yet. Keeps the page "idle but alive" (camera
 * controls respond, the canvas keeps painting) instead of a frozen or dead tab
 * while the missing-tiles overlay is showing.
 */
function startIdleLoop({ renderer, scene, camera, controls }) {
  function tick() {
    requestAnimationFrame(tick);
    controls.update();
    renderer.render(scene, camera);
  }
  requestAnimationFrame(tick);
}

/**
 * Initializes the TIN wireframe viewer from externally supplied Three.js
 * dependencies. Any failure during bootstrap surfaces through showBootError so
 * the page does not silently render blank; the one expected failure mode (the
 * offline TIN build hasn't been run) is detected explicitly beforehand and shown
 * as a friendly overlay instead.
 */
export async function initializeTinViewer(deps) {
  try {
    return await _initializeTinViewerImpl(deps);
  } catch (err) {
    console.error('[tin] initialization failed', err);
    showBootError(err);
    throw err;
  }
}

/**
 * Internal bootstrap body. Extracted so the outer initializeTinViewer can wrap it
 * in a single try/catch without indenting the entire module.
 */
async function _initializeTinViewerImpl({ THREE, MapControls }) {
  if (THREE.Object3D?.DEFAULT_UP) {
    THREE.Object3D.DEFAULT_UP.set(0, 0, 1);
  }

  const canvas = document.querySelector('canvas');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance', logarithmicDepthBuffer: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0a0e16);

  const camera = new THREE.PerspectiveCamera(55, window.innerWidth / window.innerHeight, 5, 200000);
  camera.up.set(0, 0, 1);
  camera.position.set(SUBSET_CENTER_X, SUBSET_CENTER_Y - SUBSET_SOUTH_OFFSET, SUBSET_ALT);

  const controls = new MapControls(camera, renderer.domElement);
  controls.target.set(SUBSET_CENTER_X, SUBSET_CENTER_Y, 300);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.screenSpacePanning = false;
  controls.minDistance = 20;
  controls.maxDistance = 150000;
  controls.maxPolarAngle = Math.PI * 0.49;
  controls.zoomSpeed = 1.6;
  controls.update();

  // Dev/e2e debug handle: the Playwright smoke test polls window.__tin.stats, and
  // flyTo lets QA screenshot scripts jump the camera to known centred-world
  // coordinates (e.g. a point on a specific road) without reverse-engineering
  // MapControls' drag/zoom deltas. Not part of any public API — do not depend on
  // it from production code paths.
  window.__tin = {
    stats: { drawn: 0, verts: 0, cacheSize: 0, fps: 0 },
    flyTo(x, y, alt = 200, southOffset = 150) {
      camera.position.set(x, y - southOffset, alt);
      controls.target.set(x, y, 0);
      controls.update();
    },
  };

  addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });

  // TIN tiles are generated on demand by tin_build.py and are never committed
  // (see 00-overview.md). Probe tin/meta.json explicitly before wiring any tile
  // fetching so a missing build shows a friendly overlay with the exact build
  // commands rather than surfacing as a console error or a silently empty page.
  let metaOk = false;
  try {
    const probe = await fetch('tin/meta.json');
    metaOk = probe.ok;
  } catch {
    metaOk = false;
  }

  if (!metaOk) {
    showMissingTilesOverlay();
    startIdleLoop({ renderer, scene, camera, controls });
    return;
  }

  const material = createTinMaterial({ uExag: 1.4, uMode: 3 });
  const culler = createFrustumCuller(THREE);

  // Shaded mode (mats 1-5) needs the same road grid/refs/cls lookup textures the old
  // raster viewer builds from osm.bin, for lane-marking lateral position — see
  // tin-roadgrid.js and 06-shaded-viewer.md (F1). Loading is async and best-effort:
  // the uniform bundle starts as 1x1 dummy textures with uRoadReady=0 (plain asphalt,
  // no markings) and the same objects are mutated in place once osm.bin parses, so
  // merging them into material.uniforms now (by reference) is enough to pick up the
  // live update with no further wiring.
  const tinRoadGrid = createTinRoadGrid({ THREE });
  Object.assign(material.uniforms, tinRoadGrid.uniforms);
  tinRoadGrid.ready.catch((e) => console.warn('[tin] road grid failed to load', e));

  // Buildings + trees (06-shaded-viewer.md F2). footprints.bin (FPR1) gates both:
  // buildings drop any instance whose centre falls in a road/water polygon at
  // load time, trees drop seeds the same way at per-cell build time. Both
  // loaders await tinFootprints.ready themselves, so construction order here
  // only matters for readability, not correctness.
  const tinFootprints = createTinFootprints({});
  const tinBuildings = createTinBuildings({ THREE, scene, elevationMax: ELEV_MAX });
  const tinTrees = createTinTrees({ THREE, scene, roadUniforms: tinRoadGrid.uniforms, elevationMax: ELEV_MAX });
  tinBuildings.load(tinFootprints).catch((e) => console.warn('[tin] buildings failed to load', e));
  tinTrees.load(tinFootprints).catch((e) => console.warn('[tin] trees failed to load', e));

  const tinSource = createTinSource({ material });
  const meta = await tinSource.metaReady;

  // Work around a gap in tin-source.js: createTinSource builds THREE.Mesh
  // objects but never adds them to a scene graph (no `scene`/group param on its
  // signature), so nothing would ever render without this. Rather than modify
  // tin-source.js (out of scope for D3/D4 per 04-client-viewer.md's ground
  // rules), wrap `request` here to add each newly built mesh to a local group
  // exactly once, the first time its fetch resolves. This is reported as a
  // deviation; a follow-up should fold scene-adding into tin-source.js itself
  // (or hand it a group directly) so this workaround can be removed, and should
  // also address that evicted tiles' meshes are left parented in the group
  // (harmless — invisible, only a small stale-node bookkeeping cost — but not
  // reclaimed) since eviction doesn't report which keys it dropped.
  const tinGroup = new THREE.Group();
  scene.add(tinGroup);
  const addedMeshes = new WeakSet();
  function requestAndTrack(z, x, y) {
    tinSource.request(z, x, y).then(() => {
      const mesh = tinSource.getMesh(z, x, y);
      if (mesh && !addedMeshes.has(mesh)) {
        addedMeshes.add(mesh);
        tinGroup.add(mesh);
      }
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

  // ---------- UI state ----------
  let exag = 1.4;
  let ssePx = 3;
  let maxZ = meta.maxZ;
  let bldRangeMetres = DEFAULT_BUILDING_RANGE_KM * 1000;
  let treeRangeMetres = DEFAULT_TREE_RANGE_KM * 1000;

  const modeEl = document.getElementById('mode');
  const exagEl = document.getElementById('exag');
  const exagVEl = document.getElementById('exagv');
  const sseEl = document.getElementById('sse');
  const sseVEl = document.getElementById('ssev');
  const maxzEl = document.getElementById('maxz');
  const maxzVEl = document.getElementById('maxzv');
  const showBldEl = document.getElementById('showBld');
  const showTreesEl = document.getElementById('showTrees');
  const bldRangeEl = document.getElementById('bldRange');
  const bldRangeVEl = document.getElementById('bldRangev');
  const treeRangeEl = document.getElementById('treeRange');
  const treeRangeVEl = document.getElementById('treeRangev');

  modeEl.addEventListener('change', () => {
    material.uniforms.uMode.value = Number(modeEl.value);
  });
  exagEl.addEventListener('input', () => {
    exag = Number(exagEl.value);
    exagVEl.textContent = exag.toFixed(2);
    material.uniforms.uExag.value = exag;
    tinBuildings.setExaggeration(exag);
    tinTrees.setExaggeration(exag);
  });
  sseEl.addEventListener('input', () => {
    ssePx = Number(sseEl.value);
    sseVEl.textContent = String(ssePx);
  });
  maxzEl.addEventListener('input', () => {
    maxZ = Number(maxzEl.value);
    maxzVEl.textContent = String(maxZ);
  });
  showBldEl.addEventListener('change', () => {
    tinBuildings.setVisible(showBldEl.checked);
  });
  showTreesEl.addEventListener('change', () => {
    tinTrees.setVisible(showTreesEl.checked);
  });
  bldRangeEl.addEventListener('input', () => {
    bldRangeMetres = Number(bldRangeEl.value) * 1000;
    bldRangeVEl.textContent = bldRangeEl.value;
    tinBuildings.setRange(bldRangeMetres);
  });
  treeRangeEl.addEventListener('input', () => {
    treeRangeMetres = Number(treeRangeEl.value) * 1000;
    treeRangeVEl.textContent = treeRangeEl.value;
    tinTrees.setRange(treeRangeMetres);
  });
  tinBuildings.setRange(bldRangeMetres);
  tinTrees.setRange(treeRangeMetres);

  const tinLod = createTinLodController({
    THREE,
    meta,
    centerX: tinSource.centerX,
    centerY: tinSource.centerY,
    camera,
    renderer,
    frustum: culler.frustum,
    source: lodSource,
    getExag: () => exag,
    getSsePx: () => ssePx,
    getMaxZ: () => maxZ,
    elevMax: ELEV_MAX,
  });

  // ---------- HUD ----------
  const tcountEl = document.getElementById('tcount');
  const vcountEl = document.getElementById('vcount');
  const ccountEl = document.getElementById('ccount');
  const fpsEl = document.getElementById('fps');
  const bcountEl = document.getElementById('bcount');
  const trcountEl = document.getElementById('trcount');

  let lastTime = performance.now();
  let frames = 0;
  let fpsAccum = 0;
  let fps = 0;

  /**
   * Per-frame tick: advances controls/frustum, runs one LOD selection pass, mirrors
   * stats into the HUD DOM and window.__tin.stats (read by the Playwright smoke
   * test), and renders. fps is a rolling estimate refreshed twice a second so the
   * HUD number doesn't jitter every frame.
   */
  function animate(now) {
    requestAnimationFrame(animate);

    const dt = now - lastTime;
    lastTime = now;
    frames += 1;
    fpsAccum += dt;
    if (fpsAccum >= 500) {
      fps = Math.round((frames * 1000) / fpsAccum);
      frames = 0;
      fpsAccum = 0;
    }

    controls.update();
    camera.updateMatrixWorld();
    culler.update(camera);
    tinLod.update();
    tinBuildings.cull({ camera, frustum: culler.frustum, rangeMetres: bldRangeMetres });
    tinTrees.cull({ camera, frustum: culler.frustum, rangeMetres: treeRangeMetres });

    const stats = tinLod.getStats();
    const bldStats = tinBuildings.getStats();
    const treeStats = tinTrees.getStats();
    window.__tin.stats = {
      drawn: stats.drawn, verts: stats.verts, cacheSize: stats.cacheSize, fps,
      buildings: bldStats, trees: treeStats,
    };
    tcountEl.textContent = String(stats.drawn);
    vcountEl.textContent = String(stats.verts);
    ccountEl.textContent = String(stats.cacheSize);
    fpsEl.textContent = String(fps);
    bcountEl.textContent = `${bldStats.kept.toLocaleString()} (${bldStats.skippedFootprint.toLocaleString()} blocked)`;
    trcountEl.textContent = `${treeStats.instancesLive.toLocaleString()} live / ${treeStats.seeds.toLocaleString()} seeds in ${treeStats.cellsLive} cells`;

    renderer.render(scene, camera);
  }
  requestAnimationFrame(animate);
}
