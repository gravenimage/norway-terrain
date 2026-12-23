import { BRICK, SASH, GRID, BOARDS, STONE, slate, white, glass, iron, sides } from './geometry.js';

const ash=0xc6c5bc, clay=0xae5636, brick=0xad6046, blue=0x476373, zinc=0x68747a;

// Keep trim in the same geometry as the building. Dimensions are local metres.
export function windows(face,center,n,spacing,z,w,h,trim=white,pane=SASH) {
  for (let i=0;i<n;i++) {
    const x=center+(i-(n-1)/2)*spacing;
    face.panel(x,z,w,h,trim);
    face.panel(x,z+0.11,w-0.22,h-0.22,glass,0.1,pane);
  }
}

export function railway(m) {
  const paint=0x94a09f;
  m.block(-7.3,0,15.58,6.19,3.64,paint,BOARDS);
  m.roof(-7.3,0,3.64,16,6.8,2.49,clay,paint);
  m.block(7.1,0,13.67,9.91,7.02,paint,BOARDS);
  m.roof(7.1,0,7.02,14.54,10.7,3.09,clay,paint,5);
  m.box(7.1,0,8.92,0.91,0.87,2.16,zinc);
  m.block(14.56,0,1.34,3.02,2.98,paint,BOARDS);
  m.roof(14.56,0,2.98,2,3.78,1.21,clay,paint,0.94);
  if (!m.detail) return;
  for (const s of sides) {
    m.box(7.1,4.97*s,6.67,13.98,0.33,0.35,white);
    for (const x of [0.27,13.94]) m.box(x,4.93*s,-1,0.25,0.25,8,white);
    for (const z of [1,4.25]) {
      windows(m.face(s,s*6.835+7.1),0,2,5.78,z,1.86,1.93,white,0);
      windows(m.face(s*2,s*4.955),7.1,3,4.84,z,1.91,1.93,white,0);
    }
    m.face(2*s,s*4.955).panel(7.1,3.28,2.64,0.55,white,0.13);
    windows(m.face(2*s,s*3.095),-7.3,3,4.8,1.12,1.21,1.33);
  }
  m.face(1,15.23).panel(0,0,1.45,2.63,glass,0.09,SASH);
}

export function engineShed(m) {
  const wall=0x996f5b;
  m.block(-5.2,5.02,28.24,6.19,5.86,wall,BRICK);
  m.roof(-5.2,5.02,5.86,28.73,6.54,1.88,zinc,wall);
  m.block(3.45,-3.6,31,5.3,4.24,0x88472d,BRICK);
  m.block(0,0,16.1,5.56,4.71,slate,GRID);
  m.box(-2,5.02,7.36,5.24,1.64,1.11,zinc);
  m.box(6,5.02,7.09,0.75,0.74,2.72,ash);
  if (!m.detail) return;
  for (let x=-18;x<=7;x+=4.11) {
    m.box(x,8.15,-1,0.37,0.33,6.77,wall,BRICK);
    m.face(2,8.115).lancet(x+1.94,1,1.84,3.56,0x764c38,false);
  }
  m.face(1,8.92).panel(5.02,0,3.58,4.31,glass,0.06,GRID);
  m.face(-1,-19.32).panel(5.02,0,4.7,5.02,0xb38a46,0.06,BOARDS);
  m.face(2,-0.95).panel(13.2,0.14,10.45,3.12,glass,0.09,GRID);
}

export function weavingMill(m) {
  // The northern extension is wider, with a slightly lower roof.
  for (const [x,y,l,w,h,bays] of [[7.7,-3.68,39.2,19.3,12.14,14],[-19.5,-2.8,15.6,21.06,11.62,6]]) {
    m.box(x,y,-17,l,w,h+17,brick,BRICK);
    m.box(x,y,-17,l+0.28,w+0.28,16.81,0x908678,STONE);
    m.roof(x,y,h,l+0.32,w+0.54,4.3,0x747770,brick);
    for (const s of sides) {
      const v=y+s*w/2;
      m.box(x,v,4.22,l,0.44,0.22,0x844a36);
      if (!m.detail) continue;
      for (let j=0;j<3;j++) windows(m.face(2*s,v),x,bays,l/bays,1+j*3.75,1.53,2.37,ash);
      for (let j=0;j<=bays;j+=2) m.box(x-l/2+j*l/bays,v,-1,0.52,0.51,h+1,brick,BRICK);
    }
  }
  m.block(6.35,9.4,5.3,6.85,9.75,brick,BRICK);
  m.roof(6.35,9.4,9.75,5.6,7.19,2.2,zinc,brick,2.55);
  for (const x of [-22,0,19]) m.box(x,-4,15.3,0.82,1.28,2.56,ash);
  if (!m.detail) return;
  for (const s of sides) {
    const end=m.face(s,s*27.3);
    for (const z of [1,4.86,8.57]) windows(end,-3.37,8,2.23,z,1.34,2.34,ash);
    windows(m.face(s,s*27.46),-3.37,5,2.15,12.34,1.34,1.45,ash);
  }
  m.face(2,12.825).panel(6.35,0,3.2,3.15,glass,0.12,GRID);
}

export function townHall(m) {
  const wood=0xeeeae0;
  m.block(0,-1,34.32,23.6,7.78,wood,BOARDS);
  for (const s of sides) {
    m.roof(0,-1+s*5.9,7.78,35.45,11.85,3.69,slate,wood,4.8);
    m.box(9*s,4.9,10.31,1.11,1.27,2.6,ash);
    if (!m.detail) continue;
    for (const z of [1.01,4.61]) {
      windows(m.face(s,s*17.16),-1,7,3.27,z,1.52,2.01,white);
      windows(m.face(2*s,-1+s*11.8),0,11,3.04,z,1.73,2.15,white);
    }
  }
  m.box(0,11.98,2.91,5.11,3.08,0.24,white);
  m.roof(0,11.98,3.15,5.11,3.08,1.12,slate,white,1.5);
  for (const x of [-2.12,2.12]) m.box(x,13.08,-1,0.24,0.24,4,white);
  m.face(2,10.8).panel(0,0,2.62,2.91,glass,0.14);
}

export function woolStore(m) {
  const granite=0x9e9a8b;
  m.block(0,0,43.2,22.9,7.4,granite,STONE);
  m.roof(0,0,7.4,44.16,23.89,4.48,slate,granite);
  if (!m.detail) return;
  for (const s of sides) {
    for (const z of [1.31,5.1]) {
      windows(m.face(s*2,s*11.45),0,10,4.09,z,1.31,1.54,iron);
      windows(m.face(s,s*21.6),0,5,4.1,z,1.31,1.54,iron);
    }
    m.face(2*s,11.45*s).panel(0,0,2.74,2.83,glass,0.12,GRID);
    m.face(2*s,11.45*s).panel(0,3.33,3.78,3.11,0x8d5b37,0.11,BOARDS);
  }
}

export function spinningMill(m) {
  m.block(-1,-2.33,105.6,30.04,13.92,0x99523b,BRICK);
  m.box(-1,-2.33,13.91,106.1,30.62,0.51,ash);
  m.block(-17,13,10.3,8.93,16.37,brick,BRICK);
  for (let i=0;i<5;i++) m.box(-41+i*20,-3,14.41,11.42,4.14,1.1,zinc);
  if (!m.detail) return;
  for (const s of sides) {
    for (let j=0;j<3;j++) {
      windows(m.face(2*s,-2.33+15.02*s),-1,23,4.51,1.3+j*4.26,3.56,2.61,ash);
      windows(m.face(s,-1+52.8*s),-2.33,6,4.46,1.3+j*4.26,3.56,2.61,ash);
    }
  }
}

export function outlet(m) {
  m.block(0,0,92,64.4,8.61,iron);
  m.box(0,0,8.6,92.55,64.84,0.53,zinc);
  m.block(0,32,14.31,3.69,12.24,0xd66035,BRICK);
  const front=m.face(2,33.845);
  front.disk(0,8.26,3.41,iron,0.1,32);
  front.panel(0,0,7,3.39,glass,0.12,GRID);
  m.face(2,32.2).panel(0,0,91,2.48,blue,0.1,GRID);
  m.block(48,22,6,17,7.6,brick,BRICK);
  if (!m.detail) return;
  for (let x=-42;x<43;x+=6) m.box(x,32.23,2.55,0.14,0.19,5.98,zinc);
  for (const x of [-29,-11,7,25]) for (const y of [-15,15]) m.box(x,y,9.1,9,4.37,1.12,ash);
}

export function amfi(m) {
  // Retail podium follows the diagonal edge of the square. Apartments sit
  // above the southern frontage, leaving the rest of the roof low.
  const plan=[[-66,-27],[-48,-55],[-23,-55],[3,-42],[72,-2],[72,58],[-46,58],[-68,45]];
  for (let i=0;i<plan.length;i++) {
    const [x,y]=plan[i], [u,v]=plan[(i+1)%plan.length];
    m.triangle([0,0,9.71],[x,y,9.71],[u,v,9.71],zinc);
    for (const [z,h,color,finish] of [[-6,6,ash],[0,3.54,blue,GRID],[3.54,2.27,white],[5.81,2.41,glass,GRID],[8.22,1.49,white]]) {
      m.quad([x,y,z],[u,v,z],[u,v,z+h],[x,y,z+h],color,finish);
    }
  }
  m.box(61.5,27,9.7,20.5,61,12.97,white);
  m.box(30.8,46.5,9.7,40.84,21.93,9.84,ash);
  for (let i=0;i<4;i++) {
    const z=10.1+i*3.18;
    m.face(1,71.75).panel(27,z,59.43,2.46,slate,0.12,GRID);
    for (const y of [3,16,39,51]) {
      m.box(72.85,y,z,2.78,9.81,0.23,iron);
      if (m.detail) m.face(1,74.24).panel(y,z+0.22,9.81,0.91,blue,0.06,GRID);
    }
    if (i<3) m.face(2,57.465).panel(30.8,z,39.6,2.43,slate,0.09,GRID);
  }
  if (!m.detail) return;
  m.box(71.5,35,8.42,10.28,40,1.22,white);
  for (const y of [17,29,41,53]) m.drum(75,y,-3,0.37,0.37,11.51,8,ash);
  for (const x of [-53,-25,3,31]) {
    m.box(x,-4,9.69,12.62,9.3,1.69,slate);
    m.box(x,21,9.69,8.53,14.1,1.21,ash);
  }
}
