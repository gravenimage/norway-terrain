import { STONE, TILE, BOARDS, GRID, GLASS, slate, white, iron, glass, sides } from './geometry.js';

const concrete=0xbcbab1, silver=0xc9d1d5, blue=0x386486, ochre=0xd0a760;

export function petroleum(m) {
  m.block(0,-14,75,14,10.2,0xaaa89e,STONE);
  m.block(-19,5,25,31,8.48,0x918e87,STONE);
  m.block(5,1,43,17,7.82,slate,GRID);
  m.box(0,38.54,4.34,42,3.1,3.5,slate,GRID);
  for (const x of [-20,0,19]) {
    const r=x===19 ? 8 : 7.53;
    m.box(x,23,4.21,3.35,22,3.8,0x44616a,GRID);
    for (const s of sides) {
      m.drum(x+s*5,39,-5,0.78,0.78,9.1,8,slate);
      m.drum(x,39+s*5,-5,0.78,0.78,9.1,8,slate);
    }
    m.drum(x,39,4.1,r,r,6.69,24,silver);
    m.box(x,39,10.79,9.2,8,x===19 ? 5.3 : 2.35,0x6a7b86,BOARDS);
    if (m.detail) {
      for (let j=0;j<=7;j++) m.drum(x,39,4.12+j*0.94,r+0.095,r+0.095,0.07,24,slate);
    }
  }
  if (!m.detail) return;
  m.face(-2,-21).panel(-15,1.4,26,6.81,glass,0.12,GRID);
  for (let x=3;x<36;x+=2.6) m.face(-2,-21).panel(x,7.4,1.75,1.23,glass);
  m.box(-14,-22,5.44,30,3.68,0.48,iron);
  for (const s of sides) m.face(s,37.5*s).panel(-14,2,10.7,5.6,glass,0.1,GRID);
  m.face(2,20.5).panel(-19,1.55,21,4.72,glass,0.1,GRID);
  m.box(-19,6,8.48,13,17,1.19,slate,BOARDS);
  for (const x of [-20,0,19]) {
    m.box(x,39,10.65,10,8.4,0.41,slate);
    m.face(2,43).panel(x,11.33,7.78,x===19 ? 4 : 1.36,slate,0.08,BOARDS);
  }
}

export function concert(m) {
  m.block(4,-15,98,30,23.6,0x934831,STONE);
  m.block(14,-8,42,25,27.8,0x984937,STONE);
  m.block(-8,15,91,29.9,21.6,blue,GRID);
  m.box(-8,15,21.6,91.4,30.2,0.33,slate);
  for (const z of [5.31,10.67,16]) m.box(-8,15,z,91.23,30.16,0.47,iron);
  // Folded aluminium panels at the end of the glazed foyer.
  const a=[-53.85,30.4,0], b=[-53.85,30.4,21.94];
  const c=[-23,30.4,21.94], d=[-34,30.4,4.21], e=[-53.85,30.4,5.67];
  m.quad(b,c,d,e,white);
  m.triangle(a,e,d,slate);
  m.quad(b,e,[-53.85,0,3.67],[-53.85,0,21.9],silver);
  if (m.detail) {
    m.box(15,30,4.56,36,7,0.48,iron);
    for (const x of [0,10,20,30]) m.box(x,32.9,-2,0.41,0.41,6.55,silver);
    for (let x=-40;x<47;x+=8) m.face(-2,-30).panel(x,1.39,1.53,16.65,glass);
  }
}

export function library(m) {
  const ashlar=0xceccc3;
  m.block(-2,14,78,25,13.6,ashlar,STONE);
  m.block(12,-8,43,24,13.8,ashlar,STONE);
  m.block(-25,-12,28,24,11.8,0x9a9892,STONE);
  if (m.detail) {
    m.face(-2,-24).panel(-25,0,26,8.52,glass,0.16,GRID);
    m.box(-25,-24,4.16,29,3.38,0.47,slate);
    m.face(-1,-39).panel(-12,1.45,21.15,7.07,glass,0.15,GRID);
    m.box(-25,-11,11.8,17,13,1.07,slate);
  }
  for (const [x,y] of [[-35,19],[-17,19],[10,19],[29,19],[34,1],[22,-11],[5,-18]]) {
    m.drum(x,y,-5,9,9,19.7,8,0x66828c,GRID);
    m.drum(x,y,14.7,9.5,4.64,4.31,8,silver,TILE);
    m.drum(x,y,19.01,4.52,3.05,1.48,8,blue,GRID);
    if (!m.detail) continue;
    for (const z of [3.64,7.35,11.18,14.42]) m.drum(x,y,z,9.13,9.13,0.24,8,ashlar);
    for (const s of sides) m.box(x+6*s,y,-3,1.6,16.06,17.9,ashlar,STONE);
  }
}

export function theatre(m) {
  m.block(6,-4,33,30,13,ochre,STONE);
  m.block(10,-9,23,20.9,25.7,white);
  m.drum(-8,-1,-5,13,13,17.44,16,white);
  m.drum(-8,-1,12.44,13.6,3.8,4.48,16,slate,TILE);
  m.block(-17,-4,10,18,11.5,white);
  m.box(-17,-4,11.5,11,19,0.48,concrete);
  if (!m.detail) return;
  for (const z of [4.85,10.12]) m.drum(-8,-1,z,13.24,13.24,0.35,16,ochre);
  for (let i=-3;i<=3;i++) {
    m.face(-1,-22).lancet(-4+2.46*i,0,1.61,4.23,ochre,false);
    m.face(-1,-22).panel(-4+2.46*i,6.12,1.22,3.31,glass);
  }
  for (let x=0;x<22;x+=5) m.box(x,-19.53,-3,0.63,0.56,29,ochre);
}

export function museum(m) {
  m.block(-5,8,62,15,13,white,STONE);
  m.roof(-5,8,13,63,16,5,slate,white,7);
  m.block(27,0,11,43,12.2,white);
  m.block(-6,-19,59,6.6,5.4,glass);
  m.box(-6,-19,5.32,61,9,6.08,concrete);
  m.face(-2,-23.5).panel(-6,6.33,59,3.55,glass,0.1,GRID);
  if (!m.detail) return;
  windows(m.face(1,32.5),0,12,3.41,3,white);
  windows(m.face(-1,-36),8,4,3.24,3,white);
  for (let i=-34;i<=21;i+=5.5) m.box(i,-23,-4,0.61,0.69,9.36,concrete);
  for (const s of sides) windows(m.face(s*2,8+s*7.5),-5,17,3.46,3,white);
}

export function artMuseum(m) {
  m.block(8,-14,65,29,6.3,0x95887d,STONE);
  m.block(26,9,30,32,7.46,concrete,STONE);
  m.drum(-29,-6,-4,12,12,11.6,12,concrete);
  m.drum(-3,6,-4,9,9,7,24,blue,GRID);
  m.drum(-3,6,3,9,7.42,4.7,24,0x5d869c,GRID);
  m.drum(-3,6,7.7,7.42,4.28,2.24,24,0x7699af,GRID);
  m.drum(-3,6,9.94,4.28,2.88,0.67,24,silver);
  if (m.detail) {
    m.face(2,25).panel(26,1.4,24.8,3.8,glass,0.12,GRID);
    m.face(-2,-28.5).panel(9,4,59,1.32,glass,0.12,GRID);
    m.box(26,10,7.46,28,20,0.39,slate);
    for (const x of [-18,-6,6,18,30]) m.box(x,-14,6.3,6.2,11.4,0.69,silver);
  }
}

export function station(m) {
  m.block(21,2,44,16,8,concrete);
  m.block(-18,0,36,25,8.68,concrete);
  m.block(-8,-16,14,12,7,concrete);
  m.box(21,2,8,45,17,0.54,slate);
  m.box(21,10,3.89,16,8,0.58,iron);
  m.face(2,10).panel(21,0,39,7.1,0x42606b,0.11,GRID);
  if (m.detail) {
    m.face(2,14).clock(21,5.28,0.95);
    windows(m.face(2,12.5),-18,10,3.48,2,concrete);
    windows(m.face(-1,-36),0,7,3.2,2,concrete);
    m.face(1,43).panel(2,1.31,12,5.44,glass,0.1,GRID);
    m.box(-18,0,8.68,36.34,25.23,0.43,slate);
    for (const x of [14,28]) m.box(x,13,-2,0.42,0.42,5.93,slate);
    windows(m.face(-2,-6),21,12,3.31,2,concrete);
  }
}

export function atlantic(m) {
  m.block(0,4,102,25,10.58,concrete,GRID);
  m.block(10,-14,83,17,35.6,0x435363,GRID);
  m.block(-37,-1,26,16,27.48,slate,GRID);
  for (let z=3;z<=36;z+=3.24) {
    m.box(10,-14,z,83.4,17.48,0.97,0x959d9e);
    if (z<27) m.box(-37,-1,z,26.37,16.44,0.94,concrete);
  }
  m.box(1,-14,36.4,41,9,2.32,slate);
}

export function arena(m) {
  m.block(0,0,108,74,18,0x273039);
  if (m.detail) {
    m.box(-26,-38,0,5.8,3.4,19.7,iron);
    for (const s of sides) {
      m.face(s,54*s).panel(0,0.94,69,3.46,glass,0.13,GRID);
      m.face(s,54*s).panel(0,5.24,64.8,12,white,0.12,BOARDS);
    }
  }
  m.box(0,-35,3,110,7,13.6,iron);
  const arc = (x,i) => [x,38*Math.sin(i),18+8*Math.cos(i)];
  for (let j=-8;j<8;j++) {
    const a=j*Math.PI/16, b=(j+1)*Math.PI/16;
    m.quad(arc(-54,a),arc(54,a),arc(54,b),arc(-54,b),white);
    for (const x of [-54,54]) m.triangle([x,0,18],arc(x,a),arc(x,b),silver);
  }
  if (m.detail) {
    m.face(-2,-38.5).panel(0,3.25,64,10,glass,0.1,GRID);
    for (let i=-50;i<=50;i+=10) m.box(i,-38.61,-2,0.42,0.6,19,slate);
  }
}

export function valand(m) {
  const cream=0xe8d5ab;
  m.block(-1,0,9,8.46,9.8,cream,STONE);
  m.roof(-1,0,9.8,9.6,9,3.62,slate,cream,3);
  m.block(3.48,3.48,4.2,4.2,14.26,cream,STONE);
  m.drum(3.48,3.48,14.26,2.77,2.77,0.26,8,iron);
  m.drum(3.48,3.48,14.52,2.13,2.13,2.61,8,cream);
  m.drum(3.48,3.48,17.13,2.39,0,2.7,8,slate,TILE);
  m.finial(3.48,3.48,19.83,1.31);
  if (!m.detail) return;
  for (const s of sides) {
    for (const x of [-3.9,-1.39,1.05]) {
      if (s===1 && x>0) continue;
      for (const z of [0.64,4.78]) m.face(s*2,s*4.23).lancet(x,z,1.56,3.57,concrete,false);
    }
    m.face(s,3.48+s*2.13).panel(3.48,15.13,0.91,1.42,glass);
    m.face(2*s,3.48+s*2.13).panel(3.48,15.13,0.91,1.42,glass);
  }
}

export function ullandhaug(m) {
  m.block(0,0,17.4,17.4,5.5,concrete);
  m.block(0,0,9,8.8,48,white,STONE);
  for (let i=0;i<11;i++) m.box(0,0,7+i*1.9,9.52,9.44,0.38,slate);
  for (let i=0;i<4;i++) {
    m.box(0,-5,28+i*5,10.94,4.25,0.47,concrete);
    for (const x of [-3.42,0,3.42]) {
      m.box(x,-6,28+i*5,0.27,0.27,2.54,iron);
      m.face(-2,-6).disk(x,30.4+i*5,x ? 1.35 : 1.61,white,0.25,16);
    }
  }
  for (let j=0;j<8;j++) m.box(0,0,48+j*2,1-j*0.11,1-j*0.11,2,j%2 ? white : 0xb52e22);
}

function windows(face,center,bays,step,floors,trim) {
  for (let i=0;i<bays;i++) for (let j=0;j<floors;j++) {
    const u=center+(i-(bays-1)/2)*step, z=1.1+j*3.65;
    face.panel(u,z,1.68,2.48,trim);
    face.panel(u,z+0.15,1.36,2.18,glass,0.1,GLASS);
    face.panel(u,z+0.15,0.085,2.18,trim,0.15);
    face.panel(u,z+1.56,1.36,0.095,trim,0.15);
  }
}

export function estate(m,school) {
  const w=school ? 46 : 29, d=school ? 14 : 16, h=school ? 7.45 : 8.56;
  const paint=school ? white : 0xbb4224;
  m.block(0,0,w,d,h,paint,school ? BOARDS : STONE);
  m.roof(0,0,h,w+0.66,d+0.66,5.7,slate,paint,school ? 2 : 5.48);
  m.box(0,0,-3,w+0.27,d+0.27,school ? 6.35 : 3.49,0x726c62,STONE);
  for (const s of sides) {
    m.box(w*0.24*s,0,h,1.15,1.28,7.32,school ? slate : white);
    if (!m.detail) continue;
    const face=m.face(2*s,s*d/2);
    windows(m.face(s,w/2*s),0,4,3.1,2,white);
    windows(face,0,school ? 15 : 9,3.03,2,white);
    const z=school ? 3.37 : 0.47;
    face.panel(0,z,1.85,3.32,0x46392b,0.22);
    m.triangle([-3,s*(d/2+0.39),h],[0,s*(d/2+0.39),h+2.14],[3,s*(d/2+0.39),h],white);
    m.box(0,s*d/2,h-0.17,6.54,0.97,0.34,white);
    if (school) for (let i=0;i<13;i++) m.box(0,s*(d/2+0.68+i*0.3),-2,4.1,0.32,5.36-i*0.25,concrete);
  }
}

export function breidablikk(m) {
  const timber=0x693626;
  m.block(0,0,19,16,7.66,ochre,BOARDS);
  m.roof(0,0,7.66,21.5,18,5.67,slate,ochre,3);
  for (const s of sides) {
    m.drum(6*s,-6,-3,3.53,3.53,11.88,8,ochre,BOARDS);
    m.drum(6*s,-6,8.88,3.96,0,4.4,8,slate,TILE);
    m.finial(6*s,-6,13.28,0.96);
    if (!m.detail) continue;
    windows(m.face(-2,-9.53),6*s,2,1.84,2,timber);
    for (const z of [0.61,4.17,8.15]) m.drum(6*s,-6,z,3.67,3.67,0.26,8,timber);
  }
  if (m.detail) {
    windows(m.face(2,8),0,6,3,2,timber);
    for (const s of sides) windows(m.face(s,9.5*s),2,3,3,2,timber);
    m.face(-2,-8).panel(0,0,2.61,3.64,timber);
    m.box(0,-8,3.61,5.4,2.41,0.53,timber);
    for (const s of sides) m.box(2.4*s,-8.89,-1,0.28,0.28,4.61,timber);
  }
}

export function maritime(m) {
  for (const s of sides) {
    const x=5.24*s, w=10.35, h=s<0 ? 8.41 : 9.27;
    m.block(x,0,w,15,h,white,BOARDS);
    for (const t of sides) {
      m.triangle([x-w/2,t*7.5,h],[x+w/2,t*7.5,h],[x,t*7.5,h+5],white,BOARDS);
      m.quad([x+t*w/2,-7.5,h],[x+t*w/2,7.5,h],[x,7.5,h+5],[x,-7.5,h+5],slate,TILE);
      if (!m.detail) continue;
      const face=m.face(t*2,t*7.5);
      windows(face,x,3,3.11,2,white);
      face.panel(x,0,2.07,h+1.62,glass,0.19,GRID);
      m.box(x,t*7.84,h+1.58,2.53,1.56,0.32,white);
    }
  }
}
