import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir,writeFile } from 'node:fs/promises';
import { terrainPage } from './terrain-page.mjs';

test('landmarks share building controls, draw in one pass per site and release distant meshes', async t => {
  const {page,errors}=await terrainPage(t,0,0,0,'tiles');
  const result=await page.evaluate(async preview => {
    const THREE=await import('three');
    const {createBuildingSystem}=await import('/src/client/features/buildings.js');
    const {sites,focusLandmark}=await import('/src/client/features/landmarks/sites.js');
    const scene=new THREE.Scene();
    const group=new THREE.Group();
    scene.add(group);
    const uniforms={
      uExag:{value:1.4}, uExtraLift:{value:0.5},
      uSun:{value:new THREE.Vector3(-0.4,-0.6,0.85).normalize()},
      uFogNear:{value:65000}, uFogFar:{value:208000}, uFogColor:{value:new THREE.Color(0x0c1322)},
      uFadeNear:{value:18000}, uFadeFar:{value:22000},
    };
    const camera=new THREE.PerspectiveCamera(47,1.6,1,520000);
    camera.up.set(0,0,1);
    const controls={target:new THREE.Vector3(),update(){ camera.lookAt(this.target); }};
    focusLandmark('domkirken',camera,controls,1.4);
    let ready;
    const loaded=new Promise(resolve=>{ready=resolve;});
    const buildings=createBuildingSystem({THREE,buildingsGroup:group,buildingUniforms:uniforms,
      invalidate:ready,roadTerrain:{sample:()=>({z:11})}});
    const frustum=new THREE.Frustum();
    function cull(rangeMetres=22000) {
      camera.updateMatrixWorld();
      frustum.setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse));
      buildings.cull({camera,frustum,rangeMetres});
    }
    cull();
    await loaded;
    cull();
    const church=group.getObjectByName(sites[0].name);
    const original=church.position.z;
    buildings.setExaggeration(2);
    cull();
    const raised=church.position.z;
    buildings.setVisible(false);
    const hidden=!group.visible;
    buildings.setVisible(true);
    buildings.setExaggeration(1.4);
    cull();
    const renderer=new THREE.WebGLRenderer({antialias:true,logarithmicDepthBuffer:true});
    renderer.setSize(preview ? 960 : 144,preview ? 600 : 90);
    scene.background=new THREE.Color(0xbdd2df);
    for (const mesh of group.children) mesh.visible=mesh===church;
    renderer.render(scene,camera);
    const {calls,triangles}=renderer.info.render;
    const gl=renderer.getContext();
    const pixel=new Uint8Array(4);
    gl.readPixels(gl.drawingBufferWidth/2,gl.drawingBufferHeight/2,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
    const images={};
    if (preview) {
      const floor=new THREE.Mesh(new THREE.PlaneGeometry(2400,2400),new THREE.MeshBasicMaterial({color:0x82955e}));
      floor.position.copy(church.position);
      scene.add(floor);
      for (const [name,x,y,z,targetX] of [['domkirken',64,-43,29,3],['east',70,-3,15,31],['west',-69,5,10,-33]]) {
        const axis=new THREE.Vector3(0,0,1);
        const local=(x,y,z)=>new THREE.Vector3(x,y,z).applyAxisAngle(axis,church.rotation.z).add(church.position);
        camera.position.copy(local(x,y,z));
        camera.lookAt(local(targetX,0,name==='east' ? 12.8 : 10.8));
        renderer.render(scene,camera);
        images[name]=renderer.domElement.toDataURL().split(',')[1];
      }
    }
    // Approach from far enough out that one town batch replaces its individual meshes.
    const algard=sites.find(s=>s.id==='algard-kirke');
    camera.position.set(algard.x-8600,algard.y,2800);
    camera.lookAt(algard.x,algard.y,130);
    cull(10000);
    renderer.render(scene,camera);
    const distantCalls=renderer.info.render.calls;
    const town=group.getObjectByName('Ålgård');
    const vertices=town.geometry.getAttribute('position');
    const z=vertices.getZ(0);
    buildings.setExaggeration(2);
    cull(10000);
    const delta=vertices.getZ(0)-z;
    focusLandmark(algard.id,camera,controls,1.4);
    buildings.setExaggeration(1.4);
    cull(10000);
    const close=!town.visible && group.getObjectByName(algard.name)?.visible;
    // Keep the ground fixture at 11m and aim across both ridges.
    camera.position.set(-51300,-26200,1200);
    camera.lookAt(-49000,-23500,100);
    cull(5500);
    const wind=group.getObjectByName('E39 wind turbines');
    const instances=wind.geometry.getAttribute('turbine');
    const base=instances.getZ(0), angle=instances.getW(0);
    const count=wind.geometry.instanceCount;
    renderer.render(scene,camera);
    const windCalls=renderer.info.render.calls;
    buildings.setExaggeration(2);
    await new Promise(resolve=>requestAnimationFrame(resolve));
    cull(5500);
    const windResult={base,count,windCalls,raised:instances.getZ(0),turned:instances.getW(0)!==angle};
    camera.position.set(0,0,100);
    cull(3500);
    renderer.dispose();
    return {windResult,original,raised,hidden,distantCalls,delta,close,calls,triangles,pixel:[...pixel],images,remaining:group.children.length};
  },Boolean(process.env.STAVANGER_PREVIEW));
  assert.deepEqual(errors,[]);
  assert.ok(Math.abs(result.original-15.9)<1e-5);
  assert.equal(result.raised,22.5);
  assert.ok(result.hidden);
  assert.equal(result.calls,1);
  assert.ok(result.triangles>1000);
  assert.notDeepEqual(result.pixel,[189,210,223,255]);
  assert.equal(result.distantCalls,1);
  assert.ok(Math.abs(result.delta-95.2*0.6)<0.001);
  assert.ok(result.close);
  assert.equal(result.remaining,0);
  const {base,count,windCalls,raised,turned}=result.windResult;
  assert.ok(Math.abs(base-15.9)<1e-5);
  assert.equal(raised,22.5);
  assert.equal(count,5);
  assert.equal(windCalls,1);
  assert.ok(turned);
  if (process.env.STAVANGER_PREVIEW) {
    await mkdir('.smoke',{recursive:true});
    for (const [name,image] of Object.entries(result.images)) {
      await writeFile('.smoke/stavanger-'+name+'.png',Buffer.from(image,'base64'));
    }
  }
});
