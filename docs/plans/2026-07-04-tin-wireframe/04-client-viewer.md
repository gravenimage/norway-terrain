# Package D — Client Viewer (`tin.html` + `src/tin/`)

> Read `00-overview.md` first. Depends on Package C for real tiles (the
> Byrkjedal subset is enough for all of D); the parser (D1) needs only the
> TIN1 format spec and can start immediately.

## Ground rules

- New entry point `tin.html`; **do not touch `viewer.html`** or `src/client/`
  behaviour. Read-only reuse of `src/client/` modules is allowed where they
  fit without modification; copy-and-trim otherwise (note the source in a
  comment).
- Same stack conventions as the existing client: ES modules, no build step,
  Three.js 0.160.0 via the same CDN importmap as `viewer.html:110-121`
  (`three` + `three/addons/`), `MapControls` for navigation.
- Factory-function style (`create*`/`attach*`) per
  `docs/client-architecture.md`; pure logic must be importable in Node for
  `node --test`.

## Modules

### D1. `src/tin/tin-parse.js` — pure TIN1 parser (Node-testable)

```js
export function parseTin1(arrayBuffer) -> {
  z, x, y, originX, originY, tileSize, zMin, zMax, nVerts, nTris, flags,
  qx: Uint16Array, qy: Uint16Array, zArr: Float32Array,
  vflags: Uint8Array, tri: Uint16Array, mat: Uint8Array
}
```

DataView reads per the overview layout; validate magic/version; respect the
three 4-byte padding points (after vflags, after tri, after mat). Throw
`Error('tin1: ...')` with a specific message on any mismatch, including a
byte-length check computed from nVerts/nTris (catches truncation).

### D2. `src/tin/tin-geometry.js` — expansion (pure, Node-testable)

```js
export function expandTile(parsed, centerX, centerY) -> {
  position: Float32Array,   // nTris*9, centred world, z REAL metres
  bary:     Float32Array,   // nTris*9, (1,0,0),(0,1,0),(0,0,1) per tri
  matv:     Float32Array,   // nTris*3, material id per corner (flat per tri)
  normal:   Float32Array,   // nTris*9, flat per-tri normals (z-up, unexaggerated)
  counts:   { tris, skirtTris }
}
```

Non-indexed on purpose: barycentric wireframe and per-triangle flat materials
need unshared corners; tiles are ≤ 45k verts so the memory cost is fine.
Dequantize: `x = originX + qx/65535*tileSize − centerX` (same for y).
Exaggeration is NOT baked here — it's a shader uniform, so the exag slider
needs no rebuilds.

### D3. `src/tin/tin-material.js` — one ShaderMaterial for everything

Uniforms: `uExag`, `uMode` (0 wire-only, 1 fill, 2 fill+wire), `uPalette`
(vec3[12], indexed 0–10 + skirt slot 11), `uFogColor/uFogNear/uFogFar`,
`uSun` (fill-mode lambert using the flat normals; normal.z is *not*
re-scaled by exag — acceptable for this phase, note it).

Vertex shader: `pos = vec3(position.xy, position.z * uExag)`; pass
`vBary`, `vMat` (flat-ish: identical at all 3 corners), `vWorld`. Include the
logdepth chunks exactly like the existing shaders
(`#include <logdepthbuf_pars_vertex>` etc.) with
`logarithmicDepthBuffer: true` on the renderer, matching `viewer.html`.

Fragment:
```glsl
float edge = 1.0 - smoothstep(0.0, 1.5, min(vBary.x, min(vBary.y, vBary.z)) / fwidth(min(vBary.x, min(vBary.y, vBary.z))));
int m = int(vMat + 0.5);
vec3 base = palette(m);
if (m == 255) { if (uMode < 0.5) discard; base = vec3(0.08); }
// uMode 0: color = base lines on near-black; discard when edge < 0.01
// uMode 1: lambert-shaded fill, no lines
// uMode 2: fill mixed toward line color by edge
```
(Implement `palette(m)` as a chain of comparisons or a 12×1 DataTexture —
comparisons are simpler and only 12 branches; mat 255 handled separately.)

Fog: mix to `uFogColor` by distance as in `terrain-shader.js:256`.

### D4. `src/tin/tin-source.js` — fetch, cache, availability

- Loads `tin/meta.json` once; builds `Set` per z from `tiles` index —
  `has(z,x,y)` gate, zero 404s.
- `request(z,x,y)`: in-flight dedupe (Map of promises), `fetch` →
  `parseTin1` → `expandTile` → `THREE.BufferGeometry` (+ one shared material);
  LRU cache of built meshes, capacity 300 tiles; evicted tiles dispose
  geometry; in-flight requests carry `AbortController`, aborted on evict of a
  never-drawn pending tile.
- Parse+expand on the main thread first (tiles are ~0.5–3 MB; measure);
  if a frame spike > 8 ms shows up in the HUD timings, move parse+expand into
  a Worker as a follow-up (pattern: `src/client/workers/forest-worker.js`).

### D5. `src/tin/tin-lod.js` — traversal + substitution

Adapt the SSE quadtree pattern of `src/client/terrain/terrain-lod.js` (visit,
projectedSizePx, frustum box including `zMax·uExag`), with async availability:

1. `visit()` produces the **desired set**: refine while
   `projectedSizePx / 64 > ssePx` and `z < maxZ` and children exist in the
   index (a desired tile always exists in the index by construction — recurse
   only into children present in `meta.tiles`; if a child is absent, the
   parent stays desired).
2. For each desired tile: if cached → candidate; else `request()` it and walk
   UP to the nearest cached ancestor as candidate.
3. **Dedupe cover:** sort candidates by z ascending; keep a candidate only if
   none of its ancestors was kept. Result: a non-overlapping cover, coarse
   while loading, sharpening as fetches land (no z-fighting in fill mode).
4. Set mesh.visible on the kept set; everything else invisible.

### D6. `src/tin/tin-app.js` + `tin.html`

Bootstrap mirroring `viewer.html`'s skeleton (HUD panel, help panel, same CSS
feel; keep the collapsible `<details>` pattern):

- Renderer (`logarithmicDepthBuffer: true`, dark background `#0a0e16`),
  MapControls, camera start: same default pose logic as viewer over the
  Byrkjedal valley for dev (hardcode a sensible position; e.g. centred coords
  of the subset bbox centre, alt 3000 m, looking north — refine by eye).
- UI controls (ids in `tin.html`):
  - `mode` select: wire / fill / fill+wire (default wire)
  - `exag` range 0.5–3 step 0.05 default 1.4
  - `sse` range 1–16 step 0.5 default 3
  - `maxz` range 0–6 default 6 (level cap, handy for debugging LODs)
  - legend: static color swatches for the material table (from overview)
  - HUD: tiles drawn / verts drawn / cache size / fps (reuse the `#hud`
    markup pattern)
- Per-frame: controls.update → frustum update → `tinLod.update()` → render.
- `window.__tin = { stats }` exposing `{ drawn, verts, cacheSize, fps }` for
  the Playwright smoke test.

## Tasks

- [ ] **D1: parser + geometry tests first.**
  `tests-js/tin-parse.test.mjs`: build a fixture ArrayBuffer **in the test**
  (DataView writes: 2 triangles, 4 verts, one mat 0 + one mat 7, with correct
  padding), assert every parsed field, then `expandTile` output lengths,
  dequantized coords (corner qx=0 → originX−centerX; qx=65535 → +tileSize),
  bary layout, matv replication, and a truncated-buffer throw.
  Then implement `tin-parse.js` + `tin-geometry.js` until green:
  `node --test tests-js/tin-parse.test.mjs`.
  Commit: `feat(tin-client): TIN1 parser and geometry expansion`.
- [ ] **D2: material + source + lod.** Implement D3–D5. Pure parts of D5
  (desired-set + dedupe-cover logic) go in exported functions tested in
  `tests-js/tin-lod.test.mjs` with a fake index/cache (no THREE import in the
  pure part — pass bounds/camera distance as plain data, following the
  testability pattern of `src/client/core/*`).
  Commit: `feat(tin-client): tile source, LOD cover, wireframe material`.
- [ ] **D3: app + page.** `tin.html` + `tin-app.js`. Manual check against the
  Byrkjedal subset (`uv run serve.py`, open `http://localhost:8000/tin.html`):
  wireframe renders, roads visible as colored flat bands, lake shorelines
  crisp, streams carved; mode/exag/sse controls live.
  Commit: `feat(tin-client): TIN wireframe viewer page`.
- [ ] **D4: smoke test.** `tests-js/tin-smoke.test.mjs` (model:
  `tests-js/viewer-smoke.test.mjs`): serve root, open `tin.html`, wait until
  `window.__tin.stats.drawn > 0` (10 s timeout), assert no pageerrors, save a
  screenshot artifact. Add `test:tin` script to `package.json` (do NOT add to
  the default `test` chain until the full-region build exists).
  Commit: `test(tin-client): headless smoke for TIN viewer`.

## Acceptance

- `node --test tests-js/tin-parse.test.mjs tests-js/tin-lod.test.mjs` green.
- Smoke test green against the subset build.
- Wire mode: skirts invisible; fill mode: no holes at cross-z seams when
  orbiting the subset area.
- Exag slider changes relief with no tile rebuilds (uniform-only).
