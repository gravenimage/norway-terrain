/**
 * @file Defines the terrain height texture contract shared by CPU tile loading and GPU shader sampling.
 * Height PNGs are uploaded with flipY disabled, so shaders intentionally sample with flipped Y to preserve tile addressing invariants.
 */
export const HEIGHT_TEXTURE_CONTRACT = Object.freeze({
  encoding: 'mapbox-rgb',
  units: 'metres',
  shaderSampleY: 'flipped',
  decodedRangeMetres: [-10000, 14835],
  uniforms: ['uHeight', 'uElevMax', 'uExag', 'uTile', 'uSeg'],
});

// Region heights have a constant Mapbox high byte of 1. The mapped
// pyramid reuses that channel for filtered inland water coverage.
export const heightDecoderGLSL = String.raw`
uniform bool uMappedWater;
float decode(vec3 c) {
  float highByte = uMappedWater ? 1.0 : c.r*255.0;
  return -10000.0 + (highByte*65536.0 + c.g*255.0*256.0 + c.b*255.0)*0.1;
}
`;
