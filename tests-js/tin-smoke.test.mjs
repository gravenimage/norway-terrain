import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';
import { startViewerServer } from './helpers/viewer-server.mjs';
import { unexpectedConsoleMessages } from './helpers/viewer-page.mjs';

// Modeled on tests-js/viewer-smoke.test.mjs, but points at tin.html instead of
// viewer.html and waits on window.__tin.stats (the TIN viewer's debug handle;
// see src/tin/tin-app.js) rather than window.__viewer / #tcount, since the two
// pages expose independent bootstraps. startViewerServer/unexpectedConsoleMessages
// are generic (serve.py serves the whole repo root, and the console-message
// filter has no viewer-specific assumptions), so both are reused as-is.

/**
 * Derives the tin.html URL from serve.py's advertised viewer.html URL — both are
 * static files at the served repo root, so only the path segment differs.
 */
function tinUrlFrom(viewerUrl) {
  return viewerUrl.replace(/viewer\.html$/, 'tin.html');
}

test('TIN viewer loads, fetches tiles, and draws at least one', async (t) => {
  const server = await startViewerServer({ port: 8766 });
  t.after(() => server.stop());

  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });

  const consoleMessages = [];
  page.on('console', (message) => consoleMessages.push({ type: message.type(), text: message.text() }));
  page.on('pageerror', (error) => consoleMessages.push({ type: 'pageerror', text: error.message }));

  await page.goto(tinUrlFrom(server.viewerUrl), { waitUntil: 'domcontentloaded' });

  await page.waitForFunction(() => {
    const stats = window.__tin?.stats;
    return Boolean(stats && stats.drawn > 0);
  }, undefined, { timeout: 15000 });

  const stats = await page.evaluate(() => window.__tin.stats);
  assert.ok(stats.drawn > 0, 'at least one TIN tile should be drawn');

  const screenshotDir = '.smoke';
  await import('node:fs/promises').then((fs) => fs.mkdir(screenshotDir, { recursive: true }));
  await page.screenshot({ path: `${screenshotDir}/tin-smoke.png`, animations: 'disabled', fullPage: false });

  assert.deepEqual(
    unexpectedConsoleMessages(consoleMessages),
    [],
    'TIN viewer should not emit unexpected console errors',
  );

  // Cycle the mode <select> through all four render modes (wire/fill/fill+wire/
  // shaded — see tin.html's #mode options and tin-material.js's uMode values 0-3).
  // Exercises F1's shaded-mode material path (and the road-grid/building/tree
  // uniforms wired into it) end-to-end in the same headless smoke pass, rather
  // than adding a separate Playwright test file for one extra assertion.
  const modeValues = ['0', '1', '2', '3'];
  for (const value of modeValues) {
    await page.selectOption('#mode', value);
    // Two rAF ticks are enough for the mode uniform to take effect and the next
    // LOD/render pass to run; the animate() loop in tin-app.js runs every frame.
    await page.evaluate(() => new Promise((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(resolve));
    }));

    const drawnAfterMode = await page.evaluate(() => window.__tin.stats.drawn);
    assert.ok(drawnAfterMode > 0, `stats.drawn should stay > 0 after switching to mode ${value}`);
  }

  assert.deepEqual(
    unexpectedConsoleMessages(consoleMessages),
    [],
    'TIN viewer should not emit unexpected console errors after cycling render modes',
  );
});
