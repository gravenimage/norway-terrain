import { landmarkGroups, focusLandmark } from '../features/landmarks/sites.js';

// Keep one return point across jumps. A tour never replaces the saved map view.
export function attachLandmarkPicker({ camera, controls, appState, roadTripSystem, invalidate }) {
  const select=document.getElementById('landmark');
  if (!select) return () => false;
  for (const {name:label,sites} of landmarkGroups) {
    const group=document.createElement('optgroup');
    group.label=label;
    for (const {name,id} of sites) group.append(new Option(name,id));
    select.append(group);
  }
  let previous;
  function jump(id) {
    if (!id && previous) {
      camera.position.copy(previous.position);
      controls.target.copy(previous.target);
      controls.minDistance=previous.minDistance;
      camera.near=previous.near;
      camera.updateProjectionMatrix();
      controls.update();
      previous=null;
      select.options[0].text='Landmarks…';
    } else if (id) {
      previous ??= { position:camera.position.clone(), target:controls.target.clone(),
        minDistance:controls.minDistance, near:camera.near };
      focusLandmark(id,camera,controls,appState.get('exag'));
      select.options[0].text='Return to map view';
      const buildings=document.getElementById('showBld');
      if (buildings && !buildings.checked) buildings.click();
    }
    invalidate();
  }
  select.onchange=()=>jump(select.value);
  roadTripSystem.onChange(({mode})=>{ select.disabled=mode==='driving'; });
  const id=new URLSearchParams(window.location.search).get('landmark');
  if (id) {
    select.value=id;
    if (select.value) jump(id);
    else select.selectedIndex=0;
  }
  return () => Boolean(previous);
}
