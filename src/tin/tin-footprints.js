/**
 * @file Pure FPR1 parser + even-odd point-in-polygon "blocked" query for the
 * footprints.bin placement asset (see docs/plans/2026-07-04-tin-wireframe/
 * 00-overview.md "Binary format: FPR1"). No THREE import — importable under
 * plain `node --test`, matching tin-parse.js's convention. Buildings and trees
 * (tin-buildings.js, tin-trees.js) call blockedAt() at load/cell-build time to
 * drop instances whose centre falls inside a road/water polygon; this module
 * owns only the parse + point-in-polygon math, no fetch/THREE side effects.
 */

const MAGIC = 'FPR1';
// magic(4) + version(4) + nCells(4) + centerX(8) + centerY(8) + cellSize(4)
const HEADER_SIZE = 32;

/** Minimal ASCII magic check without any THREE/DOM dependency. */
function checkMagic(view) {
  let actual = '';
  for (let i = 0; i < 4; i += 1) actual += String.fromCharCode(view.getUint8(i));
  if (actual !== MAGIC) {
    throw new Error(`tin-footprints: expected magic ${MAGIC}, got ${actual}`);
  }
}

/**
 * Parses an FPR1 ArrayBuffer into `{ version, centerX, centerY, cellSize, cells }`,
 * where `cells` is a Map keyed `"${kx}_${ky}"` to an array of
 * `{ kind, cls, flags, pts }` polygons (`pts` a zero-copy Float32Array view of
 * x,y pairs; the ring is implicitly closed — last vertex connects back to the
 * first, matching tin_build.py's write_fpr1). Layout mirrors write_fpr1
 * exactly (little-endian throughout, 4-byte aligned at every field boundary).
 */
export function parseFootprints(arrayBuffer) {
  if (!(arrayBuffer instanceof ArrayBuffer)) {
    throw new Error('tin-footprints: expected an ArrayBuffer');
  }
  if (arrayBuffer.byteLength < HEADER_SIZE) {
    throw new Error(`tin-footprints: buffer too short for header (${arrayBuffer.byteLength} bytes, need ${HEADER_SIZE})`);
  }
  const view = new DataView(arrayBuffer);
  checkMagic(view);
  const version = view.getUint32(4, true);
  const nCells = view.getUint32(8, true);
  const centerX = view.getFloat64(12, true);
  const centerY = view.getFloat64(20, true);
  const cellSize = view.getFloat32(28, true);

  let offset = HEADER_SIZE;
  const cells = new Map();
  for (let c = 0; c < nCells; c += 1) {
    if (offset + 12 > arrayBuffer.byteLength) {
      throw new Error('tin-footprints: truncated buffer reading cell header');
    }
    const kx = view.getInt32(offset, true); offset += 4;
    const ky = view.getInt32(offset, true); offset += 4;
    const nPolys = view.getUint32(offset, true); offset += 4;
    const polys = [];
    for (let p = 0; p < nPolys; p += 1) {
      if (offset + 8 > arrayBuffer.byteLength) {
        throw new Error('tin-footprints: truncated buffer reading poly header');
      }
      const kind = view.getUint8(offset);
      const cls = view.getUint8(offset + 1);
      const flags = view.getUint8(offset + 2);
      // byte offset+3 is a pad byte (unused).
      const nPts = view.getUint16(offset + 4, true);
      // bytes offset+6..7 are a pad uint16 (unused).
      offset += 8;
      const byteLen = nPts * 2 * 4;
      if (offset + byteLen > arrayBuffer.byteLength) {
        throw new Error('tin-footprints: truncated buffer reading poly points');
      }
      // offset is always a multiple of 4 here (every preceding field is itself
      // a multiple of 4 bytes), so a zero-copy Float32Array view is safe.
      const pts = new Float32Array(arrayBuffer, offset, nPts * 2);
      offset += byteLen;
      polys.push({ kind, cls, flags, pts });
    }
    cells.set(`${kx}_${ky}`, polys);
  }

  return { version, centerX, centerY, cellSize, cells };
}

/**
 * Even-odd point-in-polygon test against a closed ring stored as a flat
 * Float32Array of x,y pairs (the ring is implicitly closed: the last vertex
 * connects back to the first).
 */
function pointInRing(x, y, pts) {
  const n = pts.length / 2;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i, i += 1) {
    const xi = pts[i * 2], yi = pts[i * 2 + 1];
    const xj = pts[j * 2], yj = pts[j * 2 + 1];
    const intersects = (yi > y) !== (yj > y)
      && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

/**
 * Tests whether centred world point (x, y) falls inside any placement-blocking
 * polygon of its own cell (plain even-odd point-in-polygon, per
 * 00-overview.md's "Placement rule for future consumers"). Polygons that span
 * multiple cells are pre-clipped per-cell by the offline builder, so only the
 * point's own cell needs to be checked (no cross-cell leakage).
 */
export function blockedAt(parsed, x, y) {
  const kx = Math.floor(x / parsed.cellSize);
  const ky = Math.floor(y / parsed.cellSize);
  const polys = parsed.cells.get(`${kx}_${ky}`);
  if (!polys || !polys.length) return false;
  for (const poly of polys) {
    if (pointInRing(x, y, poly.pts)) return true;
  }
  return false;
}

/**
 * Fetch-and-parse wrapper matching tin-roadgrid.js's createTinRoadGrid
 * convention: returns `{ ready, blockedAt }` immediately, with `blockedAt`
 * reporting "not blocked" until (or unless) the fetch/parse succeeds — so
 * buildings/trees degrade to "nothing culled" instead of throwing when
 * footprints.bin is missing (mirrors tin-app.js's "never let a missing
 * optional asset break bootstrap" convention).
 */
export function createTinFootprints({ url = 'footprints.bin', fetchImpl = fetch } = {}) {
  let parsed = null;

  const ready = (async () => {
    let buffer;
    try {
      const res = await fetchImpl(url);
      if (!res.ok) throw new Error(`fetch ${url} -> ${res.status}`);
      buffer = await res.arrayBuffer();
    } catch (e) {
      console.warn('tin-footprints: footprints.bin not loaded:', e);
      return;
    }
    try {
      parsed = parseFootprints(buffer);
    } catch (e) {
      console.warn('tin-footprints: failed to parse footprints.bin:', e);
      parsed = null;
    }
  })();

  return {
    ready,
    blockedAt(x, y) {
      if (!parsed) return false;
      return blockedAt(parsed, x, y);
    },
  };
}
