import test from 'node:test';
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {terrainPage} from './terrain-page.mjs';

test('Mosvatnet is level, keeps its island and renders blue at both detail levels',async t=>{
  const size=4062.5, tx=17, ty=31;
  const {page,errors}=await terrainPage(t,tx,ty,size,'lake-tiles');
  const preview=Boolean(process.env.LAKE_PREVIEW);
  const result=await page.evaluate(async({size,tx,ty,preview})=>{
    const THREE=await import('three');
    const {createRoadTerrain}=await import('/src/client/terrain/road-terrain.js');
    const {createTerrainMaterial}=await import('/src/client/rendering/material-factory.js');
    const {createSharedRoadUniforms}=await import('/src/client/rendering/uniform-bundles.js');
    const x=-58193,y=2396;
    const pos={x,y,z:300};
    const detail=await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(new Error('lake worker timed out')),10000);
      const terrain=createRoadTerrain({THREE,indexPath:'lake-tiles/index.json',
        meta:{rootSize:260000,maxZ:6,elevMax:1800},
        invalidate(){
          terrain.update(pos,1);
          if (terrain.geometry(tx,ty)) { clearTimeout(timer); resolve(terrain); }
        }});
      terrain.update(pos,1);
    });
    const renderer=new THREE.WebGLRenderer({logarithmicDepthBuffer:true, antialias:preview});
    const w=preview?960:144, h=w*.75;
    renderer.setSize(w,h);
    const camera=new THREE.OrthographicCamera(-640,640,480,-480,1,2500);
    camera.position.set(x,y,900);
    const uniforms={
      ...createSharedRoadUniforms(THREE),uDetailed:{value:true},uMappedWater:{value:true},
      uOriginXY:{value:new THREE.Vector2((tx-32)*size,(31-ty)*size)},
      uUVScale:{value:new THREE.Vector2(1,1)},uUVOffset:{value:new THREE.Vector2()},
      uHeight:{value:null},uTileSize:{value:size},uSeg:{value:64},uExag:{value:1.4},
      uFogNear:{value:5000},uFogFar:{value:20000},uSun:{value:new THREE.Vector3(-.5,-.6,.75)},
    };
    const mesh=new THREE.Mesh(detail.geometry(tx,ty),createTerrainMaterial(uniforms));
    mesh.frustumCulled=false;
    const scene=new THREE.Scene();
    scene.add(mesh);
    const gl=renderer.getContext();
    function draw(show){
      uniforms.uRoadShow.value=show;
      renderer.render(scene,camera);
      const pixel=new Uint8Array(4);
      gl.readPixels(w/2,h/2,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
      return [...pixel];
    }
    const island=detail.sample(-57789.59,2262.41);
    const probes=[x-110,x,x+110].map(px=>detail.sample(px,y));
    const near=draw(0), roads=draw(1);
    const image=preview && renderer.domElement.toDataURL();
    const tex=await new THREE.TextureLoader().loadAsync('/lake-tiles/6/17/31.png');
    tex.flipY=false;
    tex.minFilter=THREE.LinearFilter;
    uniforms.uHeight.value=tex;
    uniforms.uDetailed.value=false;
    mesh.geometry=new THREE.PlaneGeometry(1,1,64,64);
    const far=draw(0);
    return {image,near,roads,far,probes,island,glError:gl.getError()};
  },{size,tx,ty,preview});
  if (preview) await writeFile(process.env.LAKE_PREVIEW,Buffer.from(result.image.split(',')[1],'base64'));
  assert.deepEqual(errors,[]);
  assert.equal(result.glError,0);
  assert.equal(result.island.kind,0);
  for (const hit of result.probes) {
    assert.equal(hit.kind,32);
    assert.ok(Math.abs(hit.z-result.probes[0].z)<.001);
  }
  assert.deepEqual(result.near,result.roads);
  assert.ok(result.near[2]>result.near[1]);
  assert.ok(result.far[2]>result.far[1]);
});
