# Rogaland 3D Terrain

A browser-based, real-time 3D renderer of the topography of Rogaland in
south-western Norway, built on a 10-metre digital elevation model from
Kartverket plus OpenStreetMap roads/buildings/boundaries and ESA WorldCover
forest and water layers. The main viewer can also use mapped lake shores
and level water surfaces [built locally](#mapped-lakes-in-the-main-viewer).

<table>
  <tr>
    <td><img src="docs/screenshots/overview.png" alt="Wide overview of the Rogaland terrain" width="400"></td>
    <td><img src="docs/screenshots/valley.png" alt="Close-up of a wooded valley with a lake" width="400"></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/village.png" alt="A small village on a fjord, mountains behind" width="400"></td>
    <td><img src="docs/screenshots/stavanger.png" alt="The city of Stavanger on the coast" width="400"></td>
  </tr>
</table>

## Quick start

You need:

1. **[uv](https://docs.astral.sh/uv/)** (fast Python runner — handles Python and dependencies for you).
2. **A modern web browser** (Chrome / Edge / Firefox / Safari).

Then:

```bash
git clone https://github.com/gravenimage/norway-terrain.git
cd norway-terrain
uv run serve.py
```

That's it. The script will:
1. Reconstitute the two big data files from `data_parts/` if needed (a few seconds, only happens the first time).
2. Start a local web server on <http://localhost:8000/> (or the next free port if 8000 is busy — the actual URL is printed on startup).
3. Open the viewer in your default browser automatically.

Press **Ctrl+C** in the terminal to stop the server.

### What loads at startup

The main viewer serves its pinned Three.js modules locally. On the first run,
`serve.py` builds about 229 MB of reusable files in `.viewer-cache/` while
terrain and roads load. It rebuilds them when the original forest or canopy
files change. The cache can be removed while the server is stopped. A plain
static server still works but transfers the original regional files.

The overview starts above building and forest visibility range. Zoom in or
use the Road Trip endpoints to bring those layers into range. The HUD shows
how many nearby tree cells are ready. The canopy covers the area until
the detailed trees arrive. A failed layer offers **Retry**. If the forest
worker cannot run, the canopy stays visible.

The viewer stops drawing frames when the scene settles. Run
`npm run test:client` and `python -m unittest tests.test_viewer_packs` for
lightweight checks. The separate `npm run test:stream:browser` exercises
the full WebGL viewer, including route changes and failed requests.

### Don't have `uv`?

`uv` is a single-binary install — see <https://docs.astral.sh/uv/getting-started/installation/>.
On Windows / macOS / Linux it's one shell command.

If you really don't want `uv`, plain Python 3.10+ works too:

```bash
python serve.py
```

> **What's the `data_parts/` thing?**
> GitHub blocks single files larger than 100 MB. The 10 m DEM
> (`rogaland_10m.tif`, ~700 MB) and the forest canopy mesh (`canopy.bin`,
> ~110 MB) are stored under `data_parts/` as chunks under 100 MB each.
> `serve.py` (and the standalone `reconstitute.py`) glues them back together
> on first run. Re-running is safe and a no-op.

## What you'll see

Use the mouse to fly around:

- **Left-drag**: orbit
- **Right-drag**: pan
- **Wheel**: zoom

Sliders and toggles in the top-right control panel let you adjust vertical
exaggeration, terrain detail (screen-space error and tessellation), and
which layers are visible (roads, kommune boundaries, buildings, forest,
place labels). Distance sliders fine-tune the LOD switches for buildings
and forest.

The **place labels** toggle shows floating 8-bit-style name tags above
towns, peaks, hills, and named lakes within 2 km of the camera (~30 m
world size, 75 m above the terrain surface). Labels always draw on top of
trees / water / buildings so they stay readable.

A **road-trip panel** in the bottom-right lets you teleport to either end
of the E39 (Mekjarvik or Egersund) and drive between them along the road
at ~70 km/h, with an adjustable camera height (default 75 m). All UI panels
are collapsible — click their headers to fold them out of the way; the state
persists across reloads.

The **Geology** subpanel (top-right) toggles three additional layers — Bedrock,
Quaternary deposits, and Faults — sourced from NGU. Use the blend slider to fade
the geological fills against the natural terrain palette. With any geology layer
visible, click anywhere on the ground to see the rock type and surface deposit
at that point.

## What's in here

| File / folder | What it is |
| --- | --- |
| `viewer.html` | The renderer. Three.js + custom shaders, no build step. |
| `index.html` | A simpler static preview page (PNG renders of the DEM). |
| `serve.py` | One-shot launcher: reconstitutes data + starts the local web server. |
| `reconstitute.py` | Standalone version of just the data-reassembly step. |
| `data_parts/` | Chunked source data files (joined by `reconstitute.py`). |
| `tiles/` | Mapbox-style terrain-RGB pyramid of the DEM (PNG tiles). |
| `forest.bin` | Per-tree seed records (TRE1 binary). |
| `buildings.bin` | OSM building footprints + heights (BLD1 binary). |
| `osm.bin` | Major roads + kommune boundaries (OSM2 binary). |
| `water.bin` | Inland water-body mesh (WATR binary). |
| `e39.bin` | E39 highway centreline (Mekjarvik – Egersund) for the road-trip camera (E391 binary). |
| `byrkjedal.bin` | Fv450 / Hunnedalsvegen centreline (Ålgård – Byrkjedalstunet) — second road-trip route (same E391 binary format). |
| `trips.json` | Manifest of available road-trip routes (id, title, file, endpoint labels, length). The road-trip UI loads this first, then the active trip's `.bin`. |
| `features.json` | Named towns / peaks / hills / lakes for the place-label sprites. |
| `bedrock_raster.bin` + `bedrock_palette.json` | NGU bedrock raster overlay + palette (BRR1 binary, 50 m px). |
| `quaternary_raster.bin` + `quaternary_palette.json` | NGU Quaternary deposits raster overlay + palette (QRR1 binary, 50 m px). |
| `faults.bin` | NGU structural fault lines (FLT1 binary). |
| `*.py` | Offline data-pipeline scripts (you don't need to run these). |
| `SPEC.md` | Full feature & data-source specification (read this if you want to reimplement the renderer in another stack). |

## Regenerating the data files (advanced)

You don't need to do this — the binaries are committed. But if you ever
want to rebuild from raw sources, the scripts in this folder do that:

- `densify.py` — downloads the 10 m DEM from Kartverket and mosaics it.
- `pyramid.py` — slices the DEM into the terrain-RGB PNG tile pyramid.
- `osm_fetch.py` — pulls major roads + kommune boundaries from Overpass.
- `buildings_fetch.py` — pulls building footprints from Overpass in tiles.
- `forest_polys.py` — builds canopy mesh + per-tree records from ESA
  WorldCover class 10.
- `water_polys.py` — builds the inland-water mesh from WorldCover class 80.
- `extract_route.py` — pulls one or more highway centrelines from Overpass
  (E39, Fv450, …) and builds the per-route `<id>.bin` plus the `trips.json`
  manifest used by the road-trip camera. Routes are configured in a single
  `ROUTES` dict near the top of the file — add a new entry there and run
  `python extract_route.py <id>` (or `all`) to produce a new trip.
- `extract_named_features.py` — pulls named towns, peaks, hills, and lakes
  from Overpass over the Rogaland DEM bbox and writes `features.json` for
  the place-label sprites. Caches the raw Overpass response in
  `features_raw.json`; delete it to force a re-fetch.
- `geology_fetch.py` — pulls NGU bedrock + Quaternary + faults via WFS for the
  Rogaland bbox. Slow (tens of minutes) on first run; caches per-tile responses
  under `geology_cache/`. Requires `pyproj` in addition to the deps above.

Each script requires `numpy`, `rasterio`, `requests` and `shapely`. The
recommended invocation pattern is:

```bash
uv run --with numpy --with rasterio --with requests --with shapely python <script>.py
```

(Or set up a virtualenv yourself.)

## Data sources & licences

- **DEM**: Kartverket "NHM_DTM_TOPOBATHY_25833" (Norwegian National Height
  Model, 1 m → downsampled to 10 m), <https://hoydedata.no>.
  Open data under [Kartverket open data
  terms](https://www.kartverket.no/api-og-data/vilkar-for-bruk).
- **Roads, buildings, kommune boundaries**: OpenStreetMap contributors,
  fetched via the public Overpass API. © OpenStreetMap contributors,
  [ODbL](https://www.openstreetmap.org/copyright).
- **Forest + water cover**: ESA WorldCover v200 2021 product (10 m global
  land cover). © ESA WorldCover project, CC BY 4.0.
- **Geology**: NGU (Norges geologiske undersøkelse), bedrock + Quaternary
  + structural data via the public WFS services. © NGU,
  [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

The rendering code in this repository is otherwise free to copy and
adapt. See `SPEC.md` for the full visual / aesthetic specification.

## Detailed road terrain in the main viewer

`serve.py` advertises a local `road-tiles/index.json` when available. The
viewer starts with the regular terrain and requests the road index only
after descending into range. Near the camera, detailed tiles replace the
grid. One worker loads and indexes one tile at a time. At most six tiles
stay active, including a lookahead point 2.4 km along the current drive.
Missing tiles fall back to the original shaded grid and road overlay.
For static hosting, include the generated folder and set `roadIndex` in
`tiles/meta.json` to `"road-tiles/index.json"`.

The cache is local and regenerated offline. Run `python reconstitute.py`
first if the elevation raster is missing. The builder uses the original
OSM ways in `osm_raw.json` to distinguish bridges and tunnels. If that
cache is missing, the following command fetches it from Overpass without
rewriting `osm.bin`.

```bash
uv run --with numpy --with rasterio --with requests --with pyproj python -c "import osm_fetch; osm_fetch.fetch()"
```

For a smaller build covering both trips, run

```bash
uv run --with numpy --with rasterio --with "shapely>=2.1" --with scipy --with triangle --with pyproj python road_tiles.py --routes
npm run test:roads
```

Omit `--routes` to generate the region. Use `--tile 21 35` for a single
test tile. Use `--resume` only for an interrupted run with identical data
and builder code. The builder uses raster windows and a single process.
Tile writes are atomic. Reload the page after the index is published.
Start a fresh `serve.py` process when upgrading from an older version.

Each RDT1 tile contains a little-endian header (magic, uint32 vertex and
triangle counts), tile-local float32 XYZ vertices, uint32 triangle indices
and one material byte per face. Values 1–5 identify ground roads, 6–10
bridges and 11–15 tunnels. Bit 4 marks the span followed by a saved trip.
The roadbed follows a smoothed longitudinal profile. Centreline, cross
sections, road edges and asymmetric cut and fill banks constrain the
triangulation. The saved driving line takes priority at map discrepancies.
Span floors are independent surfaces. Bridge structures and tunnel interiors
are outside the scope of these meshes.

Road Trip interpolates the finished triangles. Buildings, trees and canopy
use the ground below any bridges, with elevation updates spread across
frames. The route audit samples left, centre and right every metre at
native elevation scale. It fails on missing pavement, more than 5 cm of
height variation across 4 m, or a centreline rise or fall above 10% plus
rounding tolerance. It checks adjoining tile edges for height differences
above 5 cm. It also reports a wider diagnostic using nominal road
widths, which can overlap at junctions and divided roads. Run
`node tests-js/road-audit.mjs --verbose` to list exceptions by distance
from the start of each route. The optional
`node --test tests-js/road-render.test.mjs` uses Playwright to render a
single Fv450 tile at 96 × 96 pixels.

## Mapped lakes in the main viewer

Build the optional combined road and water cache from the same DEM and
`osm_raw.json` used for roads above. Run the first command only if
`water_features.json` is missing. The second command runs offline in
one process and can take several minutes.

```bash
uv run --with numpy --with shapely --with pyproj --with requests python water_fetch.py
uv run --with numpy --with rasterio --with "shapely>=2.1" --with scipy --with triangle --with pyproj python road_tiles.py --water
npm run test:lakes
```

The build writes `lake-tiles/` and publishes its index last. Use
`--resume` to continue an interrupted build with unchanged inputs.
Reload `viewer.html`. The server advertises the cache with `X-Lake-Index`.
On an older running server, use `viewer.html?water=mapped` until its next
restart. Use `viewer.html?water=grid` to compare the original water layer.
For static hosting, copy the whole directory
and set `lakeIndex` in `tiles/meta.json` to `"lake-tiles/index.json"`.
Without this index the viewer uses the original terrain and `water.bin`.

* Nearby RDT1 meshes use material 32 for inland water. Mapped edges and
  island rings constrain the same triangulation as roads. Land and water
  share the bank vertices. Additional samples on both sides of the edge
  control the transition to lighter shallows and grass or rock.
* Each lake polygon gets one water level estimated from interior DEM
  samples across its full extent. River polygons follow the local grade.
  Pavement takes priority where mapping overlaps. Bridges retain their
  independent decks.
* At distance the regular terrain shows filtered water coverage. Each local
  Mapbox height has a high byte of 1, so the generated PNGs reuse red for
  coverage and retain the lower height bytes in green and blue. The original
  `tiles/` files stay intact. This avoids loading the separate regional
  water mesh or adding another texture request per tile.
* Coverage depends on the OSM extract. Polygons below 2,500 m², lake
  elevations at or below 1 m, and line-only streams are omitted. The
  existing sea plane still covers coastal water.

The lake tests require the complete cache and Playwright Chromium. They
check the two saved drives, shared tile edges and a small WebGL render
of Mosvatnet in Stavanger, including its island. The Python tests use
synthetic data and can run independently of the cache.

## TIN wireframe viewer (experimental)

A second, experimental front-end (`tin.html`) renders the terrain as a
**triangulated irregular network (TIN)** at every level of detail.
A TIN can bend its
triangle edges to match real features, which buys three things:

- **Road corridors.** Road elevations follow smoothed profiles. Junctions,
  water crossings and coarser levels can produce local variation. The
  main viewer's RDT1 route audit applies only to the detailed road cache.
- **Carved water.** Lake shorelines are constraint edges (crisp, no sawtooth
  boundary). Rivers and streams are carved channels: the water surface sits
  below the surrounding bank, with explicit bank bands on both sides.
- **Per-triangle materials.** Every triangle carries a material id (terrain,
  one of 5 road classes, road bank, lake, river, stream, water bank), so
  shading paints roads/water crisply with no extra lookup, and a companion
  `footprints.bin` lets tree/building placement reject positions that fall
  inside a road or water polygon.

**Shaded mode** (the default; wire and fill/fill+wire are still available
from the mode selector) ports the old raster viewer's terrain palette
(elevation ramp, slope-based rock/snow, lambert + fog) onto the TIN, using
fragment-derivative normals so it responds live to the exaggeration slider.

**Realistic mode** (also in the mode selector) reduces the artificial look
with texture-free procedural detail: world-space value-noise FBM drives
per-surface bump-mapping and colour mottling for rock (craggy), forest
(canopy blobs), and grassland/scrub (fine), chosen per pixel from elevation
and slope, over a smoothed (band-free) palette and hemispheric sky/ground
lighting. The micro-detail distance-fades to avoid aliasing sparkle at range.
A **surface style** dropdown (Natural / Rugged / Lush / Arid / Matte) and a
**bump strength** slider let you explore looks at runtime; all other modes
are untouched. In realistic mode, dense woods are painted as a **treetop
canopy directly on the terrain surface** — the forest mass driven by a
coverage map built from the `forest.bin` seed density — so forests read an
order of magnitude denser than the instanced 3D trees alone could afford, at
zero added polygon cost.

**Nocturne** ([`tin-nocturne.html`](tin-nocturne.html)) is a separate,
experimental night render of the same terrain: the whole water network glows
with bioluminescence (lakes as pools of light, rivers and streams as thin
luminous veins, the sea a vast dim glow), over dark moonlit snow-tipped land,
under a procedural shimmering aurora. It reuses the same tiles and pipeline
with its own materials and an UnrealBloom pass; open it in a second tab
alongside `tin.html` to compare. Sliders tune water glow, bloom, and relief.

Roads are painted with Norwegian-standard markings (yellow centre line,
white edge lines, gravel shoulders) driven by the same road grid the old
viewer builds from `osm.bin`. **Buildings** and **trees** render as
instanced meshes (per-8 km cells for buildings, lazily-built per-4 km cells
for trees) with their own toggle checkboxes and range sliders, and both
skip/cull any instance that falls inside a road or water footprint polygon
from `footprints.bin`. See
[`RESULTS.md`](docs/plans/2026-07-04-tin-wireframe/RESULTS.md)'s "Package F"
section for the full writeup, screenshots, and simplifications (solid
centre line, single carriageway per class, no canopy far-forest). One
caveat worth calling out here: `footprints.bin` currently only covers the
Byrkjedal dev subset, so outside that area buildings/trees (whole-Rogaland
assets) render without footprint culling over whatever terrain has been
built there.

`tin/` (the generated tiles) and `footprints.bin` are **generated on demand
and never committed** to the repository — they're git-ignored, and rebuilding
them from the DEM + OSM + water data is a local, offline step. `tin.html`
itself detects a missing build and shows the exact commands to run instead of
loading a blank page.

### Generating tiles

Two steps, from the repo root:

```bash
# 1. Fetch OSM inland water (lakes, rivers, streams) once; cached to water_raw.json / water_features.json.
uv run --with numpy --with shapely --with pyproj --with requests python water_fetch.py

# 2. Build the dev subset (Byrkjedal: a steep sidehill road + river valley + lakes, exercises every feature).
uv run --with numpy --with rasterio --with shapely --with scipy --with triangle --with pyproj python tin_build.py --subset byrkjedal --levels 5 6
```

For a full-region build (all 7 LOD levels, ~2,400 z6 tiles — much longer than
the subset), drop `--subset` and `--levels`:

```bash
uv run --with numpy --with rasterio --with shapely --with scipy --with triangle --with pyproj python tin_build.py
```

`⚠️` the `triangle` package (Shewchuk's Triangle CDT) is free for
**non-commercial use only** — fine for this hobby project; see
`docs/plans/2026-07-04-tin-wireframe/00-overview.md` for the swap-out plan if
that ever matters.

### Opening it

```bash
uv run serve.py
```

then open `/tin.html` on the printed URL (e.g.
<http://localhost:8000/tin.html>) — same server as the main viewer, no extra
setup. Shaded mode is the default; the mode selector also offers wire,
fill, and fill+wire.

### Testing

| Command | What it covers |
| --- | --- |
| `npm run test:tin` | Headless Playwright smoke test: loads `tin.html`, fetches tiles, draws at least one, cycles the mode selector through all four render modes, checks for console errors throughout. |
| `uv run --with pytest --with numpy --with shapely --with scipy --with triangle --with rasterio --with pyproj pytest tests/test_tin_build.py -q` | Python unit tests for the tiler (tiling math, border lattice, TIN1/FPR1 round-trip, determinism) plus `@pytest.mark.subset` integration probes that only run once the Byrkjedal subset is built (road flatness, water carve depth, shoreline crispness, tile-border identity, footprints). |

See `docs/plans/2026-07-04-tin-wireframe/` for the full design (00-overview.md
is the single source of truth for constants/formats) and
[`RESULTS.md`](docs/plans/2026-07-04-tin-wireframe/RESULTS.md) for the
validation pass's actual numbers, screenshots, and known limitations —
including two data findings the probes caught (a same-z tile-border crack
source, and a steep-terrain misreading in the water-carve-depth check), both
root-caused and fixed in a same-day follow-up round documented there. All
probes now pass.

## Client development

The browser client is split into ES modules under `src/client/` and is
bootstrapped by `viewer.html`. See
[`docs/client-architecture.md`](docs/client-architecture.md) for module
ownership and the
[architectural review](docs/client-architecture-review.md) for the active
refactoring roadmap.

### Testing

| Command | What it covers |
| --- | --- |
| `npm run test:client` | Pure-JS contracts: binary parsers, world transform, road-trip state, label placement. Runs in Node, no browser. |
| `npm run test:viewer` | Headless Playwright smoke test: loads `viewer.html` against a local server, checks the scene mounts and UI controls exist. |
| `npm run test:viewer:visual` | Playwright visual regression (`tests-js/viewer-visual.test.mjs`). Compares rendered frames against committed baselines. |
| `npm run test:python` | Python pipeline tests for tilers, polygon mesh, road network, etc. Uses `uv` so no manual venv is required. |
| `npm run test` | Runs all three JS suites plus the Python suite. |

Run [`docs/client-regression-checklist.md`](docs/client-regression-checklist.md)
manually before merging any change that touches rendering or controls.

### Contributing

1. Branch from `main` (`refactor/<area>` or `feat/<scope>`).
2. Make the smallest change that addresses one finding; keep commits scoped.
3. Run `npm run test:client` after each change; `npm run test:viewer` if you
   touched shaders, materials, or DOM controls.
4. Follow the architectural conventions documented in
   [`docs/client-architecture.md`](docs/client-architecture.md): factory
   functions (`create*`/`attach*`), dynamic `import('./geometry-builders.js')`
   inside async load methods (keeps modules testable in Node), and shared
   uniform bundles by reference.
