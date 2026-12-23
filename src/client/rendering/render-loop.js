import { adaptiveQuality } from './adaptive-quality.js';
import { createProfiler } from './performance.js';
/**
 * @file Coordinates the viewer frame loop without taking ownership of shared scene, camera, renderer, or system references.
 */

import { updateFps, updateHud } from '../ui/hud.js';

/**
 * Reports whether the URL carries ?debug=1 so the loop can emit per-subsystem timing into the HUD. Returns false during tests where window.location.search is absent.
 */
function debugFlagEnabled() {
  if (typeof window === 'undefined' || !window.location) return false;
  try {
    return new URLSearchParams(window.location.search).get('debug') === '1';
  } catch {
    return false;
  }
}

/**
 * Starts the on-demand render loop that advances controls, visibility, cache maintenance, and presentation in a stable order.
 * The loop only orchestrates shared controls, camera, renderer, scene, terrain, systems, cache, and compass references; their lifetimes remain owned by the caller.
 */
export function startRenderLoop({ onView, controls, camera, culler, terrain, systems, getBldRange, tileCache, renderer, scene, compass, prepareRidges }) {
  let last = performance.now(), frames = 0;
  let lastFrameTime = performance.now();
  let scheduled = false;
  function requestRender() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(loop);
  }
  let moved = false;
  const quality = adaptiveQuality(renderer, requestRender);
  controls.addEventListener('change', () => { moved = true; requestRender(); });
  systems.roadtrip?.onChange(requestRender);
  renderer.domElement?.addEventListener('webglcontextrestored', requestRender);

  const debug = debugFlagEnabled();
  const perfTotals = debug
    ? { controls: 0, roadtrip: 0, labels: 0, terrain: 0, buildings: 0, forest: 0, render: 0, compass: 0 }
    : null;
  let perfSamples = 0;
  let continuous = false;
  const profiler = debug && createProfiler(renderer, systems.roadtrip, window.__viewer.groups);
  if (profiler) window.__viewer.performance = profiler;

  /**
   * Times a phase only when debug instrumentation is active. The function call cost is paid even when disabled, so the wrapper is only used in hot phases.
   */
  function timed(name, fn) {
    if (!debug) { fn(); return; }
    const t0 = performance.now();
    fn();
    perfTotals[name] += performance.now() - t0;
  }

  /**
   * Executes one animation frame in the required pipeline order: controls, recycle, camera matrix, frustum, terrain, buildings/forest cull, cache evict, render, compass, then HUD.
   * Keeping this sequence explicit prevents culling or overlays from using stale camera state.
   */
  function loop() {
    scheduled = false;
    const tNow = performance.now();
    if (debug) profiler.begin(continuous && !document.hidden ? tNow-lastFrameTime : undefined);
    let dt = Math.min(0.1, (tNow - lastFrameTime) / 1000); // clamp to 100ms to avoid huge jumps after tab-switches
    lastFrameTime = tNow;
    if (debug) dt = profiler.step(dt);
    timed('controls', () => controls.update());
    if (systems.roadtrip) timed('roadtrip', () => systems.roadtrip.update(dt));
    const driving = systems.roadtrip?.getState().mode === 'driving';
    if (driving) requestRender();
    quality(tNow, driving || moved);
    moved = false;
    onView?.();
    if (systems.labels) timed('labels', () => systems.labels.update(camera));
    terrain.recycleAll();

    camera.updateMatrixWorld();
    culler.update(camera);

    timed('terrain', () => terrain.visitRoot());
    timed('buildings', () => systems.buildings.cull({ camera, frustum: culler.frustum, rangeMetres: getBldRange() }));
    timed('forest', () => systems.forest.cull({ camera, frustum: culler.frustum }));
    tileCache.evict();
    if (debug) profiler.startGpu();
    timed('render', () => {
      prepareRidges?.();
      renderer.render(scene, camera);
    });
    timed('compass', () => compass.render());

    frames++;
    continuous = scheduled && !document.hidden;
    if (debug) {
      perfSamples++;
      profiler.end(tNow, () => Object.entries(perfTotals)
        .sort((a,b) => b[1]-a[1])
        .map(([k,v]) => k.padEnd(9) + (v/perfSamples).toFixed(2).padStart(6) + ' ms'));
    }
    const now = performance.now();
    // An idle scene may have no further frames with which to refresh the HUD.
    updateHud({ drawn: terrain.getDrawnCount(), cacheSize: tileCache.size });
    if (now - last > 500) {
      updateFps(frames * 1000 / (now - last));
      frames = 0; last = now;

      if (debug) {
        for (const key of Object.keys(perfTotals)) perfTotals[key] = 0;
        perfSamples = 0;
      }
    }
  }

  requestRender();
  return requestRender;
}
