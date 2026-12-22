"""Mapped inland water for road_tiles.py --water. Coordinates are centred metres."""
import json
import mmap
import re
import warnings

import numpy as np
import rasterio
from rasterio.features import rasterize
from rasterio.transform import from_bounds
import shapely as sh

WATER = 32  # separate from low four road class bits and the route bit
MIN_AREA = 2500


def polygons(path):
    # water_fetch writes flat JSON records. Stream just the polygons, skipping
    # the much larger linework and avoiding a second region-sized Python tree.
    with path.open('rb') as f, mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ) as data:
        if not re.search(rb'"centered":\s*true', data[:256]):
            raise ValueError('Expected centred water_fetch output')
        end = data.find(b'"lines":')
        records = re.compile(rb'\{[^{}]*"wkind"[^{}]*\}')
        for record in records.finditer(data, 0, end if end > 0 else len(data)):
            obj = json.loads(record.group())
            if obj['area'] < MIN_AREA:
                continue
            poly = sh.Polygon(obj['outer'], obj['inners'])
            if not poly.is_valid:
                poly = sh.make_valid(poly)
            for part in sh.get_parts(poly):
                if part.geom_type == 'Polygon' and part.area >= MIN_AREA:
                    yield part.simplify(1.0), obj['wkind'] == 'lake'


def levels(polys, sample):
    """Estimate each waterline once, before cutting tiles. Sample the interior
    on a bounded lattice to avoid bias from steep banks and island summits."""
    result = []
    for start in range(0, len(polys), 512):
        batch = polys[start:start+512]
        lo, hi = np.split(sh.bounds(batch), 2, axis=1)
        v = (np.arange(10)+.5)/10
        uv = np.stack(np.meshgrid(v, v), axis=-1).reshape(-1, 2)
        xy = lo[:, None] + (hi-lo)[:, None]*uv
        inside = sh.contains_xy(batch[:, None], xy[:,:,0], xy[:,:,1])
        points = np.vstack([sh.get_coordinates(sh.point_on_surface(batch)), xy[inside]])
        z = sample(points)
        samples = np.full((len(batch), len(uv)+1), np.nan)
        samples[:, 0] = z[:len(batch)]
        samples[:, 1:][inside] = z[len(batch):]
        result.extend(np.nanpercentile(samples, 25, axis=1))
    return np.asarray(result)


class Water:
    def __init__(self, polys, heights):
        self.polys = np.asarray(polys)
        self.heights = np.asarray(heights)
        self.tree = sh.STRtree(self.polys)

    @classmethod
    def load(cls, path, sample):
        polys, lakes = map(np.asarray, zip(*polygons(path)))
        x, y = sh.get_coordinates(sh.point_on_surface(polys)).T
        order = np.argsort(np.floor(x/5000)*100+np.floor(y/5000))
        polys, lakes = polys[order], lakes[order]
        heights = np.full(len(lakes), np.nan)  # rivers follow their local grade
        heights[lakes] = levels(polys[lakes], sample)
        keep = ~lakes | (heights > 1)
        return cls(polys[keep], heights[keep])

    def tile(self, base, size):
        box = sh.box(*(base-20), *(base+size+20))
        ids = np.sort(self.tree.query(box, predicate='intersects'))
        clipped = sh.intersection(self.polys[ids], box)
        # A grazing vertex can contribute an isolated point alongside real
        # polygons. GEOS returns no boundary for that mixed collection, which
        # would drop the entire shoreline on just one side of a tile seam.
        for i in np.flatnonzero(sh.get_type_id(clipped) == sh.GeometryType.GEOMETRYCOLLECTION):
            parts = sh.get_parts(clipped[i])
            clipped[i] = sh.multipolygons(parts[sh.get_dimensions(parts) == 2])
        keep = (sh.get_dimensions(clipped) == 2) & ~sh.is_empty(clipped)
        return Water(clipped[keep], self.heights[ids[keep]])

    def constraints(self):
        """Exact shoreline plus sparse free points on each side for the transition."""
        xy, ids = sh.get_coordinates(sh.get_parts(sh.boundary(self.polys)), return_index=True)
        lines = np.stack([xy[:-1], xy[1:]], axis=1)[ids[:-1] == ids[1:]]
        offsets = [sh.simplify(sh.buffer(self.polys, d, quad_segs=1), 2) for d in (-9, 7)]
        return lines, sh.get_coordinates(np.concatenate(offsets))

    def imprint(self, xyz, tri, mat, protected):
        # Assign heights by point, including boundary points on both sides of
        # tile seams. A sliver touching pavement yields to the road profile.
        pts = xyz[:, :2]
        vi, pi = self.tree.query(sh.points(pts), predicate='dwithin', distance=.002)
        owner = np.full(len(xyz), -1)
        owner[vi] = pi
        owner[protected] = -1
        wet = np.flatnonzero(owner >= 0)
        h = self.heights[owner[wet]]
        xyz[wet, 2] = np.where(np.isfinite(h), h, xyz[wet, 2])
        possible = np.flatnonzero((mat == 0) & (owner[tri] >= 0).all(axis=1))
        faces = tri[possible]
        centers = sh.points(pts[faces].mean(axis=1))
        fi, pi = self.tree.query(centers, predicate='within')
        # Island and peninsula triangles can have three shoreline vertices.
        # Only colour faces inside the polygon with a consistent owner.
        same = (owner[faces[fi]] == pi[:,None]).all(axis=1)
        mat[possible[fi[same]]] = WATER


def overview(root, out, water, size, max_z, resume):
    """Pack antialiased coverage into the unused high byte of local RGB heights.
    Downsample children for distant views, with one branch resident at a time."""
    def visit(z, x, y):
        key = f'{z}/{x}/{y}.png'
        src, dst = root/'tiles'/key, out/key
        if not src.exists():
            return np.zeros((256, 256), dtype='u1')
        if resume and dst.exists():
            with rasterio.open(dst) as ds:
                return ds.read(1)
        if z == max_z:
            base = np.array([x-2**(z-1), 2**(z-1)-1-y])*size
            local = water.tile(base, size)
            coverage = np.zeros((512, 512), dtype='u1')
            transform = from_bounds(*base, *(base+size), 512, 512)
            if len(local.polys):
                rasterize(local.polys, out=coverage, transform=transform, default_value=255)
        else:
            coverage = np.block([[visit(z+1, x*2+i, y*2+j) for i in range(2)] for j in range(2)])
        mask = np.rint(coverage.reshape(256,2,256,2).mean(axis=(1,3))).astype('u1')
        with rasterio.open(src) as ds:
            rgb = ds.read()[:3]
        # Mapbox RGB heights in [0,1721] m have a high byte of 1.
        rgb[1:, rgb[0] != 1] = np.array([[134], [160]])  # encoded sea level
        rgb[0] = mask
        if z == max_z and mask.any():
            row, col = np.nonzero(mask >= 128)
            pts = base + (np.column_stack([col, 255-row])+.5)*size/256
            i, p = local.tree.query(sh.points(pts), predicate='within')
            h = local.heights[p]
            i, h = i[np.isfinite(h)], h[np.isfinite(h)]
            encoded = np.rint(100000+h*10).astype('u4')
            rgb[1, row[i], col[i]] = (encoded >> 8) & 255
            rgb[2, row[i], col[i]] = encoded & 255
        dst.parent.mkdir(exist_ok=True, parents=True)
        tmp = dst.with_suffix('.tmp')
        with rasterio.open(tmp, 'w', driver='PNG', width=256, height=256, count=3, dtype='uint8', zlevel=2) as ds:
            ds.write(rgb)
        tmp.replace(dst)
        return mask

    with warnings.catch_warnings():
        warnings.simplefilter('ignore', rasterio.errors.NotGeoreferencedWarning)
        visit(0, 0, 0)
