/** @file TIN buildings with footprint exclusions and a one-metre ground sink. */
import { createBuildingLayer, parseBuildingsBuffer } from '../client/features/buildings.js';
import { makeHouseGeometry } from '../client/features/geometry-builders.js';
import { createBuildingMaterial } from '../client/rendering/material-factory.js';

export function createTinBuildings({ THREE, scene, elevationMax = 1800, url = 'buildings.bin', fetchImpl = fetch } = {}) {
  const group = new THREE.Group();
  scene.add(group);

  const uniforms = {
    uExag: { value: 1.4 },
    uExtraLift: { value: 0.0 },
    uSun: { value: new THREE.Vector3(0.4, 0.7, 0.6) },
    uFogColor: { value: new THREE.Color(0x0a0e16) },
    uFogNear: { value: 4000 },
    uFogFar: { value: 60000 },
    uFadeNear: { value: 18000 },
    uFadeFar: { value: 22000 },
  };
  const material = createBuildingMaterial(uniforms);

  const { addCell, ...layer } = createBuildingLayer({ THREE, group, uniforms, material, elevationMax });
  let stats = { total: 0, kept: 0, skippedFootprint: 0, cells: 0 };

  async function load(footprints = null) {
    try {
      // Overlap the requests, but wait for placement exclusions before instancing.
      const [buffer] = await Promise.all([
        fetchImpl(url).then(response => {
          if (!response.ok) throw new Error(url + ' HTTP ' + response.status);
          return response.arrayBuffer();
        }),
        footprints?.ready,
      ]);
      const { n, records, bins } = parseBuildingsBuffer(buffer);
      const house = makeHouseGeometry();
      let kept = 0, cells = 0;
      for (const ids of bins.values()) {
        const count = addCell(house, records, ids, { footprints, sink: 1 });
        kept += count;
        if (count) cells++;
      }
      stats = { total: n, kept, skippedFootprint: n - kept, cells };
    } catch (e) {
      console.warn('tin-buildings: buildings.bin not loaded:', e);
    }
  }

  return { ...layer, load, getStats: () => stats };
}
