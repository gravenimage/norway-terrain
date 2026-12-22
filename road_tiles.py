"""Build the main viewer's detailed road terrain, one tile at a time.

Uses OSM way tags before any merging. Optional mapped water shares the
ground triangulation, with pavement and independent spans taking priority.
"""
import argparse
import json
import os
import struct
from pathlib import Path

if __name__ == "__main__":
    for name in ("OPENBLAS_NUM_THREADS", "OMP_NUM_THREADS", "MKL_NUM_THREADS"):
        os.environ[name] = "1"

import numpy as np
import rasterio
from rasterio.windows import Window
import shapely
from pyproj import Transformer
from scipy.spatial import cKDTree

import tin_geom
from tin_build import (CENTER_X, CENTER_Y, CLASS_ORDER, MAX_Z, ROOT_SIZE,
                       ROAD_HALF_W, FLAT_FACTOR, _densify, cdt)

SIZE = ROOT_SIZE / (1 << MAX_Z)
HALF = ROOT_SIZE / 2
ROOT = Path(__file__).parent
OUT = ROOT / "road-tiles"
STEP = 8.0


def tile_xy(points):
    return np.floor((points * [1, -1] + HALF) / SIZE).astype(int)


def origin(x, y):
    return np.array([x * SIZE - HALF, HALF - (y + 1) * SIZE])


def elevations(ds, points):
    """Bilinear pixel-centre sampling, at most one 512-square window at a time."""
    x, y = points.T + np.array([[CENTER_X], [CENTER_Y]])
    col, row = ~ds.transform * (x, y)
    col = np.clip(col - .5, 0, ds.width - 1.001)
    row = np.clip(row - .5, 0, ds.height - 1.001)
    i, j = col.astype(int), row.astype(int)
    result = np.empty(len(points))
    keys = (j // 512) * 65536 + i // 512
    order = np.argsort(keys)
    for group in np.split(order, np.flatnonzero(np.diff(keys[order])) + 1):
        if not len(group):
            continue
        x0, y0 = i[group].min(), j[group].min()
        window = Window(int(x0), int(y0), int(i[group].max()-x0+2), int(j[group].max()-y0+2))
        pixels = ds.read(1, window=window, masked=True).filled(0)
        u, v = i[group]-x0, j[group]-y0
        a, b = col[group]-i[group], row[group]-j[group]
        result[group] = ((1-b)*((1-a)*pixels[v,u]+a*pixels[v,u+1]) +
                         b*((1-a)*pixels[v+1,u]+a*pixels[v+1,u+1]))
    return np.maximum(0, result)


def load_ways(path, subset):
    tr = Transformer.from_crs(4326, 25833, always_xy=True)
    ways = []
    raw = json.loads(path.read_bytes())
    for entry in raw['elements']:
        tags = entry.get('tags', {})
        cls = tags.get('highway')
        if entry['type'] != 'way' or cls not in CLASS_ORDER or not entry.get('geometry'):
            continue
        lon, lat = zip(*((p['lon'], p['lat']) for p in entry['geometry']))
        pts = np.array(tr.transform(lon, lat)).T - [CENTER_X, CENTER_Y]
        lo, hi = pts.min(axis=0), pts.max(axis=0)
        if (lo > [75000,130000]).any() or (hi < [-75000,-130000]).any():
            continue
        if subset is not None and not any(
                np.all(hi >= corner-1000) and np.all(lo <= corner+SIZE+1000) for corner in subset):
            continue
        pts = pts[np.r_[True, np.linalg.norm(np.diff(pts, axis=0), axis=1) > .01]]
        if len(pts) < 2:
            continue
        bridge = tags.get('bridge', 'no') not in ('no', 'false', '0')
        tunnel = tags.get('tunnel', 'no') not in ('no', 'false', '0')
        ways.append(dict(pts=_densify(pts, STEP), cls=CLASS_ORDER.index(cls),
                         bridge=bridge, tunnel=tunnel))
    return ways


def sections(ways, sample):
    """Cross-sections at each station. Adjacent ways share pinned elevations.

    Each segment has two rows, one per end. Columns are centre XYZ,
    left XY, right XY, half-width and material. The last column also
    carries the route flag on grade-separated crossings.
    """
    points = np.concatenate([w['pts'] for w in ways])
    heights = sample(points)
    starts = np.cumsum([0] + [len(w['pts']) for w in ways])
    for i, w in enumerate(ways):
        w['samples'] = heights[starts[i]:starts[i+1]]
    profiles = tin_geom.solve_road_profiles(ways, None)
    rows = []
    for w, z in zip(ways, profiles):
        p = w['pts']
        width = ROAD_HALF_W[w['cls']] * FLAT_FACTOR
        left, right = tin_geom.offset_polyline(p, np.full(len(p), width), np.full(len(p), width))
        kind = 10 if w.get('tunnel') else 5 if w.get('bridge') else 0
        if kind:
            d = tin_geom._cumulative_dist(p)
            z = np.interp(d, [0, d[-1]], [z[0], z[-1]])
        # Each record owns a cross-section pair. Keep the two sides independent.
        row = np.column_stack([p, z, left, right, np.full(len(p), width),
                               np.full(len(p), kind+w['cls']+1)])
        rows.append(np.stack([row[:-1],row[1:]],axis=1))
    return np.concatenate(rows)


def lines_for(seg, sample, tree):
    # Centreline, left and right edges and explicit transverse constraints.
    p, left, right = seg[:,:,:2], seg[:,:,3:5], seg[:,:,5:7]
    # Keep just one copy of each cross-section shared by adjacent segments.
    stations = seg.reshape(-1,9)
    joins = np.all(stations[1:,:7]==stations[:-1,:7],axis=1)
    stations = stations[np.r_[True,~joins]]
    lines = [p, left, right, np.stack([stations[:,3:5],stations[:,5:7]],axis=1)]
    for edge in (left,right):
        # When edges overlap, the vertex at a nominal shoulder may be on
        # the neighbouring carriageway. Keep a constrained inner edge so
        # the height transition stays outside the driven part of each lane.
        _, _, clearance = project(edge.reshape(-1,2), seg, tree)
        conflict = (clearance.reshape(-1,2) < seg[:,:,7]-.05).any(axis=1)
        if conflict.any():
            inner = p + (edge-p)*(2.35/seg[:,:,7])[:,:,None]
            lines.append(inner[conflict])
        dz = sample(edge.reshape(-1,2)).reshape(edge.shape[:2]) - seg[:,:,2]
        width = np.clip(1.5*np.abs(dz), 2, 30)
        lines.append(edge + (edge-p)*(width/seg[:,:,7])[:,:,None])
    return np.concatenate(lines)


def triangulate(lines, base, water=None):
    """Node intersections before constrained triangulation, including the border."""
    square = shapely.box(0,0,SIZE,SIZE)
    if water is not None:
        shore, banks = water.constraints()
        lines = np.concatenate([lines, shore])
    paths = shapely.linestrings(lines-base)
    crossing = ((lines<base) | (lines>base+SIZE)).any(axis=(1,2))
    paths[crossing] = shapely.intersection(paths[crossing],square)
    network = shapely.union_all(np.append(paths, square.boundary), grid_size=.001)
    xy, ids = shapely.get_coordinates(shapely.get_parts(network), return_index=True)
    # Include regular samples away from the road. Snap to millimetres to
    # eliminate duplicate vertices introduced by clipped, overlapping ways.
    v = np.linspace(0,SIZE,65)
    grid = np.stack(np.meshgrid(v,v),axis=-1).reshape(-1,2)
    if water is not None:
        banks -= base
        grid = np.vstack([grid, banks[((banks > .001) & (banks < SIZE-.001)).all(axis=1)]])
    pts, inv = np.unique(np.rint(np.vstack([xy,grid])*1000), axis=0, return_inverse=True)
    inv = inv.ravel()[:len(xy)]
    edges = np.column_stack([inv[:-1],inv[1:]])[(ids[:-1]==ids[1:]) & (inv[:-1]!=inv[1:])]
    pts, tris = cdt(pts, edges)
    return pts/1000+base, tris


def project(points, seg, tree):
    """Project to candidate road segments, including across tight bends."""
    # A segment is <=8m. Compare actual finite sections, never the height
    # of a nearby station on a different carriageway by itself.
    if len(points)>12000:
        parts = [project(points[i:i+12000],seg,tree) for i in range(0,len(points),12000)]
        return tuple(np.concatenate(a) for a in zip(*parts))
    _, idx = tree.query(points, k=list(range(1, min(len(seg), 12)+1)))
    a, b = seg[idx,0,:2], seg[idx,1,:2]
    delta = b-a
    diff = points[:,None,:]-a
    t = np.clip((diff*delta).sum(axis=2)/(delta*delta).sum(axis=2), 0,1)
    d2 = ((diff-t[:,:,None]*delta)**2).sum(axis=2)
    # Stable tie break at common endpoints and overlapping junctions.
    col = np.argmin(d2, axis=1)
    pair = np.arange(len(points)), col
    owner = idx[pair]
    return owner, t[pair], np.sqrt(d2[pair])


def route_sections(seg, sample):
    """Follow the continuous through road across OSM way splits and side roads.

    The saved trips and the OSM cache can come from different survey dates.
    Supply missing sections from the actual trip, never across a tagged span.
    """
    tree = cKDTree(seg[:,:,:2].mean(axis=1))
    routes = []
    for trip in json.loads((ROOT/'trips.json').read_text(encoding='utf8')):
        raw = np.fromfile(ROOT/trip['file'],dtype='<f4',offset=32).reshape(-1,4)
        pts = _densify(raw[:,:2], STEP)
        mid = (pts[1:]+pts[:-1])/2
        idx, _, d = project(mid,seg,tree)
        selected = seg[idx]
        # A route crosses many unrelated decks. Only adopt a deck when
        # travelling along it.
        direction = np.diff(pts,axis=0)
        axis = selected[:,1,:2]-selected[:,0,:2]
        aligned = np.abs((axis*direction).sum(axis=1)) > .85*np.linalg.norm(axis,axis=1)*np.linalg.norm(direction,axis=1)
        on_span = (selected[:,0,8] > 5) & aligned & (d < 1)
        valid = (d < 40) & ~on_span
        # High bit records which level carries a trip at grade separations.
        # Extend to every intersected OSM segment, even when shorter than
        # the route's station interval.
        spans = np.flatnonzero(seg[:,0,8]>5)
        if len(spans):
            road = np.stack([pts[:-1],pts[1:]],axis=1)
            r, _, gap = project(seg[spans,:,:2].mean(axis=1),road,cKDTree(mid))
            along = seg[spans,1,:2]-seg[spans,0,:2]
            match = np.abs((along*direction[r]).sum(axis=1)) > .9*np.linalg.norm(along,axis=1)*np.linalg.norm(direction[r],axis=1)
            ids = spans[(gap<1) & match]
            seg[ids,:,8] = (seg[ids,:,8].astype(int) | 16)
        elev = sample(pts)
        owner, t, sep = project(pts,seg,tree)
        solved = seg[owner,0,2]*(1-t)+seg[owner,1,2]*t
        elev[sep<1] = solved[sep<1]
        dist = tin_geom._cumulative_dist(pts)
        z = tin_geom.smooth_elevations(dist,elev,iterations=3)
        # Propagate an abutment correction back along the approach. Clamping
        # just the last station leaves a cliff at steep tunnel portals.
        for start, end in np.flatnonzero(np.diff(np.r_[False,valid,False])).reshape(-1,2):
            left = start>0
            right = end<len(valid)
            if left:
                z[start] = solved[start]
            if right:
                z[end] = solved[end]
            grade = .10
            if left and right:
                grade = max(grade,abs(z[end]-z[start])/(dist[end]-dist[start]))
            for i in range(start+1,end+1-int(right)):
                limit = grade*(dist[i]-dist[i-1])
                z[i] = min(max(z[i],z[i-1]-limit),z[i-1]+limit)
            for i in range(end-1,start-1+int(left),-1):
                limit = grade*(dist[i+1]-dist[i])
                z[i] = min(max(z[i],z[i+1]-limit),z[i+1]+limit)
        # Carry the original road class all the way out to the shoulders.
        # At class transitions widen the common station to the larger width.
        widths = selected[:,0,7]
        width = np.maximum(np.r_[widths[0],widths],np.r_[widths,widths[-1]])
        left,right = tin_geom.offset_polyline(pts,width,width)
        row = np.column_stack([pts,z,left,right,width,np.zeros(len(pts))])
        pairs = np.stack([row[:-1],row[1:]],axis=1)
        pairs[:,:,7] = widths[:,None]
        pairs[:,:,8] = ((selected[:,0,8]-1)%5+1)[:,None]
        routes.append(pairs[valid])
    return np.concatenate(routes)


def ground_mesh(seg, base, sample, route, water=None):
    tree = cKDTree(seg[:,:,:2].mean(axis=1))
    lines = lines_for(seg, sample, tree)
    if len(route):
        # Additional longitudinal constraints keep the driving lane stable
        # even where an approach or adjacent carriageway meets the shoulder.
        axis = route[:,:,:2]
        normal = route[:,:,3:5]-axis
        inset = normal*(2.65/np.linalg.norm(normal,axis=2))[:,:,None]
        lines = np.concatenate([lines,axis+inset,axis-inset])
    pts, tri = triangulate(lines, base, water)
    z = sample(pts)
    owner, t, dist = project(pts, seg, tree)
    near = seg[owner]
    road_z = near[:,0,2]*(1-t) + near[:,1,2]*t
    edge = near[:,0,7]
    mask = dist <= edge+.01
    z[mask] = road_z[mask]
    # Pin each side to its centre height through bends. Only pin the
    # owning way. A neighbouring edge can fall inside the
    # opposing carriageway, particularly on divided trunk roads.
    for station in (near[:,0],near[:,1]):
        for offset in (0,3,5):
            fixed = np.linalg.norm(pts-station[:,offset:offset+2],axis=1)<.002
            z[fixed] = station[fixed,2]
    if len(route):
        road_tree = cKDTree(route[:,:,:2].mean(axis=1))
        i, u, d = project(pts, route, road_tree)
        through = route[i,0,2]*(1-u)+route[i,1,2]*u
        # Two parallel carriageways can be closer together than their
        # combined half-widths. Give the whole opposing carriageway a
        # common grade through the overlap. Measure its station on its own
        # axis so a bend cannot introduce a slope across the outer lane.
        axis = near[:,1,:2]-near[:,0,:2]
        foot = near[:,0,:2]+axis*t[:,None]
        j, v, separation = project(foot, route, road_tree)
        along = route[j,1,:2]-route[j,0,:2]
        alignment = np.abs((axis*along).sum(axis=1))/(
            np.linalg.norm(axis,axis=1)*np.linalg.norm(along,axis=1))
        overlap = edge+route[j,0,7]-separation
        shared = np.clip((alignment-.85)/.12,0,1)*np.clip(1+overlap/3,0,1)
        shared[(separation<.1) | ~mask] = 0
        other_z = route[j,0,2]*(1-v)+route[j,1,2]*v
        z += shared*(other_z-z)
        # Through traffic owns the entire width up to the shoulder.
        # Taper an intersecting side road just outside that cross-section.
        influence = np.clip((d-route[i,0,7]-.025)/2,0,1)
        z = z*influence + through*(1-influence)
    ctr = pts[tri].mean(axis=1)
    idx, _, distance = project(ctr, seg, tree)
    mat = np.where(distance <= seg[idx,0,7], seg[idx,0,8], 0)
    xyz = np.column_stack([pts,z])
    if water is not None:
        water.imprint(xyz, tri, mat, mask)
    return xyz, tri, mat


def span_mesh(seg, base):
    """Clip independent decks to the tile. Neither layer deforms the other."""
    points, faces, mats = [], [], []
    bounds = shapely.box(*base, *(base+SIZE))
    for row in seg:
        a,b = row[:,:2]
        for offset in (3,5):
            edge = row[:,offset:offset+2]
            for corners in ([a,b,edge[0]], [edge[0],b,edge[1]]):
                poly = shapely.Polygon(corners).intersection(bounds)
                if poly.area < 1e-8:
                    continue
                xy = np.asarray(shapely.orient_polygons(poly).exterior.coords)[:-1]
                # Interpolate the original triangle plane after clipping.
                # Each transverse pair must retain exactly the station z.
                corners = np.asarray(corners)
                uv = np.linalg.solve((corners[1:]-corners[0]).T,(xy-corners[0]).T).T
                t = uv[:,0] + (uv[:,1] if np.array_equal(corners[2],edge[1]) else 0)
                z = row[0,2]*(1-t)+row[1,2]*t
                n = len(points)
                points.extend(np.column_stack([xy,z]))
                for j in range(1,len(xy)-1):
                    faces.append((n,n+j,n+j+1))
                    mats.append(row[0,8])
    return points, faces, mats


def build_tile(seg, base, sample, route=(), water=None):
    surface = seg[:,0,8] <= 5
    ground = np.concatenate([seg[surface],route]) if len(route) else seg[surface]
    if len(ground):
        xyz, tri, mat = ground_mesh(ground, base, sample, route, water)
    else:
        pts, tri = triangulate(np.empty((0,2,2)), base, water)
        xyz, mat = np.column_stack([pts,sample(pts)]), np.zeros(len(tri))
        if water is not None:
            water.imprint(xyz, tri, mat, [])
    spans, faces, kinds = span_mesh(seg[~surface],base)
    if faces:
        tri = np.vstack([tri, np.array(faces)+len(xyz)])
        xyz = np.vstack([xyz,spans])
        mat = np.r_[mat,kinds]
    xyz[:,:2] -= base
    return (struct.pack('<4sII',b'RDT1',len(xyz),len(tri)) +
            xyz.astype('<f4').tobytes() + tri.astype('<u4').tobytes() +
            mat.astype('u1').tobytes())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--tile', type=int, nargs=2, action='append', metavar=('X','Y'))
    parser.add_argument('--routes', action='store_true')
    parser.add_argument('--water', action='store_true', help='Build mapped lakes and roads together')
    parser.add_argument('--resume', action='store_true', help='Skip existing tiles from the same build')
    args = parser.parse_args()
    out = ROOT/'lake-tiles' if args.water else OUT
    tiles = set(map(tuple,args.tile or []))
    priority = set()
    for trip in json.loads((ROOT/'trips.json').read_text(encoding='utf8')):
        pts = np.fromfile(ROOT/trip['file'],dtype='<f4',offset=32).reshape(-1,4)[:,:2]
        for dx in (-45,45):
            for dy in (-45,45):
                priority.update(map(tuple,tile_xy(pts+[dx,dy])))
    if args.routes:
        tiles.update(priority)
    ways = load_ways(ROOT/'osm_raw.json', [origin(*k) for k in tiles] if tiles else None)
    print(f'Solving {len(ways)} roads',flush=True)
    with rasterio.Env(GDAL_CACHEMAX=48*1024**2), rasterio.open(ROOT/'rogaland_10m.tif') as ds:
        def sample(pts):
            return elevations(ds,pts)
        water = None
        if args.water:
            from lake_tiles import Water, overview
            print('Sampling mapped lake levels', flush=True)
            water = Water.load(ROOT/'water_features.json', sample)
            print(f'{len(water.polys)} mapped water polygons', flush=True)
        seg = sections(ways,sample) if ways else np.empty((0,2,9))
        routes = route_sections(seg,sample) if ways else seg
        route_tree = cKDTree(routes[:,:,:2].mean(axis=1))
        mid = seg[:,:,:2].mean(axis=1)
        tree = cKDTree(mid)
        if not tiles:
            if water is not None:
                tiles.update((int(p.parent.name), int(p.stem))
                             for p in (ROOT/'tiles'/str(MAX_Z)).glob('*/*.png'))
            for dx in (-45,45):
                for dy in (-45,45):
                    ij = tile_xy(mid+[dx,dy])
                    ij = ij[((ij>=0) & (ij<64)).all(axis=1)]
                    tiles.update(divmod(int(key),64) for key in np.unique(ij[:,0]*64+ij[:,1]))
        out.mkdir(exist_ok=True)
        del ways
        for n,(x,y) in enumerate(sorted(tiles,key=lambda p:(p not in priority,p[1],p[0])),1):
            target = out/f'{x}_{y}.bin'
            if args.resume and target.exists():
                continue
            base = origin(x,y)
            idx = sorted(tree.query_ball_point(base+SIZE/2, SIZE/2+45, p=np.inf))
            local = water.tile(base, SIZE) if water is not None else None
            if local is not None and not len(local.polys):
                local = None
            if (not idx and local is None) or not (0 <= x < 64 and 0 <= y < 64):
                continue
            selected = sorted(route_tree.query_ball_point(base+SIZE/2, SIZE/2+45, p=np.inf))
            data = build_tile(seg[idx],base,sample,routes[selected],local)
            target.with_suffix('.tmp').write_bytes(data)
            target.with_suffix('.tmp').replace(target)
            if n%20==0 or n==len(tiles):
                print(f'{n}/{len(tiles)} tiles',flush=True)
        if args.water:
            print('Building water coverage pyramid',flush=True)
            overview(ROOT, out, water, SIZE, MAX_Z, args.resume)
        manifest = dict(version=1,level=MAX_Z,size=SIZE,tiles=sorted(p.stem for p in out.glob('*.bin')))
        tmp = out/'index.tmp'
        tmp.write_text(json.dumps(manifest))
        tmp.replace(out/'index.json')


if __name__ == '__main__':
    main()
