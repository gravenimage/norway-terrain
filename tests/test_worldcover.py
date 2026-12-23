"""Exercise CANO, TRE2 and WATR on a small slope crossing two cell boundaries."""
import struct

import numpy as np
import rasterio

import forest_polys
import water_polys
import worldcover


def test_grid_assets(monkeypatch, tmp_path):
    transform = rasterio.transform.from_origin(-48, 4048, 48, 48)
    dem = np.array([[10, 12, 14], [14, 16, 18], [18, 20, 22]], dtype="float32")
    cover = np.array([[10, 10, 80], [80, 80, 80], [30, 30, 30]], dtype="uint8")
    for name, data in (("dem", dem), ("cover", cover)):
        with rasterio.open(tmp_path / f"{name}.tif", "w", driver="GTiff", crs="EPSG:25833",
                           transform=transform, width=3, height=3, count=1, dtype=data.dtype) as ds:
            ds.write(data, 1)
    monkeypatch.setattr(worldcover, "DEM_PATH", tmp_path / "dem.tif")
    for builder in (forest_polys, water_polys):
        monkeypatch.setattr(builder, "TILE_NAMES", ["cover"])
    monkeypatch.setattr(forest_polys, "download", lambda name: tmp_path / f"{name}.tif")
    monkeypatch.setattr(forest_polys, "OUT_CANOPY", tmp_path / "canopy.bin")
    monkeypatch.setattr(forest_polys, "OUT_FOREST", tmp_path / "forest.bin")
    monkeypatch.setattr(water_polys, "CACHE", tmp_path)
    monkeypatch.setattr(water_polys, "OUT_WATER", tmp_path / "water.bin")
    forest_polys.main()
    water_polys.main()

    canopy = (tmp_path / "canopy.bin").read_bytes()
    assert struct.unpack_from("<4sIIii", canopy) == (b"CANO", 2, 2, -1, 1)
    assert struct.unpack_from("<4f", canopy, 20) == (-48, 48, 10, 34)
    assert struct.unpack_from("<II", canopy, 40) == (4, 2)
    assert struct.unpack_from("<6H", canopy, 96) == (0, 2, 1, 1, 2, 3)

    forest = (tmp_path / "forest.bin").read_bytes()
    assert struct.unpack_from("<4sI", forest) == (b"TRE2", 2)
    first = struct.unpack_from("<4f4B4b", forest, 8)
    np.testing.assert_allclose(first[:4], [-48, 48, 13, 14.844506])
    assert first[4:] == (0, 229, 19, 0, 2, 6, -6, -2)

    water = (tmp_path / "water.bin").read_bytes()
    assert struct.unpack_from("<4sIIii", water) == (b"WATR", 1, 3, -1, 0)
    np.testing.assert_allclose(struct.unpack_from("<4f", water, 20), [-48, 0, 14.4, 20.4])
    # The adjacent water quads in cell (0, 0) share their two common vertices.
    assert struct.unpack_from("<ii", water, 108) == (0, 0)
    assert struct.unpack_from("<II", water, 136) == (6, 4)
