import * as THREE from 'three';
import type { VegMaterials } from './Materials';

interface Fall {
  group: THREE.Group;
  q0: THREE.Quaternion;
  axis: THREE.Vector3;
  theta: number;
  omega: number;
  /** Angular acceleration factor (rigid rod pivoting on its base: 3g / 2L). */
  k: number;
  maxTheta: number;
  bounces: number;
  rest: number;
  sink: number;
  baseY: number;
  onLand: (() => void) | null;
}

/**
 * Felled trees: a temporary copy of the tree pivots about its base like a
 * rigid rod (θ'' = 3g/2L · sin θ), bounces once on the ground, rests, then
 * sinks away. At most a few are alive at once; objects are created per fell
 * (an event, not per frame).
 */
export class FallingTrees {
  private falls: Fall[] = [];
  private readonly qa = new THREE.Quaternion();
  private readonly pos = new THREE.Vector3();
  private readonly scl = new THREE.Vector3();

  constructor(private scene: THREE.Scene, private mats: VegMaterials) {}

  spawn(
    parts: Array<{ geo: THREE.BufferGeometry; mat: THREE.Material }>, matrix: THREE.Matrix4,
    dirX: number, dirZ: number, length: number, groundDrop: number, onLand: () => void,
  ): void {
    if (this.falls.length >= 4) this.remove(this.falls[0]);
    const group = new THREE.Group();
    for (const p of parts) {
      const m = new THREE.Mesh(p.geo, p.mat);
      m.castShadow = true;
      m.receiveShadow = true;
      this.mats.applyDepth(m);
      group.add(m);
    }
    const q0 = new THREE.Quaternion();
    matrix.decompose(this.pos, q0, this.scl);
    group.position.copy(this.pos);
    group.scale.copy(this.scl);
    group.quaternion.copy(q0);
    this.scene.add(group);
    const l = Math.hypot(dirX, dirZ) || 1;
    const dx = dirX / l, dz = dirZ / l;
    // Terrain falling away downhill lets the tree rotate a little past horizontal.
    const maxTheta = Math.PI / 2 + Math.atan2(groundDrop, Math.max(1, length * 0.6));
    this.falls.push({
      group, q0, axis: new THREE.Vector3(dz, 0, -dx), theta: 0.02, omega: 0.05,
      k: (3 * 9.81) / (2 * Math.max(2, length)), maxTheta: Math.min(maxTheta, Math.PI / 2 + 0.3),
      bounces: 0, rest: 0, sink: 0, baseY: this.pos.y, onLand,
    });
  }

  update(dt: number): void {
    for (let i = this.falls.length - 1; i >= 0; i--) {
      const f = this.falls[i];
      if (f.bounces < 3) {
        f.omega += f.k * Math.sin(f.theta) * dt;
        f.theta += f.omega * dt;
        if (f.theta >= f.maxTheta) {
          f.theta = f.maxTheta;
          if (f.bounces === 0 && f.onLand) f.onLand();
          f.omega = -f.omega * (f.bounces === 0 ? 0.22 : 0.1);
          f.bounces++;
          if (Math.abs(f.omega) < 0.05) f.bounces = 3;
        }
      } else if (f.rest < 4) {
        f.rest += dt;
      } else {
        f.sink += dt;
        f.group.position.y = f.baseY - f.sink * f.sink * 0.8;
        if (f.sink > 2.2) {
          this.remove(f);
          continue;
        }
      }
      this.qa.setFromAxisAngle(f.axis, f.theta);
      f.group.quaternion.copy(f.q0).premultiply(this.qa);
    }
  }

  private remove(f: Fall): void {
    this.scene.remove(f.group);
    const i = this.falls.indexOf(f);
    if (i >= 0) this.falls.splice(i, 1);
  }

  /** Drop every falling tree immediately (new game / load). */
  clear(): void {
    while (this.falls.length) this.remove(this.falls[0]);
  }

  get active(): number {
    return this.falls.length;
  }
}
