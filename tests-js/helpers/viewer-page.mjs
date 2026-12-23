import { chromium } from 'playwright';
import { startViewerServer } from './viewer-server.mjs';

export const VIEWER_PRESETS = {
  overview: {
    position: [25000, 18000, 18000],
    target: [0, 0, 0],
  },
  terrainClose: {
    position: [8000, 5000, 3500],
    target: [0, 0, 600],
  },
  geology: {
    position: [14000, -9000, 9000],
    target: [0, 0, 500],
  },
  forest: {
    position: [-8000, 12000, 7000],
    target: [0, 0, 500],
  },
};

/** Register teardown before launching Chromium or navigating, including failed boots. */
export async function openTestPage(t, { port, args, viewport = { width: 1280, height: 800 } } = {}) {
  const server = await startViewerServer({ port });
  let browser;
  t.after(async () => {
    try {
      await browser?.close();
    } finally {
      await server.stop();
    }
  });
  browser = await chromium.launch({ args });
  // Keep the layout viewport while limiting software WebGL work in functional tests.
  const page = await browser.newPage({ viewport, deviceScaleFactor: 0.5 });
  return { page, viewerUrl: server.viewerUrl, errors: collectErrors(page) };
}

export function collectErrors(page) {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
  return errors;
}

export async function loadViewer(page, viewerUrl) {
  await page.goto(viewerUrl, { waitUntil: 'domcontentloaded' });
  // On-demand rendering can go idle before the first FPS sampling window.
  await page.waitForFunction(() => {
    const viewer = window.__viewer;
    return viewer?.camera && viewer.scene && viewer.renderer &&
      Number(document.getElementById('ccount')?.textContent) > 0 &&
      Number(document.getElementById('tcount')?.textContent) > 0;
  }, undefined, { timeout: 60000 });
  await page.evaluate(() => {
    const contourPanel = document.getElementById('contour-panel');
    if (contourPanel instanceof HTMLDetailsElement) {
      contourPanel.open = true;
    }
  });
}

export async function applyPreset(page, preset) {
  await page.evaluate(({ position, target }) => {
    const { camera, controls } = window.__viewer;
    camera.position.set(position[0], position[1], position[2]);
    controls.target.set(target[0], target[1], target[2]);
    controls.update();
    // Wait for the scheduled render so the next check cannot read the old HUD.
    return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }, preset);

  // After moving the camera over the terrain, wait for the LOD traversal to
  // actually select tiles for drawing so callers can rely on tcount > 0.
  await page.waitForFunction(
    () => Number(document.getElementById('tcount')?.textContent || '0') > 0,
    undefined,
    { timeout: 30000 },
  );
}
