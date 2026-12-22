/** Resident forest worker. Keep the obstacle snapshot and a small seed cache.
 * Only the main thread queues work so camera changes supersede old requests. */
import { generateForestBins } from '../features/forest-generate.js?v=2';
import { parseForestBuffer } from '../features/forest-parse.js';
import { readAsset } from '../core/load.js';
import { FWR_READY, FWS_INIT, FWS_GENERATE, FWR_BIN, FWR_ERROR } from '../features/forest-protocol.js?v=2';

let obstacles, base;
const packs = new Map();

async function seeds(x, y) {
  const key = base ? Math.floor(x / 4) + '_' + Math.floor(y / 4) : 'full';
  let parsed = packs.get(key);
  if (!parsed) {
    const url = base ? new URL('trees_' + key + '.bin', base) : new URL('../../../forest.bin', import.meta.url);
    const buffer = await readAsset(url);
    parsed = parseForestBuffer(buffer);
    if (base) {
      const offset = 8 + parsed.n * parsed.recordBytes;
      if (buffer.byteLength !== offset + parsed.n * 4) throw new Error('Invalid forest pack');
      parsed.ids = new Uint32Array(buffer, offset, parsed.n);
    }
  }
  packs.delete(key);
  packs.set(key, parsed);
  if (packs.size > 6) packs.delete(packs.keys().next().value);
  return parsed;
}

self.onmessage = async ({ data }) => {
  if (data.type === FWS_INIT) {
    obstacles = data.obstacles;
    base = data.base;
    return;
  }
  if (data.type !== FWS_GENERATE) return;
  try {
    const parsed = await seeds(data.x, data.y);
    let bin = null;
    generateForestBins({
      parsed, cellKey: data.x * 100000 + data.y, obstacleState: obstacles,
      onBin: result => { bin = result; },
    });
    const transfer = bin ? [bin.iPos, bin.iSize, bin.iRot, bin.iCanopyA, bin.iCanopyB].map(a => a.buffer) : [];
    self.postMessage({ type: FWR_BIN, bin }, transfer);
  } catch (error) {
    self.postMessage({ type: FWR_ERROR, message: error.message });
  }
};
self.postMessage({ type: FWR_READY });
