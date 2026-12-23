import { STONE, TILE, GLASS, BOARDS, slate, glass, copper, iron, white, gold, sides } from './geometry.js';

const stone = 0x89877e, limestone = 0xb9b7aa, shadow = 0x444744;

function rose(face,u,z,r) {
  face.disk(u,z,r,limestone,0.28);
  face.disk(u,z,r*0.85,glass,0.32);
  for (let i=0; i<6; i++) {
    const a = i*Math.PI/3;
    const x = u+r*0.5*Math.cos(a), y = z+r*0.5*Math.sin(a);
    face.disk(x,y,r*0.32,stone,0.35,10);
    face.disk(x,y,r*0.23,0x384a60,0.38,10);
  }
  face.disk(u,z,r*0.22,limestone,0.4,10);
}

// The choir and tower windows share the same pattern of nested pointed arches.
function tracery(face,u,z,w,h,count) {
  for (const [inset,color] of [[0,shadow],[0.12,limestone],[0.26,stone],[0.38,glass]]) {
    face.arch(u,z,w-2*inset,h-1.25*inset,color,0.06+inset*0.32);
  }
  const bay = (w-0.8)/count;
  for (let i=0;i<count;i++) {
    const x=u+(i-(count-1)/2)*bay;
    face.arch(x,z,bay,h*0.59,limestone,0.22);
    face.arch(x,z,bay-0.18,h*0.59-0.19,0x223246,0.26,true,GLASS);
  }
  face.panel(u,z-0.16,w+0.32,0.24,limestone,0.3);
  if (count===4) {
    for (const s of sides) rose(face,u+s*bay,z+h*0.666,bay*0.85);
    rose(face,u,z+h*0.83,bay*0.73);
  } else rose(face,u,z+h*0.706,bay*0.71);
}

function westFront(m) {
  const front = m.face(-1,-33);
  front.clock(0,15.7,0.92);
  front.lancet(0,17.15,0.95,1.52,shadow,false);
  for (const s of [-1,0,1]) {
    front.lancet(0.88*s,5.65,0.94,s ? 3.84 : 4.48,shadow);
    front.panel(2.3*s,12.25,0.48,1.52,iron);
    for (let i=0;i<6;i++) front.panel(2.3*s,12.31+i*0.24,0.5,0.07,stone,0.1);
  }
  for (let i=0;i<5;i++) front.arch(0,0.15,4.7-i*0.47,5.05-i*0.28,
    [shadow,stone,shadow,0x716d62,iron][i],0.07+i*0.11);
  front.panel(0,0.1,2.42,2.65,0x6a3924,0.56,BOARDS);
  front.panel(0,0.1,0.08,2.65,iron,0.59);
  for (const s of sides) {
    front.disk(s*0.18,1.18,0.072,gold,0.61,8);
    for (const z of [0.5,2.27]) front.panel(s*0.84,z,0.76,0.08,iron,0.62);
  }
  for (let i=0;i<10;i++) m.box(-33.65-i*0.37,0,-5,0.39,8+i*0.24,5.26-i*0.17,stone,STONE);
}

function eastTowers(m) {
  for (const s of sides) {
    const y = s*7.38;
    m.block(29,y,8,6.65,18,white,STONE);
    for (const z of [0,4.7,13.65,17.78]) m.box(29,y,z,8.35,6.99,0.21,limestone);
    m.box(29,y,18,8.61,7.17,0.33,slate);
    // Flaring square copper roofs with a steeper cap.
    m.drum(29,y,18.32,3.59,0.66,5.1,4,copper,TILE);
    m.drum(29,y,23.42,0.66,0,1.95,4,copper,TILE);
    m.finial(29,y,25.32,1.6,true);
    if (!m.detail) continue;
    for (const [face,center] of [[m.face(1,33),y],[m.face(2*s,y+s*3.325),29],[m.face(-1,25),y]]) {
      tracery(face,center,5.55,3.12,6.82,2);
      face.lancet(center,14.82,0.92,1.86,stone);
    }
    for (const corner of sides) {
      for (let i=0;i<36;i++) {
        const width = i%2 ? 0.36 : 0.59;
        m.face(1,33).panel(y+corner*(3.325-width/2),i*0.5,width,0.48,limestone);
        m.face(2*s,y+s*3.325).panel(29+corner*(4-width/2),i*0.5,width,0.48,limestone);
      }
    }
  }
  const east = m.face(1,31);
  for (const s of sides) {
    m.block(31.4,s*3.87,1.28,0.83,14.14,limestone,STONE);
    m.drum(31.4,s*3.87,14.14,0.53,0,2.42,4,stone);
    if (m.detail) {
      for (const z of [4.4,9,13.55]) m.box(31.4,s*3.87,z,1.46,1,0.21,stone);
      m.face(1,32.04).lancet(s*3.87,6,0.64,3,shadow);
    }
  }
  if (m.detail) {
    tracery(east,0,4.64,6.45,9.15,4);
    rose(east,0,15.31,1.26);
    east.panel(0,3.72,7.4,0.28,shadow);
    for (let i=-9;i<=9;i++) east.disk(i*0.38,3.86,0.11,limestone,0.12,6);
  }
}

export function cathedral(m) {
  // West porch, raised Romanesque nave and Gothic choir.
  m.block(-28,0,10,12,11.65,0x746e64,STONE);
  m.roof(-28,0,11.65,10,12,8.1,slate,0x746e64);
  m.block(-7,0,32,11.35,12.3,stone,STONE);
  m.roof(-7,0,12.3,32.25,11.84,7.55,slate,stone);
  m.block(20,0,22,12.3,13.65,stone,STONE);
  m.roof(20,0,13.65,22,12.3,6.55,slate,stone);
  for (const x of [-33,31]) m.finial(x,0,x<0 ? 19.7 : 20.15,1.46,true);
  for (const s of sides) {
    m.block(-7,s*8.06,32,5.08,5.8,stone,STONE);
    const edge = x => [x,s*10.92,5.77], ridge = x => [x,s*5.48,9.46];
    m.quad(edge(-23.25),edge(9.25),ridge(9.25),ridge(-23.25),slate,TILE);
    for (const x of [-23,9]) m.triangle(edge(x),ridge(x),[x,s*5.48,5.77],stone,STONE);
    m.drum(9,s*6.64,-4,1.66,1.66,18.54,8,stone,STONE);
    m.drum(9,s*6.64,14.54,1.91,0,4.35,8,slate,TILE);
    m.finial(9,s*6.64,18.87,0.82);
    if (!m.detail) continue;
    const side=m.face(2*s,s*10.6), high=m.face(2*s,s*5.675);
    for (let j=0;j<8;j++) {
      const x=-21+j*4;
      high.lancet(x,9.7,1.18,2.23,limestone,false);
      if (x!==-9) side.lancet(x,1.67,1.41,3.47,limestone,false);
      m.box(x-1.85,s*10.64,-2,0.57,0.81,7.64,stone,STONE);
    }
    for (const x of [12.8,17.2,21.6]) {
      m.face(2*s,s*6.15).lancet(x,4.3,2.54,7.94,limestone);
      m.box(x+1.88,s*6.49,-1,0.66,0.9,14.56,stone,STONE);
    }
    side.arch(-9,0,3.06,4.95,shadow,0.12);
    side.arch(-9,0,2.31,4.16,0x733823,0.19,true,BOARDS);
    for (const dir of sides) {
      const x=-9+dir*1.93;
      m.quad([x,s*11.53,4.42],[-9,s*11.53,6.9],[-9,s*9.04,6.9],[x,s*9.04,4.42],slate,TILE);
      m.triangle([x,s*11.5,4.42],[-9,s*11.5,6.9],[-9,s*11.5,4.42],stone,STONE);
    }
  }
  eastTowers(m);
  if (m.detail) westFront(m);
}
