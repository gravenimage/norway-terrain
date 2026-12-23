/** One job in flight. A null bin acknowledges an empty or fully blocked cell. */
export const FWR_READY = 'ready';
export const FWS_INIT = 'init';
export const FWS_GENERATE = 'generate';
export const FWR_BIN = 'bin';
export const FWR_ERROR = 'error';

// Metres and yaw remain floats. Foliage and crown proportions are normalized
// bytes, so a tree takes 32 bytes including the road-mask flag.
export const TREE_ATTRIBUTES = { iPos: 3, iSize: 2, iRot: 1, iFoliage: 4, iProfile: 4 };

// The manifest still lists 4 km areas inside 16 km packs. Only generation
// and visibility use the finer grid, so existing packs need no rebuild.
export const TREE_CELL = 1000;
export const TREE_PACK_CELLS = 16000 / TREE_CELL;
