"""Polygon rings and zero-based palette IDs for the geology rasterizer."""
from dataclasses import dataclass


Ring = list[tuple[float, float]]


@dataclass
class PreparedPoly:
    rings: list[Ring]            # rings[0] = outer, rings[1:] = holes
    rock_id: int
