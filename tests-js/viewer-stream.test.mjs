import assert from 'node:assert/strict';
import test from 'node:test';
import { open, readFile } from 'node:fs/promises';
import { openTestPage } from './helpers/viewer-page.mjs';

// Check the entire source was indexed but only local render buffers were built.
async function buildingCount() {
  const file = await open('buildings.bin', 'r');
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(8));
    assert.equal(bytesRead, 8);
    assert.equal(buffer.toString('ascii', 0, 4), 'BLD1');
    return buffer.readUInt32LE(4);
  } finally {
    await file.close();
  }
}

test('stream scenery across route changes, recover failures and defer geology', async t => {
  const tripIds = JSON.parse(await readFile('trips.json', 'utf8')).map(trip => trip.id);
  const buildings = await buildingCount();
  assert.ok(buildings > 0);
  const { page, viewerUrl, errors } = await openTestPage(t, {
    port: 8793, args: ['--enable-gpu'], viewport: { width: 960, height: 720 },
  });
  const requests = [];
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
  await page.goto(viewerUrl, { waitUntil: 'domcontentloaded' });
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
  const options = page.locator('[data-rt=trip] option');
  await options.first().waitFor({ state: 'attached' });
  assert.deepEqual(await options.evaluateAll(rows => rows.map(row => row.value)), tripIds);
  assert.ok(!requests.some(path => /_raster\.bin|faults\.bin|\/(forest|canopy)\.bin/.test(path)));
  assert.ok(requests.some(path => path.includes('/canopy_')));
  await page.waitForFunction(expected => {
    const { userData, children } = __viewer.groups.buildingsGroup;
    return userData.total === expected && userData.pending === 0 && userData.instances > 0 &&
      userData.instances < expected && children.some(mesh => mesh.visible);
  }, buildings);
  const treeBytes = () => page.evaluate(() => __viewer.groups.treesGroup.userData.bytes);
  assert.ok(await treeBytes() < 20 * 1024 ** 2);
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
  assert.ok(await treeBytes() < 96 * 1024 ** 2);
  await page.locator('#geo-panel').evaluate(el => { el.open = true; });
  await page.locator('#cb-bedrock').check();
  await page.waitForFunction(() => !__viewer.groups.treesGroup.visible);
  await page.locator('#cb-bedrock').uncheck();
  await page.waitForFunction(() => __viewer.groups.treesGroup.visible &&
    document.getElementById('viewer-progress')?.textContent.includes('Bedrock') !== true);
  assert.ok(requests.some(path => path.endsWith('bedrock_raster.bin')));
  assert.deepEqual(errors, []);
});
