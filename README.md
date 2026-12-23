# Rogaland 3D Terrain

Explore south-western Norway in a browser, drive the E39 or Fv450, and inspect bedrock, surface deposits and faults. The main viewer uses Three.js and native ES modules. There is no frontend build step.

![Rogaland terrain overview](docs/screenshots/overview.png)

[Stavanger](docs/screenshots/stavanger.png) | [Valley](docs/screenshots/valley.png) | [Village](docs/screenshots/village.png)

## Run locally

From the repository root, run `python serve.py` with Python 3.10+ or `uv run serve.py` with [uv](https://docs.astral.sh/uv/). The launcher restores the elevation raster and canopy from `data_parts/`, starts a local server and opens [the viewer](http://localhost:8000/viewer.html). Check the printed URL if port 8000 is busy. Use `--no-browser` to serve only, and Ctrl+C to stop.

- Left-drag to pan, right-drag to orbit and scroll to zoom. The camera position survives reloads.
- **Adaptive resolution while moving** lowers resolution in two steps, down to 75% on each axis, if frame times stay high. It restores full resolution when you stop. Disable it under Controls for a fixed resolution.
- **Controls → Ground detail** blends grass, moss and heath into open terrain. The patterns are illustrative. Set it to 0% to restore plain elevation colours.
- **Controls → Hillside ink** sets the strength of slope hatching and ridge outlines. It defaults to 75%. Set it to 0% to hide the ink. Bedrock and Quaternary views hide the ink.
- Use **Controls → Landmarks** to explore [Stavanger](docs/stavanger.md), [Ålgård](docs/algard.md) and the E39 wind farms at [Skurvenuten](http://localhost:8000/viewer.html?landmark=skurvenuten) and [Tindafjellet](http://localhost:8000/viewer.html?landmark=tindafjellet). **Return to map view** restores your previous camera.
- Zoom in for mixed woodland and buildings. Timber siding, windows and roof details fade in as you get closer. On first run, the server prepares reusable forest packs in `.viewer-cache/` while terrain loads.
- Select a route and endpoint in Road Trip to go directly to a road. The two routes are Mekjarvik–Egersund and Ålgård–Byrkjedalstunet.
- Turn on a geology layer and click terrain to identify it. Use the blend slider to see the underlying landscape.
- If a layer fails, check its status and retry. If the viewer looks stale after an upgrade, restart the server and reload the page.

## Detailed roads and lakes

The checked-in data provides a working grid viewer. For level roadbeds and mapped shorelines, build the optional local cache once. The combined build includes roads, so you can skip the roads-only build. Run `python reconstitute.py` first if you haven't started the server yet.

1. If `water_features.json` is missing, fetch mapped water from OpenStreetMap.

   ```sh
   uv run --with numpy --with shapely --with pyproj --with requests python water_fetch.py
   ```

2. Build the regional cache offline. This takes several minutes in a single process. Append `--resume` only for an interrupted run with unchanged inputs and code.

   ```sh
   uv run --with numpy --with rasterio --with "shapely>=2.1" --with scipy --with triangle --with pyproj python road_tiles.py --water
   ```

3. Reload when the build finishes. The server advertises completed caches automatically. To compare, open [mapped water](http://localhost:8000/viewer.html?water=mapped) or [grid water](http://localhost:8000/viewer.html?water=grid). The mapped link also works with an older server already running on port 8000.

Nearby lakes share edges with the terrain and have one estimated level per mapped polygon. River polygons follow the terrain. The lake build skips polygons below 2,500 m², lakes at or below 1 m and line-only streams. Coverage depends on the OSM extract. Distant views use filtered coverage in the terrain textures.

For roads alone, omit `--water`. Add `--routes` for just the saved drives or `--tile 21 35` for a test tile. The combined cache takes precedence over the roads-only cache. See [terrain selection and diagnostics](docs/client-architecture.md) for details.

## Experimental viewers

[tin.html](tin.html) renders a triangulated irregular network at every zoom level. It supports shaded, realistic and wireframe views. [tin-nocturne.html](tin-nocturne.html) renders the same tiles at night with aurora and bloom. They share a separate set of generated data. Only Nocturne needs a CDN for its Three.js postprocessing modules.

With the DEM and `water_features.json` in place, build a small Byrkjedal region first.

```sh
uv run --with numpy --with rasterio --with "shapely>=2.1" --with scipy --with triangle --with pyproj python tin_build.py --subset byrkjedal --levels 5 6 --procs 1
```

Open the corresponding page through the running server. For the much larger regional build omit `--subset byrkjedal --levels 5 6`. Building a subset also limits placement exclusions in `footprints.bin` to that area.

[Realistic terrain](docs/screenshots/tin-realistic-natural.png) · [Wireframe](docs/screenshots/tin-fill-wire.png) · [Nocturne](docs/screenshots/tin-nocturne-aurora.png)

## Development

See the [developer guide](docs/client-architecture.md) for module ownership, data producers and tests. Start with `npm ci` and `npm run test:client` for browser-free checks.

## Data sources and licences

- The [Kartverket](https://hoydedata.no) NHM_DTM_TOPOBATHY_25833 elevation data is downsampled from 1 m to 10 m. See [Kartverket open data terms](https://www.kartverket.no/api-og-data/vilkar-for-bruk).
- Roads, trips, buildings, boundaries, names, amenities and mapped water are © OpenStreetMap contributors, retrieved via Overpass under [ODbL](https://www.openstreetmap.org/copyright).
- Forest and grid water use ESA WorldCover v200 2021, © ESA WorldCover project, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
- Bedrock, Quaternary deposits and structural data are © Norges geologiske undersøkelse (NGU), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
- The optional mesh builders use Shewchuk's Triangle through the Python `triangle` package. The project uses it for non-commercial purposes. Check its terms before commercial use.
- Three.js is [vendored under its own licence](vendor/three-0.160.0/LICENSE). The rendering code in this repository is otherwise free to copy and adapt.
