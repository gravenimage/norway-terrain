/** @file Deterministic tree instances for the forest worker and the TIN viewer. */
import { parseForestBuffer } from './forest-parse.js';
import { couldBeBlocked, isBlocked } from '../core/obstacles-query.js';

// TRE2 species are altitude bands. Use them to bias mixed stands, keeping
// smaller birches towards the tree line. Colours are linear RGB bytes.
const SPRUCE = [31, 67, 47];
const PINE = [53, 82, 43];
const BIRCH = [73, 101, 43];
const TREE_ASPECT = [0.30, 0.36, 0.55, 0.40];

export const TREES_PER_SEED = 20;

// Stable across pack boundaries when called with the original seed ID.
function scatter(value) {
  value = Math.imul(value ^ (value >>> 16), 0x7feb352d);
  value = Math.imul(value ^ (value >>> 15), 0x846ca68b);
  return value ^ (value >>> 16);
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
  const ny = Math.ceil(density / nx);
  let excludedSeeds = 0, culled = 0, isBlockedCalls = 0, seedsSkippedByPrecheck = 0;
  const iPos     = new Float32Array(M * 3);
  const iSize    = new Float32Array(M * 2);
  const iRot     = new Float32Array(M);
  const iFoliage = new Uint8Array(M * 4);
  const iProfile = new Uint8Array(M * 4);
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
    const stand = cj / 255;
    const seedCouldBlock = obstacleState && couldBeBlocked(obstacleState, cx0, cy0);
    if (obstacleState) {
      isBlockedCalls++;
      if (!seedCouldBlock) seedsSkippedByPrecheck++;
    }
    // The precheck spans a whole road cell beyond the seed. If the
    // crown cannot reach that far, there is no need to sample roads per pixel.
    const checkRoad = !obstacleState?.roads || seedCouldBlock ||
      obstacleState.roads.cellSize < quadMetres + h0 + 2;
    const key = scatter(jitterId + 1);
    const theta = key * (Math.PI / 0x80000000);
    const ct = Math.cos(theta), st = Math.sin(theta);
    const offU = ((key & 255) / 255 - 0.5) * 0.32;
    const offV = (((key >>> 8) & 255) / 255 - 0.5) * 0.32;
    for (let s = 0; s < density; s++) {
      const sx = s % nx, sy = (s / nx) | 0;
      const baseU = (sx + 0.5) / nx - 0.5;
      const baseV = (sy + 0.5) / ny - 0.5;
      // Two bytes of position jitter and a 16-bit yaw per planting slot.
      const bits = scatter(key + Math.imul(s + 1, 0x9e3779b9));
      const ru = ((bits & 255) / 255 - 0.5) * (0.95 / nx);
      const rv = (((bits >>> 8) & 255) / 255 - 0.5) * (0.95 / ny);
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
      const look = scatter(bits);
      const size = (look & 255) / 127.5 - 1;
      const shape = ((look >>> 8) & 255) / 127.5 - 1;
      const tone = ((look >>> 16) & 255) / 127.5 - 1;
      const mix = 0.60 * (look >>> 24) / 255 + 0.40 * stand;
      const birch = mix > (sp >= 2 ? 0.48 : 0.70);
      const pine = !birch && mix > (sp >= 2 ? 0.26 : 0.44);
      const tint = birch ? BIRCH : pine ? PINE : SPRUCE;
      const growth = (0.96 + 0.18 * sj / 255 + 0.19 * size) * (size < -0.65 ? 0.79 : 1);
      const radius = h0 * aspect * growth * (birch ? 1.30 : pine ? 1.14 : 1.07);
      iPos[wi*3] = cx;
      iPos[wi*3+1] = cy;
      iPos[wi*3+2] = bz0 + dz - sink;
      iSize[wi*2] = Math.max(0.6, radius);
      const height = Math.max(2, h0 * growth * (birch ? 0.88 : 1));
      iSize[wi*2+1] = height;
      iRot[wi] = (bits >>> 16) * (Math.PI * 2 / 65536);
      const light = 0.94 + tone * 0.21 + 0.10 * stand;
      const p = wi * 4;
      iFoliage[p] = tint[0] * light + 6 * shape;
      iFoliage[p+1] = tint[1] * light;
      iFoliage[p+2] = tint[2] * light - 4 * shape;
      iFoliage[p+3] = checkRoad ? 255 : 0;
      // Lower and shoulder heights, then the radii of those two rings.
      iProfile[p] = (birch ? 56 : pine ? 75 : 25) + 16 * shape;
      iProfile[p+1] = (birch ? 173 : pine ? 181 : 134) + 15 * shape;
      iProfile[p+2] = birch ? 164 + 17 * shape : pine ? 225 + 22 * shape : 255;
      iProfile[p+3] = birch ? 255 : pine ? 163 + 24 * shape : 124 + 19 * shape;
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
    const pad = Math.max(30, maxH);
    const bounds = [bxMin-pad, byMin-pad, bxMax+pad, byMax+pad];
    bin = { cellCx, cellCy, radius, maxH, bounds, instanceCount: wi, seedCount: m, iPos, iSize, iRot, iFoliage, iProfile };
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
  K_TREES = TREES_PER_SEED,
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
