/**
 * @file Shader string templates for instanced tree meshes with fogged alpha fades.
 */

import { roadMaskUniformsGLSL, roadMaskFunctionGLSL } from './road-mask-glsl.js';
import { fogFadeUniformsGLSL, fogBlendGLSL, distanceFadeAlphaGLSL } from './shared-chunks.js';

export const treeVertexShader = String.raw`
#include <common>
#include <logdepthbuf_pars_vertex>
attribute float aPart;
attribute vec3 iPos;
attribute vec2 iSize;
attribute float iRot;
attribute vec4 iFoliage; // crown colour, road lookup needed
attribute vec4 iProfile; // lower/upper ring heights and radii
uniform float uExag;
uniform float uExtraLift;
uniform float uFadeFar;
uniform vec3 uSun;
varying vec3 vColor;
varying vec3 vWorld;
varying float vCheckRoad;
void main(){
  vec3 root = vec3(iPos.xy, iPos.z * uExag + uExtraLift);
  // A 4 km cell can extend well beyond the tree fade. Reject entire
  // instances before evaluating crown transforms, lighting or road masks.
  vec3 delta = root - cameraPosition;
  float limit = uFadeFar + iSize.y + iSize.x;
  if (dot(delta, delta) > limit * limit) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  float c = cos(iRot), s = sin(iRot);
  vec2 radial = mat2(c, s, -s, c) * position.xy;
  float z = position.z;
  float radius = iSize.x;
  if (aPart > 0.5) {
    radius = min(0.42, radius * 0.095);
    vec3 bark = iProfile.z < 0.72 ? vec3(0.56,0.52,0.44) : vec3(0.23,0.14,0.08);
    vColor = bark * (0.56 + 0.28 * dot(radial, uSun.xy));
  } else {
    if (z < 0.25) {
      z = iProfile.x;
      radius *= iProfile.z;
    } else if (z < 0.75) {
      z = iProfile.y;
      radius *= iProfile.w;
    }
    // Offset the shoulders and apex with yaw, keeping the trunk rooted.
    radial += vec2(s, -c) * (position.z * (iProfile.w - 0.67));
    vec3 N = normalize(vec3(radial, position.z * 1.3 + 0.12));
    float light = 0.43 + 0.79 * max(0.0, dot(N, uSun));
    vColor = iFoliage.rgb * light * (0.70 + 0.50 * position.z);
  }
  vCheckRoad = iFoliage.w;
  vWorld = root + vec3(radial * radius, z * iSize.y);
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
  #include <logdepthbuf_vertex>
}`;

/**
 * Fragment shader for close tree meshes with wrapped sun lighting, fog, and distance fade.
 * Expects uSun, uFogColor, uFogNear/uFogFar, and uFadeNear/uFadeFar uniforms shared with feature materials.
 */
export const treeFragmentShader = String.raw`
precision highp float;
#include <common>
#include <logdepthbuf_pars_fragment>
varying float vCheckRoad;
varying vec3 vColor;
varying vec3 vWorld;
${fogFadeUniformsGLSL}
${roadMaskUniformsGLSL}
${roadMaskFunctionGLSL}
void main(){
  #include <logdepthbuf_fragment>
  float dist = length(vWorld - cameraPosition);
  ${distanceFadeAlphaGLSL}
  if (alpha < 0.01) discard;
  if (vCheckRoad > 0.5 && roadFootprintHalfWidth(vWorld.xy, 0.5) >= 0.0) discard;
  vec3 col = vColor;
  ${fogBlendGLSL}
  gl_FragColor = vec4(col, alpha);
}`;
