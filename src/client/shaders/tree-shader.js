/**
 * @file Shader string templates for instanced tree meshes with fogged alpha fades.
 */

import { roadMaskUniformsGLSL, roadMaskFunctionGLSL } from './road-mask-glsl.js';
import { fogFadeUniformsGLSL, sunWrapLightingGLSL, fogBlendGLSL, distanceFadeAlphaGLSL } from './shared-chunks.js';

/**
 * Vertex shader for instanced tree meshes that scales canopy and trunk parts around terrain-anchored positions.
 * Expects aPart, iPos, iSize, iRot, iCanopyA, iCanopyB attributes plus uExag and uExtraLift uniforms.
 */
export const treeVertexShader = String.raw`
#include <common>
#include <logdepthbuf_pars_vertex>
attribute float aPart;
attribute vec3 iPos;
attribute vec2 iSize;        // x = base radius (m), y = height (m)
attribute float iRot;        // random yaw
attribute vec3 iCanopyA;     // lower / outer colour
attribute vec3 iCanopyB;     // upper colour
uniform float uExag;
uniform float uExtraLift;
varying vec3 vColor;
varying vec3 vNormal;
varying vec3 vWorld;
void main(){
  vec3 p = position;
  // canopy parts (0,1) scale by (radius, radius, height); trunk (2) scales tightly
  if (aPart < 1.5) {
    p.x *= iSize.x;
    p.y *= iSize.x;
    p.z *= iSize.y;
  } else {
    p.x *= iSize.x * 0.18;
    p.y *= iSize.x * 0.18;
    p.z *= iSize.y * 0.18;
  }
  float c = cos(iRot), s = sin(iRot);
  vec2 r = vec2(c*p.x - s*p.y, s*p.x + c*p.y);
  p.x = r.x; p.y = r.y;
  p += iPos;
  // baseZ is already a real terrain elevation; lift it by exag (terrain is exaggerated, so trees should sit on top)
  p.z = (iPos.z) * uExag + (p.z - iPos.z) + uExtraLift;
  vec3 N = normal;
  vec2 nr = vec2(c*N.x - s*N.y, s*N.x + c*N.y);
  N = normalize(vec3(nr, N.z));
  vNormal = N;
  if (aPart < 0.5)      vColor = iCanopyA;       // lower skirt
  else if (aPart < 1.5) vColor = iCanopyB;       // upper spike
  else                  vColor = vec3(0.27, 0.18, 0.10); // trunk
  vWorld = p;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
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
varying vec3 vNormal;
varying vec3 vColor;
varying vec3 vWorld;
${fogFadeUniformsGLSL}
${roadMaskUniformsGLSL}
${roadMaskFunctionGLSL}
void main(){
  #include <logdepthbuf_fragment>
  if (roadFootprintHalfWidth(vWorld.xy, 0.5) >= 0.0) discard;
  vec3 N = normalize(vNormal);
  float diff = clamp(dot(N, normalize(uSun)), 0.0, 1.0);
  ${sunWrapLightingGLSL({ low: 0.35, span: 0.80 })}
  vec3 col = vColor * wrap;
  float dist = length(vWorld - cameraPosition);
  ${fogBlendGLSL}
  ${distanceFadeAlphaGLSL}
  if (alpha < 0.01) discard;
  gl_FragColor = vec4(col, alpha);
}`;
