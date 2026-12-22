/** One small, software-rendered tile. No forest, scene boot or continuous animation. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {chromium} from 'playwright';

test('the worker installs a real Fv450 mesh and the terrain shader draws asphalt',async t=>{
  const source=await readFile('byrkjedal.bin');
  const route=new Float32Array(source.buffer,source.byteOffset+32,(source.length-32)/4);
  let i=0;
  while(route[i+3]<10310) i+=4;
  const x=route[i],y=route[i+1];
  const size=4062.5, tx=Math.floor(32+x/size),ty=Math.floor(32-y/size);
  const key=tx+'_'+ty;
  const server=createServer(async(req,res)=>{
    if (req.url==='/') {
      res.setHeader('Content-Type','text/html');
      return res.end('<script type="importmap">{"imports":{"three":"/vendor/three-0.160.0/build/three.module.min.js"}}</script>');
    }
    if (req.url==='/road-tiles/index.json') {
      return res.end(JSON.stringify({version:1,size,level:6,tiles:[key]}));
    }
    if (req.url==='/favicon.ico') { res.writeHead(204); return res.end(); }
    if (/^\/(src\/client|vendor)\/[\w.\/-]+\.js$/.test(req.url) && !req.url.includes('..')) {
      res.setHeader('Content-Type','text/javascript');
    } else if (req.url!=='/road-tiles/'+key+'.bin') {
      res.writeHead(404);
      return res.end();
    }
    try { res.end(await readFile(req.url.slice(1))); }
    catch { res.writeHead(404); res.end(); }
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  const browser=await chromium.launch({args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:96,height:96}});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
  await page.goto('http://127.0.0.1:'+server.address().port);
  const result=await page.evaluate(async({x,y,tx,ty,size})=>{
    const THREE=await import('three');
    const {createRoadTerrain}=await import('/src/client/terrain/road-terrain.js');
    const {createTerrainMaterial,createCanopyMaterial}=await import('/src/client/rendering/material-factory.js');
    const {createSharedRoadUniforms}=await import('/src/client/rendering/uniform-bundles.js');
    const pos={x,y,z:300};
    const detail=await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(new Error('road worker timed out')),10000);
      const roads=createRoadTerrain({THREE,indexPath:'road-tiles/index.json',
        meta:{rootSize:260000,maxZ:6,elevMax:1800},
        invalidate(){
          roads.update(pos,1);
          if (roads.geometry(tx,ty)) { clearTimeout(timer); resolve(roads); }
        }});
      roads.update(pos,1);
    });
    const renderer=new THREE.WebGLRenderer({logarithmicDepthBuffer:true});
    renderer.setSize(96,96);
    const camera=new THREE.OrthographicCamera(-12,12,12,-12,1,2500);
    camera.position.set(x,y,600);
    const uniforms={
      ...createSharedRoadUniforms(THREE),uDetailed:{value:true},
      uOriginXY:{value:new THREE.Vector2((tx-32)*size,(31-ty)*size)},
      uTileSize:{value:size},uSeg:{value:64},uExag:{value:1},
      uFogNear:{value:5000},uFogFar:{value:20000},uSun:{value:new THREE.Vector3(0,0,1)},
    };
    const mesh=new THREE.Mesh(detail.geometry(tx,ty),createTerrainMaterial(uniforms));
    mesh.frustumCulled=false;
    const scene=new THREE.Scene();
    scene.add(mesh);
    const gl=renderer.getContext(), pixel=new Uint8Array(4);
    function draw(show){
      uniforms.uRoadShow.value=show;
      renderer.render(scene,camera);
      gl.readPixels(48,48,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
      return [...pixel];
    }
    const road=draw(1),ground=draw(0);
    // Simulate a failed tree worker with a canopy polygon above the
    // asphalt and the road mask unavailable. Only distant cover should draw.
    const canopy=new THREE.Mesh(
      new THREE.PlaneGeometry(24,24).translate(x,y,detail.sample(x,y,true).z+10),
      createCanopyMaterial({...uniforms,uDetailReady:{value:0},uExtraLift:{value:0},
        uFadeNear:{value:1200},uFadeFar:{value:1800},
        uRangeNear:{value:25000},uRangeFar:{value:30000}}));
    scene.add(canopy);
    const near=draw(1);
    camera.position.z=1300;
    const far=draw(1);
    scene.remove(canopy);
    const farRoad=draw(1);
    mesh.geometry=new THREE.PlaneGeometry(1,1,2,2);
    uniforms.uDetailed.value=false;
    draw(1);
    return {road,ground,near,far,farRoad,kind:detail.sample(x,y,true).kind,glError:gl.getError()};
  },{x,y,tx,ty,size});
  assert.deepEqual(errors,[]);
  assert.equal(result.glError,0);
  assert.equal(result.kind,3);
  assert.ok(result.road[0]>0);
  assert.notDeepEqual(result.road,result.ground);
  assert.deepEqual(result.near,result.road,'fallback canopy obscures the nearby road');
  assert.notDeepEqual(result.far,result.farRoad,'distant forest cover should remain visible');
});
