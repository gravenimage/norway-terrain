# Developer guide

[Run and build the viewers](../README.md) from the repository root. Treat the parsers, writers and their round-trip tests as the format references.

## Main viewer

`viewer.html` loads local Three.js modules. `src/client/init.js` connects the scene, UI, layer systems and workers. Source paths below are relative to `src/client/`.

- `core/load.js` retries transient requests. `ui/progress.js` exposes layer failures and retry actions. Roads, the forest index, labels and the route can start independently. Building data waits for an in-range view. Geology loads on demand.
- `rendering/render-loop.js` schedules frames on changes. The drive advances the camera before terrain selection and culling. Async work that changes the visible scene must invalidate it. Materials share uniform objects by reference.
- `rendering/ground-pattern.js` generates one shared mask. `shaders/ground-glsl.js` samples it in world metres. A rotated, coarse sample bends the fields and varies their colour across valleys without moving the pattern as the camera zooms.
- `rendering/ridge-ink.js` reuses the WebGL 2 depth pass (up to 1440 × 900) while camera and terrain inputs match. Keep depth meshes paired with their tile uniforms. WebGL 1 supports hatching only.
- `terrain/terrain-lod.js` selects a quadtree cover, uses parent textures while children load and recycles meshes. `terrain/road-terrain.js` requests nearby detailed tiles through a single worker. Resident detail replaces the corresponding grid. The same triangles supply driving heights, local scenery placement and conservative ridge visibility tests.
- `features/forest.js` streams canopy and tree cells from packs built by `viewer_packs.py`, falling back to regional binaries. The worker receives a local window of the regional road and building indexes via `services/placement-obstacles.js`.
- The main and TIN viewers share `features/forest-generate.js` and `features/buildings.js`. Keep appearance stable by original record ID and batch variations in the same mesh. The main viewer generates 1 km tree cells (up to 20 trees per seed) and builds visible 2 km house cells on demand. TIN controls its own density.
- The main viewer batches distant landmarks by town and drapes individual sites nearby. `features/landmarks/sites.js` matches BLD1 centres and sizes while retaining tree obstacles. After refreshing BLD1 check [Stavanger](stavanger.md) and [Ålgård](algard.md) for duplicates.
- The five E39 turbines share one draw call and turn only on active frames. [NVE](https://kart.nve.no/enterprise/rest/services/Vindkraft2/MapServer/4) supplies the positions. [Ecofact, pp. 8–9](https://www.ecofact.no/rapporter/1156-Tindafjell_Skurvenuten_2024.pdf#page=8) gives the V117 dimensions. Terrain exaggeration lifts the bases without stretching the towers.

## Coordinates and caches

The source is EPSG:25833 in metres. The scene subtracts the centre of the square root in `tiles/meta.json`. X points east, Y north and Z up. Keep stored elevations unexaggerated. Tile rows increase southwards, so the height shader flips texture Y. Geology has its own sampling convention.

| Data | Selected by | Contents |
| --- | --- | --- |
| `tiles/` | Always supplies metadata | Mapbox RGB height pyramid for the regular grid |
| `road-tiles/` | `X-Road-Index` or `meta.roadIndex` | Detailed RDT1 road and ground meshes |
| `lake-tiles/` | `X-Lake-Index` or `meta.lakeIndex` | Combined RDT1 meshes and a matching PNG pyramid |
| `.viewer-cache/` | `X-Forest-Index` | Versioned seed and canopy packs |

The main viewer uses one detail index at a time. For static hosting, copy the complete cache directory and set the corresponding metadata field to its relative index path, e.g. `"lakeIndex": "lake-tiles/index.json"`. Keep the combined PNGs with their own meshes. They store filtered coverage in the otherwise constant red byte of local elevations. Sampling them as regular Mapbox RGB corrupts heights.

`road_tiles.py` writes tile-local vertices, indices and a material byte per face. `terrain/road-surface.js` reads them. Ground is 0, roads 1–5, bridges 6–10 and tunnels 11–15. Bit 4 marks a span used by a saved drive. Water is 32. `lake_tiles.py` estimates each lake level before clipping, then constrains shorelines and gives pavement priority. The worker splits vertices at material boundaries for shading.

The experimental viewers in `src/tin/` use a separate pyramid. `tin_build.py` writes TIN1 tiles and FPR1 placement footprints. `tin_geom.py` contains geometry operations. Check `tin-parse.js`, `tin-footprints.js` and `tin-lod.js` when changing those formats or tile selection. The main mesh builder also imports geometry and triangulation helpers from the TIN pipeline.

## Offline data producers

| Inputs and outputs | Scripts at the repository root |
| --- | --- |
| Elevation raster and grid pyramid | `densify.py`, `pyramid.py` |
| Roads, boundaries, buildings and amenities | `osm_fetch.py`, `buildings_fetch.py`, `amenities_fetch.py` |
| Routes and `trips.json`, place labels | `extract_route.py`, `extract_named_features.py` |
| Tree seeds, canopy and fallback grid water | `forest_polys.py`, `water_polys.py` and shared `worldcover.py` |
| Mapped water polygons and river lines | `water_fetch.py` |
| Bedrock, Quaternary deposits and faults | `geology_fetch.py` |

The tracked `osm_raw.json` preserves bridge and tunnel tags. Keep it consistent with `osm.bin`. The main viewer uses TRE2 seeds and still accepts TRE1. Regenerating regional assets can overwrite tracked files. Use synthetic fixtures for routine changes.

## Verification

Run `npm ci` before the JS suites. Browser tests need Playwright Chromium. Run the larger suites individually on memory-constrained machines.

| Command | Coverage |
| --- | --- |
| `npm test` | Browser-free JS and Python checks. Skips regional TIN probes |
| `npm run test:integration` | Client tests, main browser smoke and full Python suite, run sequentially |
| `npm run test:client` | Browser-free viewer and TIN unit tests |
| `python -m unittest tests.test_viewer_packs` | Forest packs, HTTP headers and cache discovery |
| `npm run test:python` | Python pipeline tests via uv, including integration probes with local data |
| `node --test tests-js/viewer-budget.test.mjs` | Single-tile viewer, workers and repeatable drive with synthetic scenery |
| `node --test tests-js/scenery-render.test.mjs` | Small WebGL village, road masking, draw calls, triangles and instance bytes |
| `node --test tests-js/landmarks-render.test.mjs` | Camera, draping, batching, turbines and eviction. Set `STAVANGER_PREVIEW=1` for local images |
| `node --test tests-js/road-render.test.mjs` | Isolated WebGL road render |
| `node --test tests-js/ground-render.test.mjs` | Ground painting, aerial repetition, camera movement and protected surfaces. Requires the combined cache |
| `node --test tests-js/ink-render.test.mjs` | Hatching, skyline, water and flicker when tiles change order. Requires the combined cache |
| `npm run test:roads` | Both drives and seams in the roads-only cache |
| `npm run test:lakes` | Same audits on the combined cache and an isolated Mosvatnet WebGL render |
| `npm run test:viewer`, `npm run test:stream:browser` | Main viewer boot, controls, streaming and recovery |
| `npm run test:viewer:visual` | Playwright screenshot comparisons |
| `npm run test:tin` | All five render modes on one real Byrkjedal z6 tile with small scenery fixtures |

The route audit samples every metre, checks 4 m of pavement for at most 5 cm of transverse height variation and reports nominal shoulders separately. The seam check compares adjoining tile edges. For manual checks, try both drives, toggle roads near water, zoom across a shoreline, and confirm scenery returns after moving away and back. Check geology picking and camera persistence when changing coordinates.

## Performance

Open `viewer.html?debug=1` for frame intervals, CPU time, GPU timing when supported, draw totals and scenery buffer sizes. These sizes exclude driver allocations and are only part of memory use. In the console, `__viewer.performance.snapshot()` reports the last 120 frames and first-load milestones in milliseconds since navigation.

For comparisons, use the same viewport and settings, disable adaptive resolution and select a stopped route. Run `await __viewer.performance.benchmark()` in the console. It drives from the start at 72 km/h for 30 warm-up and 300 measured steps at 1/30 s each, then parks. Compare median and p95 frame intervals on repeated runs. Stop cancels the benchmark.
