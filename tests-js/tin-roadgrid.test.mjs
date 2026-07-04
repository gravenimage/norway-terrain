import assert from 'node:assert/strict';
import test from 'node:test';
import { parseOsmRoads, buildRoadGridData, ROAD_HALF_W } from '../src/tin/tin-roadgrid.js';

/**
 * Builds a minimal synthetic OSM2 buffer with the same layout osm_fetch.py writes
 * (see its "binary OSM2 layout" comment): magic, nGroups, centerX/Y, then per group
 * uint8 cls + 3 pad bytes + uint32 vertexCount + float32[vertexCount][3] (x, y, z),
 * vertices already paired consecutively into segments (a,b,a,b,...).
 */
function buildOsm2Buffer(groups, { centerX = 25000, centerY = 6570000 } = {}) {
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

test('parseOsmRoads reads class groups into segsByClass endpoint arrays', () => {
  // cls 0 (motorway): one 2-vertex segment from (0,0,0) to (100,0,0).
  // cls 4 (tertiary): one 2-vertex segment from (0,0,0) to (0,50,0).
  const buf = buildOsm2Buffer([
    { cls: 0, verts: [[0, 0, 0], [100, 0, 0]] },
    { cls: 4, verts: [[0, 0, 0], [0, 50, 0]] },
  ]);

  const parsed = parseOsmRoads(buf);
  assert.equal(parsed.nGroups, 2);
  assert.equal(parsed.centerX, 25000);
  assert.equal(parsed.centerY, 6570000);
  assert.equal(parsed.totalSegs, 2);

  assert.equal(parsed.segsByClass[0].length, 4);
  assert.deepEqual(Array.from(parsed.segsByClass[0]), [0, 0, 100, 0]);

  assert.equal(parsed.segsByClass[1].length, 0);
  assert.equal(parsed.segsByClass[2].length, 0);
  assert.equal(parsed.segsByClass[3].length, 0);

  assert.equal(parsed.segsByClass[4].length, 4);
  assert.deepEqual(Array.from(parsed.segsByClass[4]), [0, 0, 0, 50]);
});

test('parseOsmRoads skips kommune-boundary groups (class 5) but still advances the offset', () => {
  const buf = buildOsm2Buffer([
    { cls: 5, verts: [[0, 0, 0], [10, 10, 0]] },
    { cls: 2, verts: [[5, 5, 0], [15, 15, 0]] },
  ]);
  const parsed = parseOsmRoads(buf);
  assert.equal(parsed.totalSegs, 1);
  for (const cls of [0, 1, 3, 4]) assert.equal(parsed.segsByClass[cls].length, 0);
  assert.deepEqual(Array.from(parsed.segsByClass[2]), [5, 5, 15, 15]);
});

test('parseOsmRoads rejects a buffer with the wrong magic', () => {
  const bad = Buffer.from('XXXX0000000000000000000000');
  assert.throws(() => parseOsmRoads(bad.buffer.slice(bad.byteOffset, bad.byteOffset + bad.byteLength)), /magic/);
});

test('buildRoadGridData packs segments into grid/refs/cls arrays with expected dimensions', () => {
  // Two well-separated motorway segments 1000 m apart on the x-axis; with 100 m cells
  // this should span a grid several cells wide, and there should be exactly 2 refs.
  const segsByClass = [
    new Float32Array([0, 0, 200, 0, 1000, 0, 1200, 0]), // two class-0 segments (m=2)
    new Float32Array(0),
    new Float32Array(0),
    new Float32Array(0),
    new Float32Array(0),
  ];
  const packed = buildRoadGridData(segsByClass, { cell: 100 });

  assert.equal(packed.N, 2);
  let sumCounts = 0;
  for (let i = 1; i < packed.gridData.length; i += 2) sumCounts += packed.gridData[i];
  assert.equal(packed.totalRefs, sumCounts);
  assert.ok(packed.gridW >= Math.ceil(1200 / 100));
  assert.equal(packed.refsTexW, 2048);
  assert.ok(packed.refsTexH >= 1);
  assert.equal(packed.clsData.length, packed.refsTexW * packed.refsTexH);
  assert.equal(packed.refsData.length, packed.refsTexW * packed.refsTexH * 4);
  assert.equal(packed.gridData.length, packed.gridW * packed.gridH * 2);
  assert.ok(packed.maxCellCount >= 1);

  // The first packed ref's class must be a valid road class index.
  assert.ok(ROAD_HALF_W[packed.clsData[0]] !== undefined);
});

test('buildRoadGridData handles an empty road set without throwing', () => {
  const segsByClass = [new Float32Array(0), new Float32Array(0), new Float32Array(0), new Float32Array(0), new Float32Array(0)];
  const packed = buildRoadGridData(segsByClass, { cell: 100 });
  assert.equal(packed.N, 0);
  assert.equal(packed.totalRefs, 0);
  assert.equal(packed.gridW, 1);
  assert.equal(packed.gridH, 1);
});
