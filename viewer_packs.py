"""Build versioned, static 16 km forest packs from the original viewer binaries."""
import json
import math
import os
import struct
import tempfile
from collections import defaultdict
from pathlib import Path


def _group(x, y):
    return f"{x // 4}_{y // 4}"


def _trees(source, dest):
    data = source.read_bytes()
    magic, count = struct.unpack_from("<4sI", data)
    stride = {b"TRE1": 20, b"TRE2": 24}[magic]
    if len(data) != 8 + count * stride:
        raise ValueError("Invalid forest size")
    packs = defaultdict(bytearray)
    ids = defaultdict(bytearray)
    cells = {}
    pack_id = struct.Struct("<I").pack
    coords = struct.Struct(f"<ff{stride - 8}x")
    for i, (x, y) in enumerate(coords.iter_unpack(memoryview(data)[8:])):
        cell = math.floor(x / 4000), math.floor(y / 4000)
        if cell not in cells:
            key = _group(*cell)
            cells[cell] = packs[key], ids[key]
        records, original = cells[cell]
        start = 8 + stride * i
        records.extend(data[start:start + stride])
        original.extend(pack_id(i))
    for key, records in packs.items():
        # A normal TRE payload followed by the original seed IDs for stable jitter.
        with (dest / f"trees_{key}.bin").open("wb") as out:
            out.write(struct.pack("<4sI", magic, len(records) // stride))
            out.write(records)
            out.write(ids[key])
    return sorted(cells)


def _canopy(source, dest):
    data = source.read_bytes()
    magic, version, count = struct.unpack_from("<4sII", data)
    if magic != b"CANO":
        raise ValueError("Invalid canopy")
    offset = 12
    packs = defaultdict(list)
    for _ in range(count):
        cx, cy, nv, nt = struct.unpack_from("<8xff12xII", data, offset)
        end = offset + 36 + nv * 12 + nt * 6 + (nt % 2) * 2
        packs[_group(math.floor(cx / 4000), math.floor(cy / 4000))].append(memoryview(data)[offset:end])
        offset = end
    if offset != len(data):
        raise ValueError("Invalid canopy size")
    for key, records in packs.items():
        with (dest / f"canopy_{key}.bin").open("wb") as out:
            out.write(struct.pack("<4sII", magic, version, len(records)))
            out.writelines(records)
    return sorted(packs)


def index_path(root: Path):
    sources = [root / name for name in ("forest.bin", "canopy.bin")]
    stamp = "-".join(f"{p.stat().st_mtime_ns:x}-{p.stat().st_size:x}" for p in sources)
    target = root / ".viewer-cache" / f"v2-{stamp}"
    return target / "index.json"


def prepare(root: Path):
    sources = [root / name for name in ("forest.bin", "canopy.bin")]
    index = index_path(root)
    target = index.parent
    if not index.is_file():
        print("Building forest packs for the first visit ...", flush=True)
        target.parent.mkdir(exist_ok=True)
        with tempfile.TemporaryDirectory(dir=target.parent) as tmp:
            dest = Path(tmp)
            manifest = dict(cells=_trees(sources[0], dest), canopy=_canopy(sources[1], dest))
            (dest / "index.json").write_text(json.dumps(manifest), encoding="utf8")
            try:
                os.rename(dest, target)
            except OSError:
                if not index.is_file():
                    raise
    return index.relative_to(root).as_posix()
