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

test('Natural shader shares one aperiodic map-space ecology field', async () => {
  const source = await readFile(sourceUrl, 'utf8');

  assert.match(source, /vec4 ecologyField\(vec2 xy\)/);
  assert.match(source, /vec4 eco = ecologyField\(vWorld\.xy\)/);
  assert.match(source, /surfaceWeights\(zReal, slope, eco\)/);
  assert.match(source, /realisticAlbedo\(zReal, wgt, vWorld, eco, sunExp, wet, albedoDetail\)/);
  assert.match(source, /ECO_ROT \* p \* 2\.03/);
  assert.match(source, /float albedoDetail = 1\.0 - smoothstep\(800\.0, 3200\.0, camDist\)/);
});

test('Natural shader keeps generated crop parcels off ordinary hillsides', async () => {
  const source = await readFile(sourceUrl, 'utf8');

  assert.match(source, /smoothstep\(0\.018, 0\.075, slope\)/);
  assert.doesNotMatch(source, /smoothstep\(0\.055, 0\.15, slope\)/);
  assert.match(source, /float sunExp = dot\(Neco\.xy, normalize\(uSun\.xy\)\)/);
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
