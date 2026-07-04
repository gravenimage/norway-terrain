/**
 * @file Fetches TIN1 tiles, expands them into THREE geometry, and caches built meshes
 * with an LRU policy. Availability gating and LRU eviction ordering are delegated to
 * the pure helpers in tin-lod.js so they stay covered by `node --test`. Imports THREE
 * via the bare 'three' specifier, resolved by tin.html's import map at runtime (same
 * CDN importmap as viewer.html) — not node-tested itself, matching tin-material.js. See
 * docs/plans/2026-07-04-tin-wireframe/04-client-viewer.md (D4).
 */

import * as THREE from 'three';
import { parseTin1 } from './tin-parse.js';
import { expandTile } from './tin-geometry.js';
import { parseAvailability, hasTile, selectLruEvictions } from './tin-lod.js';

/**
 * Formats the tile-cache/in-flight map key, matching tile-pyramid.js's tileKey format.
 */
function key(z, x, y) {
  return `${z}/${x}/${y}`;
}

/**
 * Creates the tile source: loads tin/meta.json once, exposes an availability gate
 * (`has`), and an LRU-cached, in-flight-deduped tile loader (`request`/`getMesh`) that
 * turns a fetched TIN1 buffer into a THREE.Mesh sharing one material.
 */
export function createTinSource({
  metaUrl = 'tin/meta.json',
  tileUrl = (z, x, y) => `tin/${z}/${x}/${y}.bin`,
  material,
  cacheCapacity = 300,
  fetchImpl = fetch,
} = {}) {
  let availability = new Map();
  let centerX = 0;
  let centerY = 0;
  let meta = null;

  const metaReady = fetchImpl(metaUrl)
    .then((res) => res.json())
    .then((json) => {
      meta = json;
      centerX = json.centerX;
      centerY = json.centerY;
      availability = parseAvailability(json.tiles);
      return json;
    });

  // key -> { mesh, geometry, lastUsed, z, x, y, counts }
  const cache = new Map();
  // key -> { abort() }, tracks in-flight fetches for dedupe + cancellation on evict
  const inflight = new Map();

  function has(z, x, y) {
    return hasTile(availability, z, x, y);
  }

  function isCached(z, x, y) {
    return cache.has(key(z, x, y));
  }

  /**
   * Returns the cached mesh for a tile and refreshes its LRU timestamp, or null if the
   * tile is not yet built (still fetching, or never requested).
   */
  function getMesh(z, x, y) {
    const entry = cache.get(key(z, x, y));
    if (!entry) return null;
    entry.lastUsed = performance.now();
    return entry.mesh;
  }

  /**
   * Enforces cacheCapacity by disposing the least-recently-used tile geometries first.
   * Eviction order comes from the pure selectLruEvictions helper in tin-lod.js.
   */
  function evict() {
    const evictions = selectLruEvictions(cache, cacheCapacity);
    for (const k of evictions) {
      const entry = cache.get(k);
      if (!entry) continue;
      entry.geometry.dispose();
      cache.delete(k);
    }
  }

  /**
   * Cancels an in-flight fetch for a tile that was never drawn before being evicted
   * from the desired set, freeing bandwidth/CPU for tiles still wanted this frame.
   */
  function abortPending(z, x, y) {
    const k = key(z, x, y);
    const pending = inflight.get(k);
    if (pending) {
      pending.abort();
      inflight.delete(k);
    }
  }

  /**
   * Fetches, parses, and expands one tile, then builds its non-indexed THREE.Mesh and
   * inserts it into the LRU cache. Fire-and-forget with in-flight dedupe: repeated
   * calls for the same tile while a fetch is outstanding are no-ops.
   */
  async function request(z, x, y) {
    const k = key(z, x, y);
    if (cache.has(k) || inflight.has(k)) return;
    if (!has(z, x, y)) return;

    const controller = new AbortController();
    inflight.set(k, { abort: () => controller.abort() });

    try {
      const res = await fetchImpl(tileUrl(z, x, y), { signal: controller.signal });
      if (!res.ok) {
        throw new Error(`tin-source: fetch failed for ${k} (status ${res.status})`);
      }
      const buf = await res.arrayBuffer();
      const parsed = parseTin1(buf);
      const expanded = expandTile(parsed, centerX, centerY);

      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(expanded.position, 3));
      geometry.setAttribute('bary', new THREE.BufferAttribute(expanded.bary, 3));
      geometry.setAttribute('matv', new THREE.BufferAttribute(expanded.matv, 1));
      geometry.setAttribute('normal', new THREE.BufferAttribute(expanded.normal, 3));
      geometry.userData.counts = expanded.counts;

      const mesh = new THREE.Mesh(geometry, material);
      mesh.visible = false;
      cache.set(k, { mesh, geometry, lastUsed: performance.now(), z, x, y, counts: expanded.counts });
      evict();
    } catch (err) {
      if (err?.name !== 'AbortError') {
        console.warn(`tin-source: failed to load tile ${k}`, err);
      }
    } finally {
      inflight.delete(k);
    }
  }

  return {
    metaReady,
    has,
    isCached,
    getMesh,
    request,
    evict,
    abortPending,
    get cacheSize() { return cache.size; },
    get centerX() { return centerX; },
    get centerY() { return centerY; },
    get meta() { return meta; },
  };
}
