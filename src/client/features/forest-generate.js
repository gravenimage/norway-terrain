/** @file Deterministic tree instances for the forest worker and the TIN viewer. */
import { parseForestBuffer } from './forest-parse.js';
import { couldBeBlocked, isBlocked } from '../core/obstacles-query.js';

const TREE_PAL = [
  [0.12, 0.22, 0.12],
  [0.13, 0.22, 0.12],
  [0.13, 0.23, 0.12],
  [0.12, 0.21, 0.11],
];
const TREE_PAL_DARK = [
  [0.07, 0.15, 0.08],
  [0.08, 0.15, 0.08],
  [0.08, 0.16, 0.09],
  [0.07, 0.14, 0.07],
];
const TREE_ASPECT = [0.30, 0.36, 0.55, 0.40];

// Stable across pack boundaries when called with the original seed ID.
function jh(a, b) {
  let x = (a * 374761393 ^ b * 668265263) | 0;
  x = (x ^ (x >>> 13)) * 1274126177 | 0;
  x = x ^ (x >>> 16);
  return ((x >>> 0) / 0xffffffff) * 2.0 - 1.0;
}

/** Expand one cell into transferable attribute arrays. TIN footprints reject
 * whole seeds. Main-viewer road and building checks reject individual trees. */
export function generateForestCell({
  parsed, indices, density, sink, quadMetres = 48, obstacleState, excludeSeed,
}) {
  const { records, ids } = parsed;
  const m = indices.length;
  const M = m * density;
  const nx = Math.ceil(Math.sqrt(density));
  let excludedSeeds = 0, culled = 0, isBlockedCalls = 0, seedsSkippedByPrecheck = 0;
  const iPos     = new Float32Array(M * 3);
  const iSize    = new Float32Array(M * 2);
  const iRot     = new Float32Array(M);
  const iCanopyA = new Float32Array(M * 3);
  const iCanopyB = new Float32Array(M * 3);
  let bxMin = Infinity, byMin = Infinity, bxMax = -Infinity, byMax = -Infinity;
  let maxH = 0;
  let wi = 0;
  for (let k = 0; k < m; k++) {
    const seedIdx = indices[k];
    const jitterId = ids ? ids[seedIdx] : seedIdx;
    const cx0 = records.cx[seedIdx];
    const cy0 = records.cy[seedIdx];
    if (excludeSeed?.(cx0, cy0)) {
      excludedSeeds++;
      continue;
    }
    const bz0 = records.bz[seedIdx];
    const h0  = records.height[seedIdx];
    const sp  = records.species[seedIdx];
    const sj  = records.sizeJitter[seedIdx];
    const cj  = records.colorJitter[seedIdx];
    const d00 = records.d00[seedIdx];
    const d10 = records.d10[seedIdx];
    const d01 = records.d01[seedIdx];
    const d11 = records.d11[seedIdx];
    const aspect = TREE_ASPECT[sp] || 0.4;
    const A = TREE_PAL[sp] || TREE_PAL[0];
    const B = TREE_PAL_DARK[sp] || TREE_PAL_DARK[0];
    const seedCouldBlock = obstacleState && couldBeBlocked(obstacleState, cx0, cy0);
    if (obstacleState) {
      isBlockedCalls++;
      if (!seedCouldBlock) seedsSkippedByPrecheck++;
    }
    const theta = jh(jitterId, 9991) * Math.PI;
    const ct = Math.cos(theta), st = Math.sin(theta);
    const offU = jh(jitterId, 9992) * 0.45;
    const offV = jh(jitterId, 9993) * 0.45;
    for (let s = 0; s < density; s++) {
      const sx = s % nx, sy = (s / nx) | 0;
      const baseU = (sx + 0.5) / nx - 0.5;
      const baseV = (sy + 0.5) / nx - 0.5;
      const ru = jh(jitterId, s * 2 + 1) * (0.5 / nx) * 0.95;
      const rv = jh(jitterId, s * 2 + 2) * (0.5 / nx) * 0.95;
      const u = baseU + ru;
      const v = baseV + rv;
      const u2 =  ct * u - st * v;
      const v2 =  st * u + ct * v;
      const cx = cx0 + (u2 + offU) * quadMetres;
      const cy = cy0 + (v2 + offV) * quadMetres;
      if (seedCouldBlock) {
        isBlockedCalls += 1;
        if (isBlocked(obstacleState, cx, cy)) { culled++; continue; }
      }
      const fu = Math.max(0, Math.min(1, (u2 + offU) + 0.5));
      const fv = Math.max(0, Math.min(1, (v2 + offV) + 0.5));
      const dz = (d00 * (1 - fu) * (1 - fv))
               + (d10 *      fu  * (1 - fv))
               + (d01 * (1 - fu) *      fv )
               + (d11 *      fu  *      fv );
      const rh1 = jh(jitterId, 100 + s);
      const rh3 = jh(jitterId, 300 + s);
      const sizeJitter = Math.max(0, Math.min(1, sj / 255 + rh1 * 0.20));
      const rJit = 0.80 + sizeJitter * 0.35;
      const hJit = 0.85 + sizeJitter * 0.25;
      const radius = Math.max(0.6, h0 * aspect * rJit);
      const height = Math.max(2.0, h0 * hJit);
      iPos[wi*3+0] = cx;
      iPos[wi*3+1] = cy;
      iPos[wi*3+2] = bz0 + dz - sink;
      iSize[wi*2+0] = radius;
      iSize[wi*2+1] = height;
      iRot[wi] = (cj / 255.0 + rh3 * 0.5) * Math.PI * 2.0;
      const jLum = jh(jitterId, 401 + s) * 0.05;
      const jR   = jh(jitterId, 411 + s) * 0.025;
      const jG   = jh(jitterId, 421 + s) * 0.035;
      const jB   = jh(jitterId, 431 + s) * 0.025;
      iCanopyA[wi*3+0] = Math.max(0.04, Math.min(0.5, A[0] + jLum + jR));
      iCanopyA[wi*3+1] = Math.max(0.04, Math.min(0.5, A[1] + jLum + jG));
      iCanopyA[wi*3+2] = Math.max(0.04, Math.min(0.5, A[2] + jLum + jB));
      iCanopyB[wi*3+0] = Math.max(0.03, Math.min(0.4, B[0] + jLum + jR));
      iCanopyB[wi*3+1] = Math.max(0.03, Math.min(0.4, B[1] + jLum + jG));
      iCanopyB[wi*3+2] = Math.max(0.03, Math.min(0.4, B[2] + jLum + jB));
      if (cx < bxMin) bxMin = cx; if (cy < byMin) byMin = cy;
      if (cx > bxMax) bxMax = cx; if (cy > byMax) byMax = cy;
      if (height > maxH) maxH = height;
      wi++;
    }
  }

  // Keep the full buffers for transfer. Only the first instanceCount rows draw.
  let bin = null;
  if (wi) {
    const cellCx = (bxMin + bxMax) / 2;
    const cellCy = (byMin + byMax) / 2;
    const radius = Math.hypot(bxMax - cellCx, byMax - cellCy) + 30;
    bin = { cellCx, cellCy, radius, maxH, instanceCount: wi, seedCount: m, iPos, iSize, iRot, iCanopyA, iCanopyB };
  }
  return { bin, excludedSeeds, culled, isBlockedCalls, seedsSkippedByPrecheck };
}

/** Generate one requested cell or stream all nonempty cells in bin order. */
export function generateForestBins({
  forestBuffer,
  parsed = parseForestBuffer(forestBuffer),
  cellKey,
  obstacleState,
  onBin,
  onProgress = () => {},
  K_TREES = 16,
  QUAD_M,
  BASE_SINK = 1.2,
} = {}) {
  const { n, bins } = parsed;
  const entries = cellKey == null ? Array.from(bins.values()) : [bins.get(cellKey)];
  const summary = {
    seeds: n, instances: 0, culled: 0, cells: 0,
    isBlockedCalls: 0, seedsSkippedByPrecheck: 0, K_TREES,
  };
  for (let i = 0; i < entries.length; i++) {
    const indices = entries[i];
    if (!indices?.length) continue;
    const cell = generateForestCell({
      parsed, indices, density: K_TREES, sink: BASE_SINK, quadMetres: QUAD_M, obstacleState,
    });
    summary.culled += cell.culled;
    summary.isBlockedCalls += cell.isBlockedCalls;
    summary.seedsSkippedByPrecheck += cell.seedsSkippedByPrecheck;
    if (cell.bin) {
      onBin(cell.bin);
      summary.instances += cell.bin.instanceCount;
      summary.cells++;
    }
    onProgress(i + 1, entries.length);
  }
  return summary;
}
