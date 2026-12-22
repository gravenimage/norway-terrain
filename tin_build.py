"""TIN tile builder: turns the DEM + OSM roads + OSM water into `tin/{z}/{x}/{y}.bin`
(TIN1) tiles, `tin/meta.json`, and `footprints.bin` (FPR1).

Read docs/plans/2026-07-04-tin-wireframe/00-overview.md and 03-tin-builder.md first;
this module implements Package C exactly against those specs. Roads get a flat
corridor by giving every corridor-interior vertex the same longitudinal profile z;
lakes get a level shoreline; rivers/streams get a carved, monotone-downstream water
surface. Every triangle carries a material id; every road/water polygon is also
emitted (full detail) into footprints.bin for future placement rejection.

CLI:
    uv run --with numpy --with rasterio --with shapely --with scipy --with triangle \
        --with pyproj python tin_build.py [--subset byrkjedal] [--levels 5 6] [--procs 1]

(``--with pyproj`` is required in addition to the package-03 doc's canonical
invocation: bridge/tunnel flags are recovered by re-projecting osm_raw.json's
lat/lon way endpoints into the same centred EPSG:25833 frame as osm.bin so they
can be matched to reassembled OSM2 polylines -- see `load_bridge_tunnel_flags`.)

Only one function imports `triangle` (`cdt()`) -- see 00-overview.md's licence note
on Shewchuk's Triangle; swapping to PythonCDT means reimplementing only that
function.
"""
from __future__ import annotations

import argparse
import json
import math
import multiprocessing
import struct
import sys
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Optional

import numpy as np
import rasterio
import shapely
from shapely.geometry import LineString, MultiPolygon, Point, Polygon, box
from shapely.ops import unary_union
from scipy.spatial import cKDTree

import tin_geom

ROOT = Path(__file__).parent

# ---------------------------------------------------------------------------
# Fixed constants (00-overview.md) -- do not invent different numbers.
# ---------------------------------------------------------------------------

CENTER_X = 25000.0
CENTER_Y = 6570000.0

DEM_BOUNDS_ABS = (-50000.0, 6440000.0, 100000.0, 6700000.0)  # x0,y0,x1,y1

ROOT_X = -105000.0
ROOT_Y = 6440000.0
ROOT_SIZE = 260000.0
MAX_Z = 6

CLASS_ORDER = ["motorway", "trunk", "primary", "secondary", "tertiary"]
ROAD_HALF_W = tin_geom.ROAD_HALF_W
FLAT_FACTOR = tin_geom.FLAT_FACTOR
assert ROAD_HALF_W == [6.5, 5.0, 4.0, 3.25, 2.75]
assert FLAT_FACTOR == 1.1

MAT_TERRAIN = 0
MAT_ROAD_BASE = 1  # + cls (0..4) -> 1..5
MAT_ROAD_BANK = 6
MAT_WATER_LAKE = 7
MAT_WATER_RIVER = 8
MAT_WATER_STREAM = 9
MAT_WATER_BANK = 10
MAT_SEA = 11
MAT_SKIRT = 255

MAX_TARGET_VERTS = 30_000
MAX_HARD_VERTS = 45_000


# ---------------------------------------------------------------------------
# Console progress reporting
# ---------------------------------------------------------------------------

class Progress:
    """Stage progress: live carriage-return bar on a TTY, periodic plain lines
    when output is piped to a file (no \\r spam in logs). step() is cheap to
    call per item; it throttles its own output (0.25 s on TTY, every 5% or
    15 s otherwise)."""

    def __init__(self, label, total, unit="items"):
        self.label = label
        self.total = max(int(total), 1)
        self.unit = unit
        self.n = 0
        self.t0 = time.time()
        self._t_last = 0.0
        self._pct_last = -100.0
        self._len_last = 0
        self.tty = getattr(sys.stdout, "isatty", lambda: False)()

    @staticmethod
    def _fmt_secs(s):
        s = int(max(s, 0))
        if s >= 3600:
            return f"{s // 3600}:{(s % 3600) // 60:02d}:{s % 60:02d}"
        return f"{s // 60:02d}:{s % 60:02d}"

    def step(self, k=1, detail=""):
        self.n += k
        now = time.time()
        finished = self.n >= self.total
        if self.tty:
            if now - self._t_last < 0.25 and not finished:
                return
        else:
            # Log mode: stay silent for stages that finish in seconds (their
            # done() line is enough), then a line per 5% or 15 s.
            if not finished and now - self.t0 < 5.0:
                return
            pct = 100.0 * self.n / self.total
            if pct - self._pct_last < 5.0 and now - self._t_last < 15.0 and not finished:
                return
            self._pct_last = pct
        self._t_last = now
        frac = min(self.n / self.total, 1.0)
        rate = self.n / max(now - self.t0, 1e-9)
        eta = (self.total - self.n) / max(rate, 1e-9)
        bar = ("#" * int(frac * 24)).ljust(24, "-")
        msg = (f"  {self.label} [{bar}] {100 * frac:5.1f}% {self.n:,}/{self.total:,} {self.unit}"
               f" | {rate:,.0f}/s | ETA {self._fmt_secs(eta)}")
        if detail:
            msg += f" | {detail}"
        if self.tty:
            pad = " " * max(self._len_last - len(msg), 0)
            sys.stdout.write("\r" + msg + pad)
            sys.stdout.flush()
            self._len_last = len(msg)
        else:
            print(msg, flush=True)

    def note(self, msg):
        """Print a full line (e.g. a WARNING) without corrupting the live bar."""
        if self.tty and self._len_last:
            sys.stdout.write("\n")
            self._len_last = 0
        print(msg, flush=True)

    def done(self, detail=""):
        if self.tty and self._len_last:
            sys.stdout.write("\n")
            self._len_last = 0
        msg = f"  {self.label}: {self.n:,} {self.unit} in {self._fmt_secs(time.time() - self.t0)}"
        if detail:
            msg += f" | {detail}"
        print(msg, flush=True)


_ACTIVE_PROGRESS: Optional[Progress] = None


def plog(msg):
    """Progress-aware print: routes through the active bar's note() so WARNING
    lines don't get glued onto a live \\r bar. Plain print in pool workers."""
    if _ACTIVE_PROGRESS is not None:
        _ACTIVE_PROGRESS.note(msg)
    else:
        print(msg, flush=True)


def _scoped_difference(poly, tree, geoms):
    """poly minus only the STRtree candidates whose bboxes intersect it.
    Identical result to differencing against the union of `geoms` (disjoint
    bboxes cannot overlap) at a fraction of the cost -- differencing every
    feature against one region-wide union was the multi-hour C0 pathology."""
    if tree is None or poly.is_empty:
        return poly
    idx = tree.query(poly)
    if len(idx) == 0:
        return poly
    return poly.difference(unary_union([geoms[i] for i in idx]))

FPR_CELL_SIZE = 4000.0

# Per-level feature filtering (03-tin-builder.md C1). water_simplify is a
# Douglas-Peucker tolerance (m) applied to lake/river POLYGON BOUNDARIES per
# level -- the C1 table originally only filtered lakes by area, so a 32.5 km
# z3 tile in lake country inherited full-detail OSM shorelines for hundreds
# of lakes (observed: 101,069 shoreline constraint verts in tile (3,4,2) on
# the first full-region build, blowing the uint16 cap). The tolerance stays
# far below a level's on-screen pixel size at typical viewing distance.
# sea_simplify is the same idea for COASTLINE polygons (sea = DEM 0-level);
# unlike lakes, the sea is present at EVERY level so far views keep a coast.
LEVEL_TABLE = {
    6: {"roads": True, "road_simplify": None, "min_area": 2_500.0, "river_lines": True, "streams": True, "water_simplify": None, "sea_simplify": None},
    5: {"roads": True, "road_simplify": 3.0, "min_area": 62_500.0, "river_lines": True, "streams": False, "water_simplify": 3.0, "sea_simplify": 20.0},
    4: {"roads": True, "road_simplify": 8.0, "min_area": 250_000.0, "river_lines": False, "streams": False, "water_simplify": 10.0, "sea_simplify": 40.0},
    3: {"roads": False, "road_simplify": None, "min_area": 1_000_000.0, "river_lines": False, "streams": False, "water_simplify": 40.0, "sea_simplify": 80.0},
    2: {"roads": False, "road_simplify": None, "min_area": None, "river_lines": False, "streams": False, "water_simplify": None, "sea_simplify": 160.0},
    1: {"roads": False, "road_simplify": None, "min_area": None, "river_lines": False, "streams": False, "water_simplify": None, "sea_simplify": 320.0},
    0: {"roads": False, "road_simplify": None, "min_area": None, "river_lines": False, "streams": False, "water_simplify": None, "sea_simplify": 500.0},
}


def tol_for_z(z: int) -> float:
    """LOD max vertical error, metres: TOL(z) = 0.75 * 2**(6-z)."""
    return 0.75 * (2 ** (6 - z))


def border_step_for_z(z: int) -> float:
    size = ROOT_SIZE / (2 ** z)
    return size / 64.0


# ---------------------------------------------------------------------------
# Tiling (mirrors src/client/terrain/tile-pyramid.js:25 exactly)
# ---------------------------------------------------------------------------

def tile_bounds_py(z: int, x: int, y: int) -> tuple[float, float, float, float, float]:
    """Absolute EPSG:25833 tile bounds. y is a top-origin row (row 0 = north),
    matching tileBounds() in src/client/terrain/tile-pyramid.js exactly.

    Returns (x0, y0, x1, y1, size).
    """
    size = ROOT_SIZE / (2 ** z)
    x0 = ROOT_X + x * size
    x1 = x0 + size
    y1 = ROOT_Y + ROOT_SIZE - y * size
    y0 = y1 - size
    return (x0, y0, x1, y1, size)


def tiles_for_bbox(z: int, bbox_abs: tuple[float, float, float, float]):
    """Yield (x, y) tile indices at level z whose bounds intersect bbox_abs
    (xmin, ymin, xmax, ymax, absolute EPSG:25833)."""
    n = 2 ** z
    bxmin, bymin, bxmax, bymax = bbox_abs
    for x in range(n):
        x0, _, x1, _, _ = tile_bounds_py(z, x, 0)
        if x1 < bxmin or x0 > bxmax:
            continue
        for y in range(n):
            _, y0, _, y1, _ = tile_bounds_py(z, x, y)
            if y1 < bymin or y0 > bymax:
                continue
            yield (x, y)


# ---------------------------------------------------------------------------
# Border lattice (crack prevention, 00-overview.md "Tile border lattice")
# ---------------------------------------------------------------------------

def _border_grid(z: int, x: int, y: int) -> dict[tuple[int, int], tuple[float, float]]:
    """Absolute (x, y) for every point on the tile's 65x65-corner perimeter,
    keyed by GLOBAL lattice index (gx, gy) so that two same-z neighbouring
    tiles compute bit-identical coordinates for their shared edge: both derive
    the shared column/row from the same integer gx/gy times the same `step`,
    added to the fixed origin ROOT_X / (ROOT_Y+ROOT_SIZE) in one operation --
    never by adding `size` to an already-computed x0/x1 (which is a different
    float op order and is not guaranteed bit-identical).
    """
    size = ROOT_SIZE / (2 ** z)
    step = size / 64.0
    gx0, gy0 = x * 64, y * 64
    top = ROOT_Y + ROOT_SIZE
    out: dict[tuple[int, int], tuple[float, float]] = {}
    for gy in range(gy0, gy0 + 65):
        for gx in (gx0, gx0 + 64):
            out[(gx, gy)] = (ROOT_X + gx * step, top - gy * step)
    for gx in range(gx0, gx0 + 65):
        for gy in (gy0, gy0 + 64):
            out[(gx, gy)] = (ROOT_X + gx * step, top - gy * step)
    return out


def border_lattice_ring(z: int, x: int, y: int) -> list[tuple[float, float]]:
    """Ordered (clockwise) perimeter walk of the 256 border-lattice points,
    absolute EPSG:25833. Consecutive points (wrapping) are the border ring
    segments passed to CDT so the convex hull is exactly the tile."""
    grid = _border_grid(z, x, y)
    gx0, gy0 = x * 64, y * 64
    ring_keys = []
    for gx in range(gx0, gx0 + 64):
        ring_keys.append((gx, gy0))
    for gy in range(gy0, gy0 + 64):
        ring_keys.append((gx0 + 64, gy))
    for gx in range(gx0 + 64, gx0, -1):
        ring_keys.append((gx, gy0 + 64))
    for gy in range(gy0 + 64, gy0, -1):
        ring_keys.append((gx0, gy))
    return [grid[k] for k in ring_keys]


# ---------------------------------------------------------------------------
# Restricted quadtree interior-point refinement (C2a)
# ---------------------------------------------------------------------------

def restricted_quadtree(bbox: tuple[float, float, float, float], dem_sampler, tol: float,
                         cell0: float, min_cell: float, grid_cache: Optional[dict] = None) -> np.ndarray:
    """Adaptive interior terrain points over `bbox` (xmin,ymin,xmax,ymax).

    Starting cells: 8x8 grid of size `cell0` each (cell0 == bbox width / 8 by
    convention of the caller). Each cell's bilinear-vs-DEM error is measured
    against a dense sample grid; cells exceeding `tol` (and larger than
    `min_cell`) are split into 4. Returns deduped corner points of every leaf
    cell as an (N,2) float64 array.

    Vectorized: the DEM window is sampled ONCE into a (N+1)x(N+1) grid (~10 m
    step, capped at N=2048), then each refinement level evaluates all active
    cells' errors with separable bilinear upsampling + blocked max-reduction.
    The per-cell-recursion original re-sampled the DEM inside every recursion
    node (millions of tiny dem_sampler calls -> ~98% of tile build time).

    `grid_cache`: optional dict reused across calls with the SAME bbox (the
    vertex-budget tol-escalation loop calls this up to ~13x per tile; the DEM
    window is identical every time and sampling it dominated retry cost).
    """
    xmin, ymin, xmax, ymax = bbox
    size = max(xmax - xmin, ymax - ymin)

    # Grid resolution: smallest power-of-two multiple of 8 with step <= 10 m,
    # capped at 2048 (coarser steps at low z are fine -- tol scales with z).
    N = 8
    while size / N > 10.0 and N < 2048:
        N *= 2
    step = size / N

    if grid_cache is not None and grid_cache.get("key") == (bbox, N):
        G = grid_cache["G"]
    else:
        xs = np.linspace(xmin, xmax, N + 1)
        ys = np.linspace(ymin, ymax, N + 1)
        xx, yy = np.meshgrid(xs, ys)          # G[row, col] -> (y, x)
        G = dem_sampler(xx, yy).astype(np.float32)
        if grid_cache is not None:
            grid_cache["key"] = (bbox, N)
            grid_cache["G"] = G

    corners = np.zeros((N + 1, N + 1), dtype=bool)
    s = N // 8                             # cell size in samples at level 0
    active = np.ones((8, 8), dtype=bool)   # active[iy, ix]

    while True:
        k = N // s
        Gc = G[::s, ::s]                   # (k+1, k+1) cell-corner heights
        u = (np.arange(s, dtype=np.float32) / s)
        # separable bilinear upsample of the corner grid back to full res
        R = Gc[:, :-1, None] * (1.0 - u) + Gc[:, 1:, None] * u        # (k+1, k, s)
        R = R.reshape(k + 1, N)
        F = R[:-1, None, :] * (1.0 - u)[None, :, None] + R[1:, None, :] * u[None, :, None]
        F = F.reshape(N, N)
        err = np.abs(G[:N, :N] - F).reshape(k, s, k, s).max(axis=(1, 3))  # (k, k)

        can_split = s >= 2 and s * step > min_cell
        split = active & (err > tol) if can_split else np.zeros_like(active)
        leaf = active & ~split
        li, lj = np.nonzero(leaf)          # li -> y index, lj -> x index
        for di in (0, 1):
            for dj in (0, 1):
                corners[(li + di) * s, (lj + dj) * s] = True
        if not split.any():
            break
        nact = np.zeros((k * 2, k * 2), dtype=bool)
        si, sj = np.nonzero(split)
        for di in (0, 1):
            for dj in (0, 1):
                nact[2 * si + di, 2 * sj + dj] = True
        active = nact
        s //= 2

    iy, ix = np.nonzero(corners)
    if iy.size == 0:
        return np.zeros((0, 2), dtype=np.float64)
    out = np.empty((iy.size, 2), dtype=np.float64)
    out[:, 0] = np.round(xmin + ix * ((xmax - xmin) / N), 6)
    out[:, 1] = np.round(ymin + iy * ((ymax - ymin) / N), 6)
    return out


# ---------------------------------------------------------------------------
# OSM2 parsing + reassembly (C0.2) -- see osm_fetch.py:142-150 for the layout.
# ---------------------------------------------------------------------------

def read_osm2(path) -> tuple[float, float, dict[int, np.ndarray]]:
    """Returns (centerX, centerY, {classIdx: (N,3) float32 pair-order verts})."""
    data = Path(path).read_bytes()
    if data[:4] != b"OSM2":
        raise ValueError(f"bad OSM2 magic in {path}")
    off = 4
    n_groups = struct.unpack_from("<I", data, off)[0]; off += 4
    cx, cy = struct.unpack_from("<dd", data, off); off += 16
    groups: dict[int, np.ndarray] = {}
    for _ in range(n_groups):
        cls_idx, _p0, _p1, _p2, n_verts = struct.unpack_from("<BBBBI", data, off)
        off += 8
        arr = np.frombuffer(data, dtype="<f4", count=n_verts * 3, offset=off).reshape(n_verts, 3)
        off += n_verts * 3 * 4
        groups[cls_idx] = arr
    return cx, cy, groups


def reassemble_pairs(verts: np.ndarray, eps: float = 1e-3) -> list[np.ndarray]:
    """Reassemble OSM2 pair-order vertices `(p0,p1),(p1,p2),...` into polylines.

    `verts` is (2*M, >=2) -- consecutive pairs are segments; a new way starts
    whenever pair[i].end != pair[i+1].start (within `eps`). Returns a list of
    (K_i, 2) float64 arrays (x, y only).
    """
    ways: list[list[np.ndarray]] = []
    n_pairs = len(verts) // 2
    prev_end = None
    for i in range(n_pairs):
        p0 = verts[2 * i, :2].astype(np.float64)
        p1 = verts[2 * i + 1, :2].astype(np.float64)
        if prev_end is not None and np.hypot(*(p0 - prev_end)) <= eps:
            ways[-1].append(p1)
        else:
            ways.append([p0, p1])
        prev_end = p1
    return [np.asarray(w, dtype=np.float64) for w in ways]


def parse_osm_roads(osm_bin_path) -> list[dict]:
    """All road ways (classIdx 0..4; classIdx 5 = kommune boundaries, skipped),
    reassembled into polylines. Returns [{"cls": int, "pts": (N,2) float64}]."""
    _cx, _cy, groups = read_osm2(osm_bin_path)
    ways: list[dict] = []
    for cls_idx in range(5):
        arr = groups.get(cls_idx)
        if arr is None:
            continue
        for pts in reassemble_pairs(arr):
            if len(pts) >= 2:
                ways.append({"cls": cls_idx, "pts": pts})
    return ways


def load_bridge_tunnel_flags(osm_raw_path) -> tuple[np.ndarray, list[tuple[bool, bool]]]:
    """Build a KDTree over projected (centred EPSG:25833) endpoints of every
    road way in osm_raw.json, alongside a per-way (bridge, tunnel) flag list.

    OSM2 carries no tags, so bridge/tunnel status is recovered by matching
    reassembled OSM2 way endpoints back to these projected raw endpoints
    within 0.5 m (see 03-tin-builder.md C0.2). Returns (endpoint_xy (2W,2),
    way_id_per_endpoint (2W,) mapping into `flags`).
    """
    from pyproj import Transformer

    raw = json.loads(Path(osm_raw_path).read_text(encoding="utf-8"))
    tr = Transformer.from_crs("EPSG:4326", "EPSG:25833", always_xy=True)
    road_classes = set(CLASS_ORDER)

    endpoints: list[tuple[float, float]] = []
    endpoint_way: list[int] = []
    flags: list[tuple[bool, bool]] = []
    for el in raw.get("elements", []):
        if el.get("type") != "way":
            continue
        tags = el.get("tags") or {}
        if tags.get("highway") not in road_classes:
            continue
        geom = el.get("geometry")
        if not geom or len(geom) < 2:
            continue
        first, last = geom[0], geom[-1]
        (x0, y0) = tr.transform(first["lon"], first["lat"])
        (x1, y1) = tr.transform(last["lon"], last["lat"])
        wid = len(flags)
        flags.append((bool(tags.get("bridge")), bool(tags.get("tunnel"))))
        endpoints.append((x0 - CENTER_X, y0 - CENTER_Y))
        endpoint_way.append(wid)
        endpoints.append((x1 - CENTER_X, y1 - CENTER_Y))
        endpoint_way.append(wid)

    endpoint_xy = np.asarray(endpoints, dtype=np.float64) if endpoints else np.zeros((0, 2))
    return endpoint_xy, endpoint_way, flags  # type: ignore[return-value]


class BridgeTunnelMatcher:
    """Matches reassembled OSM2 way endpoints to osm_raw.json tags (see
    `load_bridge_tunnel_flags`). A KDTree lookup within 0.5 m recovers the
    raw way id for each endpoint; if both endpoints of an OSM2 way land on
    the same raw way id, that raw way's bridge/tunnel tags apply."""

    def __init__(self, osm_raw_path):
        endpoint_xy, endpoint_way, flags = load_bridge_tunnel_flags(osm_raw_path)
        self._flags = flags
        self._tree = cKDTree(endpoint_xy) if len(endpoint_xy) else None
        self._endpoint_way = endpoint_way

    def match(self, pts: np.ndarray) -> tuple[bool, bool]:
        if self._tree is None or len(pts) < 2:
            return (False, False)
        start, end = pts[0], pts[-1]
        d, i = self._tree.query(np.asarray([start, end]))
        if d[0] > 0.5 or d[1] > 0.5:
            return (False, False)
        w0 = self._endpoint_way[i[0]]
        w1 = self._endpoint_way[i[1]]
        if w0 != w1:
            return (False, False)
        return self._flags[w0]


# ---------------------------------------------------------------------------
# TIN1 read/write (00-overview.md "Binary format: TIN1")
# ---------------------------------------------------------------------------

_TIN1_HEADER_FMT = "<4sIIIIddfffIII"
_TIN1_HEADER_SIZE = struct.calcsize(_TIN1_HEADER_FMT)


def _pad4(buf: bytearray) -> None:
    while len(buf) % 4 != 0:
        buf.append(0)


def write_tin1(*, z: int, x: int, y: int, origin_x: float, origin_y: float, tile_size: float,
               z_min: float, z_max: float, qx: np.ndarray, qy: np.ndarray, zz: np.ndarray,
               vflags: np.ndarray, tri: np.ndarray, mat: np.ndarray, flags: int) -> bytes:
    n_verts = len(qx)
    n_tris = len(tri) // 3
    assert n_verts < 65536, f"tile ({z},{x},{y}) exceeds uint16 vertex budget: {n_verts}"
    header = struct.pack(_TIN1_HEADER_FMT, b"TIN1", 1, z, x, y, origin_x, origin_y,
                          tile_size, z_min, z_max, n_verts, n_tris, flags)
    buf = bytearray(header)
    buf += qx.astype("<u2").tobytes()
    buf += qy.astype("<u2").tobytes()
    buf += zz.astype("<f4").tobytes()
    buf += vflags.astype("<u1").tobytes()
    _pad4(buf)
    buf += tri.astype("<u2").tobytes()
    _pad4(buf)
    buf += mat.astype("<u1").tobytes()
    _pad4(buf)
    return bytes(buf)


def read_tin1(data: bytes) -> dict:
    """Pure-python TIN1 reader (round-trip helper for tests + spot checks)."""
    magic, version, z, x, y, origin_x, origin_y, tile_size, z_min, z_max, n_verts, n_tris, flags = \
        struct.unpack_from(_TIN1_HEADER_FMT, data, 0)
    if magic != b"TIN1":
        raise ValueError("bad TIN1 magic")
    off = _TIN1_HEADER_SIZE
    qx = np.frombuffer(data, dtype="<u2", count=n_verts, offset=off); off += n_verts * 2
    qy = np.frombuffer(data, dtype="<u2", count=n_verts, offset=off); off += n_verts * 2
    zz = np.frombuffer(data, dtype="<f4", count=n_verts, offset=off); off += n_verts * 4
    vflags = np.frombuffer(data, dtype="<u1", count=n_verts, offset=off); off += n_verts
    off = (off + 3) & ~3
    tri = np.frombuffer(data, dtype="<u2", count=n_tris * 3, offset=off).reshape(n_tris, 3); off += n_tris * 3 * 2
    off = (off + 3) & ~3
    mat = np.frombuffer(data, dtype="<u1", count=n_tris, offset=off); off += n_tris
    return {
        "version": version, "z": z, "x": x, "y": y,
        "originX": origin_x, "originY": origin_y, "tileSize": tile_size,
        "zMin": z_min, "zMax": z_max, "nVerts": n_verts, "nTris": n_tris, "flags": flags,
        "qx": qx, "qy": qy, "z_arr": zz, "vflags": vflags, "tri": tri, "mat": mat,
    }


# ---------------------------------------------------------------------------
# FPR1 read/write (00-overview.md "Binary format: FPR1")
# ---------------------------------------------------------------------------

def write_fpr1(cells: dict[tuple[int, int], list[dict]]) -> bytes:
    """`cells`: {(kx, ky): [{"kind": int, "cls": int, "flags": int, "pts": [(x,y),...]}]}."""
    header = struct.pack("<4sIIddf", b"FPR1", 1, len(cells), CENTER_X, CENTER_Y, FPR_CELL_SIZE)
    buf = bytearray(header)
    for (kx, ky), polys in cells.items():
        buf += struct.pack("<iiI", kx, ky, len(polys))
        for poly in polys:
            pts = poly["pts"]
            if len(pts) >= 2 and pts[0] == pts[-1]:
                pts = pts[:-1]
            buf += struct.pack("<BBBBHH", poly["kind"], poly["cls"], poly["flags"], 0, len(pts), 0)
            arr = np.asarray(pts, dtype="<f4")
            buf += arr.tobytes()
    return bytes(buf)


def read_fpr1(data: bytes) -> dict:
    magic, version, n_cells, cx, cy, cell_size = struct.unpack_from("<4sIIddf", data, 0)
    if magic != b"FPR1":
        raise ValueError("bad FPR1 magic")
    off = struct.calcsize("<4sIIddf")
    cells = {}
    for _ in range(n_cells):
        kx, ky, n_polys = struct.unpack_from("<iiI", data, off); off += struct.calcsize("<iiI")
        polys = []
        for _p in range(n_polys):
            kind, cls, flags_, _pad, n_pts, _pad2 = struct.unpack_from("<BBBBHH", data, off)
            off += 8
            arr = np.frombuffer(data, dtype="<f4", count=n_pts * 2, offset=off).reshape(n_pts, 2)
            off += n_pts * 2 * 4
            polys.append({"kind": kind, "cls": cls, "flags": flags_, "pts": arr})
        cells[(kx, ky)] = polys
    return {"version": version, "centerX": cx, "centerY": cy, "cellSize": cell_size, "cells": cells}


# ---------------------------------------------------------------------------
# byrkjedal.bin (E391) subset bbox -- mirrors src/client/features/roadtrip.js:31-43
# ---------------------------------------------------------------------------

def load_subset_bbox_centred(bin_path, pad: float = 3000.0) -> tuple[float, float, float, float]:
    data = Path(bin_path).read_bytes()
    if data[:4] != b"E391":
        raise ValueError("bad E391 magic")
    off = 4
    n_pts, _idx_from, _idx_to = struct.unpack_from("<III", data, off); off += 12
    center_x, center_y = struct.unpack_from("<dd", data, off); off += 16
    floats = np.frombuffer(data, dtype="<f4", count=n_pts * 4, offset=off).reshape(n_pts, 4)
    # byrkjedal.bin's own centre matches the pipeline's CENTER_X/Y (both 25000/6570000);
    # station x/y are therefore directly usable as centred pipeline coordinates.
    xs, ys = floats[:, 0], floats[:, 1]
    return (float(xs.min()) - pad, float(ys.min()) - pad, float(xs.max()) + pad, float(ys.max()) + pad)


# ---------------------------------------------------------------------------
# Small geometry helpers
# ---------------------------------------------------------------------------

def _densify(pts: np.ndarray, max_len: float) -> np.ndarray:
    pts = np.asarray(pts, dtype=np.float64)
    if len(pts) < 2:
        return pts.copy()
    out = [pts[0]]
    for i in range(1, len(pts)):
        p0, p1 = pts[i - 1], pts[i]
        seg_len = math.hypot(p1[0] - p0[0], p1[1] - p0[1])
        if seg_len <= max_len or seg_len < 1e-9:
            out.append(p1)
            continue
        n = int(math.ceil(seg_len / max_len))
        for k in range(1, n + 1):
            out.append(p0 + (p1 - p0) * (k / n))
    return np.asarray(out, dtype=np.float64)


def _drop_near_constraints(terrain_pts: np.ndarray, constraints: dict, feature_polys: list,
                            min_dist: float = 1.0) -> np.ndarray:
    """03-tin-builder.md C2d: interior terrain points within `min_dist` of any
    constraint segment, or inside any feature polygon, are dropped (features
    supply their own interior points -- road stations, lake/river grids)."""
    if len(terrain_pts) == 0:
        return terrain_pts
    keep = np.ones(len(terrain_pts), dtype=bool)

    cpts = constraints["points"]
    csegs = constraints["segments"]
    if len(csegs):
        seg_geoms = shapely.linestrings(cpts[np.asarray(csegs)])
        seg_tree = shapely.STRtree(seg_geoms)
        pt_geoms = shapely.points(terrain_pts[:, 0], terrain_pts[:, 1])
        pi, _si = seg_tree.query(pt_geoms, predicate="dwithin", distance=min_dist)
        keep[np.unique(pi)] = False

    non_empty_polys = [p for p in feature_polys if p is not None and not p.is_empty]
    if non_empty_polys:
        poly_union = unary_union(non_empty_polys)
        if not poly_union.is_empty:
            inside = shapely.contains_xy(poly_union, terrain_pts[:, 0], terrain_pts[:, 1])
            keep &= ~inside

    return terrain_pts[keep]


def _renode_assembly(all_xy: list, seg_list: list, all_prov: list, all_zhint: list,
                      all_pri: list, *, max_rounds: int = 8) -> list:
    """Split assembled segments at any remaining pairwise X-crossings, right
    before CDT.

    `tin_geom.prepare_constraints` nodes all mutual intersections and *then*
    quantizes every point to the 1 cm lattice; the assembly dedupe here can
    additionally move a segment endpoint onto a coincident higher-priority
    point. Either snap can move chains by up to ~7 mm, occasionally
    re-creating a true X-crossing between two segments that were noded before
    the snap. Triangle handles vertices lying ON a segment and collinear
    overlaps without adding vertices (verified against triangle 20250106), but
    an X-crossing whose crossing point is not an input vertex forces a Steiner
    point -- which cdt() treats as a fatal input bug. This pass finds
    crossings (shapely predicate 'crosses' selects exactly interior-interior
    point intersections), inserts the exact fp intersection point (NOT
    re-quantized, so the split cannot create new crossings), splits both
    segments there, and repeats until clean. New points inherit
    provenance/zhint/priority from the lower-indexed parent segment's start
    vertex (segments were appended in feature-priority order, so that is the
    higher-priority feature; deterministic given the sorted pair order).

    Mutates `all_xy`/`all_prov`/`all_zhint`/`all_pri` in place; returns the
    new segment list.
    """
    segs = list(seg_list)
    if not segs:
        return segs

    for _round in range(max_rounds):
        arr = np.asarray(all_xy, dtype=np.float64)
        seg_arr = np.asarray(segs, dtype=np.int64)
        lines = shapely.linestrings(arr[seg_arr])
        tree = shapely.STRtree(lines)
        ii, jj = tree.query(lines, predicate="crosses")
        pair_mask = ii < jj
        ii, jj = ii[pair_mask], jj[pair_mask]
        if len(ii) == 0:
            break
        order = np.lexsort((jj, ii))
        splits: dict[int, list[int]] = {}
        for a, b in zip(ii[order].tolist(), jj[order].tolist()):
            inter = shapely.intersection(lines[a], lines[b])
            if inter.geom_type == "Point":
                new_pts = [inter]
            elif inter.geom_type == "MultiPoint":
                new_pts = list(inter.geoms)
            else:
                continue
            src = segs[a][0]
            for p in new_pts:
                idx = len(all_xy)
                all_xy.append((float(p.x), float(p.y)))
                all_prov.append(all_prov[src])
                all_zhint.append(all_zhint[src])
                all_pri.append(all_pri[src])
                splits.setdefault(a, []).append(idx)
                splits.setdefault(b, []).append(idx)
        new_segs: list[tuple[int, int]] = []
        for si, (a, b) in enumerate(segs):
            if si not in splits:
                new_segs.append((a, b))
                continue
            ax, ay = all_xy[a]
            chain = sorted(set(splits[si]),
                           key=lambda k: (all_xy[k][0] - ax) ** 2 + (all_xy[k][1] - ay) ** 2)
            seq = [a] + chain + [b]
            for u, v in zip(seq, seq[1:]):
                if u != v:
                    new_segs.append((u, v))
        segs = new_segs
    else:
        raise AssertionError("segment re-noding did not converge; input is pathological")

    return segs


def _polys_of(geom):
    if geom is None or geom.is_empty:
        return []
    if isinstance(geom, Polygon):
        return [geom]
    if isinstance(geom, MultiPolygon):
        return list(geom.geoms)
    if hasattr(geom, "geoms"):
        out = []
        for g in geom.geoms:
            out.extend(_polys_of(g))
        return out
    return []


def build_dem_sampler(tif_path):
    """Vectorized bilinear DEM sampler over CENTRED coords (mirrors
    water_polys.py:74-86). Clamps to raster bounds; nodata/negative -> 0.0."""
    ds = rasterio.open(tif_path)
    band = ds.read(1).astype(np.float32)
    dem_h, dem_w = band.shape
    tf = ds.transform
    a, c = tf.a, tf.c
    e, f_ = tf.e, tf.f
    nodata = ds.nodata
    ds.close()

    def sample(x, y):
        x = np.asarray(x, dtype=np.float64) + CENTER_X
        y = np.asarray(y, dtype=np.float64) + CENTER_Y
        cols = (x - c) / a
        rows = (y - f_) / e
        cols = np.clip(cols, 0.0, dem_w - 1.0)
        rows = np.clip(rows, 0.0, dem_h - 1.0)
        c0 = np.floor(cols).astype(np.int32)
        r0 = np.floor(rows).astype(np.int32)
        c1 = np.clip(c0 + 1, 0, dem_w - 1)
        r1 = np.clip(r0 + 1, 0, dem_h - 1)
        fx = (cols - c0).astype(np.float32)
        fy = (rows - r0).astype(np.float32)
        v00, v10 = band[r0, c0], band[r0, c1]
        v01, v11 = band[r1, c0], band[r1, c1]
        z = ((1 - fx) * (1 - fy) * v00 + fx * (1 - fy) * v10
             + (1 - fx) * fy * v01 + fx * fy * v11)
        if nodata is not None:
            z = np.where((v00 == nodata) | (v10 == nodata) | (v01 == nodata) | (v11 == nodata), 0.0, z)
        return np.maximum(z, 0.0).astype(np.float64)

    return sample


def build_sea_polys(tif_path, *, stride: int = 3, simplify_tol: float = 15.0,
                    min_area: float = 50_000.0) -> list:
    """Sea polygons from the DEM's 0-level (NHM topobathy: after the >=0
    clamp, open water is exactly 0 and land is > 0). Without these, the TIN
    has no coastline constraint, so triangles straddle land/sea and
    interpolate fake elevation over water -- fjords shaded as hillside.

    Vectorized at `stride` x 10 m (30 m default -- coastline detail well
    below one on-screen pixel at any level that shows the sea), polygonized
    with rasterio.features.shapes, simplified, healed, specks dropped.
    Returns CENTRED-coordinate polygons.
    """
    from rasterio import features as rio_features
    from affine import Affine
    from shapely.geometry import shape as _shape
    from shapely.affinity import translate as _translate

    ds = rasterio.open(tif_path)
    band = ds.read(1)
    nodata = ds.nodata
    tf = ds.transform
    ds.close()
    mask = band <= 0.0
    if nodata is not None:
        mask |= band == nodata
    m = np.ascontiguousarray(mask[::stride, ::stride]).astype(np.uint8)
    tf_s = tf * Affine.scale(stride)
    polys = []
    for geom_json, val in rio_features.shapes(m, mask=m.astype(bool), transform=tf_s):
        if val != 1:
            continue
        g = _shape(geom_json)
        g = _translate(g, xoff=-CENTER_X, yoff=-CENTER_Y)
        g = g.simplify(simplify_tol, preserve_topology=True)
        if not g.is_valid:
            g = g.buffer(0)
        for part in _polys_of(g):
            if part.area >= min_area:
                polys.append(part)
    return polys


# ---------------------------------------------------------------------------
# C0: global preprocessing
# ---------------------------------------------------------------------------

@dataclass
class GlobalContext:
    dem_sampler: object
    road_ways: list  # [{"cls","pts","z","bridge","tunnel"}]
    corridors_by_class: dict  # cls -> list[Polygon] (non-bridge/tunnel only)
    corridor_union: object  # shapely geom, union of ALL corridors (any class)
    road_banks: list  # [Polygon]
    lakes: list  # [{"poly": Polygon, "level": float}]
    river_polys: list  # [{"poly": Polygon, "axis": dict|None}]
    streams: list  # [{"water_poly", "bank_poly", "axis"}]
    road_profile: object
    water_profile: object
    footprint_roads: list  # [{"poly","cls","bridge","tunnel"}] full detail, ALL ways
    sea: list = field(default_factory=list)  # [Polygon] DEM 0-level, centred coords


def build_global_context(*, osm_bin_path, osm_raw_path, water_json_path, dem_sampler,
                          bbox_centred: Optional[tuple] = None) -> GlobalContext:
    print("C0: parsing osm.bin roads ...", flush=True)
    ways = parse_osm_roads(osm_bin_path)
    if bbox_centred is not None:
        bx0, by0, bx1, by1 = bbox_centred
        pad = 1000.0
        bx0, by0, bx1, by1 = bx0 - pad, by0 - pad, bx1 + pad, by1 + pad
        ways = [w for w in ways if np.any((w["pts"][:, 0] >= bx0) & (w["pts"][:, 0] <= bx1)
                                           & (w["pts"][:, 1] >= by0) & (w["pts"][:, 1] <= by1))]
    print(f"  {len(ways)} road ways in scope", flush=True)

    t_stage = time.time()
    print("C0: densifying ways + solving road profiles ...", flush=True)
    for w in ways:
        w["pts"] = _densify(w["pts"], 12.5)
    z_roads = tin_geom.solve_road_profiles(
        [{"cls": w["cls"], "pts": w["pts"], "bridge": False} for w in ways], dem_sampler)
    for w, z in zip(ways, z_roads):
        w["z"] = z
    print(f"  profiles solved for {len(ways):,} ways in {time.time() - t_stage:.1f}s", flush=True)

    print("C0: matching bridge/tunnel tags ...", flush=True)
    matcher = BridgeTunnelMatcher(osm_raw_path)
    n_bridge = n_tunnel = 0
    for w in ways:
        bridge, tunnel = matcher.match(w["pts"])
        w["bridge"], w["tunnel"] = bridge, tunnel
        n_bridge += bridge
        n_tunnel += tunnel
    print(f"  {n_bridge} bridge ways, {n_tunnel} tunnel ways (excluded from flattening)", flush=True)

    print("C0: building road corridors + banks (full detail) ...", flush=True)
    flatten_ways = [w for w in ways if not w["bridge"] and not w["tunnel"]]
    footprint_roads = []
    corridors_by_class: dict[int, list] = {c: [] for c in range(5)}
    banks_raw = []
    road_stations = []
    prog = Progress("corridors", len(ways), "ways")
    for w in ways:
        info = tin_geom.road_corridor(w["pts"], w["z"], w["cls"])
        footprint_roads.append({"poly": info["poly"], "cls": w["cls"], "bridge": w["bridge"], "tunnel": w["tunnel"]})
        if not w["bridge"] and not w["tunnel"]:
            corridors_by_class[w["cls"]].append(info["poly"])
            road_stations.append(info["stations"])
        prog.step()
    prog.done()
    t_stage = time.time()
    for cls, polys in corridors_by_class.items():
        if polys:
            merged = unary_union(polys)
            corridors_by_class[cls] = _polys_of(merged)
    corridor_union = unary_union([p for polys in corridors_by_class.values() for p in polys]) \
        if any(corridors_by_class.values()) else Polygon()
    print(f"  corridor unions merged in {time.time() - t_stage:.1f}s", flush=True)
    prog = Progress("road banks", len(flatten_ways), "ways")
    for w in flatten_ways:
        bank = tin_geom.road_bank(w["pts"], w["z"], w["cls"], dem_sampler)
        banks_raw.append(bank)
        prog.step()
    prog.done()
    road_banks = []
    if banks_raw:
        t_stage = time.time()
        merged_banks = unary_union(banks_raw)
        merged_banks = merged_banks.difference(corridor_union) if not corridor_union.is_empty else merged_banks
        road_banks = _polys_of(merged_banks)
        print(f"  bank union/difference in {time.time() - t_stage:.1f}s", flush=True)

    road_profile = tin_geom.ProfileField(road_stations) if road_stations else tin_geom.ProfileField([])

    print("C0: loading water_features.json ...", flush=True)
    water = json.loads(Path(water_json_path).read_text(encoding="utf-8"))
    polygons = water["polygons"]
    lines = water["lines"]
    if bbox_centred is not None:
        bx0, by0, bx1, by1 = bbox_centred
        pad = 1000.0
        bx0, by0, bx1, by1 = bx0 - pad, by0 - pad, bx1 + pad, by1 + pad

        def in_bbox_poly(p):
            xs = [pt[0] for pt in p["outer"]]
            ys = [pt[1] for pt in p["outer"]]
            return not (max(xs) < bx0 or min(xs) > bx1 or max(ys) < by0 or min(ys) > by1)

        def in_bbox_line(l):
            xs = [pt[0] for pt in l["pts"]]
            ys = [pt[1] for pt in l["pts"]]
            return not (max(xs) < bx0 or min(xs) > bx1 or max(ys) < by0 or min(ys) > by1)

        polygons = [p for p in polygons if in_bbox_poly(p)]
        lines = [l for l in lines if in_bbox_line(l)]
    print(f"  {len(polygons)} water polygons, {len(lines)} water lines in scope", flush=True)

    print("C0: solving lake levels + river/stream carving ...", flush=True)
    river_lines = [l for l in lines if l["kind"] == "river"]
    lakes: list[dict] = []
    river_polys: list[dict] = []
    water_profile_stations = []

    # STRtree-scoped corridor subtraction (NOT poly.difference(corridor_union):
    # that walks the full ~13k-corridor union once per water polygon -- with
    # ~104k polygons it was a multi-hour hidden hotspot on the full region).
    corr_polys_all = [pp for polys in corridors_by_class.values() for pp in polys]
    corr_tree = shapely.STRtree(corr_polys_all) if corr_polys_all else None
    # Pre-built river-line geometries + STRtree (was: fresh LineString + full
    # scan of all river lines per river polygon), and a per-line axis cache so
    # each axis is solved once and its stations registered once.
    river_geoms = [LineString(rl["pts"]) for rl in river_lines]
    river_tree = shapely.STRtree(river_geoms) if river_geoms else None
    axis_cache: dict[int, dict] = {}

    prog = Progress("water polys", len(polygons), "polys")
    for p in polygons:
        prog.step(detail=f"{len(lakes):,} lakes, {len(river_polys)} river polys kept")
        outer = np.asarray(p["outer"], dtype=np.float64)
        holes = [np.asarray(h, dtype=np.float64) for h in p.get("inners", [])]
        try:
            poly = Polygon(outer, holes)
            if not poly.is_valid:
                poly = poly.buffer(0)
        except Exception:
            continue
        if poly.is_empty:
            continue
        poly = _scoped_difference(poly, corr_tree, corr_polys_all)
        if poly.is_empty:
            continue
        if p["wkind"] == "river":
            # find an intersecting waterway=river line to serve as the carve axis
            axis = None
            if river_tree is not None:
                pb = poly.buffer(5.0)
                for ri in river_tree.query(pb):
                    ri = int(ri)
                    if river_geoms[ri].intersects(pb):
                        if ri not in axis_cache:
                            rl = river_lines[ri]
                            axis_cache[ri] = tin_geom.waterway_axis(rl["pts"], "river", rl.get("width"), dem_sampler)
                            water_profile_stations.append(axis_cache[ri]["stations"])
                        axis = axis_cache[ri]
                        break
            if axis is None:
                level = tin_geom.lake_level(poly if isinstance(poly, Polygon) else _polys_of(poly)[0], dem_sampler)
                if level >= 1.0:
                    for part in _polys_of(poly):
                        lakes.append({"poly": part, "level": level})
                continue
            for part in _polys_of(poly):
                river_polys.append({"poly": part, "axis": axis})
        else:
            for part in _polys_of(poly):
                level = tin_geom.lake_level(part, dem_sampler)
                if level < 1.0:
                    continue
                lakes.append({"poly": part, "level": level})
    prog.done(f"{len(lakes):,} lakes, {len(river_polys)} river polygons kept")

    print("C0: carving streams ...", flush=True)
    stream_lines = [l for l in lines if l["kind"] == "stream"]
    # STRtree-scoped subtraction here too (see _scoped_difference) -- the
    # original region-wide-union differences made this step take days.
    lr_polys = [d["poly"] for d in lakes] + [d["poly"] for d in river_polys]
    lr_tree = shapely.STRtree(lr_polys) if lr_polys else None

    streams = []
    prog = Progress("streams", len(stream_lines), "streams")
    for sl in stream_lines:
        prog.step(detail=f"{len(streams):,} carved")
        axis = tin_geom.waterway_axis(sl["pts"], "stream", sl.get("width"), dem_sampler)
        bands = tin_geom.stream_bands(axis)
        water_poly = _scoped_difference(bands["water_poly"], lr_tree, lr_polys)
        bank_poly = _scoped_difference(bands["bank_poly"], lr_tree, lr_polys)
        water_poly = _scoped_difference(water_poly, corr_tree, corr_polys_all)
        bank_poly = _scoped_difference(bank_poly, corr_tree, corr_polys_all)
        if water_poly.is_empty:
            continue
        water_profile_stations.append(axis["stations"])
        streams.append({"water_poly": water_poly, "bank_poly": bank_poly, "axis": axis})
    prog.done(f"{len(streams):,} stream segments carved")

    water_profile = tin_geom.ProfileField(water_profile_stations) if water_profile_stations else tin_geom.ProfileField([])

    print("C0: extracting coastline (sea = DEM 0-level) ...", flush=True)
    t_sea = time.time()
    sea = build_sea_polys(ROOT / "rogaland_10m.tif")
    if bbox_centred is not None:
        bx0, by0, bx1, by1 = bbox_centred
        sea_box = box(bx0 - 1000.0, by0 - 1000.0, bx1 + 1000.0, by1 + 1000.0)
        sea = [p for p in sea if p.intersects(sea_box)]
    # roads win where a causeway crosses water (same rule as lakes/streams)
    sea = [sp for p in sea for sp in _polys_of(_scoped_difference(p, corr_tree, corr_polys_all))
           if not sp.is_empty]
    n_sea_verts = sum(len(p.exterior.coords) for p in sea)
    print(f"  {len(sea)} sea polygons ({n_sea_verts:,} verts) in {time.time() - t_sea:.1f}s", flush=True)

    return GlobalContext(
        dem_sampler=dem_sampler, road_ways=ways, corridors_by_class=corridors_by_class,
        corridor_union=corridor_union, road_banks=road_banks, lakes=lakes, river_polys=river_polys,
        streams=streams, road_profile=road_profile, water_profile=water_profile,
        footprint_roads=footprint_roads, sea=sea,
    )


# ---------------------------------------------------------------------------
# C1: per-level feature selection
# ---------------------------------------------------------------------------

@dataclass
class LevelContext:
    z: int
    roads_on: bool
    corridors_by_class: dict  # cls -> list[Polygon] (possibly simplified)
    road_banks: list
    lakes: list  # [{"poly","level"}] filtered by min_area
    river_polys: list  # [{"poly","axis"}] filtered; axis dropped if river_lines off
    streams: list
    material_tree: object  # shapely.STRtree
    material_records: list  # parallel to tree geoms: (kind, cls)
    road_profile: object
    water_profile: object
    sea: list = field(default_factory=list)  # [Polygon] per-level simplified coastline


def build_level_context(gctx: GlobalContext, z: int) -> LevelContext:
    cfg = LEVEL_TABLE[z]
    simplify_tol = cfg["road_simplify"]

    def maybe_simplify(poly):
        if simplify_tol is None:
            return poly
        return poly.simplify(simplify_tol, preserve_topology=True)

    if cfg["roads"]:
        corridors_by_class = {cls: [maybe_simplify(p) for p in polys]
                               for cls, polys in gctx.corridors_by_class.items()}
        road_banks = [maybe_simplify(p) for p in gctx.road_banks]
    else:
        corridors_by_class = {cls: [] for cls in range(5)}
        road_banks = []

    water_tol = cfg.get("water_simplify")

    def water_simplify(poly):
        """Per-level shoreline decimation (see LEVEL_TABLE comment). Returns
        None for polygons that degenerate at this tolerance."""
        if water_tol is None:
            return poly
        s = poly.simplify(water_tol, preserve_topology=True)
        if s.is_empty:
            return None
        if not s.is_valid:
            s = s.buffer(0)
        parts = _polys_of(s)
        if not parts:
            return None
        return max(parts, key=lambda pp: pp.area)

    min_area = cfg["min_area"]
    if min_area is None:
        lakes: list = []
        river_polys: list = []
    else:
        lakes = []
        for d in gctx.lakes:
            if d["poly"].area < min_area:
                continue
            sp = water_simplify(d["poly"])
            if sp is not None:
                lakes.append({"poly": sp, "level": d["level"]})
        if cfg["river_lines"]:
            river_polys = []
            for d in gctx.river_polys:
                if d["poly"].area < min_area:
                    continue
                sp = water_simplify(d["poly"])
                if sp is not None:
                    river_polys.append({"poly": sp, "axis": d["axis"]})
        else:
            # this level doesn't carve river lines -> river polys fall back to
            # flat lake treatment (their own solved level, no axis).
            river_polys = []
            for d in gctx.river_polys:
                if d["poly"].area < min_area:
                    continue
                sp = water_simplify(d["poly"])
                if sp is None:
                    continue
                level = tin_geom.lake_level(sp, gctx.dem_sampler)
                lakes.append({"poly": sp, "level": level})

    streams = gctx.streams if cfg["streams"] else []

    sea_tol = cfg.get("sea_simplify")
    sea: list = []
    for p in gctx.sea:
        sp = p if sea_tol is None else p.simplify(sea_tol, preserve_topology=True)
        if sp.is_empty:
            continue
        if not sp.is_valid:
            sp = sp.buffer(0)
        sea.extend(pp for pp in _polys_of(sp) if pp.area >= 10_000.0)

    records = []
    geoms = []
    for cls, polys in corridors_by_class.items():
        for p in polys:
            geoms.append(p)
            records.append(("corridor", cls))
    for s in streams:
        for p in _polys_of(s["water_poly"]):
            geoms.append(p)
            records.append(("stream_water", None))
        for p in _polys_of(s["bank_poly"]):
            geoms.append(p)
            records.append(("water_bank", None))
    for d in river_polys:
        geoms.append(d["poly"])
        records.append(("river_water", None))
    for d in lakes:
        geoms.append(d["poly"])
        records.append(("lake", None))
    for p in road_banks:
        geoms.append(p)
        records.append(("road_bank", None))
    for p in sea:
        geoms.append(p)
        records.append(("sea", None))
    for g in geoms:
        shapely.prepare(g)  # classify_materials_bulk runs contains_xy per geometry
    tree = shapely.STRtree(geoms) if geoms else shapely.STRtree([])

    return LevelContext(
        z=z, roads_on=cfg["roads"], corridors_by_class=corridors_by_class, road_banks=road_banks,
        lakes=lakes, river_polys=river_polys, streams=streams, material_tree=tree,
        material_records=records, road_profile=gctx.road_profile, water_profile=gctx.water_profile,
        sea=sea,
    )


_MATERIAL_PRIORITY = {"corridor": 0, "stream_water": 1, "river_water": 2, "lake": 3,
                      "road_bank": 4, "water_bank": 5, "sea": 6}


_MATERIAL_ID = {"stream_water": MAT_WATER_STREAM, "river_water": MAT_WATER_RIVER,
                "lake": MAT_WATER_LAKE, "road_bank": MAT_ROAD_BANK,
                "water_bank": MAT_WATER_BANK, "sea": MAT_SEA}


def classify_materials_bulk(lctx: LevelContext, cxs: np.ndarray, cys: np.ndarray) -> np.ndarray:
    """Material id per (centroid) point via one bulk STRtree containment query.
    Priority (00-overview.md): corridor (lowest cls wins) > stream > river >
    lake > road bank > water bank > terrain."""
    n = len(cxs)
    mats = np.full(n, MAT_TERRAIN, dtype=np.uint8)
    if len(lctx.material_records) == 0 or n == 0:
        return mats
    # bbox candidate pairs, then containment tested per-geometry with
    # vectorized contains_xy on prepared geometries -- measurably faster than
    # a single predicate="within" tree query at ~30k centroids/tile.
    pt_geoms = shapely.points(cxs, cys)
    cpi, cgi = lctx.material_tree.query(pt_geoms)
    if len(cpi):
        keep_pi = []
        keep_gi = []
        order = np.argsort(cgi, kind="stable")
        cpi_s, cgi_s = cpi[order], cgi[order]
        bounds = np.nonzero(np.diff(cgi_s))[0] + 1
        for grp_pi, grp_gi in zip(np.split(cpi_s, bounds), np.split(cgi_s, bounds)):
            g = lctx.material_tree.geometries[grp_gi[0]]
            inside = shapely.contains_xy(g, cxs[grp_pi], cys[grp_pi])
            keep_pi.append(grp_pi[inside])
            keep_gi.append(grp_gi[inside])
        pi = np.concatenate(keep_pi) if keep_pi else np.zeros(0, dtype=np.int64)
        gi = np.concatenate(keep_gi) if keep_gi else np.zeros(0, dtype=np.int64)
    else:
        pi, gi = cpi, cgi
    best_rank = np.full(n, 999, dtype=np.int32)
    best_cls = np.zeros(n, dtype=np.int32)
    best_kind: list = [None] * n
    for k in range(len(pi)):
        i = int(pi[k])
        kind, cls = lctx.material_records[int(gi[k])]
        rank = _MATERIAL_PRIORITY[kind]
        tie_cls = cls if cls is not None else 0
        if rank < best_rank[i] or (rank == best_rank[i] and tie_cls < best_cls[i]):
            best_rank[i] = rank
            best_cls[i] = tie_cls
            best_kind[i] = kind
    for i in range(n):
        kind = best_kind[i]
        if kind is None:
            continue
        mats[i] = MAT_ROAD_BASE + best_cls[i] if kind == "corridor" else _MATERIAL_ID[kind]
    return mats


# ---------------------------------------------------------------------------
# C2: per-tile build
# ---------------------------------------------------------------------------

_BORDER_TOL = 1e-6


def split_road_water_vertices(tris, mat, road_z, border):
    """Separate road and channel levels at shared corners of an indexed TIN.

    Retain the original carved vertices for water. Close the exposed sides
    of the raised pavement with bank faces along its boundary. Border heights
    remain governed by the common neighbouring-tile rule.
    """
    road = (mat >= MAT_ROAD_BASE) & (mat < MAT_ROAD_BANK)
    water = np.isin(mat, [MAT_WATER_RIVER, MAT_WATER_STREAM, MAT_SEA, MAT_WATER_LAKE])
    shared = np.intersect1d(tris[road], tris[water])
    shared = shared[~border[shared] & np.isfinite(road_z[shared])]
    if not len(shared):
        return tris, mat, shared
    remap = np.arange(len(road_z))
    remap[shared] = len(road_z) + np.arange(len(shared))
    surface = tris[road]
    touched = surface[(remap[surface] != surface).any(axis=1)]
    edges = np.concatenate([touched[:, [0,1]], touched[:, [1,2]], touched[:, [2,0]]])
    _, first, counts = np.unique(np.sort(edges, axis=1), axis=0, return_index=True, return_counts=True)
    a,b = edges[first[counts==1]].T
    u,v = remap[a],remap[b]
    walls = np.vstack([np.column_stack([u,a,v])[u!=a], np.column_stack([v,a,b])[v!=b]])
    faces = tris.copy()
    faces[road] = remap[surface]
    return (np.vstack([faces,walls]), np.r_[mat,np.full(len(walls), MAT_ROAD_BANK, dtype=mat.dtype)],
            shared)


def build_tile(z: int, x: int, y: int, lctx: LevelContext, dem_sampler,
                *, verbose: bool = False) -> Optional[bytes]:
    x0, y0, x1, y1, size = tile_bounds_py(z, x, y)
    dem_x0, dem_y0 = x0 - CENTER_X, y0 - CENTER_Y
    dem_x1, dem_y1 = x1 - CENTER_X, y1 - CENTER_Y
    dxmin, dymin, dxmax, dymax = DEM_BOUNDS_ABS
    if x1 < dxmin or x0 > dxmax or y1 < dymin or y0 > dymax:
        return None

    tol = tol_for_z(z)
    cell0 = size / 8.0
    min_cell = max(20.0, size / 512.0)

    # --- c) constraints (query features intersecting tile bbox + 50 m pad) ---
    pad = 50.0
    qbox = box(dem_x0 - pad, dem_y0 - pad, dem_x1 + pad, dem_y1 + pad)

    def clip_list(polys):
        return [p for p in polys if p.intersects(qbox)]

    corridor_polys = [p for polys in lctx.corridors_by_class.values() for p in clip_list(polys)]
    bank_polys = clip_list(lctx.road_banks)
    lake_defs = [d for d in lctx.lakes if d["poly"].intersects(qbox)]
    river_defs = [d for d in lctx.river_polys if d["poly"].intersects(qbox)]
    stream_defs = [s for s in lctx.streams if s["water_poly"].intersects(qbox)]
    # Sea polys are REGION-scale (one polygon can span the whole ocean), so
    # unlike the small per-feature lakes/streams they must be CLIPPED to the
    # tile query box, not just filtered -- otherwise every coastal tile drags
    # a ~100k-vert polygon through buffer(-2), bounds-wide interior grids and
    # border unions (observed: 90 s/tile on archipelago tiles, 60x slowdown).
    # The artificial clip edges lie on the qbox (50 m OUTSIDE the tile), so
    # prepare_constraints' tile clip removes them from the constraint set.
    sea_defs = []
    for p in lctx.sea:
        if p.intersects(qbox):
            for pp in _polys_of(p.intersection(qbox)):
                if not pp.is_empty and pp.area >= 100.0:
                    sea_defs.append(pp)

    # prepare_constraints takes LINES/RINGS (its documented contract), so pass
    # feature *boundaries*. Passing polygons would make its clip step emit
    # boundary runs along the tile border (polygon ∩ box follows the box edge),
    # duplicating the border ring as constraint linework.
    def _boundaries(geoms):
        # .boundary on a GeometryCollection (e.g. from a difference() that
        # yields mixed types) returns None in shapely -- flatten to polygons
        # first so every boundary is a real LineString/MultiLineString.
        out = []
        for g in geoms:
            for p in _polys_of(g):
                out.append(p.boundary)
        return out

    feature_sets = [
        ("corridor_edge", _boundaries(corridor_polys)),
        ("bank_toe", _boundaries(bank_polys)),
        ("shoreline", _boundaries([d["poly"] for d in lake_defs])),
        ("river_edge", _boundaries([d["poly"] for d in river_defs])),
        ("stream_edge", _boundaries([s["water_poly"] for s in stream_defs])),
        ("bank_top", _boundaries([s["bank_poly"] for s in stream_defs])),
        ("coastline", _boundaries(sea_defs)),
    ]
    densify_max = 25.0 * (2 ** (6 - z))
    tile_bbox_centred = (dem_x0, dem_y0, dem_x1, dem_y1)
    constraints = tin_geom.prepare_constraints(tile_bbox_centred, feature_sets, densify_max=densify_max)

    # Constraint-overload backstop: tol escalation can only shrink TERRAIN
    # points -- if constraint linework alone approaches the uint16 cap (a
    # lake-dense coarse tile), progressively drop this tile's smallest lakes
    # and coarsen densify, logging each round (no silent caps). This must
    # never crash a multi-hour build; the visual cost at these levels is nil.
    MAX_CONSTRAINT_PTS = 24_000
    degrade_round = 0
    while len(constraints["points"]) > MAX_CONSTRAINT_PTS and degrade_round < 4:
        degrade_round += 1
        if lake_defs:
            lake_defs = sorted(lake_defs, key=lambda d: d["poly"].area, reverse=True)
            keep = max(len(lake_defs) // 2, 1)
            dropped = len(lake_defs) - keep
            lake_defs = lake_defs[:keep]
        else:
            dropped = 0
        densify_max *= 2.0
        plog(f"  WARNING tile ({z},{x},{y}): {len(constraints['points']):,} constraint pts > "
             f"{MAX_CONSTRAINT_PTS:,}; degrade round {degrade_round} (dropped {dropped} smallest lakes, "
             f"densify {densify_max:.0f} m)")
        feature_sets = [
            ("corridor_edge", _boundaries(corridor_polys)),
            ("bank_toe", _boundaries(bank_polys)),
            ("shoreline", _boundaries([d["poly"] for d in lake_defs])),
            ("river_edge", _boundaries([d["poly"] for d in river_defs])),
            ("stream_edge", _boundaries([s["water_poly"] for s in stream_defs])),
            ("bank_top", _boundaries([s["bank_poly"] for s in stream_defs])),
        ]
        constraints = tin_geom.prepare_constraints(tile_bbox_centred, feature_sets, densify_max=densify_max)

    lake_strtree = shapely.STRtree([d["poly"] for d in lake_defs]) if lake_defs else None

    def nearest_lake_level(cx, cy):
        if lake_strtree is None:
            return 0.0
        pt = Point(cx, cy)
        idxs = lake_strtree.query(pt.buffer(20.0))
        if len(idxs) == 0:
            idxs = range(len(lake_defs))
        best_d, best_level = math.inf, 0.0
        for i in idxs:
            d = lake_defs[i]["poly"].distance(pt)
            if d < best_d:
                best_d, best_level = d, lake_defs[i]["level"]
        return best_level

    lake_levels_arr = np.asarray([d["level"] for d in lake_defs], dtype=np.float64) if lake_defs else None

    def nearest_lake_levels_bulk(pxs, pys):
        """Vectorized true-nearest-lake level per point (query_nearest). The
        scalar helper's 20 m-buffer candidate set could in principle miss the
        true nearest lake beyond 20 m; this is the strictly-more-correct
        semantics, used on the hot paths (shoreline z, shore clamp)."""
        out = np.zeros(len(pxs), dtype=np.float64)
        if lake_strtree is None or len(pxs) == 0:
            return out
        pts = shapely.points(np.asarray(pxs, dtype=np.float64), np.asarray(pys, dtype=np.float64))
        pairs = lake_strtree.query_nearest(pts, all_matches=False)
        out[pairs[0]] = lake_levels_arr[pairs[1]]
        return out

    # --- feature interior points ---
    feature_pts: list[tuple[float, float]] = []
    feature_prov: list[str] = []
    feature_zhint: list[float] = []

    # road centreline stations (only meaningful ones live inside a corridor poly in scope)
    if lctx.roads_on and corridor_polys:
        corridor_region = unary_union(corridor_polys)
        # stations come from the road_profile's own station set restricted to this tile.
        for stset in lctx.road_profile._stations:
            in_box = ((stset[:, 0] >= dem_x0 - pad) & (stset[:, 0] <= dem_x1 + pad)
                      & (stset[:, 1] >= dem_y0 - pad) & (stset[:, 1] <= dem_y1 + pad))
            if not np.any(in_box):
                continue
            for row in stset[in_box]:
                px, py, pz = float(row[0]), float(row[1]), float(row[2])
                if dem_x0 - 1 <= px <= dem_x1 + 1 and dem_y0 - 1 <= py <= dem_y1 + 1 \
                        and corridor_region.contains(Point(px, py)):
                    feature_pts.append((px, py))
                    feature_prov.append("road_center")
                    feature_zhint.append(pz)

    lake_grid_step = 4.0 * border_step_for_z(z)
    for d in lake_defs:
        poly = d["poly"]
        minx, miny, maxx, maxy = poly.bounds
        xs = np.arange(minx, maxx, lake_grid_step)
        ys = np.arange(miny, maxy, lake_grid_step)
        if len(xs) == 0 or len(ys) == 0:
            continue
        xx, yy = np.meshgrid(xs, ys)
        xx, yy = xx.ravel(), yy.ravel()
        shrunk = poly.buffer(-2.0)
        if shrunk.is_empty:
            continue
        mask = shapely.contains_xy(shrunk, xx, yy)
        for px, py in zip(xx[mask], yy[mask]):
            feature_pts.append((float(px), float(py)))
            feature_prov.append("lake_interior")
            feature_zhint.append(d["level"])

    for d in river_defs:
        poly = d["poly"]
        minx, miny, maxx, maxy = poly.bounds
        xs = np.arange(minx, maxx, lake_grid_step)
        ys = np.arange(miny, maxy, lake_grid_step)
        if len(xs) == 0 or len(ys) == 0:
            continue
        xx, yy = np.meshgrid(xs, ys)
        xx, yy = xx.ravel(), yy.ravel()
        shrunk = poly.buffer(-2.0)
        if shrunk.is_empty:
            continue
        mask = shapely.contains_xy(shrunk, xx, yy)
        for px, py in zip(xx[mask], yy[mask]):
            feature_pts.append((float(px), float(py)))
            feature_prov.append("river_interior")
            feature_zhint.append(float("nan"))

    for poly in sea_defs:
        minx, miny, maxx, maxy = poly.bounds
        xs = np.arange(math.ceil(minx / lake_grid_step) * lake_grid_step, maxx, lake_grid_step)
        ys = np.arange(math.ceil(miny / lake_grid_step) * lake_grid_step, maxy, lake_grid_step)
        if len(xs) == 0 or len(ys) == 0:
            continue
        xx, yy = np.meshgrid(xs, ys)
        xx, yy = xx.ravel(), yy.ravel()
        shrunk = poly.buffer(-2.0)
        if shrunk.is_empty:
            continue
        mask = shapely.contains_xy(shrunk, xx, yy)
        for px, py in zip(xx[mask], yy[mask]):
            feature_pts.append((float(px), float(py)))
            feature_prov.append("sea_interior")
            feature_zhint.append(0.0)

    # --- interior terrain points (with vertex-budget retry loop) ---
    # The plan specced "max 4 rounds", but its own acceptance requires no tile
    # over the hard cap; rugged z5 tiles need more escalation, so we keep
    # raising tol until the estimate fits (quadtree is vectorized and cheap)
    # and log the degradation per the no-silent-caps rule.
    cur_tol = tol
    qt_cache: dict = {}
    for attempt in range(13):
        terrain_pts = restricted_quadtree((dem_x0, dem_y0, dem_x1, dem_y1), dem_sampler, cur_tol, cell0, min_cell,
                                          grid_cache=qt_cache)
        n_est = len(terrain_pts) + len(constraints["points"]) + len(feature_pts) + 256
        if n_est <= MAX_TARGET_VERTS:
            break
        cur_tol *= 1.5
    if cur_tol != tol:
        plog(f"  WARNING tile ({z},{x},{y}): raised interior tol {tol:.2f} -> {cur_tol:.2f} m "
             f"({len(terrain_pts)} terrain pts, est {n_est})")

    # Keep interior points strictly INSIDE the tile by more than one uint16 xy
    # quantum. Two failure modes both put per-tile-nondeterministic vertices
    # onto the shared border (found by the E1 border-identity probe):
    #  (1) points within half a quantum (~3 cm at z6) of the border QUANTIZE
    #      onto it (qx = round((x-x0)/size*65535));
    #  (2) feature points generated from GLOBAL geometry (lake/river interior
    #      grids span the whole lake, road stations span the whole way) can lie
    #      entirely OUTSIDE this tile -- they survive CDT as vertices and the
    #      final np.clip(..., 0, 65535) CLAMPS them onto the border.
    # The neighbour tile generates neither set identically, so shared-edge
    # vertex sets diverged. Only the fixed border lattice and deterministic
    # constraint crossings may contribute edge vertices.
    edge_margin = size / 65535.0
    def _keep_strict_interior(arr):
        if not len(arr):
            return np.asarray(arr, dtype=np.float64).reshape(0, 2), np.zeros(0, dtype=bool)
        a = np.asarray(arr, dtype=np.float64).reshape(len(arr), -1)
        keep = ((a[:, 0] > dem_x0 + edge_margin) & (a[:, 0] < dem_x1 - edge_margin)
                & (a[:, 1] > dem_y0 + edge_margin) & (a[:, 1] < dem_y1 - edge_margin))
        return a[keep], keep

    terrain_pts, _ = _keep_strict_interior(terrain_pts)
    if feature_pts:
        fkeep_arr, fkeep = _keep_strict_interior(feature_pts)
        feature_pts = [tuple(p) for p in fkeep_arr[:, :2]]
        feature_prov = [p for p, k in zip(feature_prov, fkeep) if k]
        feature_zhint = [p for p, k in zip(feature_zhint, fkeep) if k]

    # d) drop interior terrain points within 1.0 m of any constraint segment, or
    # inside any feature polygon -- features supply their own interior points.
    all_feature_polys = (corridor_polys + bank_polys + [d["poly"] for d in lake_defs]
                          + [d["poly"] for d in river_defs]
                          + [s["water_poly"] for s in stream_defs] + [s["bank_poly"] for s in stream_defs]
                          + sea_defs)
    terrain_pts = _drop_near_constraints(terrain_pts, constraints, all_feature_polys, min_dist=1.0)

    # --- assembly with priority dedup ---
    border_coords = border_lattice_ring(z, x, y)
    border_centred = [(bx - CENTER_X, by - CENTER_Y) for bx, by in border_coords]

    PRI_CONSTRAINT = 0
    PRI_BORDER = 1
    PRI_FEATURE = 2
    PRI_TERRAIN = 3

    quant = 0.01
    slot: dict[tuple[int, int], int] = {}
    all_xy: list[tuple[float, float]] = []
    all_prov: list[str] = []
    all_zhint: list[float] = []
    all_pri: list[int] = []

    def key_of(px, py):
        return (round(px / quant), round(py / quant))

    def add_point(px, py, prov, pri, zhint=float("nan")):
        k = key_of(px, py)
        existing = slot.get(k)
        if existing is None:
            slot[k] = len(all_xy)
            all_xy.append((px, py))
            all_prov.append(prov)
            all_zhint.append(zhint)
            all_pri.append(pri)
        else:
            if pri < all_pri[existing]:
                all_prov[existing] = prov
                all_zhint[existing] = zhint
                all_pri[existing] = pri

    for px, py in border_centred:
        add_point(px, py, "border", PRI_BORDER)
    for px, py in terrain_pts:
        add_point(float(px), float(py), "terrain", PRI_TERRAIN)
    cpts = constraints["points"]
    cprov = constraints["provenance"]
    for (px, py), prov in zip(cpts, cprov):
        add_point(float(px), float(py), prov or "terrain", PRI_CONSTRAINT)
    for (px, py), prov, zh in zip(feature_pts, feature_prov, feature_zhint):
        add_point(px, py, prov, PRI_FEATURE, zh)

    if len(all_xy) < 3:
        return None

    # segments: constraint segments (re-indexed via the quant key) + border ring.
    # (`slot` maps each 1 cm key to its single vertex index -- keys are unique
    # per entry by construction of add_point.)
    seg_list: list[tuple[int, int]] = []
    csegs = constraints["segments"]
    for a, b in csegs:
        ia = slot.get(key_of(*cpts[a]))
        ib = slot.get(key_of(*cpts[b]))
        if ia is not None and ib is not None and ia != ib:
            seg_list.append((ia, ib))
    border_idx = [slot[key_of(px, py)] for px, py in border_centred]
    for i in range(len(border_idx)):
        a, b = border_idx[i], border_idx[(i + 1) % len(border_idx)]
        if a != b:
            seg_list.append((a, b))

    # split any residual X-crossings (quantization artifacts) so Triangle needs
    # zero Steiner points -- see _renode_assembly docstring.
    seg_list = _renode_assembly(all_xy, seg_list, all_prov, all_zhint, all_pri)

    pts = np.asarray(all_xy, dtype=np.float64)
    n = len(pts)
    segs = np.asarray(seg_list, dtype=np.int32) if seg_list else np.zeros((0, 2), dtype=np.int32)

    # --- e) CDT ---
    out_verts, tris = cdt(pts, segs, tile_id=(z, x, y))

    # drop triangles whose centroid falls outside the tile
    cxs = (out_verts[tris[:, 0], 0] + out_verts[tris[:, 1], 0] + out_verts[tris[:, 2], 0]) / 3.0
    cys = (out_verts[tris[:, 0], 1] + out_verts[tris[:, 1], 1] + out_verts[tris[:, 2], 1]) / 3.0
    inside = (cxs >= dem_x0 - 1e-6) & (cxs <= dem_x1 + 1e-6) & (cys >= dem_y0 - 1e-6) & (cys <= dem_y1 + 1e-6)
    n_dropped = int((~inside).sum())
    if len(tris) > 0 and n_dropped / len(tris) > 0.01:
        plog(f"WARNING tile ({z},{x},{y}): dropped {n_dropped}/{len(tris)} out-of-tile triangles")
    tris = tris[inside]

    # --- f) z assignment by provenance ---
    xs_all = out_verts[:, 0]
    ys_all = out_verts[:, 1]
    z_dem_all = dem_sampler(xs_all, ys_all)
    z_road_all = lctx.road_profile.z_at(xs_all, ys_all)
    z_water_all = lctx.water_profile.z_at(xs_all, ys_all)

    # Vectorized by provenance category (default/else branch = DEM). zhint
    # overrides everything, so it is applied LAST (the loop checked it first
    # and skipped the rest -- same outcome).
    prov_arr = np.asarray(all_prov, dtype=object)
    zhint_arr = np.asarray(all_zhint, dtype=np.float64)
    z_final = z_dem_all.copy()
    m_road = np.isin(prov_arr, ("corridor_edge", "road_center"))
    if m_road.any():
        z_final[m_road] = z_road_all[m_road]
    m_shore = prov_arr == "shoreline"
    if m_shore.any():
        z_final[m_shore] = nearest_lake_levels_bulk(xs_all[m_shore], ys_all[m_shore])
    m_water = np.isin(prov_arr, ("river_edge", "stream_edge", "river_interior"))
    if m_water.any():
        z_final[m_water] = z_water_all[m_water]
    m_coast = prov_arr == "coastline"
    if m_coast.any():
        z_final[m_coast] = 0.0
    m_zh = ~np.isnan(zhint_arr)
    if m_zh.any():
        z_final[m_zh] = zhint_arr[m_zh]

    # shore clamp: plain terrain verts within 15 m outside a lake -> z >= level+0.1
    # (border verts are EXCLUDED per 00-overview.md: they must keep pure DEM z so
    # neighbouring tiles agree bit-for-bit; a small shore seam is accepted there.)
    if lake_defs:
        terrain_mask = prov_arr == "terrain"
        if terrain_mask.any():
            lake_buffers = [d["poly"].buffer(15.0) for d in lake_defs]
            lake_union_buf = unary_union(lake_buffers)
            idxs = np.where(terrain_mask)[0]
            inside_buf = shapely.contains_xy(lake_union_buf, xs_all[idxs], ys_all[idxs])
            hit = idxs[inside_buf]
            if len(hit):
                lvls = nearest_lake_levels_bulk(xs_all[hit], ys_all[hit])
                z_final[hit] = np.maximum(z_final[hit], lvls + 0.1)

    # water-under-terrain guard
    water_mask = np.asarray([p in ("river_edge", "stream_edge", "river_interior") for p in all_prov])
    if water_mask.any():
        idxs = np.where(water_mask)[0]
        z_final[idxs] = np.minimum(z_final[idxs], z_dem_all[idxs] - 0.1)

    # --- deterministic border z ---
    # Vertices ON a tile edge are shared with the neighbour, but their
    # provenance is per-tile: dedupe-collision winners and noded-chain
    # ownership legitimately differ across the seam (observed multi-metre
    # z-gaps at matched (x,y) where features weave along a border). Override
    # z for every edge vertex with a provenance-INDEPENDENT rule evaluated
    # from global feature data at that position -- both tiles compute the
    # same inputs, so the seam agrees by construction:
    #   corridor -> road profile; stream/river water -> carved profile
    #   (clamped under DEM); lake -> level; otherwise DEM.
    on_border = ((np.abs(xs_all - dem_x0) <= edge_margin) | (np.abs(xs_all - dem_x1) <= edge_margin)
                 | (np.abs(ys_all - dem_y0) <= edge_margin) | (np.abs(ys_all - dem_y1) <= edge_margin))
    b_idxs = np.where(on_border)[0]
    if len(b_idxs):
        # Membership buffer must exceed the 1 cm constraint snap + any float
        # slop, or a vertex ON a feature boundary can fall outside its own
        # feature and take DEM z (seen as a stream-edge border vertex sitting
        # exactly at DEM level). One xy quantum is comfortably past both.
        corridor_union_tile = unary_union(corridor_polys).buffer(edge_margin) if corridor_polys else None
        water_polys_tile = ([d["poly"] for d in river_defs]
                            + [s["water_poly"] for s in stream_defs])
        water_union_tile = unary_union(water_polys_tile).buffer(edge_margin) if water_polys_tile else None
        lake_union_tile = unary_union([d["poly"] for d in lake_defs]).buffer(edge_margin) if lake_defs else None
        sea_union_tile = unary_union(sea_defs).buffer(edge_margin) if sea_defs else None
        bx, by = xs_all[b_idxs], ys_all[b_idxs]
        in_corr = shapely.contains_xy(corridor_union_tile, bx, by) if corridor_union_tile is not None else np.zeros(len(b_idxs), dtype=bool)
        in_water = shapely.contains_xy(water_union_tile, bx, by) if water_union_tile is not None else np.zeros(len(b_idxs), dtype=bool)
        in_lake = shapely.contains_xy(lake_union_tile, bx, by) if lake_union_tile is not None else np.zeros(len(b_idxs), dtype=bool)
        in_sea = shapely.contains_xy(sea_union_tile, bx, by) if sea_union_tile is not None else np.zeros(len(b_idxs), dtype=bool)
        for k, i in enumerate(b_idxs):
            if in_corr[k]:
                z_final[i] = z_road_all[i]
            elif in_water[k]:
                z_final[i] = min(z_water_all[i], z_dem_all[i] - 0.1)
            elif in_lake[k]:
                z_final[i] = nearest_lake_level(xs_all[i], ys_all[i])
            elif in_sea[k]:
                z_final[i] = 0.0
            else:
                z_final[i] = z_dem_all[i]

    # --- g) materials ---
    cxs = (out_verts[tris[:, 0], 0] + out_verts[tris[:, 1], 0] + out_verts[tris[:, 2], 0]) / 3.0
    cys = (out_verts[tris[:, 0], 1] + out_verts[tris[:, 1], 1] + out_verts[tris[:, 2], 1]) / 3.0
    mat = classify_materials_bulk(lctx, cxs, cys)

    # Material-consistency pass for water: on tight bends the healed
    # self-intersecting bank offset can put a bank_top chain (DEM z) inside
    # the water band, so a river/stream triangle can pick up a corner poking
    # up to raw DEM (observed 0.3-1.9 m above the carved surface). Pull every
    # corner of a water-material triangle down to the carved water surface.
    # Border vertices are excluded -- the deterministic border-z rule above
    # must stay authoritative for cross-tile agreement.
    water_tris = (mat == MAT_WATER_RIVER) | (mat == MAT_WATER_STREAM)
    if water_tris.any():
        wverts = np.unique(tris[water_tris].ravel())
        wverts = wverts[~on_border[wverts]]
        if len(wverts):
            carved = np.minimum(z_water_all[wverts], z_dem_all[wverts] - 0.1)
            ok = np.isfinite(carved)
            z_final[wverts[ok]] = np.minimum(z_final[wverts[ok]], carved[ok])

    # Same consistency rule for the sea: a sea triangle near a river mouth or
    # bank band can pick up a DEM-z corner (observed up to +7.4 m on the
    # coastal validation probe) -- pull every corner of a sea triangle down to
    # the 0-level. Border vertices keep the deterministic border-z rule.
    sea_tris_mask = mat == MAT_SEA
    if sea_tris_mask.any():
        sverts = np.unique(tris[sea_tris_mask].ravel())
        sverts = sverts[~on_border[sverts]]
        if len(sverts):
            z_final[sverts] = np.minimum(z_final[sverts], 0.0)

    # CCW winding fix
    p0 = out_verts[tris[:, 0]]
    p1 = out_verts[tris[:, 1]]
    p2 = out_verts[tris[:, 2]]
    signed = (p1[:, 0] - p0[:, 0]) * (p2[:, 1] - p0[:, 1]) - (p1[:, 1] - p0[:, 1]) * (p2[:, 0] - p0[:, 0])
    flip = signed < 0
    tris = tris.copy()
    tris[flip, 1], tris[flip, 2] = tris[flip, 2].copy(), tris[flip, 1].copy()

    # vflags: bit0 on-constraint, bit1 border-lattice
    vflags = np.zeros(n, dtype=np.uint8)
    constraint_provs = {"corridor_edge", "bank_toe", "shoreline", "river_edge", "stream_edge", "bank_top", "coastline"}
    on_border = np.zeros(n, dtype=bool)
    for i in range(n):
        px, py = out_verts[i]
        is_border = (abs(px - dem_x0) < 1e-3 or abs(px - dem_x1) < 1e-3
                     or abs(py - dem_y0) < 1e-3 or abs(py - dem_y1) < 1e-3)
        on_border[i] = is_border
        v = 0
        if all_prov[i] in constraint_provs:
            v |= 1
        if is_border:
            v |= 2
        vflags[i] = v

    # --- h) skirts ---
    border_verts_idx = np.where(on_border)[0]
    tris, mat, shared = split_road_water_vertices(tris, mat, z_road_all, on_border)
    if len(shared):
        out_verts = np.vstack([out_verts, out_verts[shared]])
        z_final = np.r_[z_final, z_road_all[shared]]
        vflags = np.r_[vflags, vflags[shared]]
        n = len(out_verts)

    def perim_t(i):
        px, py = out_verts[i]
        sz = dem_x1 - dem_x0
        if abs(py - dem_y0) < 1e-3:
            return px - dem_x0
        if abs(px - dem_x1) < 1e-3:
            return sz + (py - dem_y0)
        if abs(py - dem_y1) < 1e-3:
            return 2 * sz + (dem_x1 - px)
        return 3 * sz + (dem_y1 - py)

    ordered = sorted(border_verts_idx.tolist(), key=perim_t)
    n_base = n
    # 3*tol+1 was calibrated on the subset; the full region showed a 0.4%
    # tail of same-z seam gaps up to ~7.7 m on extreme fjord-cliff tiles
    # (per-tile constraint-degrade/sliver effects on near-vertical rock).
    # +12 m covers that tail with ~1.5x margin; vertical skirt walls of
    # this depth are not visible in practice.
    skirt_drop = 3.0 * tol + 12.0
    skirt_xy = out_verts[ordered]
    skirt_z = z_final[ordered] - skirt_drop
    n_skirt = len(ordered)

    full_x = np.concatenate([out_verts[:, 0], skirt_xy[:, 0]])
    full_y = np.concatenate([out_verts[:, 1], skirt_xy[:, 1]])
    full_z = np.concatenate([z_final, skirt_z])
    full_vflags = np.concatenate([vflags, np.full(n_skirt, 4, dtype=np.uint8)])  # bit2 = skirt

    skirt_tris = []
    skirt_mat = []
    for i in range(n_skirt):
        j = (i + 1) % n_skirt
        a0, b0 = ordered[i], ordered[j]
        a1, b1 = n_base + i, n_base + j
        skirt_tris.append((a0, b0, b1))
        skirt_tris.append((a0, b1, a1))
        skirt_mat.append(MAT_SKIRT)
        skirt_mat.append(MAT_SKIRT)

    if skirt_tris:
        skirt_tris_arr = np.asarray(skirt_tris, dtype=np.int64)
        full_tri = np.concatenate([tris.astype(np.int64), skirt_tris_arr], axis=0)
        full_mat = np.concatenate([mat, np.asarray(skirt_mat, dtype=np.uint8)])
    else:
        full_tri = tris.astype(np.int64)
        full_mat = mat

    n_verts_total = len(full_x)
    if n_verts_total >= 65536:
        from collections import Counter
        breakdown = Counter(all_prov)
        raise AssertionError(
            f"tile ({z},{x},{y}) has {n_verts_total} verts >= 65536 "
            f"(base {n_base}, skirts {n_skirt}); provenance: "
            + ", ".join(f"{k}={v}" for k, v in breakdown.most_common(12)))

    z_min = float(np.min(z_final)) if len(z_final) else 0.0
    z_max = float(np.max(z_final)) if len(z_final) else 0.0

    qx = np.clip(np.round((full_x + CENTER_X - x0) / size * 65535.0), 0, 65535).astype(np.uint16)
    qy = np.clip(np.round((full_y + CENTER_Y - y0) / size * 65535.0), 0, 65535).astype(np.uint16)

    return write_tin1(
        z=z, x=x, y=y, origin_x=x0, origin_y=y0, tile_size=size, z_min=z_min, z_max=z_max,
        qx=qx, qy=qy, zz=full_z.astype(np.float32), vflags=full_vflags,
        tri=full_tri.astype(np.uint16).reshape(-1), mat=full_mat, flags=1,
    )


def cdt(pts: np.ndarray, segs: np.ndarray, *, tile_id=None):
    """The only place `triangle` is imported -- 00-overview.md's licence swap
    point (see module docstring). Asserts Triangle inserted zero Steiner
    points given pre-noded input (option string 'p' only)."""
    import triangle as _triangle

    vertices = np.asarray(pts, dtype=np.float64)
    if len(vertices) < 3:
        return vertices, np.zeros((0, 3), dtype=np.int64)
    inp = {"vertices": vertices}
    segments = np.asarray(segs, dtype=np.int32) if len(segs) else np.zeros((0, 2), dtype=np.int32)
    if len(segments):
        inp["segments"] = segments
    out = _triangle.triangulate(inp, "p")
    out_verts = out["vertices"]
    if len(out_verts) != len(vertices):
        if len(segments):
            sxy = vertices[segments.ravel()]
            bbox = (sxy[:, 0].min(), sxy[:, 1].min(), sxy[:, 0].max(), sxy[:, 1].max())
        else:
            bbox = None
        extra = out_verts[len(vertices):]
        print(f"CDT STEINER ASSERT tile={tile_id} in={len(vertices)} out={len(out_verts)} "
              f"constraint_bbox={bbox} extra_vertices={extra.tolist()[:8]}", flush=True)
        for ev in extra[:4]:
            px, py = float(ev[0]), float(ev[1])
            for si, (ia, ib) in enumerate(segments):
                ax, ay = vertices[ia]; bx, by = vertices[ib]
                dxs, dys = bx - ax, by - ay
                L2 = max(dxs * dxs + dys * dys, 1e-12)
                t = max(0.0, min(1.0, ((px - ax) * dxs + (py - ay) * dys) / L2))
                qx_, qy_ = ax + t * dxs, ay + t * dys
                d = ((px - qx_) ** 2 + (py - qy_) ** 2) ** 0.5
                if d < 0.05:
                    print(f"  near seg {si}: ({ax:.4f},{ay:.4f})-({bx:.4f},{by:.4f}) "
                          f"idx=({ia},{ib}) dist={d:.6f} t={t:.4f}", flush=True)
        raise AssertionError(
            f"triangle inserted Steiner points for tile {tile_id}: "
            f"{len(vertices)} in, {len(out_verts)} out -- noding/dedupe bug, do not relax this assert")
    return out_verts, np.asarray(out.get("triangles", np.zeros((0, 3), dtype=np.int64)), dtype=np.int64)


# ---------------------------------------------------------------------------
# C3: footprints.bin (FPR1)
# ---------------------------------------------------------------------------

def build_footprints(gctx: GlobalContext) -> bytes:
    cells: dict[tuple[int, int], list[dict]] = {}

    def add_poly(poly, kind, cls, flags):
        if poly is None or poly.is_empty:
            return
        for part in _polys_of(poly):
            minx, miny, maxx, maxy = part.bounds
            kx0, kx1 = int(math.floor(minx / FPR_CELL_SIZE)), int(math.floor(maxx / FPR_CELL_SIZE))
            ky0, ky1 = int(math.floor(miny / FPR_CELL_SIZE)), int(math.floor(maxy / FPR_CELL_SIZE))
            for kx in range(kx0, kx1 + 1):
                for ky in range(ky0, ky1 + 1):
                    cell_box = box(kx * FPR_CELL_SIZE, ky * FPR_CELL_SIZE,
                                    (kx + 1) * FPR_CELL_SIZE, (ky + 1) * FPR_CELL_SIZE)
                    clipped = part.intersection(cell_box)
                    for cp in _polys_of(clipped):
                        if cp.is_empty or cp.exterior is None:
                            continue
                        pts = [(round(px, 2), round(py, 2)) for px, py in cp.exterior.coords]
                        cells.setdefault((kx, ky), []).append(
                            {"kind": kind, "cls": cls, "flags": flags, "pts": pts})

    for r in gctx.footprint_roads:
        flags = (1 if r["bridge"] else 0) | (2 if r["tunnel"] else 0)
        add_poly(r["poly"], 1, r["cls"], flags)
    for d in gctx.lakes:
        add_poly(d["poly"], 2, 0, 0)
    for d in gctx.river_polys:
        add_poly(d["poly"], 3, 0, 0)
    for s in gctx.streams:
        add_poly(s["water_poly"], 4, 0, 0)

    return write_fpr1(cells)


# ---------------------------------------------------------------------------
# Multiprocessing plumbing
# ---------------------------------------------------------------------------

_WORKER_STATE = {}


def _pool_init(level_ctxs, dem_path):
    _WORKER_STATE["level_ctxs"] = level_ctxs
    _WORKER_STATE["dem_sampler"] = build_dem_sampler(dem_path)


def _pool_build_tile(args):
    z, x, y = args
    lctx = _WORKER_STATE["level_ctxs"][z]
    dem_sampler = _WORKER_STATE["dem_sampler"]
    try:
        data = build_tile(z, x, y, lctx, dem_sampler)
        return (z, x, y, data, None)
    except Exception as e:  # noqa: BLE001 -- one bad tile must never kill a multi-hour build
        import traceback
        return (z, x, y, None, f"{e}\n{traceback.format_exc(limit=3)}")


# ---------------------------------------------------------------------------
# main()
# ---------------------------------------------------------------------------

def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--subset", choices=["byrkjedal"], default=None)
    ap.add_argument("--levels", type=int, nargs="+", default=None)
    ap.add_argument("--procs", type=int, default=1)
    ap.add_argument("--out", default="tin")
    ap.add_argument("--resume", action="store_true",
                    help="skip tiles whose output file already exists (continue an interrupted run; "
                         "existing files are still listed in meta.json)")
    args = ap.parse_args(argv)

    t_start = time.time()
    levels = args.levels or ([5, 6] if args.subset else list(range(7)))
    levels = sorted(levels)

    bbox_centred = None
    if args.subset == "byrkjedal":
        bbox_centred = load_subset_bbox_centred(ROOT / "byrkjedal.bin")
        print(f"subset bbox (centred): {bbox_centred}", flush=True)

    print("loading DEM ...", flush=True)
    t_dem = time.time()
    dem_sampler = build_dem_sampler(ROOT / "rogaland_10m.tif")
    print(f"  DEM loaded in {time.time() - t_dem:.1f}s", flush=True)

    gctx = build_global_context(
        osm_bin_path=ROOT / "osm.bin", osm_raw_path=ROOT / "osm_raw.json",
        water_json_path=ROOT / "water_features.json", dem_sampler=dem_sampler,
        bbox_centred=bbox_centred,
    )
    print(f"C0 complete in {Progress._fmt_secs(time.time() - t_start)} total", flush=True)

    print("building per-level feature contexts ...", flush=True)
    level_ctxs = {}
    for z in levels:
        t_lvl = time.time()
        level_ctxs[z] = build_level_context(gctx, z)
        print(f"  level {z}: {time.time() - t_lvl:.1f}s", flush=True)

    if bbox_centred is not None:
        bbox_abs = (bbox_centred[0] + CENTER_X, bbox_centred[1] + CENTER_Y,
                    bbox_centred[2] + CENTER_X, bbox_centred[3] + CENTER_Y)
    else:
        bbox_abs = DEM_BOUNDS_ABS

    out_dir = ROOT / args.out
    written = {z: [] for z in levels}

    tile_list = []
    n_resumed = 0
    for z in levels:
        for (x, y) in tiles_for_bbox(z, bbox_abs):
            if args.resume and (out_dir / str(z) / str(x) / f"{y}.bin").exists():
                written[z].append(f"{x}_{y}")
                n_resumed += 1
                continue
            tile_list.append((z, x, y))
    if args.resume:
        print(f"--resume: {n_resumed} existing tiles kept, {len(tile_list)} to build", flush=True)
    print(f"building {len(tile_list)} tiles across levels {levels} ...", flush=True)

    total_verts = total_tris = total_bytes = 0
    worst_verts = 0
    n_done = 0
    failed: list[tuple] = []

    global _ACTIVE_PROGRESS
    tile_prog = Progress("tiles", len(tile_list), "tiles")
    _ACTIVE_PROGRESS = tile_prog

    def _record(z, x, y, data, err):
        nonlocal total_verts, total_tris, total_bytes, worst_verts
        if err is not None:
            failed.append((z, x, y))
            plog(f"  ERROR tile ({z},{x},{y}) failed (build continues):\n    " + err.replace("\n", "\n    "))
        elif data is not None:
            tile_path = out_dir / str(z) / str(x)
            tile_path.mkdir(parents=True, exist_ok=True)
            (tile_path / f"{y}.bin").write_bytes(data)
            info = read_tin1(data)
            total_verts += info["nVerts"]
            total_tris += info["nTris"]
            total_bytes += len(data)
            worst_verts = max(worst_verts, info["nVerts"])
            written[z].append(f"{x}_{y}")
        tile_prog.step(detail=f"z{z} {x}_{y} | {total_bytes / 1024 / 1024:.1f} MB"
                              + (f" | {len(failed)} FAILED" if failed else ""))

    try:
        if args.procs <= 1:
            for (z, x, y) in tile_list:
                try:
                    data, err = build_tile(z, x, y, level_ctxs[z], dem_sampler), None
                except Exception as e:  # noqa: BLE001 -- one bad tile must never kill the run
                    import traceback
                    data, err = None, f"{e}\n{traceback.format_exc(limit=3)}"
                n_done += 1
                _record(z, x, y, data, err)
        else:
            print(f"  spawning {args.procs} workers (each loads its own DEM copy; first tiles may lag) ...",
                  flush=True)
            with multiprocessing.Pool(processes=args.procs, initializer=_pool_init,
                                       initargs=(level_ctxs, str(ROOT / "rogaland_10m.tif"))) as pool:
                for (z, x, y, data, err) in pool.imap_unordered(_pool_build_tile, tile_list, chunksize=1):
                    n_done += 1
                    _record(z, x, y, data, err)
    finally:
        _ACTIVE_PROGRESS = None
    tile_prog.done(f"{total_bytes / 1024 / 1024:.1f} MB, worst tile {worst_verts:,} verts"
                   + (f", {len(failed)} FAILED" if failed else ""))

    print("writing footprints.bin ...", flush=True)
    fpr_bytes = build_footprints(gctx)
    (ROOT / "footprints.bin").write_bytes(fpr_bytes)

    print("writing tin/meta.json ...", flush=True)
    out_dir.mkdir(parents=True, exist_ok=True)
    meta = {
        "crs": "EPSG:25833", "rootX": ROOT_X, "rootY": ROOT_Y, "rootSize": ROOT_SIZE, "maxZ": MAX_Z,
        "centerX": CENTER_X, "centerY": CENTER_Y,
        "tolerances": {str(z): tol_for_z(z) for z in range(7)},
        "tiles": {str(z): sorted(v) for z, v in written.items()},
    }
    (out_dir / "meta.json").write_text(json.dumps(meta, indent=2), encoding="utf-8")

    elapsed = time.time() - t_start
    n_written = sum(len(v) for v in written.values())
    print("=" * 60, flush=True)
    print(f"SUMMARY: {n_written} tiles written, {total_verts:,} verts, {total_tris:,} tris, "
          f"{total_bytes/1024/1024:.2f} MB tin/, footprints.bin {len(fpr_bytes)/1024/1024:.2f} MB, "
          f"worst tile {worst_verts:,} verts, wall time {elapsed:.1f}s", flush=True)
    if failed:
        print(f"FAILED TILES ({len(failed)}): {failed} -- meta.json excludes them; "
              f"fix and rerun with --resume to fill the gaps", flush=True)
    print("=" * 60, flush=True)
    if failed:
        sys.exit(1)


if __name__ == "__main__":
    main()
