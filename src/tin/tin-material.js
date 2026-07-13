/**
 * @file One ShaderMaterial for the whole TIN mesh: barycentric wireframe, flat
 * per-triangle material colors, and fill/wire/fill+wire modes. Imports THREE via the
 * bare 'three' specifier, resolved by tin.html's import map at runtime (same CDN
 * importmap as viewer.html) — not node-tested, matching tin-source.js. See
 * docs/plans/2026-07-04-tin-wireframe/00-overview.md (material table) and
 * 04-client-viewer.md (D3) for the authoritative palette and uniform contract.
 */

import * as THREE from 'three';
import { roadMaskUniformsGLSL, roadMaskFunctionGLSL } from '../client/shaders/road-mask-glsl.js';

// Material table, indices 0..11 (see 00-overview.md plus USER-REPORTED ISSUE #5:
// mat 11 = SEA, added by the concurrent pipeline change for flat z=0 ocean on
// TIN1 tiles). uPalette is a fixed vec3[12] uniform array; the skirt material
// (255) is special-cased directly in the fragment shader rather than looked up
// through the palette.
const MATERIAL_COLORS = [
  '#56637a', // 0  TERRAIN
  '#ff5252', // 1  ROAD_MOTORWAY
  '#ff8a3d', // 2  ROAD_TRUNK
  '#ffc94d', // 3  ROAD_PRIMARY
  '#e8e04a', // 4  ROAD_SECONDARY
  '#b9d94a', // 5  ROAD_TERTIARY
  '#a07850', // 6  ROAD_BANK
  '#3d9df2', // 7  WATER_LAKE
  '#4dc3ff', // 8  WATER_RIVER
  '#7adfff', // 9  WATER_STREAM
  '#6a8f5f', // 10 WATER_BANK
  '#2e4560', // 11 SEA (dim blue-grey wireframe line colour)
];

/**
 * Converts a "#rrggbb" string to a [r, g, b] triple in 0..1, matching THREE.Color's
 * own sRGB-hex parsing convention closely enough for flat wireframe/fill swatches.
 */
function hexToRgb01(hex) {
  const v = parseInt(hex.slice(1), 16);
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
}

/**
 * Vertex shader: applies the exaggeration uniform to z only (position.xy is already
 * centred, unexaggerated world space from tin-geometry.js), passes barycentric,
 * material, world position, and flat normal to the fragment stage, and includes the
 * logdepth chunks exactly like terrain-shader.js for parity with the regular viewer.
 */
export const tinVertexShader = String.raw`
#include <common>
#include <logdepthbuf_pars_vertex>
attribute vec3 bary;
attribute float matv;
uniform float uExag;
varying vec3 vBary;
varying float vMat;
varying vec3 vWorld;
varying vec3 vNormal;
void main() {
  vBary = bary;
  vMat = matv;
  vNormal = normal;
  vec3 pos = vec3(position.xy, position.z * uExag);
  vWorld = pos;
  gl_Position = projectionMatrix * viewMatrix * vec4(pos, 1.0);
  #include <logdepthbuf_vertex>
}
`;

/**
 * Fragment shader: barycentric-edge wireframe via fwidth, per-triangle flat material
 * color from a 12-entry palette uniform, lambert fill shading using the flat normal
 * (not exaggeration-rescaled — acceptable for this phase per 04-client-viewer.md),
 * skirt (material 255) hidden in wire-only mode, and distance fog matching
 * terrain-shader.js's fog mix. uMode 3 ("shaded") is additive — modes 0/1/2 (wire/
 * fill/fill+wire) keep their exact prior code paths and baked-normal lighting;
 * shaded mode ports the Rogaland palette from src/client/shaders/terrain-shader.js
 * (ramp/rock/snow/sea) using a per-fragment normal from screen-space derivatives of
 * vWorld (dFdx/dFdy, computed AFTER exaggeration — see 06-shaded-viewer.md "Design
 * decisions"), and paints roads (mats 1-5) with asphalt + centre/edge lines looked
 * up via the road grid textures built by tin-roadgrid.js, reusing road-mask-glsl.js's
 * low-level segment-distance helpers verbatim.
 */
export const tinFragmentShader = String.raw`
precision highp float;
#include <common>
#include <logdepthbuf_pars_fragment>
uniform float uMode; // 0 wire-only, 1 fill, 2 fill+wire, 3 shaded, 4 realistic
uniform vec3 uPalette[12];
uniform vec3 uFogColor;
uniform float uFogNear;
uniform float uFogFar;
uniform vec3 uSun;
uniform float uExag;
uniform float uBumpStrength; // realistic mode: global procedural-bump intensity (0 = off)
uniform float uStyle;        // realistic mode preset: 0 Natural,1 Rugged,2 Lush,3 Arid,4 Matte
uniform sampler2D uForestTex; // forest coverage map (R, 0..1) from forest.bin seed density
uniform vec4 uForestBBox;     // (originX, originY, sizeX, sizeY) centred world metres
uniform float uForestReady;   // 0 until the coverage map is built + uploaded
uniform float uForestShow;    // gated by the forest/trees checkbox
varying vec3 vBary;
varying float vMat;
varying vec3 vWorld;
varying vec3 vNormal;

vec3 palette(int m) {
  for (int i = 0; i < 12; i++) {
    if (m == i) return uPalette[i];
  }
  return uPalette[0];
}

// ----- shaded-mode terrain palette, ported verbatim from terrain-shader.js -----
vec3 ramp(float zReal){
  vec3 c0 = vec3(0.07, 0.26, 0.10); //   0– 30 m  emerald coastal forest
  vec3 c1 = vec3(0.10, 0.28, 0.11); //  30–100 m  deep forest green
  vec3 c2 = vec3(0.16, 0.28, 0.13); // 100–200 m  mossy green, browner
  vec3 c3 = vec3(0.18, 0.24, 0.13); // 200–320 m  dark heath (olive-brown)
  vec3 c4 = vec3(0.20, 0.21, 0.15); // 320–400 m  peat/heath, hint of purple
  if (zReal <  30.0) return c0;
  if (zReal < 100.0) return c1;
  if (zReal < 200.0) return c2;
  if (zReal < 320.0) return c3;
  return c4;
}

// Full terrain-shader.js palette pipeline (ramp + bare-granite slope mix + high-altitude
// snow + a convincing z~0 "sea" sheet), pre-lambert. Used for mat 0 TERRAIN, mat 6
// ROAD_BANK (banks ARE terrain — the slope term makes cut faces go rocky automatically),
// mat 255 SKIRT (so seams stay invisible in shaded mode), and as the base for mat 10
// WATER_BANK's wet-gravel blend.
vec3 terrainRamp(float zReal, float slope, vec3 N){
  vec3 base = ramp(zReal);
  vec3 rockLo = vec3(0.48, 0.49, 0.50); // wet/mossy granite low down
  vec3 rockHi = vec3(0.66, 0.68, 0.70); // pale Preikestolen / Kjerag granite
  vec3 rockCol = mix(rockLo, rockHi, smoothstep(150.0, 600.0, zReal));
  float rockMix = smoothstep(0.20, 0.50, slope);
  base = mix(base, rockCol, rockMix);
  vec3 snow = vec3(0.94, 0.96, 0.99);
  float snowAlt   = smoothstep(380.0, 470.0, zReal);
  float snowSlope = 1.0 - smoothstep(0.28, 0.55, slope);
  float snowF = snowAlt * snowSlope;
  base = mix(base, snow, snowF);
  // No ocean layer on the TIN (00-overview.md non-goals); paint the z=0 sheet as sea
  // wherever a near-flat triangle sits at/near sea level, per 06-shaded-viewer.md.
  if (zReal < 0.5 && N.z > 0.995) base = vec3(0.10, 0.18, 0.28);
  return base;
}

// =====================================================================
// Realistic mode (uMode 4): procedural value-noise FBM drives per-surface
// bump-mapping (rock / forest / grass-scrub) + colour mottling, over a
// smoothed elevation ramp and hemispheric lighting. All texture-free
// (no UVs/tangents on the TIN) — noise is evaluated at world position.
// Additive: modes 0-3 above are untouched.
// =====================================================================
#ifndef TIN_DISABLE_REALISTIC
float _hash3(vec3 p){
  p = fract(p * 0.3183099 + vec3(0.1, 0.2, 0.3));
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
// Trilinearly-interpolated value noise, smootherstep-faded.
float _vnoise(vec3 p){
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float n000 = _hash3(i + vec3(0.0, 0.0, 0.0));
  float n100 = _hash3(i + vec3(1.0, 0.0, 0.0));
  float n010 = _hash3(i + vec3(0.0, 1.0, 0.0));
  float n110 = _hash3(i + vec3(1.0, 1.0, 0.0));
  float n001 = _hash3(i + vec3(0.0, 0.0, 1.0));
  float n101 = _hash3(i + vec3(1.0, 0.0, 1.0));
  float n011 = _hash3(i + vec3(0.0, 1.0, 1.0));
  float n111 = _hash3(i + vec3(1.0, 1.0, 1.0));
  float nx00 = mix(n000, n100, f.x);
  float nx10 = mix(n010, n110, f.x);
  float nx01 = mix(n001, n101, f.x);
  float nx11 = mix(n011, n111, f.x);
  return mix(mix(nx00, nx10, f.y), mix(nx01, nx11, f.y), f.z);
}
// 4-octave fractal Brownian motion, returns ~0..1.
float _fbm(vec3 p){
  float a = 0.5, s = 0.0;
  for (int o = 0; o < 4; o++){ s += a * _vnoise(p); p *= 2.02; a *= 0.5; }
  return s;
}
// 2-D cell hash, 0..1 — used by the cheaper horizontal ecology noise and to
// give each farm field its own crop tint.
float _hash2(vec2 p){
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

// Natural communities are laid out in map space: drainage and heath management
// follow ridges/hollows, not the exaggerated Z axis. Rotating and translating
// every octave removes the nested grid rhythm of the old 3-D FBMs. Two broad
// octaves drive the domain warp, while three unequal octaves describe the
// ecological patches. This complete shared field costs less than two old FBMs.
const mat2 ECO_ROT = mat2(0.80, -0.60, 0.60, 0.80);
float _vnoise2(vec2 p){
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float a = _hash2(i);
  float b = _hash2(i + vec2(1.0, 0.0));
  float c = _hash2(i + vec2(0.0, 1.0));
  float d = _hash2(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
float _fbm2wide(vec2 p){
  float s = 0.64 * _vnoise2(p);
  p = ECO_ROT * p * 2.07 + vec2(17.1, 31.7);
  s += 0.36 * _vnoise2(p);
  return s;
}
float _fbm2r(vec2 p){
  float s = 0.57 * _vnoise2(p);
  p = ECO_ROT * p * 2.03 + vec2(19.1, 7.7);
  s += 0.28 * _vnoise2(p);
  p = ECO_ROT * p * 2.11 + vec2(-11.3, 23.9);
  s += 0.15 * _vnoise2(p);
  return s;
}

// x/y: broad maritime/drainage drift and the warp vector; z: ~300 m terrain
// mosaic; w: nested ~95 m heath-age/scrub structure. The 520 m domain warp
// makes patches asymmetric and ridge-like instead of a field of equal blobs.
vec4 ecologyField(vec2 xy){
  vec2 q = xy * 0.00072;
  float wx = _fbm2wide(q + vec2(13.1, 7.3));
  float wy = _fbm2wide(ECO_ROT * q + vec2(-9.7, 21.9));
  vec2 p = xy + (vec2(wx, wy) - 0.5) * 520.0;
  float meso = _fbm2r(p * 0.0034 + vec2(5.4, 23.2));
  float scrub = _fbm2r(ECO_ROT * p * 0.0105 + vec2(37.1, -8.6));
  return vec4(wx, wy, meso, scrub);
}

// Jæren-style field patchwork. The flat coastal plain south of Stavanger is a
// mosaic of ~200 m irregular fields — dairy pasture (fresh to deep green),
// golden hay, dark chocolate ploughed soil, the odd rapeseed yellow — divided
// by meandering boundaries. Partition world XY into domain-warped cells and
// give each a distinct flat crop colour; this is the LONG-SCALE variation the
// fine per-fragment noise couldn't provide, so flat farmland stops reading as
// one uniform green at altitude.
vec3 fieldColor(vec2 xy, vec4 eco){
  // Irregular fields via jittered Voronoi: each pixel belongs to the nearest
  // randomly-placed field centre, so fields are irregular convex polygons of
  // varying size — never a square tessellation. A domain warp waves the shared
  // borders so they aren't dead straight. FIELD ~ mean field spacing.
  float FIELD = 230.0;
  vec2 warp = eco.xy - 0.5;
  vec2 p = (xy + warp * 190.0) / FIELD;
  vec2 n = floor(p);
  vec2 fp = fract(p);
  float md = 8.0;
  vec2 id = n;
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 g = vec2(float(i), float(j));
      // jittered feature point in neighbour cell (full-cell jitter = irregular)
      vec2 o = vec2(_hash2(n + g + 0.13), _hash2(n + g + 41.7));
      vec2 r = g + o - fp;
      float d = dot(r, r);
      if (d < md) { md = d; id = n + g; }
    }
  }
  float rr  = _hash2(id + 3.1);
  float rr2 = _hash2(id + 7.3);
  vec3 pastureLite = vec3(0.29, 0.39, 0.16);
  vec3 pastureMid  = vec3(0.22, 0.32, 0.14);
  vec3 pastureDeep = vec3(0.16, 0.25, 0.12);
  vec3 hay         = vec3(0.46, 0.41, 0.24);
  vec3 ploughed    = vec3(0.17, 0.125, 0.10);
  vec3 rapeseed    = vec3(0.55, 0.51, 0.19);
  vec3 c;
  if      (rr < 0.40) c = mix(pastureLite, pastureMid, rr2);
  else if (rr < 0.62) c = mix(pastureMid, pastureDeep, rr2);
  else if (rr < 0.80) c = mix(pastureLite, pastureMid, rr2) * 1.04; // fresh pasture
  else if (rr < 0.90) c = mix(hay, hay * vec3(0.9, 0.85, 0.7), rr2);
  else if (rr < 0.975) c = ploughed;
  else                 c = rapeseed;
  c *= 0.96 + 0.08 * eco.w;                          // correlated within-field drift
  return c;
}

// Trollskog forest floor: deep damp moss dominant, dark humus/needle litter,
// rust blueberry understory, occasional grey mossy rock — dark and green,
// nothing like the bright farmland. Calibrated from Norwegian birch/pine/spruce
// forest-floor photographs.
vec3 forestFloor(vec3 wp, vec4 eco, float albedoDetail){
  vec3 mossDeep = vec3(0.080, 0.135, 0.075);
  vec3 mossLite = vec3(0.140, 0.220, 0.110);
  vec3 litter   = vec3(0.155, 0.120, 0.080);
  vec3 rustUnd  = vec3(0.235, 0.155, 0.095);
  vec3 mossRock = vec3(0.245, 0.270, 0.235);
  float grainRaw = _vnoise2(ECO_ROT * wp.xy * 0.085 + vec2(61.0, 19.0));
  float grain = mix(0.5, grainRaw, albedoDetail);
  float damp = clamp(0.45 * eco.x + 0.35 * eco.z + 0.20 * eco.y, 0.0, 1.0);
  vec3 moss = mix(mossDeep, mossLite, 0.35 + 0.45 * grain);
  vec3 c = mix(litter, moss, 0.48 + 0.38 * damp);
  c = mix(c, rustUnd, (1.0 - damp) * (0.04 + 0.10 * eco.w));
  c = mix(c, mossRock, 0.05 * smoothstep(0.66, 0.94, grain));
  return c;
}

// Treetop canopy albedo, painted where the forest-coverage map is dense — this
// is the forest *mass* rendered on the terrain surface itself (zero geometry),
// so woods read an order of magnitude denser than the instanced 3D trees could
// afford. clump (the ~9 m crown-blob noise) is shared with the canopy bump so
// sunlit crowns and shaded gaps line up. Species drift adds warm pine/larch.
vec3 canopyAlbedo(vec3 wp, float clump, vec4 eco){
  vec3 conDark = vec3(0.055, 0.095, 0.055); // shaded spruce crown / gap
  vec3 conMid  = vec3(0.105, 0.165, 0.085);
  vec3 conLite = vec3(0.180, 0.245, 0.130); // sunlit crown
  vec3 c = mix(conDark, conMid, smoothstep(0.30, 0.60, clump));
  c = mix(c, conLite, smoothstep(0.60, 0.86, clump) * 0.8);
  float species = clamp(0.60 * eco.x + 0.40 * eco.y, 0.0, 1.0);
  c = mix(c, c * vec3(1.10, 1.01, 0.78), smoothstep(0.58, 0.9, species) * 0.12);
  c = mix(c, c * vec3(0.88, 0.94, 0.90), smoothstep(0.42, 0.12, species) * 0.16);
  return c;
}

// Per-surface blend weights (rock, forest, heath/grass), ~summing to 1.
// SW Rogaland reality (Ålgård hills ~94-330 m): thin glacial soil over hard
// gneiss/migmatite sheds off any irregularity, so bare lichen-blotched rock
// breaks through as soon as terrain steepens or tops out — the hills are LOW
// but bald on top, and grass/heath thins to patches (not a uniform blanket)
// wherever the ground opens up. Rock therefore comes from steepness + a low
// bald-top term + a mesoscale noise "breakthrough" whose threshold drops as
// the ground gets steeper/higher (thinner soil -> more rock showing).
// Per-surface blend weights: vec4(rock, farmland, forest, heath). Heath is the
// DEFAULT upland vegetation (keeps the exposed Ålgård hills heath+rock), farmland
// is only genuinely flat+low ground, and forest is patchy sheltered stands on
// low-mid moderate slopes — which also keeps the ground beneath wooded slopes
// off the farmland look.
vec4 surfaceWeights(float zReal, float slope, vec4 eco){
  float rockSlope = smoothstep(0.07, 0.38, slope);
  // Bald rock emerges gradually from mid elevation and only dominates high up
  // (inland tree line ~500-600 m). Low coastal hills stay heath-dominant, with
  // rock breaking through from slope + patch terms, not blanket elevation.
  float baldAlt   = smoothstep(300.0, 560.0, zReal);
  float soilThin = clamp(0.82 * rockSlope + 0.45 * baldAlt + 0.26 * (eco.z - 0.5), 0.0, 1.0);
  float rock = smoothstep(0.18, 0.82, soilThin);
  float veg = 1.0 - rock;
  // Farmland: genuinely flat + low (Jæren, valley floors).
  float farmSuit = (1.0 - smoothstep(0.018, 0.075, slope))
                   * (1.0 - smoothstep(115.0, 235.0, zReal));
  float farm = veg * 0.94 * smoothstep(0.12, 0.88, farmSuit);
  float rem = veg - farm;
  // Forest: patchy stands on sheltered low-mid moderate slopes below the tree
  // line; a low-frequency mask makes discrete woods interleaved with open heath.
  float forestZone = (1.0 - smoothstep(310.0, 470.0, zReal))
                     * smoothstep(0.025, 0.14, slope) * (1.0 - smoothstep(0.42, 0.68, slope));
  float forestClimate = smoothstep(0.18, 0.82,
    0.50 * eco.x + 0.30 * eco.y + 0.20 * eco.z);
  float forest = rem * forestZone * mix(0.12, 0.74, forestClimate);
  float heath = rem - forest;
  return vec4(rock, farm, forest, heath);
}

// Composite micro-relief height (0..1), frequency per surface: rock craggy,
// farmland near-flat/fine, forest floor mossy lumps, heath tussock.
float surfHeight(vec3 wp, vec4 wgt){
  float coarse = _vnoise2(wp.xy * 0.075 + vec2(17.0, 83.0));
  float fine = _vnoise2(ECO_ROT * wp.xy * 0.21 + vec2(73.0, 19.0));
  float fineMix = dot(wgt, vec4(0.55, 0.08, 0.32, 0.62));
  return mix(coarse, fine, clamp(fineMix, 0.0, 1.0));
}

// Bump-map: tilt the geometric normal N by the world-space gradient of
// surfHeight, amplitude per surface (rock strongest, farmland flattest).
vec3 bumpNormal(vec3 N, vec3 wp, vec4 wgt, float amp, float h){
  if (amp <= 0.0) return N;
  float e = 0.6; // metres
  float hx = surfHeight(wp + vec3(e, 0.0, 0.0), wgt);
  float hy = surfHeight(wp + vec3(0.0, e, 0.0), wgt);
  vec2 g = vec2(hx - h, hy - h) / e;
  float a = amp * (wgt.x * 2.4 + wgt.y * 0.5 + wgt.z * 1.1 + wgt.w * 0.9);
  return normalize(N - vec3(g * a, 0.0));
}

// Realistic albedo — palette calibrated from photographs of Edlandsfjellet /
// the Ålgård hills (autumn). The open heath there is NOT emerald: it is a warm
// tapestry of rust-brown Calluna, ochre Molinia grass, olive crowberry and
// occasional crimson bilberry, threaded with pale glacially-rounded gneiss.
// sunExp (-1..1, +ve = faces the sun) dries the vegetation to ochre/rust and
// warms the rock; wet (0..1, boggy hollows) greens and darkens it.
vec3 rockAlbedo(float zReal, vec3 wp, float sunExp, float albedoDetail){
  // --- rock: pale bleached gneiss knobs, lichen-blotched, prominent ---
  vec3 rockDamp = vec3(0.26, 0.28, 0.29); // damp / shadowed, cool
  vec3 rockPale = vec3(0.58, 0.585, 0.56); // sun-bleached knob
  float rbandRaw = _fbm(wp * 0.09 + 7.0); // mesoscale banding / migmatite streaks
  float rband = mix(0.5, rbandRaw, 0.35 + 0.65 * albedoDetail);
  vec3 rock = mix(rockDamp, rockPale, smoothstep(0.22, 0.8, rband));
  float lich = _fbm(wp * 0.55 + 3.0);     // fine crustose lichen
  rock = mix(rock, vec3(0.55, 0.50, 0.32), smoothstep(0.56, 0.9, lich) * 0.55 * albedoDetail); // ochre map lichen
  float dampLichen = 1.0 - smoothstep(0.10, 0.44, lich);
  rock = mix(rock, vec3(0.29, 0.36, 0.32), dampLichen * 0.5 * albedoDetail); // grey-green damp
  rock += (rband - 0.5) * 0.06; // extra tonal spread so it never reads as a flat sheet
  rock = mix(rock, rock * vec3(1.05, 1.0, 0.92), clamp(sunExp, 0.0, 1.0) * 0.28); // sunlit warmth
  // Only the genuinely high fell-tops get a touch paler (crustose lichen), and
  // gently — no near-white boost that would masquerade as snow.
  rock = mix(rock, rock * vec3(1.06, 1.07, 1.06), smoothstep(430.0, 640.0, zReal) * 0.3);
  return rock;
}

vec3 heathAlbedo(vec3 wp, vec4 eco, float sunExp, float wet, float albedoDetail){
  // Maritime late-summer heath is one low-chroma olive/umber family. Drainage
  // and time since management move continuously through that family; colour is
  // no longer selected by independent thresholded noise masks.
  vec3 calluna = vec3(0.290, 0.235, 0.155); // dry mature heather / peat
  vec3 molinia = vec3(0.340, 0.310, 0.180); // young/intermediate purple moor-grass
  vec3 dampHeath = vec3(0.180, 0.215, 0.140);
  vec3 bog = vec3(0.120, 0.160, 0.120);
  vec3 coarseScrub = vec3(0.205, 0.210, 0.135);
  vec3 heatherBloom = vec3(0.270, 0.190, 0.245);

  float moisture = clamp(0.44 * eco.x + 0.36 * eco.z + 0.20 * eco.y
                         + 0.38 * wet - 0.08 * max(sunExp, 0.0), 0.0, 1.0);
  float age = smoothstep(0.10, 0.90, eco.w);
  float young = 1.0 - smoothstep(0.28, 0.58, age);
  float old = smoothstep(0.58, 0.90, age);

  vec3 dryCommunity = mix(calluna, molinia, 0.18 + 0.38 * young);
  dryCommunity = mix(dryCommunity, coarseScrub, old * 0.24);
  vec3 wetCommunity = mix(dampHeath, bog,
    smoothstep(0.52, 0.90, moisture) * (0.45 + 0.55 * wet));
  vec3 veg = mix(dryCommunity, wetCommunity,
    smoothstep(0.18, 0.82, moisture) * 0.72);

  // Purple is a sparse seasonal cast across older, drier heather—not a new
  // species-colour island. Fine noise only changes value by a few percent.
  float bloom = 0.10 * smoothstep(0.58, 0.92, 0.55 * age + 0.45 * eco.y)
                * (1.0 - 0.50 * moisture);
  veg = mix(veg, heatherBloom, bloom);
  float grain = _vnoise2(ECO_ROT * wp.xy * 0.14 + vec2(29.0, 71.0));
  veg *= 1.0 + (grain - 0.5) * 0.08 * albedoDetail;

  // Exposure and wetness alter value more than hue, then a common neutral-olive
  // veil binds neighbouring communities together under maritime light.
  veg = mix(veg, veg * vec3(1.035, 1.015, 0.95), max(sunExp, 0.0) * 0.12);
  veg = mix(veg, bog, wet * 0.34);
  float luma = dot(veg, vec3(0.2126, 0.7152, 0.0722));
  veg = mix(vec3(luma), veg, 0.90);
  veg = mix(veg, vec3(0.225, 0.225, 0.165), 0.06);
  return veg;
}

vec3 realisticAlbedo(float zReal, vec4 wgt, vec3 wp, vec4 eco, float sunExp, float wet, float albedoDetail){
  // Evaluate only surfaces which actually contribute. The shared ecology field
  // has already paid for the macro structure, and absent palettes do no work.
  vec3 albedo = vec3(0.0);
  if (wgt.x > 0.0) albedo += wgt.x * rockAlbedo(zReal, wp, sunExp, albedoDetail);
  if (wgt.y > 0.0) {
    vec3 farm = fieldColor(wp.xy, eco);
    farm = mix(farm, farm * vec3(0.86, 0.95, 0.9), wet * 0.4);
    albedo += wgt.y * farm;
  }
  if (wgt.z > 0.0) albedo += wgt.z * forestFloor(wp, eco, albedoDetail);
  if (wgt.w > 0.0) albedo += wgt.w * heathAlbedo(wp, eco, sunExp, wet, albedoDetail);
  // A very mild shared grade keeps surface boundaries ecological rather than
  // reading as unrelated swatches, while preserving rock/field value contrast.
  float luma = dot(albedo, vec3(0.2126, 0.7152, 0.0722));
  albedo = mix(vec3(luma), albedo, 0.90);
  return albedo;
}
#endif

${roadMaskUniformsGLSL}
${roadMaskFunctionGLSL}

// Raw (unsigned) distance from world-space point p to the nearest road centreline
// segment in the grid, reusing road-mask-glsl.js's cell-scan and distance helpers
// verbatim; unlike roadFootprintHalfWidth this returns the distance itself (needed
// for lane-marking bands), not a halfW/-1 classification.
float roadCentreDist(vec2 p) {
  if (uRoadReady < 0.5) return 1e9;
  vec2 cf = (p - uRoadOrigin) / uRoadCell;
  vec2 cellF = floor(cf);
  float minDist = 1e9;
  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      vec2 c = cellF + vec2(float(dx), float(dy));
      if (c.x < 0.0 || c.y < 0.0 || c.x >= uRoadGridDims.x || c.y >= uRoadGridDims.y) continue;
      vec2 cellUV = vec2((c.x + 0.5) / uRoadGridDims.x, (c.y + 0.5) / uRoadGridDims.y);
      vec2 hdr = texture2D(uRoadGrid, cellUV).rg;
      float off = hdr.r;
      float cnt = hdr.g;
      for (int k = 0; k < 128; k++) {
        if (float(k) >= cnt) break;
        float ri = off + float(k);
        vec2 ruv = _roadMaskRefUV(ri);
        vec4 s = texture2D(uRoadRefs, ruv);
        float d = _roadMaskDistSeg(p, s.xy, s.zw);
        if (d < minDist) minDist = d;
      }
    }
  }
  return minDist;
}

// Road corridor paint (mats 1..5): asphalt base by class, dashed-simplified-to-solid
// yellow centre line on classes 0-3 (NOT tertiary, class 4 — see 06-shaded-viewer.md),
// white edge lines on all classes, and a gravel shoulder blend beyond the edge line.
// halfW per class mirrors ROAD_HALF_W (00-overview.md road constants / tin-roadgrid.js).
vec3 roadPaint(int cls, vec2 worldXY) {
  float halfW = (cls == 0) ? 6.5 :
                (cls == 1) ? 5.0 :
                (cls == 2) ? 4.0 :
                (cls == 3) ? 3.25 : 2.75;
  vec3 asphalt = (cls == 0 || cls == 1) ? vec3(0.1843, 0.1882, 0.2000) :
                 (cls == 2)             ? vec3(0.2118, 0.2196, 0.2275) :
                 (cls == 3)             ? vec3(0.2275, 0.2353, 0.2392) :
                                          vec3(0.2471, 0.2510, 0.2471);
  // Per-metre hash grain, lifted from terrain-shader.js's road grain (lines 241-242).
  float grain = fract(sin(dot(floor(worldXY), vec2(12.9898, 78.233))) * 43758.5453);
  asphalt *= (0.92 + 0.16 * grain);

  vec3 col = asphalt;
  bool ready = uRoadReady > 0.5;
  if (ready) {
    float dCentre = roadCentreDist(worldXY);
    float aa = max(fwidth(dCentre), 0.02);
    if (cls < 4) {
      float centreT = 1.0 - smoothstep(0.09, 0.09 + aa, dCentre);
      col = mix(col, vec3(0.8471, 0.7255, 0.2510), centreT);
    }
    float edgeLo = halfW - 0.45;
    float edgeHi = halfW - 0.30;
    float edgeT = clamp(
      smoothstep(edgeLo - aa, edgeLo + aa, dCentre) - smoothstep(edgeHi - aa, edgeHi + aa, dCentre),
      0.0, 1.0);
    col = mix(col, vec3(0.8510, 0.8549, 0.8471), edgeT);
    float shoulderT = smoothstep(edgeHi - aa, edgeHi + aa, dCentre);
    col = mix(col, vec3(0.4157, 0.4039, 0.3686), shoulderT);
  }
  return col;
}

void main() {
  #include <logdepthbuf_fragment>
  int m = int(vMat + 0.5);
  bool isSkirt = (m == 255);
  vec3 base = isSkirt ? vec3(0.08) : palette(m);

  float minBary = min(vBary.x, min(vBary.y, vBary.z));
  float w = max(fwidth(minBary), 1e-6);
  float edge = 1.0 - smoothstep(0.0, 1.5, minBary / w);

  vec3 col;
  if (uMode < 0.5) {
    // Wire-only: skirts never draw, and only the near-edge fragments survive.
    if (isSkirt) discard;
    if (edge < 0.01) discard;
    col = base;
  } else if (uMode < 2.5) {
    float diff = clamp(dot(normalize(vNormal), normalize(uSun)), 0.0, 1.0);
    vec3 shaded = base * (0.40 + 0.70 * diff);
    col = (uMode < 1.5) ? shaded : mix(shaded, base, edge);
  } else if (uMode < 3.5) {
    // Shaded mode: per-fragment normal from screen-space derivatives of the
    // exaggerated world position (NOT the baked flat-normal attribute — that
    // ignores the exaggeration slider; see 06-shaded-viewer.md).
    vec3 fdx = dFdx(vWorld);
    vec3 fdy = dFdy(vWorld);
    vec3 N = normalize(cross(fdx, fdy));
    if (N.z < 0.0) N = -N;
    float zReal = vWorld.z / max(uExag, 0.001);
    float slope = 1.0 - clamp(N.z, 0.0, 1.0);
    float diff = clamp(dot(N, normalize(uSun)), 0.0, 1.0);

    vec3 shadedCol;
    if (m == 7 || m == 8 || m == 9 || m == 11) {
      // Lake / river / stream / sea: flat colour by class, lambert, plus a cheap
      // fresnel-ish brightening toward pale blue at grazing angles (mat 11 SEA
      // reuses the old viewer's flat-ocean base colour, see USER-REPORTED ISSUE #5).
      vec3 waterCol = (m == 7)  ? vec3(0.1686, 0.3647, 0.5608) :
                      (m == 8)  ? vec3(0.2000, 0.4078, 0.6039) :
                      (m == 11) ? vec3(0.10, 0.18, 0.28) :
                                  vec3(0.2392, 0.4510, 0.6235);
      vec3 shadedWater = waterCol * (0.40 + 0.70 * diff);
      vec3 V = normalize(cameraPosition - vWorld);
      float fres = pow(1.0 - abs(dot(V, N)), 3.0) * 0.35;
      shadedCol = mix(shadedWater, vec3(0.6157, 0.7216, 0.8000), fres);
    } else if (m >= 1 && m <= 5) {
      vec3 roadBase = roadPaint(m - 1, vWorld.xy);
      shadedCol = roadBase * (0.40 + 0.70 * diff);
    } else {
      // TERRAIN (0), ROAD_BANK (6), WATER_BANK (10), SKIRT (255), and any other id.
      vec3 tb = terrainRamp(zReal, slope, N);
      if (m == 10) tb = mix(tb, vec3(0.3608, 0.3529, 0.3137), 0.5); // wet gravel, 50% terrain
      shadedCol = tb * (0.40 + 0.70 * diff);
    }
    col = shadedCol;
  } else {
#ifndef TIN_DISABLE_REALISTIC
    // Realistic mode (uMode 4): same macro normal as shaded, but land surfaces
    // get procedural bump + mottling and hemispheric lighting. Water and roads
    // reuse the shaded-mode treatment so only the natural terrain look changes.
    vec3 fdx = dFdx(vWorld);
    vec3 fdy = dFdy(vWorld);
    vec3 Nmacro = normalize(cross(fdx, fdy));
    if (Nmacro.z < 0.0) Nmacro = -Nmacro;
    // Surface-mode tiles carry area-averaged vertex normals. Use that smooth
    // landform normal for ecological classification and snow; keep the exact
    // derivative normal for lighting and close rock relief. Correct it for the
    // interactive vertical exaggeration with the inverse-transpose scale.
    vec3 Neco = normalize(vec3(vNormal.xy, vNormal.z / max(uExag, 0.001)));
    if (Neco.z < 0.0) Neco = -Neco;
    float zReal = vWorld.z / max(uExag, 0.001);
    float slope = 1.0 - clamp(Neco.z, 0.0, 1.0);
    vec3 L = normalize(uSun);

    if (m == 7 || m == 8 || m == 9 || m == 11) {
      float diff = clamp(dot(Nmacro, L), 0.0, 1.0);
      vec3 waterCol = (m == 7)  ? vec3(0.1686, 0.3647, 0.5608) :
                      (m == 8)  ? vec3(0.2000, 0.4078, 0.6039) :
                      (m == 11) ? vec3(0.10, 0.18, 0.28) :
                                  vec3(0.2392, 0.4510, 0.6235);
      vec3 shadedWater = waterCol * (0.40 + 0.70 * diff);
      vec3 V = normalize(cameraPosition - vWorld);
      float fres = pow(1.0 - abs(dot(V, Nmacro)), 3.0) * 0.35;
      col = mix(shadedWater, vec3(0.6157, 0.7216, 0.8000), fres);
    } else if (m >= 1 && m <= 5) {
      float diff = clamp(dot(Nmacro, L), 0.0, 1.0);
      col = roadPaint(m - 1, vWorld.xy) * (0.40 + 0.70 * diff);
    } else {
      // Style preset -> bump multiplier + palette nudge.
      float bumpMul = 1.0;
      if (uStyle > 3.5) bumpMul = 0.0;       // Matte  (smooth realistic, bump off)
      else if (uStyle > 2.5) bumpMul = 1.0;  // Arid
      else if (uStyle > 1.5) bumpMul = 1.1;  // Lush
      else if (uStyle > 0.5) bumpMul = 1.4;  // Rugged

      float camDist = length(vWorld - cameraPosition);
      float albedoDetail = 1.0 - smoothstep(800.0, 3200.0, camDist);
      vec4 eco = ecologyField(vWorld.xy);
      // Fade the finest scrub octave toward the mesoscale field before it is
      // smaller than a screen pixel; procedural albedo has no texture mipmaps.
      eco.w = mix(eco.z, eco.w, 1.0 - smoothstep(1200.0, 6000.0, camDist));
      vec4 wgt = surfaceWeights(zReal, slope, eco);
      // Arid pushes farmland + forest toward dry open heath.
      if (uStyle > 2.5 && uStyle < 3.5) { wgt.w += (wgt.y + wgt.z) * 0.5; wgt.y *= 0.5; wgt.z *= 0.5; }
      // Sun exposure (aspect): does this slope face the sun's horizontal
      // direction? Dries + warms vegetation where it does. Wetness: flat,
      // low, noise-selected hollows collect water -> boggy dark-green.
      // The horizontal component naturally fades aspect on nearly-flat ground;
      // normalizing it used to give tiny TIN facets a full dry/wet colour flip.
      float sunExp = dot(Neco.xy, normalize(uSun.xy));
      float wet = 0.0;
      float wetZone = smoothstep(0.13, 0.0, slope)
                      * (1.0 - smoothstep(220.0, 400.0, zReal));
      if (wetZone > 0.0) {
        float wetSignal = 0.55 * eco.x + 0.25 * eco.y + 0.20 * eco.z;
        wet = wetZone * smoothstep(0.28, 0.76, wetSignal);
      }
      vec3 albedo = realisticAlbedo(zReal, wgt, vWorld, eco, sunExp, wet, albedoDetail);
      if (uStyle > 1.5 && uStyle < 2.5) albedo *= vec3(0.9, 1.05, 0.9);
      if (uStyle > 2.5 && uStyle < 3.5) albedo = mix(albedo, albedo * vec3(1.15, 1.05, 0.8), 0.5);

      // Distance-fade the procedural micro-detail (bump, AO, specular): its
      // spatial frequency aliases into black/white sparkle once one noise cycle
      // is smaller than a screen pixel, i.e. at distance. Full detail up close
      // (where you'd actually look at it), smoothly gone by a few km — the far
      // field then matches the clean "Matte" look. This is the no-mipmap
      // analogue of texture LOD.
      float detail = 1.0 - smoothstep(350.0, 3000.0, camDist);

      // Central micro-height is shared by bump and AO. At/after the distance
      // cutoff both effects have exactly zero influence, so skip all of their
      // FBM work rather than evaluating values which are then mixed away.
      vec3 N = Nmacro;
      float microH = 0.5;
      if (detail > 0.0) {
        microH = surfHeight(vWorld, wgt);
        N = bumpNormal(Nmacro, vWorld, wgt, uBumpStrength * bumpMul * detail, microH);
      }

      // ---- forest canopy painted from the coverage map (Goals 1+2) ----
      // Where forest.bin seeds are dense, paint a treetop canopy directly on the
      // terrain surface: the forest MASS with no extra geometry. The instanced
      // 3D trees then read as near-field silhouettes rising from this canopy.
      float canopyF = 0.0;
      if (uForestReady > 0.5 && uForestShow > 0.5) {
        vec2 fuv = (vWorld.xy - uForestBBox.xy) / uForestBBox.zw;
        if (fuv.x > 0.001 && fuv.x < 0.999 && fuv.y > 0.001 && fuv.y < 0.999) {
          float cov = texture2D(uForestTex, fuv).r;
          canopyF = smoothstep(0.08, 0.67, cov + (eco.z - 0.5) * 0.08);
        }
      }
      if (canopyF > 0.001) {
        float clumpRaw = _fbm2r(ECO_ROT * vWorld.xy * 0.095 + vec2(83.0, 41.0));
        float clump = mix(0.5, clumpRaw, detail);
        vec3 canopy = canopyAlbedo(vWorld, clump, eco);
        float canopyCore = smoothstep(0.28, 1.0, canopyF);
        vec3 edgeCanopy = mix(albedo * vec3(0.88, 0.96, 0.85), canopy,
                              0.45 + 0.55 * canopyCore);
        albedo = mix(albedo, edgeCanopy, canopyF);
        if (detail > 0.0) {
          // Treetop relief: perturb the normal by the crown-blob gradient so
          // the canopy is bumpy, not a flat green sheet. Beyond the detail
          // cutoff the old detail multiplier made this exactly N already.
          float e3 = 1.4;
          float cx = _fbm2r(ECO_ROT * (vWorld.xy + vec2(e3, 0.0)) * 0.095 + vec2(83.0, 41.0));
          float cy = _fbm2r(ECO_ROT * (vWorld.xy + vec2(0.0, e3)) * 0.095 + vec2(83.0, 41.0));
          vec2 cg = vec2(cx - clumpRaw, cy - clumpRaw) / e3;
          vec3 Ncan = normalize(N - vec3(cg * 9.0 * detail, 0.0));
          N = normalize(mix(N, Ncan, canopyF));
          // gentle self-shadowing in the canopy gaps for depth
          albedo *= mix(1.0, 0.7 + 0.5 * smoothstep(0.25, 0.7, clump), canopyF * detail);
        }
      }

      // Snow on top, gentle slopes (kept from the shaded palette). Bare tops only
      // — heavy canopy sheds snow, so suppress it under dense forest.
      // The Natural art direction is late summer / early autumn. Persistent
      // snow belongs on the higher inland plateaus, not every 400 m Rogaland
      // hill; this also keeps the coastal heath references seasonally coherent.
      float snowF = smoothstep(720.0, 900.0, zReal) * (1.0 - smoothstep(0.28, 0.55, slope)) * (1.0 - canopyF * 0.85);
      albedo = mix(albedo, vec3(0.94, 0.96, 0.99), snowF);
      // WATER_BANK (10) reads as wet gravel like shaded mode.
      if (m == 10) albedo = mix(albedo, vec3(0.3608, 0.3529, 0.3137), 0.5);

      // Ambient occlusion from bump cavities (low micro-height = shadowed pit),
      // faded out with distance alongside the bump so it doesn't speckle far terrain.
      float ao = 1.0;
      if (detail > 0.0) {
        float aoRaw = mix(0.72, 1.0, smoothstep(0.25, 0.7, microH));
        ao = mix(1.0, aoRaw, detail);
      }
      // Soft maritime daylight: retain a gentle cool sky / warm ground split,
      // without recolouring adjacent facets blue and orange.
      vec3 amb = mix(vec3(0.34, 0.32, 0.28), vec3(0.52, 0.57, 0.64), N.z * 0.5 + 0.5);
      float diff = clamp(dot(N, L), 0.0, 1.0);
      vec3 sunCol = vec3(1.06, 1.00, 0.90);
      // Soft wrap so terrain facing just past the terminator isn't pitch black.
      float wrap = clamp(dot(N, L) * 0.5 + 0.5, 0.0, 1.0);
      col = albedo * (amb * 0.64 * ao + sunCol * diff * 0.82 + amb * wrap * 0.16);
      // Very faint near-field sheen on wet rock / snow only (kept low + distance-
      // faded: specular on a bumped normal is the worst sparkle source).
      if (detail > 0.0 && (wgt.x > 0.0 || snowF > 0.0)) {
        vec3 V = normalize(cameraPosition - vWorld);
        vec3 H = normalize(L + V);
        float spec = pow(clamp(dot(N, H), 0.0, 1.0), 24.0) * (wgt.x * 0.04 + snowF * 0.12) * detail;
        col += spec * sunCol;
      }
    }
#else
    // The lightweight modes 0-3 program excludes the large Natural function
    // graph entirely. tin-app swaps to the pre-created realistic material before
    // assigning mode 4, so this is only a defensive fallback.
    col = base;
#endif
  }

  float fogF = smoothstep(uFogNear, uFogFar, length(vWorld - cameraPosition));
  col = mix(col, uFogColor, fogF);
  gl_FragColor = vec4(col, 1.0);
}
`;

/**
 * Creates the single shared ShaderMaterial used for every drawn TIN tile mesh. All
 * tiles reuse the same material instance and mutate its uniforms in place (uExag,
 * uMode) from UI controls — no per-tile material instances.
 */
export function createTinMaterial({
  uExag = 1.4,
  uMode = 3, // shaded is the default mode (06-shaded-viewer.md F1)
  bumpStrength = 1.0,
  style = 0,
  fogColor = 0x0a0e16,
  fogNear = 4000,
  fogFar = 60000,
  sun = [0.4, 0.7, 0.6],
  realisticEnabled = true,
} = {}) {
  const uPalette = MATERIAL_COLORS.map((hex) => new THREE.Vector3(...hexToRgb01(hex)));

  // Default 1x1 zero-coverage forest texture so the sampler is always valid
  // before the real coverage map (built from forest.bin seeds) is uploaded.
  const blankForest = new THREE.DataTexture(new Uint8Array([0]), 1, 1, THREE.RedFormat, THREE.UnsignedByteType);
  blankForest.needsUpdate = true;

  return new THREE.ShaderMaterial({
    defines: realisticEnabled ? {} : { TIN_DISABLE_REALISTIC: 1 },
    uniforms: {
      uExag: { value: uExag },
      uMode: { value: uMode },
      uBumpStrength: { value: bumpStrength },
      uStyle: { value: style },
      uPalette: { value: uPalette },
      uFogColor: { value: new THREE.Color(fogColor) },
      uFogNear: { value: fogNear },
      uFogFar: { value: fogFar },
      uSun: { value: new THREE.Vector3(...sun) },
      // Forest canopy: a coverage map (0..1) built from forest.bin seed
      // density, painted as a treetop canopy in realistic mode — dense-forest
      // mass at zero polygon cost. uForestBBox = (originX, originY, sizeX,
      // sizeY) in centred world metres; uForestReady flips to 1 when uploaded.
      uForestTex: { value: blankForest },
      uForestBBox: { value: new THREE.Vector4(0, 0, 1, 1) },
      uForestReady: { value: 0 },
      uForestShow: { value: 1 },
    },
    vertexShader: tinVertexShader,
    fragmentShader: tinFragmentShader,
  });
}
