import * as THREE from 'three';
import type { ItemId } from '../gameplay/Items';
import { PartBatch, creatureMaterial } from './common/PartBatch';
import { cone, deform, ellipsoid, hash3, latheZ, limb, limbBetween, merge, paint, ramp } from './common/geo';
import { BeastSpecies, type Beast } from './common/Beasts';
import type { QuadSpec } from './common/Quadruped';
import { angleDiff, yawOf } from './common/rig';
import type { CreatureEnv } from './common/types';

const SPEC: QuadSpec = {
  hipY: 0.47,
  front: { x: 0.13, z: 0.3 },
  rear: { x: 0.12, z: -0.37 },
  upper: 0.24,
  lower: 0.26,
  neck: { y: 0.63, z: 0.57 },
  tail: { y: 0.6, z: -0.6 },
  tailLen: 0.16,
  stride: { walk: 0.75, trot: 1.1, gallop: 2.1 },
  trotAt: 1.9,
  gallopAt: 4.2,
  lift: 0.1,
  lieHalfWidth: 0.3,
};

const MAX_HP = 60;
const ATTACK_DAMAGE = 12;
const ALERT_R = 16;
const CHARGE_R = 7.5;
const HIT_R = 1.9;

type BoarState = 'graze' | 'wander' | 'snort' | 'alert' | 'charge' | 'recover' | 'flee' | 'dead' | 'idle';

interface Boar extends Beast {
  state: BoarState;
  wanderX: number;
  wanderZ: number;
  chaseTime: number;
  calm: number;
}

/** Stylised-realistic wild boar built from lathed/deformed primitives. */
function buildBoarBatches(pool: number): Record<string, PartBatch> {
  const fur = creatureMaterial({ roughness: 0.92 });
  const hoofMat = creatureMaterial({ roughness: 0.55 });
  const grizzle = ramp('#2e241d', '#76624f');
  const belly = new THREE.Color('#3a2e25');
  const ridge = new THREE.Color('#15100c');
  const furColor = (x: number, y: number, z: number, ny: number, base: number) => {
    // Grizzled coat: dark roots, pale tips in patches, darker underside and spine.
    const h = hash3(x * 70, y * 70, z * 70);
    const patch = hash3(Math.round(x * 12), Math.round(y * 12), Math.round(z * 12));
    const c = grizzle(base + (h - 0.5) * 0.35 + (patch - 0.5) * 0.25);
    if (ny < -0.2) c.lerp(belly, Math.min(1, -ny));
    return c;
  };

  // Body: deep chest and high shoulder hump tapering to smaller hindquarters,
  // shoulder/haunch bulges hiding the leg joints, bristly dorsal mane.
  const trunk = deform(latheZ([
    [-0.6, 0.03], [-0.56, 0.17], [-0.46, 0.25], [-0.3, 0.28], [-0.1, 0.29], [0.1, 0.31],
    [0.28, 0.33], [0.42, 0.31], [0.54, 0.26], [0.62, 0.17], [0.66, 0.04],
  ], 24), (p) => {
    p.x *= 0.8;
    const front = THREE.MathUtils.smoothstep(p.z, -0.35, 0.3);
    const r = Math.hypot(p.x, p.y) || 1;
    const up = Math.max(0, p.y / r);
    p.y *= p.y > 0 ? 1 + front * 0.3 * up : 0.86 + front * 0.12;
    // Mane bristles along the spine.
    const spine = Math.max(0, 1 - Math.abs(p.x) / 0.07) * up;
    p.y += spine * (0.012 + hash3(p.x * 80, p.y * 80, p.z * 80) * 0.03) * (0.3 + front);
  });
  const bulge = (x: number, y: number, z: number, rx: number, ry: number, rz: number) => ellipsoid(rx, ry, rz, 12, 10).translate(x, y, z);
  const body = merge([
    trunk,
    bulge(0.11, -0.06, 0.3, 0.11, 0.17, 0.14), bulge(-0.11, -0.06, 0.3, 0.11, 0.17, 0.14),
    bulge(0.11, -0.05, -0.36, 0.12, 0.18, 0.16), bulge(-0.11, -0.05, -0.36, 0.12, 0.18, 0.16),
  ]).translate(0, SPEC.hipY + 0.1, -0.02);
  paint(body, (x, y, z, _nx, ny) => {
    const c = furColor(x, y, z, ny, 0.45 + (y - SPEC.hipY) * 0.6);
    if (y > SPEC.hipY + 0.32 && Math.abs(x) < 0.07) c.lerp(ridge, 0.75);
    return c;
  });

  // Head (origin at neck joint): big wedge skull flowing into the shoulders, long snout
  // with a pink-grey disc, curled tusks, leaf-shaped ears, small eyes.
  const skull = deform(ellipsoid(0.17, 0.2, 0.25, 18, 14), (p) => {
    const fz = Math.max(0, p.z);
    if (p.y > 0) p.y *= 1 - fz * 1.1;
    p.x *= 1 - fz * 1.0;
    if (p.y < 0) p.y *= 0.85;
  }).translate(0, 0.0, 0.08);
  const snout = latheZ([[0.0, 0.11], [0.12, 0.09], [0.24, 0.074], [0.31, 0.07], [0.318, 0.0]], 14)
    .rotateX(0.3).translate(0, -0.03, 0.17);
  const disc = paint(new THREE.CylinderGeometry(0.07, 0.07, 0.02, 16).rotateX(Math.PI / 2 + 0.3).translate(0, -0.126, 0.475), '#8a6a60');
  const nostrils = paint(merge([
    ellipsoid(0.012, 0.017, 0.006, 6, 5).translate(0.026, -0.124, 0.487),
    ellipsoid(0.012, 0.017, 0.006, 6, 5).translate(-0.026, -0.124, 0.487),
  ]), '#1c1210');
  const tusk = (s: number) => {
    const g = deform(cone(0.016, 0.11, 6), (p) => { p.z -= p.y * p.y * 3; });
    g.rotateZ(-s * 0.45).rotateX(-0.35).translate(s * 0.07, -0.12, 0.35);
    return paint(g, '#efe4c8');
  };
  const ear = (s: number) => paint(deform(cone(0.065, 0.16, 7), (p) => { p.z *= 0.3; })
    .rotateX(-0.75).rotateZ(-s * 0.75).translate(s * 0.1, 0.15, 0.0), '#241b15');
  const eye = (s: number) => paint(ellipsoid(0.017, 0.018, 0.012, 8, 6).translate(s * 0.1, 0.07, 0.14), '#0a0706');
  const headFur = merge([skull, snout]);
  paint(headFur, (x, y, z, _nx, ny) => {
    const c = furColor(x, y, z, ny, 0.4);
    if (z > 0.32) c.lerp(new THREE.Color('#5e4a42'), Math.min(1, (z - 0.32) * 6));
    return c;
  });
  const head = merge([headFur, disc, nostrils, tusk(1), tusk(-1), ear(1), ear(-1), eye(1), eye(-1)]);

  // Legs: meaty upper leg, slim lower leg with dark hoof.
  const upper = paint(limb(0.085, 0.05, SPEC.upper, 8), (x, y, z, _nx, ny) => furColor(x, y, z, ny, 0.35 - y));
  const lower = merge([
    paint(limb(0.046, 0.032, SPEC.lower - 0.05, 7), (x, y, z) => grizzle(0.12 + hash3(x * 70, y * 70, z * 70) * 0.15)),
    paint(deform(new THREE.CylinderGeometry(0.03, 0.036, 0.05, 8).translate(0, SPEC.lower - 0.025, 0), (p) => { if (p.z > 0) p.z *= 1.3; }), '#17110e'),
  ]);

  // Tail: thin with a tuft, pointing back/down (-z).
  const tail = merge([
    paint(limbBetween(0, 0, 0, 0, -0.07, -SPEC.tailLen, 0.018, 0.01, 6), '#2e241d'),
    paint(ellipsoid(0.025, 0.04, 0.025, 6, 5).translate(0, -0.085, -SPEC.tailLen - 0.01), '#15100c'),
  ]);

  return {
    body: new PartBatch(body, fur, pool, { name: 'boar-body' }),
    head: new PartBatch(head, fur, pool, { name: 'boar-head' }),
    upper: new PartBatch(upper, fur, pool * 4, { name: 'boar-upper' }),
    lower: new PartBatch(lower, hoofMat, pool * 4, { name: 'boar-lower' }),
    tail: new PartBatch(tail, fur, pool, { name: 'boar-tail', shadow: false }),
  };
}

/**
 * Wild boars roam the jungle: graze and snort, notice the player (alert),
 * charge when crowded or hurt, gore (12 dmg + knockback), and flee when
 * badly wounded. Two raw_meat on death.
 */
export class Boars extends BeastSpecies<Boar> {
  private spawnTimer = 0;
  private respawnDelay = 0;

  constructor(env: CreatureEnv) {
    const pool = Math.max(2, Math.round(5 * env.density));
    super(env, {
      kind: 'boar', label: 'Wild Boar', maxHp: MAX_HP, pool, spec: SPEC,
      capsule: { radius: 0.32, halfHeight: 0.12 },
      hitbox: { x: 0.26, y: 0.3, z: 0.62, offY: 0.55, offZ: 0.05 },
      showDist: 140,
    });
    const b = buildBoarBatches(pool);
    this.setup({ body: b.body, head: b.head, upper: b.upper, lower: b.lower, tail: b.tail }, (base) =>
      Object.assign(base, { wanderX: 0, wanderZ: 0, chaseTime: 0, calm: 0 }) as Boar);
    for (const bb of this.beasts) { bb.turnRate = 3.2; bb.accel = 5; }
  }

  protected onSpawn(b: Boar): void {
    b.state = 'graze';
    b.timer = 2 + Math.random() * 4;
    b.pose.scale = 0.9 + Math.random() * 0.25;
    b.pose.graze = 1;
    b.calm = 0;
  }

  protected populate(dt: number): void {
    this.spawnTimer -= dt;
    this.respawnDelay = Math.max(0, this.respawnDelay - dt);
    if (this.spawnTimer > 0) return;
    this.spawnTimer = 1.2;
    const env = this.env;
    const pl = env.ctx.state.player.feet;
    for (const b of this.beasts) {
      if (b.active && !b.puppet && b.state !== 'charge' && Math.hypot(b.pose.x - pl.x, b.pose.z - pl.z) > 170) this.despawn(b);
    }
    const limit = Math.max(2, Math.round(4 * env.density));
    if (this.active() >= limit || this.respawnDelay > 0) return;
    const free = this.freeBeast();
    if (!free) return;
    const sites = env.habitat.sites.jungle;
    const i = sites.pick(pl.x, pl.z, 45, 130, env.habitat.rand, (x, z) => {
      const dx = x - pl.x, dz = z - pl.z;
      const d = Math.hypot(dx, dz);
      return d > 80 || (dx * env.viewDir.x + dz * env.viewDir.y) / d < 0.1;
    });
    if (i >= 0) this.spawnBeast(free, sites.xs[i], sites.zs[i], Math.random() * Math.PI * 2);
  }

  private alertOthers(b: Boar): void {
    if (b.alerted) return;
    b.alerted = true;
    this.env.ctx.events.emit('creature:alert', { kind: 'boar', position: { x: b.pose.x, y: b.pose.groundY + 0.6, z: b.pose.z } });
  }

  private snort(b: Boar, sound = 'snort'): void {
    b.pose.snort = 0.01;
    this.env.vocal('boar', sound, b.pose.x, b.pose.groundY + 0.6, b.pose.z);
  }

  protected think(b: Boar, dt: number, dist: number): void {
    const { state, events } = this.env.ctx;
    const pl = state.player;
    const p = b.pose;
    b.timer -= dt;
    const canSee = pl.alive && !pl.inWater;
    const toPlayer = this.yawToPlayer(b);
    p.headYaw = 0;
    p.headPitch = 0;
    switch (b.state) {
      case 'graze':
      case 'idle':
        b.wantSpeed = 0;
        p.graze = 1;
        if (Math.random() < dt * 0.25) this.snort(b);
        if (b.timer <= 0) this.pickWander(b);
        break;
      case 'wander': {
        p.graze = 0;
        const dx = b.wanderX - p.x, dz = b.wanderZ - p.z;
        b.wantYaw = yawOf(dx, dz);
        b.wantSpeed = 1.2;
        this.steer(b, true);
        if (Math.hypot(dx, dz) < 1.5 || b.timer <= 0) { b.state = 'graze'; b.timer = 3 + Math.random() * 6; }
        break;
      }
      case 'snort':
        break;
      case 'alert':
        // Stand square to the player, snorting and pawing.
        b.wantSpeed = 0;
        p.graze = 0;
        b.wantYaw = toPlayer;
        p.headYaw = Math.max(-0.6, Math.min(0.6, angleDiff(p.yaw, toPlayer)));
        if (Math.random() < dt * 1.2) this.snort(b);
        if (!canSee || dist > ALERT_R + 6) { b.state = 'wander'; b.alerted = false; this.pickWander(b); break; }
        if (dist < CHARGE_R || b.timer <= 0 && dist < ALERT_R - 3) this.startCharge(b);
        else if (b.timer <= 0) { b.state = 'graze'; b.timer = 2; b.alerted = false; }
        break;
      case 'charge': {
        p.graze = 0;
        b.chaseTime += dt;
        // Lead the target slightly; limited turn rate lets a nimble player sidestep.
        const lead = Math.min(0.5, dist / 12);
        const tx = pl.feet.x + pl.velocity.x * lead, tz = pl.feet.z + pl.velocity.z * lead;
        b.wantYaw = yawOf(tx - p.x, tz - p.z);
        b.wantSpeed = 7.4;
        p.headPitch = -0.25; // head down, tusks forward
        this.steer(b, false);
        if (b.attackCd <= 0 && pl.alive && this.canStrike(b, dist, HIT_R)) {
          // Gore!
          const fx = Math.sin(p.yaw), fz = Math.cos(p.yaw);
          events.emit('player:hurt', { amount: ATTACK_DAMAGE, source: 'boar' });
          events.emit('creature:attack', { kind: 'boar', position: { x: p.x + fx * 0.8, y: p.groundY + 0.5, z: p.z + fz * 0.8 } });
          events.emit('player:knockback', { x: fx * 7, y: 3, z: fz * 7 });
          this.snort(b, 'squeal');
          b.attackCd = 3;
          b.state = 'recover';
          b.timer = 1.8 + Math.random() * 0.8;
          p.snort = 0.01;
        } else if (!canSee || dist > 32 || b.chaseTime > 14) {
          b.state = 'wander';
          b.alerted = false;
          b.calm = 6;
          this.pickWander(b);
        }
        break;
      }
      case 'recover': {
        // Trot past / away, then wheel around for another pass.
        b.wantSpeed = 3.2;
        b.wantYaw = toPlayer + Math.PI * 0.85;
        this.steer(b, false);
        if (b.timer <= 0) { b.state = dist > 26 ? 'wander' : 'charge'; b.chaseTime = 0; if (b.state === 'wander') this.pickWander(b); }
        break;
      }
      case 'flee':
        p.graze = 0;
        b.wantYaw = toPlayer + Math.PI;
        b.wantSpeed = 6.5;
        this.steer(b, false);
        if (b.timer <= 0 && dist > 25) { b.state = 'wander'; b.alerted = false; b.calm = 10; this.pickWander(b); }
        break;
      case 'dead':
        break;
    }
    b.calm = Math.max(0, b.calm - dt);
    // Noticing the player (not while calm-down cooldown after a chase).
    if ((b.state === 'graze' || b.state === 'wander' || b.state === 'idle') && canSee && b.calm <= 0) {
      const r = pl.sprinting ? ALERT_R + 4 : ALERT_R;
      if (dist < r) {
        b.state = 'alert';
        b.timer = 2.2 + Math.random() * 1.2;
        this.alertOthers(b);
        this.snort(b);
      }
    }
  }

  private pickWander(b: Boar): void {
    const a = Math.random() * Math.PI * 2;
    const r = 6 + Math.random() * 14;
    let x = b.pose.x + Math.cos(a) * r, z = b.pose.z + Math.sin(a) * r;
    // Stay near home.
    if (Math.hypot(x - b.homeX, z - b.homeZ) > 30) { x = b.homeX + Math.cos(a) * 8; z = b.homeZ + Math.sin(a) * 8; }
    b.wanderX = x; b.wanderZ = z;
    b.state = 'wander';
    b.timer = 12;
  }

  private startCharge(b: Boar): void {
    b.state = 'charge';
    b.chaseTime = 0;
    this.alertOthers(b);
    this.snort(b, 'squeal');
  }

  protected onHurt(b: Boar, _damage: number, _tool: ItemId | null): void {
    if (b.hp < MAX_HP * 0.25) {
      b.state = 'flee';
      b.timer = 6;
      this.snort(b, 'squeal');
    } else if (b.state !== 'charge') {
      this.startCharge(b);
    }
  }

  protected onDeath(b: Boar): void {
    const { events } = this.env.ctx;
    events.emit('inventory:add', { item: 'raw_meat', count: 2 });
    this.env.vocal('boar', 'death', b.pose.x, b.pose.groundY + 0.5, b.pose.z);
    this.respawnDelay = 45;
  }
}
