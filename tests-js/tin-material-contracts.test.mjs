import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const sourceUrl = new URL('../src/tin/tin-material.js', import.meta.url);

test('Natural shader gates procedural palettes by contributing surface', async () => {
  const source = await readFile(sourceUrl, 'utf8');

  assert.match(source, /if \(wgt\.x > 0\.0\) albedo \+= wgt\.x \* rockAlbedo/);
  assert.match(source, /if \(wgt\.y > 0\.0\) \{\s*vec3 farm = fieldColor/);
  assert.match(source, /if \(wgt\.z > 0\.0\) albedo \+= wgt\.z \* forestFloor/);
  assert.match(source, /if \(wgt\.w > 0\.0\) albedo \+= wgt\.w \* heathAlbedo/);
});

test('Natural shader shares micro-height and hard-skips zero-detail work', async () => {
  const source = await readFile(sourceUrl, 'utf8');

  assert.match(source, /if \(detail > 0\.0\) \{\s*microH = surfHeight\(vWorld, wgt\);\s*N = bumpNormal[^;]+microH\);/);
  assert.match(source, /float aoRaw = [^;]+microH\)\);/);
  assert.doesNotMatch(source, /float aoRaw = [^;]+surfHeight/);
  assert.match(source, /if \(detail > 0\.0\) \{[\s\S]*?float cx = _fbm[\s\S]*?float cy = _fbm/);
});

test('Natural shader omits the unused duplicate smooth ramp helper', async () => {
  const source = await readFile(sourceUrl, 'utf8');

  assert.doesNotMatch(source, /vec3 rampSmooth\s*\(/);
});

test('modes 0-3 can compile without the Natural function graph', async () => {
  const source = await readFile(sourceUrl, 'utf8');

  assert.match(source, /#ifndef TIN_DISABLE_REALISTIC\s+float _hash3/);
  assert.match(source, /defines: realisticEnabled \? \{\} : \{ TIN_DISABLE_REALISTIC: 1 \}/);
});
