/** Offline check of the actual rendered triangles, including tile crossings.
 * Run from the repository root after road_tiles.py --routes. */
import fs from 'node:fs';
import {parseSurface,sampleSurface} from '../src/client/terrain/road-surface.js';

const folder=process.argv.includes('--water')?'lake-tiles':'road-tiles';
const {size,level,tiles}=JSON.parse(fs.readFileSync(folder+'/index.json'));
const available=new Set(tiles);
const half=size*2**(level-1);
const cache=new Map();
const halfWidths=[6.5,5,4,3.25,2.75];
function sample(x,y) {
  const i=Math.floor((x+half)/size), j=Math.floor((half-y)/size);
  const key=i+'_'+j;
  if (!cache.has(key)) {
    if (!available.has(key)) throw new Error('Unpublished route tile '+key);
    const b=fs.readFileSync(folder+'/'+key+'.bin');
    if (cache.size>=4) cache.delete(cache.keys().next().value);
    cache.set(key,parseSurface(b.buffer.slice(b.byteOffset,b.byteOffset+b.length),size));
  }
  return sampleSurface(cache.get(key), x+half-i*size, y-half+(j+1)*size, true);
}
for (const trip of JSON.parse(fs.readFileSync('trips.json'))) {
  const data=fs.readFileSync(trip.file);
  const route=new Float32Array(data.buffer,data.byteOffset+32,(data.length-32)/4);
  const results=[], shoulders=[], exceptions=[];
  let i=0, missing=0, offRoad=0, mixed=0;
  let prev, maxGrade=0;
  for (let s=1; s<route.at(-1); s++) {
    while (route[i+7]<=s) i+=4;
    const t=(s-route[i+3])/(route[i+7]-route[i+3]);
    const dx=route[i+4]-route[i],dy=route[i+5]-route[i+1],len=Math.hypot(dx,dy);
    const x=route[i]+t*dx,y=route[i+1]+t*dy;
    const hits=[-2,0,2].map(d=>sample(x-d*dy/len,y+d*dx/len));
    if (hits.some(h=>!h)) { missing++; continue; }
    const [a,b,c]=hits;
    if (b.kind) {
      const w=halfWidths[(b.kind-1)%5];
      const l=sample(x-dy*w/len,y+dx*w/len);
      const r=sample(x+dy*w/len,y-dx*w/len);
      // A nominal shoulder can lie on the other carriageway at a median.
      // Report this separately from the fixed-width acceptance test.
      if (l?.kind && r?.kind) {
        const range=Math.max(l.z,b.z,r.z)-Math.min(l.z,b.z,r.z);
        shoulders.push(range);
        if (range>.05) exceptions.push({s,width:2*w,range});
      } else exceptions.push({s,width:2*w,range:'outside pavement'});
    }
    if (prev!==undefined) maxGrade=Math.max(maxGrade,Math.abs(b.z-prev));
    prev=b.z;
    const kinds=hits.map(h=>h.kind);
    if (!kinds.every(k=>k>=1 && k<=15)) offRoad++;
    else if (!kinds.every(k=>k===b.kind)) mixed++;
    results.push({s,kinds,range:Math.max(a.z,b.z,c.z)-Math.min(a.z,b.z,c.z)});
  }
  results.sort((a,b)=>b.range-a.range);
  shoulders.sort((a,b)=>b-a);
  const over=results.filter(v=>!Number.isFinite(v.range)||v.range>.05);
  console.log(trip.id,{sampled:results.length,missing,offRoad,mixed,maxGrade,
    over5cm:over.length,p95:results[Math.floor(.05*results.length)]?.range,worst:results[0],
    nominalWidth:{covered:shoulders.length,over5cm:shoulders.filter(v=>v>.05).length,
      worst:shoulders[0],p95:shoulders[Math.floor(.05*shoulders.length)]}});
  if (process.argv.includes('--verbose')) {
    console.table(over);
    console.table(exceptions);
  }
  // Include a millimetre of tolerance for packed float coordinates.
  if (missing || offRoad || !results.length || over.length || maxGrade>.101) process.exitCode=1;
}
