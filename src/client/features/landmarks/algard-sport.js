import { BOARDS, GRID, TILE, slate, white, glass, iron, sides } from './geometry.js';

const concrete=0xb8b6af, steel=0x747e87, green=0x157e77;

export function stand(m) {
  // The soccer pitch sits on the local -Y side. Leave the playing field
  // to the existing amenities layer.
  m.block(0,2.5,69,7,8.35,white);
  m.block(-3.5,8.92,9,7.48,8.16,steel);
  m.box(0,-3.39,10.2,70.43,19.92,0.68,green);
  m.face(-2,-1).panel(0,5.76,66.73,2.04,glass,0.06,GRID);
  for (const s of sides) {
    m.face(s,34.5*s).panel(-7,0,12,10.2,glass,0.08,GRID);
    m.triangle([34.5*s,-13,-1],[34.5*s,-1,-1],[34.5*s,-1,5.78],white);
  }
  if (!m.detail) {
    m.quad([-34,-13,0],[34,-13,0],[34,-1,5.65],[-34,-1,5.65],slate);
    return;
  }
  for (let j=0;j<12;j++) {
    const y=-12.5+j, z=0.47*j;
    m.box(0,y,-2,68,1,2+z,concrete);
    for (const x of [-25,-8.33,8.33,25]) m.box(x,y+0.21,z,15.47,0.52,0.57,0x263956);
  }
  for (let x=-34;x<=34;x+=6.8) {
    m.box(x,-3.31,9.56,0.31,19.76,0.65,iron);
    m.box(x,1.71,8.35,0.33,0.35,1.3,iron);
  }
}

export function indoor(m) {
  // Concrete double hall, lower entrance and a graphic on the blank end wall.
  m.block(-14,0,60,45.9,13.44,concrete);
  m.block(24,0,16,41.37,7.45,0x9f9e99);
  m.block(37,5.4,13.8,24,7.01,concrete);
  m.box(-14,0,13.43,60.56,46.3,0.41,steel);
  m.block(26,-19.7,10.39,5.12,9.53,slate);
  m.face(-2,-22.26).panel(26,0,8.92,4,glass,0.14,GRID);
  m.face(1,43.9).panel(5.4,0.72,21,3.85,glass,0.1,GRID);
  if (!m.detail) return;
  const wall=m.face(-1,-44);
  for (let i=-21;i<=21;i+=2.1) wall.panel(i,0,0.05,13.39,steel);
  // Original geometric interpretation of the hall's large bird mural.
  for (const s of sides) {
    for (let i=0;i<8;i++) {
      m.triangle([-44.13,s*1.4,7],[-44.13,s*4.6,4.3+i*0.71],
        [-44.13,s*(12+i*1.34),4+i*1.22],i%2 ? slate : iron);
    }
    wall.disk(1.57*s,6.28,1.31,0xd89852,0.22);
    wall.disk(1.57*s,6.28,0.64,iron,0.25);
  }
  wall.disk(0,5.81,4.26,0x623d34,0.16);
  m.triangle([-44.36,-1.13,5.13],[-44.36,1.13,5.13],[-44.36,0,3.76],0xef9f36);
  for (let x=-40;x<16;x+=4) m.face(-2,-22.95).panel(x,0,0.08,13.44,steel);
}

export function training(m) {
  m.block(0,0,72,48,9.84,0x657279);
  m.roof(0,0,9.84,73,49,4.42,0xd5d9d9,steel,0,TILE);
  for (const s of sides) {
    m.face(s*2,24*s).panel(0,6.83,68.74,1.71,glass,0.15,GRID);
    m.face(s,36*s).panel(0,0,7.78,5.58,slate,0.1,BOARDS);
    if (m.detail) for (let x=-34;x<=34;x+=4) m.box(x,s*24,-1,0.29,0.51,10.84,steel);
  }
}

export function sportsHall(m) {
  m.block(-26,-1.88,46,37,10.68,0xa47155);
  m.block(20,-1,46.2,36,9.67,0xc4b499);
  m.block(44.66,8.32,8.87,18.62,6.41,concrete);
  m.block(-8,17,10,7.1,7.64,slate,GRID);
  for (const x of [-26,20]) {
    const z=x===20 ? 9.67 : 10.68;
    m.box(x,-1.5,z,46.5,38,0.49,steel);
    m.face(2,x===20 ? 17 : 16.62).panel(x,5.86,41,2.5,glass,0.13,GRID);
    if (m.detail) for (const offset of [-14,0,14]) m.box(x+offset,0,z+0.48,6.5,15.5,0.79,concrete);
  }
}

export function pool(m) {
  m.block(10.7,0,21.86,35.47,7.52,0x98a7a6);
  m.block(-10.78,0,21.33,24.7,5.37,concrete);
  m.roof(10.7,0,7.52,22.73,36.28,2.7,steel,concrete);
  m.face(-2,-17.735).panel(10.7,1.23,18.09,5.1,0x447688,0.09,GRID);
  m.face(1,21.63).panel(0,2.73,31.64,3.4,glass,0.09,GRID);
  m.box(-12,-12.36,3.57,12.1,5.54,0.38,steel);
  m.face(-2,-12.35).panel(-12,0,10,3.57,glass,0.09,GRID);
}

export function stables(m) {
  const red=0x983f31;
  m.block(0,0,77,27,6.88,red,BOARDS);
  m.roof(0,0,6.88,78.1,28,4.92,slate,red);
  m.box(0,0,11.5,70,1.86,1.02,steel);
  for (const s of sides) {
    m.face(s,38.5*s).panel(0,0,6.41,5.44,white,0.09,BOARDS);
    if (!m.detail) continue;
    for (let x=-35;x<37;x+=5) {
      m.face(2*s,13.5*s).panel(x,4.64,3.64,1.31,white);
      m.face(2*s,13.5*s).panel(x,4.77,3.38,1.07,glass,0.09,GRID);
    }
  }
}

export function arenaHall(m) {
  // Fan-shaped audience hall widening from the stage end.
  m.box(-25,0,-15,28,36,29.2,0x70473a,BOARDS);
  m.roof(-25,0,14.2,29.3,37,4.82,slate,0x805345);
  for (const s of sides) {
    m.quad([-11,14*s,-15],[39,31*s,-15],[39,31*s,8],[-11,14*s,12],0x976b4b,BOARDS);
    m.quad([-11,14*s,12],[39,31*s,8],[39,0,13],[-11,0,16],slate,TILE);
    m.triangle([39,31*s,8],[39,0,8],[39,0,13],0x976b4b);
  }
  m.block(36.5,0,5,62,8,0x976b4b,BOARDS);
  m.face(1,39).panel(0,0,42,4.21,glass,0.09,GRID);
  m.box(39,0,4.4,6,48.7,0.47,slate);
  if (m.detail) for (let i=-21;i<=21;i+=7) m.box(41,i,-3,0.36,0.36,7.4,concrete);
}
