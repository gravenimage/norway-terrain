import { prepareLayer } from '../services/prepare-layer.js';
import { prepareRoads } from '../core/road-grid.js';
import { readAsset } from '../core/load.js';
import { installRoadGrid } from '../rendering/uniform-bundles.js';
import { createOverlayLineMaterial } from '../rendering/overlay-line.js';

const TOWN_COLOR = '#7be0c8';

export function createRoadSystem({
  THREE,
  roadUniforms,
  overlayUniforms,
  roadsGroup,
  townsGroup,
  src = null,
  centerX = 0,
  centerY = 0,
  obstacles = null,
}) {

  /** Build a town/boundary line material using shared overlay uniforms plus color. */
  function makeLineMaterial(color) {
    return createOverlayLineMaterial({ THREE, overlayUniforms, color });
  }

  return {
    /**
     * Fetch `osm.bin`, parse OSM2 roads/towns, populate `townsGroup`, and update
     * `roadUniforms` textures used by the terrain shader.
     */
    async load() {
      const parsed = await prepareLayer('roads', await readAsset('osm.bin'),
        { src, centerX, centerY }, prepareRoads);
      for (const { verts } of parsed.townGroups) {
        const geom = new THREE.BufferGeometry();
        geom.setAttribute('position', new THREE.BufferAttribute(verts, 3));
        const mat = makeLineMaterial(TOWN_COLOR);
        const ls = new THREE.LineSegments(geom, mat);
        ls.frustumCulled = false;
        ls.renderOrder = 11;
        townsGroup.add(ls);
      }
      installRoadGrid(THREE, roadUniforms, parsed);
      obstacles?.setRoads(parsed.placement);
      document.getElementById('hud').insertAdjacentHTML('beforeend',
        `<br>roads: ${parsed.totalSegs.toLocaleString()} segs · kommune: ${parsed.townSegs.toLocaleString()} segs`);
    },
    /** Toggle road draping through `roadUniforms.uRoadShow` and the optional roads group. */
    setRoadsVisible(visible) {
      roadUniforms.uRoadShow.value = visible ? 1.0 : 0.0;
      if (roadsGroup) roadsGroup.visible = visible;
    },
    /** Toggle kommune/town boundary line visibility on the owned towns group. */
    setTownsVisible(visible) {
      townsGroup.visible = visible;
    },
    /** Set `overlayUniforms.uExag` for town/boundary line vertical exaggeration. */
    setExaggeration(value) {
      overlayUniforms.uExag.value = value;
    },
    /** Set `overlayUniforms.uOffset` for town/boundary line drape offset. */
    setDrapeOffset(value) {
      overlayUniforms.uOffset.value = value;
    },
  };
}
