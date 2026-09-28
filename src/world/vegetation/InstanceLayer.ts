import * as THREE from 'three';
import type { VegMaterials } from './Materials';

export interface LayerPart {
  near: THREE.BufferGeometry;
  far?: THREE.BufferGeometry;
  material: THREE.Material;
  castShadow?: boolean;
}

export interface CullView {
  x: number;
  z: number;
  /** Horizontal forward (unit). */
  fx: number;
  fz: number;
  /** cos of the half horizontal FOV plus margin; ≤ -1 disables the cone test. */
  cosHalf: number;
  /** Always keep instances within this radius (so off-screen trees still cast shadows in). */
  keepRadius: number;
}

/**
 * A population of one model (several parts that share instance transforms,
 * e.g. trunk + leaves), with optional far LOD geometry.
 *
 * Master transforms live in a Float32Array; `refresh()` compacts the visible
 * instances into the InstancedMesh buffers (distance + view-cone culling,
 * near/far LOD split, shrink-in near the draw distance, hit shakes). All
 * meshes of one LOD share a single instanceMatrix/instanceColor attribute.
 * No allocations after `build()`.
 */
export class InstanceLayer {
  readonly name: string;
  count = 0;
  readonly matrices: Float32Array;
  readonly colors: Float32Array;
  readonly px: Float32Array;
  readonly py: Float32Array;
  readonly pz: Float32Array;
  readonly radius: Float32Array;
  /** 1 = visible. Owners flip this (felled tree, picked bush) and call markDirty(). */
  readonly alive: Uint8Array;
  /** Hit shake: remaining time and axis (x,z) per instance. */
  readonly shakeT: Float32Array;
  readonly shakeAx: Float32Array;
  readonly shakeAz: Float32Array;
  nearMeshes: THREE.InstancedMesh[] = [];
  farMeshes: THREE.InstancedMesh[] = [];
  /** Distance (m) where near LOD switches to far. Infinity if there is no far LOD. */
  lodDistance = Infinity;
  drawDistance = 300;
  /** Fraction of drawDistance over which instances shrink away (hides popping). */
  fade = 0.12;
  private shaking = 0;
  private dirty = true;
  private readonly m = new THREE.Matrix4();
  private readonly r = new THREE.Matrix4();
  private readonly axis = new THREE.Vector3();

  constructor(name: string, private capacity: number, private parts: LayerPart[]) {
    this.name = name;
    this.matrices = new Float32Array(capacity * 16);
    this.colors = new Float32Array(capacity * 3);
    this.px = new Float32Array(capacity);
    this.py = new Float32Array(capacity);
    this.pz = new Float32Array(capacity);
    this.radius = new Float32Array(capacity);
    this.alive = new Uint8Array(capacity);
    this.shakeT = new Float32Array(capacity);
    this.shakeAx = new Float32Array(capacity);
    this.shakeAz = new Float32Array(capacity);
  }

  get full(): boolean {
    return this.count >= this.capacity;
  }

  /** Add an instance; returns its index or -1 when full. */
  add(matrix: THREE.Matrix4, color: THREE.Color, radius: number): number {
    if (this.count >= this.capacity) return -1;
    const i = this.count++;
    matrix.toArray(this.matrices, i * 16);
    this.colors[i * 3] = color.r;
    this.colors[i * 3 + 1] = color.g;
    this.colors[i * 3 + 2] = color.b;
    this.px[i] = this.matrices[i * 16 + 12];
    this.py[i] = this.matrices[i * 16 + 13];
    this.pz[i] = this.matrices[i * 16 + 14];
    this.radius[i] = radius;
    this.alive[i] = 1;
    return i;
  }

  getMatrix(i: number, out: THREE.Matrix4): THREE.Matrix4 {
    return out.fromArray(this.matrices, i * 16);
  }

  /** Create the InstancedMeshes (call after all adds). */
  build(scene: THREE.Scene, mats: VegMaterials): void {
    const n = Math.max(1, this.count);
    const mk = (lod: 'near' | 'far') => {
      const im = new THREE.InstancedBufferAttribute(new Float32Array(n * 16), 16);
      im.setUsage(THREE.DynamicDrawUsage);
      const ic = new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3);
      ic.setUsage(THREE.DynamicDrawUsage);
      const out: THREE.InstancedMesh[] = [];
      for (const p of this.parts) {
        const g = lod === 'near' ? p.near : p.far;
        if (!g) return out;
        const mesh = new THREE.InstancedMesh(g, p.material, n);
        mesh.instanceMatrix = im;
        mesh.instanceColor = ic;
        mesh.count = 0;
        mesh.frustumCulled = false;
        // Far LOD sits beyond the shadow range: skip it in the shadow pass.
        mesh.castShadow = lod === 'near' && (p.castShadow ?? true);
        mesh.receiveShadow = true;
        mesh.name = `${this.name}-${lod}`;
        mats.applyDepth(mesh);
        scene.add(mesh);
        out.push(mesh);
      }
      return out;
    };
    this.nearMeshes = mk('near');
    if (this.parts.every((p) => p.far)) this.farMeshes = mk('far');
    else this.lodDistance = Infinity;
    this.dirty = true;
  }

  markDirty(): void {
    this.dirty = true;
  }

  shake(i: number, ax: number, az: number, t = 0.45): void {
    this.shakeT[i] = t;
    this.shakeAx[i] = ax;
    this.shakeAz[i] = az;
    this.shaking = Math.max(this.shaking, t);
    this.dirty = true;
  }

  /** Advance shakes; returns true if the layer needs a refresh this frame. */
  tick(dt: number): boolean {
    if (this.shaking > 0) {
      this.shaking -= dt;
      for (let i = 0; i < this.count; i++) if (this.shakeT[i] > 0) this.shakeT[i] = Math.max(0, this.shakeT[i] - dt);
      this.dirty = true;
    }
    const d = this.dirty;
    return d;
  }

  refresh(v: CullView): void {
    if (this.count === 0) return;
    this.dirty = false;
    const near = this.nearMeshes[0];
    if (!near) return;
    const far = this.farMeshes[0];
    const nm = near.instanceMatrix.array as Float32Array;
    const nc = near.instanceColor!.array as Float32Array;
    const fm = far ? (far.instanceMatrix.array as Float32Array) : nm;
    const fc = far ? (far.instanceColor!.array as Float32Array) : nc;
    const draw = this.drawDistance;
    const draw2 = draw * draw;
    const lod2 = this.lodDistance * this.lodDistance;
    const fadeStart = draw * (1 - this.fade);
    const keep2 = v.keepRadius * v.keepRadius;
    const src = this.matrices;
    let n = 0, f = 0;
    for (let i = 0; i < this.count; i++) {
      if (!this.alive[i]) continue;
      const dx = this.px[i] - v.x, dz = this.pz[i] - v.z;
      const d2 = dx * dx + dz * dz;
      if (d2 > draw2) continue;
      if (d2 > keep2 && v.cosHalf > -1) {
        const d = Math.sqrt(d2);
        if (dx * v.fx + dz * v.fz < d * v.cosHalf - this.radius[i] * 1.5) continue;
      }
      const useFar = far !== undefined && d2 > lod2;
      const dst = useFar ? fm : nm;
      const dc = useFar ? fc : nc;
      const k = useFar ? f++ : n++;
      const o = k * 16, s = i * 16;
      let scale = 1;
      if (d2 > fadeStart * fadeStart) scale = Math.max(0.001, (draw - Math.sqrt(d2)) / (draw - fadeStart));
      if (this.shakeT[i] > 0) {
        // Wobble about the base, perpendicular to the hit direction.
        const t = this.shakeT[i];
        const ang = Math.sin(t * 38) * t * 0.09;
        this.axis.set(this.shakeAz[i], 0, -this.shakeAx[i]).normalize();
        this.m.fromArray(src, s);
        this.r.makeRotationAxis(this.axis, ang);
        // rotate around the instance origin: M' = T * R * T^-1 * M  → since origin is the pivot, M' = R' where
        // translation stays and the linear part is pre-multiplied by R.
        const tx = src[s + 12], ty = src[s + 13], tz = src[s + 14];
        this.m.setPosition(0, 0, 0).premultiply(this.r).setPosition(tx, ty, tz);
        this.m.toArray(dst, o);
      } else {
        for (let e = 0; e < 16; e++) dst[o + e] = src[s + e];
      }
      if (scale < 1) {
        for (let e = 0; e < 11; e++) if (e % 4 !== 3) dst[o + e] *= scale;
      }
      dc[k * 3] = this.colors[i * 3];
      dc[k * 3 + 1] = this.colors[i * 3 + 1];
      dc[k * 3 + 2] = this.colors[i * 3 + 2];
    }
    const upload = (meshes: THREE.InstancedMesh[], c: number) => {
      if (!meshes.length) return;
      const im = meshes[0].instanceMatrix, ic = meshes[0].instanceColor!;
      im.clearUpdateRanges();
      im.addUpdateRange(0, Math.max(1, c) * 16);
      im.needsUpdate = true;
      ic.clearUpdateRanges();
      ic.addUpdateRange(0, Math.max(1, c) * 3);
      ic.needsUpdate = true;
      for (const m of meshes) {
        m.count = c;
        m.visible = c > 0;
      }
    };
    upload(this.nearMeshes, n);
    upload(this.farMeshes, f);
  }

  /** Number of instances currently drawn (both LODs). */
  get drawn(): number {
    return (this.nearMeshes[0]?.count ?? 0) + (this.farMeshes[0]?.count ?? 0);
  }

  /** Index of the nearest live instance to (x, z) within maxDist, or -1. Debug/tests only. */
  nearest(x: number, z: number, maxDist = Infinity): number {
    let best = -1, bd = maxDist * maxDist;
    for (let i = 0; i < this.count; i++) {
      if (!this.alive[i]) continue;
      const d = (this.px[i] - x) ** 2 + (this.pz[i] - z) ** 2;
      if (d < bd) { bd = d; best = i; }
    }
    return best;
  }
}

/** Tracks the camera for InstanceLayer culling; `update()` reports whether layers should refresh. */
export class CullTracker {
  readonly view: CullView = { x: 0, z: 0, fx: 0, fz: -1, cosHalf: -2, keepRadius: 32 };
  readonly position = new THREE.Vector3();
  private readonly fwd = new THREE.Vector3();
  private lx = 1e9;
  private lz = 1e9;
  private lfx = 0;
  private lfz = 0;

  update(camera: THREE.PerspectiveCamera): boolean {
    camera.getWorldPosition(this.position);
    camera.getWorldDirection(this.fwd);
    const v = this.view;
    v.x = this.position.x;
    v.z = this.position.z;
    const hl = Math.hypot(this.fwd.x, this.fwd.z);
    if (hl > 0.35) {
      v.fx = this.fwd.x / hl;
      v.fz = this.fwd.z / hl;
      const vfov = THREE.MathUtils.degToRad(camera.fov);
      const hfov = 2 * Math.atan(Math.tan(vfov / 2) * camera.aspect);
      v.cosHalf = Math.cos(Math.min(Math.PI * 0.95, hfov / 2 + 0.3));
    } else {
      v.cosHalf = -2; // looking straight up/down: no cone test
    }
    const moved = (v.x - this.lx) ** 2 + (v.z - this.lz) ** 2 > 2.25 || v.fx * this.lfx + v.fz * this.lfz < 0.9985;
    if (moved) {
      this.lx = v.x; this.lz = v.z; this.lfx = v.fx; this.lfz = v.fz;
    }
    return moved;
  }
}
