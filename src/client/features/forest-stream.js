import { TREE_CELL } from './forest-protocol.js?v=4';

// A tree can reach beyond its seed square. Keep a safety margin for
// jitter, crowns and the next 100 m camera update, including behind us.
export const TREE_MARGIN = 200;
export function treeJobs(x, y, far, available, aheadX, aheadY) {
  const jobs = nearbyCells(x, y, far + 600, TREE_CELL, null, aheadX, aheadY);
  return jobs.filter(job => {
    const packCell = Math.floor(job.x * TREE_CELL / 4000) + '_' + Math.floor(job.y * TREE_CELL / 4000);
    if (available && !available.has(packCell)) return false;
    // Never start a speculative cell before one required by the current view.
    if (job.distance > far + TREE_MARGIN) job.priority += 10000;
    return true;
  }).sort((a,b) => a.priority-b.priority);
}

/** Distance to a square, including a buffer for jitter, rotation and the next
 * camera update. Always request all cells in range, even behind the camera. */
export function nearbyCells(x, y, range, size, available, aheadX = 0, aheadY = 0) {
  const cells = [];
  for (let i = Math.floor((x-range)/size); i <= Math.floor((x+range)/size); i++) {
    for (let j = Math.floor((y-range)/size); j <= Math.floor((y+range)/size); j++) {
      const key = i + '_' + j;
      if (available && !available.has(key)) continue;
      const dx = (i + 0.5) * size - x, dy = (j + 0.5) * size - y;
      const distance = Math.hypot(Math.max(0, Math.abs(dx)-size/2), Math.max(0, Math.abs(dy)-size/2));
      if (distance > range) continue;
      cells.push({ key, x: i, y: j, distance, priority: distance + 0.1 * Math.hypot(dx-aheadX, dy-aheadY) });
    }
  }
  return cells.sort((a, b) => a.priority - b.priority);
}

/** Keep the nearest cells. Pin the current view even if a high LOD slider
 * exceeds the spare cache budget. Never evict and requeue a visible cell. */
export function trimCells(cache, wanted, maxBytes, dispose) {
  let bytes = 0;
  for (const item of cache.values()) bytes += item.bytes;
  for (const [key, item] of cache) {
    if (wanted.has(key)) continue;
    if (bytes <= maxBytes && cache.size <= wanted.size + 8) break;
    dispose(item);
    cache.delete(key);
    bytes -= item.bytes;
  }
  return bytes;
}
