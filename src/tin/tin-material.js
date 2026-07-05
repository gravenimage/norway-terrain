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
uniform float uMode; // 0 wire-only, 1 fill, 2 fill+wire, 3 shaded
uniform vec3 uPalette[12];
uniform vec3 uFogColor;
uniform float uFogNear;
uniform float uFogFar;
uniform vec3 uSun;
uniform float uExag;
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
  } else {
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
  fogColor = 0x0a0e16,
  fogNear = 4000,
  fogFar = 60000,
  sun = [0.4, 0.7, 0.6],
} = {}) {
  const uPalette = MATERIAL_COLORS.map((hex) => new THREE.Vector3(...hexToRgb01(hex)));

  return new THREE.ShaderMaterial({
    uniforms: {
      uExag: { value: uExag },
      uMode: { value: uMode },
      uPalette: { value: uPalette },
      uFogColor: { value: new THREE.Color(fogColor) },
      uFogNear: { value: fogNear },
      uFogFar: { value: fogFar },
      uSun: { value: new THREE.Vector3(...sun) },
    },
    vertexShader: tinVertexShader,
    fragmentShader: tinFragmentShader,
  });
}
