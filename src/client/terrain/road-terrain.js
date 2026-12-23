import {hiddenByTerrain} from './occlusion.js';
import {readAsset} from '../core/load.js';
import {sampleSurface,WATER} from './road-surface.js';

const RANGE=1700, MAX_TILES=6;

/** One worker, one in-flight request. Only resident tiles force LOD refinement. */
export function createRoadTerrain({THREE,meta,indexPath,invalidate,makeWorker=()=>new Worker(
  new URL('../workers/road-terrain-worker.js',import.meta.url),{type:'module'})}) {
  if (!indexPath) return null;
  const size=meta.rootSize/2**meta.maxZ, half=meta.rootSize/2;
  const keyOf=(x,y)=>x+'_'+y;
  const available=new Set(), loaded=new Map(), failed=new Map();
  const indexUrl=new URL(indexPath,document.baseURI);
  let worker,busy,last,started=false,revision=0,lead,wanted=[];
  const anchors=new WeakMap();
  let budget=0, eyeTile;

  function pump() {
    if (busy || !worker) return;
    const job=wanted.find(j=>!loaded.has(j.key) && !(failed.get(j.key)>Date.now()));
    if (!job) return;
    busy=job;
    const url=new URL(job.key+'.bin',indexUrl).href;
    worker.postMessage({key:job.key,url,size});
  }

  function ready({data}) {
    const job=busy;
    busy=null;
    if (data.error) {
      failed.set(job.key,Date.now()+30000);
      console.warn('Road terrain unavailable',job.key,data.error);
      setTimeout(()=>{ if (wanted.some(j=>j.key===job.key)) pump(); },30100);
    } else if (wanted.some(j=>j.key===job.key)) {
      failed.delete(job.key);
      const {positions,classes,shore,faces,outline}=data.geometry;
      const geometry=new THREE.BufferGeometry();
      geometry.setAttribute('position',new THREE.BufferAttribute(positions,3));
      geometry.setAttribute('aRoadKind',new THREE.BufferAttribute(classes,1));
      geometry.setAttribute('aShore',new THREE.BufferAttribute(shore,1));
      geometry.setIndex(new THREE.BufferAttribute(faces,1));
      const edge=new THREE.BufferGeometry();
      edge.setAttribute('position',geometry.getAttribute('position'));
      edge.setIndex(new THREE.BufferAttribute(outline,1));
      geometry.userData.edge=edge;
      loaded.set(job.key,{...job,geometry,surface:data.surface,generation:++revision});
      invalidate();
    }
    pump();
  }

  async function start() {
    try {
      const index=await readAsset(indexUrl,'json');
      if (index.version!==1 || index.level!==meta.maxZ || index.size!==size)
        throw new Error('Road terrain pyramid mismatch');
      worker=makeWorker();
      worker.onmessage=ready;
      worker.onerror=()=>{
        worker.terminate();
        worker=null;
        console.warn('Road terrain worker failed, using grid fallback');
      };
      for (const key of index.tiles) available.add(key);
      last=null;
      invalidate();
    } catch (e) { console.warn('Road terrain unavailable',e); }
  }

  function update({x,y,z},exag) {
    budget=4096;
    eyeTile=loaded.get(keyOf(Math.floor((x+half)/size),Math.floor((half-y)/size)));
    const ahead=lead;
    lead=null;
    const high=z>meta.elevMax*exag+3500;
    if (!high && !started) {
      started=true;
      start();
    }
    if (!available.size) return;
    if (last && last.high===high && Math.hypot(x-last.x,y-last.y)<60 &&
        last.lead===ahead?.key) { pump(); return; }
    last={x,y,high,lead:ahead?.key};
    const jobs=new Map();
    function include(px,py,radius,priority) {
      const cx=Math.floor((px+half)/size),cy=Math.floor((half-py)/size);
      for (let tx=cx-1; tx<=cx+1; tx++) for (let ty=cy-1; ty<=cy+1; ty++) {
        const key=keyOf(tx,ty);
        if (!available.has(key) || jobs.has(key)) continue;
        const x0=tx*size-half, y0=half-(ty+1)*size;
        const distance=Math.hypot(Math.max(x0-px,px-x0-size,0),Math.max(y0-py,py-y0-size,0));
        if (distance<=radius) jobs.set(key,{key,tx,ty,x0,y0,rank:priority+distance});
      }
    }
    if (!high) {
      include(x,y,RANGE,0);
      if (ahead) include(ahead.x,ahead.y,400,500);
    }
    wanted=[...jobs.values()].sort((a,b)=>a.rank-b.rank).slice(0,MAX_TILES);
    for (const [key,tile] of loaded) {
      if (wanted.some(j=>j.key===key)) continue;
      tile.geometry.userData.edge.dispose();
      tile.geometry.dispose();
      if (tile === eyeTile) eyeTile = null;
      loaded.delete(key);
      revision++;
    }
    pump();
  }

  function sample(x,y,driving=false) {
    const tile=loaded.get(keyOf(Math.floor((x+half)/size),Math.floor((half-y)/size)));
    return tile && sampleSurface(tile.surface,x-tile.x0,y-tile.y0,driving);
  }

  // Drape in bounded batches. Retain original elevations only for cells
  // intersecting a detailed tile so eviction restores the grid data.
  function drape(cell, attribute='iPos', hideOnWater=false) {
    const attr=cell.mesh.geometry.getAttribute(attribute);
    let state=anchors.get(attr);
    if (state?.revision===revision && state.next===attr.count) return;
    if (state?.revision!==revision) {
      // An unrelated tile arriving or being evicted must not restart every
      // multi-frame drape. The signature includes reloads of the same tile.
      let touches = '';
      for (const t of loaded.values()) {
        if (cell.cx+cell.radius>=t.x0 && cell.cx-cell.radius<=t.x0+size &&
            cell.cy+cell.radius>=t.y0 && cell.cy-cell.radius<=t.y0+size) touches += '/' + t.generation;
      }
      if (state && state.touches === touches) {
        state.revision = revision;
        if (state.next === attr.count) return;
      } else {
        if (!touches && !state?.original) {
          anchors.set(attr,{revision,touches,next:attr.count});
          return;
        }
        if (!touches) {
          for (let i=0;i<attr.count;i++) attr.array[3*i+2]=state.original[i];
          attr.needsUpdate=true;
          anchors.delete(attr);
          return;
        }
        if (!budget) { invalidate(); return; }
        if (!state?.original) {
          const original=new Float32Array(attr.count);
          for (let i=0;i<attr.count;i++) original[i]=attr.array[3*i+2];
          state={original};
          anchors.set(attr,state);
        }
        state.next=0;
        state.revision=revision;
        state.touches = touches;
      }
    }
    const end=Math.min(attr.count,state.next+budget);
    for (;state.next<end;state.next++) {
      const i=state.next, p=3*i;
      const hit=sample(attr.array[p],attr.array[p+1]);
      // A coarse forest cell can straddle a newly resolved inlet. Keep the
      // instance below ground until eviction restores its original elevation.
      attr.array[p+2]=hideOnWater && hit?.kind===WATER ? -1000 : (hit?.z ?? state.original[i]);
      budget--;
    }
    if (end===attr.count) attr.needsUpdate=true;
    else invalidate();
  }

  return {
    update,sample,drape,
    occluded(eye,cell,top,exag) {
      if (!eyeTile || !hiddenByTerrain(eyeTile,eye,cell,top,exag)) return false;
      // The source height bound is valid only outside draped detail tiles.
      for (const t of loaded.values()) {
        if (cell.cx+cell.radius>=t.x0 && cell.cx-cell.radius<=t.x0+size &&
            cell.cy+cell.radius>=t.y0 && cell.cy-cell.radius<=t.y0+size) return false;
      }
      return true;
    },
    prefetch({x,y}) { lead={x,y,key:keyOf(Math.floor((x+half)/size),Math.floor((half-y)/size))}; },
    geometry:(x,y)=>loaded.get(keyOf(x,y))?.geometry,
    refine(z,x,y) {
      const shift=meta.maxZ-z;
      for (const t of loaded.values()) if ((t.tx>>shift)===x && (t.ty>>shift)===y) return true;
      return false;
    },
  };
}
