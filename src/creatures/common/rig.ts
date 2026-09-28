import * as THREE from 'three';

/** Scratch objects shared by all rig maths (single-threaded, never retained). */
const UP = new THREE.Vector3(0, 1, 0);
const _d = new THREE.Vector3();
const _bend = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3(1, 1, 1);
const _m = new THREE.Matrix4();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();

/**
 * Two-bone IK. Writes the knee position into `outKnee` and the reachable foot
 * into `outFoot`. `pole` is the preferred bend direction (world space).
 */
export function solveTwoBone(
  hip: THREE.Vector3, foot: THREE.Vector3, a: number, b: number, pole: THREE.Vector3,
  outKnee: THREE.Vector3, outFoot: THREE.Vector3,
): void {
  _d.subVectors(foot, hip);
  let len = _d.length();
  if (len < 1e-5) { _d.set(0, -1, 0); len = 1e-5; } else _d.divideScalar(len);
  const reach = Math.min(Math.max(len, Math.abs(a - b) + 1e-3), a + b - 1e-4);
  const cosA = (a * a + reach * reach - b * b) / (2 * a * reach);
  const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));
  _bend.copy(pole).addScaledVector(_d, -pole.dot(_d));
  if (_bend.lengthSq() < 1e-8) _bend.set(0, 0, 1).addScaledVector(_d, -_d.z);
  _bend.normalize();
  outKnee.copy(hip).addScaledVector(_d, a * cosA).addScaledVector(_bend, a * sinA);
  outFoot.copy(hip).addScaledVector(_d, reach);
  // Keep the lower bone exactly `b` long.
  _p.subVectors(outFoot, outKnee).setLength(b);
  outFoot.copy(outKnee).add(_p);
}

/** Matrix for a +Y-aligned part spanning from `a` towards `b` (length baked into the geometry). */
export function segmentMatrix(out: THREE.Matrix4, a: THREE.Vector3, b: THREE.Vector3, scale = 1, roll?: THREE.Quaternion): THREE.Matrix4 {
  _d.subVectors(b, a);
  const l = _d.length();
  if (l < 1e-6) _d.set(0, 1, 0); else _d.divideScalar(l);
  _q.setFromUnitVectors(UP, _d);
  if (roll) _q.multiply(roll);
  _s.set(scale, scale, scale);
  return out.compose(a, _q, _s);
}

/** Root matrix: position + yaw, then pitch (nose up +) and roll, uniform scale. */
export function rootMatrix(out: THREE.Matrix4, pos: THREE.Vector3, yaw: number, pitch: number, roll: number, scale: number, outQuat?: THREE.Quaternion): THREE.Matrix4 {
  _e.set(-pitch, yaw, roll, 'YXZ');
  const q = outQuat ?? _q;
  q.setFromEuler(_e);
  _s.set(scale, scale, scale);
  return out.compose(pos, q, _s);
}

/**
 * Local part transform under a root: world = root · T(px,py,pz) · R(rx,ry,rz 'YXZ') · S(s).
 */
export function localMatrix(
  out: THREE.Matrix4, root: THREE.Matrix4,
  px: number, py: number, pz: number, rx = 0, ry = 0, rz = 0, s = 1,
): THREE.Matrix4 {
  _e.set(rx, ry, rz, 'YXZ');
  _q.setFromEuler(_e);
  _p.set(px, py, pz);
  _s.set(s, s, s);
  _m.compose(_p, _q, _s);
  return out.multiplyMatrices(root, _m);
}

/** Transform a local point by a matrix into `out`. */
export function toWorld(out: THREE.Vector3, m: THREE.Matrix4, x: number, y: number, z: number): THREE.Vector3 {
  return out.set(x, y, z).applyMatrix4(m);
}

/** Rotate a local direction by the root's rotation (no translation / scale). */
export function dirToWorld(out: THREE.Vector3, q: THREE.Quaternion, x: number, y: number, z: number): THREE.Vector3 {
  return out.set(x, y, z).applyQuaternion(q);
}

/** Shortest signed angle difference a→b in (-π, π]. */
export function angleDiff(a: number, b: number): number {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/** Turn `from` toward `to` by at most `maxStep` radians. */
export function turnToward(from: number, to: number, maxStep: number): number {
  const d = angleDiff(from, to);
  return from + Math.max(-maxStep, Math.min(maxStep, d));
}

/** Frame-rate independent damping factor. */
export function damp(rate: number, dt: number): number {
  return 1 - Math.exp(-rate * dt);
}

/** Yaw that faces along world (dx, dz) with our +z-forward convention. */
export function yawOf(dx: number, dz: number): number {
  return Math.atan2(dx, dz);
}
