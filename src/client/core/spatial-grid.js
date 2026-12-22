/** Compact cell lists in input order. Two passes avoid millions of empty JS arrays. */
export function indexCells(count, visit) {
  const starts = new Uint32Array(count + 1);
  visit(cell => { starts[cell + 1]++; });
  for (let i = 1; i <= count; i++) starts[i] += starts[i - 1];
  const indices = new Int32Array(starts[count]);
  const cursor = starts.slice(0, count);
  visit((cell, item) => { indices[cursor[cell]++] = item; });
  return { starts, indices };
}
