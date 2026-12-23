import { BRICK, GRID, TILE, BOARDS, glass, iron, slate, white, sides } from './geometry.js';
import { windows } from './algard-town.js';

const zinc=0x707d84, concrete=0xb8b5ad, brown=0x945e41;

export function canal(m) {
  // Kanalhuset has a public roof terrace between its two residential blocks.
  m.block(0,0,88,18,7.94,slate,BRICK);
  for (const s of sides) {
    const x=23.5*s;
    m.box(x,0,7.94,34.7,14.59,10.44,slate,BRICK);
    m.box(x-2*s,0,18.38,30.68,13.9,3.34,slate,BRICK);
    m.box(x,0,21.72,17.65,4.02,1.11,iron);
    for (const z of [0.47,4.34]) m.face(2*s,9*s).panel(0,z,85,2.7,glass,0.12,GRID);
    for (const t of sides) {
      for (let j=0;j<4;j++) {
        const z=8.08+j*3.43;
        const v=t*(j===3 ? 6.95 : 7.295);
        const center=x-(j===3 ? s*2 : 0);
        if (m.detail) {
          windows(m.face(2*t,v),center,7,4.14,z+0.29,2.7,2.58,iron,0);
          windows(m.face(t,center+t*(j===3 ? 15.34 : 17.35)),0,3,4.48,z+0.39,1.62,2.4,iron,0);
        }
        for (const offset of [-10.8,-2.1,6.6]) {
          if (!m.detail && j%2) continue;
          m.box(center+offset,v+t*1.03,z,5.24,2.14,0.19,brown);
          m.face(t*2,v+t*2.1).panel(center+offset,z+0.19,5.21,0.96,brown,0.1,BOARDS);
        }
      }
    }
  }
}

export function shelter(m,site) {
  const w=site.length/2, d=site.width/2;
  m.block(0,0,2*w,2*d,0.28,concrete);
  m.box(0,0,0.28,2*w,2*d,0.08,0xb85429);
  m.box(0,0,3.4,2*w+0.54,2*d+0.48,0.39,0xd2b48a);
  for (const s of sides) {
    const x=s*(w-0.41), y=d-0.32;
    m.quad([x,-y,0.37],[x,y,0.37],[x,y,3.4],[x,-y,3.4],0x638088,GRID);
    m.box(0,s*(y-0.58),0.36,w+0.6,0.47,0.43,brown);
    // Laminated timber V braces hold the canopy clear of the platform.
    for (const t of sides) {
      const a=s*w*0.44, b=a+t*w*0.44;
      m.quad([a-0.12,-y,0.37],[a+0.12,-y,0.37],[b+0.12,-y,3.4],[b-0.12,-y,3.4],0xc99964);
    }
  }
}

export function baptist(m) {
  m.block(-3,0,21.6,21.7,6.18,white,BOARDS);
  m.roof(-3,0,6.18,22.3,22.35,7.29,slate,white);
  m.block(10,-0.4,6.95,22.42,4,concrete);
  m.block(6.6,10.62,14.18,4.34,4.73,glass,GRID);
  m.box(-3,-10.94,3.58,10.1,2.72,0.3,slate);
  m.face(-2,-10.85).panel(-3,0,6.25,3.52,glass,0.12,GRID);
  m.face(-1,-14.15).panel(0,6.22,0.42,4.64,brown,0.08);
  m.face(-1,-14.15).panel(0,9.14,2.87,0.48,brown,0.09);
  if (m.detail) for (const s of sides) windows(m.face(2*s,10.85*s),-3,7,2.94,3.94,1.92,1.68,zinc,0);
}

export function mission(m) {
  m.block(-2.56,2.44,27.64,15.68,6.69,0xb5896e,BRICK);
  m.roof(-2.56,2.44,6.69,28.6,16.51,4.67,slate,white,4.61);
  m.block(1,-7.1,23,6.4,4.84,white);
  m.roof(1,-7.1,4.84,23.7,7,2.48,slate,white,3);
  m.block(13.8,3,5.33,11,4.21,glass,GRID);
  m.face(-2,-10.3).panel(1,0,4.44,3.27,glass,0.1,GRID);
  if (m.detail) {
    windows(m.face(2,10.28),-2.56,8,3.3,1.41,2.1,3.58,white,0);
    for (const s of sides) windows(m.face(-2,-10.3),1+s*7,3,2.86,1,1.64,2,white,0);
  }
}

export function petrolStation(m) {
  m.block(0,0,30.7,19,4.6,concrete);
  m.box(0,0,4.59,31.2,19.51,0.52,iron);
  m.face(-1,-15.35).panel(0,0,17.8,3.31,glass,0.1,GRID);
  m.box(-26.7,0.55,5.61,22.3,15.96,0.78,0xbc3024);
  m.box(-26.7,0.55,5.48,22.52,16.12,0.19,0xf19428);
  for (const x of [-33,-26.7,-20.4]) {
    m.box(x,0.55,-2,0.63,0.63,7.5,white);
    m.block(x,0.55,1.22,5.31,0.18,zinc);
    for (const y of [-1.29,2.27]) m.box(x,y,0.18,0.96,0.83,1.83,iron);
  }
}

export function restaurant(m) {
  m.block(-1.2,0,21,13.8,3.62,iron,BOARDS);
  m.roof(-1.2,0,3.62,22.1,14.88,3.77,slate,iron);
  m.block(9.78,0,4.09,11.5,3.44,iron);
  m.face(-2,-6.9).panel(-1.2,0.36,19.9,2.76,0x46575d,0.14,GRID);
  m.face(-1,-11.7).panel(0,0.36,11,2.76,glass,0.08,GRID);
  m.triangle([-3.85,-8.16,3.21],[2.85,-8.16,3.21],[-0.5,-8.16,5.12],iron);
  for (const s of sides) {
    const x=-0.5+3.35*s;
    m.quad([x,-8.2,3.21],[x,-4,3.21],[-0.5,-4,5.12],[-0.5,-8.2,5.12],slate,TILE);
    m.box(x,-8,-1,0.25,0.25,4.23,brown);
    windows(m.face(s,-1.2+11.05*s),0,3,1.74,4.11,1.32,1.59,white,0);
  }
}

export function grocery(m) {
  m.block(-2,0,50.6,23.64,6.44,concrete);
  m.box(-2,0,6.42,51.4,24.1,0.48,zinc);
  m.block(25,0,5.26,7.8,5.16,slate,GRID);
  m.face(-2,-11.82).panel(-1.5,0.45,44,3.16,glass,0.08,GRID);
  m.box(-2,-12,4.09,51,2.58,0.72,0x214575);
  m.box(15,-12,4.79,10,1.31,1.53,0x28518b);
}

export function shops(m) {
  m.block(-7,-1.46,133,40.3,10.5,zinc);
  m.block(66,4.4,15,18.34,9.88,slate);
  m.box(-7,-1.46,10.5,133.57,40.87,0.5,concrete);
  for (const s of sides) {
    m.face(2*s,-1.46+s*20.15).panel(-7,0,127,5.1,glass,0.08,GRID);
    for (const [x,paint] of [[-50,0x2a6692],[0,iron],[42,0xbd3424]]) {
      m.box(x,-1.46+20.4*s,5.3,32,3,1.1,paint);
      if (m.detail) for (const t of sides) m.box(x+t*14,-1.46+21.5*s,-1,0.49,0.49,6.31,zinc);
    }
  }
  if (m.detail) for (let x=-63;x<=55;x+=16) m.box(x,0,11,6.7,10.34,0.89,zinc);
}
