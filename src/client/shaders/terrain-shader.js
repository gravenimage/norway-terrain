/**
 * @file Shader string templates for terrain height sampling, elevation coloring, geology overlays, contours, roads, and fog.
 */
import { groundGLSL } from './ground-glsl.js';
import { heightDecoderGLSL } from '../terrain/height-contract.js';

/**
 * Vertex shader for terrain tiles that decodes height texture samples into exaggerated world positions.
 * Expects uHeight, uOriginXY, uTileSize, uExag, uUVScale, and uUVOffset uniforms to align tile geometry with raster data.
 */
export const vertexShader = String.raw`
#include <common>
#include <logdepthbuf_pars_vertex>
uniform sampler2D uHeight;
uniform bool uDetailed;
attribute float aRoadKind;
attribute float aShore;
varying float vShore;
varying float vRoadKind;
uniform vec2 uOriginXY;
uniform float uTileSize;
uniform float uExag;
uniform vec2 uUVScale;
uniform vec2 uUVOffset;
varying vec3 vWorld;
varying vec2 vUv;
varying float vH;
${heightDecoderGLSL}
void main(){
  vRoadKind = uDetailed ? aRoadKind : 0.0;
  vShore = uDetailed ? aShore : 0.0;
  vUv = uDetailed ? position.xy / uTileSize : uv;
  vec2 sUv = uUVOffset + vUv * uUVScale;
  vec2 tuv = vec2(sUv.x, 1.0 - sUv.y);
  float h = uDetailed ? position.z : decode(texture2D(uHeight, tuv).rgb);
  h = max(h, 0.0) * uExag;
  vec2 wxy = uOriginXY + (uDetailed ? position.xy : uv * uTileSize);
  vWorld = vec3(wxy, h);
  vH = h;
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
  #include <logdepthbuf_vertex>
}
`;

/**
 * Fragment shader for terrain color, slope lighting, snow/rock bands, geology rasters, contours, road overlays, and distance fog.
 * Expects height, terrain, geology, contour, road-grid, sun, and fog uniforms supplied consistently across terrain materials.
 */
export const fragmentShader = String.raw`
precision highp float;
uniform bool uDetailed;
varying float vRoadKind;
varying float vShore;
#include <common>
#include <logdepthbuf_pars_fragment>
uniform sampler2D uHeight;
uniform float uTileSize;
uniform float uExag;
uniform float uElevMax;
uniform float uSeg;
uniform vec3 uSun;
uniform vec2 uUVScale;
uniform vec2 uUVOffset;
uniform float uFogNear;
uniform float uFogFar;
uniform vec3 uFogColor;
// ----- geology overlay uniforms (shared across all terrain materials) -----
uniform sampler2D uBedTex;
uniform sampler2D uBedPalette;
uniform float uBedShow;       // 0 or 1
uniform float uBedPalN;       // number of palette entries (>= 1)
uniform sampler2D uQuatTex;
uniform sampler2D uQuatPalette;
uniform float uQuatShow;
uniform float uQuatPalN;
uniform vec4 uGeoBBox;        // xMin, yMin, xMax-xMin, yMax-yMin (centred world)
uniform float uGeoOpacity;
uniform float uHillsideInk;
uniform sampler2D uRidgeDepth;
uniform vec4 uRidgeViewport;
// ----- contour uniforms (shared across all terrain materials) -----
uniform float uContourShow;       // 0 or 1
uniform float uContourInterval;   // metres (real world)
uniform float uContourBoldEvery;  // e.g. 5 -> every 5th line is an index contour
uniform vec3  uContourColor;
uniform vec3  uContourBoldColor;
uniform float uContourOpacity;
// ----- road overlay uniforms (shared across all terrain materials) -----
uniform sampler2D uRoadOverview;
uniform sampler2D uRoadGrid;      // RG float, per-cell (offset, count) into uRoadRefs
uniform sampler2D uRoadRefs;      // RGBA float, per ref (ax, ay, bx, by) centred world
uniform sampler2D uRoadCls;       // R8, per ref class (0..4) stored as cls/255
uniform vec2  uRoadOrigin;        // (xMinC, yMinC) — bottom-left of grid in centred coords
uniform float uRoadCell;          // metres per grid cell
uniform vec2  uRoadGridDims;      // (gridW, gridH)
uniform vec2  uRoadRefsDims;      // (refsTexW, refsTexH)
uniform float uRoadShow;          // 0 or 1
uniform float uRoadReady;         // 0 until osm.bin is parsed and textures uploaded
varying vec3 vWorld;
varying vec2 vUv;
varying float vH;
${heightDecoderGLSL}
float sampleH(vec2 uv){
  vec2 sUv = uUVOffset + uv * uUVScale;
  vec2 tuv = vec2(sUv.x, 1.0 - sUv.y);
  return max(decode(texture2D(uHeight, tuv).rgb), 0.0) * uExag;
}
vec4 sampleGeo(sampler2D tex, sampler2D pal, float palN, vec2 wxy) {
  vec2 uv = vec2((wxy.x - uGeoBBox.x) / uGeoBBox.z, (wxy.y - uGeoBBox.y) / uGeoBBox.w);
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return vec4(0.0);
  vec2 rg = texture2D(tex, uv).rg;
  float idF = floor(rg.r * 255.0 + 0.5) + floor(rg.g * 255.0 + 0.5) * 256.0;
  if (idF < 0.5 || palN < 1.0) return vec4(0.0);
  vec2 puv = vec2((idF - 0.5) / palN, 0.5);
  return vec4(texture2D(pal, puv).rgb, 1.0);
}
// Compute centre-of-texel UV for a 1-D ref index packed into the (refsTexW × refsTexH) texture.
vec2 _refUV(float i){
  float w = uRoadRefsDims.x;
  float h = uRoadRefsDims.y;
  float row = floor(i / w);
  float colF = i - row * w;
  return vec2((colF + 0.5) / w, (row + 0.5) / h);
}
float _distSegSquared(vec2 p, vec2 a, vec2 b){
  vec2 d = b - a;
  float L2 = max(dot(d, d), 1e-6);
  float t = clamp(dot(p - a, d) / L2, 0.0, 1.0);
  vec2 delta = p - (a + d * t);
  return dot(delta, delta);
}
${groundGLSL}
vec3 ramp(float zReal){
  // Rogaland palette: emerald coastal forest → mossy heath → dark upland heath.
  // No tans/golds — Norwegian uplands are heather/crowberry/peat, not dry grass.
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
// Two projections keep the marks running down the face on either side of
// a valley. Each pen stroke has its own offset, length and taper.
const vec2 nibTilt = vec2(0.18, -0.13);
vec2 penStrokes(vec3 p, vec2 pixelWidth) {
  vec2 pen = p.xy + p.z * nibTilt;
  pen += 0.32 * sin(p.z * 0.46 + p.xy * 0.29) + 0.036 * sin(p.z * 1.7 + p.xy);
  vec2 id = floor(pen);
  vec2 seed = fract(id * 0.1031);
  seed = fract(seed * (seed + 33.33) * (seed + 7.11));
  vec2 t = fract(p.z / (3.0 + 6.0 * seed) + seed * 13.7);
  vec2 pressure = smoothstep(0.03, 0.15, t) * (1.0 - smoothstep(0.24 + 0.34 * seed, vec2(0.94), t));
  vec2 offset = abs(fract(pen) - 0.5 + 0.43 * (seed - 0.5));
  vec2 radius = (0.055 + 0.115 * seed) * pressure;
  vec2 aa = max(pixelWidth * 0.55, vec2(0.002));
  vec2 line = 1.0 - smoothstep(radius - aa, radius + aa, offset);
  return line * pressure * (1.0 - smoothstep(0.23, 0.46, pixelWidth));
}

// A convex crest is closer than the midpoint of the depths on either side.
// Opposing pairs cancel a constant slope and keep the line on the near face.
float ridgeLine() {
  if (uRidgeViewport.w == 0.0) return 0.0;
  vec2 uv = gl_FragCoord.xy * uRidgeViewport.xy;
  vec2 dx = vec2(uRidgeViewport.w * uRidgeViewport.x / uRidgeViewport.y, 0.0);
  vec2 dy = vec2(0.0, uRidgeViewport.w);
  float here = texture2D(uRidgeDepth, uv).r;
  // At the silhouette a lower-resolution depth texel can land in the sky.
  // Only a terrain sample can own an outline.
  if (here >= 1.0) return 0.0;
  float across = texture2D(uRidgeDepth, uv - dx).r + texture2D(uRidgeDepth, uv + dx).r;
  float along = texture2D(uRidgeDepth, uv - dy).r + texture2D(uRidgeDepth, uv + dy).r;
  float crest = (max(across, along) - 2.0 * here) * uRidgeViewport.z;
  float line = 0.44 * smoothstep(0.75, 2.8, crest) + 0.56 * smoothstep(3.0, 11.0, crest);
  // A second, lighter nib width just inside the skyline. Clear depth is 1.
  float sky = step(1.0, texture2D(uRidgeDepth, uv + 2.0 * dy).r);
  return max(line, 0.68 * sky);
}

vec3 inkHillside(vec3 color, vec3 normal, float light, float slope, bool land) {
  vec3 eye = normalize(cameraPosition - vWorld);
  vec3 dx = dFdx(vWorld), dy = dFdy(vWorld);
  // Project out depth so a change of facet doesn't change the drawing scale.
  float metresPerPixel = max(length(cross(dx, eye)), 0.01);
  if (!land) return color;
  vec3 pigment = vec3(0.016, 0.022, 0.038);
  float ridge = min(1.0, 1.22 * uHillsideInk) * ridgeLine();
  float amount = uHillsideInk * smoothstep(0.14, 0.47, slope);
  if (amount <= 0.0) return mix(color, pigment, ridge);

  // Cross-fade fixed world-space spacings as we zoom. Continuous scaling
  // would make lines slide along the ground during a drive.
  float level = log2(metresPerPixel * 8.5);
  float spacing = exp2(floor(level));
  vec2 width = abs(dx.xy + dx.z * nibTilt) + abs(dy.xy + dy.z * nibTilt);
  vec2 strokes = mix(penStrokes(vWorld / spacing, width / spacing),
                     penStrokes(vWorld / (2.0 * spacing), width / (2.0 * spacing)),
                     smoothstep(0.18, 0.82, fract(level)));
  float hatch = mix(strokes.x, strokes.y, smoothstep(-0.23, 0.23, abs(normal.x) - abs(normal.y)));
  float rim = 1.0 - smoothstep(0.03, 0.26, abs(dot(normal, eye)));
  float ink = max(rim, hatch * (1.0 - 0.22 * light));
  return mix(color, pigment, max(ridge, amount * ink));
}

void main(){
  #include <logdepthbuf_fragment>
  vec3 N;
  float havg;
  if (uDetailed) {
    N = normalize(cross(dFdx(vWorld),dFdy(vWorld)));
    havg = vH;
  } else {
    // Average the two normals of the regular terrain quad.
    vec2 q = floor(vUv * uSeg) / uSeg;
    float d = 1.0 / uSeg;
    float h00 = sampleH(q);
    float h10 = sampleH(q + vec2(d, 0.0));
    float h01 = sampleH(q + vec2(0.0, d));
    float h11 = sampleH(q + vec2(d, d));
    havg = 0.25 * (h00 + h10 + h01 + h11);
    float dxM = d * uTileSize;
    vec3 n1 = normalize(cross(vec3(dxM, 0.0, h10 - h00), vec3(0.0, dxM, h01 - h00)));
    vec3 n2 = normalize(cross(vec3(0.0, dxM, h11 - h10), vec3(-dxM, 0.0, h01 - h10)));
    N = normalize(n1 + n2);
  }
  float diff = clamp(dot(N, normalize(uSun)), 0.0, 1.0);

  float zReal = havg / max(uExag, 0.001);
  float slope = 1.0 - clamp(N.z, 0.0, 1.0);

  vec3 base = ramp(zReal);
  if (uGroundDetail > 0.0 && uBedShow < 0.5 && uQuatShow < 0.5) {
    base = groundPaint(base, slope, vH / max(uExag, 0.001));
  }

  // Bare granite on steep terrain. Rogaland granite is pale cool grey, almost
  // off-white where freshly exposed, slightly darker/lichen-mottled lower down.
  vec3 rockLo = vec3(0.48, 0.49, 0.50); // wet/mossy granite low down
  vec3 rockHi = vec3(0.66, 0.68, 0.70); // pale Preikestolen / Kjerag granite
  vec3 rockCol = mix(rockLo, rockHi, smoothstep(150.0, 600.0, zReal));
  float rockMix = smoothstep(0.20, 0.50, slope);
  base = mix(base, rockCol, rockMix);

  // Snow above ~400 m; sticks only on gentler slopes.
  vec3 snow = vec3(0.94, 0.96, 0.99);
  float snowAlt   = smoothstep(380.0, 470.0, zReal);
  float snowSlope = 1.0 - smoothstep(0.28, 0.55, slope);
  float snowF = snowAlt * snowSlope;
  base = mix(base, snow, snowF);

  // Near water shares the bank's edge. Distant coverage follows the
  // current height tile (including the ancestor during refinement).
  bool lake = vRoadKind > 31.5;
  float coverage = lake ? 1.0 : 0.0;
  if (!uDetailed && uMappedWater) {
    vec2 uv = uUVOffset + vUv * uUVScale;
    float mask = texture2D(uHeight, vec2(uv.x, 1.0-uv.y)).r;
    coverage = smoothstep(0.28, 0.72, mask);
  }
  if (havg < 1.0) base = vec3(0.10, 0.18, 0.28);
  vec3 col = base * (0.40 + 0.70 * diff);
  if (uHillsideInk > 0.0 && uBedShow < 0.5 && uQuatShow < 0.5) {
    bool land = vRoadKind < 0.5 && coverage == 0.0 && havg >= 1.0 && vH >= 1.0;
    col = inkHillside(col, N, diff, slope, land);
  }
  // --- geology overlay (raster-textured, no separate mesh, no pokethrough) ---
  if (uBedShow > 0.5) {
    vec4 g = sampleGeo(uBedTex, uBedPalette, uBedPalN, vWorld.xy);
    col = mix(col, g.rgb * (0.40 + 0.70 * diff), g.a * uGeoOpacity);
  }
  if (uQuatShow > 0.5) {
    vec4 g = sampleGeo(uQuatTex, uQuatPalette, uQuatPalN, vWorld.xy);
    col = mix(col, g.rgb * (0.40 + 0.70 * diff), g.a * uGeoOpacity);
  }
  // --- contour lines (procedural iso-lines on the height field) ---
  if (uContourShow > 0.5) {
    float interval = max(uContourInterval, 0.001);
    float zReal = (uDetailed ? vH : sampleH(vUv)) / max(uExag, 0.001);
    float f = zReal / interval;
    float w = max(fwidth(f), 1e-5);
    float dist = abs(fract(f + 0.5) - 0.5);
    // anti-aliased line ~1.5 px wide
    float lineA = 1.0 - smoothstep(0.0, w * 0.75, dist);
    // density fade: kill lines when they'd merge into a wash
    float densityFade = 1.0 - smoothstep(0.4, 0.7, w);
    lineA *= densityFade;
    // bold "index" contour every Nth line
    float every = max(uContourBoldEvery, 1.0);
    float isBold = step(mod(floor(f + 0.5), every), 0.5);
    float boldA = (1.0 - smoothstep(0.0, w * 1.6, dist)) * densityFade * isBold;
    // smooth sea-level mask (avoids hard branch around fwidth)
    float landMask = smoothstep(0.5, 2.0, zReal);
    vec3 lineCol = mix(uContourColor, uContourBoldColor, isBold);
    float a = max(lineA * 0.55, boldA * 0.9) * uContourOpacity * landMask;
    col = mix(col, lineCol, a);
  }
  if (vRoadKind < 0.5) {
    vec3 bank = mix(vec3(0.27,0.31,0.16),rockLo,rockMix);
    col = mix(col, bank * (0.40 + 0.70 * diff), 0.34*vShore*vShore);
  }
  if (coverage > 0.0) {
    float tint = clamp(vH/200.0,0.0,1.0);
    vec3 water = mix(vec3(0.06,0.20,0.36),vec3(0.18,0.42,0.55),tint);
    water += vec3(0.035,0.085,0.065) * vShore;
    col = mix(col, water * (0.55 + 0.45 * max(normalize(uSun).z,0.0)), coverage);
  }
  // --- roads (shader overlay; spatial-grid lookup of nearest OSM segment) ---
  if (!lake && uDetailed && vRoadKind > 5.5 && uRoadShow < 0.5) discard;
  if (!lake && uRoadShow > 0.5 && (uDetailed ? vRoadKind > 0.5 : uRoadReady > 0.5)) {
    vec2 p = vWorld.xy;
    vec2 cf = (p - uRoadOrigin) / uRoadCell;
    float minDist = 0.0;
    float minClsF = -1.0;
    float overview = 0.0;
    float footprint = 0.25;
    if (uDetailed) {
      minClsF = mod(floor(vRoadKind+0.5)-1.0,5.0);
    } else {
      float dx = length(dFdx(p)), dy = length(dFdy(p));
      footprint = clamp(dx+dy, 0.25, uRoadCell);
      overview = smoothstep(0.28, 0.68, min(dx,dy)/uRoadCell);
      if (overview > 0.0) {
        float amount = texture2D(uRoadOverview, cf/uRoadGridDims).r;
        col = mix(col, vec3(0.21,0.20,0.18) * (0.40 + 0.70 * diff), overview * amount);
      }
      if (overview < 1.0) {
        // Segment bounds already include pavement. Check neighbouring
        // cells only within one pixel plus the motorway shoulder.
        float pad = min(1.0, (footprint+0.6)/uRoadCell);
        vec2 first = min(floor(cf-pad), uRoadGridDims-1.0);
        vec2 last = max(floor(cf+pad), vec2(0.0));
        float best = 1e15, ref = -1.0;
        for (int y = 0; y < 3; y++) {
          if (first.y + float(y) > last.y) break;
          for (int x = 0; x < 3; x++) {
            vec2 c = first + vec2(float(x),float(y));
            if (c.x > last.x) break;
            if (c.x < 0.0 || c.y < 0.0 || c.x >= uRoadGridDims.x || c.y >= uRoadGridDims.y) continue;
            vec2 hdr = texture2D(uRoadGrid, (c+0.5)/uRoadGridDims).rg;
            for (int k = 0; k < 128; k++) {
              if (float(k) >= hdr.g) break;
              float ri = hdr.r+float(k);
              vec4 s = texture2D(uRoadRefs, _refUV(ri));
              float d = _distSegSquared(p, s.xy, s.zw);
              if (d < best) { best = d; ref = ri; }
            }
          }
        }
        minDist = sqrt(best);
        if (ref >= 0.0) minClsF = floor(texture2D(uRoadCls, _refUV(ref)).r * 255.0 + 0.5);
      }
    }
    float aaw = clamp(fwidth(minDist), 0.25, footprint);
    if (minClsF >= 0.0 && minDist <= 7.1 + aaw) {
      int minCls = int(minClsF);
      float halfW = (minCls == 0) ? 6.5 :
                    (minCls == 1) ? 5.0 :
                    (minCls == 2) ? 4.0 :
                    (minCls == 3) ? 3.25 : 2.75;
      float coreT = 1.0 - smoothstep(halfW - aaw, halfW + aaw, minDist);
      vec3 coreCol = (minCls == 0) ? vec3(0.165, 0.165, 0.175) :
                     (minCls == 1) ? vec3(0.180, 0.180, 0.185) :
                     (minCls == 2) ? vec3(0.210, 0.205, 0.180) :
                     (minCls == 3) ? vec3(0.225, 0.215, 0.195) :
                                     vec3(0.240, 0.225, 0.205);
      // subtle per-metre hash grain to break up flat asphalt
      float grain = fract(sin(dot(floor(vWorld.xy), vec2(12.9898, 78.233))) * 43758.5453);
      coreCol *= (0.90 + 0.18 * grain);
      vec3 roadShaded = coreCol * (0.40 + 0.70 * diff);
      // Thin lighter shoulder for motorways/trunks
      if (minCls <= 1) {
        float edgeHi = halfW + 0.6;
        float edgeT = (1.0 - smoothstep(edgeHi - aaw, edgeHi + aaw, minDist)) - coreT;
        edgeT = clamp(edgeT, 0.0, 1.0);
        vec3 edgeCol = vec3(0.55, 0.54, 0.50) * (0.40 + 0.70 * diff);
        col = mix(col, edgeCol, edgeT * 0.85 * (1.0-overview));
      }
      col = mix(col, roadShaded, coreT * (1.0-overview));
    }
  }
  // distance fog
  float fogF = smoothstep(uFogNear, uFogFar, length(vWorld - cameraPosition));
  col = mix(col, uFogColor, fogF);
  gl_FragColor = vec4(col, 1.0);
}
`;
