import * as THREE from 'three';
import { GeoBuilder } from './GeoBuilder';
import type { VegMaterials } from './Materials';

const CAP = 192;

/**
 * Leaves shaken loose by chopping: tumbling, fluttering cards that drift with
 * the wind and settle. One instanced mesh, fixed-size pool, no allocations
 * after construction.
 */
export class LeafFx {
  readonly mesh: THREE.InstancedMesh;
  private pos = new Float32Array(CAP * 3);
  private vel = new Float32Array(CAP * 3);
  private axis = new Float32Array(CAP * 3);
  private ang = new Float32Array(CAP);
  private spin = new Float32Array(CAP);
  private life = new Float32Array(CAP);
  private floor = new Float32Array(CAP);
  private col = new Float32Array(CAP * 3);
  private head = 0;
  private live = 0;
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly v = new THREE.Vector3();
  private readonly a = new THREE.Vector3();
  private readonly s = new THREE.Vector3(1, 1, 1);
  private readonly c = new THREE.Color();

  constructor(scene: THREE.Scene, mats: VegMaterials, private groundAt: (x: number, z: number) => number) {
    const b = new GeoBuilder();
    const n = new THREE.Vector3(0, 1, 0);
    const w = [1, 1, 1] as [number, number, number];
    const i0 = b.vertex(new THREE.Vector3(0, 0, -0.07), n, 0, 0, w, 0, 0);
    const i1 = b.vertex(new THREE.Vector3(0.04, 0.005, 0), n, 1, 0, w, 0, 0);
    const i2 = b.vertex(new THREE.Vector3(0, 0, 0.07), n, 1, 1, w, 0, 0);
    const i3 = b.vertex(new THREE.Vector3(-0.04, 0.005, 0), n, 0, 1, w, 0, 0);
    b.quad(i0, i1, i2, i3);
    this.mesh = new THREE.InstancedMesh(b.build(), mats.solidDouble, CAP);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(CAP * 3), 3);
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    this.mesh.visible = false;
    this.mesh.name = 'leaf-fx';
    scene.add(this.mesh);
  }

  /** Spawn `n` leaves within `spread` metres of (x, y, z). `palette` 0 = jungle greens, 1 = palm yellow-greens. */
  emit(x: number, y: number, z: number, spread: number, n: number, palette = 0): void {
    for (let k = 0; k < n; k++) {
      const i = this.head;
      this.head = (this.head + 1) % CAP;
      const r = spread * Math.sqrt(Math.random());
      const a = Math.random() * Math.PI * 2;
      this.pos[i * 3] = x + Math.cos(a) * r;
      this.pos[i * 3 + 1] = y + (Math.random() - 0.5) * spread * 0.4;
      this.pos[i * 3 + 2] = z + Math.sin(a) * r;
      this.vel[i * 3] = (Math.random() - 0.5) * 1.2;
      this.vel[i * 3 + 1] = Math.random() * 0.8;
      this.vel[i * 3 + 2] = (Math.random() - 0.5) * 1.2;
      this.v.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize();
      this.axis[i * 3] = this.v.x; this.axis[i * 3 + 1] = this.v.y; this.axis[i * 3 + 2] = this.v.z;
      this.ang[i] = Math.random() * 6.28;
      this.spin[i] = (Math.random() - 0.5) * 9;
      if (this.life[i] <= 0) this.live++;
      this.life[i] = 5 + Math.random() * 3;
      this.floor[i] = this.groundAt(this.pos[i * 3], this.pos[i * 3 + 2]) + 0.03;
      const t = Math.random();
      if (palette === 1) this.c.setRGB(0.35 + t * 0.3, 0.45 + t * 0.15, 0.12);
      else this.c.setRGB(0.12 + t * 0.35, 0.28 + t * 0.12, 0.06 + t * 0.03);
      this.c.toArray(this.col, i * 3);
    }
  }

  update(dt: number, wind: THREE.Vector2, time: number): void {
    if (this.live <= 0) {
      this.mesh.visible = false;
      return;
    }
    let drawn = 0;
    const arr = this.mesh.instanceMatrix.array as Float32Array;
    const cols = this.mesh.instanceColor!.array as Float32Array;
    this.live = 0;
    for (let i = 0; i < CAP; i++) {
      if (this.life[i] <= 0) continue;
      this.life[i] -= dt;
      if (this.life[i] <= 0) continue;
      this.live++;
      const o = i * 3;
      const grounded = this.pos[o + 1] <= this.floor[i];
      if (!grounded) {
        // drag toward a slow, fluttering fall that drifts with the wind
        const flutter = Math.sin(time * 4 + i) * 0.6;
        this.vel[o] += ((wind.x * 0.5 + flutter) - this.vel[o]) * Math.min(1, dt * 2);
        this.vel[o + 2] += ((wind.y * 0.5 - flutter * 0.5) - this.vel[o + 2]) * Math.min(1, dt * 2);
        this.vel[o + 1] += (-0.9 - this.vel[o + 1]) * Math.min(1, dt * 1.5);
        this.pos[o] += this.vel[o] * dt;
        this.pos[o + 1] += this.vel[o + 1] * dt;
        this.pos[o + 2] += this.vel[o + 2] * dt;
        this.ang[i] += this.spin[i] * dt;
      } else {
        this.pos[o + 1] = this.floor[i];
      }
      this.a.set(this.axis[o], this.axis[o + 1], this.axis[o + 2]);
      this.q.setFromAxisAngle(this.a, grounded ? 0 : this.ang[i]);
      this.v.set(this.pos[o], this.pos[o + 1], this.pos[o + 2]);
      this.s.setScalar(Math.min(1, this.life[i] * 0.8));
      this.m.compose(this.v, this.q, this.s);
      this.m.toArray(arr, drawn * 16);
      cols[drawn * 3] = this.col[o]; cols[drawn * 3 + 1] = this.col[o + 1]; cols[drawn * 3 + 2] = this.col[o + 2];
      drawn++;
    }
    this.mesh.count = drawn;
    this.mesh.visible = drawn > 0;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.instanceColor!.needsUpdate = true;
  }
}
