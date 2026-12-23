// Footprints © OpenStreetMap contributors, ODbL. Sources in docs/stavanger.md.
// Local grid metres and radians. Elevations fall back to BLD1 or quay level.
export const sites = [
  { id: 'domkirken', bearing: -0.48, name: 'Stavanger domkirke', model: 'cathedral', x: -56761.5, y: 3638.1, z: 10.6, angle: -0.57325, length: 65.9, width: 22.2 },
  { id: 'bispekapellet', bearing: -0.79, name: 'Bispekapellet', model: 'chapel', x: -56765.6, y: 3605.1, z: 8.5, angle: -0.75901, length: 17.1, width: 9.0 },
  { id: 'kongsgard', name: 'Kongsgård videregående skole', model: 'school', x: -56827.8, y: 3593.0, z: 4.9, angle: -0.77091, length: 46.5, width: 14.0 },
  { id: 'valberg', name: 'Valbergtårnet', model: 'valberg', x: -56846.0, y: 3914.3, z: 19.8, angle: 1.21591, length: 9.3, width: 9.3 },
  { id: 'petri', bearing: -2.27, name: 'St. Petri kirke', model: 'petri', x: -56556.4, y: 3717.3, z: 11.4, angle: -1.43448, length: 56.6, width: 24.5 },
  { id: 'johannes', name: 'St. Johannes kirke', model: 'johannes', x: -55879.2, y: 3418.3, z: 24.4, angle: 0.86767, length: 53.4, width: 47.7 },
  { id: 'frue', name: 'Frue kirke', model: 'frue', x: -56341.6, y: 3417.8, z: 32.2, angle: 0.63720, length: 43.0, width: 20.4 },
  { id: 'svithun', name: 'St. Svithun katolske kirke', model: 'svithun', x: -57029.0, y: 3245.8, z: 27.1, angle: -1.43415, length: 45.3, width: 22.0 },
  { id: 'oljemuseum', bearing: 1.32, name: 'Norsk Oljemuseum', model: 'petroleum', x: -56620.7, y: 4073.3, z: 2.1, angle: 0.38610, length: 76.1, width: 43.4 },
  { id: 'konserthus', bearing: 1.11, name: 'Stavanger konserthus', model: 'concert', x: -57275.6, y: 4369.6, z: 3.8, angle: -0.03427, length: 107.8, width: 60.3 },
  { id: 'solvberget', bearing: -1.6, name: 'Sølvberget', model: 'library', x: -56733.8, y: 3836.9, z: 8.9, angle: 0.12527, length: 89.3, width: 58.6 },
  { id: 'maritime', bearing: 1.25, name: 'Stavanger maritime museum', model: 'maritime', x: -57017.2, y: 3780.9, z: 2.1, angle: -1.09866, length: 21.2, width: 16.0 },
  { id: 'teater', name: 'Rogaland Teater', model: 'theatre', x: -56859.9, y: 3176.6, z: 16.1, angle: -1.32943, length: 48.5, width: 40.3 },
  { id: 'museum', bearing: -0.77, name: 'Stavanger Museum', model: 'museum', x: -56862.6, y: 3093.0, z: 25.0, angle: -1.37614, length: 72.7, width: 45.8 },
  { id: 'stasjon', name: 'Stavanger stasjon', model: 'station', x: -56866.5, y: 3343.5, z: 6.4, angle: -0.43170, length: 87.8, width: 50.6 },
  { id: 'atlantic', name: 'Radisson Blu Atlantic Hotel', model: 'atlantic', x: -56953.9, y: 3494.8, z: 14.6, angle: 1.50627, length: 103.3, width: 46.4 },
  { id: 'ledaal', name: 'Ledaal', model: 'ledaal', x: -57567.6, y: 3475.0, z: 51.0, angle: 0.31129, length: 28.9, width: 16.0 },
  { id: 'breidablikk', bearing: -1.2, name: 'Breidablikk', model: 'breidablikk', x: -57462.9, y: 3287.0, z: 40.6, angle: 0.26882, length: 22.1, width: 20.4 },
  { id: 'kunstmuseum', name: 'Stavanger kunstmuseum', model: 'artMuseum', x: -58709.4, y: 2250.5, z: 40.8, angle: -1.20804, length: 85.8, width: 58.4 },
  { id: 'arena', bearing: -1.1, name: 'DNB Arena', model: 'arena', x: -59471.5, y: 2201.7, z: 39.7, angle: -0.09177, length: 108.7, width: 74.4 },
  { id: 'valand', bearing: -0.79, name: 'Vålandstårnet', model: 'valand', x: -57218.3, y: 2323.2, z: 80.4, angle: -0.32141, length: 11.5, width: 11.4 },
  { id: 'stadion', name: 'Viking stadion', model: 'stadium', x: -57749, y: -2431, z: 4.3, angle: 0.55888, length: 162, width: 124 },
  { id: 'ullandhaug', bearing: -1, name: 'Ullandhaugtårnet', model: 'ullandhaug', x: -58742.7, y: 624.8, z: 135.3, angle: 0.27095, length: 9.7, width: 8.8 },
];

// The old extract has two shifted footprints and separate records for
// Oljemuseet's drums, Sølvberget's cinema and turrets, the radio tower base and Stadionparken.
const parts = [
  [-55872.7,3413.9,60.8,41.1], [-56869.4,3340.7,90,45],
  [-56653.8,4101.6,15.5,15.4], [-56636.2,4109.6,15.1,14.9], [-56618.6,4117.3,16.2,16.1],
  [-56757.1,3821.1,29.9,23.9], [-56735.6,3811.6,6.5,6], [-56739.8,3859.9,6,6],
  [-58743.1,623,18.8,18], [-57819.1,-2415.4,260.8,126.4],
];

// BLD1 has no OSM IDs. Match centre AND size, never array order or a whole
// exclusion radius. Remove only rendered indices so trees still avoid the site.
export function omitReplacedBuildings(records,bins,size) {
  function omit(x,y,length,width) {
    const key = Math.floor(x/size)*100000 + Math.floor(y/size);
    const ids = bins.get(key);
    if (!ids) return;
    const index = ids.findIndex(i => Math.abs(records.cx[i]-x)<1 && Math.abs(records.cy[i]-y)<1 &&
      Math.abs(records.length[i]-length)<1 && Math.abs(records.width[i]-width)<1);
    if (index>=0) ids.splice(index,1);
    if (!ids.length) bins.delete(key);
  }
  for (const {x,y,length,width} of sites) omit(x,y,length,width);
  for (const part of parts) omit(...part);
}

const holmegate = [[242,137,157],[66,177,168],[244,182,57],[182,140,205],[151,193,92],[218,95,57]];
const skagen = [[240,235,219],[188,106,36],[237,224,202],[151,45,30],[234,230,214]];
const timberWhite=[240,235,226];
const warehouseRed=[157,39,26];

// Narrow corridors along the mapped streets. Reuse the house instance and
// palette path, even for shops classified as flat-roofed commercial blocks.
export function timberPaint(x,y,length,width,height,hash) {
  if (length>36 || width>20 || height>19) return;
  if (x<-57035 && y>3770 && y<4260) {
    const strandgate=-57085-(y-3800)*0.36;
    if (x>strandgate-103 && x<strandgate+40) return timberWhite;
  }
  if (x>-56810 && x<-56775 && y>4040 && y<4074) return warehouseRed;
  if (x>-56906 && x<-56705 && Math.abs(y-3984-Math.max(0,-56773-x)*0.41)<19)
    return holmegate[hash%holmegate.length];
  if (y>3740 && y<4020 && Math.abs(x+56861+Math.min(36,(y-3760)*0.23))<23)
    return skagen[hash%skagen.length];
}

export function focusLandmark(id,camera,controls,exag) {
  const site = sites.find(s => s.id===id);
  if (!site) return false;
  const distance = Math.max(site.id==='ullandhaug' ? 100 : 62,site.length*1.35);
  const angle = site.angle + (site.bearing ?? 2.19);
  const z = site.z*exag+(site.id==='ullandhaug' ? 31 : site.id==='petri' ? 21 : 10);
  controls.target.set(site.x,site.y,z);
  camera.position.set(site.x+Math.cos(angle)*distance,site.y+Math.sin(angle)*distance,z+(site.id==='stadion' ? 0.86 : 0.43)*distance);
  controls.minDistance=18;
  camera.near=0.75;
  camera.updateProjectionMatrix();
  controls.update();
  return true;
}
