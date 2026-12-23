import { BOARDS, BRICK, GRID, glass, iron, slate, white, sides } from './geometry.js';
import { windows } from './algard-town.js';

const mist=0xe1e2db, rail=0x82989d, sand=0xc29063, grey=0x919899;

function balcony(m,x,y,z,width,sign,color=rail) {
  m.box(x,y+sign,z,width,2.1,0.21,mist);
  m.face(2*sign,y+sign*2).panel(x,z+0.2,width,0.95,color,0.09,GRID);
  for (const s of sides) m.face(s,x+s*width/2).panel(y+sign,z+0.2,2,0.95,slate);
}

export function tower(m) {
  m.block(0,0,35.4,26.5,4.2,grey);
  m.box(0,5.56,4.17,32,12,24,slate);
  m.box(-4,-6.1,4.17,16,11.51,24.02,slate);
  m.box(-4,1,28.13,10,7,1.92,grey);
  m.box(0,5.56,28.18,35.02,15.94,0.39,iron);
  for (let i=0;i<8;i++) {
    const z=4.24+i*3;
    m.box(0,5.56,z,34.92,15.72,0.21,mist);
    if (!m.detail) continue;
    const front=m.face(2,11.56);
    front.panel(0,z+0.4,4,0.82,glass);
    for (const x of [-10,10]) {
      front.panel(x,z+0.09,11.8,2.63,rail,0.07,GRID);
      balcony(m,x,11.56,z+0.03,12,1);
    }
    windows(m.face(-2,-11.855),-4,4,3.56,z+0.41,2.62,1.89,mist,0);
    for (const s of sides) m.face(s,16*s).panel(5.56,z+0.29,10.7,2.23,glass,0.09,GRID);
  }
}

export function care(m) {
  m.block(-5,13,79,17,10.86,sand,BRICK);
  m.block(33,-4.1,26,47.62,10.18,sand,BRICK);
  m.block(1,24,15,9.15,11.57,sand,BRICK);
  m.block(-35,24,17,9.14,11.6,sand,BRICK);
  m.block(45,14.5,12.55,12,8.8,grey);
  m.box(-5,13,10.86,79.57,17.5,0.47,slate);
  m.face(2,21.5).panel(-14,0,24.18,3.24,glass,0.08,GRID);
  if (!m.detail) return;
  for (let i=0;i<3;i++) {
    const z=0.48+i*3.46;
    windows(m.face(1,46),-5,11,3.89,z,1.7,2.36,slate,0);
    windows(m.face(-2,4.5),-14,15,4.12,z,1.77,2.53,slate,0);
    for (const x of [-35,1]) windows(m.face(2,28.57),x,3,4.6,z,1.92,2.52,slate,0);
    for (const x of [-17,18]) {
      m.face(2,21.5).panel(x,z,14.3,2.29,glass,0.14,GRID);
      if (i) balcony(m,x,21.5,z-0.37,14.91,1,grey);
    }
  }
}

export function riverside(m,site) {
  const {length:l,width:w,height:h}=site;
  const floors=Math.round(h/3.2);
  m.block(0,0,l,w-2.9,h,mist);
  m.box(0,0,h,l+0.36,w-2.38,0.28,slate);
  m.box(1.5,0,h+0.27,5.3,4.25,1.39,grey);
  m.block(-l/2+2,w/2-1.64,3.98,3.53,h+0.39,white);
  for (let i=0;i<floors;i++) {
    const z=0.35+i*h/floors;
    if (!m.detail) continue;
    for (const s of sides) {
      const y=s*(w-2.9)/2;
      windows(m.face(s*2,y),0,7,l/7,z+0.29,2.36,2.04,grey,0);
      windows(m.face(s,l/2*s),0,2,4.15,z+0.44,1.65,1.82,grey,0);
      if (i) balcony(m,s*(l/2-4),y,z,6.17,s,0x859f8e);
    }
  }
}

export function bruneset(m,site) {
  const count=site.length>60 ? 2 : 1;
  const sign=Math.sign(site.angle);
  for (let j=0;j<count;j++) {
    const x=count===2 ? (j-0.5)*36.5 : 0;
    const y=count===2 ? 0 : -sign*2;
    m.block(x,y,32,14.33,12.6,white);
    m.block(x,y-sign*7.07,6.05,5.3,13.74,grey);
    m.box(x,y,12.59,32.28,14.8,0.35,slate);
    if (!m.detail) continue;
    for (let i=0;i<4;i++) {
      const z=i*3.14+0.22;
      for (const s of sides) {
        const v=y+s*7.165;
        windows(m.face(s*2,v),x,8,3.79,z+0.56,2,1.74,grey,0);
        windows(m.face(s,x+16*s),y,3,4,z+0.54,1.52,1.82,grey,0);
        if (i) balcony(m,x+s*9.9,y+sign*7.165,z,10.8,sign);
      }
    }
  }
  if (count===2) m.block(0,0,5.1,10,11.86,slate,GRID);
}

// The school and the former municipal offices share the slope above the mill.
export function schoolyard(m) {
  m.block(-11,13,106,14,6.51,white);
  m.roof(-11,13,6.51,106.8,14.8,4.44,slate,white);
  m.block(-10,-5,20,32.52,6.53,mist);
  m.block(51,12,22.4,12.4,5.7,white);
  m.roof(51,12,5.7,23,13,3.61,slate,white);
  for (const x of [-40,17,-10]) {
    const y=x===-10 ? -21.3 : 3.31;
    m.block(x,y+5,14.4,10.1,7.49,white);
    m.triangle([x-7.2,y,7.49],[x+7.2,y,7.49],[x,y,11.68],white);
    for (const s of sides) {
      m.quad([x,y,11.68],[x,y+12,11.68],[x+s*7.46,y+12,7.46],[x+s*7.46,y,7.46],slate);
    }
    if (m.detail) {
      windows(m.face(-2,y-0.05),x,4,3.23,3.61,1.94,1.91,slate,0);
      m.face(-2,y-0.05).panel(x,0,4.8,3.13,glass,0.1,GRID);
      m.box(x,y,3.07,6.4,3.18,0.31,slate);
    }
  }
  if (!m.detail) return;
  for (const z of [0.83,3.93]) {
    for (const y of [6,20]) windows(m.face(y===6 ? -2 : 2,y),-11,26,4,z,2.84,1.95,grey,0);
    windows(m.face(-1,-20),-5,7,4.22,z,2.81,1.81,grey,0);
  }
}

export function offices(m) {
  m.block(0,-5.92,72,14.52,8.82,0xe1d7bd,BRICK);
  m.roof(0,-5.92,8.82,73,15.43,3.15,slate,mist,6);
  m.block(-4,7,8.21,14.29,9.4,mist);
  m.face(2,14.145).panel(-4,0,6,7.94,glass,0.12,GRID);
  m.box(-4,14,3.52,9.31,4.25,0.4,iron);
  if (!m.detail) return;
  for (const s of sides) for (const z of [1.16,5.32]) {
    windows(m.face(2*s,-5.92+s*7.26),0,20,3.5,z,2.04,2.18,white,0);
    windows(m.face(s,36*s),-5.92,4,3.34,z,1.75,2.18,white,0);
  }
}

export function solas(m) {
  const red=0x995a42;
  m.block(-34,0,31,61,8.91,red,BRICK);
  m.block(-18,-5,23,12,5.27,glass,GRID);
  m.block(19,-5,60,30,9.28,red,BRICK);
  m.box(19,-5,9.28,60.5,30.44,0.38,slate);
  m.box(-34,0,8.91,31.7,61.38,0.36,slate);
  m.block(3,12,18.16,6.8,4.86,0x506971,GRID);
  if (!m.detail) return;
  for (const z of [1.19,5.41]) {
    m.face(2,10).panel(19,z,57.71,2.54,glass,0.09,GRID);
    windows(m.face(-2,-20),19,14,4,z,2.98,2.49,iron,0);
    for (const s of sides) windows(m.face(s,-34+15.5*s),0,14,4.1,z,2.56,2.42,iron,0);
  }
  m.box(11,12,4.5,43,5.23,0.56,red);
  for (let i=0;i<6;i++) m.box(-9+i*8,13.76,-2,0.32,0.32,6.51,grey);
}

export function secondary(m) {
  m.box(-6,-9,-16,71,44,24.44,0xa86948,BRICK);
  m.block(-5,22,39.2,18.5,8.02,mist);
  m.block(32,2,16,19,11,grey);
  m.box(-6,-9,8.43,71.5,44.6,0.36,slate);
  m.box(-7,-5,8.79,45,8,2.09,grey);
  m.face(-2,-31).panel(-6,0,15,7.83,glass,0.13,GRID);
  if (!m.detail) return;
  for (const z of [1,5]) {
    for (const x of [-26,14]) windows(m.face(-2,-31),x,6,3.87,z,3,2.21,white,0);
    windows(m.face(2,31.25),-5,9,4.06,z,2.86,2.1,white,0);
    windows(m.face(-1,-41.5),-9,10,4.09,z,2.87,2.1,white,0);
  }
}
