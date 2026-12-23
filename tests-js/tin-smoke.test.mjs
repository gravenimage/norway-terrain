import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { tinScenery } from './helpers/tin-fixtures.mjs';
import { openTestPage } from './helpers/viewer-page.mjs';

// Exercise geometry switches on the real tile under the initial camera target.
// Loading the entire region here can exhaust memory in software WebGL.
async function limitToByrkjedal(page) {
  const meta = JSON.parse(await readFile('tin/meta.json', 'utf8'));
  assert.ok(meta.tiles[6]?.includes('22_36'), 'Build the Byrkjedal z6 subset first');
  meta.tiles = { 6: ['22_36'] };
  await page.route('**/tin/meta.json', route => route.fulfill({ json: meta }));

  for (const [name, body] of Object.entries(tinScenery())) {
    await page.route('**/' + name + '.bin', route => route.fulfill({ body }));
  }
}

test('TIN viewer draws a Byrkjedal tile in every render mode', async (t) => {
  const { page, viewerUrl, errors } = await openTestPage(t, {
    port: 8766, viewport: { width: 800, height: 600 },
  });
  await limitToByrkjedal(page);
  await page.goto(new URL('tin.html', viewerUrl).href, { waitUntil: 'domcontentloaded' });

  await page.waitForFunction(() => {
    const stats = window.__tin?.stats;
    return Boolean(stats && stats.drawn > 0);
  }, undefined, { timeout: 15000 });

  const stats = await page.evaluate(() => window.__tin.stats);
  assert.ok(stats.drawn > 0, 'at least one TIN tile should be drawn');

  await page.screenshot({ path: '.smoke/tin-smoke.png', animations: 'disabled', fullPage: false });
  assert.deepEqual(errors, [], 'TIN viewer should not emit unexpected console errors');

  const modeValues = await page.locator('#mode option').evaluateAll(rows => rows.map(row => row.value));
  assert.deepEqual(modeValues, ['0', '1', '2', '3', '4']);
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
    errors,
    [],
    'TIN viewer should not emit unexpected console errors after cycling render modes',
  );
});
