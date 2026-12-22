/** Check all published terrain seams without holding the regional mesh in memory. */
import fs from 'node:fs';
import assert from 'node:assert/strict';
const folder=process.argv.includes('--water')?'lake-tiles':'road-tiles';
const {tiles,size}=JSON.parse(fs.readFileSync(folder+'/index.json'));
const pending=new Map();
let worst=0, tested=0, unmatched=0, triangles=0;

function compare(a,b) {
  for (const [k,z] of a) {
    let other=b.get(k);
    if (other===undefined) {
      // A constraint may end on the border in just one tile. Compare
      // against the actual interpolated height on the opposite side.
      unmatched++;
      const v=[...b.keys()].sort((x,y)=>x-y);
      const index=v.findIndex(t=>t>k);
      assert.ok(index>0);
      const lo=v[index-1],hi=v[index];
      other=b.get(lo)+(b.get(hi)-b.get(lo))*(k-lo)/(hi-lo);
    }
    worst=Math.max(worst,Math.abs(z-other));
    tested++;
  }
}

for (const key of tiles) {
  const [x,y]=key.split('_').map(Number);
  const b=fs.readFileSync(folder+'/'+key+'.bin');
  const n=b.readUInt32LE(4),m=b.readUInt32LE(8);
  assert.equal(b.length,12+12*n+13*m);
  const xyz=new Float32Array(b.buffer,b.byteOffset+12,3*n);
  const indices=new Uint32Array(b.buffer,b.byteOffset+12+12*n,3*m);
  const kinds=b.subarray(12+12*n+12*m);
  triangles+=m;
  const edges=[new Map(),new Map(),new Map(),new Map()];
  const ground=new Uint8Array(n);
  for (let i=0;i<m;i++) {
    const a=indices[3*i],c=indices[3*i+1],d=indices[3*i+2];
    if (Math.max(a,c,d)>=n) throw new Error('Invalid index in '+key);
    if ((kinds[i]&15)<=5) ground[a]=ground[c]=ground[d]=1;
  }
  for (let i=0;i<n;i++) {
    const u=xyz[3*i],v=xyz[3*i+1],z=xyz[3*i+2];
    if (!Number.isFinite(u+v+z)) throw new Error('Invalid coordinate in '+key);
    if (!ground[i]) continue;
    if (u===0) edges[0].set(v,z);
    if (v===0) edges[1].set(u,z);
    if (u===size) edges[2].set(v,z);
    if (v===size) edges[3].set(u,z);
  }
  const keys=[x+'v'+y,x+'h'+(y+1),(x+1)+'v'+y,x+'h'+y];
  for (const [i,id] of keys.entries()) {
    const other=pending.get(id);
    if (other) {
      compare(edges[i],other);
      compare(other,edges[i]);
      pending.delete(id);
    } else pending.set(id,edges[i]);
  }
}
console.log({tiles:tiles.length,triangles,tested,unmatched,worst});
assert.ok(tested>0 && worst<=.05,'terrain seams exceed 5 cm');
