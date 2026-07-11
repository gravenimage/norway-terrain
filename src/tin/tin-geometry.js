/**
 * @file Pure expansion of a parsed TIN1 tile into non-indexed corner arrays. No THREE
 * import — this module must be importable under plain `node --test`. Non-indexed on
 * purpose (see docs/plans/2026-07-04-tin-wireframe/04-client-viewer.md D2): barycentric
 * wireframe and per-triangle flat materials/normals need unshared corners.
 */

// Barycentric coordinates for the 3 corners of every triangle, in winding order.
const BARY0 = [1, 0, 0];
const BARY1 = [0, 1, 0];
const BARY2 = [0, 0, 1];

/**
 * Dequantizes a parsed TIN1 tile into flat, non-indexed THREE.BufferGeometry-ready
 * arrays: centred world position (real, unexaggerated z), per-corner barycentric
 * coordinates for wireframe shading, per-corner material id (flat within a triangle),
 * and flat per-triangle normals (z-up, computed from the unexaggerated position).
 * Exaggeration is intentionally not baked in here — it is a shader uniform so the
 * exag slider needs no rebuilds.
 */
export function expandTile(parsed, centerX, centerY) {
  const { qx, qy, zArr, tri, mat, originX, originY, tileSize, nTris } = parsed;

  const position = new Float32Array(nTris * 9);
  const bary = new Float32Array(nTris * 9);
  const matv = new Float32Array(nTris * 3);
  const normal = new Float32Array(nTris * 9);

  let skirtTris = 0;
  // Scratch corner coordinates for the current triangle, reused every iteration.
  const cx = [0, 0, 0];
  const cy = [0, 0, 0];
  const cz = [0, 0, 0];

  for (let t = 0; t < nTris; t += 1) {
    const triBase = t * 3;
    const outBase = t * 9;

    for (let c = 0; c < 3; c += 1) {
      const vi = tri[triBase + c];
      const x = originX + (qx[vi] / 65535) * tileSize - centerX;
      const y = originY + (qy[vi] / 65535) * tileSize - centerY;
      const z = zArr[vi];
      cx[c] = x;
      cy[c] = y;
      cz[c] = z;

      const o = outBase + c * 3;
      position[o] = x;
      position[o + 1] = y;
      position[o + 2] = z;

      const b = c === 0 ? BARY0 : c === 1 ? BARY1 : BARY2;
      bary[o] = b[0];
      bary[o + 1] = b[1];
      bary[o + 2] = b[2];

      matv[triBase + c] = mat[t];
    }

    if (mat[t] === 255) skirtTris += 1;

    // Flat per-triangle normal from the unexaggerated position (z-up, CCW seen from +Z).
    const ax = cx[1] - cx[0], ay = cy[1] - cy[0], az = cz[1] - cz[0];
    const bx = cx[2] - cx[0], by = cy[2] - cy[0], bz = cz[2] - cz[0];
    let nx = ay * bz - az * by;
    let ny = az * bx - ax * bz;
    let nz = ax * by - ay * bx;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len; ny /= len; nz /= len;

    for (let c = 0; c < 3; c += 1) {
      const o = outBase + c * 3;
      normal[o] = nx;
      normal[o + 1] = ny;
      normal[o + 2] = nz;
    }
  }

  return { position, bary, matv, normal, counts: { tris: nTris, skirtTris } };
}

/**
 * Builds an indexed surface representation for shaded/realistic rendering. Vertices
 * are shared within each material region and split only where a source vertex touches
 * triangles with different material ids, keeping per-triangle material interpolation
 * exact. Barycentric/flat-normal placeholders keep the shared all-modes shader's
 * attribute contract valid; modes that need their real values use expandTile instead.
 */
export function expandTileIndexed(parsed, centerX, centerY) {
  const {
    originX, originY, tileSize, nTris,
    qx, qy, zArr, tri, mat,
  } = parsed;

  const cornerCount = nTris * 3;
  const sourceVertex = new Uint32Array(cornerCount);
  const vertexMaterial = new Uint8Array(cornerCount);
  const cornerIndex = new Uint32Array(cornerCount);
  const lookup = new Map();
  let vertexCount = 0;
  let skirtTris = 0;

  for (let t = 0; t < nTris; t += 1) {
    const materialId = mat[t];
    if (materialId === 255) skirtTris += 1;
    for (let c = 0; c < 3; c += 1) {
      const corner = t * 3 + c;
      const vi = tri[corner];
      // TIN1 indices are uint16 and material ids uint8, so this numeric key is
      // collision-free and cheaper than allocating a string for every corner.
      const key = vi * 256 + materialId;
      let out = lookup.get(key);
      if (out === undefined) {
        out = vertexCount;
        lookup.set(key, out);
        sourceVertex[out] = vi;
        vertexMaterial[out] = materialId;
        vertexCount += 1;
      }
      cornerIndex[corner] = out;
    }
  }

  const position = new Float32Array(vertexCount * 3);
  const bary = new Float32Array(vertexCount * 3); // inactive in surface modes
  const matv = new Float32Array(vertexCount);
  const normal = new Float32Array(vertexCount * 3); // derivative normals are used
  for (let out = 0; out < vertexCount; out += 1) {
    const vi = sourceVertex[out];
    const o = out * 3;
    position[o] = originX + (qx[vi] / 65535) * tileSize - centerX;
    position[o + 1] = originY + (qy[vi] / 65535) * tileSize - centerY;
    position[o + 2] = zArr[vi];
    matv[out] = vertexMaterial[out];
    normal[o + 2] = 1;
  }

  const index = vertexCount <= 65535
    ? Uint16Array.from(cornerIndex)
    : cornerIndex;
  return {
    position, bary, matv, normal, index,
    counts: { tris: nTris, skirtTris, surfaceVerts: vertexCount },
  };
}
