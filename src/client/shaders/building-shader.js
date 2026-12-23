/**
 * @file Shader string templates for instanced buildings with separate wall and roof colors plus distance fade.
 */

import { fogFadeUniformsGLSL, fogBlendGLSL, distanceFadeAlphaGLSL } from './shared-chunks.js';

export const vertexShader = String.raw`
#include <common>
#include <logdepthbuf_pars_vertex>
attribute float aPart;
attribute vec3 iPos;
attribute vec3 iSize;
attribute float iRot;
attribute vec4 iWallColor;  // RGB, type and style
attribute vec4 iRoofColor;  // RGB, hip inset as a fraction of half the length
attribute float iRoofH;
uniform float uExag;
uniform float uExtraLift;
uniform vec3 uSun;
varying vec3 vColor;
varying vec3 vWorld;
varying vec4 vFace; // position in metres, span and height
varying vec3 vFinish; // face kind, style code, sunlight
void main(){
  float code = floor(iWallColor.a * 255.0 + 0.5);
  float hip = iRoofColor.a;
  float style = mod(code, 8.0);
  float offset = hip == 0.0 && iRoofH > 0.0 && style < 2.0 ? 0.12 : 0.0;
  vec3 p = position * iSize;
  vec3 N = normal;
  float kind = normal.y < -0.5 ? 0.0 : 1.0;
  if (aPart > 0.5) {
    float ridge = position.z - 1.0;
    p.x *= 1.0 - ridge * hip;
    p.y += ridge * offset * iSize.y;
    p.z = iSize.z + ridge * iRoofH;
    // Each roof plane gets its true pitch, including shortened hip ends.
    if (aPart < 1.5) {
      N = vec3(0.0, normal.y * iRoofH, (0.5 - normal.y * offset) * iSize.y);
      kind = 3.0;
    } else if (hip > 0.0) {
      N = vec3(normal.x * iRoofH, 0.0, hip * iSize.x * 0.5);
      kind = 4.0;
    } else {
      kind = 2.0;
    }
  }
  bool end = abs(normal.x) > 0.5;
  vFace = vec4(end ? p.y : p.x, p.z, end ? iSize.y : iSize.x, iSize.z);
  float c = cos(iRot), s = sin(iRot);
  mat2 turn = mat2(c, s, -s, c);
  N = normalize(vec3(turn * N.xy, N.z));
  float diff = max(0.0, dot(N, uSun));
  float light = (0.34 + 0.81 * diff) * (0.85 + 0.15 * N.z);
  vFinish = vec3(kind, code, light);
  vColor = (kind > 2.5 ? iRoofColor.rgb : iWallColor.rgb) * light;
  vWorld = vec3(turn * p.xy + iPos.xy, p.z + iPos.z * uExag + uExtraLift);
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
  #include <logdepthbuf_vertex>
}`;

export const fragmentShader = String.raw`
precision highp float;
#include <common>
#include <logdepthbuf_pars_fragment>
varying vec3 vColor;
varying vec3 vWorld;
varying vec4 vFace;
varying vec3 vFinish;
${fogFadeUniformsGLSL}

// Keep fine trim below the pixel limit out of distant views.
float edge(float distanceToEdge, float aa) {
  return 1.0 - smoothstep(-aa, aa, distanceToEdge);
}

vec3 finishBuilding(float aa) {
  float kind = vFinish.x;
  float code = floor(vFinish.y + 0.5);
  float style = mod(code, 8.0);
  float type = floor(code / 8.0);
  float x = vFace.x, z = vFace.y, width = vFace.z, height = vFace.w;
  vec3 trim = (style < 7.0 ? vec3(0.94,0.91,0.82) : vec3(0.42,0.44,0.45)) * vFinish.z;
  vec3 glass = vec3(0.055,0.105,0.145) * (0.68 + vFinish.z);
  if (kind > 2.5) {
    float seam = abs(fract(x / 0.72) - 0.5) * 0.72;
    float panel = edge(seam - 0.025, aa) * (1.0 - smoothstep(0.05, 0.15, aa));
    float fascia = edge(abs(z - height) - 0.10, aa);
    return vColor * (1.0 - 0.28 * panel - 0.16 * fascia);
  }
  if (kind > 1.5) {
    vec2 d = abs(vec2(x, z - height - 0.72));
    float vent = max(d.x, d.y);
    float scale = min(1.0, width / 6.0);
    return mix(mix(vColor, trim, edge(vent - 0.36 * scale, aa)),
               glass, edge(vent - 0.24 * scale, aa));
  }
  float floors = max(1.0, floor(height / 3.0 + 0.5));
  float bays = max(1.0, floor(width / (2.65 + 0.23 * mod(style, 4.0))));
  vec2 cell = vec2(width / bays, height / floors);
  vec2 uv = vec2(x + 0.5 * width, z) / cell;
  float bay = floor(uv.x);
  bool door = kind < 0.5 && uv.y < 1.0 && bay == floor(bays * (0.28 + 0.06 * style));
  vec2 d = abs((fract(uv) - vec2(0.5, 0.54)) * cell);
  vec2 halfSize = min(vec2(0.64 + 0.11 * mod(style, 3.0), 0.74), cell * 0.32);
  if (door) {
    d.y = abs(z - 1.04);
    halfSize = vec2(min(0.61, cell.x * 0.34), 1.08);
  }
  float frame = max(d.x - halfSize.x, d.y - halfSize.y);
  // Vertical timber cladding, only when several pixels span each board.
  float siding = 0.0;
  if ((type == 0.0 || type == 3.0) && aa < 0.09) {
    float join = abs(fract(x / 0.28) - 0.5) * 0.28;
    siding = edge(join - 0.012, aa) * (1.0 - smoothstep(0.025, 0.09, aa));
  }
  float boards = min(width * 0.5 - abs(x), height - z);
  vec3 wall = mix(vColor * (1.0 - siding * 0.22), trim, edge(boards - 0.16, aa));
  wall = mix(wall, vec3(0.23,0.22,0.21) * vFinish.z, edge(z - 0.31, aa));
  float rail = min(d.x, d.y);
  float bars = edge(rail - 0.035, aa) * (1.0 - smoothstep(0.055, 0.18, aa));
  vec3 paint = style < 4.0 ? vec3(0.40,0.10,0.055) : vec3(0.06,0.18,0.16);
  glass *= 0.7 + 0.9 * fract(uv.y);
  vec3 inset = door ? paint * vFinish.z : mix(glass, trim, bars);
  if (type == 2.0 && uv.y < 1.0) inset = vColor * 0.55;
  return mix(mix(wall, trim, edge(frame, aa)), inset, edge(frame + 0.14, aa));
}

void main(){
  #include <logdepthbuf_fragment>
  float dist = length(vWorld - cameraPosition);
  vec3 col = vColor;
  float aa = max(0.008, 0.5 * max(length(dFdx(vWorld)), length(dFdy(vWorld))));
  if (dist < 560.0 && aa < 0.45) {
    float detail = (1.0 - smoothstep(280.0, 560.0, dist)) * (1.0 - smoothstep(0.16, 0.45, aa));
    col = mix(col, finishBuilding(aa), detail);
  }
  ${fogBlendGLSL}
  ${distanceFadeAlphaGLSL}
  if (alpha < 0.01) discard;
  gl_FragColor = vec4(col, alpha);
}`;
