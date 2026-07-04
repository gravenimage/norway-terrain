import assert from 'node:assert/strict';
import test from 'node:test';
import { parseFootprints, blockedAt, createTinFootprints } from '../src/tin/tin-footprints.js';

/**
 * Builds a minimal synthetic FPR1 buffer with the same layout tin_build.py's
 * write_fpr1 emits (00-overview.md "Binary format: FPR1"): magic, version,
 * nCells, centerX/Y, cellSize, then per cell int32 kx/ky + uint32 nPolys, then
 * per poly uint8 kind/cls/flags/pad + uint16 nPts/pad2 + float32 x,y pairs
 * (ring NOT repeating the closing point, matching the on-disk convention).
 */
function buildFpr1Buffer(cellsByKey, { centerX = 25000, centerY = 6570000, cellSize = 4000 } = {}) {
  const entries = Object.entries(cellsByKey);
  const parts = [];
  const header = Buffer.alloc(HEADER_SIZE());
  header.write('FPR1', 0, 'ascii');
  header.writeUInt32LE(1, 4);
  header.writeUInt32LE(entries.length, 8);
  header.writeDoubleLE(centerX, 12);
  header.writeDoubleLE(centerY, 20);
  header.writeFloatLE(cellSize, 28);
  parts.push(header);

  for (const [key, polys] of entries) {
    const [kx, ky] = key.split('_').map(Number);
    const cellHeader = Buffer.alloc(12);
    cellHeader.writeInt32LE(kx, 0);
    cellHeader.writeInt32LE(ky, 4);
    cellHeader.writeUInt32LE(polys.length, 8);
    parts.push(cellHeader);
    for (const poly of polys) {
      const { kind, cls = 0, flags = 0, pts } = poly;
      const polyHeader = Buffer.alloc(8);
      polyHeader.writeUInt8(kind, 0);
      polyHeader.writeUInt8(cls, 1);
      polyHeader.writeUInt8(flags, 2);
      polyHeader.writeUInt8(0, 3);
      polyHeader.writeUInt16LE(pts.length, 4);
      polyHeader.writeUInt16LE(0, 6);
      parts.push(polyHeader);
      const ptsBuf = Buffer.alloc(pts.length * 8);
      pts.forEach(([x, y], i) => {
        ptsBuf.writeFloatLE(x, i * 8);
        ptsBuf.writeFloatLE(y, i * 8 + 4);
      });
      parts.push(ptsBuf);
    }
  }
  const combined = Buffer.concat(parts);
  return combined.buffer.slice(combined.byteOffset, combined.byteOffset + combined.byteLength);
}

function HEADER_SIZE() { return 32; }

// A rectangular road corridor entirely inside cell (0,0) at the default 4000 m cellSize.
const ROAD_POLY_PTS = [[10, -5], [90, -5], [90, 5], [10, 5]];
// A rectangular lake sitting inside cell (1,0) (x in [4000,8000)).
const LAKE_POLY_PTS = [[4100, 100], [4900, 100], [4900, 900], [4100, 900]];

test('parseFootprints reads header fields and cell/poly structure', () => {
  const buf = buildFpr1Buffer({
    '0_0': [{ kind: 1, cls: 0, flags: 0, pts: ROAD_POLY_PTS }],
  });
  const parsed = parseFootprints(buf);
  assert.equal(parsed.version, 1);
  assert.equal(parsed.centerX, 25000);
  assert.equal(parsed.centerY, 6570000);
  assert.equal(parsed.cellSize, 4000);
  assert.equal(parsed.cells.size, 1);
  const polys = parsed.cells.get('0_0');
  assert.equal(polys.length, 1);
  assert.equal(polys[0].kind, 1);
  assert.equal(polys[0].cls, 0);
  assert.equal(polys[0].pts.length, ROAD_POLY_PTS.length * 2);
  assert.deepEqual(Array.from(polys[0].pts), ROAD_POLY_PTS.flat());
});

test('parseFootprints rejects a buffer with the wrong magic', () => {
  const bad = Buffer.alloc(32);
  bad.write('XXXX', 0, 'ascii');
  assert.throws(
    () => parseFootprints(bad.buffer.slice(bad.byteOffset, bad.byteOffset + bad.byteLength)),
    /magic/,
  );
});

test('blockedAt: even-odd point-in-polygon inside/outside a road corridor', () => {
  const buf = buildFpr1Buffer({ '0_0': [{ kind: 1, cls: 0, flags: 0, pts: ROAD_POLY_PTS }] });
  const parsed = parseFootprints(buf);
  assert.equal(blockedAt(parsed, 50, 0), true, 'centre of the road corridor is blocked');
  assert.equal(blockedAt(parsed, 50, 20), false, 'well outside the corridor (north) is not blocked');
  assert.equal(blockedAt(parsed, 5, 0), false, 'west of the corridor start is not blocked');
  assert.equal(blockedAt(parsed, 90.5, 0), false, 'just east of the corridor end is not blocked');
});

test('blockedAt: a lake polygon in a different cell does not leak into an empty neighbouring cell', () => {
  const buf = buildFpr1Buffer({
    '0_0': [{ kind: 1, cls: 0, flags: 0, pts: ROAD_POLY_PTS }],
    '1_0': [{ kind: 2, cls: 0, flags: 0, pts: LAKE_POLY_PTS }],
  });
  const parsed = parseFootprints(buf);

  // Inside the lake, in its own cell (1,0): blocked.
  assert.equal(blockedAt(parsed, 4500, 500), true, 'centre of the lake is blocked');
  // Outside the lake shape but still inside cell (1,0): not blocked.
  assert.equal(blockedAt(parsed, 4050, 3000), false, 'inside cell (1,0) but outside the lake shape');
  // A point in the road's cell (0,0), far from the road, is unaffected by the lake in (1,0).
  assert.equal(blockedAt(parsed, 500, 500), false, 'lake in a neighbouring cell must not block cell (0,0)');
  // A cell with no polygons at all.
  assert.equal(blockedAt(parsed, 20000, 20000), false, 'a cell absent from the file is never blocked');
});

test('createTinFootprints resolves blockedAt after fetch+parse succeeds', async () => {
  const buf = buildFpr1Buffer({ '0_0': [{ kind: 1, cls: 0, flags: 0, pts: ROAD_POLY_PTS }] });
  const svc = createTinFootprints({
    fetchImpl: async () => ({ ok: true, arrayBuffer: async () => buf }),
  });
  assert.equal(svc.blockedAt(50, 0), false, 'not blocked before the fetch resolves');
  await svc.ready;
  assert.equal(svc.blockedAt(50, 0), true);
  assert.equal(svc.blockedAt(50, 20), false);
});

test('createTinFootprints degrades to "never blocked" when the fetch fails or 404s', async () => {
  const notFound = createTinFootprints({ fetchImpl: async () => ({ ok: false, status: 404 }) });
  await notFound.ready;
  assert.equal(notFound.blockedAt(50, 0), false);

  const threw = createTinFootprints({ fetchImpl: async () => { throw new Error('network down'); } });
  await threw.ready;
  assert.equal(threw.blockedAt(50, 0), false);
});

test('createTinFootprints degrades gracefully on a corrupt buffer (bad magic)', async () => {
  const bad = Buffer.alloc(32);
  bad.write('XXXX', 0, 'ascii');
  const corruptBuf = bad.buffer.slice(bad.byteOffset, bad.byteOffset + bad.byteLength);
  const svc = createTinFootprints({
    fetchImpl: async () => ({ ok: true, arrayBuffer: async () => corruptBuf }),
  });
  await svc.ready;
  assert.equal(svc.blockedAt(50, 0), false);
});
