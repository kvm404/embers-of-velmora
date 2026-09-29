import * as THREE from 'three';
import type RAPIER from '@dimforge/rapier3d-compat';
import { Groups, interactionGroups } from '../core/Physics';
import type { Target } from '../core/Targets';
import type { THREEVec } from '../core/Events';
import type { ItemId } from '../gameplay/Items';
import { PartBatch, creatureMaterial } from './common/PartBatch';
import { deform, ellipsoid, flatShape, latheZ, merge, paint } from './common/geo';
import { rootMatrix } from './common/rig';
import { aiStride, type CreatureEnv, type DebugSpawnOptions, type Species } from './common/types';

const SCHOOL_SIZE = 10;
const SHOW_DIST = 70;
const DESPAWN_DIST = 110;
/** Colliders are only kept in sync for fish this close to the player (spear reach is ~3 m). */
const HIT_SYNC_DIST = 12;
const SCARE_R = 4;

/** Reef/lagoon palettes multiplied over the grey-scale body paint. */
const SEA_TINTS = [
  new THREE.Color(0.35, 0.6, 1.1), // blue tang
  new THREE.Color(1.15, 0.9, 0.25), // yellow
  new THREE.Color(0.95, 1.0, 1.05), // silver jack
  new THREE.Color(1.15, 0.55, 0.25), // orange snapper
];
const LAGOON_TINTS = [
  new THREE.Color(0.75, 0.85, 0.6), // olive
  new THREE.Color(0.95, 0.95, 0.9), // silver
];

interface School {
  active: boolean;
  lagoon: boolean;
  homeX: number; homeZ: number;
  /** Wandering goal inside the home area. */
  goal: THREE.Vector3;
  goalTimer: number;
  /** Seconds of panic left, and where the danger is. */
  scare: number;
  scareX: number; scareY: number; scareZ: number;
  members: number[];
  aiAccum: number;
}

interface OneFish {
  id: number;
  active: boolean;
  school: number;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  scale: number;
  phase: number;
  collider: RAPIER.Collider;
  target: Target;
  targetPos: THREEVec;
  colliderOn: boolean;
  puppet: boolean;
}

const M = new THREE.Matrix4();
const acc = new THREE.Vector3();
const sep = new THREE.Vector3();
const ali = new THREE.Vector3();
const coh = new THREE.Vector3();
const d = new THREE.Vector3();
/** Per-member neighbour sums for one school: sep xyz, ali xyz, coh xyz, count. */
const NB = 10;
let nb = new Float64Array(SCHOOL_SIZE * NB);

/**
 * Schools of reef fish in the shallows and silver fish in the lagoon. Classic
 * boids (separation, alignment, cohesion) plus a wandering school goal, kept
 * between the sea floor and the surface. They scatter from the player, from
 * swings and from splashes. A spear hit catches one (raw_fish).
 */
export class Fish implements Species {
  readonly kind = 'fish';
  private fish: OneFish[] = [];
  private schools: School[] = [];
  private batch: PartBatch;
  private spawnTimer = 0;
  private frame = 0;
  private readonly color = new THREE.Color();
  private swingScare = 0;

  constructor(private readonly env: CreatureEnv) {
    const nSchools = Math.max(3, Math.round(6 * env.density));
    const geo = buildFishGeometry();
    const mat = creatureMaterial({ roughness: 0.32, metalness: 0.25 }, { swim: { time: env.time, amplitude: 0.035, frequency: 1.6 } });
    this.batch = new PartBatch(geo, mat, nSchools * SCHOOL_SIZE, { name: 'fish', tint: true, shadow: false });
    env.root.add(this.batch.mesh);
    const { physics, targets } = env.ctx;
    const R = physics.R;
    for (let s = 0; s < nSchools; s++) {
      this.schools.push({
        active: false, lagoon: false, homeX: 0, homeZ: 0, goal: new THREE.Vector3(), goalTimer: 0,
        scare: 0, scareX: 0, scareY: 0, scareZ: 0, members: [], aiAccum: 0,
      });
      for (let k = 0; k < SCHOOL_SIZE; k++) {
        const id = this.fish.length;
        const collider = physics.world.createCollider(
          R.ColliderDesc.ball(0.22).setSensor(true).setCollisionGroups(interactionGroups(Groups.CREATURE, 0xffff)).setTranslation(0, -600, 0),
        );
        collider.setEnabled(false);
        const targetPos = { x: 0, y: -600, z: 0 };
        const f: OneFish = {
          id, active: false, school: s, pos: new THREE.Vector3(), vel: new THREE.Vector3(), scale: 1, phase: Math.random(),
          collider, targetPos, colliderOn: false, puppet: false, target: undefined as unknown as Target,
        };
        f.target = {
          kind: 'fish', label: 'Fish', material: 'flesh', position: targetPos, reach: 3.6,
          hit: (damage, tool, point) => this.hit(f, damage, tool, point),
        };
        targets.register(collider, f.target);
        this.batch.alloc();
        this.batch.setFlash(id, f.phase); // iFlash doubles as the per-fish swim phase
        this.schools[s].members.push(id);
        this.fish.push(f);
      }
    }
    // A swing or a splash nearby sends every school in range darting away.
    // The scare lands just after the swing's impact, so a well-aimed spear still connects.
    env.ctx.events.on('player:swing', () => { this.swingScare = 0.45; });
    env.ctx.events.on('player:enterWater', ({ position }) => this.scareAt(position, 9));
  }

  active(): number {
    let n = 0;
    for (const f of this.fish) if (f.active) n++;
    return n;
  }

  private scareAt(p: THREEVec, r: number): void {
    for (const s of this.schools) {
      if (!s.active) continue;
      for (const id of s.members) {
        const f = this.fish[id];
        if (!f.active) continue;
        if (Math.hypot(f.pos.x - p.x, f.pos.y - p.y, f.pos.z - p.z) < r) { this.panic(s, p.x, p.y, p.z, 2.5); break; }
      }
    }
  }

  private panic(s: School, x: number, y: number, z: number, time: number): void {
    s.scare = Math.max(s.scare, time);
    s.scareX = x; s.scareY = y; s.scareZ = z;
  }

  private hit(f: OneFish, _damage: number, tool: ItemId | null, point: THREEVec): void {
    if (!f.active) return;
    const s = this.schools[f.school];
    const { events } = this.env.ctx;
    this.panic(s, point.x, point.y, point.z, 3);
    if (tool !== 'spear') return; // too quick to grab by hand
    events.emit('harvest:hit', { kind: 'fish', position: { x: point.x, y: point.y, z: point.z }, material: 'flesh' });
    events.emit('creature:died', { kind: 'fish', position: { x: f.pos.x, y: f.pos.y, z: f.pos.z } });
    events.emit('inventory:add', { item: 'raw_fish', count: 1 });
    this.removeFish(f);
  }

  private removeFish(f: OneFish): void {
    f.active = false;
    f.puppet = false;
    this.setCollider(f, false);
    this.batch.hide(f.id);
  }

  private setCollider(f: OneFish, on: boolean): void {
    if (f.colliderOn === on) return;
    f.colliderOn = on;
    f.collider.setEnabled(on);
    if (!on) { f.collider.setTranslation({ x: 0, y: -600, z: 0 }); f.targetPos.y = -600; }
  }

  /** Floor and ceiling (y) of the water column at x,z, or null on land / too shallow. */
  private column(x: number, z: number, out: { lo: number; hi: number }): boolean {
    const surf = this.env.habitat.waterSurface(x, z);
    if (Number.isNaN(surf)) return false;
    out.lo = this.env.ctx.world.heightAt(x, z) + 0.3;
    out.hi = surf - 0.35;
    return out.hi - out.lo > 0.25;
  }
  private readonly col = { lo: 0, hi: 0 };

  private spawnSchool(s: School, x: number, z: number, lagoon: boolean, count = SCHOOL_SIZE): void {
    if (!this.column(x, z, this.col)) return;
    s.active = true;
    s.lagoon = lagoon;
    s.homeX = x; s.homeZ = z;
    s.goal.set(x, (this.col.lo + this.col.hi) * 0.5, z);
    s.goalTimer = 0;
    s.scare = 0;
    const tints = lagoon ? LAGOON_TINTS : SEA_TINTS;
    const tint = tints[Math.floor(Math.random() * tints.length)];
    const size = lagoon ? 0.8 + Math.random() * 0.3 : 0.7 + Math.random() * 0.6;
    const yaw = Math.random() * Math.PI * 2;
    for (let k = 0; k < s.members.length; k++) {
      const f = this.fish[s.members[k]];
      if (k >= count) { if (f.active) this.removeFish(f); continue; }
      f.active = true;
      f.puppet = false;
      f.pos.set(x + (Math.random() - 0.5) * 2, s.goal.y + (Math.random() - 0.5) * 0.4, z + (Math.random() - 0.5) * 2);
      f.vel.set(Math.sin(yaw), 0, Math.cos(yaw)).multiplyScalar(0.6);
      f.scale = size * (0.85 + Math.random() * 0.3);
      f.targetPos.x = f.pos.x; f.targetPos.y = f.pos.y; f.targetPos.z = f.pos.z;
      this.color.copy(tint).multiplyScalar(0.9 + Math.random() * 0.2);
      this.batch.setColor(f.id, this.color);
    }
  }

  private despawnSchool(s: School): void {
    s.active = false;
    for (const id of s.members) if (this.fish[id].active) this.removeFish(this.fish[id]);
  }

  private populate(): void {
    const env = this.env;
    const p = env.ctx.state.player.position;
    let free: School | undefined;
    let lagoonActive = false;
    for (const s of this.schools) {
      if (!s.active) { free ??= s; continue; }
      let alive = 0;
      for (const id of s.members) if (this.fish[id].active) alive++;
      const far = Math.hypot(s.homeX - p.x, s.homeZ - p.z) > DESPAWN_DIST;
      if (far || alive === 0) {
        // Keep debug puppets around.
        if (!this.fish[s.members[0]].puppet || alive === 0) { this.despawnSchool(s); free ??= s; continue; }
      }
      if (s.lagoon) lagoonActive = true;
    }
    if (!free) return;
    const lag = env.ctx.world.landmarks.lagoon;
    const nearLagoon = lag && Math.hypot(lag.x - p.x, lag.z - p.z) < 90;
    const h = env.habitat;
    if (nearLagoon && !lagoonActive && h.sites.lagoon.size > 0) {
      const i = h.sites.lagoon.pick(lag.x, lag.z, 0, 24, h.rand);
      if (i >= 0) { this.spawnSchool(free, h.sites.lagoon.xs[i], h.sites.lagoon.zs[i], true); return; }
    }
    const i = h.sites.shallows.pick(p.x, p.z, 12, 75, h.rand, (x, z) => {
      for (const s of this.schools) if (s.active && Math.hypot(s.homeX - x, s.homeZ - z) < 18) return false;
      return true;
    });
    if (i >= 0) this.spawnSchool(free, h.sites.shallows.xs[i], h.sites.shallows.zs[i], false);
  }

  update(dt: number): void {
    const { state } = this.env.ctx;
    if (state.paused) return;
    this.frame++;
    this.spawnTimer -= dt;
    if (this.spawnTimer <= 0) { this.spawnTimer = 1; this.populate(); }
    if (this.swingScare > 0) {
      this.swingScare -= dt;
      if (this.swingScare <= 0) this.scareAt(state.player.position, 6);
    }
    const p = state.player.position;
    for (let si = 0; si < this.schools.length; si++) {
      const s = this.schools[si];
      if (!s.active) continue;
      const dist = Math.hypot(s.goal.x - p.x, s.goal.z - p.z);
      s.aiAccum += dt;
      if ((this.frame + si) % aiStride(dist) !== 0) continue;
      const sdt = Math.min(s.aiAccum, 0.2);
      s.aiAccum = 0;
      this.thinkSchool(s, sdt);
      this.stepSchool(s, sdt, p);
    }
    this.batch.commit();
  }

  private thinkSchool(s: School, dt: number): void {
    s.scare = Math.max(0, s.scare - dt);
    s.goalTimer -= dt;
    if (s.goalTimer <= 0) {
      // New wander goal near home with enough water.
      s.goalTimer = 4 + Math.random() * 5;
      const r = s.lagoon ? 7 : 10;
      for (let k = 0; k < 6; k++) {
        const a = Math.random() * Math.PI * 2;
        const x = s.homeX + Math.cos(a) * r * Math.random(), z = s.homeZ + Math.sin(a) * r * Math.random();
        if (this.column(x, z, this.col) && this.col.hi - this.col.lo > 0.6) {
          s.goal.set(x, this.col.lo + (this.col.hi - this.col.lo) * (0.3 + Math.random() * 0.5), z);
          break;
        }
      }
    }
    // The player wading or swimming close spooks the school.
    const p = this.env.ctx.state.player;
    if (s.scare <= 0.5) {
      for (const id of s.members) {
        const f = this.fish[id];
        if (!f.active) continue;
        const dd = Math.hypot(f.pos.x - p.position.x, (f.pos.y - p.position.y) * 0.6, f.pos.z - p.position.z);
        const r = SCARE_R + (p.inWater ? 1.5 : 0) + (Math.hypot(p.velocity.x, p.velocity.z) > 3 ? 1.5 : 0);
        if (dd < r) { this.panic(s, p.position.x, p.position.y, p.position.z, 1.8); break; }
      }
    }
  }

  private stepSchool(s: School, dt: number, pl: THREE.Vector3): void {
    const w = this.env.ctx.world;
    const scared = s.scare > 0;
    const maxSpeed = scared ? 4.2 : 1.1;
    const n = s.members.length;
    // Neighbour sums, one pass over each pair (a < b) applied to both fish.
    // Every fish sees its neighbours as they were at the start of the step.
    if (nb.length < n * NB) nb = new Float64Array(n * NB);
    nb.fill(0, 0, n * NB);
    for (let a = 0; a < n; a++) {
      const f = this.fish[s.members[a]];
      if (!f.active) continue;
      const ka = a * NB;
      for (let b = a + 1; b < n; b++) {
        const o = this.fish[s.members[b]];
        if (!o.active) continue;
        const dx = f.pos.x - o.pos.x, dy = f.pos.y - o.pos.y, dz = f.pos.z - o.pos.z;
        const l2 = dx * dx + dy * dy + dz * dz;
        if (l2 > 9) continue;
        const kb = b * NB;
        nb[ka + 9]++; nb[kb + 9]++;
        if (l2 < 0.36) {
          const k = 1 / Math.max(l2, 0.02);
          nb[ka] += dx * k; nb[ka + 1] += dy * k; nb[ka + 2] += dz * k;
          nb[kb] -= dx * k; nb[kb + 1] -= dy * k; nb[kb + 2] -= dz * k;
        }
        nb[ka + 3] += o.vel.x; nb[ka + 4] += o.vel.y; nb[ka + 5] += o.vel.z;
        nb[kb + 3] += f.vel.x; nb[kb + 4] += f.vel.y; nb[kb + 5] += f.vel.z;
        nb[ka + 6] += o.pos.x; nb[ka + 7] += o.pos.y; nb[ka + 8] += o.pos.z;
        nb[kb + 6] += f.pos.x; nb[kb + 7] += f.pos.y; nb[kb + 8] += f.pos.z;
      }
    }
    for (let a = 0; a < n; a++) {
      const f = this.fish[s.members[a]];
      if (!f.active) continue;
      if (f.puppet) { this.draw(f, pl); continue; }
      const ka = a * NB;
      sep.set(nb[ka], nb[ka + 1], nb[ka + 2]);
      ali.set(nb[ka + 3], nb[ka + 4], nb[ka + 5]);
      coh.set(nb[ka + 6], nb[ka + 7], nb[ka + 8]);
      const cnt = nb[ka + 9];
      acc.set(0, 0, 0);
      if (cnt > 0) {
        acc.addScaledVector(sep, 0.35);
        ali.multiplyScalar(1 / cnt).sub(f.vel);
        acc.addScaledVector(ali, scared ? 0.4 : 1.1);
        coh.multiplyScalar(1 / cnt).sub(f.pos);
        acc.addScaledVector(coh, scared ? 0.2 : 0.7);
      }
      // School goal.
      d.subVectors(s.goal, f.pos);
      acc.addScaledVector(d, scared ? 0.08 : 0.25);
      if (scared) {
        d.set(f.pos.x - s.scareX, (f.pos.y - s.scareY) * 0.3, f.pos.z - s.scareZ);
        const l = d.length() || 1;
        acc.addScaledVector(d, (9 / l) * Math.max(0, 1 - l / 14));
      }
      // Keep to water: look ahead, turn back towards the school goal if it gets shallow or dry.
      const ax = f.pos.x + f.vel.x * 1.2, az = f.pos.z + f.vel.z * 1.2;
      if (!this.column(ax, az, this.col)) {
        d.subVectors(s.goal, f.pos).setY(0).normalize();
        acc.addScaledVector(d, 6);
        acc.x -= f.vel.x * 2; acc.z -= f.vel.z * 2;
      }
      f.vel.addScaledVector(acc, dt);
      f.vel.y *= 1 - Math.min(1, dt * 2);
      const sp = f.vel.length();
      if (sp > maxSpeed) f.vel.multiplyScalar(maxSpeed / sp);
      else if (sp < 0.35) f.vel.multiplyScalar(0.35 / Math.max(sp, 1e-3));
      f.pos.addScaledVector(f.vel, dt);
      // Hard water-column clamp.
      if (this.column(f.pos.x, f.pos.z, this.col)) {
        if (f.pos.y < this.col.lo) { f.pos.y = this.col.lo; f.vel.y = Math.abs(f.vel.y) * 0.5; }
        if (f.pos.y > this.col.hi) { f.pos.y = this.col.hi; f.vel.y = -Math.abs(f.vel.y) * 0.5; }
      } else {
        // Beached by a big step: nudge back to the goal.
        f.pos.x -= f.vel.x * dt * 2; f.pos.z -= f.vel.z * dt * 2;
        f.pos.y = Math.min(f.pos.y, w.heightAt(f.pos.x, f.pos.z) + 0.3);
      }
      this.draw(f, pl);
    }
  }

  private draw(f: OneFish, pl: THREE.Vector3): void {
    const dist = Math.hypot(f.pos.x - pl.x, f.pos.z - pl.z);
    if (dist > SHOW_DIST) { this.batch.hide(f.id); this.setCollider(f, false); return; }
    const h = Math.hypot(f.vel.x, f.vel.z);
    const yaw = Math.atan2(f.vel.x, f.vel.z);
    const pitch = Math.atan2(f.vel.y, Math.max(h, 1e-3)) * 0.8;
    rootMatrix(M, f.pos, yaw, pitch, 0, f.scale);
    this.batch.set(f.id, M);
    const near = dist < HIT_SYNC_DIST;
    this.setCollider(f, near);
    if (near) {
      f.collider.setTranslation(f.pos);
      f.targetPos.x = f.pos.x; f.targetPos.y = f.pos.y; f.targetPos.z = f.pos.z;
    }
  }

  clear(): void {
    for (const s of this.schools) if (s.active) this.despawnSchool(s);
  }

  debugSpawn(x: number, z: number, opts: DebugSpawnOptions = {}): number {
    const s = this.schools.find((k) => !k.active) ?? this.schools[0];
    if (s.active) this.despawnSchool(s);
    const lag = this.env.habitat.inLagoon(x, z);
    this.spawnSchool(s, x, z, lag, opts.puppet ? 1 : SCHOOL_SIZE);
    const f = this.fish[s.members[0]];
    if (opts.puppet && f.active) {
      f.puppet = true;
      const yaw = opts.yaw ?? 0;
      f.vel.set(Math.sin(yaw), 0, Math.cos(yaw)).multiplyScalar(0.8);
      f.scale = 1.2;
      if (this.column(x, z, this.col)) f.pos.set(x, Math.min(this.col.hi, this.col.lo + 0.5), z);
      f.targetPos.x = f.pos.x; f.targetPos.y = f.pos.y; f.targetPos.z = f.pos.z;
    }
    return f.id;
  }

  debugInfo(id: number): Record<string, unknown> | null {
    const f = this.fish[id];
    if (!f) return null;
    const s = this.schools[f.school];
    return { active: f.active, x: f.pos.x, y: f.pos.y, z: f.pos.z, speed: f.vel.length(), scare: s.scare, school: f.school };
  }

  dispose(): void {
    const { physics, targets } = this.env.ctx;
    for (const f of this.fish) {
      targets.unregister(f.collider);
      physics.world.removeCollider(f.collider, false);
    }
    this.batch.dispose();
  }
}

/** A laterally compressed reef fish (+z forward, ~0.4 m long) painted in grey-scale for tinting. */
function buildFishGeometry(): THREE.BufferGeometry {
  const body = deform(latheZ([
    [-0.2, 0.0], [-0.185, 0.018], [-0.14, 0.036], [-0.07, 0.058], [0.0, 0.068], [0.07, 0.064],
    [0.13, 0.05], [0.17, 0.032], [0.195, 0.014], [0.2, 0.0],
  ], 14), (p) => {
    p.x *= 0.42;
    p.y *= 1.15;
  });
  paint(body, (_x, y, z) => {
    // Dark back, bright belly, a couple of faint vertical bands.
    const t = THREE.MathUtils.clamp(0.5 - y * 7, 0, 1);
    let v = 0.35 + t * 0.65;
    if (Math.sin(z * 55) > 0.75 && y > -0.02) v *= 0.72;
    if (z > 0.15) v *= 0.85;
    return new THREE.Color(v, v, v);
  });
  const vFin = (pts: Array<[number, number]>) => flatShape(pts, 0.003).rotateZ(Math.PI / 2);
  // flatShape lies in XZ; rotateZ(90°) stands it up so the first coordinate becomes +y.
  const tail = paint(vFin([[0, -0.17], [-0.07, -0.29], [-0.02, -0.25], [0, -0.23], [0.02, -0.25], [0.07, -0.29]]), '#6d7078');
  const dorsal = paint(vFin([[0.06, 0.09], [0.1, 0.02], [0.085, -0.08], [0.05, -0.1]]), '#62656c');
  const anal = paint(vFin([[-0.055, -0.02], [-0.085, -0.07], [-0.05, -0.11]]), '#8a8d94');
  const pect = (s: number) => paint(flatShape([[0, 0], [s * 0.05, -0.03], [s * 0.035, -0.05]], 0.002).rotateZ(s * 0.5).translate(s * 0.025, -0.015, 0.1), '#9a9da4');
  const eye = (s: number) => paint(ellipsoid(0.011, 0.011, 0.008, 8, 6).translate(s * 0.022, 0.018, 0.14), '#080808');
  const ring = (s: number) => paint(ellipsoid(0.016, 0.016, 0.008, 8, 6).translate(s * 0.019, 0.018, 0.139), '#e8e0c0');
  return merge([body, tail, dorsal, anal, pect(1), pect(-1), ring(1), ring(-1), eye(1), eye(-1)]);
}
