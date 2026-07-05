# TIN Wireframe Viewer — Overview & Architecture

> **Audience:** implementation sub-agents. Read this file first; it is the single
> source of truth for constants, formats, and cross-package contracts. Each work
> package (01–05) is self-contained given this overview. Do not invent different
> constants — if a package doc and this overview disagree, this overview wins.

## Goal

A new browser front-end (`tin.html` + `src/tin/`) that renders the Rogaland
terrain as a **non-regular triangulated irregular network (TIN)**, with a
wireframe-first presentation, where:

1. **Roads are geometrically flat across their width × 1.1** (the road's class
   half-width plus 10%), following a smoothed longitudinal profile. Road
   footprints are bounded by constraint edges so triangle edges coincide exactly
   with the road boundary.
2. **Inland water is first-class geometry.** Lake shorelines are constraint
   edges (crisp, shadable boundaries). Rivers and streams are carved channels:
   the water surface sits **0.1–1.0 m below** the surrounding terrain, with
   explicit bank bands between water edge and bank top.
3. **Every triangle carries a material class** (terrain / road-by-class /
   water-lake / water-river / water-stream / banks) so future shading can paint
   roads by type and water crisply without any additional lookup.
4. **A footprint asset** (`footprints.bin`) lets future tree/building placement
   reject positions intersecting roads or water by point-in-polygon test.

Existing regular-grid viewer (`viewer.html`) is untouched. The offline pipeline
reuses the repo's existing data: `rogaland_10m.tif` (10 m DEM, reconstituted),
`osm_raw.json` (cached Overpass roads), plus one **new** Overpass fetch for
water (package 01).

## Non-goals (this phase)

- No pixel-shading polish: fill mode is flat-shaded material colors; wireframe
  is the focus. But **all data needed for later shading must be present.**
- No trees, buildings, labels, geology, road-trip camera.
- No bridge decks / tunnel portals: bridge-tagged road segments do **not**
  flatten or cut terrain (recorded per-way; see Bridges below).
- No ocean/fjord water surface (existing viewer's sea shading can come later).

## Architecture

```
OFFLINE (Python, uv)                          RUNTIME (browser, Three.js 0.160)
--------------------                          ---------------------------------
water_fetch.py ──► water_raw.json (cache)
                └► water_features.json        tin.html
osm_raw.json  ─┐                              └─ src/tin/
rogaland_10m  ─┼► tin_geom.py (lib)              ├─ tin-parse.js    (TIN1 → arrays)
               │   · road graph + junction z     ├─ tin-source.js   (fetch/cache/LRU)
               │   · corridors, banks            ├─ tin-lod.js      (SSE quadtree)
               │   · lake levels, stream carve   ├─ tin-geometry.js (expand + normals)
               │   · constraint prep (node/clip) ├─ tin-material.js (barycentric wire)
               └► tin_build.py (CLI)             └─ tin-app.js      (bootstrap, UI)
                   ├► tin/{z}/{x}/{y}.bin  (TIN1 tiles)
                   ├► tin/meta.json        (tiling + tile index)
                   └► footprints.bin       (FPR1 placement polygons)
```

`serve.py` needs no changes — it serves the repo root, so `tin/` and `tin.html`
are reachable as static files.

## Fixed constants (authoritative)

### Coordinate system

| Constant | Value | Notes |
| --- | --- | --- |
| CRS | EPSG:25833 | same as everything else in the repo |
| DEM bbox | x ∈ [−50000, 100000], y ∈ [6440000, 6700000] | from `tiles/meta.json` `src` |
| `CENTER_X` | `25000.0` | (xMin+xMax)/2 — **centred world = absolute − center** |
| `CENTER_Y` | `6570000.0` | (yMin+yMax)/2 |
| DEM resolution | 10 m | `rogaland_10m.tif`, 15000×26000 px |

All binary payload coordinates are **centred** (float32-safe); headers carry
`CENTER_X/Y` as float64, matching `osm.bin` / `water.bin` conventions.

### Tiling (mirrors `tiles/meta.json` + `src/client/terrain/tile-pyramid.js`)

| Constant | Value |
| --- | --- |
| `ROOT_X` | `-105000.0` |
| `ROOT_Y` | `6440000.0` |
| `ROOT_SIZE` | `260000.0` |
| `MAX_Z` | `6` |

Tile `(z, x, y)` bounds — **y is a top-origin row index** (row 0 = north),
exactly like `tileBounds()` in `src/client/terrain/tile-pyramid.js:25`:

```
size = ROOT_SIZE / 2**z
x0   = ROOT_X + x * size            x1 = x0 + size
y1   = ROOT_Y + ROOT_SIZE - y * size
y0   = y1 - size
```

The Python tiler MUST implement this formula identically (unit test required:
tile (6, 26, 14) → size 4062.5, x0 = 630.0 − 105000 + … compute and assert
against the JS values; see package 03 tests).

Only tiles intersecting the DEM bbox are generated (≈ 2,400 at z6).

### LOD error tolerances

```
TOL(z) = 0.75 * 2**(6 - z)   metres of max vertical error
       z6: 0.75   z5: 1.5   z4: 3.0   z3: 6.0   z2: 12   z1: 24   z0: 48
```

### Tile border lattice (crack prevention, same-z)

Border vertices are placed at fixed spacing `BORDER_STEP(z) = tileSize(z) / 64`
along all four tile edges, positioned on the **global** lattice (multiples of
`BORDER_STEP` from `ROOT_X` / `ROOT_Y + ROOT_SIZE`), so two same-z neighbours
compute bit-identical border coordinates and identical DEM-sampled z values.
Quantization is exact at borders because a tile-edge x (or y) maps to local
quantized 0 or 65535 exactly (see TIN1 format). **Same-z tiles are therefore
crack-free by construction.** Cross-z LOD seams are covered by skirts.

Constraint polylines crossing a tile border add the crossing point to *both*
tiles' border vertex sets; crossing coordinates are computed from the same
source geometry and quantized to **0.01 m** so both sides agree exactly.

### Skirts (cross-z crack cover)

Every border vertex is duplicated with `z − (3·TOL(z) + 1.0)` and stitched into
a perimeter quad strip. Skirt triangles get material `255` and skirt vertices
get vertex-flag bit 2. Wire-only render mode discards material 255.

### Road constants

| Constant | Value |
| --- | --- |
| `CLASS_ORDER` | `["motorway","trunk","primary","secondary","tertiary"]` (index 0..4, same as `osm.bin`) |
| `ROAD_HALF_W` | `[6.5, 5.0, 4.0, 3.25, 2.75]` m (same as terrain shader) |
| `FLAT_FACTOR` | `1.1` — flat corridor half-width = `ROAD_HALF_W[cls] * 1.1` |
| Grade limit | `0.10` (10%) for longitudinal smoothing |
| Max deviation | `4.0` m from DEM during smoothing |
| Station spacing | ≤ 12.5 m after densification |
| Bank width | `bankW = clamp(1.5 * |z_road − z_dem_at_edge|, 2.0, 30.0)` per station, per side |

### Water constants

| Constant | Value |
| --- | --- |
| `DEPTH_RIVER` | `0.8` m below solved bank level |
| `DEPTH_STREAM` | `0.3` m |
| Stream default width | `2.0` m (OSM `width` tag wins when parseable) |
| River-line default width | `8.0` m |
| Stream/river bank offset | `w/2 + max(1.5, 3·depth)` m |
| Lake level | 10th percentile of ≤ 4096 interior DEM samples |
| Shore clamp | terrain verts within 15 m outside a lake ring: `z ≥ level + 0.1` |
| Min lake area (z6) | 2,500 m² — see per-z table in package 03 |
| Sea exclusion | drop water polygons whose solved level < 1.0 m, or tagged `water` ∈ {ocean, fjord, tidal, lagoon} |

### Vertex budgets

Target ≤ 30,000 vertices per tile before skirts; hard cap 45,000 (uint16
indices with skirt duplicates must stay < 65,536). If a tile exceeds the
target, multiply its interior-point tolerance by 1.5 and rebuild (loop, max 4
rounds; constraints are never dropped by this loop).

## Material table (per-triangle `uint8`)

| id | name | wireframe colour (dark bg) | notes |
| --- | --- | --- | --- |
| 0 | TERRAIN | `#56637a` | |
| 1 | ROAD_MOTORWAY | `#ff5252` | mat = osm class idx + 1 |
| 2 | ROAD_TRUNK | `#ff8a3d` | |
| 3 | ROAD_PRIMARY | `#ffc94d` | |
| 4 | ROAD_SECONDARY | `#e8e04a` | |
| 5 | ROAD_TERTIARY | `#b9d94a` | |
| 6 | ROAD_BANK | `#a07850` | cut/fill band beside road |
| 7 | WATER_LAKE | `#3d9df2` | |
| 8 | WATER_RIVER | `#4dc3ff` | river polygons |
| 9 | WATER_STREAM | `#7adfff` | carved line-derived channels |
| 10 | WATER_BANK | `#6a8f5f` | stream/river bank band |
| 11 | SEA | `#2e4560` (wire) / old-viewer sea in shaded | DEM 0-level with coastline constraints (added post-plan) |
| 255 | SKIRT | hidden in wire mode | |

Priority when a centroid falls in several feature polygons (highest wins):
road (lowest class index wins among roads) > stream > river > lake > road-bank
> water-bank > terrain.

## Binary format: `TIN1` (one file per tile, `tin/{z}/{x}/{y}.bin`)

Little-endian throughout.

```
char     magic[4]      = "TIN1"
uint32   version       = 1
uint32   z, x, y
float64  originX, originY      // ABSOLUTE EPSG:25833 of tile (x0, y0) corner
float32  tileSize              // metres
float32  zMin, zMax            // real metres, base verts only (excl. skirts)
uint32   nVerts, nTris         // totals INCLUDING skirt verts/tris
uint32   flags                 // bit0 = has skirts
--- payload ---
uint16   qx[nVerts]            // worldX = originX + qx / 65535 * tileSize
uint16   qy[nVerts]            // worldY = originY + qy / 65535 * tileSize
float32  z[nVerts]             // real metres, NO exaggeration
uint8    vflags[nVerts]        // bit0 on-constraint-edge, bit1 border-lattice, bit2 skirt
<pad to 4-byte alignment>
uint16   tri[3 * nTris]        // CCW seen from +Z
<pad to 4>
uint8    mat[nTris]
<pad to 4>
```

The client converts to centred coords by subtracting `CENTER_X/Y` (from
`tin/meta.json`).

## `tin/meta.json`

```json
{
  "crs": "EPSG:25833",
  "rootX": -105000.0, "rootY": 6440000.0, "rootSize": 260000.0, "maxZ": 6,
  "centerX": 25000.0, "centerY": 6570000.0,
  "tolerances": {"6": 0.75, "5": 1.5, "4": 3.0, "3": 6.0, "2": 12.0, "1": 24.0, "0": 48.0},
  "tiles": { "6": ["26_14", "26_15", "..."], "5": ["..."] }
}
```

`tiles` is the availability index — the client never requests a tile absent
from it (no 404 storms). Key format `"{x}_{y}"`.

## Binary format: `FPR1` (`footprints.bin`, placement + future masking)

```
char    magic[4] = "FPR1"
uint32  version  = 1
uint32  nCells
float64 centerX, centerY
float32 cellSize = 4000.0            // matches forest/water binning convention
per cell:
  int32  kx, ky                      // cell = floor(centredXY / cellSize)
  uint32 nPolys
  per poly:
    uint8  kind      // 1 road corridor, 2 lake, 3 river, 4 stream channel
    uint8  cls       // road class 0..4 for kind 1, else 0
    uint8  flags     // bit0 = bridge (kind 1 only; bridge roads still block placement)
    uint8  pad
    uint16 nPts
    uint16 pad2
    float32 x, y  ×  nPts            // centred coords, ring is implicitly closed
```

Polygons are clipped to their cell (a polygon spanning cells appears in each,
clipped). Placement rule for future consumers: a candidate point is blocked if
it falls inside any polygon of its cell (plain even-odd point-in-polygon).

## The core meshing idea (read carefully)

Per tile, per level:

1. **Interior points** are chosen adaptively from the DEM (restricted-quadtree
   max-error refinement to `TOL(z)`), plus the fixed border lattice.
2. **Constraint linework** = road corridor edges + road bank-toe edges + lake
   shorelines + river polygon boundaries + stream water-edge and bank-top
   lines, clipped to the tile, noded (all mutual intersections become
   vertices), quantized to 0.01 m, densified to ≤ `25·2^(6−z)` m edges.
3. Interior points falling within 1.0 m of any constraint line, or inside any
   feature polygon, are dropped (features supply their own interior points:
   road centreline stations, sparse lake grids).
4. **Constrained Delaunay triangulation** over points + segments using the
   Python `triangle` package with option string `'p'` **only** (no `q`, no
   `a`): with pre-noded input, Triangle inserts **zero** Steiner points, so
   input-vertex provenance is preserved by index (assert this).
5. **Z assignment by provenance** — this is where roads become flat and rivers
   carve:
   - terrain / border / bank-toe verts → bilinear DEM sample
   - road corridor verts (edges + centreline stations) → smoothed road profile
     z at the nearest centreline projection (flat across the corridor because
     every corridor vertex takes the *centreline* z at its station)
   - lake verts → lake level
   - stream/river water verts → carved axis z (`movingmin(DEM) − depth`,
     monotone non-increasing downstream)
   - stream/river bank-top verts → DEM
6. **Material per triangle** via centroid point-in-polygon against the feature
   polygon set (STRtree), with the priority order above. Because constraint
   edges bound every feature, no triangle straddles a boundary.
7. Skirts appended, tile quantized and written.

**Why this gives flat roads:** every vertex inside the corridor takes z from
the same longitudinal profile, and the corridor boundary is a constraint edge,
so the cross-slope inside the corridor is exactly zero and terrain meets the
road only at the corridor edge, falling to DEM over the bank band.

## Dependencies & licences

- Python: `numpy`, `rasterio`, `shapely` (≥2.0), `scipy` (cKDTree), `triangle`.
  Canonical invocation:
  `uv run --with numpy --with rasterio --with shapely --with scipy --with triangle python <script>.py`
- ⚠️ `triangle` wraps Shewchuk's Triangle, which is **free for non-commercial
  use only**. Acceptable for this hobby project; if that ever changes, swap to
  `PythonCDT` (MPL-2.0 bindings of artem-ogre/CDT) — the builder isolates CDT
  behind one function (`tin_build.cdt()`) to keep that swap ~30 lines.
- Client: Three.js 0.160.0 via the same CDN importmap as `viewer.html`
  (`https://unpkg.com/three@0.160.0/...`). No build step.

## Work packages & dependency order

| Pkg | Doc | Delivers | Depends on |
| --- | --- | --- | --- |
| A | `01-water-fetch.md` | `water_fetch.py`, `water_raw.json`, `water_features.json` | — |
| B | `02-geometry-lib.md` | `tin_geom.py` + `tests/test_tin_geom.py` | — (A only for real-data smoke) |
| C | `03-tin-builder.md` | `tin_build.py`, `tin/` tiles, `tin/meta.json`, `footprints.bin`, tests | A, B |
| D | `04-client-viewer.md` | `tin.html`, `src/tin/*`, JS tests, Playwright smoke | C (subset tiles); parser can start from format spec alone |
| E | `05-validation.md` | visual checklist run, perf numbers, fixes | C, D |

A and B are independent — run them in parallel. Within each package, tasks are
checkboxed and sized to one commit each.

**Dev subset:** all heavy iteration uses `--subset byrkjedal`
(tiles intersecting the Fv450 route bbox from `byrkjedal.bin` + 3 km pad —
steep sidehill road, river valley, lakes: exercises every feature). Full-region
builds are a final step. Generated `tin/` tiles and `footprints.bin` are
**git-ignored** on this branch (add to `.gitignore`); committing/chunking them
via `data_parts/` is a separate decision after size is known.

## Acceptance criteria (whole project)

1. On the Fv450 sidehill stretch, a cross-section through any road point shows
   z variance < 0.05 m across the corridor width (`ROAD_HALF_W·1.1` both sides).
2. Lake shorelines are polygonal constraint edges — no terrain triangle
   crosses a shoreline; shoreline visible as a crisp material boundary.
3. Stream channels sit 0.1–1.0 m below adjacent bank-top vertices, with
   WATER_BANK bands on both sides.
4. Same-z neighbouring tiles share bit-identical border vertices (automated
   test); cross-z seams show no holes from typical viewing angles (skirts).
5. 60 fps-class performance: ≥ 45 fps at 1080p on a mid desktop GPU with the
   default SSE, < 250 MB JS heap, ≤ 64 tiles drawn per frame typical.
6. Per-triangle material ids present and correct at spot-check locations;
   `footprints.bin` blocks placement at road/water spot checks.
7. `npm run test:client`-style Node tests for the parser and Python pytest
   suites all green.
