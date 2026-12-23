#!/usr/bin/env python3
"""Build canopy.bin (CANO v2) and forest.bin (TRE2) from ESA WorldCover.

Run with uv run --with numpy --with rasterio python forest_polys.py
"""
import shutil
import struct
import urllib.request

import numpy as np

from worldcover import CACHE, ROOT, TILE_NAMES, Grid, quad_extrema, write_mesh

OUT_CANOPY = ROOT / "canopy.bin"
OUT_FOREST = ROOT / "forest.bin"
URL_TPL = (
    "https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map/"
    "ESA_WorldCover_10m_2021_v200_{name}_Map.tif"
)
CLS_TREES = 10
SEA_Z = 0.5
TREE_LINE_Z = 720.0
DENSITY_ROLLOFF_Z = 480.0


def download(name):
    path = CACHE / f"{name}.tif"
    if path.exists() and path.stat().st_size > 1_000_000:
        return path
    CACHE.mkdir(exist_ok=True)
    tmp = path.with_suffix(".part")
    print(f"Downloading {name} ...", flush=True)
    with urllib.request.urlopen(URL_TPL.format(name=name)) as response, tmp.open("wb") as out:
        shutil.copyfileobj(response, out, length=1 << 20)
    tmp.replace(path)
    return path


def write_seeds(path, grid, rows, cols, z, rng):
    """One TRE2 seed per forest quad. The viewer scatters trees around it."""
    count = len(rows)
    x, y = grid.xy(rows + 0.5, cols + 0.5)
    x, y = x.astype(np.float32), y.astype(np.float32)
    tz = grid.sample(x, y)
    cx, cy = grid.center
    records = np.zeros(count, dtype=[
        ("cx", "<f4"), ("cy", "<f4"), ("cz", "<f4"), ("height", "<f4"),
        ("species", "u1"), ("size", "u1"), ("color", "u1"), ("pad", "u1"),
        ("d00", "i1"), ("d10", "i1"), ("d01", "i1"), ("d11", "i1"),
    ])
    records["cx"] = x - cx
    records["cy"] = y - cy
    records["cz"] = tz
    # Corner offsets in half-metres, starting in the southwest. Raster rows run south.
    for field, dr, dc in (("d00", 1, 0), ("d10", 1, 1), ("d01", 0, 0), ("d11", 0, 1)):
        offsets = z[rows + dr, cols + dc] - tz
        records[field] = np.clip(np.round(offsets * 2), -127, 127)

    species = np.searchsorted([200, 400, 550], tz, side="right")
    base_height = np.array([18.0, 13.0, 8.5, 4.5], dtype=np.float32)
    records["species"] = species
    records["height"] = base_height[species] * (0.80 + rng.random(count).astype(np.float32) * 0.40)
    records["size"] = rng.random(count) * 256
    records["color"] = rng.random(count) * 256
    with path.open("wb") as out:
        out.write(struct.pack("<4sI", b"TRE2", count))
        records.tofile(out)
    print(f"Wrote {path.name} ({count:,} tree seeds)")


def main():
    grid = Grid.load([download(name) for name in TILE_NAMES])
    z = grid.corners()
    low = quad_extrema(z, np.minimum)
    high = quad_extrema(z, np.maximum)
    mask = (grid.cover == CLS_TREES) & (low > SEA_Z) & (high < TREE_LINE_Z)
    mid = (low + high) * 0.5
    keep = np.clip(1.0 - (mid - DENSITY_ROLLOFF_Z) / (TREE_LINE_Z - DENSITY_ROLLOFF_Z), 0, 1)
    rng = np.random.Generator(np.random.PCG64(31415))
    mask &= rng.random(mask.shape) < keep
    rows, cols = np.where(mask)
    if not len(rows):
        raise SystemExit("no forest detected")

    # Canopy thickness lives in the shader. Only its culling bound needs headroom.
    write_mesh(OUT_CANOPY, grid, rows, cols, z, magic=b"CANO", version=2, headroom=18.)
    # Preserve the TRE2 random sequence after removing unused corner heights
    # and the old all-true seed subsampling mask (one float64 draw per element).
    rng.bit_generator.advance(z.size + len(rows))
    write_seeds(OUT_FOREST, grid, rows, cols, z, rng)


if __name__ == "__main__":
    main()
