// Debug-only, asynchronous measurements. Never wait for a GPU result.
export function createGpuTimer(gl) {
  const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  if (!ext) return null;
  const pending = [];
  let active;
  function clear() {
    for (const { query } of pending) gl.deleteQuery(query);
    pending.length = 0;
  }
  return {
    begin(frame) {
      if (gl.isContextLost()) { clear(); return; }
      if (pending.length && gl.getParameter(ext.GPU_DISJOINT_EXT)) clear();
      while (pending.length && gl.getQueryParameter(pending[0].query, gl.QUERY_RESULT_AVAILABLE)) {
        const item = pending.shift();
        item.frame.gpu = gl.getQueryParameter(item.query, gl.QUERY_RESULT) / 1e6;
        gl.deleteQuery(item.query);
      }
      if (pending.length >= 4) return;
      const query = gl.createQuery();
      if (!query) return;
      active = { frame, query };
      gl.beginQuery(ext.TIME_ELAPSED_EXT, query);
    },
    end() {
      if (!active) return;
      gl.endQuery(ext.TIME_ELAPSED_EXT);
      pending.push(active);
      active = null;
    },
  };
}

export function summarizeFrames(frames) {
  const stats = {};
  for (const name of ['interval','cpu','gpu','calls','triangles','sceneryMiB']) {
    const values = frames.map(f => f[name]).filter(Number.isFinite).sort((a,b) => a-b);
    const n = values.length;
    if (!n) continue;
    const at = fraction => +values[Math.ceil(n*fraction)-1].toFixed(2);
    stats[name] = { samples: n, median: at(0.5), p95: at(0.95), max: at(1) };
  }
  return stats;
}

// Runs only on explicit request. Use the selected route and fixed simulation
// steps so slower runs see the same bends. Leave the camera parked at the end.
export function createDriveBenchmark(trip) {
  let run;
  function finish(cancelled) {
    const { resolve, saved, frames } = run;
    run = null;
    trip.stop();
    trip.setSpeed(saved.speedKmh);
    trip.setHeight(saved.height);
    resolve({ route: saved.currentTripId, cancelled, stats: summarizeFrames(frames) });
  }
  return {
    start() {
      const saved = trip.getState();
      if (run || !saved.loaded || saved.mode === 'driving') throw new Error('Select a loaded, stopped drive first');
      trip.setSpeed(72);
      trip.setHeight(3);
      trip.teleport('from');
      trip.startDrive('to');
      return new Promise(resolve => { run = { saved, frames: [], warmup: 30, resolve }; });
    },
    step(dt) {
      if (!run) return dt;
      const state = trip.getState();
      if (state.mode !== 'driving' || state.currentTripId !== run.saved.currentTripId) {
        finish(true);
        return dt;
      }
      return 1/30;
    },
    record(frame) {
      if (!run) return;
      if (run.warmup) { run.warmup--; return; }
      run.frames.push(frame);
      if (run.frames.length === 300) finish(false);
    },
  };
}

export function createProfiler(renderer, trip, groups) {
  const timer = createGpuTimer(renderer.getContext());
  const drive = createDriveBenchmark(trip);
  const history = [];
  const hud = document.createElement('pre');
  hud.id = '__viewer-perf-hud';
  hud.style.cssText = 'position:fixed;right:8px;top:8px;background:#000b;color:#cfe;font:11px monospace;padding:6px;pointer-events:none';
  document.body.appendChild(hud);
  const info = renderer.info;
  info.autoReset = false; // Include ridge, main and compass passes.
  let frame, lastHud = 0;
  const startup = {};
  const sinceNavigation = () => Math.round(performance.now());
  return {
    benchmark: drive.start,
    step: drive.step,
    snapshot: () => ({ startup: { ...startup }, ...summarizeFrames(history) }),
    begin(interval) {
      frame = { interval };
      info.reset();
    },
    startGpu() { timer?.begin(frame); },
    end(start, phases) {
      timer?.end();
      const now = performance.now();
      const trees = groups.treesGroup.userData;
      const houses = groups.buildingsGroup.userData;
      startup.firstFrameMs ??= sinceNavigation();
      if (houses.instances) startup.firstHousesMs ??= sinceNavigation();
      if (trees.ready) startup.firstTreeCellMs ??= sinceNavigation();
      if (trees.requested && trees.ready === trees.requested) startup.nearbyTreesMs ??= sinceNavigation();
      frame.sceneryMiB = ((trees.bytes || 0) + (trees.canopyBytes || 0) + (houses.bytes || 0)) / 1048576;
      Object.assign(frame, { cpu: now-start, calls: info.render.calls, triangles: info.render.triangles });
      history.push(frame);
      if (history.length > 120) history.shift();
      drive.record(frame);
      if (now-lastHud < 500) return;
      lastHud = now;
      const { interval, cpu, gpu } = summarizeFrames(history);
      const lines = [
        'Frame p95 / peak ' + (interval ? interval.p95 + ' / ' + interval.max + ' ms' : 'idle'),
        'CPU / GPU median ' + cpu.median + ' / ' + (gpu?.median ?? (timer ? 'pending' : 'n/a')) + ' ms',
        'Worker obstacles ' + ((trees.placementBytes || 0)/1048576).toFixed(1) + ' MiB',
        frame.calls + ' calls, ' + frame.triangles.toLocaleString() + ' triangles',
        info.memory.geometries + ' geometries, ' + info.memory.textures + ' textures',
        'Scenery buffers ' + frame.sceneryMiB.toFixed(1) + ' MiB',
        'Trees ' + (trees.ready || 0) + '/' + (trees.requested || 0) + ', houses ' + (houses.instances || 0),
        'Resolution ' + renderer.domElement.width + ' x ' + renderer.domElement.height,
        ...phases(),
      ];
      hud.textContent = lines.join('\n');
    },
  };
}
