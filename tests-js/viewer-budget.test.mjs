import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { terrainPage } from './terrain-page.mjs';
import { tinScenery } from './helpers/tin-fixtures.mjs';

// Boot the actual viewer and workers, but serve just one tile and a handful
// of records. Never fall through to the full regional binaries.
test('debug drive streams nearby scenery and reports all rendering passes', async t => {
  const fixtures = new Map();
  fixtures.set('/viewer.html', await readFile('viewer.html'));
  const meta = JSON.parse(await readFile('tiles/meta.json'));
  meta.maxZ = 0;
  meta.src = { xMin: -18000, xMax: -10000, yMin: 6548000, yMax: 6556000 };
  fixtures.set('/tiles/meta.json', JSON.stringify(meta));
  fixtures.set('/tiles/0/0/0.png', await readFile('tiles/0/0/0.png'));
  fixtures.set('/features.json', JSON.stringify({features: []}));
  for (const [name,magic] of [['water','WATR'],['canopy','CANO'],['amenities','AMN1']]) {
    const data = Buffer.alloc(12);
    data.write(magic);
    fixtures.set('/'+name+'.bin', data);
  }
  const route = Buffer.alloc(64);
  route.write('E391');
  route.writeUInt32LE(2,4);
  route.writeUInt32LE(1,12);
  new Float32Array(route.buffer, 32, 8).set([-39100,-17800,300,0,-38100,-17800,300,1000]);
  fixtures.set('/trips.json', JSON.stringify([{ id: 'sample', file: 'sample.bin', title: 'Sample', fromLabel: 'Start', toLabel: 'End' }]));
  fixtures.set('/sample.bin', route);
  for (const [name,body] of Object.entries(tinScenery())) fixtures.set('/'+name+'.bin', body);
  const { page, errors } = await terrainPage(t,0,0,0,'tiles',fixtures);
  await page.goto(new URL('/viewer.html?debug=1',page.url()).href);
  try {
    await page.waitForFunction(() => window.__viewer?.performance &&
      document.querySelector('[data-rt=trip] option') && !document.querySelector('[data-rt=tp-from]').disabled,
      null, {timeout:6000});
    const result = await page.evaluate(() => window.__viewer.performance.benchmark());
    assert.equal(result.cancelled, false);
    const controls = await page.evaluate(() => {
      const tile = __viewer.scene.children.find(m => m.material?.uniforms?.uGroundPattern);
      const { uGroundDetail, uGroundPattern } = tile.material.uniforms;
      const slider = document.getElementById('ground');
      const values = [uGroundPattern.value.image.width, uGroundDetail.value];
      for (const amount of [0, 75]) {
        slider.value = amount;
        slider.dispatchEvent(new Event('input'));
        values.push(uGroundDetail.value, document.getElementById('groundv').textContent);
      }
      return values;
    });
    assert.deepEqual(controls, [256, 0.75, 0, '0%', 0.75, '75%']);
    assert.equal(result.stats.cpu.samples, 300);
    assert.ok(result.stats.calls.median > 2);
    assert.ok(result.stats.triangles.median > 0);
    const stats = await page.evaluate(() => window.__viewer.performance.snapshot());
    assert.ok(stats.startup.firstHousesMs > 0);
    assert.ok(stats.startup.nearbyTreesMs > 0);
    assert.ok(stats.sceneryMiB.samples > 0);
    assert.ok(await page.evaluate(() => __viewer.groups.treesGroup.userData.placementBytes > 0));
    assert.deepEqual(await page.evaluate(() => [
      __viewer.groups.treesGroup.children.length, __viewer.groups.buildingsGroup.children.length,
    ]), [1,1]);
    const start = await page.evaluate(() => __viewer.camera.position.toArray());
    await page.selectOption('#landmark','domkirken');
    await page.waitForFunction(() => __viewer.groups.buildingsGroup.getObjectByName('Stavanger domkirke')?.visible,
      null,{timeout:5000});
    await page.selectOption('#landmark','valberg');
    assert.ok(await page.evaluate(() => Math.abs(__viewer.controls.target.y-3914.3)<0.01));
    await page.selectOption('#landmark','algard-kirke');
    await page.waitForFunction(() => __viewer.groups.buildingsGroup.getObjectByName('Ålgård kirke')?.visible,
      null,{timeout:5000});
    assert.deepEqual(await page.locator('#landmark optgroup').evaluateAll(groups=>groups.map(g=>g.label)),
      ['Stavanger','Ålgård','E39']);
    for (const [id,count] of [['skurvenuten',2],['tindafjellet',3]]) {
      await page.selectOption('#landmark',id);
      await page.waitForFunction(expected => __viewer.groups.buildingsGroup.getObjectByName('E39 wind turbines')
        ?.geometry.instanceCount===expected, count,{timeout:5000});
    }
    await page.selectOption('#landmark','');
    const end = await page.evaluate(() => __viewer.camera.position.toArray());
    assert.ok(end.every((v,i)=>Math.abs(v-start[i])<0.01));
  } finally {
    assert.deepEqual(errors, []);
  }
});
