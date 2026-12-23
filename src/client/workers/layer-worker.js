import { prepareRoads } from '../core/road-grid.js';
import { prepareBuildings } from '../features/buildings.js';

function buffers(value, out) {
  if (ArrayBuffer.isView(value)) out.add(value.buffer);
  else if (value instanceof Map) for (const item of value.values()) buffers(item, out);
  else if (value && typeof value === 'object') for (const item of Object.values(value)) buffers(item, out);
}

self.onmessage = ({ data: { kind, buffer, options } }) => {
  try {
    const result = kind === 'roads' ? prepareRoads(buffer, options) : prepareBuildings(buffer);
    const transfer = new Set();
    buffers(result, transfer);
    self.postMessage(result, [...transfer]);
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
