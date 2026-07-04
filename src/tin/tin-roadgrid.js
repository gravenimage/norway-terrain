/**
 * @file Loads `osm.bin` and builds the same road grid/refs/cls DataTextures the old
 * raster viewer builds (`src/client/overlays/roads.js`), so the TIN fragment shader
 * can reuse `src/client/shaders/road-mask-glsl.js`'s helpers unmodified to look up a
 * flat-corridor triangle's lateral distance to the nearest OSM centreline segment.
 * Per docs/plans/2026-07-04-tin-wireframe/06-shaded-viewer.md (F1): the parsing and
 * grid-packing logic is "lifted" (copied and adapted) rather than imported, so
 * src/tin/ carries no runtime dependency on src/client/ for its road system, and so
 * the pure parts (buffer parsing, texture-packing dimensions) stay importable under
 * plain `node --test` exactly like tin-parse.js. The uniform *keys* below intentionally
 * match `src/client/rendering/uniform-bundles.js`'s `createSharedRoadUniforms` shape
 * ("the old roadUniforms shape") so road-mask-glsl.js's GLSL needs no adaptation.
 */

// OSM2 road/kommune-boundary binary magic (see src/client/overlays/roads.js's ROAD_CONTRACT).
const OSM2_MAGIC = 'OSM2';

// Road class half-widths in metres, index 0..4 = motorway/trunk/primary/secondary/tertiary.
// Mirrors ROAD_HALF_W in both src/client/overlays/roads.js and 00-overview.md's road constants.
export const ROAD_HALF_W = [6.5, 5.0, 4.0, 3.25, 2.75];

/** Minimal ASCII magic check without any THREE/DOM dependency. */
function checkMagic(view, expected) {
  let actual = '';
  for (let i = 0; i < expected.length; i += 1) actual += String.fromCharCode(view.getUint8(i));
  if (actual !== expected) {
    throw new Error(`tin-roadgrid: expected magic ${expected}, got ${actual}`);
  }
}

/** Concatenates same-class Float32Array segment chunks into one contiguous buffer. */
function concatFloat32(chunks) {
  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Float32Array(total);
  let cursor = 0;
  for (const c of chunks) {
    out.set(c, cursor);
    cursor += c.length;
  }
  return out;
}

/**
 * Parses an OSM2 buffer into `{ centerX, centerY, segsByClass, totalSegs }`.
 * `segsByClass[0..4]` are Float32Array road segment endpoints `[ax, ay, bx, by, ...]`
 * for classes motorway/trunk/primary/secondary/tertiary. Kommune-boundary groups
 * (class 5) are skipped — out of scope for the TIN shaded viewer (06-shaded-viewer.md
 * "Out of scope": kommune boundaries). Pure function, no THREE — the same contract
 * as src/tin/tin-parse.js's parseTin1, so it is directly node-testable.
 */
export function parseOsmRoads(buffer) {
  const view = new DataView(buffer);
  checkMagic(view, OSM2_MAGIC);
  let off = 4;
  const nGroups = view.getUint32(off, true); off += 4;
  const centerX = view.getFloat64(off, true); off += 8;
  const centerY = view.getFloat64(off, true); off += 8;

  const segsByClass = [[], [], [], [], []];
  let totalSegs = 0;

  for (let g = 0; g < nGroups; g += 1) {
    const cls = view.getUint8(off); off += 4; // uint8 cls + 3 pad bytes
    const n = view.getUint32(off, true); off += 4;
    const verts = new Float32Array(buffer, off, n * 3);
    off += n * 3 * 4;
    if (cls >= 0 && cls <= 4) {
      const m = (n / 2) | 0; // n vertices form m 2-vertex segments (xyz each)
      const out = new Float32Array(m * 4);
      for (let k = 0; k < m; k += 1) {
        out[k * 4 + 0] = verts[k * 6 + 0];
        out[k * 4 + 1] = verts[k * 6 + 1];
        out[k * 4 + 2] = verts[k * 6 + 3];
        out[k * 4 + 3] = verts[k * 6 + 4];
      }
      segsByClass[cls] = segsByClass[cls].length
        ? concatFloat32([segsByClass[cls], out])
        : out;
      totalSegs += m;
    }
    // cls === 5 (kommune boundaries) and anything else: skip, buffer offset already advanced.
  }

  return { nGroups, centerX, centerY, segsByClass, totalSegs };
}

/** Compute fallback world bounds from parsed road segment endpoints. */
function boundsFromSegments(segsByClass) {
  let xMin = Infinity;
  let yMin = Infinity;
  let xMax = -Infinity;
  let yMax = -Infinity;
  for (const segs of segsByClass) {
    for (let i = 0; i < segs.length; i += 2) {
      const x = segs[i];
      const y = segs[i + 1];
      if (x < xMin) xMin = x;
      if (x > xMax) xMax = x;
      if (y < yMin) yMin = y;
      if (y > yMax) yMax = y;
    }
  }
  if (!Number.isFinite(xMin)) return { xMin: 0, yMin: 0, xMax: 1, yMax: 1 };
  return { xMin, yMin, xMax, yMax };
}

/**
 * Packs parsed road segments into the flat typed arrays that back the grid/refs/cls
 * DataTextures — pure (no THREE), so texture *dimensions* and packed values are
 * directly assertable under `node --test`. Mirrors buildRoadOverlay's grid-building
 * algorithm in src/client/overlays/roads.js (100 m cells, ≤128 refs/cell, RGBA float
 * refs texture 2048 columns wide) so the two systems produce identical grid semantics.
 */
export function buildRoadGridData(segsByClass, { cell = 100.0 } = {}) {
  const bounds = boundsFromSegments(segsByClass);
  const xMinC = bounds.xMin;
  const yMinC = bounds.yMin;
  const W = Math.max(1, bounds.xMax - bounds.xMin);
  const H = Math.max(1, bounds.yMax - bounds.yMin);
  const gridW = Math.ceil(W / cell);
  const gridH = Math.ceil(H / cell);

  let N = 0;
  for (let cls = 0; cls < 5; cls += 1) N += (segsByClass[cls].length / 4) | 0;

  const segAx = new Float32Array(N);
  const segAy = new Float32Array(N);
  const segBx = new Float32Array(N);
  const segBy = new Float32Array(N);
  const segCls = new Uint8Array(N);
  {
    let i = 0;
    for (let cls = 0; cls < 5; cls += 1) {
      const arr = segsByClass[cls];
      const m = (arr.length / 4) | 0;
      for (let k = 0; k < m; k += 1) {
        segAx[i] = arr[k * 4 + 0];
        segAy[i] = arr[k * 4 + 1];
        segBx[i] = arr[k * 4 + 2];
        segBy[i] = arr[k * 4 + 3];
        segCls[i] = cls;
        i += 1;
      }
    }
  }

  const cellCount = gridW * gridH;
  const cells = new Array(cellCount);
  for (let i = 0; i < cellCount; i += 1) cells[i] = [];
  let maxCellCount = 0;
  for (let i = 0; i < N; i += 1) {
    const cls = segCls[i];
    const hw = ROAD_HALF_W[cls];
    const minX = Math.min(segAx[i], segBx[i]) - hw;
    const maxX = Math.max(segAx[i], segBx[i]) + hw;
    const minY = Math.min(segAy[i], segBy[i]) - hw;
    const maxY = Math.max(segAy[i], segBy[i]) + hw;
    let cx0 = Math.floor((minX - xMinC) / cell);
    let cx1 = Math.floor((maxX - xMinC) / cell);
    let cy0 = Math.floor((minY - yMinC) / cell);
    let cy1 = Math.floor((maxY - yMinC) / cell);
    if (cx1 < 0 || cy1 < 0 || cx0 >= gridW || cy0 >= gridH) continue;
    if (cx0 < 0) cx0 = 0;
    if (cx1 >= gridW) cx1 = gridW - 1;
    if (cy0 < 0) cy0 = 0;
    if (cy1 >= gridH) cy1 = gridH - 1;
    for (let cy = cy0; cy <= cy1; cy += 1) {
      for (let cx = cx0; cx <= cx1; cx += 1) {
        cells[cy * gridW + cx].push(i);
      }
    }
  }

  let totalRefs = 0;
  for (let c = 0; c < cellCount; c += 1) {
    const n = cells[c].length;
    if (n > maxCellCount) maxCellCount = n;
    totalRefs += n;
  }

  const refsTexW = 2048;
  const refsTexH = Math.max(1, Math.ceil(totalRefs / refsTexW));
  const refsData = new Float32Array(refsTexW * refsTexH * 4);
  const clsData = new Uint8Array(refsTexW * refsTexH);
  const gridData = new Float32Array(gridW * gridH * 2);

  let p = 0;
  for (let c = 0; c < cellCount; c += 1) {
    const list = cells[c];
    gridData[c * 2 + 0] = p;
    gridData[c * 2 + 1] = list.length;
    let lim = list.length;
    if (lim > 128) {
      list.sort((a, b) => segCls[a] - segCls[b]);
      lim = 128;
      gridData[c * 2 + 1] = 128;
    }
    for (let kk = 0; kk < lim; kk += 1) {
      const idx = list[kk];
      refsData[p * 4 + 0] = segAx[idx];
      refsData[p * 4 + 1] = segAy[idx];
      refsData[p * 4 + 2] = segBx[idx];
      refsData[p * 4 + 3] = segBy[idx];
      clsData[p] = segCls[idx];
      p += 1;
    }
  }

  return {
    gridW, gridH, cell, xMinC, yMinC,
    refsTexW, refsTexH, totalRefs, maxCellCount, N,
    gridData, refsData, clsData,
  };
}

/**
 * Builds the shared road-grid uniform bundle including 1x1 dummy textures, matching
 * `src/client/rendering/uniform-bundles.js`'s `createSharedRoadUniforms` key-for-key
 * ("the old roadUniforms shape") so road-mask-glsl.js's declarations line up.
 */
export function createRoadGridUniforms(THREE) {
  const dummyGrid = new THREE.DataTexture(new Float32Array([0, 0]), 1, 1, THREE.RGFormat, THREE.FloatType);
  dummyGrid.minFilter = THREE.NearestFilter;
  dummyGrid.magFilter = THREE.NearestFilter;
  dummyGrid.needsUpdate = true;
  const dummyRefs = new THREE.DataTexture(new Float32Array([0, 0, 0, 0]), 1, 1, THREE.RGBAFormat, THREE.FloatType);
  dummyRefs.minFilter = THREE.NearestFilter;
  dummyRefs.magFilter = THREE.NearestFilter;
  dummyRefs.needsUpdate = true;
  const dummyCls = new THREE.DataTexture(new Uint8Array([0]), 1, 1, THREE.RedFormat, THREE.UnsignedByteType);
  dummyCls.minFilter = THREE.NearestFilter;
  dummyCls.magFilter = THREE.NearestFilter;
  dummyCls.needsUpdate = true;
  return {
    uRoadGrid: { value: dummyGrid },
    uRoadRefs: { value: dummyRefs },
    uRoadCls: { value: dummyCls },
    uRoadOrigin: { value: new THREE.Vector2(0, 0) },
    uRoadCell: { value: 100.0 },
    uRoadGridDims: { value: new THREE.Vector2(1, 1) },
    uRoadRefsDims: { value: new THREE.Vector2(1, 1) },
    uRoadShow: { value: 1.0 },
    uRoadReady: { value: 0.0 },
  };
}

/**
 * Fetches `osm.bin`, parses it, packs the grid, and writes the result into an
 * already-created uniforms bundle's `.value`s in place (so any material that shares
 * these uniform objects by reference sees the update — same convention as
 * uniform-bundles.js's other loaders). Returns `{ uniforms, ready }`, `ready` a
 * Promise that resolves once textures are populated (or resolves anyway, leaving
 * `uRoadReady` at 0, if osm.bin is missing/unparseable — mirrors tin-app.js's
 * "never let a missing optional asset break bootstrap" convention).
 */
export function createTinRoadGrid({ THREE, url = 'osm.bin', fetchImpl = fetch } = {}) {
  const uniforms = createRoadGridUniforms(THREE);

  const ready = (async () => {
    let buffer;
    try {
      const res = await fetchImpl(url);
      if (!res.ok) throw new Error(`fetch ${url} -> ${res.status}`);
      buffer = await res.arrayBuffer();
    } catch (e) {
      console.warn('tin-roadgrid: osm.bin not loaded:', e);
      return;
    }

    let parsed;
    let packed;
    try {
      parsed = parseOsmRoads(buffer);
      packed = buildRoadGridData(parsed.segsByClass);
    } catch (e) {
      console.warn('tin-roadgrid: failed to parse osm.bin:', e);
      return;
    }

    const gridTex = new THREE.DataTexture(packed.gridData, packed.gridW, packed.gridH, THREE.RGFormat, THREE.FloatType);
    gridTex.minFilter = THREE.NearestFilter;
    gridTex.magFilter = THREE.NearestFilter;
    gridTex.wrapS = THREE.ClampToEdgeWrapping;
    gridTex.wrapT = THREE.ClampToEdgeWrapping;
    gridTex.needsUpdate = true;

    const refsTex = new THREE.DataTexture(packed.refsData, packed.refsTexW, packed.refsTexH, THREE.RGBAFormat, THREE.FloatType);
    refsTex.minFilter = THREE.NearestFilter;
    refsTex.magFilter = THREE.NearestFilter;
    refsTex.wrapS = THREE.ClampToEdgeWrapping;
    refsTex.wrapT = THREE.ClampToEdgeWrapping;
    refsTex.needsUpdate = true;

    const clsTex = new THREE.DataTexture(packed.clsData, packed.refsTexW, packed.refsTexH, THREE.RedFormat, THREE.UnsignedByteType);
    clsTex.minFilter = THREE.NearestFilter;
    clsTex.magFilter = THREE.NearestFilter;
    clsTex.wrapS = THREE.ClampToEdgeWrapping;
    clsTex.wrapT = THREE.ClampToEdgeWrapping;
    clsTex.needsUpdate = true;

    uniforms.uRoadGrid.value = gridTex;
    uniforms.uRoadRefs.value = refsTex;
    uniforms.uRoadCls.value = clsTex;
    uniforms.uRoadOrigin.value.set(packed.xMinC, packed.yMinC);
    uniforms.uRoadCell.value = packed.cell;
    uniforms.uRoadGridDims.value.set(packed.gridW, packed.gridH);
    uniforms.uRoadRefsDims.value.set(packed.refsTexW, packed.refsTexH);
    uniforms.uRoadReady.value = 1.0;

    console.log(`tin-roadgrid: ${parsed.totalSegs.toLocaleString()} segs · grid ${packed.gridW}x${packed.gridH} @ ${packed.cell}m · ${packed.totalRefs.toLocaleString()} refs · max ${packed.maxCellCount} segs/cell`);
    if (packed.maxCellCount > 128) console.warn(`tin-roadgrid: ${packed.maxCellCount} > 128 segs in some cell — overflow truncated`);
  })();

  return { uniforms, ready };
}
