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

    // Reuse draw slots, borrowing the selected tile geometry and uniforms only
    // for this pass. A slot must never pin an evicted road or lake tile.
    for (let i = 0; i < tiles.length; i++) {
      let mesh = scene.children[i];
      if (!mesh) {
        const material = new THREE.ShaderMaterial({ vertexShader, fragmentShader, colorWrite: false });
        mesh = new THREE.Mesh(tiles[i].geometry, material);
        mesh.frustumCulled = false;
        scene.add(mesh);
      }
      mesh.visible = true;
      mesh.geometry = tiles[i].geometry;
      mesh.material.uniforms = tiles[i].material.uniforms;
    }
    const previous = renderer.getRenderTarget();
    try {
      renderer.setRenderTarget(target);
      renderer.render(scene, camera);
    } finally {
      renderer.setRenderTarget(previous);
      for (let i = 0; i < tiles.length; i++) {
        const mesh = scene.children[i];
        mesh.visible = false;
        mesh.geometry = null;
        mesh.material.uniforms = null;
      }
    }
    // Convert differences in log depth to approximate slopes per depth texel.
    viewport.set(1 / width, 1 / height, h * Math.log1p(camera.far) * camera.projectionMatrix.elements[5] / 2, 1 / h);
  }

  return { uniforms, prepare };
}
