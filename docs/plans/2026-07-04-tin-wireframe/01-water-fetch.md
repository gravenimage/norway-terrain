# Package A — OSM Water Fetch (`water_fetch.py`)

> Read `00-overview.md` first. This package has no repo dependencies and can
> run in parallel with Package B.

## Why OSM, not WorldCover

The existing `water.bin` derives from ESA WorldCover class 80 on a 48 m grid —
far too coarse for *crisp, constraint-edge shorelines*. OSM `natural=water`
polygons and `waterway=river|stream` lines give vector shorelines and channel
centrelines at metre-scale fidelity, matching the existing OSM road pipeline
style (`osm_fetch.py` is the model to imitate).

## Deliverables

1. `water_fetch.py` — fetch + reproject + filter + emit.
2. `water_raw.json` — cached raw Overpass response (git-ignored; large).
3. `water_features.json` — processed, compact, **the input to Package C**.
4. `tests/test_water_fetch.py` — unit tests over the pure processing functions
   (no network in tests).

## Overpass query

Reuse the endpoint list, headers, retry/backoff loop and cache-if-exists
pattern **verbatim** from `osm_fetch.py:41-61`. Query (bbox identical to the
road fetch for consistency):

```
[out:json][timeout:600];
(
  way["natural"="water"](58.0,4.0,60.5,7.5);
  relation["natural"="water"](58.0,4.0,60.5,7.5);
  way["waterway"~"^(river|stream)$"](58.0,4.0,60.5,7.5);
);
out geom;
```

Expect a large response (likely 100–400 MB). Stream it to `water_raw.json`
(`r.iter_content` → file) rather than holding `r.json()` twice in memory; then
`json.load` from disk. If every endpoint fails, exit non-zero with the last
error (same behaviour as `osm_fetch.py`).

## Processing rules

Reproject EPSG:4326 → EPSG:25833 with
`Transformer.from_crs("EPSG:4326", "EPSG:25833", always_xy=True)`, then centre
by subtracting `CENTER_X=25000.0`, `CENTER_Y=6570000.0`.

DEM-bbox filter in centred coords: keep features with ≥ 1 vertex inside
x ∈ [−75000, 75000], y ∈ [−130000, 130000].

### Polygons (`natural=water` ways and relations)

- A **way** with closed geometry (first == last within 0.5 m after
  projection): one outer ring, no holes. Drop unclosed ways (count + log).
- A **relation**: assemble rings from members (`out geom` supplies per-member
  `geometry`). Members with `role == "outer"` → outer rings, `role == "inner"`
  → holes. Ways may need chaining end-to-end to close rings: match endpoints
  within 0.5 m, greedy chaining; drop rings that fail to close (count + log).
  Associate each inner ring with the outer ring containing its first point.
- Classify polygon `wkind`:
  - `"river"` if tags have `water` ∈ {river, stream, canal} — these get the
    carved/sloping treatment in Package C.
  - `"lake"` otherwise (lake, reservoir, pond, unspecified).
- **Sea exclusion:** drop polygons with `water` ∈ {ocean, fjord, tidal,
  lagoon} or `tidal=yes`. (A second guard — solved level < 1.0 m — is applied
  later in Package C.)
- Drop polygons with |area| < 400 m² (below any z-level threshold; noise).
- Ring orientation: normalize outers CCW, inners CW (shapely
  `orient(polygon, sign=1.0)`).

### Lines (`waterway=river|stream`)

- Keep `waterway`, `name`, and parsed `width` (metres; the OSM `width` tag may
  be `"3"`, `"3 m"`, `"3.5"` — parse leading float, else `null`).
- Drop stream lines shorter than 200 m total length (noise; rivers keep all).
- Do NOT densify here — Package C densifies to its per-level station spacing.

## `water_features.json` schema

```json
{
  "crs": "EPSG:25833",
  "centered": true, "centerX": 25000.0, "centerY": 6570000.0,
  "polygons": [
    { "id": 123, "wkind": "lake",
      "outer": [[x, y], ...],
      "inners": [ [[x, y], ...], ... ],
      "area": 152340.5 }
  ],
  "lines": [
    { "id": 456, "kind": "river", "width": 8.0, "pts": [[x, y], ...] },
    { "id": 789, "kind": "stream", "width": null, "pts": [[x, y], ...] }
  ]
}
```

Coordinates rounded to 0.01 m (2 decimals) to keep the file compact.

## Structure `water_fetch.py` for testability

Pure functions (no I/O), each unit-tested:

```python
def parse_width(tag_value: str | None) -> float | None
def close_ways_into_rings(ways: list[list[tuple[float, float]]], tol: float = 0.5) -> tuple[list[list[tuple[float,float]]], int]
    # returns (closed_rings, n_dropped)
def classify_polygon(tags: dict) -> str | None   # "lake" | "river" | None (=drop)
def process_elements(elements: list[dict], project) -> dict  # full pipeline, injectable projector
```

`main()` wires fetch + `process_elements` + json dump. Follow `osm_fetch.py`'s
print-progress style.

## Tasks

- [ ] **A1: tests first.** Create `tests/test_water_fetch.py` covering:
  - `parse_width`: `"3"→3.0`, `"3.5 m"→3.5`, `"narrow"→None`, `None→None`.
  - `close_ways_into_rings`: two open ways that chain into one closed ring
    (share endpoints within 0.5 m); one way that cannot close → dropped count 1.
  - `classify_polygon`: `{"natural":"water"}→"lake"`;
    `{"natural":"water","water":"river"}→"river"`;
    `{"natural":"water","water":"fjord"}→None`; `{"tidal":"yes"}→None`.
  - `process_elements` with a synthetic element list (identity projector,
    coords already metre-scale): asserts polygon count, wkind, area sign,
    stream-length filter (a 150 m stream is dropped, 250 m kept), and that a
    closed way polygon smaller than 400 m² is dropped.
  Run `uv run --with pytest --with numpy --with shapely --with pyproj --with requests --with rasterio pytest tests/test_water_fetch.py -q` — expect import failure.
- [ ] **A2: implement `water_fetch.py`** per above until tests pass.
- [ ] **A3: real fetch.** Run
  `uv run --with numpy --with shapely --with pyproj --with requests python water_fetch.py`.
  Expect several minutes + a large `water_raw.json`. Sanity-print: N polygons
  (expect thousands — Rogaland is lake country), N river lines, N stream
  lines, total dropped counts. Spot-check: a known lake exists — search
  `features.json` (repo root) for a named lake (e.g. any `"type":"lake"` entry)
  and confirm a polygon within 500 m of its coordinates.
- [ ] **A4: housekeeping + commit.** Add `water_raw.json` to `.gitignore`.
  Commit `water_fetch.py`, `tests/test_water_fetch.py`, `.gitignore`, and
  `water_features.json` **if** < 50 MB (else gitignore it and note in the
  commit message that Package C consumers must run A3 locally).
  Message: `feat(pipeline): fetch OSM inland water (polygons + waterways)`.

## Acceptance

- Tests green; script idempotent (second run uses cache, produces identical
  `water_features.json`).
- `water_features.json` contains lakes, river polygons, river lines, stream
  lines, in centred EPSG:25833 metres, with no ocean/fjord polygons.
