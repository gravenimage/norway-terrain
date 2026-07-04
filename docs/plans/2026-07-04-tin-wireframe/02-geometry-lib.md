# Package B — Geometry Library (`tin_geom.py`)

> Read `00-overview.md` first. Pure-computation library: **no file I/O, no
> network, no rasterio** in this module. Every function takes arrays/callables
> and returns arrays/shapely geometries, so everything is unit-testable with
> synthetic data. Package C wires it to the real DEM and OSM/water inputs.

Dependencies: `numpy`, `shapely>=2.0`, `scipy` (only `scipy.spatial.cKDTree`).

A `dem_sampler` argument always means `Callable[[np.ndarray, np.ndarray], np.ndarray]`
— vectorized bilinear DEM sampling of centred x, y arrays returning metres
(Package C provides it; tests pass lambdas like `lambda x, y: 0.05 * x`).

## B1. Longitudinal road smoothing

```python
def smooth_elevations(dist, z, *, max_grade=0.10, max_deviation=4.0,
                      iterations=12, pinned=None) -> np.ndarray
```

Grade- and deviation-limited smoothing. Implementation: per iteration,
(1) 0.25/0.5/0.25 binomial smooth of interior samples, (2) clip to
`src ± max_deviation`, (3) forward pass clamping `|Δz| ≤ max_grade·Δdist`,
(4) backward pass same, (5) clip again, (6) **reset pinned indices**:
`pinned` is `dict[int, float]` of sample index → fixed z, applied at the end
of every iteration (used for junction consistency). This is the algorithm from
`docs/superpowers/plans/2026-05-13-road-cuts-implementation.md:219-249`
(`smooth_elevations`) — lift that code, add the `pinned` parameter.

## B2. Road graph + junction solve

Ways come in as `[{ "cls": int 0..4, "pts": [(x, y), ...], "bridge": bool }]`
(centred coords, already densified to ≤ 12.5 m by the caller).

```python
def junction_nodes(ways) -> dict[tuple[int, int], list[tuple[int, int]]]
    # key = (round(x*100), round(y*100)) quantized 1 cm
    # value = list of (way_index, point_index) touching that key
```

A junction key is kept only if ≥ 2 *distinct ways* touch it. Consider way
**endpoints** always; also test each way's **interior** points against the set
of other ways' endpoint keys (captures T-junctions where a side road ends on a
through way's interior vertex).

```python
def solve_road_profiles(ways, dem_sampler) -> list[np.ndarray]
    # returns z_road per way, aligned with way pts
```

Algorithm (deterministic, two-pass):
1. Per way: `dist` = cumulative length; `z0` = `dem_sampler` at points;
   `z1 = smooth_elevations(dist, z0)`.
2. For each junction key: `z_node = mean` of all incident ways' `z1` at their
   touching indices.
3. Per way: re-run `smooth_elevations` with `pinned = {point_index: z_node}`
   for every junction on that way. Return the result.

Bridge-flagged ways are **excluded from flattening** downstream but still
participate in junction solving (their endpoint z anchors neighbours).

## B3. Variable-width polyline offsetting

```python
def offset_polyline(pts: np.ndarray, off_left: np.ndarray,
                    off_right: np.ndarray) -> tuple[np.ndarray, np.ndarray]
```

`pts` is (N,2); offsets are per-point (N,) metres. Normals from central
differences (endpoints use one-sided), unit-normalized with 1e-6 floor —
same tangent scheme as `_side_samples` in the road-cuts plan doc
(`docs/superpowers/plans/2026-05-13-road-cuts-implementation.md:484-507`).
Left = `(-ty, tx)` side. Mitre spikes on tight bends: clamp each offset point
so its distance to its source point ≤ 2.5 × its offset value (cheap mitre
limit). Self-intersection cleanup happens at polygon level (below), not here.

```python
def band_polygon(pts, off_left, off_right) -> shapely.Polygon | MultiPolygon
    # left line + reversed right line → ring → shapely .buffer(0) to heal
    # self-intersections; return the largest-area piece if MultiPolygon and
    # the rest are < 5% of total area, else the MultiPolygon.
```

## B4. Road corridors and banks

```python
ROAD_HALF_W = [6.5, 5.0, 4.0, 3.25, 2.75]
FLAT_FACTOR = 1.1

def road_corridor(way_pts, z_road, cls) -> dict
    # {"poly": band_polygon at constant halfW*1.1,
    #  "stations": np.ndarray (N,4) of x, y, z_road, dist,
    #  "cls": cls}

def road_bank(way_pts, z_road, cls, dem_sampler) -> shapely geometry
    # Outer bank-toe band: per-station width
    #   edge = ROAD_HALF_W[cls] * FLAT_FACTOR
    #   z_edge_terrain(side) = dem_sampler at offset (edge + 2.0) on that side
    #   bankW(side) = clip(1.5 * |z_road - z_edge_terrain|, 2.0, 30.0)
    # bank polygon = band_polygon(pts, edge+bankW_left, edge+bankW_right)
    #                minus the corridor polygon  (shapely difference)
```

The bank band's *outer* boundary is the "bank toe" constraint (vertices take
DEM z); its inner boundary is the corridor edge (vertices take road z), so
triangulation linearly interpolates the cut/fill slope across the band.

## B5. Lake level

```python
def lake_level(polygon: shapely.Polygon, dem_sampler) -> float
```

Sample the DEM on a square grid inside the polygon (grid step chosen so ≤ 4096
samples: `step = max(10.0, sqrt(area / 4096))`; use
`shapely.contains_xy` for the mask — vectorized in shapely 2). Return the 10th
percentile, floored at 0.0. If < 8 samples land inside (tiny ponds), fall back
to min of samples along the exterior ring coordinates.

## B6. Waterway carving (rivers & streams as lines)

```python
DEPTH_RIVER, DEPTH_STREAM = 0.8, 0.3

def waterway_axis(pts, kind, width, dem_sampler) -> dict
```

1. Densify pts to ≤ 12.5 m; `dist` cumulative; `z_dem` sampled.
2. `w = width or (8.0 if kind == "river" else 2.0)`;
   `depth = DEPTH_RIVER if kind == "river" else DEPTH_STREAM`.
3. **Orient downstream:** if mean of first 10% of `z_dem` < mean of last 10%,
   reverse everything (OSM rivers are usually digitized downstream, but don't
   trust it).
4. `z_floorish = movingmin(z_dem, window=±100 m)` (window in metres → index
   window from `dist`), then `z_water_raw = z_floorish − depth`.
5. **Monotone non-increasing downstream:** `z_water = np.minimum.accumulate(z_water_raw)`.
6. 3-tap smooth (0.25/0.5/0.25) twice; re-apply `minimum.accumulate`.
7. Return `{"stations": (N,4) x,y,z_water,dist, "w": w, "depth": depth,
   "bankOffset": w/2 + max(1.5, 3*depth)}`.

```python
def stream_bands(axis) -> dict
    # {"water_poly": band_polygon(pts, w/2, w/2),
    #  "bank_poly":  band_polygon(pts, bankOffset, bankOffset) minus water_poly}
```

Bank-top constraint vertices (outer boundary of `bank_poly`) take DEM z;
water-edge vertices (boundary of `water_poly`) and any interior water points
take the axis z at their nearest-station projection — giving banks that drop
0.1–1.0 m into the channel.

**River polygons** (from `water_features.json`, `wkind == "river"`): the water
surface is *not* flat. Package C finds `waterway=river` lines intersecting the
polygon and builds their axes with B6; every polygon-boundary/interior water
vertex then takes z from the nearest axis station (KDTree, next section). If
no line intersects, treat the polygon as a lake (flat at `lake_level`).

## B7. Nearest-profile z lookup (shared by roads and rivers)

```python
class ProfileField:
    def __init__(self, station_xyzd_list: list[np.ndarray]): ...
        # concatenates stations of many ways; cKDTree over (x, y);
        # remembers (way_id, index-within-way) per station
    def z_at(self, x: np.ndarray, y: np.ndarray) -> np.ndarray
        # nearest station via KDTree, then refine: project the query point
        # onto the two segments adjacent to that station (same way only),
        # take z linearly interpolated along the closer projection.
```

This makes corridor z continuous along the road (no 12.5 m stair-steps) and is
reused verbatim for river-polygon surfaces.

## B8. Constraint preparation (per tile)

```python
def prepare_constraints(tile_bbox, feature_sets, *, densify_max: float,
                        quant: float = 0.01) -> dict
    # returns {"points": (P,2) float64, "segments": (S,2) int32 indices into points,
    #          "provenance": list of per-point source tags}
```

`feature_sets` is an ordered list of `(source_tag, list[shapely lines/rings])`
— corridor edges, bank toes, shorelines, water edges, bank tops. Steps:

1. Clip every line/ring to the tile box (`shapely.intersection`), drop pieces
   shorter than 0.05 m.
2. **Node everything:** `shapely.unary_union` of all clipped linework — after
   this, segments only meet at shared endpoints (Triangle `'p'` will insert no
   Steiner points).
3. Densify each resulting segment chain to edges ≤ `densify_max`.
4. Quantize coordinates to `quant` (snap to 1 cm lattice), dedupe identical
   points, drop degenerate zero-length segments.
5. Provenance per point: the source tag whose original geometry is nearest
   (within 0.05 m); union-created intersection points get the higher-priority
   tag (priority per `00-overview.md` material order).

Border-crossing determinism: points where constraints meet the tile edge come
out of the same `intersection()` on the same source geometry for both
neighbouring tiles; the 1 cm quantization guarantees bit-equality.

## Tasks

- [ ] **B1t: tests first.** `tests/test_tin_geom.py`. Concrete cases:
  - `smooth_elevations`: the exact test from the road-cuts plan
    (`dist=[0,25,50,75,100]`, `z=[100,100.5,118,101,101.5]`,
    `max_grade=0.08, max_deviation=4.0` → deviation ≤ 4.0001, grade ≤ 0.0801,
    `out[2] < 118`). Plus: `pinned={0: 100.0, 4: 101.5}` keeps both ends exact.
  - `junction_nodes`: two ways sharing an endpoint at (100, 200) → one key
    with two entries; a way ending on another's interior vertex → junction.
  - `solve_road_profiles`: two ways meeting at a shared endpoint over
    `dem = lambda x, y: 0.1 * x` → both profiles agree at the shared point
    to < 1e-4.
  - `offset_polyline`: straight E-W line, off 5.0 both sides → left line at
    y+5, right at y−5 (|err| < 1e-6).
  - `band_polygon`: straight 100 m line, width 5 both sides → area ≈ 1000 ± 1.
  - `road_corridor`: cls 0 → half-width 7.15 (6.5 × 1.1); corridor polygon
    width ≈ 14.3.
  - `road_bank`: flat DEM equal to road z → bankW clamps to 2.0 both sides;
    DEM 20 m below road (`dem = lambda x, y: z_road - 20`) → bankW 30.0 (cap).
  - `lake_level`: square 200×200 polygon over `dem = 10 + 0.01*x` → level ≈
    10th percentile (compute expected analytically ± 0.1).
  - `waterway_axis`: stream over descending ramp DEM: z_water strictly
    non-increasing, `z_dem − z_water ≥ 0.3 − ε` everywhere after the first
    window; uphill-digitized input gets reversed (assert stations order).
  - `ProfileField.z_at`: single straight way, query 3 m off-axis midway →
    interpolated z between stations (< 1e-3 error).
  - `prepare_constraints`: two crossing 100 m lines in one tile → union adds
    the crossing point; all segments ≤ densify_max; no duplicate points; the
    crossing point appears exactly once.
  Run: `uv run --with pytest --with numpy --with shapely --with scipy pytest tests/test_tin_geom.py -q` → import error.
- [ ] **B2: implement `tin_geom.py`** (sections B1–B8) until tests pass.
  Keep it one file, ~500 lines, docstrings in repo style.
- [ ] **B3: commit.** `feat(pipeline): TIN geometry library (corridors, carving, constraints)`.

## Acceptance

All tests green; no I/O anywhere in `tin_geom.py`; every public function has a
docstring stating units (metres, centred EPSG:25833) and array shapes.
