/** @file THREE.BufferGeometry builders consumed by buildings, forest, and amenities. */
import * as THREE from 'three';
import { TREE_ATTRIBUTES } from './forest-protocol.js?v=3';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/**
 * Build the unit house THREE.BufferGeometry consumed by the building system.
 * Produces position, normal, and aPart attributes where aPart distinguishes
 * walls from roof faces; building instances add iPos/iSize/iRot/color attrs.
 */
export function makeHouseGeometry(){
  const positions = [], normals = [], parts = [], indices = [];
  function face(points, normal, part) {
    const i = parts.length;
    for (const p of points) {
      positions.push(...p);
      normals.push(...normal);
      parts.push(part);
    }
    indices.push(i, i + 1, i + 2);
    if (points.length === 4) indices.push(i, i + 2, i + 3);
  }

  // wall corners (z=0 / z=1)
  const c000=[-.5,-.5,0], c100=[.5,-.5,0], c110=[.5,.5,0], c010=[-.5,.5,0];
  const c001=[-.5,-.5,1], c101=[.5,-.5,1], c111=[.5,.5,1], c011=[-.5,.5,1];
  // walls (no bottom / no top: top is replaced by roof)
  face([c000,c100,c101,c001], [0,-1,0], 0);
  face([c100,c110,c111,c101], [1,0,0], 0);
  face([c110,c010,c011,c111], [0,1,0], 0);
  face([c010,c000,c001,c011], [-1,0,0], 0);
  // roof: ridge along X axis, peak at z=2 (in unit space; scaled by iRoofH in shader)
  const rw=[-.5,0,2], re=[.5,0,2];
  face([c001,c101,re,rw], [0,-1,1], 1);
  face([c111,c011,rw,re], [0,1,1], 1);
  face([c001,rw,c011], [-1,0,0], 2);
  face([c101,c111,re], [1,0,0], 2);

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  g.setAttribute('aPart', new THREE.Uint8BufferAttribute(parts, 1));
  g.setIndex(indices);
  return g;
}

/**
 * Build a colored box BufferGeometry primitive used by amenity prop builders.
 */
export function buildColoredBox(w, l, h, ox, oy, oz, color){
  const g = new THREE.BoxGeometry(w, l, h);
  g.translate(ox, oy, oz + h * 0.5);
  const n = g.attributes.position.count;
  const c = new Float32Array(n * 3);
  for (let i = 0; i < n; i++){ c[i*3]=color[0]; c[i*3+1]=color[1]; c[i*3+2]=color[2]; }
  g.setAttribute('color', new THREE.BufferAttribute(c, 3));
  return g;
}
/**
 * Build a colored Z-up cylinder BufferGeometry primitive for amenity props.
 */
export function buildColoredCylinder(r, h, ox, oy, oz, color, radial=8){
  const g = new THREE.CylinderGeometry(r, r, h, radial);
  g.rotateX(Math.PI / 2); // Y-up → Z-up
  g.translate(ox, oy, oz + h * 0.5);
  const n = g.attributes.position.count;
  const c = new Float32Array(n * 3);
  for (let i = 0; i < n; i++){ c[i*3]=color[0]; c[i*3+1]=color[1]; c[i*3+2]=color[2]; }
  g.setAttribute('color', new THREE.BufferAttribute(c, 3));
  return g;
}
/**
 * Build a colored sphere BufferGeometry primitive for amenity props.
 */
export function buildColoredSphere(r, ox, oy, oz, color){
  const g = new THREE.SphereGeometry(r, 8, 6);
  g.translate(ox, oy, oz);
  const n = g.attributes.position.count;
  const c = new Float32Array(n * 3);
  for (let i = 0; i < n; i++){ c[i*3]=color[0]; c[i*3+1]=color[1]; c[i*3+2]=color[2]; }
  g.setAttribute('color', new THREE.BufferAttribute(c, 3));
  return g;
}

// Back-compat aliases for the internal builders in this file.
const _propBox = buildColoredBox;
const _propCyl = buildColoredCylinder;
const _propSphere = buildColoredSphere;

const _WOOD = [0.55, 0.35, 0.20];
const _DARK = [0.28, 0.18, 0.10];
const _METAL = [0.55, 0.55, 0.58];
const _STONE = [0.58, 0.56, 0.52];
const _SAND = [0.86, 0.76, 0.50];
const _RED = [0.78, 0.22, 0.20];
const _YEL = [0.92, 0.78, 0.20];
const _BLU = [0.25, 0.42, 0.78];
const _WHT = [0.92, 0.92, 0.92];

/**
 * Build the bench THREE.BufferGeometry consumed by amenity prop instancing;
 * returns merged colored box primitives with position, normal, and color attrs.
 */
export function buildBenchGeom(){
  return mergeGeometries([
    _propBox(1.8, 0.35, 0.06, 0, 0, 0.42, _WOOD),
    _propBox(1.8, 0.06, 0.40, 0, -0.14, 0.48, _WOOD),
    _propBox(0.08, 0.35, 0.42, -0.85, 0, 0, _DARK),
    _propBox(0.08, 0.35, 0.42,  0.85, 0, 0, _DARK),
  ], false);
}

/**
 * Build the picnic-table THREE.BufferGeometry consumed by amenity prop
 * instancing; returns merged colored box primitives with per-vertex colors.
 */
export function buildPicnicTableGeom(){
  return mergeGeometries([
    _propBox(2.0, 0.9, 0.06, 0, 0, 0.74, _WOOD),
    _propBox(2.0, 0.30, 0.05, 0, -0.7, 0.42, _WOOD),
    _propBox(2.0, 0.30, 0.05, 0,  0.7, 0.42, _WOOD),
    _propBox(0.08, 1.8, 0.74, -0.9, 0, 0, _DARK),
    _propBox(0.08, 1.8, 0.74,  0.9, 0, 0, _DARK),
  ], false);
}

/**
 * Build the lighthouse THREE.BufferGeometry consumed by amenity prop instancing;
 * returns merged colored cylinders/sphere with per-vertex color attributes.
 */
export function buildLighthouseGeom(){
  return mergeGeometries([
    _propCyl(1.4, 4.5, 0, 0, 0, _WHT, 14),
    _propCyl(1.55, 0.4, 0, 0, 4.5, _RED, 14),
    _propCyl(1.1, 1.4, 0, 0, 4.9, _WHT, 12),
    _propCyl(1.25, 0.4, 0, 0, 6.3, _RED, 12),
    _propSphere(0.7, 0, 0, 6.8, _RED),
  ], false);
}

export const amenityGeometryBuilders = Object.freeze({
  buildBenchGeom,
  buildPicnicTableGeom,
  buildLighthouseGeom,
});

// Two staggered pentagons, a crown tip and a tapered triangular trunk.
// The shader sets the ring heights and spreads separately for every tree.
export function makeTreeGeometry({ distant = false } = {}) {
  const points = [], faces = [];
  for (let ring = 0; ring < 2; ring++) {
    for (let i = 0; i < 5; i++) {
      const a = i * 2 * Math.PI / 5 + ring * 0.34;
      const r = i === 2 ? 0.84 : i === 4 ? 0.92 : 1;
      points.push(r * Math.cos(a), r * Math.sin(a), ring * 0.5);
    }
  }
  points.push(0.14, -0.08, 1);
  for (let i = 0; i < 5; i++) {
    const j = (i + 1) % 5;
    faces.push(i, j, i + 5, j, j + 5, i + 5, i + 5, j + 5, 10);
  }
  points.push(1, 0, -0.15, -0.5, 0.866, -0.15, -0.5, -0.866, -0.15, 0, 0, 0.8);
  faces.push(11, 12, 14, 12, 13, 14, 13, 11, 14);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
  geometry.setAttribute('aPart', new THREE.Uint8BufferAttribute(new Uint8Array(15).fill(1, 11), 1));
  if (distant) {
    // Share both instance and vertex buffers. At distance omit trunks and
    // connect a subset of each ring, preserving the species-specific profile.
    const start = faces.length;
    const ring = [0, 1, 3, 4];
    for (let k = 0; k < ring.length; k++) {
      const i = ring[k], j = ring[(k + 1) % ring.length];
      faces.push(i, j, i+5, j, j+5, i+5, i+5, j+5, 10);
    }
    geometry.userData.near = { start: 0, count: start };
    geometry.userData.far = { start, count: faces.length-start };
    geometry.setDrawRange(0, start);
  }
  geometry.setIndex(faces);
  return geometry;
}

export function buildTreeInstances(tree, bin) {
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setIndex(tree.index);
  geometry.setDrawRange(tree.drawRange.start, tree.drawRange.count);
  for (const name of ['position', 'aPart']) geometry.setAttribute(name, tree.getAttribute(name));
  let bytes = 0;
  for (const [name, width] of Object.entries(TREE_ATTRIBUTES)) {
    const array = bin[name];
    const used = array.subarray(0, bin.instanceCount * width);
    geometry.setAttribute(name, new THREE.InstancedBufferAttribute(used, width, array instanceof Uint8Array));
    bytes += array.byteLength;
  }
  geometry.instanceCount = bin.instanceCount;
  return { geometry, bytes };
}
