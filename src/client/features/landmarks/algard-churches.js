import { BOARDS, GRID, TILE, STONE, glass, white, slate, iron, sides } from './geometry.js';

const enamel = 0xf8f9f8, edging = 0xabb6bf, stone = 0xb2aba3;
const span = 15.6;

// Ålgård kirke. The high corner and the entrance lie on the SW–NE diagonal.
// Sample the same curved surface for the cladding, roof and nine roof lights.
function roofZ(x,y) {
  const u=(span-x)/(2*span), v=(span-y)/(2*span);
  return 9.7 + 12.8*(u*v)**3 + 1.3*((1-u)*(1-v))**2 - 2.4*(u+v-2*u*v);
}

function lantern(m,x,y) {
  const r=4.15, top=[x,y,roofZ(x,y)+2.38];
  for (const s of sides) {
    for (const flip of [false,true]) {
      const point=(a,b,h) => {
        const u=x+(flip ? b : a), v=y+(flip ? a : b);
        return [u,v,roofZ(u,v)+h];
      };
      const p=point(-r,s*r,0.21), q=point(r,s*r,0.21);
      const mid=point(0,s*r,1.11);
      m.triangle(p,mid,q,0x486579);
      m.triangle(p,mid,top,white);
      m.triangle(q,mid,top,0xe7ecf1);
      m.quad(p,q,point(r,s*r,-0.32),point(-r,s*r,-0.32),edging);
    }
  }
}

export function foldedChurch(m) {
  const n=m.detail ? 16 : 6;
  const coord=i=>span*(2*i/n-1);
  const roof=(x,y)=>[x,y,roofZ(x,y)];
  for (let i=0;i<n;i++) {
    const x=coord(i), next=coord(i+1);
    for (let j=0;j<n;j++) {
      const y=coord(j), end=coord(j+1);
      m.quad(roof(x,y),roof(next,y),roof(next,end),roof(x,end),enamel);
    }
    for (const s of sides) for (const flip of [false,true]) {
      const edge=(u,z)=>flip ? [span*s,u,z] : [u,span*s,z];
      const top=u=>edge(u,roofZ(u,span*s));
      // A deep inverted V opens around the diagonal entrance.
      const foot=u=>edge(u,s===1 && u>6 ? 0.77+(u-6)*0.95 : 0.78+Math.abs(u-6)*0.22);
      m.quad(top(x),top(next),foot(next),foot(x),enamel);
      // Close the soffits above the recessed glass perimeter.
      const inner=(u,z=foot(u)[2])=>{
        const p=edge(u,z);
        const inset=Math.min(0.89,21.4/Math.max(1,p[0]+p[1]));
        return [p[0]*inset,p[1]*inset,z];
      };
      m.quad(foot(x),foot(next),inner(next),inner(x),0xb8a696);
      m.quad(inner(x),inner(next),inner(next,-5),inner(x,-5),0x3c5662,GRID);
    }
  }
  m.block(-13.52,-13.52,4.2,4.2,7.5,enamel);
  m.block(0,0,27.76,27.76,-1.95,stone,STONE);
  if (!m.detail) return;
  for (const x of [-8.35,0,8.35]) for (const y of [-8.35,0,8.35]) lantern(m,x,y);
  for (const axis of [-1,-2]) {
    const side=m.face(axis,-span);
    side.panel(-13.43,4.8,0.54,13.16,glass,0.09);
    side.panel(-14.69,14.64,0.18,4.47,0xffdd94,0.15);
    side.panel(-14.69,17.72,1.51,0.19,0xffdd94,0.17);
  }
  // Glazed triangular entrance and broad fan of granite steps toward the station.
  const diagonal=(d,u,z)=>[(d-u)*Math.SQRT1_2,(d+u)*Math.SQRT1_2,z];
  const door=m.face(1,15.21,Math.PI/4);
  door.panel(0,0.07,4.54,3.1,iron);
  for (const s of sides) door.panel(1.07*s,0.12,2.03,2.91,0x906c48,0.12,GRID);
  for (const s of sides) {
    const rail=(i,h)=>diagonal(15.21+i*1.11,s*1.48,0.07-0.18*i+h);
    m.quad(rail(0,0.91),rail(12,0.91),rail(12,1.01),rail(0,1.01),slate);
    for (let i=0;i<=12;i+=3) m.quad(rail(i,-0.18),rail(i,1),rail(i+0.09,1),rail(i+0.09,-0.18),slate);
  }
  // A sloping granite apron takes the final half-metre of crossfall at
  // the foot of the square. It prevents the hillside cutting the last steps.
  const foot=(u,d)=>diagonal(d,u,-2.23+(d-29.13)*(0.055*u-1.36)/4.22);
  m.quad(foot(-10.68,29.13),foot(10.68,29.13),foot(10.68,33.35),foot(-10.68,33.35),stone,STONE);
  for (const s of sides) {
    const u=10.68*s;
    m.quad(foot(u,29.13),foot(u,33.35),diagonal(33.35,u,-7),diagonal(29.13,u,-7),stone,STONE);
  }
  m.quad(foot(-10.68,33.35),foot(10.68,33.35),diagonal(33.35,10.68,-7),diagonal(33.35,-10.68,-7),stone,STONE);
  for (let i=0;i<13;i++) {
    const d=14.7+i*1.11, z=0.07-0.18*i, w=6.12+i*0.38;
    const a=diagonal(d,-w,z), b=diagonal(d,w,z), c=diagonal(d+1.11,w,z), e=diagonal(d+1.11,-w,z);
    m.quad(a,b,c,e,0xd9d5cb);
    for (const [p,q] of [[b,c],[c,e],[e,a]]) {
      m.quad(p,q,[q[0],q[1],-6],[p[0],p[1],-6],stone);
    }
  }
}

export function timberChurch(m) {
  const paint=0xf7f4e7;
  m.block(1.72,0,15.12,10.9,7.37,paint,BOARDS);
  m.roof(1.72,0,7.37,15.67,11.52,6.42,slate,paint);
  m.block(-8.55,0,6.52,13.65,6.52,paint,BOARDS);
  m.roof(-8.55,0,6.52,6.83,14.13,7.28,slate,paint);
  m.drum(-11.5,0,-4,2.05,2.05,8.35,10,paint,BOARDS);
  m.drum(-11.5,0,4.35,2.23,0,1.78,10,slate,TILE);
  m.finial(-11.85,0,13.78,0.92,true);
  const towerX=8.65;
  m.block(towerX,0,6.89,6.78,16.38,paint,BOARDS);
  m.box(towerX,0,16.33,7.35,7.32,0.29,edging);
  m.drum(towerX,0,16.62,3.68,0,8.52,4,slate,TILE);
  m.finial(towerX,0,25.12,1.37,true);
  m.block(12.81,0,2.04,4.1,2.87,white,BOARDS);
  m.roof(12.81,0,2.87,2.48,4.62,3.45,slate,white);
  m.finial(14.04,0,6.31,0.62,true);
  if (!m.detail) return;
  m.box(towerX,0,11.58,7.18,7.12,0.23,edging);
  for (const s of sides) {
    const wall=m.face(2*s,5.45*s);
    for (const x of [-3.31,0.01,3.33]) {
      wall.panel(x,3.45,3.11,2.88,glass,0.06);
      for (let i=-3;i<=3;i++) wall.panel(x+i*0.49,3.45,0.085,2.88,white,0.13);
      wall.panel(x,5.08,3.11,0.12,white,0.15);
      wall.panel(x,3.31,3.17,0.15,edging,0.17);
    }
    for (const [face,u] of [[m.face(s,8.65+s*3.445),0],[m.face(2*s,s*3.39),8.65]]) {
      for (const x of [u-1.22,u+1.22]) {
        face.lancet(x,12.97,1.42,2.6,edging);
        for (let j=0;j<7;j++) face.panel(x,13.23+j*0.19,1.12,0.06,slate,0.16);
      }
    }
    m.face(1,9.28).lancet(s*4.49,5.43,1.27,2.47,edging);
    m.face(1,9.28).panel(s*4.49,1.84,1.35,1.32,glass);
    m.face(1,12.095).disk(s*0.81,6.83,0.42,slate,0.13,8);
  }
  m.face(1,12.095).lancet(0,7.72,1.46,3.41,edging);
  m.face(1,13.83).panel(0,0,2.32,2.75,iron);
}
