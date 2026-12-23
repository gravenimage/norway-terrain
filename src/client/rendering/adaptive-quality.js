// Only sustained movement can lower resolution. Ignore isolated loading stalls
// and allow more headroom when increasing quality to avoid repeated resizes.
export function createQualityController() {
  let scale = 1, elapsed = 0, samples = 0, fast = 0;
  function reset() { elapsed = samples = fast = 0; }
  return {
    reset() { reset(); scale = 1; },
    sample(ms) {
      if (ms <= 0 || ms > 250) { reset(); return scale; }
      elapsed += ms;
      samples++;
      if (elapsed < 900 || samples < 8) return scale;
      const mean = elapsed/samples;
      fast = mean < 22 ? fast+1 : 0;
      if (mean > 35) scale = Math.max(0.75, scale-0.125);
      if (fast >= 3) { scale = Math.min(1, scale+0.125); fast = 0; }
      elapsed = samples = 0;
      return scale;
    },
  };
}

export function adaptiveQuality(renderer, requestRender) {
  const toggle = document.getElementById('adaptiveQuality');
  if (!toggle || !renderer.getPixelRatio) return () => {};
  const original = renderer.getPixelRatio();
  const controller = createQualityController();
  let last, timer, scale = 1;
  function apply(next) {
    if (scale === next) return;
    scale = next;
    renderer.setPixelRatio(original * scale);
    requestRender();
  }
  function restore() {
    clearTimeout(timer);
    timer = last = undefined;
    controller.reset();
    apply(1);
  }
  toggle.addEventListener('change', restore);
  // The last input event can also be the last frame of an idle scene.
  // Use a single watchdog rather than keeping the render loop alive.
  function settled() {
    const delay = 350 - (performance.now()-last);
    if (delay > 0) timer = setTimeout(settled, delay);
    else restore();
  }
  return (now, moving) => {
    if (!moving || !toggle.checked || document.hidden) return;
    if (last !== undefined) apply(controller.sample(now-last));
    last = now;
    if (!timer) timer = setTimeout(settled, 350);
  };
}
