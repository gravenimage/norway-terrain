// Texture coordinates are in world metres, independent of the tile pyramid,
// camera and vertical exaggeration. Colours go through the usual sun and fog.
export const groundGLSL = String.raw`
uniform sampler2D uGroundPattern;
uniform float uGroundDetail;

vec4 groundSample(vec2 uv, vec2 dx, vec2 dy) {
  #if __VERSION__ >= 300
    return textureGrad(uGroundPattern, uv, dx, dy);
  #else
    return texture2D(uGroundPattern, uv);
  #endif
}

vec3 groundPaint(vec3 base, float slope, float height) {
  vec2 p = vWorld.xy;
  vec2 dx = dFdx(p), dy = dFdy(p);
  float footprint = max(length(dx), length(dy));
  // Let the existing granite blend cover the paint on rock faces. A
  // separate slope cutoff here would expose whole unpainted triangles.
  float strength = uGroundDetail * (1.0-smoothstep(30.0,105.0,footprint));
  if (strength <= 0.0 || slope >= 0.5 || vRoadKind > 0.5 || vH < 1.0 || height > 470.0) return base;

  // Bend the meadows and fields with a much larger, oblique wash. Fixed
  // gradients keep this displacement smooth and identical at every zoom.
  mat2 valley = mat2(0.946,-0.324,0.324,0.946);
  vec2 climate = groundSample(valley*p/19317.0, vec2(1.0/64.0,0.0), vec2(0.0,1.0/64.0)).rg - 0.5;
  vec2 warp = climate*1360.0;
  mat2 turn = mat2(0.8,0.6,-0.6,0.8);
  vec4 meadow = groundSample(turn*(p+warp*0.24)/247.0, turn*dx/247.0, turn*dy/247.0);
  vec2 bend = (meadow.rg-0.5)*30.0 + vec2(0.82,-0.53)*height;
  vec4 broad = groundSample((p+warp+bend)/1373.0, dx/1373.0, dy/1373.0);
  vec4 tuft = groundSample((p+meadow.gr*3.0)/33.0, dx/33.0, dy/33.0);
  // Give the regional wash more weight as small fields recede.
  float region = smoothstep(2.0,36.0,footprint);
  vec2 cover = mix(broad.rg, climate.gr+0.5, 0.50*region);
  float dry = 0.50*cover.r + 0.09*climate.g + 0.33*meadow.g + 0.17*tuft.r;
  float growth = 0.42*cover.g + 0.08*climate.r + 0.38*meadow.r + 0.20*tuft.g;
  float highland = smoothstep(90.0,330.0,height);
  float pasture = (1.0-smoothstep(0.018,0.16,slope)) * (1.0-highland);
  float field = pasture*(broad.a-0.54)*(1.0-0.52*region);
  dry += 0.34*field;
  growth += 0.23*field;

  // Cool damp hollows, fresh grass and sun-bleached tips. Higher up,
  // the brighter grass gives way to olive moss and russet heather.
  vec3 hollow = mix(vec3(0.085,0.235,0.115), vec3(0.135,0.165,0.11), highland);
  vec3 grass = mix(vec3(0.205,0.37,0.125), vec3(0.265,0.295,0.135), highland);
  vec3 heath = mix(vec3(0.43,0.435,0.165), vec3(0.37,0.237,0.166), highland);
  vec3 paint = mix(hollow,grass,smoothstep(0.31,0.54,dry));
  paint = mix(paint,heath,smoothstep(0.565,0.74,dry));
  paint *= 0.83 + 0.39*smoothstep(0.36,0.65,growth);
  // Soft-edged clumps of pale lichen and a broken grain at walking scale.
  float lichen = smoothstep(0.64,0.74,tuft.r*0.56 + meadow.g*0.44);
  paint = mix(paint, vec3(0.46,0.46,0.32), lichen*(0.20+0.42*highland));
  float marks = (tuft.b-0.54)*0.25 + (meadow.b-0.54)*0.105;
  // Small broken drifts of flowering grass or pale stone. Use the
  // coarser wash to group the flecks rather than spreading them evenly.
  float drift = smoothstep(0.53,0.69,meadow.g + 0.25*(tuft.g-0.5));
  vec3 tips = mix(vec3(0.66,0.58,0.24),vec3(0.58,0.53,0.43),highland);
  paint = mix(paint,tips,0.48*drift*smoothstep(0.62,0.87,tuft.b));
  if (footprint < 0.45) {
    vec4 closeUp = groundSample(turn*p/6.7, turn*dx/6.7, turn*dy/6.7);
    float near = 1.0-smoothstep(0.12,0.45,footprint);
    marks += near*((closeUp.b-0.54)*0.29 + (closeUp.r-0.5)*0.11);
    float flecks = smoothstep(0.55,0.7,closeUp.g)*smoothstep(0.63,0.86,closeUp.b);
    paint = mix(paint,tips,near*flecks*0.66);
  }
  paint += vec3(1.0,1.08,0.60)*marks;
  return mix(base,paint,strength);
}
`;
