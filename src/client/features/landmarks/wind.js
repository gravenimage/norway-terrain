import { Masonry } from './geometry.js';
import { landmarkMaterial } from './material.js';
import { turbines } from './sites.js';

const hubHeight=92, shaftY=-5.4;
const enamel=0xf5f6f3, shade=0xc6d0d4, steel=0x63737c, rotor=255;

// Join successive cross sections, including the closing edge.
function loft(m,rings,color,finish=0) {
  for (let i=1;i<rings.length;i++) {
    const a=rings[i-1], b=rings[i];
    for (let j=0;j<a.length;j++) {
      const k=(j+1)%a.length;
      m.quad(a[j],a[k],b[k],b[j],color,finish);
    }
  }
}

// Radius, chord, thickness, twist in degrees, sweep. The round root
// transitions into a cambered airfoil and narrows to the V117 tip.
const stations=[
  [1.5,2.4,2.4,15,0], [4,2.5,2.3,15,0], [10,3.9,1.45,12,-0.4],
  [14,4.1,1.15,10,-0.55], [25,3.35,0.72,6,-0.35], [40,2.45,0.44,3,0],
  [52,1.65,0.24,1,0.45], [57,0.88,0.14,0,0.95], [58.5,0.12,0.06,0,1.45],
];

function blade(m,angle) {
  const c=Math.cos(angle), s=Math.sin(angle);
  const rings=stations.map(([r,chord,thickness,twist,sweep])=>{
    const a=twist*Math.PI/180;
    return Array.from({length:10},(_,i)=>{
      const t=i*Math.PI/5, u=Math.cos(t), v=Math.sin(t);
      const x=chord*u/2;
      const y=thickness*(r<5 ? v : v*(1-0.65*u)+0.22*v*v)/2;
      const offset=x*Math.cos(a)-y*Math.sin(a)+sweep;
      return [c*offset+s*r,shaftY+y*Math.cos(a)+x*Math.sin(a)-r*0.04,
        hubHeight+c*r-s*offset];
    });
  });
  loft(m,rings,enamel,rotor);
}

export function buildTurbine() {
  const m=new Masonry(true);
  m.drum(0,0,-9,3.5,3.5,9.45,16,0x969a97);
  m.drum(0,0,0.4,2.24,1.38,89.8,16,enamel);
  m.drum(0,0,89.7,1.55,1.55,0.55,16,steel);
  m.box(0,-2.22,0.45,1.1,0.24,2.3,steel);
  m.box(0,-2.32,2.76,1.5,0.68,0.13,shade);
  // Octagonal nacelle sections, vent banks and roof fittings.
  const shell=[[-1,-0.6],[-0.8,-1],[0.8,-1],[1,-0.6],[1,0.7],[0.7,1],[-0.7,1],[-1,0.7]];
  const sections=[[-4,1.35,1.35],[-2.6,2.05,1.95],[5.6,2.05,1.95],[6.4,1.8,1.7]]
    .map(([y,w,h])=>shell.map(([x,z])=>[x*w,y,hubHeight+z*h]));
  loft(m,sections,enamel);
  for (const end of [sections[0],sections.at(-1)]) {
    for (let i=1;i<end.length-1;i++) m.triangle(end[0],end[i],end[i+1],shade);
  }
  for (const sign of [-1,1]) m.box(sign*2.05,4,91.5,0.08,2.4,1.15,steel);
  m.box(0,3.8,93.9,2.7,3.1,0.46,shade);
  m.drum(0,5,94.3,0.12,0.12,0.85,6,steel);
  m.drum(0,5,95.15,0.18,0.15,0.23,6,0xe15c38);
  const spinner=[[-3.9,1.25],[-4.35,2.1],[-5.9,2.24],[-7.1,1.75],[-7.8,0.87],[-7.95,0.04]];
  loft(m,spinner.map(([y,r])=>Array.from({length:16},(_,i)=>
    [r*Math.cos(i*Math.PI/8),y,hubHeight+r*Math.sin(i*Math.PI/8)])),enamel,rotor);
  for (let i=0;i<3;i++) blade(m,i*2*Math.PI/3);
  return m;
}

function windMesh(THREE,uniforms) {
  const geometry=buildTurbine().geometry(THREE,new THREE.InstancedBufferGeometry());
  geometry.setAttribute('turbine',new THREE.InstancedBufferAttribute(new Float32Array(4*turbines.length),4));
  const material=landmarkMaterial(THREE,{...uniforms,hubHeight:{value:hubHeight}});
  material.defines.WIND=1;
  const mesh=new THREE.Mesh(geometry,material);
  mesh.name='E39 wind turbines';
  mesh.rotation.z=-0.78; // Fixed southwesterly wind.
  mesh.frustumCulled=false;
  return mesh;
}

export function createWindLayer(THREE,group,uniforms,terrain) {
  const sphere=new THREE.Sphere(new THREE.Vector3(),90);
  let mesh, angle=0, last=0;
  return function cull({camera,frustum,rangeMetres}) {
    // About nine rpm during navigation. Never schedule frames in an idle scene.
    const now=performance.now();
    angle=(angle+Math.min(now-last,100)*0.00094)%(2*Math.PI);
    last=now;
    let count=0, nearby=false;
    for (const {x,y,z,phase} of turbines) {
      const d=Math.hypot(camera.position.x-x,camera.position.y-y);
      if (d>rangeMetres+2000) continue;
      nearby=true;
      if (d>rangeMetres+sphere.radius) continue;
      const base=(terrain?.sample(x,y)?.z ?? z)*uniforms.uExag.value+uniforms.uExtraLift.value;
      sphere.center.set(x,y,base+75);
      if (!frustum.intersectsSphere(sphere) || camera.position.distanceTo(sphere.center)>rangeMetres+sphere.radius) continue;
      if (!mesh) {
        mesh=windMesh(THREE,uniforms);
        group.add(mesh);
      }
      mesh.geometry.attributes.turbine.setXYZW(count++,x,y,base,angle+phase);
    }
    if (!mesh) return;
    if (!nearby) {
      group.remove(mesh);
      mesh.geometry.dispose();
      mesh.material.dispose();
      mesh=null;
      return;
    }
    mesh.visible=count>0;
    mesh.geometry.instanceCount=count;
    if (count) mesh.geometry.attributes.turbine.needsUpdate=true;
  };
}
