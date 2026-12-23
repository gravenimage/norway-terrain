import {parseSurface,WATER} from '../terrain/road-surface.js';
import {readAsset} from '../core/load.js';

// The main thread only installs typed arrays. Split vertices at material
// boundaries so a single draw call can carry a constant class per triangle.
export function prepareGeometry({xyz,indices,kinds,size}) {
  const n=xyz.length/3;
  const remap=new Map(), extra=[], border=[[],[],[],[]];
  const index=indices.slice(), materials=new Int8Array(n).fill(-1);
  const adjacent=new Uint8Array(n);
  for (let i=0; i<indices.length; i++) {
    const vi=indices[i], kind=kinds[Math.floor(i/3)] & ~16;
    adjacent[vi] |= kind===WATER ? 2 : 1;
    if (materials[vi]===-1) {
      materials[vi]=kind;
      if (kind<=5 || kind===WATER) {
        const x=xyz[3*vi], y=xyz[3*vi+1];
        if (y===0) border[0].push(vi);
        if (x===size) border[1].push(vi);
        if (y===size) border[2].push(vi);
        if (x===0) border[3].push(vi);
      }
    } else if (materials[vi]!==kind) {
      const key=vi*64+kind;
      if (!remap.has(key)) {
        remap.set(key,n+extra.length);
        extra.push({vi,kind});
      }
      index[i]=remap.get(key);
    }
  }
  // Outward-facing skirts cover transitions to regular grid tiles.
  const skirts=[], perimeter=[];
  for (let side=0; side<4; side++) {
    const axis=side%2;
    const edge=border[side].sort((a,b)=>(side<2?1:-1)*(xyz[3*a+axis]-xyz[3*b+axis]));
    let previousTop,previousBottom;
    for (let i=0; i<edge.length; i++) {
      const v=edge[i], top=n+extra.length, bottom=top+1;
      // Use ground on both edges. Interpolating from 32 down to 0 would
      // produce bands of every road class down the side of the lake.
      extra.push({vi:v,kind:0},{vi:v,kind:0,lower:true});
      if (i) {
        skirts.push(previousTop,previousBottom,top, top,previousBottom,bottom);
        perimeter.push(edge[i-1],v);
      }
      previousTop=top;
      previousBottom=bottom;
    }
  }
  const positions=new Float32Array((n+extra.length)*3);
  positions.set(xyz);
  const classes=new Uint8Array(n+extra.length);
  // Shared land/water vertices mark the waterline. The adjacent inland and
  // offshore samples let both materials fade away from it without a decal.
  const shore=new Uint8Array(n+extra.length);
  for (let i=0; i<n; i++) if (adjacent[i]===3) shore[i]=1;
  classes.set(materials);
  for (let i=0; i<extra.length; i++) {
    const {vi,kind,lower}=extra[i];
    positions.set(xyz.subarray(3*vi,3*vi+3),3*(n+i));
    if (lower) positions[3*(n+i)+2]-=250;
    classes[n+i]=kind;
    if (!lower) shore[n+i]=shore[vi];
  }
  const faces=new Uint32Array(index.length+skirts.length);
  faces.set(index);
  faces.set(skirts,index.length);
  return {positions,classes,shore,faces,outline:new Uint32Array(perimeter)};
}

if (typeof self!=='undefined') self.onmessage=async ({data:{key,url,size}})=>{
  try {
    const buffer=await readAsset(url);
    const surface=parseSurface(buffer,size);
    const geometry=prepareGeometry(surface);
    self.postMessage({key,surface,geometry},[buffer,surface.starts.buffer,surface.refs.buffer,surface.floorZ.buffer,
      geometry.positions.buffer,geometry.classes.buffer,geometry.shore.buffer,geometry.faces.buffer,geometry.outline.buffer]);
  } catch (e) {
    self.postMessage({key,error:String(e)});
  }
};
