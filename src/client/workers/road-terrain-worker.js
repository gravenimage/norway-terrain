import {parseSurface} from '../terrain/road-surface.js';
import {readAsset} from '../core/load.js';

// The main thread only installs typed arrays. Split vertices at material
// boundaries so a single draw call can carry a constant class per triangle.
export function prepareGeometry({xyz,indices,kinds,size}) {
  const n=xyz.length/3;
  const remap=new Map(), extra=[], border=[[],[],[],[]];
  const index=indices.slice(), materials=new Int8Array(n).fill(-1);
  for (let i=0; i<indices.length; i++) {
    const vi=indices[i], kind=kinds[Math.floor(i/3)]&15;
    if (materials[vi]===-1) {
      materials[vi]=kind;
      if (kind<=5) {
        const x=xyz[3*vi], y=xyz[3*vi+1];
        if (y===0) border[0].push(vi);
        if (x===size) border[1].push(vi);
        if (y===size) border[2].push(vi);
        if (x===0) border[3].push(vi);
      }
    } else if (materials[vi]!==kind) {
      const key=vi*16+kind;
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
    for (let i=0; i<edge.length; i++) {
      const v=edge[i], bottom=n+extra.length;
      extra.push({vi:v,kind:0,lower:true});
      if (i) {
        skirts.push(edge[i-1],bottom-1,v, v,bottom-1,bottom);
        perimeter.push(edge[i-1],v);
      }
    }
  }
  const positions=new Float32Array((n+extra.length)*3);
  positions.set(xyz);
  const classes=new Uint8Array(n+extra.length);
  classes.set(materials);
  for (let i=0; i<extra.length; i++) {
    const {vi,kind,lower}=extra[i];
    positions.set(xyz.subarray(3*vi,3*vi+3),3*(n+i));
    if (lower) positions[3*(n+i)+2]-=250;
    classes[n+i]=kind;
  }
  const faces=new Uint32Array(index.length+skirts.length);
  faces.set(index);
  faces.set(skirts,index.length);
  return {positions,classes,faces,outline:new Uint32Array(perimeter)};
}

if (typeof self!=='undefined') self.onmessage=async ({data:{key,url,size}})=>{
  try {
    const buffer=await readAsset(url);
    const surface=parseSurface(buffer,size);
    const geometry=prepareGeometry(surface);
    self.postMessage({key,surface,geometry},[buffer,surface.starts.buffer,surface.refs.buffer,
      geometry.positions.buffer,geometry.classes.buffer,geometry.faces.buffer,geometry.outline.buffer]);
  } catch (e) {
    self.postMessage({key,error:String(e)});
  }
};
