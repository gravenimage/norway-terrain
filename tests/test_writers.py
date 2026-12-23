"""Tests for FLT1 fault lines."""
from __future__ import annotations
import struct

import numpy as np
from rasterio.transform import from_origin
from shapely.geometry import LineString

import geology_fetch
from geology import writers


def test_write_lines_binary(tmp_path):
    groups = {
        0: np.array([[0.0, 0.0, 0.0], [1.0, 1.0, 0.0]], dtype=np.float32),
        2: np.array([[2.0, 2.0, 0.0], [3.0, 3.0, 0.0]], dtype=np.float32),
    }
    out = tmp_path / "f.bin"
    writers.write_lines(out, magic=b"FLT1", groups=groups)
    data = out.read_bytes()
    assert data[:4] == b"FLT1"
    n = struct.unpack_from("<I", data, 4)[0]
    assert n == 2


def test_fault_segments_follow_dem_and_use_centred_xy(tmp_path, monkeypatch):
    monkeypatch.setattr(geology_fetch, "ROOT", tmp_path)
    line = LineString([(100, 200), (105, 195), (110, 190)])
    dem = np.array([[10, 12], [16, 18]], dtype=np.float32)
    geology_fetch._build_fault_layer(
        [(line, {"OBJTYPE": "Skyveforkastning"})], dem, from_origin(100, 200, 10, 10),
        dem_w=2, dem_h=2, cx_off=105, cy_off=195,
    )
    data = (tmp_path / "faults.bin").read_bytes()
    assert struct.unpack_from("<4sIB3xI", data) == (b"FLT1", 1, 1, 4)
    np.testing.assert_allclose(
        np.frombuffer(data, dtype="<f4", offset=16).reshape(-1, 3),
        [[-5, 5, 10], [0, 0, 14], [0, 0, 14], [5, -5, 18]],
    )
