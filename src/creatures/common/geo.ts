import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/**
 * Small toolkit for building creature meshes out of deformed primitives with
 * baked vertex colours. Everything is merged into one geometry per rigid part.
 */

export type ColorFn = (x: number, y: number, z: number, nx: number, ny: number, nz: number) => THREE.ColorRepresentation | THREE.Color;
export type Deform = (v: THREE.Vector3) => void;

const tmpV = new THREE.Vector3();
const tmpC = new THREE.Color();

/** Normalise attributes so geometries can be merged (position, normal, uv, color; indexed). */
function prepare(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  let g = geo;
  if (!g.index) {
    const n = g.attributes.position.count;
    const idx = new Array(n);
    for (let i = 0; i < n; i++) idx[i] = i;
    g.setIndex(idx);
  }
  if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
  if (!g.attributes.color) paint(g, '#ffffff');
  for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'uv', 'color'].includes(k)) g.deleteAttribute(k);
  g.morphAttributes = {};
  return g;
}

/** Bake a colour (constant or per-vertex function evaluated in the part's current space). */
export function paint(geo: THREE.BufferGeometry, color: THREE.ColorRepresentation | ColorFn): THREE.BufferGeometry {
  const pos = geo.attributes.position;
  const nrm = geo.attributes.normal;
  const arr = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    if (typeof color === 'function') {
      const r = color(pos.getX(i), pos.getY(i), pos.getZ(i), nrm?.getX(i) ?? 0, nrm?.getY(i) ?? 1, nrm?.getZ(i) ?? 0);
      if (r instanceof THREE.Color) tmpC.copy(r); else tmpC.set(r);
    } else tmpC.set(color);
    arr[i * 3] = tmpC.r; arr[i * 3 + 1] = tmpC.g; arr[i * 3 + 2] = tmpC.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export function deform(geo: THREE.BufferGeometry, fn: Deform): THREE.BufferGeometry {
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    tmpV.fromBufferAttribute(pos, i);
    fn(tmpV);
    pos.setXYZ(i, tmpV.x, tmpV.y, tmpV.z);
  }
  geo.computeVertexNormals();
  return geo;
}

export function ellipsoid(rx: number, ry: number, rz: number, w = 16, h = 12): THREE.BufferGeometry {
  return new THREE.SphereGeometry(1, w, h).scale(rx, ry, rz);
}

/**
 * Tapered limb along +Y from 0 to `length` (so a segment can be oriented from
 * joint A to joint B with a single quaternion).
 */
export function limb(r0: number, r1: number, length: number, radial = 7, rounded = true): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(r1, r0, length, radial, 3, rounded);
  g.translate(0, length / 2, 0);
  if (!rounded) return g;
  // Rounded joints: add small spheres at both ends so bends don't show gaps.
  const a = new THREE.SphereGeometry(r0 * 1.02, radial, 5);
  const b = new THREE.SphereGeometry(r1 * 1.02, radial, 5).translate(0, length, 0);
  return merge([g, a, b]);
}

export function cone(r: number, h: number, radial = 6): THREE.BufferGeometry {
  return new THREE.ConeGeometry(r, h, radial, 1).translate(0, h / 2, 0);
}

/** Lathe around the z axis from a profile of [z, radius] pairs (z ascending, tail→head). */
export function latheZ(profile: Array<[number, number]>, segments = 14): THREE.BufferGeometry {
  const pts = profile.map(([z, r]) => new THREE.Vector2(Math.max(r, 1e-4), z));
  const g = new THREE.LatheGeometry(pts, segments);
  // Lathe revolves around Y; rotate so the axis is Z (y→z).
  g.rotateX(Math.PI / 2);
  // After rotateX(+90°), +y → +z. Profile z ascending maps to +z.
  return g;
}

/** Thin flat shape (wings, fins) in the XZ plane with a tiny thickness, double sided via material. */
export function flatShape(points: Array<[number, number]>, thickness = 0.004): THREE.BufferGeometry {
  const shape = new THREE.Shape(points.map(([x, z]) => new THREE.Vector2(x, z)));
  const g = new THREE.ExtrudeGeometry(shape, { depth: thickness, bevelEnabled: false, steps: 1 });
  // Shape is in XY, extruded along +Z. Rotating +90° about X maps shape y → +z and depth → -y.
  g.rotateX(Math.PI / 2);
  g.translate(0, thickness / 2, 0);
  g.computeVertexNormals();
  return g;
}

export function merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const prepared = parts.map(prepare);
  const g = mergeGeometries(prepared, false);
  if (!g) throw new Error('[creatures] merge failed');
  g.computeBoundingSphere();
  return g;
}

/** Cheap deterministic hash noise for surface lumps (no allocations). */
export function hash3(x: number, y: number, z: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453;
  return s - Math.floor(s);
}

export function lumps(geo: THREE.BufferGeometry, amount: number, freq: number): THREE.BufferGeometry {
  const pos = geo.attributes.position;
  const nrm = geo.attributes.normal;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const n = Math.sin(x * freq) * Math.sin(y * freq * 1.3 + 1.7) * Math.sin(z * freq * 0.9 + 0.4);
    const d = n * amount;
    pos.setXYZ(i, x + nrm.getX(i) * d, y + nrm.getY(i) * d, z + nrm.getZ(i) * d);
  }
  geo.computeVertexNormals();
  return geo;
}

const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _mm = new THREE.Matrix4();
const _qq = new THREE.Quaternion();
const _one = new THREE.Vector3(1, 1, 1);
const _up = new THREE.Vector3(0, 1, 0);

/** A tapered limb from point a to point b, baked into the part's own space. */
export function limbBetween(
  ax: number, ay: number, az: number, bx: number, by: number, bz: number,
  r0: number, r1: number, radial = 7,
): THREE.BufferGeometry {
  _a.set(ax, ay, az);
  _b.set(bx, by, bz).sub(_a);
  const len = _b.length();
  const g = limb(r0, r1, len, radial);
  _qq.setFromUnitVectors(_up, _b.normalize());
  g.applyMatrix4(_mm.compose(_a, _qq, _one));
  return g;
}

/** Linear colour ramp helper for painters. */
export function ramp(a: THREE.ColorRepresentation, b: THREE.ColorRepresentation): (t: number) => THREE.Color {
  const ca = new THREE.Color(a);
  const cb = new THREE.Color(b);
  const out = new THREE.Color();
  return (t: number) => out.copy(ca).lerp(cb, Math.min(1, Math.max(0, t)));
}
