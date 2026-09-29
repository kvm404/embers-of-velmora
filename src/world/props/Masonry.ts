import * as THREE from 'three';
import type RAPIER from '@dimforge/rapier3d-compat';
import { Groups, interactionGroups, type Physics } from '../../core/Physics';
import { GeoBuilder } from '../vegetation/GeoBuilder';

/**
 * Helpers for hand-built landmark geometry: chipped stone blocks, column
 * drums and lathe shapes appended to a GeoBuilder, plus a matching list of
 * static Rapier colliders.
 */
const tmpV = new THREE.Vector3();
const tmpN = new THREE.Vector3();
const nm = new THREE.Matrix3();

const FACES: Array<{ n: [number, number, number]; u: [number, number, number]; v: [number, number, number] }> = [
  { n: [1, 0, 0], u: [0, 0, -1], v: [0, 1, 0] },
  { n: [-1, 0, 0], u: [0, 0, 1], v: [0, 1, 0] },
  { n: [0, 1, 0], u: [1, 0, 0], v: [0, 0, -1] },
  { n: [0, -1, 0], u: [1, 0, 0], v: [0, 0, 1] },
  { n: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0] },
  { n: [0, 0, -1], u: [-1, 0, 0], v: [0, 1, 0] },
];

export class Masonry {
  readonly geo = new GeoBuilder();
  /** Collider descriptions in world space (created by `commit`). */
  private readonly boxes: Array<{ c: THREE.Vector3; h: THREE.Vector3; q: THREE.Quaternion }> = [];
  private readonly cyls: Array<{ c: THREE.Vector3; hh: number; r: number }> = [];

  constructor(private rand: () => number) {}

  /**
   * A box with half extents (hx, hy, hz) transformed by `m`. `chip` randomly
   * pulls corners in so blocks look hand cut and weathered.
   */
  box(m: THREE.Matrix4, hx: number, hy: number, hz: number, color: THREE.Color, surf: number, chip = 0, collide = true): void {
    const b = this.geo;
    nm.getNormalMatrix(m);
    const corner = new Map<string, THREE.Vector3>();
    const cornerAt = (sx: number, sy: number, sz: number) => {
      const k = `${sx}${sy}${sz}`;
      let c = corner.get(k);
      if (!c) {
        const j = chip * Math.min(hx, hy, hz);
        c = new THREE.Vector3(
          sx * (hx - this.rand() * j), sy * (hy - this.rand() * j), sz * (hz - this.rand() * j),
        );
        corner.set(k, c);
      }
      return c;
    };
    for (const f of FACES) {
      const idx: number[] = [];
      tmpN.set(f.n[0], f.n[1], f.n[2]).applyMatrix3(nm).normalize();
      for (const [a, c] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
        const sx = f.n[0] || a * f.u[0] + c * f.v[0];
        const sy = f.n[1] || a * f.u[1] + c * f.v[1];
        const sz = f.n[2] || a * f.u[2] + c * f.v[2];
        const p = cornerAt(Math.sign(sx), Math.sign(sy), Math.sign(sz));
        tmpV.copy(p).applyMatrix4(m);
        // uv in metres along the face axes
        const u = p.x * f.u[0] + p.y * f.u[1] + p.z * f.u[2];
        const v = p.x * f.v[0] + p.y * f.v[1] + p.z * f.v[2];
        idx.push(b.vertex(tmpV, tmpN, u, v, color, 0, 0, surf));
      }
      b.quad(idx[0], idx[1], idx[2], idx[3]);
    }
    if (collide) {
      const c = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
      m.decompose(c, q, s);
      this.boxes.push({ c, h: new THREE.Vector3(hx * s.x, hy * s.y, hz * s.z), q });
    }
  }

  /** Axis-aligned helper: box from (x0,y0,z0) to (x1,y1,z1) rotated by yaw about `pivot`. */
  block(
    pivot: THREE.Vector3, yaw: number, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number,
    color: THREE.Color, surf: number, chip = 0.15, collide = true,
  ): void {
    const m = new THREE.Matrix4().makeRotationY(yaw);
    const c = new THREE.Vector3((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2).applyMatrix4(m).add(pivot);
    m.setPosition(c);
    this.box(m, Math.abs(x1 - x0) / 2, Math.abs(y1 - y0) / 2, Math.abs(z1 - z0) / 2, color, surf, chip, collide);
  }

  /** Vertical lathe (column drum, bowl...). `profile` is [radius, y] pairs from bottom to top. */
  lathe(base: THREE.Vector3, profile: Array<[number, number]>, seg: number, color: THREE.Color, surf: number, cap = true): void {
    const b = this.geo;
    const start = b.vertexCount;
    const n = new THREE.Vector3();
    for (let i = 0; i < profile.length; i++) {
      const [r, y] = profile[i];
      const [rp, yp] = profile[Math.max(0, i - 1)];
      const [rn, yn] = profile[Math.min(profile.length - 1, i + 1)];
      const dr = rn - rp, dy = yn - yp;
      for (let k = 0; k <= seg; k++) {
        const a = (k / seg) * Math.PI * 2;
        const ca = Math.cos(a), sa = Math.sin(a);
        n.set(ca * dy, -dr, sa * dy).normalize();
        b.vertex(tmpV.set(base.x + ca * r, base.y + y, base.z + sa * r), n, (k / seg) * Math.PI * 2 * r, y, color, 0, 0, surf);
      }
    }
    for (let i = 0; i < profile.length - 1; i++) {
      for (let k = 0; k < seg; k++) {
        const a = start + i * (seg + 1) + k, c = a + seg + 1;
        b.quad(a, c, c + 1, a + 1);
      }
    }
    if (cap) {
      const [r, y] = profile[profile.length - 1];
      n.set(0, 1, 0);
      const centre = b.vertex(tmpV.set(base.x, base.y + y, base.z), n, 0, 0, color, 0, 0, surf);
      const ring = b.vertexCount;
      for (let k = 0; k <= seg; k++) {
        const a = (k / seg) * Math.PI * 2;
        b.vertex(tmpV.set(base.x + Math.cos(a) * r, base.y + y, base.z + Math.sin(a) * r), n, Math.cos(a) * r, Math.sin(a) * r, color, 0, 0, surf);
      }
      for (let k = 0; k < seg; k++) b.tri(centre, ring + k + 1, ring + k);
    }
  }

  cylinderCollider(c: THREE.Vector3, halfHeight: number, r: number): void {
    this.cyls.push({ c: c.clone(), hh: halfHeight, r });
  }

  boxCollider(c: THREE.Vector3, h: THREE.Vector3, q = new THREE.Quaternion()): void {
    this.boxes.push({ c: c.clone(), h: h.clone(), q: q.clone() });
  }

  /** Create the static colliders. */
  commit(physics: Physics): RAPIER.Collider[] {
    const R = physics.R;
    const out: RAPIER.Collider[] = [];
    const groups = interactionGroups(Groups.STATIC, 0xffff);
    for (const b of this.boxes) {
      if (b.h.x < 0.02 || b.h.y < 0.02 || b.h.z < 0.02) continue;
      out.push(physics.world.createCollider(R.ColliderDesc.cuboid(b.h.x, b.h.y, b.h.z)
        .setTranslation(b.c.x, b.c.y, b.c.z).setRotation({ x: b.q.x, y: b.q.y, z: b.q.z, w: b.q.w })
        .setCollisionGroups(groups)));
    }
    for (const c of this.cyls) {
      out.push(physics.world.createCollider(R.ColliderDesc.cylinder(c.hh, c.r)
        .setTranslation(c.c.x, c.c.y, c.c.z).setCollisionGroups(groups)));
    }
    return out;
  }
}
