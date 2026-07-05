# Single-thread tile-build performance log

Goal: significantly increase single-thread `build_tile` speed without
meaningfully compromising visual quality. Method: tight profile → hypothesis
→ change → re-measure loop on fixed representative tiles; byte-identical
output preferred (exact vectorizations), any behaviour-changing optimization
must re-pass the full subset probe suite.

Session start: (see git log for date) — 1 hour budget.

## Fixed measurement rig

Subset context (Byrkjedal), tiles:
- T1 = (6,18,35) — stream/lake-dense z6 (the former Steiner-assert tile)
- T2 = (5,11,18) — feature-heavy z5
- T3 = (6,24,38) — steep mostly-terrain z6

Timed with `time.perf_counter()` around bare `build_tile` calls after a
warm context; byte hashes recorded for identity checks.

## Baseline (before this session, after the vectorized quadtree)

From earlier profiling: T2 ≈ 6.1 s with `prepare_constraints` ≈ 1.7 s;
z6 profile before quadtree fix showed per-tile hotspots (post-quadtree):
`prepare_constraints` ≈ 8.2 s incl. ~663k single-point shapely `distance`
calls, STRtree `query` ≈ 2.8 s, `classify_materials_bulk` ≈ 2.7 s.
Fresh baseline measured below.

## Hypotheses queue

- H1 provenance assignment in `tin_geom.prepare_constraints` does a Python
  loop with per-point `Point()` + `.distance()` per source tag → vectorize
  with shapely 2 bulk ops (`shapely.points` array + `STRtree.query_nearest`
  / `dwithin`).
- H2 `_drop_near_constraints` per-point loops → bulk `dwithin` predicate.
- H3 `classify_materials_bulk` per-centroid loop → bulk
  `STRtree.query(..., predicate="intersects")`.
- H4 z-assignment / vflags per-vertex Python loops in `build_tile` →
  numpy masks over provenance arrays.
- H5 `nearest_lake_level` per-vertex loop → vectorized.
- H6 dem window sampling dtype/temporaries (minor).

## Experiments

### E0 — fresh baseline (session start)

| tile | time | sha256/16 |
| --- | --- | --- |
| T1 (6,18,35) | 11.68 s | fd642c129bf7875b |
| T2 (5,11,18) | 3.33 s | 8964c88bee04490d |
| T3 (6,24,38) | 3.28 s | 3c7cbca75981951d |

T1 profile: `prepare_constraints` 8.31 s (71%) — 595,386 single-point
shapely `.distance()` calls in the provenance loop. `classify_materials_bulk`
1.56 s; STRtree query 1.70 s; `ProfileField.z_at` 0.53 s.

### E1 (H1) — vectorize provenance assignment ✅ 3.0× on T1

Replaced per-point/per-line distance loop with one bulk STRtree
`dwithin(0.05)` query per tag over still-unresolved points, in priority
order. Also FIXES an order-dependence bug: the old loop let a later tag
steal exact ties on shared boundaries (corridor/shoreline), contradicting
the docstring and material priority — shared verts now resolve to the
higher-priority tag. Output NOT byte-identical (expected; tie semantics);
tin_geom 18/18 green; full probe suite re-run scheduled at session end.

| tile | before | after |
| --- | --- | --- |
| T1 | 11.68 s | 3.89 s |
| T2 | 3.33 s | 3.04 s |
| T3 | 3.28 s | 2.04 s |

### E2 (H4-adjacent) — vectorize ProfileField.z_at ✅ byte-identical

The per-query Python refinement loop (~30k queries x 2 profiles per tile)
replaced with numpy gathers over flat global station arrays plus per-station
prev/next index arrays; both candidate segments evaluated for all queries at
once. Same math -> hashes unchanged vs E1. T1 3.89->3.18 s, T2 3.04->2.54 s,
T3 2.04->1.55 s.

### E3 (H3) — classify_materials_bulk via grouped prepared contains_xy ✅ 12x stage, byte-identical

One `predicate="within"` STRtree query on ~30k centroids cost ~1.4 s. Now:
plain bbox query, group candidate pairs per geometry, vectorized
`shapely.contains_xy` per geometry against prepared geometries (prepared once
in build_level_context). within == contains for points off the boundary and
boundary points are excluded by both -> identical semantics. Stage 1.53 s ->
0.125 s. T1 3.18->2.17 s, T3 1.55->1.36 s. Hashes unchanged.

### E4 — DEM window cache across the tol-escalation retry loop ✅ byte-identical

T2 profile showed 6 `restricted_quadtree` calls re-sampling the SAME 1M-point
DEM window (0.80 s of `sample`) because the vertex-budget loop retries with
higher tol. Added an optional `grid_cache` dict keyed by (bbox, N), reused
across retries. T1 2.17->1.66 s, T2 2.40->1.55 s, T3 1.36->1.17 s.

### E5 — vectorize z-assignment + bulk nearest-lake levels ✅

Replaced the per-vertex provenance if/elif chain (~30k iterations) with
numpy masks over a provenance object-array (zhint applied last = same
precedence), and the per-vertex `nearest_lake_level` calls on the shoreline
and shore-clamp paths with one `STRtree.query_nearest` bulk call
(strictly-more-correct semantics than the scalar helper's 20 m candidate
buffer; rig hashes unchanged, full subset rebuild re-verified).
T1 1.66->1.56 s, T2 1.55->1.40 s, T3 1.17->1.09 s.

## Session result

| tile | session start | session end | speedup |
| --- | --- | --- | --- |
| T1 (6,18,35) feature-dense z6 | 11.68 s | 1.56 s | 7.5x |
| T2 (5,11,18) feature-heavy z5 | 3.33 s | 1.40 s | 2.4x |
| T3 (6,24,38) steep terrain z6 | 3.28 s | 1.09 s | 3.0x |

Subset end-to-end wall time: 639 s -> 146 s after E4 (4.4x); final E5
verification rebuild timed below.

Quality: E2-E4 are exact (byte-identical output, sha256-verified per tile).
E1 changes provenance tie-breaks on shared feature boundaries to match the
documented priority order (a bug fix in practice); full subset rebuild +
16-test probe suite re-run green (see below).

Not pursued (diminishing returns in budget): prepare_constraints internals
(union/node/snap ~0.5 s on dense tiles -- GEOS C calls, would need algorithmic
change), nearest_lake_level batching (~0.15 s), z-assign loop numpy masks
(~0.1 s), CDT itself (already C).

## Independent same-day validation (full region, pre-session code + crash fixes)

Full-region C0: 881 s total (had been >7 CPU-hours unfinished before the
STRtree scoping fixes). The z3 tile that crashed the first full build --
(3,4,2), 101,069 shoreline verts -- builds OK at 531 KB in 31 s with
per-level shoreline simplification (this session's speedups stack on top).
