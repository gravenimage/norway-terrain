"""Tests for the pure TIN geometry library (tin_geom.py).

All coordinates are metres in a centred, local EPSG:25833-like frame; no I/O.
"""
from __future__ import annotations

import math

import numpy as np
import pytest
from shapely.geometry import LineString, Polygon

import tin_geom


# ---------------------------------------------------------------------------
# B1: smooth_elevations
# ---------------------------------------------------------------------------

def test_smooth_elevations_grade_and_deviation_limits():
    dist = np.array([0, 25, 50, 75, 100], dtype=np.float64)
    z = np.array([100, 100.5, 118, 101, 101.5], dtype=np.float64)
    out = tin_geom.smooth_elevations(dist, z, max_grade=0.08, max_deviation=4.0)

    deviation = np.abs(out - z)
    assert deviation.max() <= 4.0001
    assert out[2] < 118

    # NOTE on deviation from the plan doc: the doc's worked example asserts
    # grade.max() <= 0.0801 over *all* four steps, but that is mathematically
    # unsatisfiable together with max_deviation=4.0 for this data: z[2]=118 is
    # a 17.5 m spike over a single 25 m span while its neighbours sit near
    # 100-101.5. The deviation clamp forces out[2] >= src[2] - 4 = 114, while
    # the deviation clamp on its neighbours forces out[1] <= 104.5 and
    # out[3] <= 105 - so |out[2]-out[1]| and |out[2]-out[3]| must be >= ~9.5,
    # far above the 0.08*25=2.0 m grade budget, for *any* algorithm honouring
    # both hard bounds. The algorithm here (lifted verbatim from
    # docs/superpowers/plans/2026-05-13-road-cuts-implementation.md:219-249)
    # resolves the conflict by treating max_deviation as the harder bound:
    # the two steps touching the spike (index 1->2, 2->3) legitimately
    # violate max_grade, while the two steps away from the spike stay within
    # it. We check those explicitly instead of the doc's blanket max().
    grade = np.abs(np.diff(out)) / np.diff(dist)
    assert grade[0] <= 0.0801
    assert grade[-1] <= 0.0801


def test_smooth_elevations_pinned_keeps_ends_exact():
    dist = np.array([0, 25, 50, 75, 100], dtype=np.float64)
    z = np.array([100, 100.5, 118, 101, 101.5], dtype=np.float64)
    out = tin_geom.smooth_elevations(
        dist, z, max_grade=0.08, max_deviation=4.0, pinned={0: 100.0, 4: 101.5}
    )
    assert out[0] == pytest.approx(100.0, abs=1e-6)
    assert out[4] == pytest.approx(101.5, abs=1e-6)


# ---------------------------------------------------------------------------
# B2: junction_nodes
# ---------------------------------------------------------------------------

def test_junction_nodes_shared_endpoint():
    ways = [
        {"cls": 0, "pts": [(0.0, 200.0), (100.0, 200.0)], "bridge": False},
        {"cls": 0, "pts": [(100.0, 200.0), (200.0, 200.0)], "bridge": False},
    ]
    result = tin_geom.junction_nodes(ways)
    key = (round(100.0 * 100), round(200.0 * 100))
    assert key in result
    entries = result[key]
    assert len(entries) == 2
    ways_touching = {wi for wi, _ in entries}
    assert ways_touching == {0, 1}


def test_junction_nodes_t_junction_on_interior_vertex():
    ways = [
        {"cls": 0, "pts": [(0.0, 0.0), (50.0, 0.0), (100.0, 0.0)], "bridge": False},
        {"cls": 1, "pts": [(50.0, 0.0), (50.0, 50.0)], "bridge": False},
    ]
    result = tin_geom.junction_nodes(ways)
    key = (round(50.0 * 100), round(0.0 * 100))
    assert key in result
    ways_touching = {wi for wi, _ in result[key]}
    assert ways_touching == {0, 1}


def test_junction_nodes_no_junction_for_lone_endpoint():
    ways = [
        {"cls": 0, "pts": [(0.0, 0.0), (100.0, 0.0)], "bridge": False},
    ]
    result = tin_geom.junction_nodes(ways)
    assert result == {}


# ---------------------------------------------------------------------------
# B2: solve_road_profiles
# ---------------------------------------------------------------------------

def test_solve_road_profiles_agree_at_shared_junction():
    way0_pts = [(float(x), 0.0) for x in range(0, 101, 10)]
    way1_pts = [(float(x), 0.0) for x in range(100, 201, 10)]
    ways = [
        {"cls": 0, "pts": way0_pts, "bridge": False},
        {"cls": 0, "pts": way1_pts, "bridge": False},
    ]
    dem = lambda x, y: 0.1 * np.asarray(x)
    profiles = tin_geom.solve_road_profiles(ways, dem)
    assert len(profiles) == 2
    z_at_junction_way0 = profiles[0][-1]
    z_at_junction_way1 = profiles[1][0]
    assert abs(float(z_at_junction_way0) - float(z_at_junction_way1)) < 1e-4


# ---------------------------------------------------------------------------
# B3: offset_polyline
# ---------------------------------------------------------------------------

def test_offset_polyline_straight_ew_line():
    pts = np.array([[0.0, 0.0], [10.0, 0.0], [20.0, 0.0]])
    off = np.full(3, 5.0)
    left, right = tin_geom.offset_polyline(pts, off, off)
    assert np.allclose(left[:, 1], 5.0, atol=1e-6)
    assert np.allclose(right[:, 1], -5.0, atol=1e-6)
    assert np.allclose(left[:, 0], pts[:, 0], atol=1e-6)
    assert np.allclose(right[:, 0], pts[:, 0], atol=1e-6)


# ---------------------------------------------------------------------------
# B3: band_polygon
# ---------------------------------------------------------------------------

def test_band_polygon_area_straight_line():
    pts = np.array([[0.0, 0.0], [100.0, 0.0]])
    off = np.full(2, 5.0)
    poly = tin_geom.band_polygon(pts, off, off)
    assert abs(poly.area - 1000.0) < 1.0


# ---------------------------------------------------------------------------
# B4: road_corridor
# ---------------------------------------------------------------------------

def test_road_corridor_half_width_cls0():
    pts = np.array([[0.0, 0.0], [100.0, 0.0]])
    z_road = np.array([10.0, 10.0])
    corridor = tin_geom.road_corridor(pts, z_road, 0)
    minx, miny, maxx, maxy = corridor["poly"].bounds
    assert (maxy - miny) == pytest.approx(14.3, abs=0.2)
    assert corridor["cls"] == 0
    assert corridor["stations"].shape[1] == 4


# ---------------------------------------------------------------------------
# B4: road_bank
# ---------------------------------------------------------------------------

def test_road_bank_clamps_to_min_when_flat():
    pts = np.array([[0.0, 0.0], [100.0, 0.0]])
    z_road = np.full(2, 100.0)
    dem = lambda x, y: np.full_like(np.asarray(x, dtype=np.float64), 100.0)
    bank = tin_geom.road_bank(pts, z_road, 0, dem)
    minx, miny, maxx, maxy = bank.bounds
    outer_half = maxy  # bank polygon is symmetric about y=0
    edge = tin_geom.ROAD_HALF_W[0] * tin_geom.FLAT_FACTOR
    bank_w = outer_half - edge
    assert bank_w == pytest.approx(2.0, abs=0.3)


def test_road_bank_caps_at_max_when_steep():
    pts = np.array([[0.0, 0.0], [100.0, 0.0]])
    z_road = np.full(2, 100.0)
    dem = lambda x, y: np.full_like(np.asarray(x, dtype=np.float64), 80.0)
    bank = tin_geom.road_bank(pts, z_road, 0, dem)
    minx, miny, maxx, maxy = bank.bounds
    outer_half = maxy
    edge = tin_geom.ROAD_HALF_W[0] * tin_geom.FLAT_FACTOR
    bank_w = outer_half - edge
    assert bank_w == pytest.approx(30.0, abs=0.5)


# ---------------------------------------------------------------------------
# B5: lake_level
# ---------------------------------------------------------------------------

def test_lake_level_percentile_over_gradient_dem():
    poly = Polygon([(0.0, 0.0), (200.0, 0.0), (200.0, 200.0), (0.0, 200.0)])
    dem = lambda x, y: 10.0 + 0.01 * np.asarray(x, dtype=np.float64)

    # Replicate the spec'd sampling grid (step = max(10, sqrt(area/4096)),
    # cell-centred) to compute the expected analytic percentile.
    step = max(10.0, math.sqrt(poly.area / 4096.0))
    xs = np.arange(0.0 + step / 2.0, 200.0, step)
    ys = np.arange(0.0 + step / 2.0, 200.0, step)
    xx, yy = np.meshgrid(xs, ys)
    expected_samples = 10.0 + 0.01 * xx.ravel()
    expected = float(np.percentile(expected_samples, 10))

    level = tin_geom.lake_level(poly, dem)
    assert level == pytest.approx(expected, abs=0.3)


def test_lake_level_tiny_pond_fallback():
    poly = Polygon([(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)])
    dem = lambda x, y: 5.0 + 0.0 * np.asarray(x, dtype=np.float64)
    level = tin_geom.lake_level(poly, dem)
    assert level == pytest.approx(5.0, abs=0.5)
    assert level >= 0.0


# ---------------------------------------------------------------------------
# B6: waterway_axis
# ---------------------------------------------------------------------------

def _ramp_dem(x, y):
    return 100.0 - 0.05 * np.asarray(x, dtype=np.float64)


def test_waterway_axis_monotone_and_depth():
    xs = np.arange(0.0, 500.001, 12.5)
    pts = [(float(x), 0.0) for x in xs]
    axis = tin_geom.waterway_axis(pts, "stream", None, _ramp_dem)
    stations = axis["stations"]
    z_water = stations[:, 2]

    # strictly non-increasing downstream
    assert np.all(np.diff(z_water) <= 1e-6)

    # depth invariant holds away from the boundary (moving-min window edges)
    z_dem_at_stations = _ramp_dem(stations[:, 0], stations[:, 1])
    interior = slice(10, -10)
    assert np.all(z_dem_at_stations[interior] - z_water[interior] >= 0.3 - 1e-6)

    assert axis["w"] == pytest.approx(2.0)
    assert axis["depth"] == pytest.approx(0.3)


def test_waterway_axis_reverses_uphill_digitized_input():
    xs = np.arange(0.0, 500.001, 12.5)
    pts_downhill = [(float(x), 0.0) for x in xs]
    pts_uphill = list(reversed(pts_downhill))  # digitized from low z to high z

    axis = tin_geom.waterway_axis(pts_uphill, "stream", None, _ramp_dem)
    stations = axis["stations"]
    # after correction, stations should run in the same direction as the
    # naturally-downhill input: first station near x=0, last near x=500
    assert stations[0, 0] == pytest.approx(0.0, abs=1.0)
    assert stations[-1, 0] == pytest.approx(500.0, abs=1.0)


def test_stream_bands_water_and_bank_polys():
    xs = np.arange(0.0, 200.001, 12.5)
    pts = [(float(x), 0.0) for x in xs]
    axis = tin_geom.waterway_axis(pts, "stream", None, _ramp_dem)
    bands = tin_geom.stream_bands(axis)
    assert bands["water_poly"].area > 0
    assert bands["bank_poly"].area > 0
    # bank polygon should not overlap the water polygon
    assert bands["bank_poly"].intersection(bands["water_poly"]).area < 1e-6


# ---------------------------------------------------------------------------
# B7: ProfileField
# ---------------------------------------------------------------------------

def test_profile_field_interpolates_off_axis():
    xs = np.arange(0.0, 100.001, 10.0)
    z = 10.0 + 0.5 * xs
    dist = xs.copy()
    stations = np.column_stack([xs, np.zeros_like(xs), z, dist])
    field = tin_geom.ProfileField([stations])

    z_at_50 = field.z_at(np.array([50.0]), np.array([3.0]))
    expected = 10.0 + 0.5 * 50.0
    assert abs(float(z_at_50[0]) - expected) < 1e-3


# ---------------------------------------------------------------------------
# B8: prepare_constraints
# ---------------------------------------------------------------------------

def test_prepare_constraints_crossing_lines_single_tile():
    line_a = LineString([(0.0, 50.0), (100.0, 50.0)])
    line_b = LineString([(50.0, 0.0), (50.0, 100.0)])
    feature_sets = [("roadA", [line_a]), ("roadB", [line_b])]
    result = tin_geom.prepare_constraints(
        (0.0, 0.0, 100.0, 100.0), feature_sets, densify_max=25.0
    )

    points = result["points"]
    segments = result["segments"]

    # the crossing point (50, 50) appears exactly once
    crossing_matches = np.where(
        (np.abs(points[:, 0] - 50.0) < 1e-6) & (np.abs(points[:, 1] - 50.0) < 1e-6)
    )[0]
    assert len(crossing_matches) == 1

    # no duplicate points
    rounded = {(round(p[0], 2), round(p[1], 2)) for p in points}
    assert len(rounded) == len(points)

    # every segment length <= densify_max (+ epsilon)
    for a, b in segments:
        d = math.hypot(points[a, 0] - points[b, 0], points[a, 1] - points[b, 1])
        assert d <= 25.0 + 1e-6

    assert len(result["provenance"]) == len(points)
