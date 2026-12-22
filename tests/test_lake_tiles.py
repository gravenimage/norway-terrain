"""Small isolated terrain tests, independent of local OSM/DEM downloads."""
import struct
import warnings

import numpy as np
import pytest
import rasterio
import shapely as sh

pytest.importorskip('triangle')
from lake_tiles import Water, WATER, overview, levels
import road_tiles


def slope(pts):
    return 60 + .05 * pts[:, 0] + .1 * pts[:, 1]


def build(water, base, ways=()):
    seg = road_tiles.sections(ways, slope) if ways else np.empty((0, 2, 9))
    data = road_tiles.build_tile(seg, base, slope, water=water.tile(base, road_tiles.SIZE))
    _, n, m = struct.unpack_from('<4sII', data)
    xyz = np.frombuffer(data, dtype='<f4', count=3*n, offset=12).reshape(-1, 3).astype(float)
    xyz[:, :2] += base
    tri = np.frombuffer(data, dtype='<u4', count=3*m, offset=12+12*n).reshape(-1, 3)
    mat = np.frombuffer(data, dtype='u1', offset=12+12*n+12*m)
    return xyz[tri], mat


def test_grazing_vertex_does_not_erase_neighbouring_shoreline():
    # At x=-20 (the clip margin) a point touches the box beyond the bay.
    poly = sh.Polygon([(-60,50), (100,50), (100,80), (-40,80),
                       (-40,100), (-20,140), (-60,145)])
    water = Water([poly], [45.])
    faces, mat = build(water, np.zeros(2))
    outline = sh.union_all(sh.polygons(faces[mat == WATER, :, :2]))
    assert outline.symmetric_difference(sh.box(0,50,100,80)).area < .01


def test_island_and_lake_crossing_a_seam():
    poly = sh.box(-180, 65, 205, 260).difference(sh.box(-30, 105, 42, 175))
    def elevation(xy):
        return np.where(sh.contains_xy(poly, *xy.T), 45., 200.)
    h = levels(np.array([poly]), elevation)
    assert h[0] == 45
    water = Water([poly], h)
    for x in [-road_tiles.SIZE, 0.]:
        faces, mat = build(water, np.array([x, 0]))
        lake = faces[mat == WATER]
        np.testing.assert_allclose(lake[:, :, 2], 45.)
        outline = sh.union_all(sh.polygons(lake[:, :, :2]))
        expected = poly.intersection(sh.box(x, 0, x+road_tiles.SIZE, road_tiles.SIZE))
        assert outline.symmetric_difference(expected).area < .1
        assert not sh.contains_xy(outline, 0, 135)
        land = faces[mat == 0].reshape(-1, 3)
        bank = sh.dwithin(sh.points(land[:, :2]), poly.boundary, .001)
        assert np.any(bank)
        np.testing.assert_allclose(land[bank, 2], 45.)


@pytest.mark.parametrize('bridge', [False, True])
def test_water_respects_road_elevations(bridge):
    water = Water([sh.box(120, 65, 155, 200)], [45.])
    x = np.arange(100., 190., 8.)
    road = dict(pts=np.column_stack([x, np.full_like(x, 100)]), cls=1, bridge=bridge)
    faces, mat = build(water, np.zeros(2), [road])
    pavement = faces[mat == (7 if bridge else 2)]
    assert len(pavement)
    assert pavement[:, :, 2].min() > 70
    lake = faces[mat == WATER]
    np.testing.assert_allclose(lake[:, :, 2], 45.)
    footprint = sh.union_all(sh.polygons(lake[:, :, :2]))
    assert bool(sh.contains_xy(footprint, 135, 100)) is bridge


def test_river_follows_local_grade():
    water = Water([sh.box(80, 70, 300, 110)], [np.nan])
    faces, mat = build(water, np.zeros(2))
    river = faces[mat == WATER].reshape(-1, 3)
    assert len(river)
    np.testing.assert_allclose(river[:, 2], slope(river[:, :2]), atol=.001)


def test_coverage_pyramid_respects_holes_and_preserves_dry_heights(tmp_path):
    poly = sh.box(-195, 35, -45, 220).difference(sh.box(-140, 80, -96, 148))
    water = Water([poly], [45.])
    out = tmp_path/'lake-tiles'
    with warnings.catch_warnings():
        warnings.simplefilter('ignore', rasterio.errors.NotGeoreferencedWarning)
        for path in ['0/0/0.png', '1/0/0.png']:
            target = tmp_path/'tiles'/path
            target.parent.mkdir(exist_ok=True, parents=True)
            with rasterio.open(target, 'w', driver='PNG', width=256, height=256, count=3, dtype='uint8') as ds:
                rgb = np.zeros((3, 256, 256), dtype='u1')
                rgb[:] = np.array([1, 140, 128])[:, None, None]
                ds.write(rgb)
        overview(tmp_path, out, water, 256, 1, False)
        with rasterio.open(out/'1/0/0.png') as ds:
            mask, hi, lo = ds.read().astype(int)
        assert mask[70, 100] == 255
        assert hi[70, 100]*256+lo[70, 100]+65536 == 100450
        assert mask[150, 135] == 0
        assert hi[150, 135] == 140 and lo[150, 135] == 128
        with rasterio.open(out/'0/0/0.png') as ds:
            parent = ds.read(1)
        assert 0 < parent.max() <= 255
        assert not parent[:, 128:].any()
        assert not parent[128:, :].any()
