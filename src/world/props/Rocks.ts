import * as THREE from 'three';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { Simplex2, mulberry32 } from '../../utils/noise';
import { GeoBuilder } from '../vegetation/GeoBuilder';
import { SURF } from '../vegetation/Materials';

/**
 * Procedural rock shapes: displaced icospheres with flattened bases.
 * Variants: 0 rounded boulder, 1 flat slab, 2 jagged/angular.
 * Returns render geometry plus a low-poly point cloud for convex-hull colliders.
 */
export interface RockShape {
  geometry: THREE.BufferGeometry;
  hull: Float32Array;
}

function displace(p: THREE.Vector3, variant: number, n: Simplex2): void {
  const d = p.clone().normalize();
  let r = 1 + n.fbm(d.x * 1.3 + variant * 7, d.y * 1.3 + d.z * 1.1, 3) * 0.28;
  if (variant === 2) {
    // faceted: quantise the direction a little for planar breaks
    r += Math.abs(n.noise(d.x * 2.5 + 3, d.z * 2.5 - d.y)) * 0.25;
  }
  r += n.noise(d.x * 6 + 11, d.y * 6 - d.z * 4) * 0.05;
  p.copy(d).multiplyScalar(r);
  if (variant === 1) { p.y *= 0.45; p.x *= 1.25; }
  if (variant === 0) p.y *= 0.8;
  if (variant === 2) p.y *= 1.1;
  // flattened base (rocks sit into the ground)
  if (p.y < -0.3) p.y = -0.3 + (p.y + 0.3) * 0.15;
}

export function rockShape(variant: number, detail = variant === 2 ? 2 : 3): RockShape {
  const n = new Simplex2(100 + variant * 31);
  let g: THREE.BufferGeometry = new THREE.IcosahedronGeometry(1, detail);
  g.deleteAttribute('normal');
  g.deleteAttribute('uv');
  const pos = g.attributes.position as THREE.BufferAttribute;
  const p = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i);
    displace(p, variant, n);
    pos.setXYZ(i, p.x, p.y, p.z);
  }
  g = mergeVertices(g, 1e-4);
  if (variant === 2) g = g.toNonIndexed(); // hard facets
  g.computeVertexNormals();
  const count = g.attributes.position.count;
  const b = new GeoBuilder();
  // Copy into the attribute layout the shared materials expect.
  const P = g.attributes.position as THREE.BufferAttribute;
  const N = g.attributes.normal as THREE.BufferAttribute;
  const q = new THREE.Vector3(), m = new THREE.Vector3();
  const white = new THREE.Color(1, 1, 1);
  for (let i = 0; i < count; i++) {
    q.fromBufferAttribute(P, i);
    m.fromBufferAttribute(N, i);
    b.vertex(q, m, q.x, q.z, white, 0, 0, SURF.ROCK);
  }
  if (g.index) for (let i = 0; i < g.index.count; i++) b.idx.push(g.index.getX(i));
  else for (let i = 0; i < count; i++) b.idx.push(i);
  const geometry = b.build();

  const lo = new THREE.IcosahedronGeometry(1, 1);
  const lp = lo.attributes.position as THREE.BufferAttribute;
  const pts: number[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < lp.count; i++) {
    p.fromBufferAttribute(lp, i);
    const k = `${p.x.toFixed(3)},${p.y.toFixed(3)},${p.z.toFixed(3)}`;
    if (seen.has(k)) continue;
    seen.add(k);
    displace(p, variant, n);
    pts.push(p.x * 0.97, p.y * 0.97, p.z * 0.97);
  }
  return { geometry, hull: new Float32Array(pts) };
}

/** Small angular flint nodule. */
export function flintModel(): GeoBuilder {
  const rand = mulberry32(77);
  const g = new THREE.OctahedronGeometry(0.1, 0); // already non-indexed
  const pos = g.attributes.position as THREE.BufferAttribute;
  const p = new THREE.Vector3();
  const moved = new Map<string, THREE.Vector3>();
  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i);
    const k = `${p.x.toFixed(3)},${p.y.toFixed(3)},${p.z.toFixed(3)}`;
    let t = moved.get(k);
    if (!t) {
      t = p.clone().multiply(new THREE.Vector3(1.4 + rand() * 0.4, 0.6 + rand() * 0.3, 0.9 + rand() * 0.3));
      moved.set(k, t);
    }
    pos.setXYZ(i, t.x, t.y + 0.05, t.z);
  }
  g.computeVertexNormals();
  const b = new GeoBuilder();
  const N = g.attributes.normal as THREE.BufferAttribute;
  const n = new THREE.Vector3();
  const c = new THREE.Color('#2a2724');
  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i);
    n.fromBufferAttribute(N, i);
    b.vertex(p, n, 0, 0, c, 0, 0, SURF.PLAIN);
    b.idx.push(i);
  }
  return b;
}

/** Scallop-like shell: a ribbed fan. */
export function shellModel(): GeoBuilder {
  const b = new GeoBuilder();
  const n = new THREE.Vector3(0, 1, 0);
  const c = new THREE.Color('#efe3d0');
  const ribs = 9;
  const hinge = b.vertex(new THREE.Vector3(0, 0.006, -0.03), n, 0.5, 0, c, 0, 0);
  const rim: number[] = [];
  for (let k = 0; k <= ribs * 2; k++) {
    const a = -1.1 + (k / (ribs * 2)) * 2.2;
    const r = 0.055 + (k % 2 ? 0.004 : 0);
    const y = 0.012 + (k % 2 ? 0.004 : 0);
    rim.push(b.vertex(new THREE.Vector3(Math.sin(a) * r, y, -0.03 + Math.cos(a) * r), n, k / (ribs * 2), 1, c.clone().multiplyScalar(k % 2 ? 1 : 0.85), 0, 0));
  }
  for (let k = 0; k < rim.length - 1; k++) b.tri(hinge, rim[k + 1], rim[k]);
  return b;
}

/** Bleached driftwood log with a couple of snapped branch stubs. `len` in metres. */
export function driftwoodModel(seed: number, len: number, r: number): GeoBuilder {
  const rand = mulberry32(seed);
  const b = new GeoBuilder();
  const c = new THREE.Color('#b8ab98');
  const path: THREE.Vector3[] = [];
  const bend = (rand() - 0.5) * 0.5;
  for (let i = 0; i <= 6; i++) {
    const t = i / 6;
    path.push(new THREE.Vector3((t - 0.5) * len, r * 0.8 + Math.sin(t * Math.PI) * 0.05, Math.sin(t * Math.PI) * bend * len * 0.3));
  }
  b.tube(path, (i, a) => r * (1 - (i / 6) * 0.35) * (1 + 0.08 * Math.sin(a * 3 + i)), 7, () => ({ color: c, flex: 0 }), SURF.DRIFTWOOD, true);
  for (let k = 0; k < 2; k++) {
    const t = 0.3 + rand() * 0.5;
    const i = Math.floor(t * 6);
    const s = path[i];
    const dir = new THREE.Vector3((rand() - 0.5) * 0.6, 0.5 + rand() * 0.5, rand() < 0.5 ? 1 : -1).normalize();
    const bl = len * (0.12 + rand() * 0.1);
    b.tube([s.clone(), s.clone().addScaledVector(dir, bl * 0.6), s.clone().addScaledVector(dir, bl)], (j) => r * (0.4 - j * 0.1), 5,
      () => ({ color: c, flex: 0 }), SURF.DRIFTWOOD, true);
  }
  return b;
}
