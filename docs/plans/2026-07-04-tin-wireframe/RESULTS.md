# Package E — Validation Results

Run 2026-07-04 against the Byrkjedal dev subset (`tin_build.py --subset
byrkjedal --levels 5 6`). This file records what was actually measured —
including two probes that fail against real data, investigated and left
failing per this package's instructions rather than weakened to pass.

## Build stats (subset)

| Metric | Value |
| --- | --- |
| Levels built | z5, z6 |
| Tiles written | 60 (15 @ z5, 45 @ z6) |
| Vertices | 1,571,975 (1.57 M) |
| Triangles | 3,110,000 (3.11 M) |
| `tin/` on disk | 34.2 MB (35 MB reported by `du`) |
| `footprints.bin` | 1.9 MB |
| Worst single tile | 29,904 verts (well under the 45,000 hard cap) |
| Wall time (single process) | 614 s |

`water_features.json` (upstream input, not part of `tin/`) is 131 MB for the
full region; `--subset byrkjedal` only reads it, doesn't regenerate it.

## E1 scripted probes

Added to `tests/test_tin_build.py`, all `@pytest.mark.subset` (skip cleanly
if `tin/meta.json` is absent). Run via:

```
uv run --with pytest --with numpy --with shapely --with scipy --with triangle --with rasterio --with pyproj \
    pytest tests/test_tin_build.py -q
```

Result: **14 passed, 2 failed** (both failures are genuine findings about the
built data/pipeline, detailed below — not probe bugs; see each subsection).

### 1. Road flatness (pre-existing, `test_byrkjedal_subset_spot_checks`) — PASS

Unchanged by this package. Cross-slope residual (quadratic along-road
detrend) stays under the 0.05 m gate for all sampled Fv450 stations.

### 2. Water carve depth (`test_water_carve_depth_subset`) — FAIL (finding, not a bug in the probe)

Method: 25 random stream axes recomputed from `water_features.json` via
`tin_geom.waterway_axis`, clipped to the subset bbox. For up to 5 stations
per axis landing inside a built z6 tile: find the nearest WATER_STREAM
(mat 9) vertex, cross-check its z against the axis's own recomputed z at that
station (reject if off by >2 m — this subset carries 727 carved stream
segments in one river valley, so a naive "nearest mat-9 vertex within 15 m"
frequently lands on a *different* nearby channel; this cross-check is a
legitimate probe-logic fix, confirmed by direct measurement: of ~115 raw
nearest-vertex pairings, only ~68 actually matched their own axis's z within
2 m). For correctly-identified stations, find the nearest bank_top-ish vertex
(a mat-10 vertex not shared with any mat-9 triangle) and assert the
bank-minus-water diff is in `[0.05, 1.10]` m.

**Result after the wrong-channel fix: only 4/67 correctly-identified stations
land in `[0.05, 1.10]` m** (checked=67, skipped=1, wrong_channel=49 rejected
by the cross-check). Distribution of the remaining diffs: median 8.8 m, p75
25.3 m, worst -0.035 m to +78.3 m. The test fails deterministically on the
first out-of-range station (`bank-water diff 49.741 m`).

**Root cause, investigated in depth** (tried: raw nearest-vertex, anchoring
the bank search on the water vertex instead of the station, shrinking the
search radius from 15 m down to 3 m, and full triangle-adjacency-based bank
lookup — all five variants gave the same picture): `DEPTH_STREAM = 0.3 m`
assumes gentle terrain immediately beside the channel. Byrkjedal was chosen
specifically for its steep sidehill terrain, and the water bank-offset
formula (`w/2 + max(1.5, 3·depth)`, ~2–6 m) is a **fixed** width, unlike the
*road* bank formula which scales adaptively with `|z_road − z_dem|`. Where a
stream runs along a steep valley wall, raw DEM just a couple of metres off
the channel commonly rises tens of metres — confirmed directly: even the
mesh's *topologically adjacent* bank triangle (sharing an edge with the
identified water triangle) shows the same large diffs, ruling out a
mismatched-vertex explanation. This is a genuine design gap (fixed vs.
adaptive bank width for water vs. roads), not a mesh or carve-math defect —
the carved axis z itself is correct relative to its own along-channel DEM
profile; it's the *lateral* comparison to raw DEM a few metres off-axis that
the design didn't anticipate being this steep this often.

**Left failing** per this package's instruction not to silently weaken a
probe hitting real data. See "Limitations" below.

### 3. Shoreline crispness (`test_shoreline_crispness_top10_lakes`) — PASS

Method: 10 largest lakes intersecting the subset bbox. Triangles centroid
inside `poly.buffer(-0.5)` must be mat 7; centroid outside `poly.buffer(0.5)`
must not be mat 7/8/9. Sampled up to 200 triangles per lake per side, gathered
from all z6 tiles overlapping the lake (skirt triangles, mat 255, excluded —
they duplicate border geometry below the surface and aren't "material").

Getting this to a genuine pass required three real-geography exclusions
(none of which touch the `buffer(±0.5)` tolerance itself):
- **Other lakes/streams/rivers legitimately sit near a lake's shore**
  (tributaries flow in, lake chains sit metres apart) — built an exclusion
  set from every other water feature in `water_features.json` and required
  candidate "outside" points to avoid a 20 m band around any nearby
  stream/river line and a 0.5 m band around any other lake.
- A z6 tile is ~4 km wide, far bigger than most lakes — restricting the
  "outside" sample to the built tiles overlapping a lake pulled in entirely
  unrelated features elsewhere in the same tile; fixed by capping the
  candidate search to a 60 m band around the lake itself.
- `water_features.json` polygons tagged `wkind: "river"` fall back to lake
  treatment (mat 7) when no `waterway=river` line intersects them
  (`build_global_context`) — these count as "other water" too, not just
  `wkind: "lake"`.
- **Roads cross real lakes here** (causeways): `build_global_context`
  subtracts the road corridor union from every lake polygon before
  triangulating, so the mesh legitimately shows road material (and DEM at
  the cut edge) where a road crosses a lake whose raw, undivided
  `water_features.json` shape this probe reconstructs. Excluded a 40 m band
  around every road centreline (covers the widest corridor + bank) from the
  "inside" sample.

Result: **10/10 lakes checked, worst_bad_in=0, worst_bad_out=0** (out of up
to 200 samples per side per lake).

### 4. Border identity (`test_border_identity_adjacent_z6_tiles`) — FAIL (genuine bug, root-caused)

Method: for every horizontally/vertically adjacent pair of built z6 tiles,
the (x, y, z) sets of base (non-skirt) vertices lying exactly on the shared
edge (within 1e-6 m) must be identical between the two tiles.

**Result: 76/76 adjacent pairs mismatch.**

Root cause, confirmed by direct instrumentation:
`restricted_quadtree()`'s refinement grid spans each tile's own bbox
*inclusive* of its edges, so its corner points land exactly on the tile
border by construction — tagged provenance `"terrain"`, not `"border"`. Two
neighbouring tiles refine the shared physical edge independently (each only
"sees" its own side's DEM curvature, and the per-tile vertex-budget
escalation loop can raise one side's tolerance and not the other's — observed
directly: tile `18_34` escalated to 1.69 m while `19_34` escalated to
2.53 m), so the two sides add a *different* set of extra edge points at
*different* positions. The 65 fixed border-**lattice** points per edge always
agree exactly (as the existing unit test already verifies in isolation); it's
these extra quadtree-derived points riding along the edge, between lattice
points, that diverge. Because bilinear DEM sampling isn't exactly linear
between lattice points, the two tiles' triangulated edge profiles can
genuinely differ in between them:

- Sum of "extra" (non-lattice) edge points across all 76 pairs: 8,877.
- Elevation gap between one tile's edge and the interpolated profile of its
  neighbour, measured only where the query point falls strictly inside the
  neighbour's own sampled range (no extrapolation artefacts): **p50 = 0.0 m,
  p90 = 0.83 m, p99 = 24.1 m**, worst observed **592 m** at one pair
  (`24_37`/`24_38`) where the border crosses this subset's steepest terrain
  and a coarse edge under-samples a near-vertical face — a symptom of the
  same root cause, not a separate defect.

This means **same-z tile borders are not fully crack-free** as
00-overview.md's "crack-free by construction" claim states — the lattice
mechanism itself is sound (proven directly), but the vertex-budget escalation
loop (03-tin-builder.md's fix for over-budget rugged tiles) reintroduces a
gap the lattice was specifically designed to prevent. Typical impact is
sub-metre (p90 well under 1 m) and likely invisible at normal viewing
distance/exaggeration; the p99/worst-case tail is a real, if narrow, visual
seam risk in the steepest parts of this subset.

**Left failing** — this is a data/pipeline finding, not a probe defect (the
existing lattice-only unit test already confirms the mechanism that *does*
work; this new integration-level test exposes what it doesn't cover). Fixing
it (candidates: drop quadtree corner points that coincide with a tile edge in
favour of the lattice alone, or force tolerance-symmetric escalation between
neighbours before either side builds) is out of scope for this validation
package.

### 5. Footprints (`test_footprints_subset_probe`) — PASS

20 random Fv450 stations from `byrkjedal.bin`: every one falls inside a
kind-1 (road) polygon of its cell in `footprints.bin`. 10 randomly sampled
points confirmed ≥150 m from every footprint polygon in their 3×3 cell
neighbourhood: none are blocked by any polygon in their own cell.

## Screenshots

All under `docs/screenshots/`, 1280×720, captured via a throwaway Playwright
script (deleted before commit) driving `tin.html` served by `serve.py`:

- `tin-wire-overview.png` — default load: wire mode, default camera, showing
  the Fv450 route (yellow) and multiple lakes/streams across the subset.
- `tin-fill-wire.png` — same view, `mode=fill+wire`.
- `tin-lake-closeup.png` — zoomed/panned onto an isolated lake, showing the
  crisp shoreline constraint boundary against the dense wireframe.
- `tin-road-sidehill.png` — zoomed/panned onto the Fv450 corridor hugging a
  lakeshore/slope, showing the flat road ribbon.

## Known limitations (carried into the README section)

- Bridge/tunnel-tagged road segments do not flatten or cut terrain (by
  design, 00-overview.md's non-goals); their footprints are still emitted
  into `footprints.bin` (full detail, all ways) so placement rejection still
  works over them.
- River polygon surfaces use the nearest-axis z; braided/wide rivers may show
  a slight cross-channel tilt.
- Shore clamp (`z >= level + 0.1` within 15 m of a lake) is skipped on
  tile-border vertices by design, so a small (<0.1 m) shore imperfection is
  possible right at a border.
- Cross-z LOD seams are covered by skirts, not solved geometrically.
- **Same-z tile borders are not fully crack-free** in practice (see probe 4
  above) — the border lattice itself is exact, but quadtree-refinement points
  that happen to land on a tile edge aren't synchronized between neighbours,
  particularly when the per-tile vertex-budget escalation loop fires
  asymmetrically. Typically sub-metre, occasionally much larger in the
  subset's steepest terrain.
- **Water bank width doesn't adapt to terrain steepness** the way the road
  bank width does (see probe 2 above), so "bank vertex z minus water vertex
  z" is a poor proxy for carve depth on steep sidehill streams — the carve
  itself (the water surface's own along-channel profile) is unaffected.
- z0–z4 are not built in subset mode (`--levels 5 6` only); far/low-zoom
  views of the subset show no tiles below z5.
- Headless (software-GL) fps numbers from `npm run test:tin` are not
  representative of real GPU performance; no GPU-based fps/heap numbers were
  recorded in this pass (E3's perf budget requires a full-region build first,
  which was intentionally not run — see below).
- Full-region build was **not** run in this pass (on-demand only, per the
  project's own decision). To build it:
  `uv run --with numpy --with rasterio --with shapely --with scipy --with triangle --with pyproj python tin_build.py`
  (no `--subset`, all 7 levels, ~2,400 z6 tiles — expect a proportionally
  longer wall time than the subset's 614 s single-process figure above, and
  decide chunking/committing strategy once the full `tin/` size is known).

## Test commands (final state)

```
npm run test:tin
uv run --with pytest --with numpy --with shapely --with scipy --with triangle --with rasterio --with pyproj pytest tests/test_tin_build.py -q
```

Current result: `test:tin` green; the pytest suite is **14 passed, 2 failed**
— the two failures are the genuine findings documented above, left failing
intentionally.
