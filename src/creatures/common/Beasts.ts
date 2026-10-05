import * as THREE from 'three';
import type RAPIER from '@dimforge/rapier3d-compat';
import type { Target } from '../../core/Targets';
import type { THREEVec } from '../../core/Events';
import type { ItemId } from '../../gameplay/Items';
import { Groups, interactionGroups } from '../../core/Physics';
import { Mover } from './Mover';
import type { PartBatch } from './PartBatch';
import { QuadAnimator, QuadPose, type QuadBatches, type QuadSpec } from './Quadruped';
import { angleDiff, damp, turnToward, yawOf } from './rig';
import { aiStride, type CreatureEnv, type DebugSpawnOptions, type Species } from './types';

export interface Beast {
  id: number;
  active: boolean;
  state: string;
  timer: number;
  hp: number;
  pose: QuadPose;
  mover: Mover;
  target: Target;
  targetPos: THREEVec;
  /** Desired heading and speed (AI output). */
  wantYaw: number;
  wantSpeed: number;
  turnRate: number;
  accel: number;
  speed: number;
  aiAccum: number;
  puppet: DebugSpawnOptions['puppet'] | null;
  /** Measures real progress to detect being stuck against obstacles. */
  lastX: number;
  lastZ: number;
  stuck: number;
  detour: number;
  detourSign: number;
  /** Long-term progress check: where the animal was when `pinned` started counting. */
  anchorX: number;
  anchorZ: number;
  pinned: number;
  attackCd: number;
  homeX: number;
  homeZ: number;
  alerted: boolean;
}

export interface BeastConfig {
  kind: string;
  label: string;
  maxHp: number;
  pool: number;
  spec: QuadSpec;
  capsule: { radius: number; halfHeight: number };
  hitbox: { x: number; y: number; z: number; offY: number; offZ: number };
  showDist: number;
  /** Steepest slope the animal can climb (degrees, default 38). */
  maxSlopeDeg?: number;
}

const tmpDir = new THREE.Vector2();
const strikeFrom = { x: 0, y: 0, z: 0 };
const strikeDir = { x: 0, y: 0, z: 0 };
const DETOURS = [0.5, -0.5, 1.0, -1.0, 1.6, -1.6, 2.3, -2.3, Math.PI];
/** How far past the capsule edge the water check looks along the step. */
const SHORE_LOOK = 0.35;
/** Scratch outputs (no per-step allocation): the step allowed by keepDry, the uphill direction. */
const step = { x: 0, z: 0 };
const uphill = { x: 0, z: 0 };

/**
 * Shared machinery for large walking animals: pooled kinematic bodies,
 * aim targets, steering around water/cliffs/obstacles, flinch and
 * tip-over death, LOD-throttled AI and animation.
 */
export abstract class BeastSpecies<B extends Beast = Beast> implements Species {
  readonly kind: string;
  protected beasts: B[] = [];
  protected animator!: QuadAnimator;
  protected batches!: QuadBatches;
  private controller: RAPIER.KinematicCharacterController;
  protected frame = 0;
  /** Walkable-ground normal threshold matching the climb limit (with a little margin). */
  private readonly minNy: number;
  /** Flat list of the batches, so the per-frame commit doesn't allocate. */
  private batchList: PartBatch[] = [];

  constructor(protected readonly env: CreatureEnv, protected readonly cfg: BeastConfig) {
    this.kind = cfg.kind;
    this.controller = Mover.createController(env.ctx.physics, cfg.maxSlopeDeg);
    this.minNy = Math.cos((((cfg.maxSlopeDeg ?? 38) - 1) * Math.PI) / 180);
  }

  /** Call from the subclass constructor once batches exist. */
  protected setup(batches: QuadBatches, extend: (b: Beast) => B): void {
    this.batches = batches;
    for (const k of Object.keys(batches) as Array<keyof QuadBatches>) {
      const pb = batches[k];
      if (pb) { this.env.root.add(pb.mesh); this.batchList.push(pb); }
    }
    this.animator = new QuadAnimator(this.cfg.spec, batches, this.env.ctx.world);
    for (let i = 0; i < this.cfg.pool; i++) this.beasts.push(extend(this.makeBeast(i)));
  }

  private makeBeast(id: number): Beast {
    const { physics, targets } = this.env.ctx;
    const c = this.cfg;
    const mover = new Mover(physics, this.controller, c.capsule.radius, c.capsule.halfHeight,
      { x: c.hitbox.x, y: c.hitbox.y, z: c.hitbox.z }, { y: c.hitbox.offY, z: c.hitbox.offZ });
    const targetPos = { x: 0, y: -500, z: 0 };
    const b: Beast = {
      id, active: false, state: 'idle', timer: 0, hp: c.maxHp, pose: new QuadPose(this.batches), mover,
      target: undefined as unknown as Target, targetPos,
      wantYaw: 0, wantSpeed: 0, turnRate: 3, accel: 6, speed: 0, aiAccum: 0, puppet: null,
      lastX: 0, lastZ: 0, stuck: 0, detour: 0, detourSign: 1, anchorX: 0, anchorZ: 0, pinned: 0, attackCd: 0, homeX: 0, homeZ: 0, alerted: false,
    };
    b.target = {
      kind: c.kind, label: c.label, material: 'flesh', position: targetPos, reach: 3.3,
      hit: (damage, tool, point) => {
        const bb = b as B;
        if (!bb.active || bb.pose.dead >= 0) return;
        this.env.ctx.events.emit('harvest:hit', { kind: c.kind, position: { x: point.x, y: point.y, z: point.z }, material: 'flesh' });
        bb.hp -= damage;
        bb.pose.flash = 1;
        bb.pose.flinch = 1;
        // Flinch away from the hit side.
        const dx = point.x - bb.mover.position.x, dz = point.z - bb.mover.position.z;
        bb.pose.flinchSide = (dx * Math.cos(bb.pose.yaw) - dz * Math.sin(bb.pose.yaw)) > 0 ? -1 : 1;
        if (bb.hp <= 0) this.kill(bb);
        else this.onHurt(bb, damage, tool);
      },
      health: () => Math.max(0, b.hp / c.maxHp),
    };
    targets.register(mover.capsule, b.target);
    targets.register(mover.hitbox, b.target);
    return b;
  }

  // ── hooks ────────────────────────────────────────────────────────────────
  protected abstract think(b: B, dt: number, dist: number): void;
  protected abstract onHurt(b: B, damage: number, tool: ItemId | null): void;
  protected abstract onDeath(b: B): void;
  /** Called every frame to find new spawns / remove far ones. */
  protected abstract populate(dt: number): void;
  protected onSpawn(_b: B): void {}
  /**
   * The animal has wanted to move for several seconds without getting anywhere
   * (wedged against a cliff, rock or shoreline, flip-flopping between detours).
   * Default: vanish if the player can't see it, otherwise take a long detour.
   * Returns true when it was despawned.
   */
  protected onPinned(b: B, dist: number): boolean {
    const pl = this.env.ctx.state.player.feet;
    const dx = b.pose.x - pl.x, dz = b.pose.z - pl.z;
    const inView = (dx * this.env.viewDir.x + dz * this.env.viewDir.y) / Math.max(dist, 0.01) > 0.3;
    if (!inView || dist > 45) {
      this.despawn(b);
      return true;
    }
    b.detour = 2.5;
    b.detourSign = Math.random() < 0.5 ? 1 : -1;
    return false;
  }

  // ── lifecycle ───────────────────────────────────────────────────────────
  active(): number {
    let n = 0;
    for (const b of this.beasts) if (b.active) n++;
    return n;
  }

  protected freeBeast(): B | undefined {
    return this.beasts.find((b) => !b.active);
  }

  protected spawnBeast(b: B, x: number, z: number, yaw: number): void {
    const w = this.env.ctx.world;
    const y = w.heightAt(x, z);
    b.active = true;
    b.hp = this.cfg.maxHp;
    b.state = 'idle';
    b.timer = 1 + Math.random() * 2;
    b.speed = b.wantSpeed = 0;
    b.wantYaw = yaw;
    b.aiAccum = 0;
    b.puppet = null;
    b.stuck = b.detour = 0;
    b.attackCd = 0;
    b.alerted = false;
    b.homeX = x; b.homeZ = z;
    b.lastX = x; b.lastZ = z;
    b.anchorX = x; b.anchorZ = z; b.pinned = 0;
    const p = b.pose;
    p.x = x; p.z = z; p.groundY = y; p.bodyY = 0; p.yaw = yaw;
    p.speed = 0; p.dead = -1; p.sink = 0; p.flash = 0; p.flinch = 0; p.graze = 0; p.crouch = 0; p.jaw = 0; p.snort = 0;
    p.headYaw = 0; p.headPitch = 0; p.hp = 0; p.hr = 0; p.pitch = 0; p.roll = 0;
    b.mover.setEnabled(true);
    b.mover.place(x, y + 0.05, z);
    b.targetPos.x = x; b.targetPos.y = y + this.cfg.hitbox.offY; b.targetPos.z = z;
    this.onSpawn(b);
  }

  protected despawn(b: B): void {
    b.active = false;
    b.mover.setEnabled(false);
    b.mover.place(0, -500, 0);
    b.targetPos.y = -500;
    this.animator.hide(b.pose);
  }

  protected kill(b: B): void {
    b.pose.dead = 0;
    b.pose.deadSide = Math.random() < 0.5 ? 1 : -1;
    b.state = 'dead';
    b.speed = b.wantSpeed = 0;
    b.timer = 0;
    // Carcass is no longer solid or targetable.
    b.mover.setEnabled(false);
    b.targetPos.y = -500;
    this.onDeath(b);
    this.env.ctx.events.emit('creature:died', { kind: this.kind, position: { x: b.pose.x, y: b.pose.groundY + 0.4, z: b.pose.z } });
  }

  clear(): void {
    for (const b of this.beasts) if (b.active) this.despawn(b);
  }

  debugSpawn(x: number, z: number, opts: DebugSpawnOptions = {}): number {
    const b = this.freeBeast() ?? this.beasts[0];
    if (b.active) this.despawn(b);
    const pl = this.env.ctx.state.player.position;
    this.spawnBeast(b, x, z, opts.yaw ?? yawOf(pl.x - x, pl.z - z));
    b.puppet = opts.puppet ?? null;
    return b.id;
  }

  debugInfo(id: number): Record<string, unknown> | null {
    const b = this.beasts[id];
    if (!b) return null;
    return { active: b.active, state: b.state, hp: b.hp, x: b.pose.x, y: b.pose.groundY, z: b.pose.z, speed: b.speed, yaw: b.pose.yaw };
  }

  // ── helpers for AI ──────────────────────────────────────────────────────
  protected distToPlayer(b: B): number {
    const p = this.env.ctx.state.player.feet;
    return Math.hypot(b.pose.x - p.x, b.pose.z - p.z);
  }

  protected yawToPlayer(b: B): number {
    const p = this.env.ctx.state.player.feet;
    return yawOf(p.x - b.pose.x, p.z - b.pose.z);
  }

  /**
   * Can a bite/gore at `hitR` actually land? Horizontal range alone let animals hurt a
   * player standing on a wall above them or behind a rock.
   */
  protected canStrike(b: B, dist: number, hitR: number): boolean {
    if (dist >= hitR) return false;
    const { state, physics } = this.env.ctx;
    const feet = state.player.feet;
    if (Math.abs(feet.y - b.pose.groundY) > 1.3) return false;
    const ox = b.pose.x, oy = b.pose.groundY + 0.6, oz = b.pose.z;
    const dx = feet.x - ox, dy = feet.y + 0.9 - oy, dz = feet.z - oz;
    const len = Math.hypot(dx, dy, dz);
    if (len < 0.3) return true;
    strikeDir.x = dx / len; strikeDir.y = dy / len; strikeDir.z = dz / len;
    strikeFrom.x = ox; strikeFrom.y = oy; strikeFrom.z = oz;
    return !physics.raycast(strikeFrom, strikeDir, len, interactionGroups(Groups.CREATURE, Groups.TERRAIN | Groups.STATIC));
  }

  /** Is the ground `ahead` metres along `yaw` fine to walk on? */
  protected groundOk(b: B, yaw: number, ahead: number, jungleOnly: boolean): boolean {
    const x = b.pose.x + Math.sin(yaw) * ahead, z = b.pose.z + Math.cos(yaw) * ahead;
    if (!this.env.habitat.walkable(x, z, this.minNy, 1.0)) return false;
    if (jungleOnly) {
      const s = this.env.ctx.world.surfaceAt(x, z);
      if (s !== 'grass' && s !== 'dirt') return false;
    }
    return true;
  }

  /** Bend the wanted heading around water, cliffs and (when stuck) obstacles. */
  protected steer(b: B, jungleOnly: boolean): void {
    if (b.detour > 0) {
      b.wantYaw += b.detourSign * 1.3;
      return;
    }
    const ahead = 1.2 + b.speed * 0.45;
    if (this.groundOk(b, b.wantYaw, ahead, jungleOnly)) return;
    for (let i = 0; i < DETOURS.length; i++) {
      const a = DETOURS[i];
      if (this.groundOk(b, b.wantYaw + a, ahead, jungleOnly)) { b.wantYaw += a; return; }
    }
  }

  // ── frame loop ──────────────────────────────────────────────────────────
  update(dt: number): void {
    const { state } = this.env.ctx;
    if (state.paused) return;
    this.frame++;
    this.populate(dt);
    const pl = state.player.feet;
    this.animator.billboard.copy(this.env.ctx.camera.quaternion);
    for (const b of this.beasts) {
      if (!b.active) continue;
      const p = b.pose;
      b.mover.sync();
      const mp = b.mover.position;
      if (p.dead < 0) {
        p.x = mp.x; p.z = mp.z;
        p.groundY = Math.max(this.env.ctx.world.heightAt(mp.x, mp.z), mp.y - 0.05);
      }
      const dist = Math.hypot(p.x - pl.x, p.z - pl.z);
      b.attackCd = Math.max(0, b.attackCd - dt);
      if (p.dead >= 0) {
        p.dead += dt;
        b.timer += dt;
        if (b.timer > 14) p.sink += dt * 0.25;
        if (b.timer > 18) { this.despawn(b); continue; }
      } else {
        b.aiAccum += dt;
        if ((this.frame + b.id) % aiStride(dist) === 0) {
          const adt = b.aiAccum;
          b.aiAccum = 0;
          // Stuck detection: commanded speed but little progress.
          const moved = Math.hypot(p.x - b.lastX, p.z - b.lastZ);
          b.lastX = p.x; b.lastZ = p.z;
          if (b.speed > 0.8 && moved < b.speed * adt * 0.3) b.stuck += adt; else b.stuck = Math.max(0, b.stuck - adt);
          if (b.stuck > 0.5 && b.detour <= 0) { b.detour = 0.9; b.detourSign = Math.random() < 0.5 ? 1 : -1; b.stuck = 0; }
          b.detour = Math.max(0, b.detour - adt);
          // Detours only help locally; if it has been trying to move for 6 s and is still
          // within 2.5 m of where it started, it's wedged (reads as a frozen "statue").
          if (Math.hypot(p.x - b.anchorX, p.z - b.anchorZ) > 2.5) { b.anchorX = p.x; b.anchorZ = p.z; b.pinned = 0; }
          else if (b.wantSpeed > 1 && !b.puppet) b.pinned += adt;
          else b.pinned = Math.max(0, b.pinned - adt);
          if (b.pinned > 6) {
            b.pinned = 0;
            b.anchorX = p.x; b.anchorZ = p.z;
            if (this.onPinned(b, dist)) continue;
          }
          if (b.puppet) this.puppetThink(b); else this.think(b, adt, dist);
          // think() may despawn it (e.g. leaving at dawn). Animating it now would redraw
          // the pose into the cleared slots and leave an unhittable statue behind.
          if (!b.active) continue;
          // Somehow in the water (spawned or shoved there): wade straight back up the beach.
          if (!b.puppet && this.env.habitat.isWater(p.x, p.z) && this.uphillAt(p.x, p.z)) {
            b.wantYaw = yawOf(uphill.x, uphill.z);
            b.wantSpeed = Math.max(b.wantSpeed, 2.5);
            b.detour = 0;
          }
        }
        // Integrate heading and speed (movement happens in fixedUpdate).
        const turn = b.speed < 0.3 ? b.turnRate * 1.3 : b.turnRate;
        p.yaw = turnToward(p.yaw, b.wantYaw, turn * dt);
        // Slow down while turning hard so animals arc instead of sliding.
        const align = Math.max(0.25, Math.cos(Math.min(Math.PI / 2, Math.abs(angleDiff(p.yaw, b.wantYaw)))));
        b.speed += (b.wantSpeed * align - b.speed) * damp(b.accel, dt);
        p.speed = b.puppet ? b.wantSpeed : b.speed;
        b.targetPos.x = p.x; b.targetPos.y = p.groundY + this.cfg.hitbox.offY; b.targetPos.z = p.z;
      }
      if (dist < this.cfg.showDist) this.animator.animate(p, dt);
      else if (p.visible) this.animator.hide(p);
    }
    for (let i = 0; i < this.batchList.length; i++) this.batchList[i].commit();
  }

  protected puppetThink(b: B): void {
    const mode = b.puppet;
    b.wantSpeed = mode === 'walk' ? 1.3 : mode === 'run' ? 7.5 : 0;
    b.pose.graze = mode === 'perch' ? 1 : 0;
    b.wantYaw = b.pose.yaw;
  }

  fixedUpdate(dt: number): void {
    const w = this.env.ctx.world;
    for (const b of this.beasts) {
      if (!b.active || b.pose.dead >= 0 || b.puppet) continue;
      const yaw = b.pose.yaw;
      tmpDir.set(Math.sin(yaw), Math.cos(yaw)).multiplyScalar(b.speed * dt);
      const mp = b.mover.body.translation();
      this.keepDry(mp.x, mp.z, tmpDir.x, tmpDir.y);
      b.mover.move(step.x, step.z, dt, yaw, w.heightAt(mp.x, mp.z));
    }
  }

  /**
   * Hard shoreline: steering only looks one point ahead (and lunges/detours skip it), so the
   * step itself is vetoed if it would carry the body into the sea or lagoon. A blocked step
   * slides along the shore (its downhill part is dropped) or stops. Writes the result to `step`.
   */
  private keepDry(x: number, z: number, dx: number, dz: number): void {
    step.x = dx; step.z = dz;
    if (!this.stepWet(x, z, dx, dz)) return;
    if (this.uphillAt(x, z)) {
      const down = dx * uphill.x + dz * uphill.z;
      if (down < 0) {
        step.x = dx - down * uphill.x;
        step.z = dz - down * uphill.z;
        if (!this.stepWet(x, z, step.x, step.z)) return;
      }
    }
    step.x = step.z = 0;
  }

  /** Would stepping (dx, dz) from (x, z) put the front of the body in water? Climbing out is always allowed. */
  private stepWet(x: number, z: number, dx: number, dz: number): boolean {
    const len = Math.hypot(dx, dz);
    if (len < 1e-6) return false;
    const look = this.cfg.capsule.radius + SHORE_LOOK;
    const lx = x + dx + (dx / len) * look, lz = z + dz + (dz / len) * look;
    const habitat = this.env.habitat;
    if (!habitat.isWater(lx, lz)) return false;
    const w = this.env.ctx.world;
    return !(habitat.isWater(x, z) && w.heightAt(lx, lz) > w.heightAt(x, z));
  }

  /** Unit uphill direction at (x, z) into `uphill`; false on flat ground. */
  private uphillAt(x: number, z: number): boolean {
    const w = this.env.ctx.world;
    const gx = w.heightAt(x + 0.5, z) - w.heightAt(x - 0.5, z);
    const gz = w.heightAt(x, z + 0.5) - w.heightAt(x, z - 0.5);
    const g = Math.hypot(gx, gz);
    if (g < 1e-4) return false;
    uphill.x = gx / g; uphill.z = gz / g;
    return true;
  }

  dispose(): void {
    const { targets } = this.env.ctx;
    for (const b of this.beasts) {
      targets.unregister(b.mover.capsule);
      targets.unregister(b.mover.hitbox);
      b.mover.dispose();
    }
    for (const k of Object.keys(this.batches) as Array<keyof QuadBatches>) this.batches[k]?.dispose();
  }
}
