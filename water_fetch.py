"""Fetch OSM inland water (natural=water polygons + waterway=river|stream
lines) for the Rogaland bbox via Overpass, reproject to EPSG:25833, centre,
filter and emit water_features.json for the TIN pipeline (package 03).

Mirrors osm_fetch.py's fetch/retry/cache pattern (see osm_fetch.py:41-61),
but streams the (large, 100-400 MB) response straight to disk instead of
holding it in memory twice.
"""
from __future__ import annotations

import json
import pathlib
import re
import sys
import time

import requests
from pyproj import Transformer
from shapely.geometry import Polygon
from shapely.geometry.polygon import orient

# bbox in WGS84 (S,W,N,E) -- identical to osm_fetch.py's road fetch
BBOX_WGS = (58.0, 4.0, 60.5, 7.5)

CENTER_X = 25000.0
CENTER_Y = 6570000.0

# DEM bbox in centred coordinates (see 00-overview.md)
DEM_BBOX_X = (-75000.0, 75000.0)
DEM_BBOX_Y = (-130000.0, 130000.0)

MIN_POLYGON_AREA = 400.0  # m^2
MIN_STREAM_LENGTH = 200.0  # m
SEA_WATER_TAGS = {"ocean", "fjord", "tidal", "lagoon"}
RIVER_WATER_TAGS = {"river", "stream", "canal"}

CLOSE_TOL = 0.5  # metres, ring-closing / way-chaining tolerance
COORD_DECIMALS = 2

OVERPASS_ENDPOINTS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
]
HEADERS = {
    "User-Agent": "norwayterrain-experiment/1.0 (rogaland topography demo)",
    "Accept": "application/json",
}

QUERY = f"""
[out:json][timeout:600];
(
  way["natural"="water"]({BBOX_WGS[0]},{BBOX_WGS[1]},{BBOX_WGS[2]},{BBOX_WGS[3]});
  relation["natural"="water"]({BBOX_WGS[0]},{BBOX_WGS[1]},{BBOX_WGS[2]},{BBOX_WGS[3]});
  way["waterway"~"^(river|stream)$"]({BBOX_WGS[0]},{BBOX_WGS[1]},{BBOX_WGS[2]},{BBOX_WGS[3]});
);
out geom;
"""

_WIDTH_RE = re.compile(r"[-+]?\d*\.?\d+")


# ---------------------------------------------------------------------------
# Pure functions (unit-tested, no I/O)
# ---------------------------------------------------------------------------

def parse_width(tag_value):
    """Parse an OSM `width` tag ("3", "3.5 m", "narrow", ...) -> float | None."""
    if tag_value is None:
        return None
    m = _WIDTH_RE.search(str(tag_value))
    if not m:
        return None
    try:
        return float(m.group(0))
    except ValueError:
        return None


def _dist(a, b):
    return ((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2) ** 0.5


def close_ways_into_rings(ways, tol: float = CLOSE_TOL):
    """Greedily chain a list of polylines end-to-end into closed rings.

    Returns (closed_rings, n_dropped) where each closed_rings entry is a
    list of (x, y) points with the last point coinciding with the first
    (within tol).
    """
    remaining = [list(w) for w in ways if w]
    rings = []
    n_dropped = 0

    while remaining:
        chain = remaining.pop(0)
        # Attempt to look closed already.
        progressed = True
        while progressed and _dist(chain[0], chain[-1]) > tol:
            progressed = False
            for i, other in enumerate(remaining):
                if _dist(chain[-1], other[0]) <= tol:
                    chain = chain + other[1:]
                    remaining.pop(i)
                    progressed = True
                    break
                if _dist(chain[-1], other[-1]) <= tol:
                    chain = chain + list(reversed(other))[1:]
                    remaining.pop(i)
                    progressed = True
                    break
                if _dist(chain[0], other[-1]) <= tol:
                    chain = other[:-1] + chain
                    remaining.pop(i)
                    progressed = True
                    break
                if _dist(chain[0], other[0]) <= tol:
                    chain = list(reversed(other))[:-1] + chain
                    remaining.pop(i)
                    progressed = True
                    break

        # a usable closed ring needs >= 3 distinct points (4 incl. closure)
        if _dist(chain[0], chain[-1]) <= tol and len(chain) >= 4:
            rings.append(chain)
        else:
            n_dropped += 1

    return rings, n_dropped


def classify_polygon(tags):
    """Classify a natural=water polygon -> "lake" | "river" | None (drop)."""
    if tags.get("tidal") == "yes":
        return None
    water = tags.get("water")
    if water in SEA_WATER_TAGS:
        return None
    if water in RIVER_WATER_TAGS:
        return "river"
    return "lake"


def _project_pts(pts, project):
    """pts: list of (lon, lat) -> list of (x, y) via project(lon, lat)."""
    return [project(lon, lat) for lon, lat in pts]


def _geom_lonlat(geom):
    return [(g["lon"], g["lat"]) for g in geom]


def _in_dem_bbox(xy_pts):
    for x, y in xy_pts:
        if DEM_BBOX_X[0] <= x <= DEM_BBOX_X[1] and DEM_BBOX_Y[0] <= y <= DEM_BBOX_Y[1]:
            return True
    return False


def _round_pts(pts):
    return [[round(x, COORD_DECIMALS), round(y, COORD_DECIMALS)] for x, y in pts]


def process_elements(elements, project):
    """Full processing pipeline over raw Overpass `elements`, pure aside from
    the injectable `project(lon, lat) -> (x, y)` projector.

    Returns {"polygons": [...], "lines": [...], "dropped": {...}}.
    """
    polygons = []
    lines = []
    dropped = {
        "unclosed_ways": 0,
        "unclosed_relation_rings": 0,
        "sea_or_untagged": 0,
        "too_small": 0,
        "short_streams": 0,
        "outside_dem": 0,
    }

    for el in elements:
        t = el.get("type")
        tags = el.get("tags") or {}

        if t == "way" and "natural" in tags and tags.get("natural") == "water" and el.get("geometry"):
            lonlat = _geom_lonlat(el["geometry"])
            xy = _project_pts(lonlat, project)
            if len(xy) < 4 or _dist(xy[0], xy[-1]) > CLOSE_TOL:
                dropped["unclosed_ways"] += 1
                continue
            if not _in_dem_bbox(xy):
                dropped["outside_dem"] += 1
                continue
            wkind = classify_polygon(tags)
            if wkind is None:
                dropped["sea_or_untagged"] += 1
                continue
            outer = xy[:-1] + [xy[0]]
            try:
                poly = Polygon(outer)
            except Exception:
                dropped["too_small"] += 1
                continue
            if not poly.is_valid or abs(poly.area) < MIN_POLYGON_AREA:
                dropped["too_small"] += 1
                continue
            poly = orient(poly, sign=1.0)
            polygons.append({
                "id": el.get("id"),
                "wkind": wkind,
                "outer": _round_pts(list(poly.exterior.coords)),
                "inners": [],
                "area": round(poly.area, 1),
            })

        elif t == "relation" and tags.get("natural") == "water":
            outer_ways = []
            inner_ways = []
            for m in el.get("members", []):
                if m.get("type") != "way" or "geometry" not in m:
                    continue
                xy = _project_pts(_geom_lonlat(m["geometry"]), project)
                if m.get("role") == "outer":
                    outer_ways.append(xy)
                elif m.get("role") == "inner":
                    inner_ways.append(xy)

            outer_rings, n_drop_outer = close_ways_into_rings(outer_ways)
            inner_rings, n_drop_inner = close_ways_into_rings(inner_ways)
            dropped["unclosed_relation_rings"] += n_drop_outer + n_drop_inner

            wkind = classify_polygon(tags)
            for outer_ring in outer_rings:
                all_pts = outer_ring
                if not _in_dem_bbox(all_pts):
                    dropped["outside_dem"] += 1
                    continue
                if wkind is None:
                    dropped["sea_or_untagged"] += 1
                    continue
                if len(outer_ring) < 4:
                    dropped["unclosed_relation_rings"] += 1
                    continue
                try:
                    outer_poly = Polygon(outer_ring)
                except Exception:
                    dropped["too_small"] += 1
                    continue
                if not outer_poly.is_valid:
                    dropped["too_small"] += 1
                    continue
                my_inners = []
                for inner_ring in inner_rings:
                    if len(inner_ring) < 4:
                        continue
                    try:
                        if outer_poly.contains(Polygon(inner_ring).representative_point()):
                            my_inners.append(inner_ring)
                    except Exception:
                        continue
                if abs(outer_poly.area) < MIN_POLYGON_AREA:
                    dropped["too_small"] += 1
                    continue
                outer_poly = orient(outer_poly, sign=1.0)
                inners_oriented = []
                for ir in my_inners:
                    ip = orient(Polygon(ir), sign=-1.0)
                    inners_oriented.append(_round_pts(list(ip.exterior.coords)))
                polygons.append({
                    "id": el.get("id"),
                    "wkind": wkind,
                    "outer": _round_pts(list(outer_poly.exterior.coords)),
                    "inners": inners_oriented,
                    "area": round(outer_poly.area, 1),
                })

        elif t == "way" and tags.get("waterway") in ("river", "stream") and el.get("geometry"):
            lonlat = _geom_lonlat(el["geometry"])
            xy = _project_pts(lonlat, project)
            if not _in_dem_bbox(xy):
                dropped["outside_dem"] += 1
                continue
            kind = tags.get("waterway")
            length = sum(_dist(xy[i - 1], xy[i]) for i in range(1, len(xy)))
            if kind == "stream" and length < MIN_STREAM_LENGTH:
                dropped["short_streams"] += 1
                continue
            lines.append({
                "id": el.get("id"),
                "kind": kind,
                "width": parse_width(tags.get("width")),
                "pts": _round_pts(xy),
            })

    return {"polygons": polygons, "lines": lines, "dropped": dropped}


# ---------------------------------------------------------------------------
# I/O: fetch + main
# ---------------------------------------------------------------------------

def fetch():
    """Fetch Overpass response, streaming to water_raw.json (cache-if-exists),
    then json.load from disk. Mirrors osm_fetch.py's retry/rotation loop."""
    cache = pathlib.Path("water_raw.json")
    if cache.exists() and cache.stat().st_size > 1000:
        print(f"using cached {cache} ({cache.stat().st_size/1024/1024:.1f} MB)", flush=True)
        with cache.open("r", encoding="utf-8") as f:
            return json.load(f)

    print("querying Overpass for water features (this can take several minutes)...", flush=True)
    last_err = None
    for round_idx in range(3):
        for url in OVERPASS_ENDPOINTS:
            try:
                print(f"  -> {url} (round {round_idx+1})", flush=True)
                with requests.post(
                    url, data={"data": QUERY}, headers=HEADERS, timeout=600, stream=True
                ) as r:
                    r.raise_for_status()
                    tmp = cache.with_suffix(".json.part")
                    total = 0
                    with tmp.open("wb") as f:
                        for chunk in r.iter_content(chunk_size=1024 * 1024):
                            if chunk:
                                f.write(chunk)
                                total += len(chunk)
                    tmp.replace(cache)
                    print(f"     downloaded {total/1024/1024:.1f} MB", flush=True)
                with cache.open("r", encoding="utf-8") as f:
                    return json.load(f)
            except Exception as e:
                last_err = e
                wait = 10 * (round_idx + 1)
                print(f"     failed: {e}; sleeping {wait}s", flush=True)
                time.sleep(wait)
    raise SystemExit(f"Overpass failed after 3 rounds on all endpoints: {last_err}")


def _fetch_bbox(bbox_wgs, cache_path):
    """Fetch a single bbox (S,W,N,E) to cache_path, returning parsed JSON.
    Used only as a fallback split when the full-bbox query fails on every
    endpoint after 3 full rounds (see README/plan deviation note)."""
    query = f"""
[out:json][timeout:600];
(
  way["natural"="water"]({bbox_wgs[0]},{bbox_wgs[1]},{bbox_wgs[2]},{bbox_wgs[3]});
  relation["natural"="water"]({bbox_wgs[0]},{bbox_wgs[1]},{bbox_wgs[2]},{bbox_wgs[3]});
  way["waterway"~"^(river|stream)$"]({bbox_wgs[0]},{bbox_wgs[1]},{bbox_wgs[2]},{bbox_wgs[3]});
);
out geom;
"""
    last_err = None
    for round_idx in range(3):
        for url in OVERPASS_ENDPOINTS:
            try:
                print(f"  -> {url} (bbox {bbox_wgs}, round {round_idx+1})", flush=True)
                with requests.post(
                    url, data={"data": query}, headers=HEADERS, timeout=600, stream=True
                ) as r:
                    r.raise_for_status()
                    tmp = cache_path.with_suffix(".json.part")
                    total = 0
                    with tmp.open("wb") as f:
                        for chunk in r.iter_content(chunk_size=1024 * 1024):
                            if chunk:
                                f.write(chunk)
                                total += len(chunk)
                    tmp.replace(cache_path)
                    print(f"     downloaded {total/1024/1024:.1f} MB", flush=True)
                with cache_path.open("r", encoding="utf-8") as f:
                    return json.load(f)
            except Exception as e:
                last_err = e
                wait = 10 * (round_idx + 1)
                print(f"     failed: {e}; sleeping {wait}s", flush=True)
                time.sleep(wait)
    raise SystemExit(f"Overpass failed after 3 rounds on all endpoints for bbox {bbox_wgs}: {last_err}")


def main():
    try:
        data = fetch()
    except SystemExit:
        # Deviation fallback: split bbox south/north per plan doc instructions.
        print("full-bbox fetch failed after 3 rounds; splitting into south/north halves", flush=True)
        south = _fetch_bbox((58.0, 4.0, 59.25, 7.5), pathlib.Path("water_raw_south.json"))
        north = _fetch_bbox((59.25, 4.0, 60.5, 7.5), pathlib.Path("water_raw_north.json"))
        data = {"elements": south.get("elements", []) + north.get("elements", [])}
        with pathlib.Path("water_raw.json").open("w", encoding="utf-8") as f:
            json.dump(data, f)

    tr = Transformer.from_crs("EPSG:4326", "EPSG:25833", always_xy=True)

    def project(lon, lat):
        x, y = tr.transform(lon, lat)
        return (x - CENTER_X, y - CENTER_Y)

    elements = data.get("elements", [])
    print(f"elements fetched: {len(elements)}", flush=True)

    result = process_elements(elements, project)
    polygons = result["polygons"]
    lines = result["lines"]
    dropped = result["dropped"]

    n_lakes = sum(1 for p in polygons if p["wkind"] == "lake")
    n_rivers_poly = sum(1 for p in polygons if p["wkind"] == "river")
    n_river_lines = sum(1 for l in lines if l["kind"] == "river")
    n_stream_lines = sum(1 for l in lines if l["kind"] == "stream")

    print(f"polygons: {len(polygons)} ({n_lakes} lake, {n_rivers_poly} river)")
    print(f"lines: {len(lines)} ({n_river_lines} river, {n_stream_lines} stream)")
    print(f"dropped: {dropped}")

    out = {
        "crs": "EPSG:25833",
        "centered": True,
        "centerX": CENTER_X,
        "centerY": CENTER_Y,
        "polygons": polygons,
        "lines": lines,
    }

    out_path = pathlib.Path("water_features.json")
    with out_path.open("w", encoding="utf-8") as f:
        json.dump(out, f)
    print(f"wrote {out_path} ({out_path.stat().st_size/1024/1024:.1f} MB)")


if __name__ == "__main__":
    main()
