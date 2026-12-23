import { STONE, TILE, BOARDS, slate, copper, white, iron, glass, sides } from './geometry.js';

export function chapel(m) {
  const stone=0xa39d90;
  m.block(0,0,17,9,6,stone,STONE);
  m.roof(0,0,6,17.3,9.4,5,slate,stone);
  m.finial(8.55,0,11,1.15,true);
  if (!m.detail) return;
  m.face(-1,-8.5).lancet(0,0,2.68,4.4,0x736653);
  m.face(-1,-8.5).disk(0,7,0.91,glass,0.16);
  for (const s of [-1,0,1]) m.face(1,8.5).lancet(s*1.4,2,1.32,s ? 4 : 5.7,0xd6c9b5);
  for (const s of sides) {
    for (const x of [-5,0,5]) m.face(2*s,s*4.5).lancet(x,1.8,1.7,3.63,0xd6c9b5);
  }
}

export function valberg(m) {
  const stone=0xb6afa1;
  m.drum(0,0,-4,4.85,4.85,6.5,8,0x716f64,STONE);
  m.drum(0,0,2.5,4.65,4.65,10.4,8,stone,STONE);
  for (const z of [2.45,10.43,12.6]) m.drum(0,0,z,4.8,4.8,0.19,8,0x928f85);
  m.drum(0,0,12.9,4.97,1.94,2.94,8,copper,TILE);
  m.drum(0,0,15.84,1.94,1.94,2.72,8,0x739589);
  m.drum(0,0,18.56,2.24,0,3.1,8,copper,TILE);
  m.finial(0,0,21.66,1.05);
  if (!m.detail) return;
  for (let i=0;i<8;i++) {
    const angle=i*Math.PI/4;
    const wall=m.face(1,4.65,angle);
    for (const u of [-0.91,0,0.91]) wall.lancet(u,10.66,0.92,1.52,0x6b6358,false);
    if (i%2) wall.lancet(0,6,0.93,1.84,0x897f70,false);
    m.face(1,1.94,angle).lancet(0,16.15,1,1.99,slate,false);
  }
  m.face(-1,-4.85).lancet(0,0,2,3.37,white,false);
}

function nave(m,start,end,width,height,wall,finish,trim) {
  const length=end-start, mid=(start+end)/2;
  m.block(mid,0,length,width,height,wall,finish);
  m.roof(mid,0,height,length+0.54,width+0.9,6.4,slate,wall);
  m.drum(end,0,-3,5,5,height+2,8,wall,finish);
  m.drum(end,0,height-1,5.3,0,4,8,slate,TILE);
  if (!m.detail) return;
  for (const s of sides) {
    const side=m.face(2*s,s*width/2);
    for (let j=0;j<7;j++) {
      const x=start+(j+0.5)*length/7;
      side.lancet(x,2.5,2.14,height-3.64,trim,false);
      m.box(x-length/14,s*width/2,-1,0.64,0.93,height+0.8,wall,finish);
    }
  }
}

export function petri(m) {
  const brick=0xb75239, dark=0x833724, bronze=0x476963;
  nave(m,-18,20,22,11.9,brick,STONE,dark);
  m.block(1,0,38,12,15,brick,STONE);
  m.roof(1,0,15,38.5,12.7,5.77,slate,brick);
  m.block(-20,0,6,14,12,brick,STONE);
  m.block(-23,0,10,10,23.7,brick,STONE);
  m.box(-23,0,23.65,10.56,10.56,0.43,dark);
  for (const s of sides) for (const t of sides) {
    m.box(-23+s*4.4,t*4.4,24,1.1,1.1,2.5,bronze);
    m.drum(-23+s*4.4,t*4.4,26.5,0.75,0,2.4,4,bronze);
  }
  m.drum(-23,0,24,3.74,3.59,7.56,8,bronze);
  m.drum(-23,0,31.56,3.98,0,16.74,8,bronze,TILE);
  m.finial(-23,0,48.3,1.95,true);
  if (!m.detail) return;
  for (const [face,u] of [[m.face(-1,-28),0],[m.face(2,5),-23],[m.face(-2,-5),-23]]) {
    face.clock(u,18.96,1.28);
    for (const s of sides) face.lancet(u+s*1.38,9,2.25,7.61,dark,false);
    for (let i=-4;i<=4;i++) face.panel(u+i,21.26,0.44,1.98,dark);
  }
  for (const s of sides) {
    m.face(2*s,3.74).lancet(-23,24.2,2.47,6.91,bronze);
    m.face(s,-23+s*3.74).lancet(0,24.2,2.47,6.91,bronze);
  }
  m.face(-1,-28).lancet(0,0,4.08,6.84,dark);
}

export function johannes(m) {
  const trim=0xa3a297;
  m.block(-6,-10,41,22,10,white,STONE);
  m.roof(-6,-10,10,41.3,22.4,8.4,slate,white);
  m.block(19,-4,14,28,9.6,white);
  m.drum(19,-4,9.6,7.2,0,6,4,slate,TILE);
  m.block(-21,-10,12,12,18.3,white,STONE);
  m.roof(-21,-10,18.3,12,12,5.22,slate,white);
  m.box(-21,-10,18,4.88,4.88,6.41,slate);
  m.drum(-21,-10,24.41,2.81,0,12.59,4,slate,TILE);
  m.finial(-21,-10,37,1.68,true);
  if (!m.detail) return;
  m.face(1,26).panel(-4,1.41,21.1,5.98,glass,0.08,STONE);
  const front=m.face(-1,-27);
  front.clock(-10,18.34,1.22);
  front.lancet(-10,0,5.56,5.97,trim,false);
  front.panel(-10,0,3.35,3.16,0x75371d,0.17,BOARDS);
  for (const j of [-1,0,1]) front.lancet(-10+2*j,8.13,1.5,8.08,trim,false);
  for (const s of sides) {
    for (let j=0;j<7;j++) m.face(2*s,-10+11*s).lancet(-22+5*j,2,2.3,6.29,trim,false);
  }
}

export function frue(m) {
  nave(m,-14,16,18,8.9,white,BOARDS,0xc7bfa9);
  m.block(-17,0,8,8,15.57,white,BOARDS);
  m.box(-17,0,15.53,8.93,8.93,0.44,slate);
  m.drum(-17,0,15.97,4.16,2.46,2.1,4,copper);
  m.drum(-17,0,18.07,2.46,0,14.62,8,copper,TILE);
  m.finial(-17,0,32.68,1.84,true);
  if (!m.detail) return;
  const front=m.face(-1,-21);
  for (const s of sides) front.lancet(s*1.11,11.56,1.43,2.59,0xcac0a8,false);
  front.lancet(0,0,3.43,5.88,0xcac0a8,false);
}

export function svithun(m) {
  m.block(10,0,19,16,6,white);
  m.roof(10,0,6,19.5,16.3,7,0x654537,white);
  m.block(-10,-2.4,22,14,6.31,white);
  m.roof(-10,-2.4,6.31,22.5,14.5,6.74,0x654537,white);
  m.block(-18,6.81,7,7,14.33,white);
  m.drum(-18,6.81,14.33,3.67,0,16.59,4,0x487366,TILE);
  m.finial(-18,6.81,30.92,2.3,true);
  if (!m.detail) return;
  for (const x of [4,8,12,16]) m.face(2,8).panel(x,1.36,1.21,3.63,glass);
  m.face(-1,-21).panel(-2.4,0,2.6,3.66,0x63382a,0.09,BOARDS);
  for (const z of [3.31,9.31]) {
    m.face(2,10.31).panel(-18,z,0.8,2.71,iron);
    m.face(-1,-21.5).panel(6.81,z,0.8,2.71,iron);
  }
  for (let j=-18;j<=-2;j+=4) m.face(-2,-9.4).panel(j,1.17,1.43,3.26,glass);
}
