# Package F — Shaded TIN Viewer: terrain shading, realistic roads, buildings, trees

> Read `00-overview.md` first (materials table, formats). This package brings
> the old raster viewer's visual identity onto the TIN viewer and adds the
> building/tree layers, adapted to the new geometry. Work packages F1→F2→F3
> run SEQUENTIALLY (they share `tin.html` / `src/tin/tin-app.js`).

## Design decisions (fixed — do not relitigate)

### Terrain shading (port, not reinvent)

Port the fragment palette from `src/client/shaders/terrain-shader.js` — the
Rogaland look lives there and must carry over exactly:
- `ramp(zReal)` elevation palette (5 stops, `terrain-shader.js:115-128`)
- bare-granite slope mix (`rockLo/rockHi`, smoothstep on slope, lines 152-157)
- snow above ~380-470 m on gentle slopes (lines 159-164)
- lambert `0.40 + 0.70 * diff` with `SUN` direction, fog mix (line 256),
  sea shading where the surface sits at z≈0 (line 166: `vec3(0.10,0.18,0.28)`)

Differences on the TIN:
- **Normals from fragment derivatives**: `N = normalize(cross(dFdx(vWorld), dFdy(vWorld)))`
  computed AFTER exaggeration is applied to vWorld in the vertex shader. Do
  NOT use the baked flat-normal attribute (it ignores the exag slider).
  `zReal = vWorld.z / uExag`.
- **Sea**: triangles with `zReal < 0.5` and near-flat N → sea colour. The TIN
  has no ocean layer; this paints the z=0 sheet convincingly.
- Per-triangle materials replace all raster-based feature painting:
  - mat 0 TERRAIN and mat 6 ROAD_BANK → full terrain palette (banks ARE
    terrain — cut faces go rocky automatically via the slope term).
  - mat 7 lake `#2b5d8f`, mat 8 river `#33689a`, mat 9 stream `#3d739f`,
    slightly darkened by the lambert term, plus a subtle fresnel-ish
    brightening at grazing angles (cheap: mix toward `#9db8cc` by
    `pow(1-abs(dot(V,N)),3)*0.35`). No animation this phase.
  - mat 10 WATER_BANK → wet gravel `#5c5a50` blended 50% with terrain colour.
  - mat 255 skirt: keep existing behaviour (hidden in wire mode; in shaded
    mode paint with terrain palette so seams stay invisible).

### Roads (the realism requirement)

Research notes (browser photo inspection unavailable this session — encoded
from Statens vegvesen marking standards (skiltforskriften) + route
knowledge; sources in RESULTS.md):
- Norway separates OPPOSING traffic with **yellow** lines; **white** is used
  for edge lines and same-direction separation.
- Rural 2-lane roads (E39 trunk sections, primary/secondary): dashed yellow
  centre line, solid white edge lines ~15 cm, narrow gravel shoulders.
- Narrow fylkesvei (< ~6 m carriageway — our tertiary, and mountain roads
  like Fv450's upper sections): **no centre line at all**, white edge lines
  only, often broken pavement edges; passing places.
- E39 Stavanger–Sandnes is 4-lane motorway (median barrier), but most of the
  corridor in our data is 2-lane trunk. We model ALL classes as single
  carriageways this phase (documented simplification).
- Asphalt is dark neutral grey, lighter when worn; shoulders are
  grey-brown gravel; mountain sections have rock cuts (our ROAD_BANK slope
  shading delivers this automatically).

Implementation — hybrid geometry+paint (the TIN gives the flat corridor,
the old app's spatial grid gives the *lateral position* needed for
markings):
1. New `src/tin/tin-roadgrid.js`: load `osm.bin`, build the SAME grid/refs/
   cls DataTextures the old app builds — lift the builder from
   `src/client/overlays/roads.js` (keep its texture layout byte-identical so
   `road-mask-glsl.js` helpers work unmodified). Export
   `{ uniforms, ready }` in the old `roadUniforms` shape.
2. In the TIN fragment shader (shaded mode, mats 1-5 only): use the
   `_roadMaskRefUV`/`_distSeg` helpers (import strings from
   `src/client/shaders/road-mask-glsl.js` or copy them verbatim) to get
   `dCentre` = distance to nearest centreline segment of the road grid.
   Then per class (halfW from `ROAD_HALF_W`):
   - asphalt base: cls 0/1 `#2f3033`, cls 2 `#36383a`, cls 3 `#3a3c3d`,
     cls 4 `#3f403f`; multiply by `0.92 + 0.16 * hash-grain` (lift the
     per-metre grain from `terrain-shader.js:241-242`).
   - centre line (cls 0-3 only, NOT tertiary): yellow `#d8b940`,
     `|dCentre| < 0.09` m, anti-aliased with fwidth. Solid (dash phase
     needs an along-road coordinate we don't carry — documented
     simplification; solid reads correctly beyond ~50 m).
   - edge lines (all classes): white `#d9dad8`, band
     `halfW-0.45 < dCentre < halfW-0.30`.
   - shoulder: `dCentre > halfW-0.30` → blend asphalt→gravel `#6a675e`.
   - lambert + fog same as terrain so roads sit in the scene.
3. Wire mode keeps flat material colours (existing behaviour untouched).

### Buildings

Reuse the old system nearly wholesale — it is already decoupled:
- Parser: import `parseBuildingsBuffer` from
  `src/client/features/buildings.js` directly (pure, no THREE).
- New `src/tin/tin-buildings.js`: lift the instanced-mesh construction from
  `createBuildingSystem.load()` (same attributes, same
  `makeHouseGeometry` import from `src/client/features/geometry-builders.js`,
  same PAL/roofFor — import them if exported, else copy), same per-8km-cell
  range/frustum culling, same `building-shader.js` material via
  `src/client/rendering/material-factory.js` if importable standalone, else
  instantiate the ShaderMaterial directly from the shader strings.
- **TIN adaptation**: instance z = `bz - 1.0` (sink 1 m: TIN surface deviates
  from the DEM by up to tol(z6)=0.75 m, and house geometry has no below-
  ground base). Buildings whose centre falls inside a kind-1/2/3/4 footprint
  polygon are SKIPPED at load (rare, but a house standing on a flattened
  corridor or carved stream looks broken).
- UI: `showBld` checkbox + range slider (default 22 km) in `tin.html`.

### Trees

The old forest system (16 sub-trees per seed, Web Worker, canopy far-mesh)
is more machinery than this phase needs. Lean adaptation:
- Parser: import `parseForestBuffer` from
  `src/client/features/forest-parse.js` (pure; handles TRE1/TRE2).
- New `src/tin/tin-trees.js`: ONE instanced tree per seed, using the
  cone+trunk instanced geometry and colour treatment from
  `src/client/shaders/tree-shader.js` (import the shader strings; copy the
  species colour tables from `forest-generate.js` where needed).
- Cells: reuse the parser's 4 km bins. Build cell meshes LAZILY when the
  camera comes within range (default 8 km, slider up to 20 km), LRU-dispose
  beyond 40 live cells. `forest.bin` is ~4.9 M seeds — never instantiate
  more than the live-cell subset.
- **Footprint culling**: new `src/tin/tin-footprints.js` — FPR1 parser
  (layout in `00-overview.md`) + `blockedAt(x, y)` point-in-polygon query
  against the point's cell (even-odd rule). Node-tested. At cell build time
  drop seeds with `blockedAt` true (roads/water) — this is the durable fix
  the old app's road-cuts design wanted (trees never on roads/water).
- z: `bz - 0.5` sink.
- UI: `showTrees` checkbox + range slider.

### Out of scope (document, don't build)

Canopy far-forest mesh, amenities, labels, kommune boundaries, road-trip
camera, dashed centre lines, dual-carriageway E39, animated water.

## Work packages

### F1 — shaded terrain + realistic roads
Files: `src/tin/tin-material.js` (extend: add `shaded` mode path),
`src/tin/tin-roadgrid.js` (new), `src/tin/tin-app.js` + `tin.html`
(mode select gains "shaded", make it the DEFAULT; wire roadgrid uniforms),
`tests-js/tin-roadgrid.test.mjs` (pure parts: osm.bin group parsing →
segment arrays; texture packing dimensions).
Verify: hard-refresh screenshot at the default camera — terrain shows the
green→heath→rock→snow ramp; Fv450 reads as grey asphalt with white edge
lines (no centre line — it's tertiary in the data... CHECK the class in
osm.bin and use whatever it actually is); lakes blue; wire mode unchanged.
Commit: `feat(tin-client): shaded mode — terrain palette port + marked roads`

### F2 — buildings + trees
Files: `src/tin/tin-buildings.js`, `src/tin/tin-trees.js`,
`src/tin/tin-footprints.js`, `tests-js/tin-footprints.test.mjs`,
`src/tin/tin-app.js` + `tin.html` (toggles/sliders/HUD counts).
Footprints file is at repo root: `footprints.bin` (generated; exists after
any tin_build run — guard load failure gracefully like tiles).
Verify: screenshot near Byrkjedal village — houses with falu-red walls
visible, trees on slopes, NO trees on the road corridor or in lakes.
`node --test tests-js/tin-footprints.test.mjs` green.
Commit: `feat(tin-client): buildings + footprint-culled trees on the TIN`

### F3 — validation + docs
- Playwright screenshots: shaded overview, road closeup w/ markings,
  village w/ buildings+trees → `docs/screenshots/tin-shaded-*.png`.
- Extend `tests-js/tin-smoke.test.mjs`: after drawn>0, flip mode to
  `shaded`, assert no pageerrors and stats still live.
- RESULTS.md: new "Package F" section (what shipped, simplifications,
  road-marking sources). README TIN section: mention shaded mode +
  buildings/trees toggles.
Commit: `docs(tin): shaded viewer results + screenshots`

## Sources for the road-appearance spec

- Statens vegvesen / skiltforskriften (2005, amended 2024): yellow separates
  opposing directions; white edge lines. https://www.vegvesen.no/en/traffic-information/along-the-road/norwegian-traffic-rules/
- Norwegian road-marking overview: https://teorimester.no/en/oppmerking
- Fv450 Hunnedalsvegen route character (narrow scenic mountain toll road):
  https://www.yr.no/en/mountain-passes/south/11/Fv.%20450%20Hunnedalsvegen
