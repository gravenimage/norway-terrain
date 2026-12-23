import { GRID, slate, white, sides } from './geometry.js';

const silver=0x9cabb2;

// The pitch, not the attached shopping centre, defines the stadium axes.
export function stadium(m) {
  const seats=0x385474;
  m.block(-93,0,21,136,4.6,slate,GRID);
  m.block(-22,84,139,24,4.65,slate,GRID);
  m.block(0,0,116,76,0.25,0x538140);
  for (const s of sides) {
    m.block(0,56*s,123,9,16.8,slate,GRID);
    m.block(75*s,0,9,84,16.8,slate,GRID);
    m.quad([-61,38*s,0.28],[61,38*s,0.28],[61,52*s,14],[-61,52*s,14],seats);
    m.quad([58*s,-38,0.28],[58*s,38,0.28],[71*s,43,14],[71*s,-43,14],seats);
    m.box(0,s*50.75,17.25,122,22,0.84,white);
    m.box(70*s,0,17.25,22,84,0.84,white);
    for (const t of sides) {
      const corner=(r,i,z)=>[s*(61+r*Math.cos(i*Math.PI/16)),t*(42+r*Math.sin(i*Math.PI/16)),z];
      for (let i=0;i<8;i++) {
        m.triangle([s*61,t*42,18.09],corner(19.75,i,18.09),corner(19.75,i+1,18.09),white);
        m.quad(corner(18,i,-5),corner(18,i+1,-5),corner(18,i+1,17.28),corner(18,i,17.28),slate,GRID);
      }
    }
    if (!m.detail) continue;
    m.box(0,34*s,0.26,105,0.22,0.03,white);
    m.box(s*52.5,0,0.26,0.22,68,0.03,white);
    m.box(s*36,0,0.26,0.22,40.3,0.03,white);
    for (const t of sides) m.box(s*44.25,20.15*t,0.26,16.5,0.22,0.03,white);
    for (let j=-5;j<=5;j++) {
      const x=j*11;
      m.box(x,60.6*s,-2,0.43,0.68,19.42,silver);
      m.box(x,50*s,18.09,0.17,20,0.13,silver);
      m.quad([x,38*s,0.39],[x+0.9,38*s,0.39],[x+0.9,52*s,14.11],[x,52*s,14.11],silver);
    }
  }
  if (m.detail) {
    m.box(0,0,0.26,0.22,68,0.03,white);
    m.drum(0,0,0.26,9.26,9.26,0.05,32,white);
    m.drum(0,0,0.31,9.04,9.04,0.04,32,0x538140);
  }
}
