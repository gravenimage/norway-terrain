import test from 'node:test';
import assert from 'node:assert/strict';
import { sites, timberPaint, towns, turbines, nearLandmarks } from '../src/client/features/landmarks/sites.js';
import { algardTimber, algardSites } from '../src/client/features/landmarks/algard-sites.js';
import { buildTurbine } from '../src/client/features/landmarks/wind.js';
import { buildLandmark } from '../src/client/features/landmarks/layer.js';
import { parseBuildingsBuffer,prepareBuildings } from '../src/client/features/buildings.js';

test('Stavanger models replace only selected render records and retain forest exclusions',()=>{
  const rows=[
    [-56761.5,3638.1,10.6,65.9,22.2,5],
    [-56761.3,3638.2,10.6,6,8,3],
    [-56636.2,4109.6,0,15.1,14.9,5],
    [-55872.7,3413.9,24.4,60.8,41.1,5],
  ];
  const data=new ArrayBuffer(8+32*rows.length);
  new Uint8Array(data).set(new TextEncoder().encode('BLD1'));
  new DataView(data).setUint32(4,rows.length,true);
  rows.forEach((row,i)=>new Float32Array(data,8+32*i,8).set(row));
  const raw=parseBuildingsBuffer(data);
  assert.equal([...raw.bins.values()].flat().length,rows.length);
  const {bins,grid,n}=prepareBuildings(data);
  assert.equal(n,rows.length);
  assert.deepEqual(bins.flatMap(b=>[...b.ids]),[1]);
  assert.ok(bins.every(b=>Number.isFinite(b.radius)));
  assert.ok(grid);
});

test('Ålgård omits the two hall surveys and petrol canopy while keeping nearby houses',()=>{
  const data=new ArrayBuffer(8+32*(algardSites.length+3));
  new Uint8Array(data).set(new TextEncoder().encode('BLD1'));
  new DataView(data).setUint32(4,algardSites.length+3,true);
  const rows=algardSites.map(({x,y,length,width,z})=>[x,y,z,length,width,5]);
  rows.push([-51893.0,-18899.6,159.2,88.1,46.2,5],[-53268.7,-19191.4,92.6,22.4,16,5],
    [-53378,-19550,97,12,9,5]);
  rows.forEach((row,i)=>new Float32Array(data,8+32*i,8).set(row));
  const {bins}=prepareBuildings(data);
  assert.deepEqual(bins.flatMap(b=>[...b.ids]),[rows.length-1]);
  assert.ok(algardTimber(-53378,-19550,12,9,5,3));
  assert.equal(algardTimber(-53378,-19550,45,22,7,3),undefined);
  assert.equal(algardTimber(-56761,3638,12,9,5,3),undefined);
});

test('street colours respect building size and district boundaries',()=>{
  assert.deepEqual(timberPaint(-57185,4060,14,10,8,3),[240,235,226]);
  assert.deepEqual(timberPaint(-56803,4063,30,16,7,3),[157,39,26]);
  assert.notDeepEqual(timberPaint(-56822,4006,16,8,10,1),timberPaint(-56822,4006,16,8,10,2));
  assert.equal(timberPaint(-56900,3887,74,22,16,1),undefined);
  assert.equal(timberPaint(-56761,3638,15,6,10,1),undefined);
});

test('each landmark has finite local geometry and bounded near and distant costs',()=>{
  assert.equal(new Set(sites.map(s=>s.id)).size,sites.length);
  for (const town of towns) checkGeometry(town);
});

function checkGeometry({name,sites}) {
  let near=0,far=0;
  for (const site of sites) {
    for (const detail of [false,true]) {
      const {positions,paint}=buildLandmark(site,detail);
      assert.ok(positions.length>0 && positions.length%9===0,site.name);
      assert.ok(positions.every(x=>Number.isFinite(x) && Math.abs(x)<115),site.name);
      assert.equal(paint.length,positions.length/3*4,site.name);
      assert.ok(paint.every(x=>Number.isInteger(x) && x>=0 && x<256),site.name);
      if (detail) near+=positions.length/9;
      else far+=positions.length/9;
    }
  }
  assert.ok(near<30000 && far<6500,JSON.stringify({name,near,far}));
}

test('E39 turbines have three full V117 blades and load independently of the towns',()=>{
  assert.equal(turbines.length,5);
  assert.equal(new Set(turbines.map(t=>t.x+','+t.y)).size,5);
  for (const position of turbines) {
    assert.ok(nearLandmarks({camera:{position},rangeMetres:200}));
  }
  const {positions,paint}=buildTurbine();
  assert.ok(positions.length/9<1200 && positions.every(Number.isFinite));
  assert.equal(paint.length,positions.length/3*4);
  const tips=new Set();
  for (let i=0;i<positions.length;i+=3) {
    if (paint[i/3*4+3]!==255) continue;
    const x=positions[i], z=positions[i+2]-92;
    const radius=Math.hypot(x,z);
    assert.ok(radius<58.53);
    if (radius>=58.5) tips.add(Math.round(Math.atan2(x,z)*3/(2*Math.PI)));
  }
  assert.deepEqual([...tips].sort(),[-1,0,1]);
});
