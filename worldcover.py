"""WorldCover sampling and 4 km mesh cells shared by CANO and WATR."""
from contextlib import ExitStack
from dataclasses import dataclass
from pathlib import Path
import struct

import numpy as np
import rasterio
from rasterio.merge import merge
from rasterio.transform import from_origin
from rasterio.warp import reproject, Resampling

ROOT = Path(__file__).parent
CACHE = ROOT / "worldcover_cache"
DEM_PATH = ROOT / "rogaland_10m.tif"
TILE_NAMES = ("N57E003", "N57E006", "N60E003", "N60E006")
QUAD_M = 48.0
CELL_M = 4000.0


def _reproject(paths, dem):
    """Release the high-resolution mosaic before loading the elevation band."""
    left, bottom, right, top = dem.bounds
    shape = (round((top - bottom) / QUAD_M), round((right - left) / QUAD_M))
    cover = np.zeros(shape, dtype=np.uint8)
    with ExitStack() as stack:
        sources = [stack.enter_context(rasterio.open(path)) for path in paths]
        mosaic, transform = merge(sources, indexes=[1])
        crs = sources[0].crs
    reproject(
        source=mosaic[0], destination=cover,
        src_transform=transform, src_crs=crs,
        dst_transform=from_origin(left, top, QUAD_M, QUAD_M), dst_crs=dem.crs,
        resampling=Resampling.mode, num_threads=4,
    )
    return cover


@dataclass
class Grid:
    cover: np.ndarray
    dem: np.ndarray
    transform: rasterio.Affine
    bounds: rasterio.coords.BoundingBox

    @classmethod
    def load(cls, paths):
        print("Merging and reprojecting WorldCover tiles ...", flush=True)
        with rasterio.open(DEM_PATH) as dem:
            cover = _reproject(paths, dem)
            return cls(cover, dem.read(1, out_dtype="float32"), dem.transform, dem.bounds)

    @property
    def center(self):
        left, bottom, right, top = self.bounds
        return (left + right) / 2, (bottom + top) / 2

    def xy(self, rows, cols):
        return self.bounds.left + cols * QUAD_M, self.bounds.top - rows * QUAD_M

    def sample(self, xs, ys):
        """Bilinear DEM sampling in the grid assets' pixel-edge convention."""
        h, w = self.dem.shape
        cols = (xs - self.transform.c) / self.transform.a
        rows = (ys - self.transform.f) / self.transform.e
        c0 = np.floor(cols).astype(np.int32)
        r0 = np.floor(rows).astype(np.int32)
        c1 = np.clip(c0 + 1, 0, w - 1)
        r1 = np.clip(r0 + 1, 0, h - 1)
        c0 = np.clip(c0, 0, w - 1)
        r0 = np.clip(r0, 0, h - 1)
        fx = (cols - c0).astype(np.float32)
        fy = (rows - r0).astype(np.float32)
        return ((1 - fx) * (1 - fy) * self.dem[r0, c0] + fx * (1 - fy) * self.dem[r0, c1]
                + (1 - fx) * fy * self.dem[r1, c0] + fx * fy * self.dem[r1, c1])

    def corners(self):
        h, w = self.cover.shape
        xs, ys = self.xy(np.arange(h + 1), np.arange(w + 1))
        # Broadcast the coordinate axes instead of materializing two full grids.
        return self.sample(xs.astype(np.float32), ys.astype(np.float32)[:, None])


def quad_extrema(z, op):
    horizontal = op(z[:, :-1], z[:, 1:])
    return op(horizontal[:-1], horizontal[1:])


def write_mesh(path, grid, rows, cols, z, *, magic, version, lift=0., headroom=0.):
    """Bin quads by absolute centre, then write centred XYZ and indexed triangles."""
    x, y = grid.xy(rows + 0.5, cols + 0.5)
    kx = np.floor(x / CELL_M).astype(np.int32)
    ky = np.floor(y / CELL_M).astype(np.int32)
    keys = kx.astype(np.int64) * 1_000_000 + ky
    order = np.argsort(keys, kind="stable")
    splits = np.flatnonzero(np.diff(keys[order])) + 1
    del x, y, keys
    cx, cy = grid.center
    stride = z.shape[1]

    with path.open("wb") as out:
        out.write(struct.pack("<4sII", magic, version, len(splits) + 1))
        for sel in np.split(order, splits):
            tl = rows[sel] * stride + cols[sel]
            ids, inverse = np.unique(
                np.concatenate([tl, tl + 1, tl + stride, tl + stride + 1]),
                return_inverse=True,
            )
            if len(ids) >= 65535:
                raise ValueError("Mesh cell exceeds uint16 vertex limit")
            tl, tr, bl, br = inverse.reshape(4, -1)
            indices = np.column_stack((tl, bl, tr, tr, bl, br)).astype("<u2")
            vx, vy = grid.xy(*np.divmod(ids, stride))
            vx = (vx - cx).astype(np.float32)
            vy = (vy - cy).astype(np.float32)
            vz = z.ravel()[ids] + lift
            mx, my = float(vx.mean()), float(vy.mean())
            radius = np.hypot(vx.max() - mx, vy.max() - my) + QUAD_M
            first = sel[0]
            out.write(struct.pack("<iifffffII", kx[first], ky[first], mx, my,
                                  vz.min(), vz.max() + headroom, radius, len(ids), 2 * len(sel)))
            out.write(np.column_stack((vx, vy, vz)).astype("<f4", copy=False).tobytes())
            # Each quad always contributes six uint16 indices, already 4-byte aligned.
            out.write(indices.tobytes())
    print(f"Wrote {path.name} ({path.stat().st_size / 2**20:.1f} MB)")
