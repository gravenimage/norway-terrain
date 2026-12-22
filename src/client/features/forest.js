/** @file TRE1/TRE2 forest stateful tree/canopy scene system. Parsing lives in features/forest-parse.js so the Web Worker can import the parser without dragging THREE-dependent code. */
import { FOREST_CONTRACT, parseForestBuffer } from './forest-parse.js';
export { FOREST_CONTRACT, parseForestBuffer };
import { parseCanopyBuffer } from './canopy.js';
import { createNullObstacles } from '../services/placement-obstacles.js';
import {
  CANOPY_RANGE_FADE_FLOOR_FRACTION,
  CANOPY_RANGE_INNER_DELTA_METRES,
} from '../core/constants.js';
import { computeFadeRange } from '../core/lod-fade.js';
import { nearbyCells, trimCells } from './forest-stream.js';
import { readAsset } from '../core/load.js';
import { FWR_BIN, FWR_ERROR, FWR_READY, FWS_GENERATE, FWS_INIT } from './forest-protocol.js?v=2';

const NULL_PROGRESS = {
  start() {}, update() {}, finish() {}, error() {},
};

/**
 * Create the coupled forest/canopy renderer. THREE, groups, and uniforms are
 * shared references. This system owns the resident cells and LOD state.
 * `treeUniforms` and `canopyUniforms` are MUTATED IN PLACE by updateForGeology
 * and the LOD updaters — callers must not rely on referential immutability.
 * loadTrees() and loadCanopy() are fire-and-forget; updateForGeology couples
 * forest visibility to geology overlays.
 *
 * Required parameters (validated below): THREE, treesGroup, canopyGroup,
 * treeUniforms, canopyUniforms. Missing any of these means the caller
 * mis-wired the composition root; we throw a clear error instead of letting
 * a deeper undefined-access trip first.
 */
export function createForestSystem({ indexUrl, roadTerrain, invalidate = () => {}, THREE, treesGroup, canopyGroup, treeUniforms, canopyUniforms, elevationMax = 14835, obstacles = createNullObstacles(), progress = NULL_PROGRESS }) {
  if (!THREE) throw new Error('createForestSystem: THREE is required');
  if (!treesGroup) throw new Error('createForestSystem: treesGroup is required');
  if (!canopyGroup) throw new Error('createForestSystem: canopyGroup is required');
  if (!treeUniforms) throw new Error('createForestSystem: treeUniforms is required');
  if (!canopyUniforms) throw new Error('createForestSystem: canopyUniforms is required');
  const cellSphere = THREE.Sphere ? new THREE.Sphere() : null;
  const cellCenter = THREE.Vector3 ? new THREE.Vector3() : null;
  let visibleWanted = true;
  let geologyVisible = false;
  let canopyLodLo = canopyUniforms.uFadeNear.value;
  let canopyLodHi = canopyUniforms.uFadeFar.value;
  let canopyRange = canopyUniforms.uRangeFar.value;

  /**
   * Apply the forest + geology invariant: tree and canopy groups are visible
   * only when requested and no bedrock/quaternary geology overlay is active.
   */
  function applyVisibility() {
    const visible = visibleWanted && !geologyVisible;
    treesGroup.visible = visible;
    canopyGroup.visible = visible;
  }

  const detail = new Map();
  const canopy = new Map();
  const pending = new Set();
  let wanted = new Map(), cover = new Map();
  let treeGeom, treeMaterial, canopyMaterial;
  let index, base, worker, deadline, busy, initialized = false;
  let treeEnabled = false, canopyEnabled = false, canopyError = false;
  let last, progressText, lastCoverText;
  const stats = treesGroup.userData ??= {};
  canopyUniforms.uDetailReady = { value: 0 };

  function remove(group, mesh) {
    if (!mesh) return;
    group.remove(mesh);
    mesh.geometry.dispose();
  }

  function report() {
    const nearby = [...wanted.values()].filter(c => c.distance <= canopyLodHi + 100);
    const count = nearby.filter(c => detail.has(c.key)).length;
    const text = count + '/' + nearby.length + '/' + initialized;
    stats.ready = count;
    stats.requested = nearby.length;
    stats.cells = detail.size;
    if (text !== progressText && treeEnabled) {
      if (count < nearby.length) {
        progress.start('trees', 'Nearby trees');
        progress.update('trees', { current: count, total: nearby.length, phase: initialized ? 'growing' : 'waiting for scenery' });
      } else progress.finish('trees');
      progressText = text;
    }
    const loaded = [...cover.keys()].filter(k => canopy.has(k)).length;
    const label = loaded + '/' + cover.size;
    const hud = globalThis.document?.getElementById('forest-status');
    if (hud) {
      const status = !treesGroup.visible ? '' : !cover.size ? 'Zoom in for forests' :
        !treeEnabled ? 'Canopy only' : !nearby.length ? 'Canopy · ' + label + ' areas' :
        'Trees · ' + count + '/' + nearby.length + ' nearby cells';
      if (hud.textContent !== status) hud.textContent = status;
    }
    if (lastCoverText !== label && !canopyError) {
      if (loaded < cover.size) {
        progress.start('canopy', 'Canopy');
        progress.update('canopy', { current: loaded, total: cover.size, phase: 'loading' });
      } else progress.finish('canopy');
      lastCoverText = label;
    }
  }

  function pump() {
    if (!initialized || busy) return;
    for (const job of wanted.values()) {
      if (detail.has(job.key)) continue;
      busy = job;
      worker.postMessage({ type: FWS_GENERATE, x: job.x, y: job.y });
      return;
    }
  }

  function failWorker(error) {
    clearTimeout(deadline);
    worker?.terminate();
    worker = null;
    busy = null;
    treeEnabled = initialized = false;
    progressText = null;
    report();
    console.warn('Detailed trees unavailable', error);
    progress.start('trees', 'Detailed trees');
    progress.error('trees', error.message, loadTrees);
  }

  async function loadTrees() {
    if (treeEnabled) return;
    treeEnabled = true;
    progress.start('trees', 'Nearby trees');
    report();
    try {
      // The old worker expected a single regional seed buffer. Give the
      // cell-streaming protocol its own URL, including inside the worker.
      const active = worker = new Worker(new URL('../workers/forest-worker.js?v=2', import.meta.url), { type: 'module' });
      deadline = setTimeout(() => failWorker(new Error('Worker startup timed out')), 15000);
      active.onerror = event => {
        event.preventDefault();
        if (active === worker) failWorker(new Error(event.message || 'Could not load the tree worker or its imports'));
      };
      active.onmessage = async ({ data }) => {
        if (active !== worker) return;
        try {
          if (data.type === FWR_READY) {
            clearTimeout(deadline);
            const [builders, materials] = await Promise.all([
              import('./geometry-builders.js'), import('../rendering/material-factory.js'),
              obstacles.roadsReady, obstacles.buildingsReady,
            ]);
            if (active !== worker) return;
            treeGeom ??= builders.makeTreeGeometry();
            treeMaterial ??= materials.createTreeMaterial(treeUniforms);
            const snapshot = obstacles.serializeForWorker();
            worker.postMessage({ type: FWS_INIT, base, obstacles: snapshot }, obstacles.collectTransferables(snapshot));
            initialized = true;
            report();
          } else if (data.type === FWR_ERROR) {
            if (wanted.has(busy.key)) throw new Error(data.message);
            busy = null;
          } else if (data.type === FWR_BIN) {
            const key = busy.key;
            busy = null;
            if (wanted.has(key)) {
              invalidate();
              detail.set(key, data.bin ? makeCell(data.bin) : { bytes: 0 });
              trim();
              report();
            }
          }
          pump();
        } catch (error) { failWorker(error); }
      };
    } catch (error) { failWorker(error); }
  }

  function makeCell(bin) {
    const ig = new THREE.InstancedBufferGeometry();
    for (const name of ['position', 'normal', 'aPart']) ig.setAttribute(name, treeGeom.getAttribute(name));
    let bytes = 0;
    for (const [name, width] of Object.entries({ iPos: 3, iSize: 2, iRot: 1, iCanopyA: 3, iCanopyB: 3 })) {
      ig.setAttribute(name, new THREE.InstancedBufferAttribute(bin[name], width));
      bytes += bin[name].byteLength;
    }
    ig.instanceCount = bin.instanceCount;
    const mesh = new THREE.Mesh(ig, treeMaterial);
    mesh.frustumCulled = false;
    mesh.renderOrder = 1;
    treesGroup.add(mesh);
    return { mesh, bytes, cx: bin.cellCx, cy: bin.cellCy, radius: bin.radius, maxH: bin.maxH };
  }

  async function fetchCover(key) {
    pending.add(key);
    try {
      const url = base ? new URL('canopy_' + key + '.bin', base) : 'canopy.bin';
      const buffer = await readAsset(url);
      if (!cover.has(key)) return;
      const { cells } = parseCanopyBuffer(buffer);
      for (const c of cells) {
        const geom = new THREE.BufferGeometry();
        geom.setAttribute('position', new THREE.BufferAttribute(c.verts, 3));
        geom.setIndex(new THREE.BufferAttribute(c.indices, 1));
        const mesh = c.mesh = new THREE.Mesh(geom, canopyMaterial);
        mesh.frustumCulled = false;
        mesh.renderOrder = 1;
        c.blend = 0;
        mesh.onBeforeRender = () => {
          canopyUniforms.uDetailReady.value = c.blend;
          canopyMaterial.uniformsNeedUpdate = true;
        };
        canopyGroup.add(mesh);
      }
      invalidate();
      canopy.set(key, { cells, bytes: buffer.byteLength });
      trim();
    } catch (error) {
      if (!cover.has(key)) return;
      canopyError = true;
      progress.start('canopy', 'Canopy');
      progress.error('canopy', error.message, loadCanopy);
    } finally {
      pending.delete(key);
      report();
      pumpCover();
    }
  }

  function pumpCover() {
    if (!canopyEnabled || canopyError) return;
    for (const key of cover.keys()) {
      if (pending.size >= 2) break;
      if (!pending.has(key) && !canopy.has(key)) fetchCover(key);
    }
  }

  async function loadCanopy() {
    const materials = await import('../rendering/material-factory.js');
    canopyMaterial ??= materials.createCanopyMaterial(canopyUniforms);
    if (canopyError) progress.start('canopy', 'Canopy');
    canopyEnabled = true;
    canopyError = false;
    lastCoverText = null;
    last = null;
    pumpCover();
    invalidate();
  }

  function trim() {
    stats.bytes = trimCells(detail, wanted, 96 * 1024 ** 2, c => remove(treesGroup, c.mesh));
    stats.canopyBytes = trimCells(canopy, cover, 48 * 1024 ** 2, pack => {
      for (const c of pack.cells) remove(canopyGroup, c.mesh);
    });
  }

  function updateQueue({ x, y, z }, exag) {
    if (!canopyEnabled) return;
    const visible = treesGroup.visible;
    if (last && last.visible === visible && last.range === canopyRange && last.hi === canopyLodHi &&
        last.exag === exag && Math.hypot(x-last.x, y-last.y, z-last.z) < 100) return;
    const dx = last ? x-last.x : 0, dy = last ? y-last.y : 0;
    const lead = 1200 / Math.max(1, Math.hypot(dx, dy));
    last = { x, y, z, visible, range: canopyRange, hi: canopyLodHi, exag };
    const altitude = z - elevationMax * exag;
    const jobs = visible && altitude < canopyLodHi + 500
      ? nearbyCells(x, y, canopyLodHi + 1300, 4000, index?.cells, dx*lead, dy*lead) : [];
    wanted = new Map(jobs.map(c => [c.key, c]));
    cover = new Map();
    if (visible && altitude < canopyRange + 6000) {
      if (index) {
        for (const c of nearbyCells(x, y, canopyRange + 6000, 16000, index.canopy)) cover.set(c.key, c);
      } else cover.set('full', null);
    }
    trim();
    report();
    pump();
    pumpCover();
  }

  return {
    async load() {
      if (indexUrl) {
        try {
          const manifest = await readAsset(indexUrl, 'json');
          index = { cells: new Set(manifest.cells.map(c => c.join('_'))), canopy: new Set(manifest.canopy) };
          base = new URL('.', new URL(indexUrl, document.baseURI)).href;
        } catch (error) { console.warn('Using original forest binaries', error); }
      }
      await Promise.all([loadTrees(), loadCanopy()]);
    },
    loadTrees,
    loadCanopy,
    cull({ camera, frustum }) {
      if (!cellCenter || !cellSphere) return;
      const exag = treeUniforms.uExag.value;
      updateQueue(camera.position, exag);
      if (!treesGroup.visible) return;
      for (const c of detail.values()) {
        if (!c.mesh) continue;
        cellCenter.set(c.cx, c.cy, elevationMax * exag / 2);
        cellSphere.center.copy(cellCenter);
        cellSphere.radius = c.radius + elevationMax * exag / 2 + c.maxH;
        const horizontal = Math.hypot(camera.position.x-c.cx, camera.position.y-c.cy);
        c.mesh.visible = camera.position.z < elevationMax * exag + canopyLodHi + c.maxH &&
          horizontal - c.radius < canopyLodHi && frustum.intersectsSphere(cellSphere);
        if (c.mesh.visible) roadTerrain?.drape(c,'iPos',true);
      }
      const now = performance.now();
      for (const { cells } of canopy.values()) {
        for (const c of cells) {
          const cz = (c.czMin + c.czMax) * 0.5 * exag + 4;
          cellCenter.set(c.cx, c.cy, cz);
          cellSphere.center.copy(cellCenter);
          cellSphere.radius = c.radius + (c.czMax - c.czMin) * exag * 0.5 + 18;
          const dist = camera.position.distanceTo(cellCenter);
          c.mesh.visible = dist - cellSphere.radius < canopyRange && frustum.intersectsSphere(cellSphere);
          if (!c.mesh.visible) continue;
          roadTerrain?.drape(c,'position');
          // Canopy bins use absolute UTM boundaries, tree bins are relative to world centre.
          // Blend from distant fallback cover once overlapping tree cells arrive.
          let ready = initialized;
          if (dist - cellSphere.radius < canopyLodHi) {
            for (const job of wanted.values()) {
              if (job.distance > canopyLodHi + 100 || detail.has(job.key)) continue;
              if (Math.hypot(c.cx-job.x*4000-2000, c.cy-job.y*4000-2000) < c.radius + 3000) ready = false;
            }
          }
          if (!ready) c.since = null;
          else c.since ??= now;
          c.blend = ready ? Math.min(1, (now-c.since)/300) : 0;
          if (ready && c.blend < 1) invalidate();
          if (c.blend === 1 && dist + cellSphere.radius < canopyLodLo) c.mesh.visible = false;
        }
      }
    },

    /**
     * Record requested forest visibility and reapply the geology coupling so
     * geology overlays can still suppress tree and canopy groups.
     */
    setVisible(visible) {
      visibleWanted = visible;
      applyVisibility();
    },
    /**
     * Mutate canopy range uniforms in place. Far equals rangeMetres and near is
     * max(rangeMetres - 2000, rangeMetres * 0.85), the canopy range fade window.
     */
    setRange(rangeMetres) {
      canopyRange = rangeMetres;
      canopyUniforms.uRangeFar.value  = canopyRange;
      canopyUniforms.uRangeNear.value = computeFadeRange(canopyRange, {
        bandMetres: CANOPY_RANGE_INNER_DELTA_METRES,
        floorFraction: CANOPY_RANGE_FADE_FLOOR_FRACTION,
      });
    },
    /**
     * Mutate tree/canopy LOD uniforms in place and update owned thresholds:
     * canopyLodLo hides canopy too near the camera, canopyLodHi caps tree range.
     */
    setLodSwitch(loMetres, hiMetres) {
      canopyLodLo = loMetres;
      canopyLodHi = hiMetres;
      treeUniforms.uFadeNear.value   = canopyLodLo;
      treeUniforms.uFadeFar.value    = canopyLodHi;
      canopyUniforms.uFadeNear.value = canopyLodLo;
      canopyUniforms.uFadeFar.value  = canopyLodHi;
    },
    /**
     * Mutate shared tree and canopy exaggeration uniforms in place so both
     * forest layers track terrain scale together.
     */
    setExaggeration(value) {
      treeUniforms.uExag.value = value;
      canopyUniforms.uExag.value = value;
    },
    /**
     * Coupling hook from the geology system: any visible bedrock or quaternary
     * overlay suppresses forest and canopy visibility until overlays are hidden.
     */
    updateForGeology({ bedrockVisible, quaternaryVisible }) {
      geologyVisible = Boolean(bedrockVisible) || Boolean(quaternaryVisible);
      applyVisibility();
    },
  };
}
