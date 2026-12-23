// A loaded detail tile is a continuous ground mesh. Test a vertical
// cross-section through it against the entire cone of rays to a distant cell.
// All intersected grid squares must clear the highest ray. A low vertex,
// missing square or tile edge makes the test fail open.
export function hiddenByTerrain(tile, eye, cell, top, exag) {
  const { floorZ, size } = tile.surface;
  if (!floorZ) return false;
  const dx = cell.cx-eye.x, dy = cell.cy-eye.y;
  const alongX = Math.abs(dx) >= Math.abs(dy);
  const axis = alongX ? dx : dy;
  const side = alongX ? dy : dx;
  const near = Math.abs(axis)-cell.radius;
  if (near <= 1200) return false;
  const far = Math.abs(axis)+cell.radius;
  const lo = (side-cell.radius) / (side < cell.radius ? near : far);
  const hi = (side+cell.radius) / (side > -cell.radius ? near : far);
  const across = alongX ? eye.y-tile.y0 : eye.x-tile.x0;
  const origin = alongX ? eye.x-tile.x0 : eye.y-tile.y0;
  const count = Math.sqrt(floorZ.length);
  const scale = count / size;
  const slope = Math.max(0, top-eye.z)/near;
  for (let depth = 400; depth < near && depth <= 1600; depth *= 2) {
    const u = Math.floor((origin + Math.sign(axis)*depth)*scale);
    const first = Math.floor((across + lo*depth - 1)*scale);
    const last = Math.floor((across + hi*depth + 1)*scale);
    if (u < 0 || u >= count || first < 0 || last >= count) continue;
    const limit = (eye.z + slope*depth + 8)/exag;
    let blocked = true;
    for (let v = first; v <= last; v++) {
      const min = floorZ[alongX ? v*count+u : u*count+v];
      if (!Number.isFinite(min) || min <= limit) { blocked = false; break; }
    }
    if (blocked) return true;
  }
  return false;
}
