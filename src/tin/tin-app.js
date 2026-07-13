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

// ---------------------------------------------------------------------------
// USER-REPORTED ISSUE #3 ("no loading feedback"): a small, non-modal corner
// panel tracking the handful of large assets tin.html fetches on startup
// (tin/meta.json, terrain tiles, osm.bin, buildings.bin, forest.bin,
// footprints.bin), with byte-level percentage for the big binaries via
// streaming fetch (response.body reader + Content-Length) and a stage-text
// slot for post-download parse steps. Every tin-* loader module already
// accepts an injectable `fetchImpl` option (see tin-roadgrid.js/tin-
// footprints.js/tin-buildings.js/tin-trees.js), so progress tracking is
// wired in here by swapping in a tracking fetchImpl per asset rather than
// touching any of those modules.
// ---------------------------------------------------------------------------

const LOADING_ITEMS = [
  ['meta', 'tin/meta.json'],
  ['tiles', 'terrain tiles'],
  ['osm', 'osm.bin (roads)'],
  ['buildings', 'buildings.bin'],
  ['forest', 'forest.bin (forest)'],
  ['footprints', 'footprints.bin'],
];

const TERMINAL_LOADING_STATUSES = new Set(['done', 'error']);

/** Formats a byte count as a short human string ("13.2 MB", "930 KB", "412 B") for the loading overlay. */
function formatBytes(n) {
  if (!n) return '0 B';
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)} MB`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(0)} KB`;
  return `${Math.round(n)} B`;
}

/**
 * Creates the loading-progress overlay + tracker. Returns `{ state, setItem, trackedFetch, hide }`:
 * `state` is the live object assigned to `window.__tin.loading` (`{ done, items }`, mutated in
 * place so callers/tests always see the latest snapshot by reference); `setItem(key, patch)`
 * merges a status update and re-renders; `trackedFetch(key)` returns a `(url, opts) => Response`
 * function suitable for any tin-* module's `fetchImpl` option, reporting streamed byte progress
 * for that one asset; `hide()` fades and removes the DOM panel (state itself is left alone so
 * late-running assertions can still read `state.done`/`state.items`).
 *
 * Visually mirrors showMissingTilesOverlay's dark rounded panel, but stays a small corner panel
 * (not a full-screen modal) so it never blocks first paint — terrain/tiles render as soon as
 * they arrive regardless of overlay state — and auto-hides once every tracked item has settled
 * (loaded or failed; a failed *optional* asset still counts as settled, matching this codebase's
 * "never let a missing optional asset break bootstrap" convention elsewhere in this file).
 */
function createLoadingTracker() {
  const state = { done: false, items: {} };
  for (const [key, label] of LOADING_ITEMS) {
    state.items[key] = { label, status: 'pending', loaded: 0, total: 0 };
  }

  let panelEl = null;
  let hideTimer = null;

  function statusIcon(status) {
    if (status === 'done') return '✓';
    if (status === 'error') return '⚠';
    return '…';
  }

  function statusText(item) {
    switch (item.status) {
      case 'done': return 'done';
      case 'error': return 'failed (skipped)';
      case 'parsing': return item.note || 'parsing…';
      case 'loading':
        if (item.total) {
          const pct = Math.min(100, Math.round((item.loaded / item.total) * 100));
          return `${pct}% (${formatBytes(item.loaded)}/${formatBytes(item.total)})`;
        }
        return item.loaded ? `${formatBytes(item.loaded)}…` : 'loading…';
      default: return 'pending';
    }
  }

  function render() {
    if (!panelEl) {
      panelEl = document.createElement('div');
      panelEl.id = 'tin-loading-overlay';
      panelEl.style.cssText = 'position:fixed;left:8px;bottom:8px;max-width:300px;padding:8px 10px;'
        + 'background:rgba(0,0,0,.55);border-radius:6px;font:12px/1.5 system-ui,sans-serif;'
        + 'color:#cdd;z-index:9998;transition:opacity .4s ease;pointer-events:none;';
      document.body.appendChild(panelEl);
    }
    const rows = LOADING_ITEMS.map(([key]) => {
      const item = state.items[key];
      const color = item.status === 'error' ? '#f88' : item.status === 'done' ? '#8f8' : '#9ec7ff';
      return `<div>${statusIcon(item.status)} ${item.label}: <span style="color:${color}">${statusText(item)}</span></div>`;
    }).join('');
    panelEl.innerHTML = `<div style="font-weight:600;color:#f4c96b;margin-bottom:4px;">Loading assets</div>${rows}`;
  }

  function hide() {
    if (!panelEl) return;
    const el = panelEl;
    el.style.opacity = '0';
    setTimeout(() => el.remove(), 450);
    panelEl = null;
  }

  function setItem(key, patch) {
    const cur = state.items[key];
    if (!cur) return;
    if (cur.status === 'error' && patch.status === 'done') return; // error is terminal
    state.items[key] = { ...cur, ...patch };
    const allSettled = LOADING_ITEMS.every(([k]) => TERMINAL_LOADING_STATUSES.has(state.items[k].status));
    state.done = allSettled;
    render();
    if (allSettled && !hideTimer) {
      hideTimer = setTimeout(hide, 700);
    }
  }

  /**
   * Wraps `fetch` with byte-level progress reporting for one loading-overlay item, returning a
   * fetchImpl-compatible function (`(url, opts) => Promise<Response>`) suitable for the
   * `fetchImpl` option every tin-* loader module already accepts. The response body is wrapped
   * in a progress-reporting pass-through stream, so the eventual consumer owns the only
   * full-file allocation instead of retaining chunks and concatenating another copy first.
   */
  function trackedFetch(key) {
    return async (url, opts) => {
      setItem(key, { status: 'loading', loaded: 0, total: 0 });
      let res;
      try {
        res = await fetch(url, opts);
      } catch (e) {
        setItem(key, { status: 'error' });
        throw e;
      }
      if (!res.ok || !res.body) {
        setItem(key, { status: res.ok ? 'parsing' : 'error' });
        return res;
      }
      const total = Number(res.headers.get('content-length')) || 0;
      const reader = res.body.getReader();
      let loaded = 0;
      let lastRender = 0;
      const prefix = new Uint8Array(8);
      let prefixLength = 0;
      const stream = new ReadableStream({
        async pull(controller) {
          try {
            const { done, value } = await reader.read();
            if (done) {
              let note = 'parsing…';
              if (key === 'forest' && prefixLength >= 8) {
                try {
                  const n = new DataView(prefix.buffer).getUint32(4, true);
                  note = `parsing forest seeds: ${n.toLocaleString()}…`;
                } catch { /* keep generic note */ }
              }
              setItem(key, { status: 'parsing', loaded, total: total || loaded, note });
              controller.close();
              return;
            }
            if (prefixLength < prefix.length) {
              const n = Math.min(prefix.length - prefixLength, value.byteLength);
              prefix.set(value.subarray(0, n), prefixLength);
              prefixLength += n;
            }
            loaded += value.byteLength;
            const now = performance.now();
            if (now - lastRender > 80 || (total && loaded >= total)) {
              lastRender = now;
              setItem(key, { status: 'loading', loaded, total });
            }
            controller.enqueue(value);
          } catch (error) {
            controller.error(error);
          }
        },
        cancel(reason) {
          return reader.cancel(reason);
        },
      });

      return new Response(stream, {
        status: res.status,
        statusText: res.statusText,
        headers: res.headers,
      });
    };
  }

  return { state, setItem, trackedFetch, hide };
}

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
  controls.panSpeed = 1.0; // overwritten every frame by updateAdaptivePan() below (fix #1)
  controls.update();

  const loading = createLoadingTracker();

  // Dev/e2e debug handle: the Playwright smoke test polls window.__tin.stats, and
  // flyTo lets QA screenshot scripts jump the camera to known centred-world
  // coordinates (e.g. a point on a specific road) without reverse-engineering
  // MapControls' drag/zoom deltas. `controls`/`camera` are exposed too so QA
  // scripts can measure pan/zoom behaviour (e.g. controls.target movement per
  // drag) without re-deriving MapControls' internals. `loading` is the live
  // state object for USER-REPORTED ISSUE #3's loading overlay. Not part of any
  // public API — do not depend on it from production code paths.
  window.__tin = {
    stats: { drawn: 0, verts: 0, cacheSize: 0, fps: 0 },
    loading: loading.state,
    realisticReady: false,
    controls,
    camera,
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
  loading.setItem('meta', { status: 'loading' });
  let metaOk = false;
  let probedMeta = null;
  try {
    const probe = await fetch('tin/meta.json');
    metaOk = probe.ok;
    if (metaOk) {
      const total = Number(probe.headers.get('content-length')) || 0;
      probedMeta = await probe.json();
      loading.setItem('meta', { status: 'done', loaded: total, total });
    } else {
      loading.setItem('meta', { status: 'error' });
    }
  } catch {
    metaOk = false;
    loading.setItem('meta', { status: 'error' });
  }

  if (!metaOk) {
    showMissingTilesOverlay();
    loading.hide();
    startIdleLoop({ renderer, scene, camera, controls });
    return;
  }

  // Keep modes 0-3 in a small shader program so the driver's first terrain
  // compile does not parse/optimise Natural's large procedural function graph.
  // Realistic has its own program and is swapped onto the same cached meshes.
  const material = createTinMaterial({ uExag: 1.4, uMode: 3, realisticEnabled: false });
  const realisticMaterial = createTinMaterial({ uExag: 1.4, uMode: 4, realisticEnabled: true });
  const terrainMaterials = [material, realisticMaterial];
  const culler = createFrustumCuller(THREE);

  // Shaded mode (mats 1-5) needs the same road grid/refs/cls lookup textures the old
  // raster viewer builds from osm.bin, for lane-marking lateral position — see
  // tin-roadgrid.js and 06-shaded-viewer.md (F1). Loading is async and best-effort:
  // the uniform bundle starts as 1x1 dummy textures with uRoadReady=0 (plain asphalt,
  // no markings) and the same objects are mutated in place once osm.bin parses, so
  // merging them into material.uniforms now (by reference) is enough to pick up the
  // live update with no further wiring.
  const tinRoadGrid = createTinRoadGrid({ THREE, fetchImpl: loading.trackedFetch('osm') });
  for (const terrainMaterial of terrainMaterials) {
    Object.assign(terrainMaterial.uniforms, tinRoadGrid.uniforms);
  }
  tinRoadGrid.ready
    .then(() => loading.setItem('osm', { status: 'done' }))
    .catch((e) => { loading.setItem('osm', { status: 'error' }); console.warn('[tin] road grid failed to load', e); });

  // Buildings + trees (06-shaded-viewer.md F2). footprints.bin (FPR1) gates both:
  // buildings drop any instance whose centre falls in a road/water polygon at
  // load time, trees drop seeds the same way at per-cell build time. Both
  // loaders await tinFootprints.ready themselves, so construction order here
  // only matters for readability, not correctness.
  // The systems are constructed eagerly (the render loop culls them every
  // frame), but their heavy fetch+parse is DEFERRED to browser idle time so the
  // terrain comes up and stays interactive first. On modest hardware the trio —
  // footprints.bin (~88 MB), forest.bin (~99 MB parsed into ~4.1M seeds), and
  // buildings.bin (~13 MB) — otherwise runs big synchronous parses that compete
  // with the initial tile load and stall startup. Deferring doesn't reduce the
  // total work, but it lets the map be usable seconds sooner; trees/buildings
  // then stream in shortly after.
  const tinBuildings = createTinBuildings({ THREE, scene, elevationMax: ELEV_MAX, fetchImpl: loading.trackedFetch('buildings') });
  const tinTrees = createTinTrees({ THREE, scene, roadUniforms: tinRoadGrid.uniforms, elevationMax: ELEV_MAX, fetchImpl: loading.trackedFetch('forest') });
  function startHeavyAssets() {
    const tinFootprints = createTinFootprints({ fetchImpl: loading.trackedFetch('footprints') });
    tinFootprints.ready
      .then(() => loading.setItem('footprints', { status: 'done' }))
      .catch(() => loading.setItem('footprints', { status: 'error' }));
    tinBuildings.load(tinFootprints)
      .then(() => loading.setItem('buildings', { status: 'done' }))
      .catch((e) => { loading.setItem('buildings', { status: 'error' }); console.warn('[tin] buildings failed to load', e); });
    tinTrees.load(tinFootprints)
      .then(() => {
        // Feed the forest-coverage map to the terrain material so realistic mode
        // paints a treetop canopy over dense woods (dense-forest mass, zero geometry).
        const cover = tinTrees.getForestCover?.();
        if (cover) {
          for (const terrainMaterial of terrainMaterials) {
            terrainMaterial.uniforms.uForestTex.value = cover.texture;
            terrainMaterial.uniforms.uForestBBox.value.set(cover.bbox[0], cover.bbox[1], cover.bbox[2], cover.bbox[3]);
            terrainMaterial.uniforms.uForestReady.value = 1;
          }
        }
        loading.setItem('forest', { status: 'done' });
      })
      .catch((e) => { loading.setItem('forest', { status: 'error' }); console.warn('[tin] trees failed to load', e); });
  }
  let heavyAssetsScheduled = false;
  function scheduleHeavyAssetsAfterFirstTerrain() {
    if (heavyAssetsScheduled) return;
    heavyAssetsScheduled = true;
    // requestIdleCallback may run between the first few animation frames. Delay
    // registration until a coarse terrain cover is visible so ~200 MB of optional
    // feature IO/parsing cannot compete with first paint and initial navigation.
    setTimeout(() => {
      if (window.requestIdleCallback) window.requestIdleCallback(startHeavyAssets, { timeout: 5000 });
      else setTimeout(startHeavyAssets, 0);
    }, 1500);
  }

  // Shaded/realistic modes do not need per-corner barycentrics or baked flat normals.
  // Start with the indexed-by-material surface representation; wire/fill modes can
  // switch cached tiles back to the exact expanded representation on demand.
  const tinSource = createTinSource({ material, geometryMode: 'surface', metaData: probedMeta });
  const meta = await tinSource.metaReady;

  // Work around a gap in tin-source.js: createTinSource builds THREE.Mesh
  // objects but never adds them to a scene graph (no `scene`/group param on its
  // signature), so nothing would ever render without this. Rather than modify
  // tin-source.js (out of scope for D3/D4 per 04-client-viewer.md's ground
  // rules), wrap `request` here to add each newly built mesh to a local group
  // exactly once, the first time its fetch resolves. This is reported as a
  // deviation; a follow-up should fold scene-adding into tin-source.js itself
  // (or hand it a group directly) so this wrapper can be removed. The source now
  // detaches meshes through removeFromParent() when evicting them, so this group
  // no longer accumulates stale scene nodes during exploration.
  const tinGroup = new THREE.Group();
  scene.add(tinGroup);
  const addedMeshes = new WeakSet();
  let realisticCompileScheduled = false;
  function scheduleRealisticCompile() {
    if (realisticCompileScheduled || typeof renderer.compileAsync !== 'function') return;
    realisticCompileScheduled = true;
    setTimeout(() => {
      const compileWhenIdle = () => {
        const sourceMesh = tinGroup.children.find((child) => child.geometry);
        if (!sourceMesh) {
          realisticCompileScheduled = false;
          return;
        }
        const compileScene = new THREE.Scene();
        const probe = new THREE.Mesh(sourceMesh.geometry, realisticMaterial);
        probe.frustumCulled = false;
        compileScene.add(probe);
        renderer.compileAsync(compileScene, camera)
          .then(() => { window.__tin.realisticReady = true; })
          .catch((error) => { console.warn('[tin] realistic shader warm-up failed', error); })
          .finally(() => compileScene.remove(probe));
      };
      if (window.requestIdleCallback) window.requestIdleCallback(compileWhenIdle, { timeout: 2000 });
      else setTimeout(compileWhenIdle, 0);
    }, 250);
  }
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
    get cacheBytes() { return tinSource.cacheBytes; },
    get cacheByteBudget() { return tinSource.cacheByteBudget; },
  };

  // ---------- UI state ----------
  let exag = 1.4;
  let ssePx = 3;
  let maxZ = meta.maxZ;
  let bldRangeMetres = DEFAULT_BUILDING_RANGE_KM * 1000;
  let treeRangeMetres = DEFAULT_TREE_RANGE_KM * 1000;

  const modeEl = document.getElementById('mode');
  const styleEl = document.getElementById('style');
  const bumpEl = document.getElementById('bump');
  const bumpVEl = document.getElementById('bumpv');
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
  const treeDensityEl = document.getElementById('treeDensity');
  const treeDensityVEl = document.getElementById('treeDensityv');

  modeEl.addEventListener('change', () => {
    const mode = Number(modeEl.value);
    const selectedMaterial = mode >= 4 ? realisticMaterial : material;
    if (mode >= 4) tinSource.ensureSmoothSurfaceNormals();
    selectedMaterial.uniforms.uMode.value = mode;
    tinSource.setMaterial(selectedMaterial);
    tinSource.setGeometryMode(mode >= 3 ? 'surface' : 'expanded');
  });
  styleEl.addEventListener('change', () => {
    realisticMaterial.uniforms.uStyle.value = Number(styleEl.value);
  });
  bumpEl.addEventListener('input', () => {
    const b = Number(bumpEl.value);
    bumpVEl.textContent = b.toFixed(2);
    realisticMaterial.uniforms.uBumpStrength.value = b;
  });
  exagEl.addEventListener('input', () => {
    exag = Number(exagEl.value);
    exagVEl.textContent = exag.toFixed(2);
    for (const terrainMaterial of terrainMaterials) terrainMaterial.uniforms.uExag.value = exag;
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
    // The painted canopy is part of "forest", so the checkbox gates it too.
    for (const terrainMaterial of terrainMaterials) {
      terrainMaterial.uniforms.uForestShow.value = showTreesEl.checked ? 1 : 0;
    }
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
  treeDensityEl.addEventListener('input', () => {
    const value = Number(treeDensityEl.value);
    treeDensityVEl.textContent = String(value);
    tinTrees.setDensity(value);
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

  // USER-REPORTED ISSUE #1 ("pan sensitivity"): standard map-app feel wants pan distance
  // roughly proportional to altitude above ground, so a full-screen drag covers about the
  // same *fraction* of the visible ground at any height instead of MapControls' default
  // fixed panSpeed feeling twitchy up close and sluggish from way up. Altitude is estimated
  // as camera height above controls.target's z — cheap, and target.z tracks ground level
  // closely in practice: MapControls' pan (screenSpacePanning=false) offsets camera and
  // target together by a vector orthogonal to camera.up, so panning alone doesn't drift
  // target.z away from the ground it started on; only an explicit re-target (flyTo, or a
  // future "recentre on terrain" feature) would move it. Clamped to [0.2, 5.0] per the fix's
  // spec so panSpeed never collapses to ~0 at ground level or runs away at extreme altitude.
  function updateAdaptivePan() {
    const altitude = Math.max(1, camera.position.z - controls.target.z);
    controls.panSpeed = Math.min(5.0, Math.max(0.2, altitude / 1000));
  }

  // USER-REPORTED ISSUE #4 ("fog too strong"): a fixed 60 km fog-far made it impossible to
  // zoom out and see the whole region (Rogaland is ~200 km across) — anything past 60 km
  // vanished into the fog colour. Recomputed every frame from camera-to-target distance so
  // zooming out pushes the fog wall back with it (floored at 45 km so low-altitude fog still
  // looks like it always did), with fogNear kept at half of fogFar to preserve the existing
  // near/far fog-ramp shape (mirrors how uFogNear/uFogFar are already wired as mutable
  // uniforms in tin-material.js's createTinMaterial).
  function updateAdaptiveFog() {
    const camTargetDist = camera.position.distanceTo(controls.target);
    const fogFar = Math.max(45000, 3.0 * camTargetDist);
    const fogNear = 0.5 * fogFar;
    for (const terrainMaterial of terrainMaterials) {
      terrainMaterial.uniforms.uFogFar.value = fogFar;
      terrainMaterial.uniforms.uFogNear.value = fogNear;
    }
  }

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

    updateAdaptivePan();
    controls.update();
    camera.updateMatrixWorld();
    updateAdaptiveFog();
    culler.update(camera);
    tinLod.update();
    tinBuildings.cull({ camera, frustum: culler.frustum, rangeMetres: bldRangeMetres });
    tinTrees.cull({ camera, frustum: culler.frustum, rangeMetres: treeRangeMetres });

    const stats = tinLod.getStats();
    const bldStats = tinBuildings.getStats();
    const treeStats = tinTrees.getStats();
    window.__tin.stats = {
      drawn: stats.drawn, verts: stats.verts, cacheSize: stats.cacheSize,
      cacheBytes: stats.cacheBytes, cacheByteBudget: stats.cacheByteBudget, fps,
      buildings: bldStats, trees: treeStats,
    };
    tcountEl.textContent = String(stats.drawn);
    vcountEl.textContent = String(stats.verts);
    ccountEl.textContent = `${stats.cacheSize} (${Math.round(stats.cacheBytes / 1048576)} MB)`;
    fpsEl.textContent = String(fps);
    bcountEl.textContent = `${bldStats.kept.toLocaleString()} (${bldStats.skippedFootprint.toLocaleString()} blocked)`;
    trcountEl.textContent = `${treeStats.instancesLive.toLocaleString()} live / ${treeStats.seeds.toLocaleString()} seeds in ${treeStats.cellsLive} cells (density ${treeStats.density})`;

    // "tiles" loading-overlay item settles on the first frame anything is actually drawn —
    // per-tile byte tracking would be noisy (hundreds of small requests) for little benefit.
    if (loading.state.items.tiles.status !== 'done' && stats.drawn > 0) {
      loading.setItem('tiles', { status: 'done' });
      scheduleRealisticCompile();
      scheduleHeavyAssetsAfterFirstTerrain();
    }

    renderer.render(scene, camera);
  }
  requestAnimationFrame(animate);
}
