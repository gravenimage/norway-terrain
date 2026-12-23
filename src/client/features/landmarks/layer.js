import { createWindLayer } from './wind.js';
import { towns } from './sites.js';
import { Masonry } from './geometry.js';
import { stadium } from './stadium.js';
import { cathedral } from './cathedral.js';
import * as churches from './churches.js';
import * as civic from './civic.js';
import * as algardChurches from './algard-churches.js';
import * as algardTown from './algard-town.js';
import * as algardBlocks from './algard-blocks.js';
import * as algardStreets from './algard-streets.js';
import * as algardSport from './algard-sport.js';
import { landmarkMaterial } from './material.js';

const models = { cathedral, stadium, ...churches, ...civic,
  ...algardChurches, ...algardTown, ...algardBlocks, ...algardSport, ...algardStreets,
  school: m => civic.estate(m,true), ledaal: m => civic.estate(m,false) };

export function buildLandmark(site,detail) {
  const m = new Masonry(detail);
  models[site.model](m,site);
  return m;
}

// Outside draped terrain range, all sites in a town can share a single
// draw call. Keep the per-building vertex ranges to lift bases without
// stretching roofs when the vertical exaggeration changes.
function distantTown(THREE,town,material) {
  const batch=new Masonry(false), spans=[];
  for (const site of town.sites) {
    const first=batch.positions.length;
    models[site.model](batch,site);
    const c=Math.cos(site.angle), s=Math.sin(site.angle);
    for (let i=first;i<batch.positions.length;i+=3) {
      const x=batch.positions[i], y=batch.positions[i+1];
      batch.positions[i]=site.x-town.x+c*x-s*y;
      batch.positions[i+1]=site.y-town.y+s*x+c*y;
    }
    spans.push({first,end:batch.positions.length,z:site.z});
  }
  const mesh=new THREE.Mesh(batch.geometry(THREE),material);
  mesh.name=town.name;
  mesh.frustumCulled=false; // The enclosing sphere is tested by the layer.
  const attr=mesh.geometry.getAttribute('position');
  let scale=0;
  return {
    mesh,
    show(exag,lift) {
      mesh.visible=true;
      mesh.position.set(town.x,town.y,lift);
      if (exag===scale) return;
      for (const {first,end,z} of spans) {
        const dz=z*(exag-scale);
        for (let i=first+2;i<end;i+=3) attr.array[i]+=dz;
      }
      attr.needsUpdate=true;
      scale=exag;
    },
  };
}

export function createLandmarkLayer(THREE,group,uniforms,terrain,invalidate) {
  const wind = createWindLayer(THREE,group,uniforms,terrain);
  const material = landmarkMaterial(THREE,uniforms);
  const sphere = new THREE.Sphere();
  const regions=towns.map(town=>({
    town, entries:town.sites.map(site=>({site,radius:0.5*Math.hypot(site.length,site.width)+42})),
  }));

  function release(entry) {
    if (!entry?.mesh) return;
    group.remove(entry.mesh);
    entry.mesh.geometry.dispose();
    entry.mesh=null;
  }

  function cullSites({camera,frustum,rangeMetres},entries) {
    const start=performance.now();
    let built=0;
    for (const entry of entries) {
      const {site,radius}=entry;
      const {x,y}=site;
      const ground=terrain?.sample(x,y)?.z ?? site.z;
      const z=Math.max(ground,site.id==='oljemuseum' ? 2.1 : 0)*uniforms.uExag.value+uniforms.uExtraLift.value;
      sphere.center.set(x,y,z+18);
      sphere.radius=radius;
      const distance=camera.position.distanceTo(sphere.center);
      if (distance>rangeMetres+radius || !frustum.intersectsSphere(sphere)) {
        if (entry.mesh) entry.mesh.visible=false;
        if (distance>rangeMetres+2000) release(entry);
        continue;
      }
      // Hysteresis keeps the trim from churning on the approach to town.
      const detail=distance<(entry.detail ? 980 : 820);
      if (entry.mesh) {
        entry.mesh.visible=true;
        entry.mesh.position.set(x,y,z);
      }
      if (entry.mesh && entry.detail===detail) continue;
      if (built && performance.now()-start>2) {
        invalidate();
        continue;
      }
      const geometry=buildLandmark(site,detail).geometry(THREE);
      if (!entry.mesh) {
        entry.mesh=new THREE.Mesh(geometry,material);
        entry.mesh.name=site.name;
        entry.mesh.position.set(x,y,z);
        entry.mesh.rotation.z=site.angle;
        group.add(entry.mesh);
      } else {
        entry.mesh.geometry.dispose();
        entry.mesh.geometry=geometry;
      }
      entry.detail=detail;
      built++;
    }
  }

  return function cull(view) {
    wind(view);
    const {camera,frustum,rangeMetres}=view;
    const exag=uniforms.uExag.value;
    for (const region of regions) {
      const {town,entries}=region;
      sphere.center.set(town.x,town.y,90*exag);
      sphere.radius=town.radius+100*exag;
      const distance=camera.position.distanceTo(sphere.center)-sphere.radius;
      if (distance>rangeMetres+2000) {
        if (region.far) release(region.far);
        region.far=null;
        if (region.local) entries.forEach(release);
        region.local=false;
        continue;
      }
      if (distance<(region.local ? 2800 : 2300)) {
        if (region.far) region.far.mesh.visible=false;
        region.local=true;
        cullSites(view,entries);
        continue;
      }
      if (region.local) entries.forEach(release);
      region.local=false;
      if (distance>rangeMetres || !frustum.intersectsSphere(sphere)) {
        if (region.far) region.far.mesh.visible=false;
        continue;
      }
      if (!region.far) {
        region.far=distantTown(THREE,town,material);
        group.add(region.far.mesh);
      }
      region.far.show(exag,uniforms.uExtraLift.value);
    }
  };
}
