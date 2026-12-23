import { makeBudget, yieldToBrowser } from '../core/yield.js';

// One seamless RGBA mask for the whole landscape. Generate the brushwork once,
// then let hardware mipmaps average it as it recedes into the distance.
const SIZE = 256;
const pixel = (x, y) => 4 * ((y & (SIZE-1)) * SIZE + (x & (SIZE-1)));
const smooth = t => t*t*(3-2*t);

export async function createGroundPattern(THREE) {
  const budget = makeBudget(4);
  async function pause() {
    await yieldToBrowser();
    budget.reset();
  }
  const data = new Uint8ClampedArray(SIZE*SIZE*4);
  let seed = 9147;
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  }

  // Independent washes for grass growth and moisture. Interpolate across
  // the wrapped edge so no boundary is visible at any magnification.
  async function wash(channel, n, weight) {
    const grid = Float32Array.from({length:n*n}, () => (random()-0.5)*weight);
    for (let y=0; y<SIZE; y++) {
      if (budget.exceeded()) await pause();
      const v = y*n/SIZE, j = Math.floor(v), b = smooth(v-j);
      const row = j*n, next = ((j+1)%n)*n;
      for (let x=0; x<SIZE; x++) {
        const u = x*n/SIZE, i = Math.floor(u), a = smooth(u-i), k = (i+1)%n;
        const top = grid[row+i]*(1-a) + grid[row+k]*a;
        const bottom = grid[next+i]*(1-a) + grid[next+k]*a;
        data[pixel(x,y)+channel] += top*(1-b) + bottom*b;
      }
    }
  }
  data.fill(128);
  for (const channel of [0,1]) {
    await wash(channel, 8, 176);
    await wash(channel, 19, 80);
    await wash(channel, 46, 45);
    await wash(channel, 112, 24);
  }

  // Tapered strokes, in little groups with dark roots and pale tips.
  for (let i=0; i<1600; i++) {
    if ((i & 63) === 0 && budget.exceeded()) await pause();
    const x = SIZE*random(), y = SIZE*random();
    const lean = random()*1.7-0.85;
    const length = 2+random()*5;
    for (let j=-1; j<=1; j++) {
      const h = length*(0.65+random()*0.55);
      for (let k=0; k<h; k++) {
        const dx = Math.floor(x+j+(lean+j*0.32)*k);
        const idx = pixel(dx,Math.floor(y+k))+2;
        data[idx] = k < h*0.35 ? 40 : 228;
      }
    }
  }

  // Irregular grazing parcels. The shader bends their edges with contours
  // and only brings them out on the gentlest lowland slopes.
  const n = 8;
  const sites = Array.from({length:n*n}, () => ({
    x: 0.2+random()*0.6, y: 0.2+random()*0.6, paint: 48+random()*196,
  }));
  for (let y=0; y<SIZE; y++) {
    if (budget.exceeded()) await pause();
    for (let x=0; x<SIZE; x++) {
      const u=x*n/SIZE, v=y*n/SIZE;
      let best=Infinity, second=Infinity, paint=0;
      for (let j=Math.floor(v)-1; j<=Math.floor(v)+1; j++) {
        for (let i=Math.floor(u)-1; i<=Math.floor(u)+1; i++) {
          const site=sites[((j+n)%n)*n+(i+n)%n];
          const dx=u-i-site.x, dy=v-j-site.y;
          const d=dx*dx+dy*dy;
          if (d < best) { second=best; best=d; paint=site.paint; }
          else if (d < second) second=d;
        }
      }
      data[pixel(x,y)+3] = second-best < 0.025 ? paint*0.45 : paint;
    }
  }
  const texture = new THREE.DataTexture(new Uint8Array(data.buffer), SIZE, SIZE);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}
