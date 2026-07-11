/**
 * @file Tests for the TIN1 parser (tin-parse.js) and tile geometry expansion
 * (tin-geometry.js). The fixture is built in-test with raw DataView writes so the
 * byte layout — including the three 4-byte padding points after vflags, after tri,
 * and after mat — is pinned exactly to docs/plans/2026-07-04-tin-wireframe/00-overview.md.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

const NVERTS = 4;
const NTRIS = 2;
const HEADER_SIZE = 60;

const ORIGIN_X = 1000.0;
const ORIGIN_Y = 2000.0;
const TILE_SIZE = 500.0;

const QX = [0, 65535, 0, 65535];
const QY = [0, 0, 65535, 65535];
const ZVALS = [10.0, 20.0, 30.0, 40.0];
const VFLAGS = [1, 2, 0, 4];
const TRIS = [0, 1, 2, 1, 3, 2];
const MATS = [0, 7];

/**
 * Builds a minimal TIN1 fixture: 2 triangles over 4 verts (a unit quad split on the
 * diagonal), one terrain triangle (mat 0) and one lake triangle (mat 7). Byte offsets
 * are computed the same way tin-parse.js is expected to compute them, so the fixture
 * exercises all three alignment points even though only the final one (after mat, with
 * this exact vert/tri count) produces nonzero padding bytes.
 */
function buildFixture({ magic = 'TIN1', version = 1 } = {}) {
  const qxLen = NVERTS * 2;
  const qyLen = NVERTS * 2;
  const zLen = NVERTS * 4;
  const vflagsLen = NVERTS * 1;

  let offset = HEADER_SIZE + qxLen + qyLen + zLen + vflagsLen;
  const pad1 = (4 - (offset % 4)) % 4;
  offset += pad1;
  const triLen = NTRIS * 3 * 2;
  offset += triLen;
  const pad2 = (4 - (offset % 4)) % 4;
  offset += pad2;
  const matLen = NTRIS * 1;
  offset += matLen;
  const pad3 = (4 - (offset % 4)) % 4;
  const total = offset + pad3;

  const buf = new ArrayBuffer(total);
  const view = new DataView(buf);
  let o = 0;

  for (let i = 0; i < 4; i += 1) view.setUint8(o + i, magic.charCodeAt(i) || 0);
  o += 4;
  view.setUint32(o, version, true); o += 4;
  view.setUint32(o, 6, true); o += 4; // z
  view.setUint32(o, 26, true); o += 4; // x
  view.setUint32(o, 14, true); o += 4; // y
  view.setFloat64(o, ORIGIN_X, true); o += 8;
  view.setFloat64(o, ORIGIN_Y, true); o += 8;
  view.setFloat32(o, TILE_SIZE, true); o += 4;
  view.setFloat32(o, 10.0, true); o += 4; // zMin
  view.setFloat32(o, 40.0, true); o += 4; // zMax
  view.setUint32(o, NVERTS, true); o += 4;
  view.setUint32(o, NTRIS, true); o += 4;
  view.setUint32(o, 1, true); o += 4; // flags: has skirts
  assert.equal(o, HEADER_SIZE, 'header writer offset must match HEADER_SIZE');

  for (let i = 0; i < NVERTS; i += 1) { view.setUint16(o, QX[i], true); o += 2; }
  for (let i = 0; i < NVERTS; i += 1) { view.setUint16(o, QY[i], true); o += 2; }
  for (let i = 0; i < NVERTS; i += 1) { view.setFloat32(o, ZVALS[i], true); o += 4; }
  for (let i = 0; i < NVERTS; i += 1) { view.setUint8(o, VFLAGS[i]); o += 1; }
  o += pad1; // padding bytes are already zero from the ArrayBuffer initializer

  for (let i = 0; i < TRIS.length; i += 1) { view.setUint16(o, TRIS[i], true); o += 2; }
  o += pad2;

  for (let i = 0; i < MATS.length; i += 1) { view.setUint8(o, MATS[i]); o += 1; }
  o += pad3;

  assert.equal(o, total, 'fixture writer must fill the whole buffer');
  return buf;
}

test('parseTin1 reads every header field and payload array correctly', async () => {
  const { parseTin1 } = await import('../src/tin/tin-parse.js');
  const buf = buildFixture();
  const parsed = parseTin1(buf);

  assert.equal(parsed.z, 6);
  assert.equal(parsed.x, 26);
  assert.equal(parsed.y, 14);
  assert.equal(parsed.originX, ORIGIN_X);
  assert.equal(parsed.originY, ORIGIN_Y);
  assert.equal(parsed.tileSize, TILE_SIZE);
  assert.equal(parsed.zMin, 10.0);
  assert.equal(parsed.zMax, 40.0);
  assert.equal(parsed.nVerts, NVERTS);
  assert.equal(parsed.nTris, NTRIS);
  assert.equal(parsed.flags, 1);

  assert.deepEqual(Array.from(parsed.qx), QX);
  assert.deepEqual(Array.from(parsed.qy), QY);
  assert.deepEqual(Array.from(parsed.zArr), ZVALS);
  assert.deepEqual(Array.from(parsed.vflags), VFLAGS);
  assert.deepEqual(Array.from(parsed.tri), TRIS);
  assert.deepEqual(Array.from(parsed.mat), MATS);
});

test('parseTin1 throws on bad magic', async () => {
  const { parseTin1 } = await import('../src/tin/tin-parse.js');
  const buf = buildFixture({ magic: 'XXXX' });
  assert.throws(() => parseTin1(buf), /tin1: bad magic/);
});

test('parseTin1 throws on unsupported version', async () => {
  const { parseTin1 } = await import('../src/tin/tin-parse.js');
  const buf = buildFixture({ version: 2 });
  assert.throws(() => parseTin1(buf), /tin1: unsupported version/);
});

test('parseTin1 throws on a truncated buffer', async () => {
  const { parseTin1 } = await import('../src/tin/tin-parse.js');
  const buf = buildFixture();
  const truncated = buf.slice(0, buf.byteLength - 1);
  assert.throws(() => parseTin1(truncated), /tin1: truncated buffer/);
});

test('parseTin1 throws when the buffer is too short for the header', async () => {
  const { parseTin1 } = await import('../src/tin/tin-parse.js');
  const shortBuf = new ArrayBuffer(10);
  assert.throws(() => parseTin1(shortBuf), /tin1: buffer too short for header/);
});

test('expandTile produces correctly sized, dequantized, non-indexed corner arrays', async () => {
  const { parseTin1 } = await import('../src/tin/tin-parse.js');
  const { expandTile } = await import('../src/tin/tin-geometry.js');
  const parsed = parseTin1(buildFixture());

  const centerX = 100.0;
  const centerY = 200.0;
  const expanded = expandTile(parsed, centerX, centerY);

  assert.equal(expanded.position.length, NTRIS * 9);
  assert.equal(expanded.bary.length, NTRIS * 9);
  assert.equal(expanded.matv.length, NTRIS * 3);
  assert.equal(expanded.normal.length, NTRIS * 9);
  assert.deepEqual(expanded.counts, { tris: 2, skirtTris: 0 });

  // bary layout: (1,0,0),(0,1,0),(0,0,1) repeating per triangle.
  assert.deepEqual(
    Array.from(expanded.bary),
    [1, 0, 0, 0, 1, 0, 0, 0, 1, 1, 0, 0, 0, 1, 0, 0, 0, 1]
  );

  // matv replication: triangle 0 -> mat 0 at all 3 corners, triangle 1 -> mat 7.
  assert.deepEqual(Array.from(expanded.matv), [0, 0, 0, 7, 7, 7]);

  // Dequantized coordinates: x = originX + qx/65535*tileSize - centerX (same for y).
  // qx=0 -> originX - centerX; qx=65535 -> + tileSize exactly (65535/65535 === 1).
  const xLo = ORIGIN_X - centerX; // 900
  const xHi = ORIGIN_X - centerX + TILE_SIZE; // 1400
  const yLo = ORIGIN_Y - centerY; // 1800
  const yHi = ORIGIN_Y - centerY + TILE_SIZE; // 2300

  // Triangle 0 = verts [0,1,2]: (qx0,qy0)=(0,0), (qx1,qy1)=(65535,0), (qx2,qy2)=(0,65535)
  assert.deepEqual(
    Array.from(expanded.position.slice(0, 9)),
    [xLo, yLo, 10.0, xHi, yLo, 20.0, xLo, yHi, 30.0]
  );
  // Triangle 1 = verts [1,3,2]: (65535,0), (65535,65535), (0,65535)
  assert.deepEqual(
    Array.from(expanded.position.slice(9, 18)),
    [xHi, yLo, 20.0, xHi, yHi, 40.0, xLo, yHi, 30.0]
  );

  // Flat per-triangle normals: unit length, all 3 corners identical, z-up (positive z
  // component) for these two upward-facing, CCW-from-+Z triangles.
  for (const triStart of [0, 9]) {
    const nx = expanded.normal[triStart];
    const ny = expanded.normal[triStart + 1];
    const nz = expanded.normal[triStart + 2];
    const len = Math.hypot(nx, ny, nz);
    assert.ok(Math.abs(len - 1) < 1e-6, `normal must be unit length, got ${len}`);
    assert.ok(nz > 0, 'normal must point up (+z) for a CCW-from-+Z triangle');
    for (let c = 1; c < 3; c += 1) {
      assert.equal(expanded.normal[triStart + c * 3], nx);
      assert.equal(expanded.normal[triStart + c * 3 + 1], ny);
      assert.equal(expanded.normal[triStart + c * 3 + 2], nz);
    }
  }
});

test('expandTile counts skirt triangles by material id 255', async () => {
  const { parseTin1 } = await import('../src/tin/tin-parse.js');
  const { expandTile } = await import('../src/tin/tin-geometry.js');
  // Same fixture but recolor triangle 1 as a skirt triangle.
  const buf = buildFixture();
  const view = new DataView(buf);
  // mat array is the last 2 bytes before trailing padding; overwrite index 1 (0-based)
  // by locating it via the parser itself to avoid duplicating offset math.
  const parsed0 = parseTin1(buf);
  const matByteOffset = parsed0.mat.byteOffset;
  view.setUint8(matByteOffset + 1, 255);

  const parsed = parseTin1(buf);
  const expanded = expandTile(parsed, 0, 0);
  assert.deepEqual(expanded.counts, { tris: 2, skirtTris: 1 });
  assert.deepEqual(Array.from(expanded.matv), [0, 0, 0, 255, 255, 255]);
});

test('expandTileIndexed shares vertices within a material and splits material boundaries', async () => {
  const { parseTin1 } = await import('../src/tin/tin-parse.js');
  const { expandTileIndexed } = await import('../src/tin/tin-geometry.js');
  const parsed = parseTin1(buildFixture());
  const shared = expandTileIndexed({ ...parsed, mat: new Uint8Array([0, 0]) }, 0, 0);
  assert.equal(shared.position.length / 3, parsed.nVerts, 'same-material triangles share source vertices');

  const indexed = expandTileIndexed(parsed, 0, 0);

  assert.equal(indexed.index.length, parsed.nTris * 3);
  for (let t = 0; t < parsed.nTris; t += 1) {
    const expected = parsed.mat[t];
    for (let c = 0; c < 3; c += 1) {
      assert.equal(indexed.matv[indexed.index[t * 3 + c]], expected);
    }
  }
});
