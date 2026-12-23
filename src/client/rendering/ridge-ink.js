import { vertexShader } from '../shaders/terrain-shader.js';

// Use the same vertex displacement and logarithmic depth as the visible tiles.
// A terrain-only pass keeps trees, buildings and labels out of the ridge lines.
const fragmentShader = `
#include <logdepthbuf_pars_fragment>
void main() {
  #include <logdepthbuf_fragment>
  gl_FragColor = vec4(0.0);
}
`;

export function createRidgeInk(THREE, renderer) {
  const scene = new THREE.Scene();
  const depthMeshes = new WeakMap();
  const viewport = new THREE.Vector4();
  const uniforms = {
    uRidgeDepth: { value: null },
    uRidgeViewport: { value: viewport },
  };
  let target;

  function prepare(camera, tiles, enabled) {
    viewport.set(0, 0, 0, 0);
    if (!enabled || !tiles.length || !renderer.capabilities.isWebGL2) return;

    const { width, height } = renderer.domElement;
    if (!width || !height) return;
    // Cap the extra buffer independently of the display's device pixel ratio.
    const scale = Math.min(1, 1440 / width, 900 / height);
    const w = Math.max(1, Math.round(width * scale));
    const h = Math.max(1, Math.round(height * scale));
    if (!target) {
      target = new THREE.WebGLRenderTarget(w, h, {
        format: THREE.RedFormat, depthTexture: new THREE.DepthTexture(w, h),
      });
      uniforms.uRidgeDepth.value = target.depthTexture;
    }
    target.setSize(w, h);

    // Three caches the uniforms object when it compiles a material. Pool order
    // changes between frames, so pair each depth mesh with its own tile's
    // live uniforms for its lifetime, never with a position in the draw list.
    for (const tile of tiles) {
      const values = tile.material.uniforms;
      let mesh = depthMeshes.get(values);
      if (!mesh) {
        const material = new THREE.ShaderMaterial({
          vertexShader, fragmentShader, uniforms: values, colorWrite: false,
        });
        mesh = new THREE.Mesh(tile.geometry, material);
        mesh.frustumCulled = false;
        depthMeshes.set(values, mesh);
      }
      mesh.geometry = tile.geometry;
      scene.add(mesh);
    }
    const previous = renderer.getRenderTarget();
    try {
      renderer.setRenderTarget(target);
      renderer.render(scene, camera);
    } finally {
      renderer.setRenderTarget(previous);
      // A pooled tile can switch from a detailed surface to the shared grid.
      // Do not keep references to evicted road and lake geometry.
      for (const mesh of scene.children) mesh.geometry = null;
      scene.clear();
    }
    // Convert differences in log depth to approximate slopes per depth texel.
    viewport.set(1 / width, 1 / height, h * Math.log1p(camera.far) * camera.projectionMatrix.elements[5] / 2, 1 / h);
  }

  return { uniforms, prepare };
}
