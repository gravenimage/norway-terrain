// Local metres, Z up. One non-indexed mesh per site, including its trim.
// Surfaces are encoded in the fourth byte of the colour attribute.
export const STONE = 1, TILE = 2, GLASS = 3, BOARDS = 4, GRID = 5, BRICK = 6, SASH = 7;
export const slate = 0x39434d, copper = 0x69a498, gold = 0xe3b351;
export const white = 0xf4f1e7, glass = 0x203643, iron = 0x232930;
export const sides = [-1, 1];

export class Masonry {
  constructor(detail) {
    this.detail = detail;
    this.positions = [];
    this.paint = [];
  }

  triangle(a, b, c, color, finish = 0) {
    this.positions.push(...a, ...b, ...c);
    for (let i = 0; i < 3; i++) this.paint.push(color >> 16, (color >> 8) & 255, color & 255, finish);
  }

  quad(a, b, c, d, color, finish) {
    this.triangle(a,b,c,color,finish);
    this.triangle(c,d,a,color,finish);
  }

  box(x,y,z,w,d,h,color,finish) {
    const a = x-w/2, b = x+w/2, c = y-d/2, e = y+d/2, t = z+h;
    this.quad([a,c,t],[b,c,t],[b,e,t],[a,e,t],color,finish);
    this.quad([a,c,z],[b,c,z],[b,e,z],[a,e,z],color,finish);
    for (const u of [a,b]) this.quad([u,c,z],[u,e,z],[u,e,t],[u,c,t],color,finish);
    for (const v of [c,e]) this.quad([a,v,z],[b,v,z],[b,v,t],[a,v,t],color,finish);
  }

  // The plinth extends into the slope to meet the draped terrain.
  block(x,y,w,d,h,color,finish) {
    this.box(x,y,-6,w,d,h+6,color,finish);
  }

  roof(x,y,z,w,d,rise,color,endWall,hip = 0,finish = TILE) {
    const a = x-w/2, b = x+w/2;
    const left = [a+hip,y,z+rise], right = [b-hip,y,z+rise];
    for (const s of sides) {
      const v = y+s*d/2;
      this.quad([a,v,z],[b,v,z],right,left,color,finish);
      const u = s < 0 ? a : b;
      this.triangle([u,y-d/2,z],[u,y+d/2,z],s < 0 ? left : right,
        hip ? color : endWall, hip ? finish : STONE);
    }
  }

  // Radii are measured to the flat faces, so four sides make an aligned square.
  drum(x,y,z,r,top,h,n,color,finish) {
    const step = 2*Math.PI/n, scale = 1/Math.cos(step/2);
    const point = (i,r,z) => [x+r*scale*Math.cos((i+0.5)*step),y+r*scale*Math.sin((i+0.5)*step),z];
    for (let i=0; i<n; i++) {
      const a=point(i,r,z), b=point(i+1,r,z), c=point(i+1,top,z+h), d=point(i,top,z+h);
      this.triangle(a,b,c,color,finish);
      if (top) {
        this.triangle(c,d,a,color,finish);
        this.triangle([x,y,z+h],d,c,color);
      }
    }
  }

  finial(x,y,z,h,church = false) {
    this.box(x,y,z,0.095,0.095,h,iron);
    this.drum(x,y,z+0.12,0.17,0.1,0.22,8,gold);
    if (church) this.box(x,y,z+h*0.68,0.12,h*0.48,0.09,gold);
  }

  // A facade uses horizontal and vertical coordinates on a signed X or Y face.
  face(axis, plane, angle = 0) {
    const c=Math.cos(angle), s=Math.sin(angle);
    const point = (u,z,depth) => {
      const d=plane+Math.sign(axis)*depth;
      return Math.abs(axis) === 1 ? [c*d-s*u,s*d+c*u,z] : [u,d,z];
    };
    const panel = (u,z,w,h,color,depth=0.05,finish=0) => {
      const a=u-w/2, b=u+w/2;
      this.quad(point(a,z,depth),point(b,z,depth),point(b,z+h,depth),point(a,z+h,depth),color,finish);
    };
    const arch = (u,z,w,h,color,depth,pointed=true,finish=0) => {
      const r=w/2, spring=z+h-(pointed ? w*0.86 : r);
      panel(u,z,w,spring-z,color,depth,finish);
      for (const s of sides) {
        let prev=point(u+s*r,spring,depth);
        for (let i=1; i<=6; i++) {
          const angle=i*Math.PI/(pointed ? 18 : 12);
          const p=point(u+s*(r+(Math.cos(angle)-1)*(pointed ? w : r)),
            spring+Math.sin(angle)*(pointed ? w : r),depth);
          this.triangle(point(u,spring,depth),prev,p,color,finish);
          prev=p;
        }
      }
    };
    const disk = (u,z,r,color,depth,n=24) => {
      const edge = a => point(u+r*Math.cos(a),z+r*Math.sin(a),depth);
      for (let i=0;i<n;i++) this.triangle(point(u,z,depth),edge(i*2*Math.PI/n),edge((i+1)*2*Math.PI/n),color);
    };
    const clock = (u,z,r) => {
      disk(u,z,r,iron,0.12);
      disk(u,z,r*0.84,white,0.16);
      for (let i=0;i<12;i++) {
        const a=i*Math.PI/6;
        disk(u+r*0.69*Math.cos(a),z+r*0.69*Math.sin(a),r*0.071,iron,0.19,5);
      }
      for (const a of [0.55,2.6]) this.triangle(point(u-r*0.11,z-0.08,0.22),
        point(u+r*0.11,z-0.08,0.22),point(u+r*0.72*Math.cos(a),z+r*0.72*Math.sin(a),0.22),iron);
    };
    const lancet = (u,z,w,h,trim,pointed=true) => {
      arch(u,z,w,h,trim,0.06,pointed);
      arch(u,z+0.15,w-0.32,h-0.4,glass,0.11,pointed,GLASS);
      panel(u,z-0.08,w+0.25,0.14,trim,0.16);
    };
    return { panel, arch, disk, clock, lancet };
  }

  geometry(THREE) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position',new THREE.Float32BufferAttribute(this.positions,3));
    g.setAttribute('paint',new THREE.Uint8BufferAttribute(this.paint,4,true));
    return g;
  }
}
