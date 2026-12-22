"""Pure-computation TIN geometry library: corridors, banks, water carving,
constraint preparation.

No file I/O, no network, no rasterio anywhere in this module. Every function
takes arrays/callables and returns arrays/shapely geometries so it is fully
unit-testable with synthetic data (see `tests/test_tin_geom.py`).

Units: all lengths/coordinates are metres in the centred, local EPSG:25833
frame used by the rest of the pipeline (see docs/plans/2026-07-04-tin-wireframe
/00-overview.md). `dem_sampler` is always
`Callable[[np.ndarray, np.ndarray], np.ndarray]` — vectorized bilinear DEM
sampling of centred x, y arrays, returning metres.
"""
from __future__ import annotations

import math
from typing import Callable, Sequence

import numpy as np
import shapely
from shapely.geometry import LineString, MultiLineString, MultiPolygon, Point, Polygon, box
from shapely.geometry.base import BaseGeometry
from scipy.spatial import cKDTree


DemSampler = Callable[[np.ndarray, np.ndarray], np.ndarray]


# ---------------------------------------------------------------------------
# Small shared helpers
# ---------------------------------------------------------------------------

def _cumulative_dist(pts: np.ndarray) -> np.ndarray:
    """Cumulative Euclidean arc length along an (N,2) polyline, metres."""
    pts = np.asarray(pts, dtype=np.float64)
    if len(pts) == 0:
        return np.zeros(0, dtype=np.float64)
    seg = np.hypot(np.diff(pts[:, 0]), np.diff(pts[:, 1]))
    return np.concatenate([[0.0], np.cumsum(seg)])


def _tangents(pts: np.ndarray) -> np.ndarray:
    """Central-difference tangent vectors (N,2), one-sided at endpoints."""
    pts = np.asarray(pts, dtype=np.float64)
    n = len(pts)
    t = np.zeros((n, 2), dtype=np.float64)
    if n == 1:
        t[0] = (1.0, 0.0)
        return t
    t[0] = pts[1] - pts[0]
    t[-1] = pts[-1] - pts[-2]
    if n > 2:
        t[1:-1] = pts[2:] - pts[:-2]
    return t


# ---------------------------------------------------------------------------
# B1. Longitudinal road smoothing
# ---------------------------------------------------------------------------

def smooth_elevations(
    dist: np.ndarray,
    z: np.ndarray,
    *,
    max_grade: float = 0.10,
    max_deviation: float = 4.0,
    iterations: int = 12,
    pinned: dict[int, float] | None = None,
) -> np.ndarray:
    """Smooth DEM road samples while bounding grade and deviation from terrain.

    `dist` and `z` are (N,) metres (cumulative distance, elevation). Per
    iteration: 0.25/0.5/0.25 binomial smooth of interior samples, clip to
    `src +/- max_deviation`, forward + backward grade-limiting passes, clip
    again, then reset any `pinned` sample index to its fixed z (used to force
    junction consistency across ways). Lifted from
    docs/superpowers/plans/2026-05-13-road-cuts-implementation.md:219-249,
    with the `pinned` parameter added.

    Returns (N,) float32 smoothed elevations.
    """
    d = np.asarray(dist, dtype=np.float32)
    src = np.asarray(z, dtype=np.float32)
    if len(src) <= 2:
        out = src.copy()
        if pinned:
            for i, val in pinned.items():
                out[i] = val
        return out

    out = src.copy()
    for _ in range(iterations):
        prev = out.copy()
        out[1:-1] = prev[:-2] * 0.25 + prev[1:-1] * 0.5 + prev[2:] * 0.25
        out = np.clip(out, src - max_deviation, src + max_deviation)
        for i in range(1, len(out)):
            step = max(float(d[i] - d[i - 1]), 1e-3)
            lim = max_grade * step
            out[i] = min(out[i], out[i - 1] + lim)
            out[i] = max(out[i], out[i - 1] - lim)
        for i in range(len(out) - 2, -1, -1):
            step = max(float(d[i + 1] - d[i]), 1e-3)
            lim = max_grade * step
            out[i] = min(out[i], out[i + 1] + lim)
            out[i] = max(out[i], out[i + 1] - lim)
        out = np.clip(out, src - max_deviation, src + max_deviation)
        if pinned:
            for i, val in pinned.items():
                out[i] = val
    return out.astype(np.float32)


# ---------------------------------------------------------------------------
# B2. Road graph + junction solve
# ---------------------------------------------------------------------------

def _quantize_key(pt: tuple[float, float]) -> tuple[int, int]:
    return (round(pt[0] * 100), round(pt[1] * 100))


def junction_nodes(ways: Sequence[dict]) -> dict[tuple[int, int], list[tuple[int, int]]]:
    """Find junctions among road ways.

    `ways` is `[{"cls": int 0..4, "pts": [(x, y), ...], "bridge": bool}, ...]`
    (centred metres). Key = `(round(x*100), round(y*100))`, quantized to 1 cm.
    A key is kept only if >= 2 *distinct ways* touch it. Way endpoints are
    always considered; each way's interior points are also tested against the
    set of other ways' endpoint keys (captures T-junctions where a side road
    ends on a through way's interior vertex).

    Returns key -> list of (way_index, point_index) touching that key.
    """
    endpoint_entries: dict[tuple[int, int], list[tuple[int, int]]] = {}
    for wi, way in enumerate(ways):
        pts = way["pts"]
        n = len(pts)
        for pidx in {0, n - 1}:
            key = _quantize_key(pts[pidx])
            endpoint_entries.setdefault(key, []).append((wi, pidx))

    result: dict[tuple[int, int], list[tuple[int, int]]] = {}
    for key, entries in endpoint_entries.items():
        distinct_ways = {wi for wi, _ in entries}
        if len(distinct_ways) >= 2:
            result[key] = list(entries)

    for wi, way in enumerate(ways):
        pts = way["pts"]
        n = len(pts)
        for pidx in range(1, n - 1):
            key = _quantize_key(pts[pidx])
            other_entries = endpoint_entries.get(key)
            if not other_entries:
                continue
            distinct_ways = {w for w, _ in other_entries} | {wi}
            if len(distinct_ways) < 2:
                continue
            combined = list(result.get(key, []))
            for e in other_entries:
                if e not in combined:
                    combined.append(e)
            if (wi, pidx) not in combined:
                combined.append((wi, pidx))
            result[key] = combined

    return result


def solve_road_profiles(ways: Sequence[dict], dem_sampler: DemSampler | None) -> list[np.ndarray]:
    """Deterministic two-pass road elevation solve.

    1. Per way: smooth raw DEM samples with `smooth_elevations`.
    2. Per junction: average the incident ways' pass-1 z at their touching
       indices.
    3. Per way: re-smooth from raw DEM samples, pinning junction indices to
       their averaged node z.

    Bridge-flagged ways still participate (their endpoint z anchors
    neighbours) even though downstream consumers exclude them from flattening.

    Returns a list of (N_i,) float32 arrays, aligned with each way's pts.
    """
    z1_list: list[np.ndarray] = []
    dist_list: list[np.ndarray] = []
    samples = []
    for way in ways:
        pts = np.asarray(way["pts"], dtype=np.float64)
        dist = _cumulative_dist(pts)
        # Windowed builds pre-sample all stations in spatial order.
        z0 = np.asarray(way["samples"] if "samples" in way else
                        dem_sampler(pts[:, 0], pts[:, 1]), dtype=np.float64)
        if way.get("bridge") or way.get("tunnel"):
            z0 = np.interp(dist, [0, dist[-1]], [z0[0], z0[-1]])
        samples.append(z0)
        z1 = smooth_elevations(dist, z0)
        z1_list.append(z1)
        dist_list.append(dist)

    junctions = junction_nodes(ways)
    node_z: dict[tuple[int, int], float] = {}
    for key, entries in junctions.items():
        vals = [z1_list[wi][pidx] for wi, pidx in entries]
        node_z[key] = float(np.mean(vals))

    way_pins: list[dict[int, float]] = [dict() for _ in ways]
    for key, entries in junctions.items():
        z_node = node_z[key]
        for wi, pidx in entries:
            way_pins[wi][pidx] = z_node

    results: list[np.ndarray] = []
    for wi, dist in enumerate(dist_list):
        z0 = samples[wi]
        pinned = way_pins[wi] if way_pins[wi] else None
        z2 = smooth_elevations(dist, z0, pinned=pinned)
        results.append(z2)
    return results


# ---------------------------------------------------------------------------
# B3. Variable-width polyline offsetting
# ---------------------------------------------------------------------------

def offset_polyline(
    pts: np.ndarray, off_left: np.ndarray, off_right: np.ndarray
) -> tuple[np.ndarray, np.ndarray]:
    """Offset a polyline to both sides by a per-point variable distance.

    `pts` is (N,2) metres; `off_left`/`off_right` are (N,) metres. Normals
    come from central differences (one-sided at endpoints), same tangent
    scheme as `_side_samples` in
    docs/superpowers/plans/2026-05-13-road-cuts-implementation.md:484-507.
    Left side = `(-ty, tx)` direction. Each offset point is clamped so its
    distance to its source point is <= 2.5x its offset value (cheap mitre
    limit on tight bends). Self-intersection cleanup happens at the polygon
    level (`band_polygon`), not here.

    Returns (left (N,2), right (N,2)) float64 arrays.
    """
    pts = np.asarray(pts, dtype=np.float64)
    off_left = np.asarray(off_left, dtype=np.float64)
    off_right = np.asarray(off_right, dtype=np.float64)
    t = _tangents(pts)
    length = np.hypot(t[:, 0], t[:, 1])
    length = np.maximum(length, 1e-6)
    tx = t[:, 0] / length
    ty = t[:, 1] / length
    nx = -ty
    ny = tx

    left = pts + np.column_stack([nx, ny]) * off_left[:, None]
    right = pts - np.column_stack([nx, ny]) * off_right[:, None]

    # mitre clamp: distance to source point <= 2.5 * offset
    def _clamp(side_pts: np.ndarray, off: np.ndarray) -> np.ndarray:
        d = np.hypot(side_pts[:, 0] - pts[:, 0], side_pts[:, 1] - pts[:, 1])
        max_d = 2.5 * np.maximum(off, 1e-9)
        scale = np.minimum(1.0, max_d / np.maximum(d, 1e-9))
        return pts + (side_pts - pts) * scale[:, None]

    left = _clamp(left, off_left)
    right = _clamp(right, off_right)
    return left, right


def band_polygon(pts: np.ndarray, off_left: np.ndarray, off_right: np.ndarray):
    """Build a variable-width band polygon around a centreline.

    Left line + reversed right line form a ring; `.buffer(0)` heals any
    self-intersections on tight bends. If the result is a MultiPolygon and
    all but the largest piece total < 5% of the overall area, returns just
    the largest piece; otherwise returns the MultiPolygon as-is.

    Returns a shapely Polygon or MultiPolygon.
    """
    left, right = offset_polyline(pts, off_left, off_right)
    ring_coords = np.vstack([left, right[::-1]])
    poly = Polygon(ring_coords).buffer(0)
    if isinstance(poly, MultiPolygon):
        pieces = sorted(poly.geoms, key=lambda g: g.area, reverse=True)
        total = sum(g.area for g in pieces)
        if total > 0 and (total - pieces[0].area) < 0.05 * total:
            return pieces[0]
        return poly
    return poly


# ---------------------------------------------------------------------------
# B4. Road corridors and banks
# ---------------------------------------------------------------------------

ROAD_HALF_W = [6.5, 5.0, 4.0, 3.25, 2.75]
FLAT_FACTOR = 1.1


def road_corridor(way_pts: np.ndarray, z_road: np.ndarray, cls: int) -> dict:
    """Build the flat road corridor: a constant-half-width band polygon plus
    centreline stations carrying z_road.

    `way_pts` (N,2) metres, `z_road` (N,) metres (from `solve_road_profiles`).

    Returns {"poly": Polygon|MultiPolygon at half-width `ROAD_HALF_W[cls] *
    FLAT_FACTOR`, "stations": (N,4) x,y,z_road,dist, "cls": cls}.
    """
    way_pts = np.asarray(way_pts, dtype=np.float64)
    z_road = np.asarray(z_road, dtype=np.float64)
    n = len(way_pts)
    half_w = ROAD_HALF_W[cls] * FLAT_FACTOR
    off = np.full(n, half_w, dtype=np.float64)
    poly = band_polygon(way_pts, off, off)
    dist = _cumulative_dist(way_pts)
    stations = np.column_stack([way_pts[:, 0], way_pts[:, 1], z_road, dist])
    return {"poly": poly, "stations": stations, "cls": cls}


def road_bank(way_pts: np.ndarray, z_road: np.ndarray, cls: int, dem_sampler: DemSampler):
    """Build the outer cut/fill bank band beside a road corridor.

    Per station, per side: `edge = ROAD_HALF_W[cls] * FLAT_FACTOR`;
    `z_edge_terrain` sampled at `edge + 2.0` m offset; `bankW = clip(1.5 *
    |z_road - z_edge_terrain|, 2.0, 30.0)`. The returned polygon is the
    band from `edge` to `edge + bankW` on each side, with the corridor
    polygon itself subtracted (shapely difference) so its outer boundary
    (bank toe) takes DEM z and its inner boundary (corridor edge) takes
    road z when triangulated.

    Returns a shapely Polygon or MultiPolygon.
    """
    way_pts = np.asarray(way_pts, dtype=np.float64)
    z_road = np.asarray(z_road, dtype=np.float64)
    n = len(way_pts)
    edge = ROAD_HALF_W[cls] * FLAT_FACTOR

    sample_off = np.full(n, edge + 2.0, dtype=np.float64)
    left_pts, right_pts = offset_polyline(way_pts, sample_off, sample_off)
    z_edge_left = np.asarray(dem_sampler(left_pts[:, 0], left_pts[:, 1]), dtype=np.float64)
    z_edge_right = np.asarray(dem_sampler(right_pts[:, 0], right_pts[:, 1]), dtype=np.float64)

    bank_w_left = np.clip(1.5 * np.abs(z_road - z_edge_left), 2.0, 30.0)
    bank_w_right = np.clip(1.5 * np.abs(z_road - z_edge_right), 2.0, 30.0)

    outer_left = edge + bank_w_left
    outer_right = edge + bank_w_right
    outer_poly = band_polygon(way_pts, outer_left, outer_right)

    corridor_off = np.full(n, edge, dtype=np.float64)
    corridor_poly = band_polygon(way_pts, corridor_off, corridor_off)

    return outer_poly.difference(corridor_poly)


# ---------------------------------------------------------------------------
# B5. Lake level
# ---------------------------------------------------------------------------

def lake_level(polygon, dem_sampler: DemSampler) -> float:
    """Solve a flat lake water level from DEM samples inside the polygon.

    Samples the DEM on a square grid (cell-centred), step chosen so <= 4096
    samples: `step = max(10.0, sqrt(area / 4096))`. Returns the 10th
    percentile of interior samples, floored at 0.0. If fewer than 8 samples
    land inside (tiny ponds), falls back to the min of samples along the
    exterior ring coordinates.
    """
    minx, miny, maxx, maxy = polygon.bounds
    area = polygon.area
    step = max(10.0, math.sqrt(area / 4096.0)) if area > 0 else 10.0

    xs = np.arange(minx + step / 2.0, maxx, step)
    ys = np.arange(miny + step / 2.0, maxy, step)
    if len(xs) == 0 or len(ys) == 0:
        xs = np.array([(minx + maxx) / 2.0])
        ys = np.array([(miny + maxy) / 2.0])
    xx, yy = np.meshgrid(xs, ys)
    xx = xx.ravel()
    yy = yy.ravel()

    mask = shapely.contains_xy(polygon, xx, yy)
    if mask.sum() < 8:
        ring = np.asarray(polygon.exterior.coords)
        zs = np.asarray(dem_sampler(ring[:, 0], ring[:, 1]), dtype=np.float64)
        return max(float(np.min(zs)), 0.0)

    zs = np.asarray(dem_sampler(xx[mask], yy[mask]), dtype=np.float64)
    level = float(np.percentile(zs, 10))
    return max(level, 0.0)


# ---------------------------------------------------------------------------
# B6. Waterway carving (rivers & streams as lines)
# ---------------------------------------------------------------------------

DEPTH_RIVER = 0.8
DEPTH_STREAM = 0.3


def _densify_polyline(pts: np.ndarray, max_len: float) -> np.ndarray:
    pts = np.asarray(pts, dtype=np.float64)
    if len(pts) < 2:
        return pts.copy()
    out = [pts[0]]
    for i in range(1, len(pts)):
        p0 = pts[i - 1]
        p1 = pts[i]
        seg_len = math.hypot(p1[0] - p0[0], p1[1] - p0[1])
        if seg_len <= max_len or seg_len < 1e-9:
            out.append(p1)
            continue
        n = int(math.ceil(seg_len / max_len))
        for k in range(1, n + 1):
            t = k / n
            out.append(p0 + (p1 - p0) * t)
    return np.array(out, dtype=np.float64)


def _moving_min(z: np.ndarray, dist: np.ndarray, window: float) -> np.ndarray:
    """Moving minimum of z within +/- window (metres) of dist, per sample."""
    n = len(z)
    left_idx = np.searchsorted(dist, dist - window, side="left")
    right_idx = np.searchsorted(dist, dist + window, side="right")
    out = np.empty(n, dtype=np.float64)
    for i in range(n):
        out[i] = z[left_idx[i]:right_idx[i]].min()
    return out


def waterway_axis(pts, kind: str, width: float | None, dem_sampler: DemSampler) -> dict:
    """Carve a river/stream longitudinal water-surface profile along a line.

    Steps: densify to <= 12.5 m; orient downstream (reverse if the first 10%
    of DEM samples average lower than the last 10%, since OSM digitization
    direction isn't trustworthy); `z_floorish = movingmin(DEM, +/-100 m)`;
    `z_water_raw = z_floorish - depth`; enforce monotone non-increasing
    downstream (`np.minimum.accumulate`); two rounds of 0.25/0.5/0.25
    smoothing, each followed by re-applying the monotone constraint.

    Returns {"stations": (N,4) x,y,z_water,dist, "w": width metres,
    "depth": depth metres, "bankOffset": w/2 + max(1.5, 3*depth)}.
    """
    pts = _densify_polyline(np.asarray(pts, dtype=np.float64), 12.5)
    dist = _cumulative_dist(pts)
    z_dem = np.asarray(dem_sampler(pts[:, 0], pts[:, 1]), dtype=np.float64)

    w = float(width) if width else (8.0 if kind == "river" else 2.0)
    depth = DEPTH_RIVER if kind == "river" else DEPTH_STREAM

    n10 = max(1, len(z_dem) // 10)
    if np.mean(z_dem[:n10]) < np.mean(z_dem[-n10:]):
        pts = pts[::-1].copy()
        dist = _cumulative_dist(pts)
        z_dem = np.asarray(dem_sampler(pts[:, 0], pts[:, 1]), dtype=np.float64)

    z_floorish = _moving_min(z_dem, dist, window=100.0)
    z_water = z_floorish - depth
    z_water = np.minimum.accumulate(z_water)

    for _ in range(2):
        smoothed = z_water.copy()
        if len(smoothed) > 2:
            smoothed[1:-1] = z_water[:-2] * 0.25 + z_water[1:-1] * 0.5 + z_water[2:] * 0.25
        z_water = np.minimum.accumulate(smoothed)

    stations = np.column_stack([pts[:, 0], pts[:, 1], z_water, dist])
    bank_offset = w / 2.0 + max(1.5, 3.0 * depth)
    return {"stations": stations, "w": w, "depth": depth, "bankOffset": bank_offset}


def stream_bands(axis: dict) -> dict:
    """Build water-surface and bank-band polygons from a `waterway_axis` result.

    Bank-top (outer) boundary vertices take DEM z; water-edge (inner)
    boundary and interior water vertices take the axis z at their nearest
    station projection (see `ProfileField`), giving banks that drop 0.1-1.0 m
    into the channel.

    Returns {"water_poly": Polygon|MultiPolygon, "bank_poly": Polygon|MultiPolygon}.
    """
    stations = axis["stations"]
    pts = stations[:, :2]
    n = len(pts)
    half = np.full(n, axis["w"] / 2.0, dtype=np.float64)
    water_poly = band_polygon(pts, half, half)

    bank_off = np.full(n, axis["bankOffset"], dtype=np.float64)
    outer_poly = band_polygon(pts, bank_off, bank_off)
    bank_poly = outer_poly.difference(water_poly)
    return {"water_poly": water_poly, "bank_poly": bank_poly}


# ---------------------------------------------------------------------------
# B7. Nearest-profile z lookup (shared by roads and rivers)
# ---------------------------------------------------------------------------

class ProfileField:
    """Continuous z lookup near a set of longitudinal profiles (road
    centrelines or river/stream axes), so corridor/water z is smooth along
    the profile rather than stair-stepping at station spacing.

    `station_xyzd_list` is a list of (N_i,4) arrays (x, y, z, dist), one per
    way/axis, in centred metres.
    """

    def __init__(self, station_xyzd_list: Sequence[np.ndarray]):
        self._stations = [np.asarray(s, dtype=np.float64) for s in station_xyzd_list]
        pts: list[tuple[float, float]] = []
        meta: list[tuple[int, int]] = []
        for wid, arr in enumerate(self._stations):
            for i in range(len(arr)):
                pts.append((arr[i, 0], arr[i, 1]))
                meta.append((wid, i))
        self._pts = np.asarray(pts, dtype=np.float64) if pts else np.zeros((0, 2))
        self._meta = meta
        self._tree = cKDTree(self._pts) if len(pts) else None
        # Flat global arrays for the vectorized z_at: station coords/z plus
        # each station's previous/next station GLOBAL index (-1 at way ends).
        if pts:
            self._gx = self._pts[:, 0]
            self._gy = self._pts[:, 1]
            self._gz = np.array([self._stations[w][i, 2] for w, i in meta], dtype=np.float64)
            prev_idx = np.full(len(pts), -1, dtype=np.int64)
            next_idx = np.full(len(pts), -1, dtype=np.int64)
            g = 0
            for arr in self._stations:
                n_i = len(arr)
                if n_i > 1:
                    prev_idx[g + 1: g + n_i] = np.arange(g, g + n_i - 1)
                    next_idx[g: g + n_i - 1] = np.arange(g + 1, g + n_i)
                g += n_i
            self._prev = prev_idx
            self._next = next_idx

    def z_at(self, x: np.ndarray, y: np.ndarray) -> np.ndarray:
        """Nearest station via KDTree, refined by projecting onto the two
        segments adjacent to that station (same way only), taking z linearly
        interpolated along the closer projection.

        `x`, `y` are arrays of any shape; returns an array of the same shape.
        Fully vectorized: both candidate segments are evaluated for every
        query with numpy gathers (the per-query Python loop was a build_tile
        hotspot at ~30k queries x 2 profiles per tile).
        """
        x_arr = np.asarray(x, dtype=np.float64)
        y_arr = np.asarray(y, dtype=np.float64)
        shape = x_arr.shape
        qx = x_arr.ravel()
        qy = y_arr.ravel()

        if self._tree is None or len(qx) == 0:
            return np.zeros(shape, dtype=np.float64)

        _, idx = self._tree.query(np.column_stack([qx, qy]))
        best_z = self._gz[idx]
        best_d = np.full(len(qx), np.inf)

        for a_of, b_of in ((self._prev, None), (None, self._next)):
            if a_of is not None:
                a = a_of[idx]          # segment (prev(i), i)
                b = np.where(a >= 0, idx, -1)
            else:
                a = np.where(b_of[idx] >= 0, idx, -1)   # segment (i, next(i))
                b = b_of[idx]
            valid = (a >= 0) & (b >= 0)
            if not valid.any():
                continue
            av, bv = a[valid], b[valid]
            ax_, ay_, az_ = self._gx[av], self._gy[av], self._gz[av]
            bx_, by_, bz_ = self._gx[bv], self._gy[bv], self._gz[bv]
            dx, dy = bx_ - ax_, by_ - ay_
            seg_len2 = dx * dx + dy * dy
            qxv, qyv = qx[valid], qy[valid]
            with np.errstate(invalid="ignore", divide="ignore"):
                t = np.where(seg_len2 < 1e-12, 0.0,
                             np.clip(((qxv - ax_) * dx + (qyv - ay_) * dy) / np.maximum(seg_len2, 1e-300),
                                     0.0, 1.0))
            px, py = ax_ + t * dx, ay_ + t * dy
            pd = np.hypot(qxv - px, qyv - py)
            zc = az_ + t * (bz_ - az_)
            sel = pd < best_d[valid]
            bd = best_d[valid]
            bz2 = best_z[valid]
            bd[sel] = pd[sel]
            bz2[sel] = zc[sel]
            best_d[valid] = bd
            best_z[valid] = bz2

        return best_z.reshape(shape)


# ---------------------------------------------------------------------------
# B8. Constraint preparation (per tile)
# ---------------------------------------------------------------------------

def _iter_lines(geom: BaseGeometry):
    if geom is None or geom.is_empty:
        return
    if isinstance(geom, LineString):
        if len(geom.coords) >= 2:
            yield geom
    elif hasattr(geom, "geoms"):
        for g in geom.geoms:
            yield from _iter_lines(g)
    elif geom.geom_type in ("Polygon",):
        yield from _iter_lines(geom.exterior)
        for interior in geom.interiors:
            yield from _iter_lines(LineString(interior))
    elif geom.geom_type == "LinearRing":
        yield from _iter_lines(LineString(geom))


def prepare_constraints(
    tile_bbox: tuple[float, float, float, float],
    feature_sets: Sequence[tuple[str, Sequence[BaseGeometry]]],
    *,
    densify_max: float,
    quant: float = 0.01,
) -> dict:
    """Node, densify, and quantize constraint linework for one tile.

    `tile_bbox` = (xmin, ymin, xmax, ymax) centred metres. `feature_sets` is
    an ordered list of (source_tag, list[shapely lines/rings]) - corridor
    edges, bank toes, shorelines, water edges, bank tops - ordered by
    descending material priority (00-overview.md).

    Steps: clip every line/ring to the tile box, drop pieces < 0.05 m;
    `shapely.union_all` everything so mutual intersections become shared
    vertices (Triangle 'p' will then insert zero Steiner points); densify
    each resulting chain to edges <= `densify_max`; quantize coordinates to
    `quant` (1 cm lattice by default), dedupe identical points, drop
    degenerate zero-length segments; assign each point the nearest source
    tag (within 0.05 m), first-listed tag wins ties.

    Returns {"points": (P,2) float64, "segments": (S,2) int32 indices into
    points, "provenance": list[str|None] of per-point source tags}.
    """
    minx, miny, maxx, maxy = tile_bbox
    clip_box = box(minx, miny, maxx, maxy)

    clipped_by_tag: list[tuple[str, list[LineString]]] = []
    all_lines: list[LineString] = []
    for tag, geoms in feature_sets:
        tag_lines: list[LineString] = []
        for g in geoms:
            if g is None or g.is_empty:
                continue
            clipped = g.intersection(clip_box)
            for line in _iter_lines(clipped):
                if line.length < 0.05:
                    continue
                tag_lines.append(line)
                all_lines.append(line)
        clipped_by_tag.append((tag, tag_lines))

    if not all_lines:
        return {
            "points": np.zeros((0, 2), dtype=np.float64),
            "segments": np.zeros((0, 2), dtype=np.int32),
            "provenance": [],
        }

    merged = shapely.union_all(all_lines)
    # Snap to the `quant` lattice, then RE-NODE. Exact noding followed by
    # coordinate rounding can nudge nearly-parallel chains into fresh
    # crossings or exact vertex-on-segment incidences (observed as a Triangle
    # Steiner-point assert on real data: two constraint copies of the same
    # curve with different vertex spacing). set_precision alone is not enough:
    # its valid_output mode does not node linework inside a MultiLineString
    # (noding is not part of linestring validity), so a second noding pass via
    # shapely.node() is required after the snap. Vertices created by that
    # second pass are exact float intersections of lattice segments -- they
    # are deterministic across tiles and must NOT be re-rounded (rounding
    # them off-segment would reintroduce the same problem).
    merged = shapely.set_precision(merged, quant)
    # GEOS iterated noding can fail to converge on pathological dense
    # linework (seen once on a full-region coastal tile). Retry at coarser
    # snap precisions -- a coarser lattice loses < 1 m of constraint fidelity
    # on a tile that is already degenerate at 1 cm, vs failing the tile.
    try:
        merged = shapely.node(merged)
    except Exception:
        for retry_quant in (0.1, 1.0):
            try:
                merged = shapely.set_precision(merged, retry_quant)
                merged = shapely.node(merged)
                break
            except Exception:
                continue
    chains = list(_iter_lines(merged))

    points: list[tuple[float, float]] = []
    point_index: dict[tuple[float, float], int] = {}

    def get_index(pt: tuple[float, float]) -> int:
        key = (round(pt[0], 6), round(pt[1], 6))
        existing = point_index.get(key)
        if existing is not None:
            return existing
        idx = len(points)
        point_index[key] = idx
        points.append(key)
        return idx

    segments: list[tuple[int, int]] = []
    for chain in chains:
        dens = _densify_polyline(np.asarray(chain.coords, dtype=np.float64), densify_max)
        idxs = [get_index((p[0], p[1])) for p in dens]
        for a, b in zip(idxs, idxs[1:]):
            if a != b:
                segments.append((a, b))

    points_arr = np.asarray(points, dtype=np.float64)
    segments_arr = (
        np.asarray(segments, dtype=np.int32) if segments else np.zeros((0, 2), dtype=np.int32)
    )

    # Provenance: first tag IN LISTED (priority) ORDER whose linework lies
    # within 0.05 m of the point. Vectorized: one bulk STRtree dwithin query
    # per tag over the still-unresolved points (the original per-point,
    # per-line Python loop was ~600k single shapely distance calls on a
    # feature-dense tile -- 70% of build_tile). Note this also fixes an
    # order-dependence bug: the loop let a LATER tag steal exact ties on
    # shared boundaries (corridor-edge/shoreline), contradicting both this
    # docstring and the material priority order.
    n_pts = len(points_arr)
    provenance: list[str | None] = [None] * n_pts
    if n_pts:
        pt_geoms = shapely.points(points_arr)
        unresolved = np.ones(n_pts, dtype=bool)
        for tag, tag_lines in clipped_by_tag:
            if not tag_lines or not unresolved.any():
                continue
            tree = shapely.STRtree(tag_lines)
            idx_pts = np.nonzero(unresolved)[0]
            pairs = tree.query(pt_geoms[idx_pts], predicate="dwithin", distance=0.05)
            if pairs.shape[1] == 0:
                continue
            matched = idx_pts[np.unique(pairs[0])]
            for li in matched:
                provenance[li] = tag
            unresolved[matched] = False

    return {"points": points_arr, "segments": segments_arr, "provenance": provenance}
