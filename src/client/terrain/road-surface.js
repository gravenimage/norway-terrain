/** Indexed, tile-local triangles shared by rendering, placement and Road Trip. */
const CELLS = 96;
export const WATER = 32;
const cell = (p, size) => Math.max(0, Math.min(CELLS-1, Math.floor(p*CELLS/size)));

export function parseSurface(buffer, size) {
  const header = new DataView(buffer);
  const n = header.getUint32(4,true), m = header.getUint32(8,true);
  if (header.getUint32(0,false) !== 0x52445431 || !n || !m ||
      buffer.byteLength !== 12 + 12*n + 13*m) throw new Error('Invalid road terrain tile');
  const xyz = new Float32Array(buffer,12,3*n);
  const indices = new Uint32Array(buffer,12+12*n,3*m);
  const kinds = new Uint8Array(buffer,12+12*n+12*m,m);
  // Two passes give compact contiguous triangle lists without per-face objects.
  const starts = new Uint32Array(CELLS*CELLS+1);
  // Every ground triangle contributes its lowest vertex to its entire
  // bounding box. This underestimates ridge heights, never raises them.
  const floorZ = new Float32Array(CELLS*CELLS).fill(Infinity);
  let refs;
  for (let pass = 0; pass < 2; pass++) {
    const cursor = pass ? starts.slice() : null;
    for (let i=0; i<m; i++) {
      const a=3*indices[3*i], b=3*indices[3*i+1], c=3*indices[3*i+2];
      if (Math.max(a,b,c) >= xyz.length || kinds[i]>WATER) throw new Error('Bad road triangle');
      const x0=cell(Math.min(xyz[a],xyz[b],xyz[c]),size);
      const x1=cell(Math.max(xyz[a],xyz[b],xyz[c]),size);
      const y0=cell(Math.min(xyz[a+1],xyz[b+1],xyz[c+1]),size);
      const y1=cell(Math.max(xyz[a+1],xyz[b+1],xyz[c+1]),size);
      const low = Math.min(xyz[a+2], xyz[b+2], xyz[c+2]);
      for (let y=y0; y<=y1; y++) for (let x=x0; x<=x1; x++) {
        const id=y*CELLS+x;
        if (pass) refs[cursor[id]++] = i;
        else {
          starts[id+1]++;
          if ((kinds[i]&15)<=5 && low<floorZ[id]) floorZ[id]=low;
        }
      }
    }
    if (!pass) {
      for (let i=1; i<starts.length; i++) starts[i] += starts[i-1];
      if (starts.at(-1)>64*m) throw new Error('Oversized road index');
      refs = new Uint32Array(starts.at(-1));
    }
  }
  return { xyz, indices, kinds, starts, refs, floorZ, size };
}

export function sampleSurface(tile, x, y, driving=false) {
  const { xyz, indices, kinds, starts, refs, size } = tile;
  const id = cell(y,size)*CELLS + cell(x,size);
  let hit;
  for (let k=starts[id]; k<starts[id+1]; k++) {
    const i=refs[k], kind=kinds[i]&15;
    // Scenery stays on the ground under bridges and above tunnels.
    if (kind>5 && (!driving || !(kinds[i]&16))) continue;
    const a=3*indices[3*i], b=3*indices[3*i+1], c=3*indices[3*i+2];
    const dx=x-xyz[a], dy=y-xyz[a+1];
    const ux=xyz[b]-xyz[a], uy=xyz[b+1]-xyz[a+1];
    const vx=xyz[c]-xyz[a], vy=xyz[c+1]-xyz[a+1];
    const det=ux*vy-uy*vx;
    if (!det) continue;
    const u=(dx*vy-dy*vx)/det, v=(dy*ux-dx*uy)/det;
    if (u < -1e-6 || v < -1e-6 || u+v > 1.000001) continue;
    const z=xyz[a+2]*(1-u-v)+xyz[b+2]*u+xyz[c+2]*v;
    const surfaceKind = kinds[i]===WATER ? WATER : kind;
    if (!driving || kind>5) return { z, kind:surfaceKind };
    if (!hit || kind) hit={ z, kind:surfaceKind };
  }
  return hit;
}
