#!/usr/bin/env python3
"""Build fallback grid water from WorldCover tiles cached by forest_polys.py.

Run with uv run --with numpy --with rasterio python water_polys.py
"""
import numpy as np

from worldcover import CACHE, ROOT, TILE_NAMES, Grid, quad_extrema, write_mesh

OUT_WATER = ROOT / "water.bin"
CLS_WATER = 80
MIN_Z = 2.0  # Exclude ocean and tidal flats.


def main():
    grid = Grid.load([CACHE / f"{name}.tif" for name in TILE_NAMES])
    z = grid.corners()
    mask = (grid.cover == CLS_WATER) & (quad_extrema(z, np.minimum) > MIN_Z)
    rows, cols = np.where(mask)
    if not len(rows):
        raise SystemExit("no inland water detected")
    # Lift the gridded surface slightly to avoid z-fighting with terrain.
    write_mesh(OUT_WATER, grid, rows, cols, z, magic=b"WATR", version=1, lift=0.4)


if __name__ == "__main__":
    main()
