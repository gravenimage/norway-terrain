# Package C — TIN Builder (`tin_build.py`)

> Read `00-overview.md` first. Depends on Packages A (`water_features.json`)
> and B (`tin_geom.py`). Produces `tin/{z}/{x}/{y}.bin` (TIN1), `tin/meta.json`,
> and `footprints.bin` (FPR1). CLI:
>
> ```
> uv run --with numpy --with rasterio --with shapely --with scipy --with triangle \
>   python tin_build.py [--subset byrkjedal] [--levels 4 5 6] [--procs 8]
> ```

## C0. Inputs and global preprocessing (once, before tiling)

1. **DEM**: open `rogaland_10m.tif` with rasterio, read band 1 into memory
   (~1.5 GB float32 — fine). Build the vectorized bilinear `dem_sampler(x, y)`
   over **centred** coords (absolute = centred + CENTER; clamp to raster
   bounds, treat nodata as 0.0, floor at 0.0). Mirror the bilinear code in
   `water_polys.py:74-86`.
2. **Roads**: parse `osm.bin` (OSM2 — layout documented in
   `osm_fetch.py:142-150`; skip group classIdx 5 = kommune boundaries).
   OSM2 stores vertices in LineSegments pair order `(p0,p1),(p1,p2)…` —
   reassemble polylines by joining consecutive pairs while
   `pair[i].end == pair[i+1].start`; a break starts a new way. Drop z (we
   re-derive). **Bridges:** OSM2 has no bridge flag — re-read tags from
   `osm_raw.json` (`elements[].tags.bridge` truthy per way id) by matching way
   geometry endpooints to OSM2 polylines within 0.5 m; ways that match a
   bridge-tagged element get `bridge=True`. (~10 lines with a dict keyed by
   quantized first+last point.)
3. Densify all ways to ≤ 12.5 m (`osm.bin` is already ≤ 25 m from
   `osm_fetch.py`; halve it), then `z_roads = tin_geom.solve_road_profiles(...)`.
4. Build global feature sets (all shapely, centred coords):
   - `corridors[]` = `road_corridor(...)` per non-bridge way; union overlaps
     **per class** (`unary_union` of same-class corridor polys, then
     re-split to polygons). Keep per-way stations for the `ProfileField`.
   - `road_banks[]` = `road_bank(...)` per non-bridge way, minus the union of
     ALL corridor polys (roads win over banks at junctions).
   - `lakes[]` from `water_features.json` polygons (`wkind=="lake"`), each
     with `level = lake_level(...)`; **drop if level < 1.0 m** (sea guard).
     Subtract the corridor union from each lake poly (roads win; a culvert is
     implied).
   - `river_polys[]` (`wkind=="river"`): find intersecting `waterway=river`
     lines → axes via `waterway_axis`; polygons with no axis → move to lakes.
     Subtract corridor union.
   - `streams[]` = `waterway_axis` + `stream_bands` per line feature —
     **excluding** the parts inside any lake/river polygon
     (`difference`; a stream inside a lake is already water) and inside any
     corridor (bridge/culvert implied).
   - `road_profile = ProfileField(all road stations)`;
     `water_profile = ProfileField(all river-poly + stream axis stations)`.
5. **Spatial index**: one STRtree over all feature polygons with a parallel
   record list `(kind, cls, level_or_none, geom)` for classification and
   clipping queries.

## C1. Per-level feature filtering

| z | roads | lakes/river polys (min area m²) | river lines | streams |
| --- | --- | --- | --- | --- |
| 6 | all, full detail | 2,500 | yes | yes |
| 5 | all, DP-simplified 3 m | 62,500 | yes | no |
| 4 | all, DP-simplified 8 m | 250,000 | no | no |
| 3 | none | 1,000,000 | no | no |
| 0–2 | none | none | none | none |

DP = Douglas-Peucker (`shapely.simplify(preserve_topology=True)`) applied to
constraint linework only; z assignment still uses the full-detail profiles.
z0–z2 tiles are pure terrain TINs (they exist for far-out views).

## C2. Per-tile build (pure function → parallelizable)

`build_tile(z, x, y, shared) -> bytes | None` (None if fully outside DEM).

### a) Interior terrain points — restricted quadtree

Work on the tile's DEM window. Starting cells: 8×8 over the tile
(`cell0 = tileSize/8`); minimum cell `max(20.0, tileSize/512)` m.
For each cell: `err = max |DEM_samples − bilinear(corner values)|` over the
10 m samples inside (numpy slice per cell; corners from the same window).
If `err > TOL(z)` and cell > minimum, split into 4 and recurse. Collect the
**corner points of all leaf cells**, dedupe. This approximates greedy TIN
insertion well and is fast in numpy.

Vertex-budget loop: if total points (after constraint merge) > 30,000, raise
tol ×1.5 and redo (max 4 rounds; constraints are never dropped).

### b) Border lattice

Points every `BORDER_STEP(z) = tileSize/64` along each edge, ON the global
lattice (see overview). Plus the 4 corners. These are also included as
**segments** (the border ring, split at every border point) so CDT keeps the
hull exact.

### c) Constraints

Query the STRtree for features intersecting the tile bbox (+ 50 m pad).
Collect linework per source tag:

| source tag | geometry | z rule | vflag bit0 |
| --- | --- | --- | --- |
| `corridor_edge` | corridor poly boundaries | road profile | yes |
| `bank_toe` | road-bank outer boundaries | DEM | yes |
| `shoreline` | lake poly boundaries | lake level | yes |
| `river_edge` | river-poly boundaries | water profile | yes |
| `stream_edge` | stream water-poly boundaries | water profile | yes |
| `bank_top` | stream/river bank-poly outer boundaries | DEM | yes |

`prepare_constraints(tile_bbox, feature_sets, densify_max=25*2**(6-z))`.

### d) Point-set assembly

Order: `[border lattice] + [interior terrain] + [constraint points] +
[feature interior points]`, with a parallel `provenance` array. Rules:

- Drop interior terrain points within 1.0 m of any constraint segment
  (STRtree on segments) or inside any feature polygon.
- Feature interior points:
  - road **centreline stations** inside the tile (provenance `road_center`,
    z from road profile) — keeps the flat surface well-triangulated;
  - lake interior grid at `4×BORDER_STEP` spacing, ≥ 2 m inside the shoreline
    (provenance `lake_interior`, z = level);
  - river-poly interior grid likewise (z from water profile).
- Global dedupe on the 1 cm lattice; constraint points win collisions.

### e) CDT

```python
import triangle
out = triangle.triangulate({"vertices": pts, "segments": segs}, "p")
assert len(out["vertices"]) == len(pts)   # no Steiner points — input was noded
```

Wrap in `def cdt(pts, segs):` — the only place `triangle` is imported (licence
swap point, see overview). If the assert ever fires, log the tile id and the
offending constraint bbox and re-raise: it means noding/dedupe is buggy —
fix the input, do NOT relax the assert.

Drop triangles whose centroid is outside the tile (Triangle triangulates the
convex hull; border ring segments make hull == tile, so this should be rare —
assert < 1%).

### f) Z assignment (by provenance)

| provenance | z |
| --- | --- |
| border, terrain, `bank_toe`, `bank_top` | `dem_sampler(x, y)` |
| `corridor_edge`, `road_center` | `road_profile.z_at(x, y)` |
| `shoreline`, `lake_interior` | that lake's `level` |
| `river_edge`, `stream_edge`, water interiors | `water_profile.z_at(x, y)` |

Then the **shore clamp**: terrain/border vertices within 15 m outside any lake
polygon get `z = max(z, level + 0.1)` (STRtree query on lake polys buffered
15 m). Then **water-under-terrain guard**: stream/river water z additionally
`min(z_water, dem_at_vertex − 0.1)` so channels are always at least 0.1 m
below their local terrain even where `movingmin` lagged.

Border vertices keep pure DEM z **always** (they are shared with neighbours;
the clamp must therefore also be skipped for them — accept a ≤ 0.1 m shore
imperfection at tile borders rather than cracks; note this in code comments).

### g) Materials

Triangle centroids → STRtree containment, priority (high→low):
corridor (lowest cls wins → mat 1–5), stream water (9), river poly (8),
lake (7), road bank (6), water bank (10), else terrain (0).
CCW winding check: flip any triangle with negative signed area.

### h) Skirts + write

Duplicate every border-lattice and border-constraint vertex at
`z − (3·TOL(z) + 1.0)`, vflag bit2; stitch perimeter quads (walk border
vertices sorted along the perimeter); mat 255. Then quantize x,y to uint16
against tile origin/size, emit TIN1 per the overview layout (respect the
4-byte padding). Assert `nVerts < 65536`.

## C3. Outputs

- `tin/meta.json` per overview schema (include the per-z `tiles` index).
- `footprints.bin` (FPR1 per overview): full-detail corridor polys (kind 1,
  cls, bridge flag — bridge ways DO emit footprints even though they don't
  cut), lakes (2), river polys (3), stream water polys (4), binned to 4 km
  cells, clipped per cell.
- Progress printing in the style of `water_polys.py` (`print(..., flush=True)`).

## C4. Dev subset

`--subset byrkjedal`: parse `byrkjedal.bin` — format E391, parser reference
`src/client/features/roadtrip.js` (MAGIC at line 22; header has float64
centerX/centerY then float32 station data — mirror the JS reads exactly).
Subset bbox = stations bbox + 3,000 m pad; build only tiles intersecting it,
levels default `--levels 5 6`. This area (Ålgård→Byrkjedalstunet, Fv450) has
steep sidehill road, a river valley, and lakes.

## Tasks

- [ ] **C1t: tests first** — `tests/test_tin_build.py`:
  - `tile_bounds_py(6, 26, 14)` equals the JS formula: size 4062.5,
    `x0 = -105000 + 26·4062.5 = 625.0`, `x1 = 4687.5`,
    `y1 = 6700000 − 14·4062.5 = 6643125.0`, `y0 = 6639062.5`.
    Assert exactly these numbers (they mirror
    `src/client/terrain/tile-pyramid.js:25`).
  - OSM2 polyline reassembly: synthetic pair-order buffer of two polylines →
    round-trips to 2 ways with correct point counts.
  - Restricted quadtree on synthetic DEM `z = 0.002·x²` (curved): more points
    where curvature × tol demands; a planar DEM yields only the 8×8 corners.
  - Border lattice: two adjacent tiles (same z) produce identical shared-edge
    point lists (x, y) and identical DEM z from the same synthetic sampler —
    THE crack-free guarantee test.
  - TIN1 round-trip: build a tiny synthetic tile (flat DEM, one road crossing,
    one lake), encode, decode with a pure-python reader (write
    `read_tin1(bytes)` helper in the test), assert header fields, vertex
    count, mat histogram contains {0, corridor mat, 6, 7}, all corridor-vertex
    z equal within 1e-4 along a cross-section (the flatness assertion),
    lake verts exactly at level, and winding all CCW.
  - FPR1 round-trip: one road + one lake → cells, kinds, ring closure.
  Run via `uv run --with pytest --with numpy --with shapely --with scipy --with triangle --with rasterio pytest tests/test_tin_build.py -q` (fails: no module).
- [ ] **C2: implement `tin_build.py`** — C0 preprocessing + C2 per-tile +
  writers. Keep `build_tile` pure (all shared state passed in one dataclass) so
  `multiprocessing.Pool` works; `--procs 1` must give byte-identical output to
  `--procs 8` (determinism test: build one tile both ways, compare bytes).
- [ ] **C3: subset build.** Run with `--subset byrkjedal --levels 5 6`.
  Expect a few dozen tiles in minutes. Print totals: tiles, verts, tris, MB.
  Manually inspect one tile with the test reader: mat histogram non-trivial,
  z ranges sane (0–700 m in that valley).
- [ ] **C4: full build (after Package D confirms the subset renders).**
  `--levels 0 1 2 3 4 5 6`, all tiles. Record wall time and `tin/` size in the
  commit message. Add `tin/` and `footprints.bin` to `.gitignore` (committing
  them is a later decision).
- [ ] **C5: commit** after C3 (don't wait for C4):
  `feat(pipeline): TIN tile builder with road flattening and water carving`.

## Acceptance

- All pytest green, including the adjacent-tile border-identity test and the
  corridor cross-section flatness test.
- Subset build completes < 15 min; no tile exceeds 45k verts; zero CDT
  Steiner-point asserts.
- Byrkjedal subset spot checks (scripted, in `tests/test_tin_build.py` marked
  `@pytest.mark.subset`, skipped unless `tin/` exists): pick 5 random points on
  Fv450 from `byrkjedal.bin` stations; for each, the containing z6 tile has a
  road-material triangle within 8 m, and corridor vertices within 7.15 m of
  the station differ in z by < 0.05 m.
