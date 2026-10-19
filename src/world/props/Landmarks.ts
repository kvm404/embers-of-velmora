import * as THREE from 'three';
import type { GameContext } from '../../core/Game';
import { mulberry32 } from '../../utils/noise';
import { GROTTO, LANDMARK_XZ, type IslandGen } from '../IslandGen';
import { SURF, type VegMaterials } from '../vegetation/Materials';
import { Masonry } from './Masonry';
import type { BlockerGrid } from './Blockers';

/**
 * Hand-authored (but fully procedural) landmark structures. Each builder
 * appends geometry + colliders to a Masonry, publishes its quest anchors in
 * `anchors`, and registers footprints so vegetation keeps clear.
 *
 * Anchor conventions (read by gameplay/Quests):
 *  - shard*        y = the surface the shard hovers over (it floats 1.1 m above)
 *  - tablet*       x/z on open terrain (Quests places the tablet at heightAt)
 *  - beaconSocket  y = rim of the brazier bowl
 */
export interface Anchor { x: number; y: number; z: number }

export interface LandmarkBuild {
  anchors: Record<string, Anchor>;
  /** Extra static rock placements (grotto roof etc.) handled by the rock system. */
  rocks: Array<{ variant: number; x: number; y: number; z: number; yaw: number; scale: number; tint: THREE.Color }>;
}

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const col = (h: string) => new THREE.Color(h);

export class Landmarks {
  private readonly out: LandmarkBuild = { anchors: {}, rocks: [] };
  private meshes: THREE.Mesh[] = [];

  constructor(private ctx: GameContext, private gen: IslandGen, private mats: VegMaterials, private blockers: BlockerGrid) {}

  build(): LandmarkBuild {
    this.beacon();
    this.ruins();
    this.temple();
    this.lighthouse();
    this.shipwreck();
    this.grotto();
    return this.out;
  }

  private minGround(x: number, z: number, r: number): number {
    let m = this.gen.heightAt(x, z);
    for (let k = 0; k < 12; k++) {
      const a = (k / 12) * Math.PI * 2;
      m = Math.min(m, this.gen.heightAt(x + Math.cos(a) * r, z + Math.sin(a) * r));
    }
    return m;
  }

  private maxGround(x: number, z: number, r: number): number {
    let m = this.gen.heightAt(x, z);
    for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) m = Math.max(m, this.gen.heightAt(x + (i / 2) * r, z + (j / 2) * r));
    return m;
  }

  private finish(name: string, m: Masonry, material: THREE.Material = this.mats.solid): THREE.Mesh {
    const mesh = new THREE.Mesh(m.geo.build(), material);
    mesh.name = `landmark-${name}`;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.mats.applyDepth(mesh);
    this.ctx.scene.add(mesh);
    m.commit(this.ctx.physics);
    this.meshes.push(mesh);
    return mesh;
  }

  // ───────────────────────────── Beacon of Velmora ─────────────────────────────

  private beacon(): void {
    const rand = mulberry32(101);
    const m = new Masonry(rand);
    const b = LANDMARK_XZ.beacon;
    const gy = this.minGround(b.x, b.z, 5);
    const P = V(b.x, gy, b.z);
    const basalt = col('#6b6560'), dark = col('#4d4845'), bronze = col('#b07a3c');
    // Two-step round dais (each step within the player's auto-step height).
    m.lathe(V(b.x, gy - 0.8, b.z), [[5.4, 0], [5.4, 1.05], [5.2, 1.05]], 28, basalt, SURF.STONE);
    m.cylinderCollider(V(b.x, gy - 0.8 + 0.525, b.z), 0.525, 5.4);
    m.lathe(V(b.x, gy + 0.25, b.z), [[4.3, 0], [4.3, 0.25], [4.1, 0.28]], 28, basalt, SURF.STONE);
    m.cylinderCollider(V(b.x, gy + 0.39, b.z), 0.14, 4.3);
    // flagstone joints: a ring of slightly raised slabs
    for (let k = 0; k < 12; k++) {
      const a = (k / 12) * Math.PI * 2;
      m.block(V(b.x + Math.cos(a) * 3.3, gy + 0.53, b.z + Math.sin(a) * 3.3), -a, -0.45, 0, -0.9, 0.45, 0.04, 0.9, dark, SURF.STONE, 0.3, false);
    }
    // Central pedestal and bronze bowl.
    m.block(P, 0.4, -0.75, 0.53, -0.75, 0.75, 1.55, 0.75, dark, SURF.STONE, 0.1);
    m.lathe(V(b.x, gy, b.z), [[0.4, 1.5], [0.55, 1.62], [0.95, 1.9], [1.1, 2.08], [1.05, 2.12], [0.9, 1.98], [0.5, 1.72]], 20, bronze, SURF.METAL, false);
    m.lathe(V(b.x, gy, b.z), [[0.55, 1.72], [0.85, 1.9]], 16, col('#2a2522'), SURF.PLAIN, true); // old ashes
    m.cylinderCollider(V(b.x, gy + 1.8, b.z), 0.32, 1.1);
    // Three socket prongs around the bowl.
    for (let k = 0; k < 3; k++) {
      const a = (k / 3) * Math.PI * 2 + Math.PI / 2;
      const x = b.x + Math.cos(a) * 1.55, z = b.z + Math.sin(a) * 1.55;
      const mat = new THREE.Matrix4().makeRotationY(-a).premultiply(new THREE.Matrix4().makeRotationAxis(V(-Math.sin(a), 0, Math.cos(a)), 0.18));
      mat.setPosition(x, gy + 1.25, z);
      m.box(mat, 0.16, 0.75, 0.16, dark, SURF.STONE, 0.1);
      m.lathe(V(x - Math.cos(a) * 0.12, gy + 1.95, z - Math.sin(a) * 0.12), [[0.08, 0], [0.2, 0.12], [0.22, 0.16], [0.14, 0.1]], 10, bronze, SURF.METAL, false);
    }
    // Standing stones around the rim.
    for (let k = 0; k < 6; k++) {
      const a = Math.PI * (0.05 + k * 0.18);
      const r = 6.3;
      const x = b.x + Math.cos(a) * r, z = b.z + Math.sin(a) * r;
      const h = 2.2 + rand() * 1.8;
      const g = this.gen.heightAt(x, z) - 0.5;
      const mat = new THREE.Matrix4().makeRotationY(-a + (rand() - 0.5) * 0.3)
        .premultiply(new THREE.Matrix4().makeRotationZ((rand() - 0.5) * 0.12));
      mat.setPosition(x, g + h / 2, z);
      m.box(mat, 0.35, h / 2, 0.55, basalt, SURF.STONE, 0.35);
    }
    this.finish('beacon', m);
    this.out.anchors.beaconSocket = { x: b.x, y: gy + 2.1, z: b.z };
    this.blockers.add(b.x, b.z, 7.5);
  }

  // ───────────────────────────── Old ruins ─────────────────────────────

  private column(m: Masonry, x: number, z: number, h: number, stone: THREE.Color, rand: () => number): number {
    const g = this.minGround(x, z, 0.8) - 0.25;
    m.block(V(x, g, z), rand() * 0.2, -0.8, 0, -0.8, 0.8, 0.55, 0.8, stone, SURF.STONE, 0.2);
    const top = g + 0.55 + h;
    const prof: Array<[number, number]> = [];
    for (let i = 0; i <= 6; i++) {
      const t = i / 6;
      prof.push([0.5 - 0.06 * t + 0.03 * Math.sin(t * Math.PI), 0.55 + h * t]);
    }
    m.lathe(V(x, g, z), prof, 14, stone, SURF.STONE);
    m.cylinderCollider(V(x, g + 0.55 + h / 2, z), h / 2, 0.5);
    return top;
  }

  private ruins(): void {
    const rand = mulberry32(202);
    const m = new Masonry(rand);
    const C = LANDMARK_XZ.ruins;
    const stone = col('#b9ae98'), pale = col('#cfc5b1'), dark = col('#948a78');
    const N = 11;
    const tops: number[] = [];
    for (let k = 0; k < N; k++) {
      const a = (k / N) * Math.PI * 2 + Math.PI / 2 + Math.PI / N; // gap faces south (+z)
      const x = C.x + Math.cos(a) * 12.5, z = C.z + Math.sin(a) * 12.5;
      const intact = k === 3 || k === 4 || k === 8;
      if (k === 6 && rand() < 2) {
        // toppled column: drums scattered across the ground
        for (let d = 0; d < 3; d++) {
          const dx = x + Math.cos(a + 1.3) * (1.5 + d * 1.6), dz = z + Math.sin(a + 1.3) * (1.5 + d * 1.6);
          const g = this.gen.heightAt(dx, dz);
          const dir = V(Math.cos(a + 1.3 + (rand() - 0.5) * 0.4), 0, Math.sin(a + 1.3 + (rand() - 0.5) * 0.4));
          m.geo.tube([V(dx, g + 0.35, dz).addScaledVector(dir, -0.6), V(dx, g + 0.35, dz).addScaledVector(dir, 0.6)], () => 0.47, 12,
            () => ({ color: stone, flex: 0 }), SURF.STONE, true);
          m.boxCollider(V(dx, g + 0.35, dz), V(0.6, 0.4, 0.4), new THREE.Quaternion().setFromAxisAngle(V(0, 1, 0), -Math.atan2(dir.z, dir.x)));
        }
        tops.push(0);
        continue;
      }
      const h = intact ? 5.2 : 1.2 + rand() * 3;
      const top = this.column(m, x, z, h, rand() < 0.5 ? stone : pale, rand);
      tops.push(top);
      if (intact) m.block(V(x, top, z), -a, -0.8, 0, -0.8, 0.8, 0.45, 0.8, pale, SURF.STONE, 0.15);
    }
    // Lintel across the two intact neighbours (a gateway to the north-west).
    {
      const a3 = (3 / N) * Math.PI * 2 + Math.PI / 2 + Math.PI / N, a4 = (4 / N) * Math.PI * 2 + Math.PI / 2 + Math.PI / N;
      const p3 = V(C.x + Math.cos(a3) * 12.5, 0, C.z + Math.sin(a3) * 12.5), p4 = V(C.x + Math.cos(a4) * 12.5, 0, C.z + Math.sin(a4) * 12.5);
      const mid = p3.clone().add(p4).multiplyScalar(0.5);
      const y = Math.max(tops[3], tops[4]) + 0.45;
      const len = p3.distanceTo(p4) / 2 + 0.9;
      const yaw = -Math.atan2(p4.z - p3.z, p4.x - p3.x);
      m.block(V(mid.x, y, mid.z), yaw, -len, 0, -0.55, len, 0.75, 0.55, dark, SURF.STONE, 0.1);
    }
    // Broken enclosure walls behind the circle.
    const wall = (x0: number, z0: number, x1: number, z1: number) => {
      const len = Math.hypot(x1 - x0, z1 - z0);
      const yaw = -Math.atan2(z1 - z0, x1 - x0);
      const n = Math.floor(len / 1.3);
      for (let i = 0; i < n; i++) {
        const t = (i + 0.5) / n;
        const x = x0 + (x1 - x0) * t, z = z0 + (z1 - z0) * t;
        const courses = Math.floor(1 + 3.5 * Math.abs(Math.sin(i * 0.9 + x0)) * rand());
        if (rand() < 0.15) continue; // gaps
        const g = this.gen.heightAt(x, z) - 0.3;
        for (let c = 0; c < courses; c++) {
          const off = c % 2 ? 0.3 : 0;
          m.block(V(x, g + c * 0.62, z), yaw + (rand() - 0.5) * 0.05, -0.62 + off, 0, -0.42, 0.62 + off, 0.6, 0.42, rand() < 0.5 ? stone : dark, SURF.STONE, 0.25);
        }
      }
    };
    wall(C.x - 9, C.z - 17, C.x + 9, C.z - 17);
    wall(C.x - 9, C.z - 17, C.x - 9, C.z - 24);
    wall(C.x + 9, C.z - 17, C.x + 9, C.z - 22);
    wall(C.x - 22, C.z + 6, C.x - 18, C.z + 18);
    // Altar in the centre.
    const g = this.minGround(C.x, C.z, 2);
    m.block(V(C.x, g - 0.3, C.z), 0, -2.2, 0, -1.6, 2.2, 0.6, 1.6, dark, SURF.STONE, 0.1);
    m.block(V(C.x, g + 0.3, C.z - 0.4), 0, -1.5, 0, -0.8, 1.5, 0.85, 0.8, stone, SURF.STONE, 0.12);
    // Fallen blocks.
    for (let k = 0; k < 14; k++) {
      const a = rand() * Math.PI * 2, r = 5 + rand() * 18;
      const x = C.x + Math.cos(a) * r, z = C.z + Math.sin(a) * r;
      if (Math.hypot(x - C.x, z - (C.z + 5)) < 3) continue; // keep the tablet spot clear
      const gg = this.gen.heightAt(x, z) - 0.2;
      const s = 0.4 + rand() * 0.5;
      const mat = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler((rand() - 0.5) * 0.4, rand() * 6, (rand() - 0.5) * 0.4));
      mat.setPosition(x, gg + s * 0.5, z);
      m.box(mat, s * 1.4, s * 0.7, s, rand() < 0.5 ? stone : pale, SURF.STONE, 0.35);
    }
    this.finish('ruins', m);
    this.out.anchors.tabletRuins = { x: C.x, y: this.gen.heightAt(C.x, C.z + 5), z: C.z + 5 };
    this.blockers.add(C.x, C.z, 26);
  }

  // ───────────────────────────── Jungle temple ─────────────────────────────

  private temple(): void {
    const rand = mulberry32(303);
    const m = new Masonry(rand);
    const T = LANDMARK_XZ.temple;
    const F = this.maxGround(T.x, T.z, 12) + 0.25;
    const P = V(T.x, F, T.z);
    const s1 = col('#a3a58e'), s2 = col('#8f927c'), s3 = col('#b4b29a');
    const B = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, c = s1, chip = 0.06, collide = true) =>
      m.block(P, 0, x0, y0, z0, x1, y1, z1, c, SURF.STONE, chip, collide);
    // Foundation (its top is the chamber floor).
    B(-12.5, -4, -12.5, 12.5, 0, 12.5, s2);
    // Tier 1 with a hollow chamber (8×8) and an entrance corridor from the south.
    B(-12, 0, -12, -4, 4.5, 12);
    B(4, 0, -12, 12, 4.5, 12);
    B(-4, 0, -12, 4, 4.5, -4);
    B(-4, 0, 4, -1.3, 4.5, 12);
    B(1.3, 0, 4, 4, 4.5, 12);
    B(-4, 3.3, -4, 4, 4.5, 12, s2);
    // Chamber detail: corner pillars, a floor inlay, two old braziers.
    for (const [px, pz] of [[-3.4, -3.4], [3.4, -3.4], [-3.4, 3.4], [3.4, 3.4]]) B(px - 0.45, 0, pz - 0.45, px + 0.45, 3.3, pz + 0.45, s3, 0.1);
    m.lathe(V(T.x, F, T.z), [[2.2, 0], [2.2, 0.03], [1.9, 0.04]], 24, s3, SURF.STONE);
    for (const px of [-2.2, 2.2]) {
      m.lathe(V(T.x + px, F, T.z - 2.4), [[0.15, 0], [0.12, 0.7], [0.32, 0.8], [0.38, 0.95], [0.3, 0.9]], 10, col('#9c6a36'), SURF.METAL, false);
      m.lathe(V(T.x + px, F + 0.86, T.z - 2.4), [[0.3, 0], [0.1, 0.08]], 10, col('#553322'), SURF.GLOW, true);
    }
    // Cornices and upper tiers.
    B(-12.4, 4.3, -12.4, 12.4, 4.7, 12.4, s3, 0.02, false);
    B(-8.5, 4.5, -8.5, 8.5, 8, 8.5);
    B(-8.8, 7.8, -8.8, 8.8, 8.2, 8.8, s3, 0.02, false);
    B(-5.5, 8, -5.5, 5.5, 11.5, 5.5);
    B(-5.8, 11.3, -5.8, 5.8, 11.7, 5.8, s3, 0.02, false);
    // Shrine on the summit.
    for (const [px, pz] of [[-2.3, -2.3], [2.3, -2.3], [-2.3, 2.3], [2.3, 2.3]]) B(px - 0.4, 11.5, pz - 0.4, px + 0.4, 14.5, pz + 0.4, s3, 0.1);
    B(-3, 14.5, -3, 3, 15.3, 3, s2);
    B(-2, 15.3, -2, 2, 16, 2, s3);
    // Carved blocks framing the entrance.
    B(-1.9, 0, 12, -1.3, 3.8, 12.6, s3, 0.05);
    B(1.3, 0, 12, 1.9, 3.8, 12.6, s3, 0.05);
    B(-2.1, 3.8, 11.9, 2.1, 4.6, 12.7, s3, 0.05);

    // Grand stair up the east face.
    const gEast = this.gen.heightAt(T.x + 27, T.z) - F;
    const topY = 11.5, x0 = 5.5, x1 = 27;
    const steps = 34;
    for (let k = 0; k < steps; k++) {
      const t0 = k / steps, t1 = (k + 1) / steps;
      const xa = x0 + (x1 - x0) * t0, xb = x0 + (x1 - x0) * t1;
      const y = topY + (gEast - topY) * t1;
      B(xa, Math.min(y, gEast) - 1.5, -2.2, xb, y + (topY - gEast) / steps, 2.2, k % 2 ? s1 : s3, 0.03, false);
    }
    // balustrades
    const run = x1 - x0, rise = topY - gEast;
    const ang = Math.atan2(rise, run), len = Math.hypot(run, rise);
    for (const zz of [-2.6, 2.6]) {
      const mat = new THREE.Matrix4().makeRotationZ(-ang);
      mat.setPosition(T.x + (x0 + x1) / 2, F + (topY + gEast) / 2 + 0.5, T.z + zz);
      m.box(mat, len / 2, 0.45, 0.4, s2, SURF.STONE, 0.05);
    }
    {
      // walkable ramp collider under the step nosings
      const q = new THREE.Quaternion().setFromAxisAngle(V(0, 0, 1), -ang);
      const n = V(Math.sin(ang), Math.cos(ang), 0);
      const c = V(T.x + (x0 + x1) / 2, F + (topY + gEast) / 2 + 0.2, T.z).addScaledVector(n, -0.25);
      m.boxCollider(c, V(len / 2 + 0.3, 0.25, 2.2), q);
    }
    // Entrance steps down to the ground in front of the corridor.
    const gFront = this.gen.heightAt(T.x, T.z + 16) - F;
    if (gFront < -0.2) {
      const z0 = 12, z1 = 12 + Math.max(2, -gFront * 2.2);
      const n = Math.max(2, Math.ceil(-gFront / 0.28));
      for (let k = 0; k < n; k++) {
        const za = z0 + (z1 - z0) * (k / n), zb = z0 + (z1 - z0) * ((k + 1) / n);
        B(-1.6, gFront - 1, za, 1.6, gFront * ((k + 1) / n), zb, s2, 0.04, false);
      }
      const a2 = Math.atan2(-gFront, z1 - z0), l2 = Math.hypot(z1 - z0, gFront);
      const q = new THREE.Quaternion().setFromAxisAngle(V(1, 0, 0), a2);
      m.boxCollider(V(T.x, F + gFront / 2 - 0.15, T.z + (z0 + z1) / 2), V(1.6, 0.2, l2 / 2 + 0.2), q);
    }
    this.finish('temple', m);
    this.out.anchors.shardTemple = { x: T.x, y: F, z: T.z };
    const tx = T.x - 5, tz = T.z + 18;
    this.out.anchors.tabletTemple = { x: tx, y: this.gen.heightAt(tx, tz), z: tz };
    this.blockers.add(T.x, T.z, 18.5);
    this.blockers.add(T.x + 18, T.z, 6);
  }

  // ───────────────────────────── Lighthouse ─────────────────────────────

  private lighthouse(): void {
    const rand = mulberry32(404);
    const m = new Masonry(rand);
    const L = LANDMARK_XZ.lighthouse;
    const gy = this.minGround(L.x, L.z, 4.5) - 0.2;
    const pale = col('#d8d0c0'), band = col('#a44a3a'), dark = col('#8e877a');
    const door = Math.atan2(-L.z, -L.x); // faces the main island
    const N = 20;
    const courses: Array<[number, number, number]> = [[0, 6, 4.3], [6, 11.5, 4.0], [11.5, 17, 3.7]];
    for (let k = 0; k < N; k++) {
      const a = (k / N) * Math.PI * 2;
      let da = Math.abs(a - door) % (Math.PI * 2);
      if (da > Math.PI) da = Math.PI * 2 - da;
      const broken = 17 - Math.max(0, Math.sin(a * 1.7 + 1) * 7 + Math.sin(a * 4.3) * 2.5 + 2);
      for (const [y0, y1, R] of courses) {
        let ya = y0;
        const yb = Math.min(y1, broken);
        if (yb <= ya + 0.2) continue;
        if (da < 0.2 && y0 === 0) ya = 2.8; // doorway
        const w = ((Math.PI * 2 * R) / N) * 0.53;
        const mat = new THREE.Matrix4().makeRotationY(-a);
        mat.setPosition(L.x + Math.cos(a) * (R - 0.4), gy + (ya + yb) / 2, L.z + Math.sin(a) * (R - 0.4));
        const c = y0 === 6 ? band : pale;
        m.box(mat, 0.42, (yb - ya) / 2, w, c, SURF.STONE, yb < y1 ? 0.35 : 0.06);
      }
    }
    // floor, a few spiral stair blocks, rubble and the fallen lantern cage
    m.lathe(V(L.x, gy, L.z), [[3.9, 0], [3.9, 0.35], [3.8, 0.38]], 24, dark, SURF.STONE);
    m.cylinderCollider(V(L.x, gy + 0.19, L.z), 0.19, 3.85);
    for (let k = 0; k < 7; k++) {
      const a = door + Math.PI * 0.6 + k * 0.32;
      m.block(V(L.x + Math.cos(a) * 3.1, gy + 0.38, L.z + Math.sin(a) * 3.1), -a, -0.5, 0, -0.35, 0.5, 0.3 * (k + 1), 0.35, dark, SURF.STONE, 0.15);
    }
    for (let k = 0; k < 16; k++) {
      const a = rand() * Math.PI * 2, r = 4.8 + rand() * 5;
      const x = L.x + Math.cos(a) * r, z = L.z + Math.sin(a) * r;
      let da = Math.abs(a - door) % (Math.PI * 2);
      if (da > Math.PI) da = Math.PI * 2 - da;
      if (da < 0.5) continue; // keep the approach clear
      const s = 0.35 + rand() * 0.45;
      const mat = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rand() - 0.5, rand() * 6, rand() - 0.5));
      mat.setPosition(x, this.gen.heightAt(x, z) + s * 0.3, z);
      m.box(mat, s * 1.3, s * 0.6, s * 0.9, rand() < 0.3 ? band : pale, SURF.STONE, 0.4, s > 0.5);
    }
    const cage = V(L.x + Math.cos(door + 2.2) * 7.5, 0, L.z + Math.sin(door + 2.2) * 7.5);
    cage.y = this.gen.heightAt(cage.x, cage.z);
    m.lathe(cage, [[1.1, 0], [1.2, 0.15], [1.2, 0.3], [0.2, 1.6], [0.05, 1.8]], 8, col('#5a4a3c'), SURF.METAL, false);
    this.finish('lighthouse', m);
    this.out.anchors.shardLighthouse = { x: L.x, y: gy + 0.38, z: L.z };
    this.blockers.add(L.x, L.z, 6);
  }

  // ───────────────────────────── Shipwreck ─────────────────────────────

  private shipwreck(): void {
    const rand = mulberry32(505);
    const hullM = new Masonry(rand);
    const deck = new Masonry(rand);
    const W = this.ctx.world.landmarks.shipwreck;
    const n = this.gen.normalAt(W.x, W.z);
    const hl = Math.hypot(n[0], n[2]) || 1;
    const sea = V(n[0] / hl, 0, n[2] / hl); // downhill = seaward
    const land = sea.clone().negate();
    const yaw = Math.atan2(-land.z, land.x);
    const origin = V(W.x, 0, W.z).addScaledVector(sea, 2.5);
    origin.y = this.gen.heightAt(origin.x, origin.z) + 1.3;
    const M = new THREE.Matrix4().makeRotationY(yaw)
      .multiply(new THREE.Matrix4().makeRotationX(0.42))
      .multiply(new THREE.Matrix4().makeRotationZ(0.05));
    M.setPosition(origin);

    const Lh = 20, depth = 3.6;
    const halfW = (u: number) => 3 * Math.pow(Math.max(0, 1 - Math.pow(Math.abs(2 * u - 0.9) / 1.1, 2.4)), 0.5);
    const sheer = (u: number) => 0.9 * Math.pow(2 * u - 1, 2);
    const point = (u: number, v: number, s: number) => V(
      (u - 0.5) * Lh,
      -depth + depth * v + sheer(u) * v,
      s * halfW(u) * Math.pow(Math.sin((v * Math.PI) / 2), 0.7),
    );
    const plank = col('#6b4a30'), ribC = col('#4a3222'), deckC = col('#8a6a48');
    const NU = 26, NV = 9;
    const g = hullM.geo;
    const nrm = V();
    for (const s of [-1, 1]) {
      const start = g.vertexCount;
      for (let i = 0; i <= NU; i++) {
        const u = i / NU;
        let arc = 0;
        let prev = point(u, 0, s);
        for (let j = 0; j <= NV; j++) {
          const v = j / NV;
          const p = point(u, v, s);
          arc += p.distanceTo(prev);
          prev = p;
          const pu = point(Math.min(1, u + 0.01), v, s).sub(point(Math.max(0, u - 0.01), v, s));
          const pv = point(u, Math.min(1, v + 0.02), s).sub(point(u, Math.max(0, v - 0.02), s));
          nrm.crossVectors(pu, pv).normalize().multiplyScalar(-s);
          g.vertex(p, nrm, arc, (u - 0.5) * Lh, plank, 0, 0, SURF.PLANKS);
        }
      }
      for (let i = 0; i < NU; i++) {
        const u = (i + 0.5) / NU;
        if (u < 0.1) continue; // stern broken away
        for (let j = 0; j < NV; j++) {
          const v = (j + 0.5) / NV;
          const hole = s > 0 && u > 0.34 && u < 0.62 && v > 0.25 + 0.3 * Math.sin((u - 0.34) * 11);
          if (hole) continue;
          const a = start + i * (NV + 1) + j, c = a + NV + 1;
          if (s > 0) g.quad(a, c, c + 1, a + 1); else g.quad(a, a + 1, c + 1, c);
        }
      }
    }
    // ribs through the breach, keel
    for (let i = 3; i < NU; i += 2) {
      const u = i / NU;
      const pts: THREE.Vector3[] = [];
      for (let j = NV; j >= 0; j--) pts.push(point(u, j / NV, -1).multiplyScalar(0.97));
      for (let j = 1; j <= NV; j++) pts.push(point(u, j / NV, 1).multiplyScalar(0.97));
      g.tube(pts, () => 0.09, 4, () => ({ color: ribC, flex: 0 }), SURF.PLAIN);
    }
    g.tube([point(0.08, 0, 0).add(V(0, -0.1, 0)), point(0.6, 0, 0).add(V(0, -0.1, 0)), point(1, 0, 0).add(V(0.4, 0.4, 0))], () => 0.18, 5,
      () => ({ color: ribC, flex: 0 }), SURF.PLANKS);
    // bow deck, mast stump
    const dm = new THREE.Matrix4();
    for (let k = 0; k < 7; k++) {
      const u = 0.64 + k * 0.045;
      const y = -depth + depth + sheer(u) - 0.25;
      const w = halfW(u) * 0.95;
      dm.makeTranslation((u - 0.5) * Lh, y, 0);
      deck.box(dm, 0.45, 0.06, w, deckC, SURF.PLANKS, 0.02, false);
    }
    deck.geo.tube([V(0.8, -1, 0), V(0.8, 1.2, 0), V(0.85, 2.3, 0.1)], (i) => 0.24 - i * 0.02, 8, () => ({ color: ribC, flex: 0 }), SURF.BARK, true);
    const geo = hullM.geo.build();
    geo.applyMatrix4(M);
    const hull = new THREE.Mesh(geo, this.mats.solidDouble);
    hull.name = 'landmark-shipwreck-hull';
    hull.castShadow = hull.receiveShadow = true;
    this.mats.applyDepth(hull);
    this.ctx.scene.add(hull);
    const dgeo = deck.geo.build();
    dgeo.applyMatrix4(M);
    const deckMesh = new THREE.Mesh(dgeo, this.mats.solid);
    deckMesh.castShadow = deckMesh.receiveShadow = true;
    this.mats.applyDepth(deckMesh);
    this.ctx.scene.add(deckMesh);

    // Colliders for the hull (three slabs in ship space).
    const colM = new Masonry(rand);
    const q = new THREE.Quaternion(), c = V(), sc = V();
    const addLocal = (cx: number, cy: number, cz: number, hx: number, hy: number, hz: number) => {
      const lm = new THREE.Matrix4().makeTranslation(cx, cy, cz).premultiply(M);
      lm.decompose(c, q, sc);
      colM.boxCollider(c, V(hx, hy, hz), q);
    };
    addLocal(0.5, -2, 0, 8.5, 1.6, 2.4);
    addLocal(6.5, -0.6, 0, 2.5, 0.6, 1.6);
    addLocal(-6, -1.5, 0, 2, 1.2, 2);

    // Fallen mast on the sand, barrels and crates.
    const side = V(-sea.z, 0, sea.x);
    const mastA = V(W.x, 0, W.z).addScaledVector(side, 5).addScaledVector(land, 1);
    const mastB = mastA.clone().addScaledVector(land, 10).addScaledVector(side, 2.5);
    mastA.y = this.gen.heightAt(mastA.x, mastA.z) + 0.15;
    mastB.y = this.gen.heightAt(mastB.x, mastB.z) + 0.15;
    colM.geo.tube([mastA, mastA.clone().lerp(mastB, 0.5).add(V(0, 0.05, 0)), mastB], (i) => 0.24 - i * 0.03, 8,
      () => ({ color: col('#7a5c40'), flex: 0 }), SURF.DRIFTWOOD, true);
    {
      const d = mastB.clone().sub(mastA);
      const qq = new THREE.Quaternion().setFromUnitVectors(V(1, 0, 0), d.clone().normalize());
      colM.boxCollider(mastA.clone().lerp(mastB, 0.5), V(d.length() / 2, 0.22, 0.22), qq);
    }
    for (let k = 0; k < 6; k++) {
      const p = V(W.x, 0, W.z).addScaledVector(side, (rand() - 0.5) * 16).addScaledVector(land, 4 + rand() * 6);
      p.y = this.gen.heightAt(p.x, p.z);
      if (k < 3) {
        colM.lathe(p.clone().add(V(0, -0.05, 0)), [[0.3, 0], [0.36, 0.2], [0.4, 0.45], [0.36, 0.7], [0.3, 0.9]], 12, col('#7a5636'), SURF.PLANKS);
        colM.lathe(p.clone().add(V(0, 0.15, 0)), [[0.37, 0], [0.38, 0.06]], 12, col('#3a3530'), SURF.METAL, false);
        colM.lathe(p.clone().add(V(0, 0.62, 0)), [[0.38, 0], [0.37, 0.06]], 12, col('#3a3530'), SURF.METAL, false);
        colM.cylinderCollider(p.clone().add(V(0, 0.45, 0)), 0.45, 0.4);
      } else {
        const s = 0.35 + rand() * 0.15;
        const mat = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler((rand() - 0.5) * 0.3, rand() * 6, (rand() - 0.5) * 0.3));
        mat.setPosition(p.x, p.y + s * 0.8, p.z);
        colM.box(mat, s, s, s, col('#8a6a48'), SURF.PLANKS, 0.1);
      }
    }
    this.finish('shipwreck-debris', colM);
    // Tablet on dry sand beside the wreck (Quests puts it at terrain height).
    let t = V(W.x, 0, W.z).addScaledVector(land, 8).addScaledVector(side, -6);
    for (let k = 0; k < 20 && this.gen.heightAt(t.x, t.z) < 1.2; k++) t = t.addScaledVector(land, 1);
    this.out.anchors.tabletShipwreck = { x: t.x, y: this.gen.heightAt(t.x, t.z), z: t.z };
    // The Reef Stone's second face: further up the beach and clear of the scattered debris (land 4..10).
    let t2 = V(W.x, 0, W.z).addScaledVector(land, 13).addScaledVector(side, 5);
    for (let k = 0; k < 20 && this.gen.heightAt(t2.x, t2.z) < 1.2; k++) t2 = t2.addScaledVector(land, 1);
    this.out.anchors.tabletShipwreck2 = { x: t2.x, y: this.gen.heightAt(t2.x, t2.z), z: t2.z };
    this.blockers.add(origin.x, origin.z, 12);
    this.blockers.add(mastA.x, mastA.z, 3);
    this.blockers.add(mastB.x, mastB.z, 3);
  }

  // ───────────────────────────── Waterfall grotto ─────────────────────────────

  private grotto(): void {
    const rand = mulberry32(606);
    const m = new Masonry(rand);
    const stone = col('#8f927f'), dark = col('#6f705f');
    const px = GROTTO.x - 6.2, pz = GROTTO.z;
    const fy = GROTTO.floor - 0.05;
    // Shrine plinth at the back of the alcove, with steps and a carved back slab.
    m.block(V(px, fy - 0.3, pz), 0, -1.6, 0, -1.6, 1.6, 0.5, 1.6, dark, SURF.STONE, 0.15);
    m.block(V(px, fy + 0.2, pz), Math.PI / 4, -0.55, 0, -0.55, 0.55, 0.65, 0.55, stone, SURF.STONE, 0.1);
    m.block(V(px - 1.6, fy - 0.2, pz), 0, -0.4, 0, -1.4, 0.4, 3.2, 1.4, stone, SURF.STONE, 0.2);
    for (const dz of [-2.4, 2.4]) {
      m.lathe(V(px + 0.8, fy, pz + dz), [[0.14, 0], [0.11, 0.9], [0.3, 1.0], [0.35, 1.15], [0.28, 1.1]], 10, col('#9c6a36'), SURF.METAL, false);
      m.lathe(V(px + 0.8, fy + 1.06, pz + dz), [[0.28, 0], [0.08, 0.08]], 10, col('#553322'), SURF.GLOW, true);
      m.cylinderCollider(V(px + 0.8, fy + 0.55, pz + dz), 0.55, 0.3);
    }
    this.finish('grotto', m);
    this.out.anchors.shardCave = { x: px, y: fy + 0.85, z: pz };
    this.out.anchors.waterfallCave = { x: GROTTO.x + 1, y: GROTTO.floor, z: GROTTO.z };
    // Rock overhang: big slabs leaning on the alcove walls, pillars at the mouth.
    const tint = col('#9a9a90');
    this.out.rocks.push(
      { variant: 1, x: GROTTO.x - 5, y: GROTTO.floor + 9, z: GROTTO.z, yaw: 0.05, scale: 10, tint },
      { variant: 2, x: GROTTO.x + 8.5, y: GROTTO.floor + 0.5, z: GROTTO.z - 6.5, yaw: 1, scale: 2.6, tint },
      { variant: 2, x: GROTTO.x + 8, y: GROTTO.floor + 0.5, z: GROTTO.z + 6.5, yaw: 2, scale: 2.2, tint },
    );
    this.blockers.add(GROTTO.x, GROTTO.z, 12);
  }
}
