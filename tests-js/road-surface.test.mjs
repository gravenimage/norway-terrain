import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from '../vendor/three-0.160.0/build/three.module.min.js';
import {parseSurface,sampleSurface} from '../src/client/terrain/road-surface.js';
import {prepareGeometry} from '../src/client/workers/road-terrain-worker.js';
import {createRoadTerrain} from '../src/client/terrain/road-terrain.js';

function tile(span=23) {
  const buf=new ArrayBuffer(12+6*12+2*13);
  new Uint32Array(buf,0,3).set([0x31544452,6,2]);
  new Float32Array(buf,12,18).set([0,0,10, 20,0,12, 0,20,10, 0,0,30, 20,0,32, 0,20,30]);
  new Uint32Array(buf,84,6).set([0,1,2,3,4,5]);
  new Uint8Array(buf,108).set([3,span]);
  return parseSurface(buf,4062.5);
}

test('interpolates the same triangle for scenery and driving, separating crossings',()=>{
  const t=tile();
  assert.equal(sampleSurface(t,5,2).z,10.5);
  assert.equal(sampleSurface(t,5,7,true).z,30.5);
  assert.equal(sampleSurface(tile(7),5,7,true).z,10.5);
  assert.equal(sampleSurface(t,500,200),undefined);
  const g=prepareGeometry(t);
  assert.deepEqual([...g.classes.slice(0,6)],[3,3,3,7,7,7]);
  assert.ok(g.faces.every(v=>v<g.classes.length));
  assert.throws(()=>parseSurface(new ArrayBuffer(24),4062.5),/Invalid/);
});

test('water has a continuous bank on both material copies and lies under bridge decks',()=>{
  const t=tile(23);
  t.kinds[0]=32;
  assert.equal(sampleSurface(t,5,5).kind,32);
  assert.equal(sampleSurface(t,5,5,true).kind,7);
  t.kinds[1]=0;
  t.indices.set([1,2,4],3);
  const g=prepareGeometry(t);
  assert.deepEqual([...g.faces.slice(0,6)].map(i=>g.classes[i]),[32,32,32,0,0,0]);
  assert.deepEqual([...g.faces.slice(0,6)].map(i=>g.shore[i]),[0,1,1,1,1,0]);
  assert.ok(g.faces.slice(6).every(i=>g.classes[i]===0));
});

test('streams one at a time, refines ancestors, restores placements and releases GPU geometry',async t=>{
  const jobs=[];
  const worker={postMessage:msg=>jobs.push(msg)};
  const size=4062.5;
  const meta={rootSize:size*64,maxZ:6,elevMax:1800};
  const previousFetch=global.fetch, previousDocument=global.document;
  t.after(()=>{global.fetch=previousFetch; global.document=previousDocument;});
  global.document={baseURI:'http://localhost/viewer.html'};
  global.fetch=async()=>({json:async()=>({version:1,size,level:6,tiles:['32_31','33_31']})});
  let frames=0;
  const roads=createRoadTerrain({THREE,meta,indexPath:'road-tiles/index.json',
    invalidate:()=>frames++,makeWorker:()=>worker});
  const view={x:5,y:5,z:200};
  roads.update({...view,z:90000},1);
  assert.equal(jobs.length,0);
  roads.update(view,1);
  await new Promise(resolve=>setImmediate(resolve));
  roads.prefetch({x:size+5,y:5});
  roads.update(view,1);
  assert.equal(jobs.length,1);
  assert.equal(jobs[0].url,'http://localhost/road-tiles/32_31.bin');
  assert.equal(roads.sample(5,5),undefined);
  const surface=tile();
  surface.kinds[0]=32;
  worker.onmessage({data:{surface,geometry:prepareGeometry(surface)}});
  assert.equal(jobs.length,2);
  assert.ok(roads.refine(5,16,15));
  assert.equal(roads.sample(5,5,true).z,30.5);
  const geom=roads.geometry(32,31);
  assert.equal(geom.getAttribute('aRoadKind').getX(3),7);
  let disposed=false;
  geom.addEventListener('dispose',()=>{disposed=true;});
  const cell={cx:5,cy:5,radius:10,mesh:{geometry:new THREE.BufferGeometry()}};
  const attr=new THREE.InstancedBufferAttribute(new Float32Array([5,5,9]),3);
  cell.mesh.geometry.setAttribute('iPos',attr);
  roads.drape(cell);
  assert.equal(attr.getZ(0),10.5);
  const trees={...cell,mesh:{geometry:new THREE.BufferGeometry()}};
  const treePos=new THREE.InstancedBufferAttribute(new Float32Array([5,5,9, 25,25,11]),3);
  trees.mesh.geometry.setAttribute('iPos',treePos);
  roads.drape(trees,'iPos',true);
  assert.ok(treePos.getZ(0)<0);
  assert.equal(treePos.getZ(1),11);
  const version = attr.version;
  worker.onmessage({data:{surface,geometry:prepareGeometry(surface)}});
  roads.drape(cell);
  assert.equal(attr.version,version,'unrelated tile must not upload this cell again');
  roads.update({...view,z:90000},1);
  roads.drape(cell);
  roads.drape(trees,'iPos',true);
  assert.equal(treePos.getZ(0),9);
  assert.equal(attr.getZ(0),9);
  assert.ok(disposed);
  assert.equal(roads.geometry(33,31),undefined);
  assert.ok(frames>=2);
});
