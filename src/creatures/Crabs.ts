import * as THREE from 'three';
import type RAPIER from '@dimforge/rapier3d-compat';
import { Groups, interactionGroups } from '../core/Physics';
import type { Target } from '../core/Targets';
import type { ItemId } from '../gameplay/Items';
import type { THREEVec } from '../core/Events';
import { PartBatch, creatureMaterial } from './common/PartBatch';
import { ellipsoid, deform, paint, limb, limbBetween, merge, cone, hash3, ramp, lumps } from './common/geo';
import { solveTwoBone, segmentMatrix, rootMatrix, localMatrix, toWorld, dirToWorld, turnToward, damp, angleDiff } from './common/rig';
import { aiStride, type CreatureEnv, type DebugSpawnOptions, type Species } from './common/types';

const SIDES = [1, -1] as const; // +x is the crab's left (forward is +z)
const HIP_Z = [0.052, 0.018, -0.018, -0.05];
const FOOT_Z = [0.13, 0.045, -0.05, -0.13];
const FOOT_X = [0.175, 0.205, 0.2, 0.175];
const BODY_H = 0.062;
const FEMUR = 0.088;
const TIBIA = 0.108;
const MAX_HP = 30;
const SHOW_DIST = 75;
const DESPAWN_DIST = 100;

type State = 'idle' | 'wander' | 'flee' | 'burrow' | 'buried' | 'emerge' | 'dead';

interface Leg {
  foot: THREE.Vector3;
  from: THREE.Vector3;
  to: THREE.Vector3;
  /** Step progress 0..1, or -1 when planted. */
  t: number;
  group: number;
  s: number;
  k: number;
  femur: number;
  tibia: number;
}

interface Crab {
  id: number;
  active: boolean;
  state: State;
  timer: number;
  pos: THREE.Vector3;
  yaw: number;
  targetYaw: number;
  dirX: number;
  dirZ: number;
  speed: number;
  targetSpeed: number;
  hp: number;
  flash: number;
  flinch: number;
  scale: number;
  bury: number;
  pitch: number;
  roll: number;
  flipped: number;
  legs: Leg[];
  nextGroup: number;
  clawRaise: number;
  clawOpen: number;
  eyeT: number;
  aiAccum: number;
  frame: number;
  visible: boolean;
  puppet: DebugSpawnOptions['puppet'] | null;
  tint: THREE.Color;
  collider: RAPIER.Collider;
  target: Target;
  targetPos: THREEVec;
  fleeTime: number;
  calmTime: number;
  // part slots
  sBody: number; sEyes: [number, number]; sFem: number[]; sTib: number[];
  sClaw: [number, number]; sFinger: [number, number];
}

const M = new THREE.Matrix4();
const ROOT = new THREE.Matrix4();
const CLAW = new THREE.Matrix4();
const Q = new THREE.Quaternion();
const hip = new THREE.Vector3();
const knee = new THREE.Vector3();
const foot = new THREE.Vector3();
const want = new THREE.Vector3();
const pole = new THREE.Vector3();
const v = new THREE.Vector3();
const DEFLECT = [0.7, -0.7, 1.4, -1.4, 2.2, -2.2];

/**
 * Beach crabs. They scuttle sideways on an 8-legged alternating IK gait, flee
 * from the player with claws raised, and burrow into the sand (eyes poking
 * out) when cornered. One or two hits kill them for raw_crab.
 */
export class Crabs implements Species {
  readonly kind = 'crab';
  private crabs: Crab[] = [];
  private batches: Record<string, PartBatch> = {};
  private readonly pool: number;
  private spawnTimer = 0;
  private frame = 0;

  constructor(private readonly env: CreatureEnv) {
    this.pool = Math.round(14 * env.density);
    this.buildMeshes();
    for (let i = 0; i < this.pool; i++) this.crabs.push(this.makeCrab(i));
  }

  // ── meshes ───────────────────────────────────────────────────────────────
  private buildMeshes(): void {
    const n = this.pool;
    const shell = creatureMaterial({ roughness: 0.45, metalness: 0.05 });
    const matte = creatureMaterial({ roughness: 0.6 });
    const eyeMat = creatureMaterial({ roughness: 0.2, metalness: 0.1 });

    // Carapace: a flattened, squarish dome with a pale belly and dark rim speckles.
    const top = ramp('#e0612f', '#9a2a16');
    const body = deform(ellipsoid(0.125, 0.098, 0.058, 28, 16).rotateX(Math.PI / 2), (p) => {
      if (p.y < 0) p.y *= 0.5;
      const ax = Math.abs(p.x) / 0.125;
      p.z *= 1 + ax * ax * 0.25; // squarer corners
      if (p.z > 0.06) p.z = 0.06 + (p.z - 0.06) * 0.55; // blunt front
      p.y += Math.max(0, p.y) * Math.cos(p.x * 55) * 0.08;
      if (p.z > 0.05 && Math.abs(p.x) < 0.03) p.y -= 0.006; // notch between eyes
    });
    lumps(body, 0.0015, 90);
    paint(body, (x, y, z, _nx, ny) => {
      if (ny < -0.2 || y < -0.012) return ramp('#f2e2c0', '#d7b98b')(Math.abs(x) * 6);
      const rim = Math.min(1, Math.hypot(x / 0.125, z / 0.1));
      const c = top(Math.pow(rim, 3) * 0.9 + (hash3(x * 40, y * 40, z * 40) > 0.86 ? 0.35 : 0));
      if (z > 0.07 && y > 0) c.lerp(new THREE.Color('#f0b070'), 0.35);
      return c;
    });
    // Mouthparts under the front edge.
    const mouth = paint(ellipsoid(0.03, 0.012, 0.014, 8, 6).translate(0, -0.012, 0.085), '#d8b890');
    this.batches.body = this.batch(merge([body, mouth]), shell, n, 'crab-body', true);

    // Eye stalk with a glossy black eye.
    const stalk = paint(limb(0.0055, 0.005, 0.045, 6), '#e6a36a');
    const eye = paint(ellipsoid(0.011, 0.014, 0.011, 10, 8).translate(0, 0.05, 0), '#0b0b0d');
    this.batches.eye = this.batch(merge([stalk, eye]), eyeMat, n * 2, 'crab-eye', false);

    const legUp = ramp('#c84a24', '#e98a48');
    const legLo = ramp('#e27838', '#f6d5a2');
    this.batches.femur = this.batch(paint(limb(0.014, 0.011, FEMUR, 6), (_x, y) => legUp(y / FEMUR)), matte, n * 8, 'crab-femur', true);
    this.batches.tibia = this.batch(paint(merge([limb(0.0115, 0.005, TIBIA - 0.012, 6), cone(0.005, 0.014, 5).translate(0, TIBIA - 0.012, 0)]), (_x, y) => legLo(y / TIBIA)), matte, n * 8, 'crab-tibia', true);

    for (const s of SIDES) {
      const big = s < 0 ? 1.3 : 1; // right claw bigger
      const clawColor = ramp('#b53a1e', '#f5c690');
      // Claws fold in front of the face: merus forward-out, carpus back in,
      // palm lying across the front with the fingers pointing inward.
      const merus = limbBetween(0, 0, 0, s * 0.042, 0.01, 0.034, 0.016, 0.014);
      const carpus = limbBetween(s * 0.042, 0.01, 0.034, s * 0.048, 0.018, 0.064, 0.014, 0.016);
      const palm = deform(ellipsoid(0.042, 0.03, 0.024, 14, 10), (p) => {
        // taper toward the fingers (inward = -s)
        const u = (p.x * s + 0.042) / 0.084; // 0 at finger end, 1 at wrist
        p.y *= 0.75 + u * 0.35;
      }).translate(s * 0.034, 0.022, 0.086);
      const pollex = limbBetween(s * -0.002, 0.012, 0.09, -s * 0.038, 0.006, 0.098, 0.012, 0.003, 6);
      const claw = merge([merus, carpus, palm, pollex]).scale(big, big, big);
      paint(claw, (x, y) => {
        const c = clawColor(Math.max(0, (0.01 - x * s / big) * 22));
        if (y / big > 0.03) c.multiplyScalar(0.85);
        return c;
      });
      this.batches[s > 0 ? 'clawL' : 'clawR'] = this.batch(claw, shell, n, 'crab-claw', true);
      // Movable finger (dactyl), origin at its hinge on top of the palm.
      const dactyl = paint(limbBetween(0, 0, 0, -s * 0.04, -0.008, 0.006, 0.01, 0.003, 6), (x) => clawColor(Math.abs(x) * 25)).scale(big, big, big);
      this.batches[s > 0 ? 'fingerL' : 'fingerR'] = this.batch(dactyl, shell, n, 'crab-finger', false);
    }
  }

  private batch(geo: THREE.BufferGeometry, mat: THREE.Material, cap: number, name: string, tint: boolean): PartBatch {
    const b = new PartBatch(geo, mat, cap, { name, tint, shadow: true });
    this.env.root.add(b.mesh);
    return b;
  }

  private makeCrab(id: number): Crab {
    const { physics, targets } = this.env.ctx;
    const R = physics.R;
    const collider = physics.world.createCollider(
      R.ColliderDesc.ball(0.2).setSensor(true).setCollisionGroups(interactionGroups(Groups.CREATURE, 0xffff)).setTranslation(0, -600, 0),
    );
    collider.setEnabled(false);
    const legs: Leg[] = [];
    for (const s of SIDES) {
      for (let k = 0; k < 4; k++) {
        legs.push({
          foot: new THREE.Vector3(), from: new THREE.Vector3(), to: new THREE.Vector3(), t: -1,
          group: (k + (s > 0 ? 0 : 1)) % 2, s, k, femur: FEMUR, tibia: TIBIA,
        });
      }
    }
    const b = this.batches;
    const targetPos = { x: 0, y: 0, z: 0 };
    const crab: Crab = {
      id, active: false, state: 'idle', timer: 0, pos: new THREE.Vector3(), yaw: 0, targetYaw: 0,
      dirX: 0, dirZ: 0, speed: 0, targetSpeed: 0, hp: MAX_HP, flash: 0, flinch: 0, scale: 1, bury: 0,
      pitch: 0, roll: 0, flipped: 0, legs, nextGroup: 0, clawRaise: 0, clawOpen: 0, eyeT: Math.random() * 10,
      aiAccum: 0, frame: id, visible: false, puppet: null, tint: new THREE.Color(1, 1, 1),
      collider, targetPos, fleeTime: 0, calmTime: 0,
      target: undefined as unknown as Target,
      sBody: b.body.alloc(), sEyes: [b.eye.alloc(), b.eye.alloc()],
      sFem: legs.map(() => b.femur.alloc()), sTib: legs.map(() => b.tibia.alloc()),
      sClaw: [b.clawL.alloc(), b.clawR.alloc()], sFinger: [b.fingerL.alloc(), b.fingerR.alloc()],
    };
    crab.target = {
      kind: 'crab', label: 'Crab', material: 'flesh', position: targetPos,
      hit: (damage, tool, point) => this.hit(crab, damage, tool, point),
      health: () => Math.max(0, crab.hp / MAX_HP),
    };
    targets.register(collider, crab.target);
    return crab;
  }

  // ── lifecycle ────────────────────────────────────────────────────────────
  active(): number {
    let n = 0;
    for (const c of this.crabs) if (c.active) n++;
    return n;
  }

  private spawn(c: Crab, x: number, z: number): void {
    const w = this.env.ctx.world;
    c.active = true;
    c.state = 'idle';
    c.timer = 0.5 + Math.random() * 2;
    c.pos.set(x, w.heightAt(x, z), z);
    c.yaw = c.targetYaw = Math.random() * Math.PI * 2;
    c.speed = c.targetSpeed = 0;
    c.hp = MAX_HP;
    c.flash = c.flinch = c.bury = c.flipped = 0;
    c.fleeTime = c.calmTime = 0;
    c.scale = 0.85 + Math.random() * 0.35;
    c.puppet = null;
    const r = Math.random();
    if (r < 0.55) c.tint.setRGB(1, 1, 1);
    else if (r < 0.8) c.tint.setRGB(1.05, 0.82, 0.62); // sandy ghost-crab orange
    else c.tint.setRGB(0.62, 0.42, 0.72); // purple-black "moon crab"
    this.batches.body.setColor(c.sBody, c.tint);
    this.batches.clawL.setColor(c.sClaw[0], c.tint);
    this.batches.clawR.setColor(c.sClaw[1], c.tint);
    this.placeFeet(c);
    c.targetPos.x = c.pos.x; c.targetPos.y = c.pos.y + 0.08; c.targetPos.z = c.pos.z;
    c.collider.setTranslation({ x: c.pos.x, y: c.pos.y + 0.1 * c.scale, z: c.pos.z });
    c.collider.setEnabled(true);
    c.visible = true;
  }

  private despawn(c: Crab): void {
    c.active = false;
    c.collider.setEnabled(false);
    c.collider.setTranslation({ x: 0, y: -600, z: 0 });
    this.hideParts(c);
  }

  private hideParts(c: Crab): void {
    const b = this.batches;
    b.body.hide(c.sBody);
    b.eye.hide(c.sEyes[0]); b.eye.hide(c.sEyes[1]);
    for (let i = 0; i < 8; i++) { b.femur.hide(c.sFem[i]); b.tibia.hide(c.sTib[i]); }
    b.clawL.hide(c.sClaw[0]); b.clawR.hide(c.sClaw[1]);
    b.fingerL.hide(c.sFinger[0]); b.fingerR.hide(c.sFinger[1]);
    c.visible = false;
  }

  clear(): void {
    for (const c of this.crabs) if (c.active) this.despawn(c);
  }

  debugSpawn(x: number, z: number, opts: DebugSpawnOptions = {}): number {
    const c = this.crabs.find((k) => !k.active) ?? this.crabs[0];
    if (c.active) this.despawn(c);
    this.spawn(c, x, z);
    const p = this.env.ctx.state.player.position;
    c.yaw = c.targetYaw = opts.yaw ?? Math.atan2(p.x - x, p.z - z);
    c.puppet = opts.puppet ?? null;
    this.placeFeet(c);
    return c.id;
  }

  debugInfo(id: number): Record<string, unknown> | null {
    const c = this.crabs[id];
    if (!c) return null;
    return { active: c.active, state: c.state, hp: c.hp, x: c.pos.x, y: c.pos.y, z: c.pos.z, bury: c.bury };
  }

  private populate(): void {
    const { state } = this.env.ctx;
    const p = state.player.position;
    const env = this.env;
    for (const c of this.crabs) {
      if (c.active && c.puppet == null && Math.hypot(c.pos.x - p.x, c.pos.z - p.z) > DESPAWN_DIST) this.despawn(c);
    }
    const free = this.crabs.find((c) => !c.active);
    if (!free) return;
    const first = this.active() === 0;
    const i = env.habitat.sites.beach.pick(p.x, p.z, first ? 8 : 22, 70, env.habitat.rand, (x, z) => {
      const dx = x - p.x, dz = z - p.z;
      const d = Math.hypot(dx, dz);
      // Don't pop into existence in plain sight close by.
      return first || d > 45 || (dx * env.viewDir.x + dz * env.viewDir.y) / d < 0.2;
    });
    if (i >= 0) this.spawn(free, env.habitat.sites.beach.xs[i], env.habitat.sites.beach.zs[i]);
  }

  // ── damage ───────────────────────────────────────────────────────────────
  private hit(c: Crab, damage: number, _tool: ItemId | null, point: THREEVec): void {
    if (!c.active || c.state === 'dead') return;
    const { events } = this.env.ctx;
    c.hp -= Math.max(damage, 16); // 1 hit with a spear, 2 with anything else
    c.flash = 1;
    c.flinch = 1;
    events.emit('harvest:hit', { kind: 'crab', position: { x: point.x, y: point.y, z: point.z }, material: 'flesh' });
    if (c.hp <= 0) {
      c.state = 'dead';
      c.timer = 0;
      c.speed = c.targetSpeed = 0;
      c.collider.setEnabled(false);
      const pos = { x: c.pos.x, y: c.pos.y + 0.1, z: c.pos.z };
      events.emit('creature:died', { kind: 'crab', position: pos });
      events.emit('inventory:add', { item: 'raw_crab', count: 1 });
      this.env.vocal('crab', 'crunch', pos.x, pos.y, pos.z);
    } else if (c.state === 'buried' || c.state === 'burrow') {
      c.state = 'emerge';
    } else {
      c.state = 'flee';
      c.fleeTime = 0;
    }
  }

  // ── update ───────────────────────────────────────────────────────────────
  update(dt: number): void {
    const { state } = this.env.ctx;
    if (state.paused) return;
    this.frame++;
    this.spawnTimer -= dt;
    if (this.spawnTimer <= 0) {
      this.spawnTimer = 0.7;
      this.populate();
    }
    const p = state.player.position;
    for (const c of this.crabs) {
      if (!c.active) continue;
      const dist = Math.hypot(c.pos.x - p.x, c.pos.z - p.z);
      c.aiAccum += dt;
      if ((this.frame + c.id) % aiStride(dist) === 0) {
        this.think(c, c.aiAccum, dist);
        c.aiAccum = 0;
      }
      this.move(c, dt);
      if (!c.active) continue; // despawned this frame; don't redraw it
      if (dist < SHOW_DIST) this.animate(c, dt, dist);
      else if (c.visible) this.hideParts(c);
    }
    for (const k in this.batches) this.batches[k].commit();
  }

  private think(c: Crab, dt: number, dist: number): void {
    const { state } = this.env.ctx;
    const p = state.player.position;
    c.timer -= dt;
    if (c.puppet) {
      c.targetSpeed = c.puppet === 'walk' ? 0.4 : c.puppet === 'run' ? 2 : 0;
      c.dirX = Math.cos(c.yaw); c.dirZ = -Math.sin(c.yaw);
      c.state = c.puppet === 'run' ? 'flee' : c.puppet === 'walk' ? 'wander' : 'idle';
      return;
    }
    const threatR = state.player.sprinting ? 9 : 6.5;
    const alive = state.player.alive;
    switch (c.state) {
      case 'idle':
      case 'wander':
        if (alive && dist < threatR) { c.state = 'flee'; c.fleeTime = 0; break; }
        if (c.timer <= 0) {
          if (c.state === 'idle') {
            c.state = 'wander';
            c.timer = 1 + Math.random() * 2.5;
            const side = Math.random() < 0.5 ? 1 : -1;
            const a = c.yaw + (Math.random() - 0.5) * 0.8;
            c.dirX = Math.cos(a) * side; c.dirZ = -Math.sin(a) * side;
            c.targetSpeed = 0.3 + Math.random() * 0.25;
          } else {
            c.state = 'idle';
            c.timer = 1.5 + Math.random() * 4;
            c.targetSpeed = 0;
          }
        }
        if (c.state === 'wander' && !this.steer(c, 0.5)) { c.state = 'idle'; c.targetSpeed = 0; c.timer = 1; }
        break;
      case 'flee': {
        c.fleeTime += dt;
        const dx = c.pos.x - p.x, dz = c.pos.z - p.z;
        const d = Math.hypot(dx, dz) || 1;
        c.dirX = dx / d; c.dirZ = dz / d;
        c.targetSpeed = 2.3;
        const blocked = !this.steer(c, 0.9);
        if (blocked || (c.fleeTime > 1.4 && dist < 4.5 && Math.random() < dt * 2)) {
          c.state = 'burrow';
          c.targetSpeed = 0;
        } else if (dist > 13) {
          c.state = 'idle';
          c.timer = 1 + Math.random() * 2;
          c.targetSpeed = 0;
        }
        break;
      }
      case 'burrow':
        c.targetSpeed = 0;
        break;
      case 'buried':
        c.calmTime = dist > 9 ? c.calmTime + dt : 0;
        if (c.calmTime > 3) c.state = 'emerge';
        break;
      case 'emerge':
      case 'dead':
        break;
    }
    // Scuttle sideways: align the local x axis with the travel direction.
    if (c.targetSpeed > 0.01) {
      const yA = Math.atan2(-c.dirZ, c.dirX);
      const yB = yA + Math.PI;
      c.targetYaw = Math.abs(angleDiff(c.yaw, yA)) < Math.abs(angleDiff(c.yaw, yB)) ? yA : yB;
    }
  }

  /** Keep the travel direction on beach-like ground; tries a few deflections. */
  private steer(c: Crab, look: number): boolean {
    if (this.groundOk(c, c.dirX, c.dirZ, look)) return true;
    for (let i = 0; i < DEFLECT.length; i++) {
      const cs = Math.cos(DEFLECT[i]), sn = Math.sin(DEFLECT[i]);
      const nx = c.dirX * cs - c.dirZ * sn, nz = c.dirX * sn + c.dirZ * cs;
      if (this.groundOk(c, nx, nz, look)) { c.dirX = nx; c.dirZ = nz; return true; }
    }
    return false;
  }

  private groundOk(c: Crab, dx: number, dz: number, look: number): boolean {
    const x = c.pos.x + dx * look, z = c.pos.z + dz * look;
    const y = this.env.ctx.world.heightAt(x, z);
    return y > 0.12 && y < 5 && this.env.habitat.walkable(x, z, 0.82, 0.12);
  }

  private move(c: Crab, dt: number): void {
    const w = this.env.ctx.world;
    c.speed += (c.targetSpeed - c.speed) * damp(c.targetSpeed > c.speed ? 10 : 6, dt);
    c.yaw = turnToward(c.yaw, c.targetYaw, dt * (c.state === 'flee' ? 9 : 3));
    if (c.state === 'dead') {
      c.timer += dt;
      c.flipped = Math.min(1, c.flipped + dt * 3.5);
      if (c.timer > 7) c.bury = Math.min(1.4, c.bury + dt * 0.5);
      if (c.timer > 10) this.despawn(c);
    } else if (c.state === 'burrow') {
      c.bury = Math.min(1, c.bury + dt * 2.2);
      if (c.bury > 0.6) c.collider.setEnabled(false);
      if (c.bury >= 1) { c.state = 'buried'; c.calmTime = 0; this.env.vocal('crab', 'dig', c.pos.x, c.pos.y, c.pos.z); }
    } else if (c.state === 'emerge') {
      c.bury = Math.max(0, c.bury - dt * 1.4);
      if (c.bury < 0.6) c.collider.setEnabled(true);
      if (c.bury <= 0) { c.state = 'idle'; c.timer = 1; }
    }
    if (!c.puppet && c.speed > 0.001) {
      c.pos.x += c.dirX * c.speed * dt;
      c.pos.z += c.dirZ * c.speed * dt;
    }
    c.pos.y = w.heightAt(c.pos.x, c.pos.z);
    const n = w.normalAt(c.pos.x, c.pos.z);
    // Pitch/roll from the ground normal expressed in the crab's frame.
    const fx = Math.sin(c.yaw), fz = Math.cos(c.yaw);
    const tp = Math.asin(-(n[0] * fx + n[2] * fz));
    const tr = Math.asin(n[0] * fz - n[2] * fx);
    c.pitch += (tp - c.pitch) * damp(8, dt);
    c.roll += (tr - c.roll) * damp(8, dt);
    c.flash = Math.max(0, c.flash - dt * 4);
    c.flinch = Math.max(0, c.flinch - dt * 5);
    c.targetPos.x = c.pos.x; c.targetPos.y = c.pos.y + 0.08; c.targetPos.z = c.pos.z;
    if (c.collider.isEnabled()) c.collider.setTranslation({ x: c.pos.x, y: c.pos.y + 0.1 * c.scale, z: c.pos.z });
  }

  private placeFeet(c: Crab): void {
    const w = this.env.ctx.world;
    rootMatrix(ROOT, c.pos, c.yaw, 0, 0, c.scale);
    for (const leg of c.legs) {
      toWorld(leg.foot, ROOT, leg.s * FOOT_X[leg.k], 0, FOOT_Z[leg.k]);
      leg.foot.y = w.heightAt(leg.foot.x, leg.foot.z);
      leg.t = -1;
    }
  }

  private animate(c: Crab, dt: number, dist: number): void {
    const w = this.env.ctx.world;
    const b = this.batches;
    c.visible = true;
    c.eyeT += dt;
    const t = c.eyeT;
    const sc = c.scale;
    const running = c.state === 'flee' || c.speed > 1;
    // Claws: raised in threat display when fleeing, idle waving otherwise.
    const raiseT = running ? 1 : c.state === 'idle' ? Math.max(0, Math.sin(t * 0.9 + c.id)) * 0.4 : 0.15;
    c.clawRaise += (raiseT - c.clawRaise) * damp(6, dt);
    const openT = running ? 0.6 + Math.sin(t * 14) * 0.3 : Math.max(0, Math.sin(t * 2.3 + c.id * 1.7)) * 0.7;
    c.clawOpen += (openT - c.clawOpen) * damp(12, dt);

    const bob = c.speed > 0.05 ? Math.abs(Math.sin(t * (running ? 28 : 12))) * 0.006 : Math.sin(t * 2) * 0.002;
    v.set(c.pos.x, c.pos.y + (BODY_H + bob - c.bury * 0.14 + c.flipped * -0.03) * sc, c.pos.z);
    const flinchKick = c.flinch * 0.35;
    rootMatrix(ROOT, v, c.yaw, c.pitch + flinchKick, c.roll + c.flipped * Math.PI, sc, Q);

    // Body.
    b.body.set(c.sBody, ROOT);
    b.body.setFlash(c.sBody, c.flash);

    // Eye stalks: flick about, fold down when fleeing or buried peeking.
    for (let e = 0; e < 2; e++) {
      const s = e === 0 ? 1 : -1;
      const look = Math.sin(t * 1.7 + e * 2.1 + c.id) * 0.25;
      const fold = running ? 0.35 : 0;
      localMatrix(M, ROOT, s * 0.03, 0.03, 0.08, -0.15 + fold - (c.bury > 0.8 ? 0.2 : 0), look, s * 0.12);
      b.eye.set(c.sEyes[e], M);
      b.eye.setFlash(c.sEyes[e], c.flash);
    }

    // Claws: rigid arm+pincer rotated at the shoulder, movable finger at its hinge.
    for (let e = 0; e < 2; e++) {
      const s = e === 0 ? 1 : -1;
      const big = s < 0 ? 1.25 : 1;
      const wave = c.state === 'idle' ? Math.sin(t * 3 + e) * 0.06 : 0;
      const dead = c.flipped;
      localMatrix(CLAW, ROOT, s * 0.068, -0.008, 0.062, -c.clawRaise * 0.55 - wave + dead * 0.5, s * (c.clawRaise * 0.45), s * (c.clawRaise * 0.35 + dead * 0.4));
      const cb = e === 0 ? b.clawL : b.clawR;
      cb.set(c.sClaw[e], CLAW);
      cb.setFlash(c.sClaw[e], c.flash);
      localMatrix(M, CLAW, s * 0.0 * big, 0.034 * big, 0.09 * big, 0, 0, -s * c.clawOpen * 0.6);
      const fb = e === 0 ? b.fingerL : b.fingerR;
      fb.set(c.sFinger[e], M);
      fb.setFlash(c.sFinger[e], c.flash);
    }

    // Legs: planted feet stepping in two alternating groups, 2-bone IK.
    const stepDur = running ? 0.075 : 0.14;
    const threshold = (running ? 0.07 : 0.045) * sc;
    const lead = running ? 0.09 : 0.1;
    const vx = c.dirX * c.speed, vz = c.dirZ * c.speed;
    let stepping = false;
    let errA = 0, errB = 0;
    const puppetMove = c.puppet != null && c.targetSpeed > 0;
    for (const leg of c.legs) {
      if (leg.t >= 0) {
        leg.t += dt / stepDur;
        if (leg.t >= 1) { leg.t = -1; leg.foot.copy(leg.to); leg.foot.y = w.heightAt(leg.foot.x, leg.foot.z); } else stepping = true;
      }
      if (leg.t < 0 && c.state !== 'dead' && dist < 40) {
        toWorld(want, ROOT, leg.s * FOOT_X[leg.k] / 1, 0, FOOT_Z[leg.k]);
        const e = Math.hypot(want.x - leg.foot.x, want.z - leg.foot.z);
        if (leg.group === 0) errA = Math.max(errA, e); else errB = Math.max(errB, e);
      }
    }
    if (puppetMove) {
      // Puppets scuttle on the spot: feed a synthetic error so the gait cycles.
      errA = errB = threshold * 2;
      if (!stepping) for (const leg of c.legs) if (leg.group === c.nextGroup) toWorld(leg.foot, ROOT, leg.s * FOOT_X[leg.k] - c.dirX * 0.05 * leg.s, 0, FOOT_Z[leg.k]);
    }
    if (!stepping && Math.max(errA, errB) > threshold) {
      let g = c.nextGroup;
      if ((g === 0 ? errA : errB) < threshold * 0.5) g = 1 - g;
      c.nextGroup = 1 - g;
      for (const leg of c.legs) {
        if (leg.group !== g) continue;
        leg.from.copy(leg.foot);
        toWorld(leg.to, ROOT, leg.s * FOOT_X[leg.k], 0, FOOT_Z[leg.k]);
        leg.to.x += vx * lead; leg.to.z += vz * lead;
        leg.to.y = w.heightAt(leg.to.x, leg.to.z);
        leg.t = 0;
      }
    }
    // Snap legs that fell way behind (teleports, turning on the spot at speed).
    for (let i = 0; i < 8; i++) {
      const leg = c.legs[i];
      const s = leg.s;
      toWorld(hip, ROOT, s * 0.085, -0.004, HIP_Z[leg.k]);
      if (c.state === 'dead' || c.bury > 0.9) {
        // Curl legs in (dead: up in the air; buried: tucked).
        toWorld(foot, ROOT, s * 0.13, c.state === 'dead' ? 0.02 : -0.05, FOOT_Z[leg.k] * 0.7);
        leg.foot.copy(foot);
      } else if (leg.t >= 0) {
        const k = leg.t;
        foot.lerpVectors(leg.from, leg.to, k);
        foot.y += Math.sin(Math.PI * k) * 0.04 * sc;
      } else {
        foot.copy(leg.foot);
        if (hip.distanceTo(foot) > (FEMUR + TIBIA) * sc * 1.25) { toWorld(leg.foot, ROOT, s * FOOT_X[leg.k], 0, FOOT_Z[leg.k]); leg.foot.y = w.heightAt(leg.foot.x, leg.foot.z); foot.copy(leg.foot); }
      }
      dirToWorld(pole, Q, s * 0.5, 1, 0);
      solveTwoBone(hip, foot, FEMUR * sc, TIBIA * sc, pole, knee, want);
      segmentMatrix(M, hip, knee, sc);
      b.femur.set(c.sFem[i], M);
      b.femur.setFlash(c.sFem[i], c.flash);
      segmentMatrix(M, knee, want, sc);
      b.tibia.set(c.sTib[i], M);
      b.tibia.setFlash(c.sTib[i], c.flash);
    }
  }

  dispose(): void {
    const { physics, targets } = this.env.ctx;
    for (const c of this.crabs) {
      targets.unregister(c.collider);
      physics.world.removeCollider(c.collider, false);
    }
    for (const k in this.batches) this.batches[k].dispose();
  }
}
