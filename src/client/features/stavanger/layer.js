import { sites } from './sites.js';
import { Masonry } from './geometry.js';
import { stadium } from './stadium.js';
import { cathedral } from './cathedral.js';
import * as churches from './churches.js';
import * as civic from './civic.js';
import { landmarkMaterial } from './material.js';

const models = { cathedral, stadium, ...churches, ...civic,
  school: m => civic.estate(m,true), ledaal: m => civic.estate(m,false) };

export function buildLandmark(site,detail) {
  const m = new Masonry(detail);
  models[site.model](m);
  return m;
}

export function createLandmarkLayer(THREE,group,uniforms,terrain,invalidate) {
  const material = landmarkMaterial(THREE,uniforms);
  const sphere = new THREE.Sphere();
  const entries = sites.map(site => ({ site, radius: 0.5*Math.hypot(site.length,site.width)+42 }));
  return function cull({camera,frustum,rangeMetres}) {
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
        if (entry.mesh && distance>rangeMetres+2000) {
          group.remove(entry.mesh);
          entry.mesh.geometry.dispose();
          entry.mesh=null;
        }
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
  };
}
