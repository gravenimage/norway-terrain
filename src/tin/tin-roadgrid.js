import { prepareRoads } from '../client/core/road-grid.js';
import { createSharedRoadUniforms, installRoadGrid } from '../client/rendering/uniform-bundles.js';

/** Keep the plain asphalt material when optional markings are unavailable. */
export function createTinRoadGrid({ THREE, url = 'osm.bin', fetchImpl = fetch } = {}) {
  const uniforms = createSharedRoadUniforms(THREE);
  const ready = (async () => {
    try {
      const response = await fetchImpl(url);
      if (!response.ok) throw new Error(url + ' HTTP ' + response.status);
      installRoadGrid(THREE, uniforms, prepareRoads(await response.arrayBuffer()));
    } catch (error) {
      console.warn('TIN road markings unavailable', error);
    }
  })();
  return { uniforms, ready };
}
