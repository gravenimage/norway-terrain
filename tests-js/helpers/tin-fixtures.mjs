/**
 * Builds a minimal synthetic OSM2 buffer with the same layout osm_fetch.py writes
 * (see its "binary OSM2 layout" comment): magic, nGroups, centerX/Y, then per group
 * uint8 cls + 3 pad bytes + uint32 vertexCount + float32[vertexCount][3] (x, y, z),
 * vertices already paired consecutively into segments (a,b,a,b,...).
 */
export function buildOsm2Buffer(groups, { centerX = 25000, centerY = 6570000 } = {}) {
  const parts = [];
  const header = Buffer.alloc(4 + 4 + 8 + 8);
  header.write('OSM2', 0, 'ascii');
  header.writeUInt32LE(groups.length, 4);
  header.writeDoubleLE(centerX, 8);
  header.writeDoubleLE(centerY, 16);
  parts.push(header);

  for (const { cls, verts } of groups) {
    const n = verts.length; // number of (x,y,z) vertices
    const groupHeader = Buffer.alloc(4 + 4);
    groupHeader.writeUInt8(cls, 0);
    groupHeader.writeUInt32LE(n, 4);
    parts.push(groupHeader);
    const vertBuf = Buffer.alloc(n * 3 * 4);
    for (let i = 0; i < n; i += 1) {
      vertBuf.writeFloatLE(verts[i][0], (i * 3 + 0) * 4);
      vertBuf.writeFloatLE(verts[i][1], (i * 3 + 1) * 4);
      vertBuf.writeFloatLE(verts[i][2], (i * 3 + 2) * 4);
    }
    parts.push(vertBuf);
  }

  const combined = Buffer.concat(parts);
  // Return a plain ArrayBuffer view matching what fetch(...).arrayBuffer() would hand back.
  return combined.buffer.slice(combined.byteOffset, combined.byteOffset + combined.byteLength);
}

export function tinScenery() {
  // One house, tree and road segment, with no exclusion polygons.
  const house = Buffer.alloc(8 + 32);
  house.write('BLD1');
  house.writeUInt32LE(1, 4);
  new Float32Array(house.buffer, 8, 7).set([-38760, -17796, 300, 8, 6, 4, 0]);
  const tree = Buffer.alloc(8 + 24);
  tree.write('TRE2');
  tree.writeUInt32LE(1, 4);
  new Float32Array(tree.buffer, 8, 4).set([-38740, -17796, 300, 10]);
  const road = Buffer.from(buildOsm2Buffer([
    { cls: 0, verts: [[-38800, -17850, 300], [-38700, -17800, 300]] },
  ]));
  const footprints = Buffer.alloc(32);
  footprints.write('FPR1');
  footprints.writeUInt32LE(1, 4);
  footprints.writeFloatLE(4000, 28);
  return { buildings: house, forest: tree, osm: road, footprints };
}
