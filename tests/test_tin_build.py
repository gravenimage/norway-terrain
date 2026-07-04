"""Tests for tin_build.py (Package C, TIN tile builder).

Run via:
  uv run --with pytest --with numpy --with shapely --with scipy --with triangle \
      --with rasterio pytest tests/test_tin_build.py -q

`@pytest.mark.subset` tests are skipped unless `tin/` has already been built
(via `uv run ... python tin_build.py --subset byrkjedal --levels 5 6`).
"""
from __future__ import annotations

import json
import random
import struct
from pathlib import Path

import numpy as np
import pytest
import rasterio
from rasterio.transform import from_origin
from shapely.geometry import Polygon

import tin_build
import tin_geom

ROOT = Path(__file__).parent.parent


# ---------------------------------------------------------------------------
# tile_bounds_py
# ---------------------------------------------------------------------------

def test_tile_bounds_matches_js_formula():
    x0, y0, x1, y1, size = tin_build.tile_bounds_py(6, 26, 14)
    assert size == pytest.approx(4062.5)
    assert x0 == pytest.approx(625.0)
    assert x1 == pytest.approx(4687.5)
    assert y1 == pytest.approx(6643125.0)
    assert y0 == pytest.approx(6639062.5)


def test_tol_for_z_table():
    assert tin_build.tol_for_z(6) == pytest.approx(0.75)
    assert tin_build.tol_for_z(5) == pytest.approx(1.5)
    assert tin_build.tol_for_z(4) == pytest.approx(3.0)
    assert tin_build.tol_for_z(3) == pytest.approx(6.0)
    assert tin_build.tol_for_z(0) == pytest.approx(48.0)


# ---------------------------------------------------------------------------
# OSM2 polyline reassembly
# ---------------------------------------------------------------------------

def test_reassemble_pairs_two_ways():
    way1 = [(0.0, 0.0), (10.0, 0.0), (20.0, 0.0)]
    way2 = [(100.0, 100.0), (110.0, 100.0)]

    def pairs_of(way):
        return [(way[i], way[i + 1]) for i in range(len(way) - 1)]

    verts = []
    for a, b in pairs_of(way1) + pairs_of(way2):
        verts.append([a[0], a[1], 0.0])
        verts.append([b[0], b[1], 0.0])
    verts = np.asarray(verts, dtype=np.float32)

    ways = tin_build.reassemble_pairs(verts)
    assert len(ways) == 2
    assert len(ways[0]) == 3
    assert len(ways[1]) == 2
    np.testing.assert_allclose(ways[0], way1, atol=1e-4)
    np.testing.assert_allclose(ways[1], way2, atol=1e-4)


def test_reassemble_pairs_three_ways_no_false_join():
    # three single-segment ways whose starts happen to differ from prior ends
    verts = np.asarray([
        [0, 0, 0], [10, 0, 0],
        [50, 50, 0], [60, 50, 0],
        [-20, -20, 0], [-30, -20, 0],
    ], dtype=np.float32)
    ways = tin_build.reassemble_pairs(verts)
    assert len(ways) == 3
    assert all(len(w) == 2 for w in ways)


# ---------------------------------------------------------------------------
# Restricted quadtree
# ---------------------------------------------------------------------------

def test_quadtree_planar_dem_yields_only_8x8_corners():
    def planar(x, y):
        x = np.asarray(x, dtype=np.float64)
        y = np.asarray(y, dtype=np.float64)
        return 100.0 + 0.01 * x + 0.02 * y

    bbox = (0.0, 0.0, 800.0, 800.0)
    pts = tin_build.restricted_quadtree(bbox, planar, tol=0.75, cell0=100.0, min_cell=20.0)
    # 8x8 leaf grid -> 9x9 = 81 unique corner points, no refinement needed
    # (bilinear reconstructs an exactly-linear field with zero error).
    assert len(pts) == 81


def test_quadtree_curved_dem_refines_beyond_corners():
    def curved(x, y):
        x = np.asarray(x, dtype=np.float64)
        y = np.asarray(y, dtype=np.float64)
        return 0.002 * x * x

    bbox = (0.0, 0.0, 800.0, 800.0)
    pts_planar_tol = tin_build.restricted_quadtree(bbox, curved, tol=0.75, cell0=100.0, min_cell=20.0)
    # curvature forces splits beyond the base 81 corners
    assert len(pts_planar_tol) > 81


# ---------------------------------------------------------------------------
# Border lattice: crack-free guarantee
# ---------------------------------------------------------------------------

def test_border_lattice_shared_edge_bit_identical():
    z = 6
    # tile A and its east neighbour B share a vertical edge
    grid_a = tin_build._border_grid(z, 10, 10)
    grid_b = tin_build._border_grid(z, 11, 10)
    shared_gx = 11 * 64
    shared_keys = [(shared_gx, gy) for gy in range(10 * 64, 10 * 64 + 65)]
    for k in shared_keys:
        assert k in grid_a and k in grid_b
        ax, ay = grid_a[k]
        bx, by = grid_b[k]
        assert ax == bx  # bit-identical float64, not just approx
        assert ay == by

    def dem(x, y):
        x = np.asarray(x, dtype=np.float64)
        y = np.asarray(y, dtype=np.float64)
        return 50.0 + 0.001 * x - 0.003 * y

    for k in shared_keys:
        ax, ay = grid_a[k]
        bx, by = grid_b[k]
        za = dem(np.array([ax]), np.array([ay]))[0]
        zb = dem(np.array([bx]), np.array([by]))[0]
        assert za == zb


def test_border_lattice_ring_is_closed_and_ordered():
    ring = tin_build.border_lattice_ring(6, 5, 5)
    assert len(ring) == 256
    x0, y0, x1, y1, size = tin_build.tile_bounds_py(6, 5, 5)
    for px, py in ring:
        on_edge = (abs(px - x0) < 1e-6 or abs(px - x1) < 1e-6
                   or abs(py - y0) < 1e-6 or abs(py - y1) < 1e-6)
        assert on_edge


# ---------------------------------------------------------------------------
# TIN1 round trip: synthetic tile with one road crossing + one lake
# ---------------------------------------------------------------------------

def _make_synthetic_level_context(z, x, y, road_z=55.0, lake_level=40.0):
    x0, y0, x1, y1, size = tin_build.tile_bounds_py(z, x, y)
    cx0, cy0 = x0 - tin_build.CENTER_X, y0 - tin_build.CENTER_Y
    cx1, cy1 = x1 - tin_build.CENTER_X, y1 - tin_build.CENTER_Y
    mid_x = (cx0 + cx1) / 2.0

    # a road running most of the tile's height, cls 0 (motorway, half-width 6.5*1.1=7.15).
    # Kept clear of the tile border on purpose: border-lattice vertices always keep pure
    # DEM z (00-overview.md's crack-free guarantee), even where they'd otherwise fall
    # inside a corridor polygon, so a road that exits through the border is *not*
    # perfectly flat exactly at that seam -- an accepted, documented tradeoff, not
    # something this flatness test should exercise.
    way_pts = np.array([[mid_x, cy0 + 60.0], [mid_x, cy1 - 60.0]], dtype=np.float64)
    z_road = np.full(2, road_z, dtype=np.float64)
    info = tin_geom.road_corridor(way_pts, z_road, cls=0)
    corridor_poly = info["poly"]

    # a lake well clear of the road, in the tile's other quadrant
    lake_cx = cx0 + (cx1 - cx0) * 0.75
    lake_cy = cy0 + (cy1 - cy0) * 0.75
    half = min(cx1 - cx0, cy1 - cy0) * 0.08
    lake_poly = Polygon([
        (lake_cx - half, lake_cy - half), (lake_cx + half, lake_cy - half),
        (lake_cx + half, lake_cy + half), (lake_cx - half, lake_cy + half),
    ])

    road_profile = tin_geom.ProfileField([info["stations"]])
    water_profile = tin_geom.ProfileField([])

    geoms = [corridor_poly, lake_poly]
    records = [("corridor", 0), ("lake", None)]
    import shapely
    tree = shapely.STRtree(geoms)

    lctx = tin_build.LevelContext(
        z=z, roads_on=True, corridors_by_class={0: [corridor_poly], 1: [], 2: [], 3: [], 4: []},
        road_banks=[], lakes=[{"poly": lake_poly, "level": lake_level}], river_polys=[], streams=[],
        material_tree=tree, material_records=records, road_profile=road_profile, water_profile=water_profile,
    )
    return lctx


def test_tin1_round_trip_flat_road_and_lake():
    z, x, y = 6, 40, 40
    lctx = _make_synthetic_level_context(z, x, y)

    def dem_sampler(px, py):
        px = np.asarray(px, dtype=np.float64)
        py = np.asarray(py, dtype=np.float64)
        return np.full(px.shape, 50.0)

    data = tin_build.build_tile(z, x, y, lctx, dem_sampler)
    assert data is not None

    info = tin_build.read_tin1(data)
    assert info["version"] == 1
    assert info["z"] == z and info["x"] == x and info["y"] == y
    assert info["nVerts"] > 0
    assert info["nTris"] > 0
    assert len(info["qx"]) == info["nVerts"]
    assert len(info["tri"]) == info["nTris"]

    mat_hist = set(np.unique(info["mat"]).tolist())
    assert 0 in mat_hist  # terrain
    assert 1 in mat_hist  # ROAD_MOTORWAY (cls 0 + 1)
    assert 7 in mat_hist  # WATER_LAKE
    assert 6 not in mat_hist or True  # bank not exercised in this synthetic tile (no banks supplied)

    # reconstruct absolute -> centred vertex coordinates
    vx_abs = info["originX"] + info["qx"].astype(np.float64) / 65535.0 * info["tileSize"]
    vy_abs = info["originY"] + info["qy"].astype(np.float64) / 65535.0 * info["tileSize"]
    vx = vx_abs - tin_build.CENTER_X
    vy = vy_abs - tin_build.CENTER_Y
    z_arr = info["z_arr"]
    vflags = info["vflags"]

    tri = info["tri"]
    mat = info["mat"]

    # flatness: all corridor-material (mat==1) triangle vertices share the same z
    corridor_tri_mask = mat == 1
    corridor_vert_idx = np.unique(tri[corridor_tri_mask].ravel())
    assert len(corridor_vert_idx) > 0
    corridor_zs = z_arr[corridor_vert_idx]
    assert corridor_zs.max() - corridor_zs.min() < 0.05

    # lake verts exactly at level
    lake_tri_mask = mat == 7
    lake_vert_idx = np.unique(tri[lake_tri_mask].ravel())
    assert len(lake_vert_idx) > 0
    lake_zs = z_arr[lake_vert_idx]
    np.testing.assert_allclose(lake_zs, 40.0, atol=1e-3)

    # winding: every non-skirt triangle CCW in the (x,y) plane
    non_skirt = mat != 255
    p0 = np.column_stack([vx, vy])[tri[non_skirt, 0]]
    p1 = np.column_stack([vx, vy])[tri[non_skirt, 1]]
    p2 = np.column_stack([vx, vy])[tri[non_skirt, 2]]
    signed = (p1[:, 0] - p0[:, 0]) * (p2[:, 1] - p0[:, 1]) - (p1[:, 1] - p0[:, 1]) * (p2[:, 0] - p0[:, 0])
    assert np.all(signed >= -1e-6)

    # skirts present (flags bit0) and skirt vertices flagged bit2
    assert info["flags"] & 1
    assert np.any((vflags & 4) != 0)


# ---------------------------------------------------------------------------
# FPR1 round trip
# ---------------------------------------------------------------------------

def test_fpr1_round_trip():
    road_pts = [(0.0, 0.0), (10.0, 0.0), (10.0, 5.0), (0.0, 5.0), (0.0, 0.0)]
    lake_pts = [(100.0, 100.0), (120.0, 100.0), (120.0, 120.0), (100.0, 120.0)]
    cells = {
        (0, 0): [
            {"kind": 1, "cls": 2, "flags": 1, "pts": road_pts},
            {"kind": 2, "cls": 0, "flags": 0, "pts": lake_pts},
        ],
    }
    data = tin_build.write_fpr1(cells)
    out = tin_build.read_fpr1(data)
    assert out["version"] == 1
    assert out["centerX"] == tin_build.CENTER_X
    assert out["centerY"] == tin_build.CENTER_Y
    assert out["cellSize"] == pytest.approx(4000.0)
    assert (0, 0) in out["cells"]
    polys = out["cells"][(0, 0)]
    assert len(polys) == 2
    road = next(p for p in polys if p["kind"] == 1)
    lake = next(p for p in polys if p["kind"] == 2)
    assert road["cls"] == 2
    assert road["flags"] == 1
    # ring closure: input had a duplicate closing point, dropped on write
    assert len(road["pts"]) == 4
    np.testing.assert_allclose(road["pts"], road_pts[:-1], atol=1e-2)
    assert len(lake["pts"]) == 4
    np.testing.assert_allclose(lake["pts"], lake_pts, atol=1e-2)


# ---------------------------------------------------------------------------
# Determinism: build_tile invoked directly vs. through a multiprocessing.Pool
# worker (simulating --procs 1 vs --procs N) must be byte-identical.
# ---------------------------------------------------------------------------

@pytest.fixture()
def synthetic_tif(tmp_path):
    """A tiny geotiff aligned to the real DEM's grid (10 m pixels, same
    origin) covering one z6 tile with margin, so build_dem_sampler() exercises
    the real rasterio code path deterministically."""
    z, x, y = 6, 40, 40
    x0, y0, x1, y1, _ = tin_build.tile_bounds_py(z, x, y)
    pad = 300.0
    left, top = x0 - pad, y1 + pad
    width_m = (x1 - x0) + 2 * pad
    height_m = (y1 - y0) + 2 * pad
    res = 10.0
    w = int(width_m / res) + 1
    h = int(height_m / res) + 1
    tf = from_origin(left, top, res, res)
    rows, cols = np.meshgrid(np.arange(h), np.arange(w), indexing="ij")
    xs = left + cols * res
    ys = top - rows * res
    band = (100.0 + 0.0005 * (xs - x0) ** 2 + 0.001 * (ys - y0)).astype(np.float32)

    path = tmp_path / "synthetic.tif"
    with rasterio.open(path, "w", driver="GTiff", height=h, width=w, count=1,
                        dtype="float32", crs="EPSG:25833", transform=tf, nodata=-9999.0) as dst:
        dst.write(band, 1)
    return path


def test_determinism_direct_call_vs_pool_worker(synthetic_tif):
    z, x, y = 6, 40, 40
    import shapely
    lctx = tin_build.LevelContext(
        z=z, roads_on=False, corridors_by_class={c: [] for c in range(5)}, road_banks=[],
        lakes=[], river_polys=[], streams=[], material_tree=shapely.STRtree([]), material_records=[],
        road_profile=tin_geom.ProfileField([]), water_profile=tin_geom.ProfileField([]),
    )
    dem_sampler = tin_build.build_dem_sampler(synthetic_tif)
    direct = tin_build.build_tile(z, x, y, lctx, dem_sampler)
    assert direct is not None

    import multiprocessing
    ctx = multiprocessing.get_context("spawn")
    with ctx.Pool(processes=2, initializer=tin_build._pool_init,
                  initargs=({z: lctx}, str(synthetic_tif))) as pool:
        [(rz, rx, ry, pooled)] = pool.map(tin_build._pool_build_tile, [(z, x, y)])
    assert (rz, rx, ry) == (z, x, y)
    assert pooled is not None
    assert pooled == direct


# ---------------------------------------------------------------------------
# Subset spot checks (require a built tin/ from `--subset byrkjedal --levels 5 6`)
# ---------------------------------------------------------------------------

@pytest.mark.subset
def test_byrkjedal_subset_spot_checks():
    tin_dir = ROOT / "tin"
    if not (tin_dir / "meta.json").exists():
        pytest.skip("tin/ not built (no meta.json); run tin_build.py --subset byrkjedal first")
    meta = json.loads((tin_dir / "meta.json").read_text(encoding="utf-8"))

    data = (ROOT / "byrkjedal.bin").read_bytes()
    off = 4
    n_pts, _idx_from, _idx_to = struct.unpack_from("<III", data, off); off += 12
    center_x, center_y = struct.unpack_from("<dd", data, off); off += 16
    floats = np.frombuffer(data, dtype="<f4", count=n_pts * 4, offset=off).reshape(n_pts, 4)
    assert center_x == tin_build.CENTER_X and center_y == tin_build.CENTER_Y

    rng = random.Random(42)
    sample_idxs = rng.sample(range(n_pts), 5)

    z = 6
    size = tin_build.ROOT_SIZE / (2 ** z)
    checked = 0
    for i in sample_idxs:
        sx, sy = float(floats[i, 0]), float(floats[i, 1])
        abs_x, abs_y = sx + tin_build.CENTER_X, sy + tin_build.CENTER_Y
        tx = int((abs_x - tin_build.ROOT_X) // size)
        ty = int((tin_build.ROOT_Y + tin_build.ROOT_SIZE - abs_y) // size)
        key = f"{tx}_{ty}"
        if key not in meta["tiles"].get(str(z), []):
            continue  # station outside the built tile set (subset-pad edge)
        checked += 1
        tile_bytes = (tin_dir / str(z) / str(tx) / f"{ty}.bin").read_bytes()
        info = tin_build.read_tin1(tile_bytes)
        vx = info["originX"] + info["qx"].astype(np.float64) / 65535.0 * info["tileSize"] - tin_build.CENTER_X
        vy = info["originY"] + info["qy"].astype(np.float64) / 65535.0 * info["tileSize"] - tin_build.CENTER_Y
        tri, mat = info["tri"], info["mat"]

        cxs = (vx[tri[:, 0]] + vx[tri[:, 1]] + vx[tri[:, 2]]) / 3.0
        cys = (vy[tri[:, 0]] + vy[tri[:, 1]] + vy[tri[:, 2]]) / 3.0
        d_tri = np.hypot(cxs - sx, cys - sy)
        road_mask = (mat >= 1) & (mat <= 5)
        assert np.any(d_tri[road_mask] <= 8.0), f"station {i}: no road-material triangle within 8 m"

        # Only vertices of road-material triangles: corridor verts by
        # construction. A plain constraint-flag radius mask also catches
        # bank-toe / stream-edge verts (DEM z or carved z) near culverts,
        # which are legitimately off the road plane.
        road_vert_idx = np.unique(tri[road_mask].ravel())
        road_vert_mask = np.zeros(len(vx), dtype=bool)
        road_vert_mask[road_vert_idx] = True
        d_vert = np.hypot(vx - sx, vy - sy)
        near = road_vert_mask & (d_vert <= 7.15)
        if near.sum() >= 5:
            # Flat-across means zero CROSS-slope. The longitudinal profile is
            # allowed to have both grade (up to 10%) and vertical curvature
            # (crest/sag transitions), and a 7.15 m radius spans ~14 m along
            # the road -- so detrend z with a QUADRATIC in the along-road
            # offset before asserting the residual spread. Cross-tilt is
            # orthogonal to `along` and cannot be absorbed by the fit.
            j0, j1 = max(i - 1, 0), min(i + 1, n_pts - 1)
            tx_, ty_ = float(floats[j1, 0] - floats[j0, 0]), float(floats[j1, 1] - floats[j0, 1])
            tlen = max((tx_ * tx_ + ty_ * ty_) ** 0.5, 1e-9)
            tx_, ty_ = tx_ / tlen, ty_ / tlen
            along = (vx[near] - sx) * tx_ + (vy[near] - sy) * ty_
            zs = info["z_arr"][near].astype(np.float64)
            coef = np.polyfit(along, zs, 2)
            resid = zs - np.polyval(coef, along)
            spread = float(resid.max() - resid.min())
            assert spread < 0.05, f"station {i}: cross-slope residual spread {spread:.3f} m"
    assert checked > 0, "no sampled Fv450 stations fell inside the built tile set"
