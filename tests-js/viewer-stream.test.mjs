import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';
import { startViewerServer } from './helpers/viewer-server.mjs';

test('stream scenery across route changes, recover failures and defer geology', async t => {
  const server = await startViewerServer({ port: 8793 });
  t.after(() => server.stop());
  const browser = await chromium.launch({ args: ['--enable-gpu'] });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 960, height: 720 } });
  const errors = [], requests = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
  page.on('request', r => requests.push(new URL(r.url()).pathname));
  await page.addInitScript(() => {
    localStorage.setItem('norwayterrain.cam.v1', JSON.stringify({
      p: [-51400, -20750, 700], t: [-50900, -19700, 200],
    }));
    const original = window.fetch;
    const failed = new Set();
    window.fetch = (url, options) => {
      if (['trips.json', 'buildings.bin'].includes(url) && !failed.has(url)) {
        failed.add(url);
        return Promise.resolve(new Response(null, { status: 404 }));
      }
      return original(url, options);
    };
    // A worker failure must leave usable canopy and an explicit retry.
    const NativeWorker = window.Worker;
    let refused = false;
    window.Worker = class extends NativeWorker {
      constructor(url, options) {
        if (!refused && new URL(url, location.href).pathname.endsWith('/forest-worker.js')) {
          refused = true;
          throw new Error('Simulated worker startup failure');
        }
        super(url, options);
      }
    };
  });
  await page.goto(server.viewerUrl, { waitUntil: 'domcontentloaded' });
  const status = page.locator('[data-rt=status]');
  await status.getByRole('button', { name: 'Retry' }).click();
  const retry = label => page.locator('#viewer-progress > div').filter({ hasText: label }).locator('button').click();
  await retry('Buildings');
  await page.waitForFunction(() => window.__viewer?.groups.canopyGroup.children.some(c => c.visible));
  await retry('Detailed trees');
  const waitForTrees = () => page.waitForFunction(() => {
    const { treesGroup } = window.__viewer.groups;
    const stats = treesGroup.userData;
    return stats.requested > 0 && stats.ready === stats.requested && treesGroup.children.some(c => c.visible);
  });
  await waitForTrees();
  assert.equal(await page.locator('[data-rt=trip] option').count(), 2);
  assert.ok(!requests.some(path => /_raster\.bin|faults\.bin|\/(forest|canopy)\.bin/.test(path)));
  assert.ok(requests.some(path => path.includes('/canopy_')));
  await page.waitForFunction(() => __viewer.groups.buildingsGroup.children.length === 447);
  const check = async () => page.evaluate(() => {
    const { treesGroup } = __viewer.groups;
    return { ...treesGroup.userData, instances: treesGroup.children.reduce((n, m) =>
      n + (m.visible ? m.geometry.instanceCount : 0), 0) };
  });
  const initial = await check();
  assert.ok(initial.bytes < 20 * 1024 ** 2);
  await page.locator('[data-rt=trip]').selectOption('byrkjedal');
  await page.locator('[data-rt=tp-to]:enabled').click();
  await page.waitForFunction(() => __viewer.camera.position.x > -40000);
  await waitForTrees();
  await page.locator('[data-rt=drive]').click();
  await page.waitForFunction(() => document.querySelector('[data-rt=status]').textContent.includes('driving'));
  await page.locator('[data-rt=stop]').click();
  await page.locator('[data-rt=tp-from]').click();
  await page.waitForFunction(() => __viewer.camera.position.x < -50000);
  await waitForTrees();
  assert.ok((await check()).bytes < 96 * 1024 ** 2);
  await page.locator('#geo-panel').evaluate(el => { el.open = true; });
  await page.locator('#cb-bedrock').check();
  await page.waitForFunction(() => !__viewer.groups.treesGroup.visible);
  await page.locator('#cb-bedrock').uncheck();
  await page.waitForFunction(() => __viewer.groups.treesGroup.visible &&
    document.getElementById('viewer-progress')?.textContent.includes('Bedrock') !== true);
  assert.ok(requests.some(path => path.endsWith('bedrock_raster.bin')));
  assert.deepEqual(errors, []);
});
