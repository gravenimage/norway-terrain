/**
 * @file Pure parser for the TIN1 binary tile format (`tin/{z}/{x}/{y}.bin`). No THREE
 * import — this module must be importable under plain `node --test`. Layout and field
 * names follow docs/plans/2026-07-04-tin-wireframe/00-overview.md's "Binary format: TIN1"
 * section exactly (little-endian, three 4-byte padding points after vflags, tri, mat).
 */

const MAGIC = 'TIN1';
const SUPPORTED_VERSION = 1;

// magic(4) + version(4) + z,x,y(4*3) + originX,originY(8*2) + tileSize(4)
// + zMin,zMax(4*2) + nVerts,nTris(4*2) + flags(4)
const HEADER_SIZE = 60;

/**
 * Rounds a byte offset up to the next 4-byte boundary, matching the TIN1 format's three
 * padding points (after vflags, after tri, after mat).
 */
function align4(offset) {
  return (offset + 3) & ~3;
}

/**
 * Parses a TIN1 ArrayBuffer into its header fields and typed-array payload views.
 * Validates magic and version, and checks the buffer length against a size computed
 * from nVerts/nTris (including all three alignment paddings) so truncated downloads
 * throw instead of reading garbage or going out of bounds.
 */
export function parseTin1(arrayBuffer) {
  if (!(arrayBuffer instanceof ArrayBuffer)) {
    throw new Error('tin1: expected an ArrayBuffer');
  }
  if (arrayBuffer.byteLength < HEADER_SIZE) {
    throw new Error(`tin1: buffer too short for header (${arrayBuffer.byteLength} bytes, need ${HEADER_SIZE})`);
  }

  const view = new DataView(arrayBuffer);

  let magic = '';
  for (let i = 0; i < 4; i += 1) {
    magic += String.fromCharCode(view.getUint8(i));
  }
  if (magic !== MAGIC) {
    throw new Error(`tin1: bad magic "${magic}", expected "${MAGIC}"`);
  }

  const version = view.getUint32(4, true);
  if (version !== SUPPORTED_VERSION) {
    throw new Error(`tin1: unsupported version ${version}, expected ${SUPPORTED_VERSION}`);
  }

  const z = view.getUint32(8, true);
  const x = view.getUint32(12, true);
  const y = view.getUint32(16, true);
  const originX = view.getFloat64(20, true);
  const originY = view.getFloat64(28, true);
  const tileSize = view.getFloat32(36, true);
  const zMin = view.getFloat32(40, true);
  const zMax = view.getFloat32(44, true);
  const nVerts = view.getUint32(48, true);
  const nTris = view.getUint32(52, true);
  const flags = view.getUint32(56, true);

  // --- payload offsets (see TIN1 layout: qx, qy, z, vflags <pad4>, tri <pad4>, mat <pad4>) ---
  let offset = HEADER_SIZE;
  const qxOffset = offset;
  offset += nVerts * 2;
  const qyOffset = offset;
  offset += nVerts * 2;
  const zOffset = offset;
  offset += nVerts * 4;
  const vflagsOffset = offset;
  offset += nVerts * 1;
  offset = align4(offset);

  const triOffset = offset;
  offset += nTris * 3 * 2;
  offset = align4(offset);

  const matOffset = offset;
  offset += nTris * 1;
  offset = align4(offset);

  const expectedLength = offset;
  if (arrayBuffer.byteLength < expectedLength) {
    throw new Error(
      `tin1: truncated buffer — expected at least ${expectedLength} bytes for ${nVerts} verts / ${nTris} tris, got ${arrayBuffer.byteLength}`
    );
  }

  return {
    z,
    x,
    y,
    originX,
    originY,
    tileSize,
    zMin,
    zMax,
    nVerts,
    nTris,
    flags,
    // Zero-copy views: HEADER_SIZE (60) and every payload section length keep each of
    // these offsets aligned to its element size, so no slicing/copying is needed.
    qx: new Uint16Array(arrayBuffer, qxOffset, nVerts),
    qy: new Uint16Array(arrayBuffer, qyOffset, nVerts),
    zArr: new Float32Array(arrayBuffer, zOffset, nVerts),
    vflags: new Uint8Array(arrayBuffer, vflagsOffset, nVerts),
    tri: new Uint16Array(arrayBuffer, triOffset, nTris * 3),
    mat: new Uint8Array(arrayBuffer, matOffset, nTris),
  };
}
