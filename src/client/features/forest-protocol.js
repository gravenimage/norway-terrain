/** One job in flight. A null bin acknowledges an empty or fully blocked cell. */
export const FWR_READY = 'ready';
export const FWS_INIT = 'init';
export const FWS_GENERATE = 'generate';
export const FWR_BIN = 'bin';
export const FWR_ERROR = 'error';

// Metres and yaw remain floats. Foliage and crown proportions are normalized
// bytes, so a tree takes 32 bytes including the road-mask flag.
export const TREE_ATTRIBUTES = { iPos: 3, iSize: 2, iRot: 1, iFoliage: 4, iProfile: 4 };
