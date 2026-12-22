/**
 * @file Verifies the tile cache LRU policy and the per-entry texture dispose contract. The Three.js TextureLoader is stubbed so the tests run without a browser or GPU.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from '../vendor/three-0.160.0/build/three.module.min.js';
import { createTerrainLodRenderer } from '../src/client/terrain/terrain-lod.js';
import { resolveLakeIndex } from '../src/client/features/water.js';

test('mapped water discovery only probes older servers on an explicit preview',async t=>{
  const previous=global.fetch;
  t.after(()=>{global.fetch=previous;});
  const requests=[];
  global.fetch=async path=>{
    requests.push(path);
    return {json:async()=>({version:1,tiles:['17_31']})};
  };
  assert.equal(await resolveLakeIndex(null,''),null);
  assert.equal(await resolveLakeIndex('cache/index.json',''),'cache/index.json');
  assert.equal(await resolveLakeIndex('cache/index.json','?water=grid'),null);
  assert.deepEqual(requests,[]);
  assert.equal(await resolveLakeIndex(null,'?water=mapped'),'lake-tiles/index.json');
  assert.deepEqual(requests,['lake-tiles/index.json']);
});

test('a missing child samples the matching north or south quarter of its parent',()=>{
  const meshes=[];
  const meshPool={acquire(){
    const uniforms={};
    for (const key of ['uDetailed','uHeight','uTileSize','uExag','uElevMax','uSeg','uFogNear','uFogFar','uFogColor'])
      uniforms[key]={value:null};
    for (const key of ['uOriginXY','uUVScale','uUVOffset','uSun'])
      uniforms[key]={value:new THREE.Vector2()};
    meshes.push(uniforms);
    return {position:new THREE.Vector3(),scale:new THREE.Vector3(),material:{uniforms}};
  }};
  const lod=createTerrainLodRenderer({
    THREE,meta:{rootX:0,rootY:0,rootSize:4,maxZ:1,src:{xMin:0,xMax:4,yMin:0,yMax:4}},
    camera:{position:new THREE.Vector3(2,2,6),fov:60},renderer:{domElement:{height:512}},
    centerX:0,centerY:0,initialSeg:8,frustum:{intersectsBox:()=>true},meshPool,
    getTile:z=>({tex:z===0 ? {} : null}),getExag:()=>1,getSsePx:()=>1,
    SUN:new THREE.Vector2(),ELEV_MAX:100,
  });
  lod.visitRoot();
  assert.deepEqual(meshes.map(u=>u.uUVOffset.value.toArray()),[[0,.5],[.5,.5],[0,0],[.5,0]]);
});

/**
 * Builds a Three.js stub that satisfies tile-cache.js: a TextureLoader whose load() resolves synchronously with a recordable texture, plus the filter and colour-space constants the cache writes onto each loaded texture.
 */
function makeThreeStub() {
  const created = [];
  /**
   * Records every dispose() call so tests can assert evicted textures are freed.
   */
  function makeTexture() {
    const tex = { disposed: false, dispose() { tex.disposed = true; } };
    created.push(tex);
    return tex;
  }
  return {
    LinearFilter: 'linear',
    ClampToEdgeWrapping: 'clamp',
    NoColorSpace: 'srgb-linear',
    TextureLoader: class {
      load(_url, onLoad) {
        const tex = makeTexture();
        onLoad(tex);
        return tex;
      }
    },
    _created: created,
  };
}

test('the coverage pyramid uses the mapped mesh directory, even for ancestor tiles', async t => {
  const { createTileCache } = await import('../src/client/terrain/tile-cache.js');
  const previous=global.document;
  t.after(()=>{ global.document=previous; });
  global.document={baseURI:'http://localhost/sub/viewer.html'};
  const cache=createTileCache({THREE:makeThreeStub(), lakeIndex:'lake-tiles/index.json'});
  assert.equal(cache.getTile(0,0,0).url,'http://localhost/sub/lake-tiles/0/0/0.png');
  assert.equal(cache.getTile(6,17,31).url,'http://localhost/sub/lake-tiles/6/17/31.png');
});

test('tile-cache evicts least-recently-used entries to enforce maxEntries', async () => {
  const { createTileCache } = await import('../src/client/terrain/tile-cache.js');
  const THREE = makeThreeStub();
  const cache = createTileCache({ THREE, maxEntries: 3 });

  cache.getTile(0, 0, 0);
  cache.getTile(0, 1, 0);
  cache.getTile(0, 0, 1);
  cache.getTile(0, 1, 1);
  assert.equal(cache.size, 4);

  cache.evict();
  assert.equal(cache.size, 3);
  assert.equal(THREE._created.filter((t) => t.disposed).length, 1);
});

test('tile-cache touches lastUsed on repeat access so hot entries survive eviction', async () => {
  const { createTileCache } = await import('../src/client/terrain/tile-cache.js');
  const THREE = makeThreeStub();
  const cache = createTileCache({ THREE, maxEntries: 2 });

  cache.getTile(0, 0, 0);
  await new Promise((r) => setTimeout(r, 2));
  cache.getTile(0, 1, 0);
  await new Promise((r) => setTimeout(r, 2));
  // Re-access the first entry so it becomes most recent.
  cache.getTile(0, 0, 0);
  await new Promise((r) => setTimeout(r, 2));
  cache.getTile(0, 1, 1);

  cache.evict();
  assert.equal(cache.size, 2);
  // The (0,1,0) entry should have been evicted, not (0,0,0).
  assert.equal(THREE._created[1].disposed, true);
  assert.equal(THREE._created[0].disposed, false);
});
