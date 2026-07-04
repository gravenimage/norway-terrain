"""Unit tests for water_fetch.py's pure processing functions (no network)."""
from __future__ import annotations

import water_fetch as wf


# ---------------------------------------------------------------------------
# parse_width
# ---------------------------------------------------------------------------

def test_parse_width_plain_number():
    assert wf.parse_width("3") == 3.0


def test_parse_width_with_unit_suffix():
    assert wf.parse_width("3.5 m") == 3.5


def test_parse_width_unparseable():
    assert wf.parse_width("narrow") is None


def test_parse_width_none():
    assert wf.parse_width(None) is None


# ---------------------------------------------------------------------------
# close_ways_into_rings
# ---------------------------------------------------------------------------

def test_close_ways_into_rings_chains_two_open_ways():
    # Two open ways that share endpoints (within tolerance) and together
    # trace a closed square.
    way_a = [(0.0, 0.0), (100.0, 0.0), (100.0, 100.0)]
    way_b = [(100.0, 100.0), (0.0, 100.0), (0.01, 0.02)]  # closes back near (0,0)
    rings, n_dropped = wf.close_ways_into_rings([way_a, way_b])
    assert n_dropped == 0
    assert len(rings) == 1
    ring = rings[0]
    # first and last point of the assembled ring should coincide (closed)
    assert abs(ring[0][0] - ring[-1][0]) < 0.5
    assert abs(ring[0][1] - ring[-1][1]) < 0.5


def test_close_ways_into_rings_drops_unclosable_way():
    # A single open way whose ends are far apart -- cannot close.
    way = [(0.0, 0.0), (50.0, 0.0), (50.0, 50.0)]
    rings, n_dropped = wf.close_ways_into_rings([way])
    assert n_dropped == 1
    assert len(rings) == 0


# ---------------------------------------------------------------------------
# classify_polygon
# ---------------------------------------------------------------------------

def test_classify_polygon_plain_water_is_lake():
    assert wf.classify_polygon({"natural": "water"}) == "lake"


def test_classify_polygon_river_water_tag():
    assert wf.classify_polygon({"natural": "water", "water": "river"}) == "river"


def test_classify_polygon_fjord_is_dropped():
    assert wf.classify_polygon({"natural": "water", "water": "fjord"}) is None


def test_classify_polygon_tidal_is_dropped():
    assert wf.classify_polygon({"natural": "water", "tidal": "yes"}) is None


# ---------------------------------------------------------------------------
# process_elements
# ---------------------------------------------------------------------------

def _identity_project(lon, lat):
    # Test doubles the coordinates as already-metre-scale, centred values;
    # Overpass geometry points carry them under "lon"/"lat" keys.
    return (lon, lat)


def _way_geom(pts):
    return [{"lat": y, "lon": x} for x, y in pts]


def test_process_elements_synthetic():
    # 1) a plain lake polygon, 100x100 square, area 10000 m^2 -> kept, wkind lake
    lake_ring = [(0.0, 0.0), (100.0, 0.0), (100.0, 100.0), (0.0, 100.0), (0.0, 0.0)]
    lake_way = {
        "type": "way", "id": 1,
        "tags": {"natural": "water"},
        "geometry": _way_geom(lake_ring),
    }

    # 2) a river-tagged polygon, also large enough to keep, wkind river
    river_ring = [(1000.0, 0.0), (1100.0, 0.0), (1100.0, 100.0), (1000.0, 100.0), (1000.0, 0.0)]
    river_poly_way = {
        "type": "way", "id": 2,
        "tags": {"natural": "water", "water": "river"},
        "geometry": _way_geom(river_ring),
    }

    # 3) a fjord-tagged polygon -> dropped by classify_polygon
    fjord_ring = [(2000.0, 0.0), (2100.0, 0.0), (2100.0, 100.0), (2000.0, 100.0), (2000.0, 0.0)]
    fjord_way = {
        "type": "way", "id": 3,
        "tags": {"natural": "water", "water": "fjord"},
        "geometry": _way_geom(fjord_ring),
    }

    # 4) a tiny lake polygon (10x10 = 100 m^2 < 400 m^2 threshold) -> dropped
    tiny_ring = [(3000.0, 0.0), (3010.0, 0.0), (3010.0, 10.0), (3000.0, 10.0), (3000.0, 0.0)]
    tiny_way = {
        "type": "way", "id": 4,
        "tags": {"natural": "water"},
        "geometry": _way_geom(tiny_ring),
    }

    # 5) a short stream (150 m) -> dropped (below 200 m minimum)
    short_stream = {
        "type": "way", "id": 5,
        "tags": {"waterway": "stream", "name": "Kort"},
        "geometry": _way_geom([(0.0, 500.0), (150.0, 500.0)]),
    }

    # 6) a long stream (250 m) -> kept
    long_stream = {
        "type": "way", "id": 6,
        "tags": {"waterway": "stream", "name": "Lang", "width": "2.5 m"},
        "geometry": _way_geom([(0.0, 600.0), (250.0, 600.0)]),
    }

    # 7) a river line, short but rivers keep all lengths
    river_line = {
        "type": "way", "id": 7,
        "tags": {"waterway": "river", "name": "Elva"},
        "geometry": _way_geom([(0.0, 700.0), (50.0, 700.0)]),
    }

    elements = [
        lake_way, river_poly_way, fjord_way, tiny_way,
        short_stream, long_stream, river_line,
    ]

    result = wf.process_elements(elements, _identity_project)

    polys = result["polygons"]
    lines = result["lines"]

    # only lake + river polygon survive (fjord dropped, tiny dropped)
    assert len(polys) == 2
    by_id = {p["id"]: p for p in polys}
    assert by_id[1]["wkind"] == "lake"
    assert by_id[1]["area"] > 0  # normalized CCW outer -> positive area
    assert by_id[2]["wkind"] == "river"
    assert 3 not in by_id
    assert 4 not in by_id

    # only the long stream and the river line survive
    assert len(lines) == 2
    by_line_id = {l["id"]: l for l in lines}
    assert 5 not in by_line_id
    assert by_line_id[6]["kind"] == "stream"
    assert by_line_id[6]["width"] == 2.5
    assert by_line_id[7]["kind"] == "river"
