/**
 * @file "Nocturne" — a night-time dream render of the Rogaland TIN where the
 * whole water network glows with bioluminescence. A creative companion to the
 * daytime realistic mode (Goal 3): separate page (tin-nocturne.html), same
 * tiles and pipeline, its own materials.
 *
 * Two materials here:
 *  - createNocturneTerrainMaterial(): the TIN terrain at night — dark moonlit
 *    land with cold snow, and EMISSIVE water (lakes/rivers/streams/sea) that
 *    lights up. The bright (>1) water values are what the bloom pass turns into
 *    glow, so the drainage veins read as living light across the dark land.
 *  - createNocturneSky(): an inside-out sky dome shader — midnight gradient,
 *    hashed stars, a low moon, and a procedural shimmering aurora band. It rides
 *    with the camera and animates off the shared uTime uniform.
 *
 * Imports THREE via the bare 'three' specifier (page importmap), like the other
 * THREE-facing tin modules; not node-tested.
 */

import * as THREE from 'three';

// Compact value-noise / fbm shared by both shaders (self-contained so this file
// doesn't depend on tin-material's GLSL). Reserved-word-safe helper names.
const NOISE_GLSL = /* glsl */ `
float _nh(vec3 p){ p = fract(p*0.3183099 + vec3(0.1,0.2,0.3)); p *= 17.0; return fract(p.x*p.y*p.z*(p.x+p.y+p.z)); }
float _nv(vec3 p){
  vec3 i=floor(p); vec3 f=fract(p); f=f*f*f*(f*(f*6.0-15.0)+10.0);
  float a=mix(_nh(i+vec3(0,0,0)),_nh(i+vec3(1,0,0)),f.x);
  float b=mix(_nh(i+vec3(0,1,0)),_nh(i+vec3(1,1,0)),f.x);
  float c=mix(_nh(i+vec3(0,0,1)),_nh(i+vec3(1,0,1)),f.x);
  float d=mix(_nh(i+vec3(0,1,1)),_nh(i+vec3(1,1,1)),f.x);
  return mix(mix(a,b,f.y),mix(c,d,f.y),f.z);
}
float _fb(vec3 p){ float a=0.5,s=0.0; for(int o=0;o<4;o++){ s+=a*_nv(p); p*=2.03; a*=0.5;} return s; }
`;

const nocturneVertex = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
attribute vec3 bary;
attribute float matv;
uniform float uExag;
varying float vMat;
varying vec3 vWorld;
void main(){
  vMat = matv;
  vec3 pos = vec3(position.xy, position.z * uExag);
  vWorld = pos;
  gl_Position = projectionMatrix * viewMatrix * vec4(pos, 1.0);
  #include <logdepthbuf_vertex>
}
`;

const nocturneFragment = /* glsl */ `
precision highp float;
#include <common>
#include <logdepthbuf_pars_fragment>
uniform float uExag;
uniform float uTime;
uniform vec3 uMoon;      // moonlight direction
uniform vec3 uFogColor;
uniform float uFogNear;
uniform float uFogFar;
uniform float uGlow;     // global water-glow gain (slider)
varying float vMat;
varying vec3 vWorld;
${NOISE_GLSL}

void main(){
  #include <logdepthbuf_fragment>
  vec3 fdx = dFdx(vWorld);
  vec3 fdy = dFdy(vWorld);
  vec3 N = normalize(cross(fdx, fdy));
  if (N.z < 0.0) N = -N;
  float zReal = vWorld.z / max(uExag, 0.001);
  float slope = 1.0 - clamp(N.z, 0.0, 1.0);
  int m = int(vMat + 0.5);
  vec3 V = normalize(cameraPosition - vWorld);
  vec3 col;

  bool water = (m == 7 || m == 8 || m == 9 || m == 11);
  if (water) {
    // Bioluminescent water: streams the brightest thin veins, sea a vast dim
    // glow. Values pushed above 1 so the bloom pass blooms them into light.
    vec3 glowCol = (m == 9) ? vec3(0.35, 1.00, 0.92) :   // stream  — bright cyan
                   (m == 8) ? vec3(0.24, 0.86, 1.00) :   // river   — cyan-blue
                   (m == 7) ? vec3(0.16, 0.68, 0.96) :   // lake    — teal
                              vec3(0.05, 0.30, 0.52);    // sea     — deep dim
    float base = (m == 9) ? 2.3 : (m == 8) ? 1.9 : (m == 7) ? 1.4 : 0.8;
    // slow shimmer + fine ripple, drifting with time
    float shimmer = 0.75 + 0.5 * _fb(vWorld * 0.045 + vec3(0.0, 0.0, uTime * 0.25));
    float ripple  = 0.85 + 0.3 * _fb(vWorld * 0.4 + vec3(uTime * 0.6, 0.0, 0.0));
    float fres = pow(1.0 - abs(dot(V, N)), 2.0);          // rims glow hotter
    col = glowCol * base * uGlow * shimmer * ripple * (0.65 + 0.7 * fres);
  } else {
    // Moonlit land: dark desaturated blue, paler rock, cold snow that catches
    // the moon. Keep just enough relief lighting to read the terrain form.
    vec3 low  = vec3(0.020, 0.035, 0.065);
    vec3 high = vec3(0.075, 0.10, 0.145);
    vec3 land = mix(low, high, smoothstep(0.0, 420.0, zReal));
    land = mix(land, vec3(0.14, 0.16, 0.205), smoothstep(0.24, 0.5, slope)); // rock
    float tint = _fb(vWorld * 0.02 + 12.0);
    land *= 0.85 + 0.3 * tint;                             // gentle macro variation
    float md = clamp(dot(N, normalize(uMoon)), 0.0, 1.0);
    col = land * (0.16 + 0.7 * md);
    // cold snow glow on high gentle ground
    float snow = smoothstep(430.0, 540.0, zReal) * (1.0 - smoothstep(0.30, 0.55, slope));
    col = mix(col, vec3(0.45, 0.56, 0.82) * (0.35 + 0.75 * md), snow);
    // faint moon specular sheen
    vec3 H = normalize(normalize(uMoon) + V);
    col += pow(clamp(dot(N, H), 0.0, 1.0), 22.0) * 0.05 * vec3(0.6, 0.7, 1.0);
  }

  // Night fog to a deep blue-black so distance melts into the sky.
  float fogF = smoothstep(uFogNear, uFogFar, length(vWorld - cameraPosition));
  col = mix(col, uFogColor, fogF * (water ? 0.7 : 1.0)); // let far water keep some glow
  gl_FragColor = vec4(col, 1.0);
}
`;

/**
 * Terrain material for the nocturne. `uTime` and `uGlow` are mutated per frame /
 * by the glow slider; `uExag` mirrors the exaggeration control.
 */
export function createNocturneTerrainMaterial({ exag = 1.4, fogColor = 0x05070d, fogNear = 6000, fogFar = 90000 } = {}) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uExag: { value: exag },
      uTime: { value: 0 },
      uMoon: { value: new THREE.Vector3(-0.35, 0.45, 0.72).normalize() },
      uFogColor: { value: new THREE.Color(fogColor) },
      uFogNear: { value: fogNear },
      uFogFar: { value: fogFar },
      uGlow: { value: 1.0 },
    },
    vertexShader: nocturneVertex,
    fragmentShader: nocturneFragment,
  });
}

const skyVertex = /* glsl */ `
varying vec3 vDir;
void main(){
  vDir = position;                 // sphere is centred on the camera; local pos = view direction
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const skyFragment = /* glsl */ `
precision highp float;
varying vec3 vDir;
uniform float uTime;
uniform vec3 uMoon;
${NOISE_GLSL}

// Procedural aurora: a shimmering band sitting above the horizon, green low
// fading to violet high, with vertical curtains and fine rays, drifting in time.
vec3 aurora(vec3 d){
  float h = d.z;
  if (h < 0.015) return vec3(0.0);
  float band = smoothstep(0.02, 0.22, h) * (1.0 - smoothstep(0.30, 0.72, h));
  float ang = atan(d.y, d.x);
  float curtain = _fb(vec3(ang * 2.6, h * 3.5 - uTime * 0.06, uTime * 0.04));
  curtain = pow(curtain, 2.2);
  float rays = 0.5 + 0.9 * _fb(vec3(ang * 22.0, h * 6.0, uTime * 0.18));
  float a = band * curtain * rays;
  vec3 lo = vec3(0.10, 0.95, 0.45);   // green
  vec3 hi = vec3(0.55, 0.18, 0.85);   // violet
  vec3 c = mix(lo, hi, smoothstep(0.12, 0.5, h));
  return c * a * 1.5;
}

void main(){
  vec3 d = normalize(vDir);
  float up = d.z;
  // midnight gradient: near-black zenith, faint teal-blue horizon glow
  vec3 zenith  = vec3(0.006, 0.012, 0.035);
  vec3 horizon = vec3(0.03, 0.07, 0.12);
  vec3 sky = mix(horizon, zenith, smoothstep(-0.05, 0.55, up));
  // a low, soft horizon after-glow band
  sky += vec3(0.05, 0.09, 0.11) * (1.0 - smoothstep(0.0, 0.18, abs(up - 0.02))) * 0.5;

  // stars in the upper sky (hash points, twinkling)
  vec3 sd = d * 380.0;
  float sv = _nh(floor(sd));
  float star = smoothstep(0.9975, 0.9998, sv) * smoothstep(0.03, 0.3, up);
  float tw = 0.6 + 0.4 * sin(uTime * 2.0 + sv * 90.0);
  sky += vec3(0.9, 0.95, 1.0) * star * tw;

  // the moon: soft disc + halo toward uMoon
  float md = dot(d, normalize(uMoon));
  sky += vec3(0.9, 0.93, 1.0) * smoothstep(0.9992, 0.9997, md);        // disc
  sky += vec3(0.35, 0.42, 0.6) * pow(clamp(md, 0.0, 1.0), 120.0) * 0.5; // halo

  sky += aurora(d);
  gl_FragColor = vec4(sky, 1.0);
}
`;

/**
 * Builds the sky dome mesh (inside-out sphere, no depth). Caller copies the
 * camera position into `mesh.position` each frame so it always surrounds the
 * viewer, and advances `mesh.material.uniforms.uTime`.
 */
export function createNocturneSky(radius = 170000) {
  const geom = new THREE.SphereGeometry(radius, 48, 32);
  const material = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uMoon: { value: new THREE.Vector3(-0.35, 0.45, 0.72).normalize() },
    },
    vertexShader: skyVertex,
    fragmentShader: skyFragment,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: false,
    fog: false,
  });
  const mesh = new THREE.Mesh(geom, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = -1;
  return mesh;
}
