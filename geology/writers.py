"""Fault line binary writer."""
from __future__ import annotations

import struct
from pathlib import Path
from typing import Mapping

import numpy as np


def write_lines(out: Path, *, magic: bytes, groups: Mapping[int, np.ndarray]) -> None:
    """Write a line binary in the FLT1 layout (one group per type idx)."""
    assert len(magic) == 4
    keys = sorted(groups.keys())
    with out.open("wb") as f:
        f.write(magic)
        f.write(struct.pack("<I", len(keys)))
        for k in keys:
            verts = groups[k].astype(np.float32, copy=False)
            assert verts.ndim == 2 and verts.shape[1] == 3 and len(verts) % 2 == 0, \
                "lines must be paired vertices (n even, shape (n,3))"
            f.write(struct.pack("<B3x", k & 0xFF))         # 1 byte type, 3 bytes pad
            f.write(struct.pack("<I", len(verts)))
            f.write(verts.tobytes())
