/** @file Pure CANO canopy binary parser for forest canopy mesh cells. */
import { parseMeshCells } from '../core/binary.js';

export const CANOPY_CONTRACT = Object.freeze({
  magic: 'CANO',
  units: 'metres',
  indexType: 'uint16',
});

export function parseCanopyBuffer(buffer) {
  return parseMeshCells(buffer, CANOPY_CONTRACT.magic);
}
