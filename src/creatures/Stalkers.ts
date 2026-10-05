import * as THREE from 'three';
import type { ItemId } from '../gameplay/Items';
import { PartBatch, creatureMaterial } from './common/PartBatch';
import { cone, deform, ellipsoid, hash3, latheZ, limb, limbBetween, merge, paint, ramp } from './common/geo';
import { BeastSpecies, type Beast } from './common/Beasts';
import type { QuadSpec } from './common/Quadruped';
import { angleDiff, yawOf } from './common/rig';
import type { CreatureEnv } from './common/types';

const SPEC: QuadSpec = {
  hipY: 0.58,
  front: { x: 0.085, z: 0.3 },
  rear: { x: 0.085, z: -0.33 },
  upper: 0.27,
  lower: 0.32,
  neck: { y: 0.7, z: 0.44 },
  tail: { y: 0.66, z: -0.44 },
  tailLen: 0.24,
  jaw: { y: 0.015, z: 0.12 },
  eye: { x: 0.043, y: 0.062, z: 0.17 },
  stride: { walk: 0.95, trot: 1.5, gallop: 2.7 },
  trotAt: 2.4,
  gallopAt: 5.2,
  lift: 0.13,
  lieHalfWidth: 0.19,
  frontPole: -1,
  glowSize: 0.14,
  footZ: { front: -0.07, rear: -0.04 },
  crouchDepth: { drop: 0.16, pitch: 0.09 },
};

const MAX_HP = 45;
const DAMAGE = 15;
const FIRE_R = 12;
const TORCH_R = 10;
const HIT_R = 1.8;
/** Height above sea level the stalk point must clear, so they wait a little up the beach. */
const SHORE_MARGIN = 1.0;

type StalkerState = 'approach' | 'stalk' | 'lunge' | 'retreat' | 'flee' | 'leave' | 'dead' | 'idle';

interface Stalker extends Beast {
  state: StalkerState;
  orbit: number;
  orbitDir: number;
  radius: number;
  lungeIn: number;
  watched: number;
  fleeFromX: number;
  fleeFromZ: number;
  howl: number;
}

/** Soft radial falloff for the eye halos. */
function glowTexture(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.18, 'rgba(255,255,255,0.55)');
  grad.addColorStop(0.5, 'rgba(255,255,255,0.12)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function buildStalkerBatches(pool: number): Record<string, PartBatch> {
  const fur = creatureMaterial({ roughness: 0.7, metalness: 0.05 });
  const coat = ramp('#121419', '#464c5a');
  const furColor = (x: number, y: number, z: number, ny: number, base: number) => {
    const h = hash3(x * 90, y * 90, z * 90);
    const c = coat(base + (h - 0.5) * 0.2);
    if (ny < -0.3) c.lerp(new THREE.Color('#262a33'), 0.5);
    return c;
  };

  // Lean body: deep chest, tucked waist, narrow hips; hackles raised on the shoulders.
  const trunk = deform(latheZ([
    [-0.47, 0.02], [-0.44, 0.1], [-0.35, 0.14], [-0.22, 0.13], [-0.05, 0.135], [0.12, 0.17],
    [0.26, 0.19], [0.38, 0.17], [0.47, 0.12], [0.53, 0.06], [0.55, 0.02],
  ], 20), (p) => {
    p.x *= 0.7;
    if (p.y < 0) p.y *= p.z > 0.05 ? 1.3 : 0.8 + Math.max(0, p.z + 0.2) * 0.8;
    const r = Math.hypot(p.x, p.y) || 1;
    const up = Math.max(0, p.y / r);
    const spine = Math.max(0, 1 - Math.abs(p.x) / 0.05) * up;
    // Raised hackles: a ragged crest of fur from the neck over the shoulders.
    const crest = Math.max(0, 1 - Math.abs(p.z - 0.22) / 0.3);
    p.y += spine * crest * (0.03 + hash3(p.x * 140, p.y * 140, p.z * 140) * 0.07);
  });
  const neck = deform(limbBetween(0, 0.02, 0.4, 0, 0.11, 0.52, 0.085, 0.06, 10), (p) => {
    // Hackles continue up the back of the neck.
    if (p.y > 0.06 && Math.abs(p.x) < 0.035) p.y += 0.012 + hash3(p.x * 140, p.y * 140, p.z * 140) * 0.035;
  });
  const body = merge([trunk, neck,
    ellipsoid(0.075, 0.13, 0.11, 10, 8).translate(0.07, -0.03, 0.28), ellipsoid(0.075, 0.13, 0.11, 10, 8).translate(-0.07, -0.03, 0.28),
    ellipsoid(0.07, 0.12, 0.12, 10, 8).translate(0.065, -0.01, -0.33), ellipsoid(0.07, 0.12, 0.12, 10, 8).translate(-0.065, -0.01, -0.33),
  ]).translate(0, SPEC.hipY + 0.08, 0);
  paint(body, (x, y, z, _nx, ny) => {
    // Faint flank stripes and a darker saddle give form in low light.
    const stripe = Math.abs(x) > 0.05 && z < 0.2 && z > -0.35 ? Math.max(0, Math.sin(z * 38)) * 0.12 : 0;
    const c = furColor(x, y, z, ny, 0.35 + stripe - (Math.abs(x) < 0.05 && ny > 0.5 ? 0.25 : 0));
    return c;
  });

  // Head (origin at neck joint): narrow skull, long muzzle, tall ears, fangs.
  const skull = deform(ellipsoid(0.075, 0.075, 0.1, 14, 10), (p) => { if (p.y > 0 && p.z > 0) p.y *= 1 - p.z * 2.5; })
    .translate(0, 0.05, 0.08);
  const muzzle = latheZ([[0.0, 0.056], [0.07, 0.046], [0.13, 0.034], [0.165, 0.026], [0.175, 0.0]], 10)
    .scale(1, 0.85, 1).rotateX(0.12).translate(0, 0.03, 0.13);
  const nose = paint(ellipsoid(0.019, 0.015, 0.014, 8, 6).translate(0, 0.014, 0.302), '#050506');
  const ear = (s: number) => paint(deform(cone(0.048, 0.13, 7), (p) => { p.z *= 0.5; })
    .rotateX(-0.25).rotateZ(-s * 0.3).translate(s * 0.045, 0.1, 0.05), (_x, y) => coat(0.05 + y * 1.5));
  const fang = (s: number) => paint(cone(0.006, 0.03, 5).rotateX(Math.PI).translate(s * 0.02, 0.004, 0.275), '#e9e2d0');
  const socket = (s: number) => paint(ellipsoid(0.02, 0.014, 0.012, 8, 6).translate(s * 0.043, 0.062, 0.162), '#020203');
  const headFur = merge([skull, muzzle]);
  paint(headFur, (x, y, z, _nx, ny) => furColor(x, y, z, ny, 0.28));
  const head = merge([headFur, nose, ear(1), ear(-1), fang(1), fang(-1), socket(1), socket(-1)]);

  // Lower jaw with a dark red mouth and lower fangs (origin at hinge).
  const jaw = merge([
    paint(deform(latheZ([[0, 0.035], [0.1, 0.028], [0.17, 0.016], [0.18, 0]], 8).scale(1, 0.5, 1), (p) => { if (p.y > 0) p.y *= 0.3; }), (_x, y) => (y > 0.004 ? new THREE.Color('#4a0d0f') : coat(0.25))),
    paint(cone(0.005, 0.022, 5).translate(0.016, 0.004, 0.155), '#e9e2d0'),
    paint(cone(0.005, 0.022, 5).translate(-0.016, 0.004, 0.155), '#e9e2d0'),
  ]).translate(0, -0.035, 0.01);

  // Long thin legs with dark paws.
  const upper = paint(limb(0.055, 0.032, SPEC.upper, 8), (x, y, z, _nx, ny) => furColor(x, y, z, ny, 0.3 - y * 0.6));
  const lower = merge([
    paint(limb(0.03, 0.022, SPEC.lower - 0.03, 7), (x, y, z) => coat(0.12 + hash3(x * 90, y * 90, z * 90) * 0.1)),
    paint(ellipsoid(0.028, 0.02, 0.04, 8, 6).translate(0, SPEC.lower - 0.012, 0.018), '#07080a'),
  ]);

  // Bushy tail in two pieces.
  const tail = paint(limbBetween(0, 0, 0, 0, -SPEC.tailLen * 0.2, -SPEC.tailLen, 0.035, 0.045, 8), (x, y, z) => coat(0.3 + hash3(x * 90, y * 90, z * 90) * 0.15));
  const tail2 = paint(deform(ellipsoid(0.05, 0.05, 0.15, 10, 8), (p) => { p.x *= 1 - Math.max(0, -p.z) * 3; p.y *= 1 - Math.max(0, -p.z) * 3; })
    .translate(0, -0.02, -0.12), (x, y, z) => coat(0.2 + hash3(x * 90, y * 90, z * 90) * 0.15 - Math.max(0, -z - 0.15) * 1.5));

  // Glowing eyes: emissive so bloom picks them up.
  const eyeMat = new THREE.MeshStandardMaterial({ color: '#000000', emissive: new THREE.Color('#ffb02e'), emissiveIntensity: 6, roughness: 0.3 });
  const eye = ellipsoid(0.016, 0.011, 0.009, 10, 8);
  const glowMat = new THREE.MeshBasicMaterial({
    map: glowTexture(), color: new THREE.Color('#ffae3a'), transparent: true, depthWrite: false,
    blending: THREE.AdditiveBlending, toneMapped: false, fog: false,
  });

  return {
    body: new PartBatch(body, fur, pool, { name: 'stalker-body' }),
    head: new PartBatch(head, fur, pool, { name: 'stalker-head' }),
    jaw: new PartBatch(jaw, fur, pool, { name: 'stalker-jaw', shadow: false }),
    upper: new PartBatch(upper, fur, pool * 4, { name: 'stalker-upper' }),
    lower: new PartBatch(lower, fur, pool * 4, { name: 'stalker-lower' }),
    tail: new PartBatch(tail, fur, pool, { name: 'stalker-tail' }),
    tail2: new PartBatch(tail2, fur, pool, { name: 'stalker-tail2' }),
    eye: new PartBatch(eye, eyeMat, pool * 2, { name: 'stalker-eye', shadow: false }),
    glow: new PartBatch(new THREE.PlaneGeometry(1, 1), glowMat, pool * 2, { name: 'stalker-eye-glow', shadow: false }),
  };
}

/**
 * Night Stalkers: 2–4 dark, glowing-eyed predators that emerge from the jungle
 * edge at night, circle the player, and lunge when unwatched. They keep 12 m
 * away from campfires, bolt from a lit torch within 10 m, never enter the
 * water (they pace the shore while the player swims), and slink back into
 * the jungle at dawn.
 */
export class Stalkers extends BeastSpecies<Stalker> {
  private quota = 0;
  private spawned = 0;
  private spawnTimer = 3;
  private wasNight = false;
  /** Recent spots where a stalker got wedged; don't spawn near them again. */
  private readonly badSpots: Array<{ x: number; z: number }> = [];

  constructor(env: CreatureEnv) {
    super(env, {
      kind: 'stalker', label: 'Night Stalker', maxHp: MAX_HP, pool: 4, spec: SPEC,
      capsule: { radius: 0.26, halfHeight: 0.15 },
      hitbox: { x: 0.18, y: 0.28, z: 0.58, offY: 0.62, offZ: 0.08 },
      showDist: 110,
      maxSlopeDeg: 50,
    });
    const b = buildStalkerBatches(4);
    this.setup({ body: b.body, head: b.head, jaw: b.jaw, upper: b.upper, lower: b.lower, tail: b.tail, tail2: b.tail2, eye: b.eye, glow: b.glow }, (base) =>
      Object.assign(base, { orbit: 0, orbitDir: 1, radius: 11, lungeIn: 6, watched: 0, fleeFromX: 0, fleeFromZ: 0, howl: 8 }) as Stalker);
    for (const s of this.beasts) { s.turnRate = 4.2; s.accel = 6; }
  }

  private isNight(): boolean {
    return this.env.ctx.state.time.phase === 'night';
  }

  protected onSpawn(s: Stalker): void {
    s.state = 'approach';
    s.pose.scale = 0.95 + Math.random() * 0.15;
    s.pose.tailWag = 0.35;
    s.orbitDir = Math.random() < 0.5 ? 1 : -1;
    s.radius = 10 + Math.random() * 3;
    s.lungeIn = 5 + Math.random() * 5;
    s.watched = 0;
    s.howl = 4 + Math.random() * 10;
  }

  protected puppetThink(s: Stalker): void {
    super.puppetThink(s);
    s.pose.crouch = s.puppet === 'idle' ? 0.6 : 0;
    s.pose.jaw = s.puppet === 'run' ? 0.8 : 0;
    s.pose.graze = 0;
    s.pose.headPitch = s.puppet === 'idle' ? -0.25 : 0;
    if (s.puppet === 'run') s.wantSpeed = 9;
  }

  protected populate(dt: number): void {
    const env = this.env;
    const night = this.isNight();
    if (night && !this.wasNight) {
      // New night: decide how many hunt tonight.
      this.quota = Math.min(4, Math.max(2, Math.round((2 + Math.floor(Math.random() * 3)) * env.density)));
      this.spawned = 0;
      this.spawnTimer = 4;
    }
    if (!night && this.wasNight) {
      for (const s of this.beasts) if (s.active && s.state !== 'dead' && !s.puppet) { s.state = 'leave'; s.timer = 25; }
    }
    this.wasNight = night;
    const pl = env.ctx.state.player.feet;
    for (const s of this.beasts) {
      if (s.active && !s.puppet && s.state !== 'dead' && Math.hypot(s.pose.x - pl.x, s.pose.z - pl.z) > 130) {
        this.despawn(s);
        if (night) this.spawned = Math.max(0, this.spawned - 1); // it'll come back
      }
    }
    if (!night || !env.ctx.state.player.alive) return;
    this.spawnTimer -= dt;
    if (this.spawnTimer > 0 || this.spawned >= this.quota) return;
    this.spawnTimer = 5 + Math.random() * 6;
    const free = this.freeBeast();
    if (!free) return;
    const fires = env.ctx.state.campfires;
    const sites = env.habitat.sites.edge.size > 0 ? env.habitat.sites.edge : env.habitat.sites.jungle;
    const i = sites.pick(pl.x, pl.z, 35, 70, env.habitat.rand, (x, z) => {
      if (env.habitat.distToNearestCampfire(x, z, fires) < FIRE_R + 6) return false;
      for (const b of this.badSpots) if (Math.hypot(x - b.x, z - b.z) < 25) return false;
      const dx = x - pl.x, dz = z - pl.z;
      return (dx * env.viewDir.x + dz * env.viewDir.y) / Math.hypot(dx, dz) < 0.3;
    });
    if (i < 0) return;
    this.spawnBeast(free, sites.xs[i], sites.zs[i], yawOf(pl.x - sites.xs[i], pl.z - sites.zs[i]));
    this.spawned++;
  }

  /** Distance to the nearest lit campfire (Infinity when there are none). */
  private nearFire(x: number, z: number): number {
    return this.env.habitat.distToNearestCampfire(x, z, this.env.ctx.state.campfires);
  }

  private spot(s: Stalker): void {
    if (s.alerted) return;
    s.alerted = true;
    this.env.ctx.events.emit('creature:alert', { kind: 'stalker', position: { x: s.pose.x, y: s.pose.groundY + 0.7, z: s.pose.z } });
  }

  private startFlee(s: Stalker, fromX: number, fromZ: number, time: number): void {
    s.state = 'flee';
    s.fleeFromX = fromX;
    s.fleeFromZ = fromZ;
    s.timer = time;
  }

  protected think(s: Stalker, dt: number, dist: number): void {
    const { state, events } = this.env.ctx;
    const pl = state.player;
    const p = s.pose;
    s.timer -= dt;
    const toPlayer = this.yawToPlayer(s);
    p.jaw = Math.max(0, p.jaw - dt * 2);
    p.headPitch = 0;
    p.headYaw = 0;

    if (s.state !== 'leave' && s.state !== 'dead' && !this.isNight()) { s.state = 'leave'; s.timer = 25; }

    // Hard constraints first: fire and torchlight.
    if (s.state !== 'leave' && s.state !== 'dead') {
      const fireD = this.nearFire(p.x, p.z);
      if (fireD < FIRE_R && s.state !== 'flee') {
        const f = this.closestFire(p.x, p.z);
        this.startFlee(s, f.x, f.z, 2.5);
      } else if (pl.torchLit && dist < TORCH_R && s.state !== 'flee') {
        this.spot(s);
        this.startFlee(s, pl.feet.x, pl.feet.z, 2 + Math.random());
        this.env.vocal('stalker', 'whine', p.x, p.groundY + 0.6, p.z);
      }
    }

    switch (s.state) {
      case 'approach':
        // Slink in from the treeline.
        p.crouch = 0.3;
        s.wantYaw = toPlayer;
        s.wantSpeed = dist > 40 ? 4 : 2.6;
        this.steer(s, false);
        // A swimmer can't be circled: gather on the shore early instead of piling into the surf.
        if (pl.alive && (dist < 24 || (pl.inWater && dist < 60))) {
          this.spot(s);
          s.state = 'stalk';
          s.orbit = Math.atan2(p.x - pl.feet.x, p.z - pl.feet.z);
          s.lungeIn = 4 + Math.random() * 5;
        }
        break;
      case 'stalk': {
        if (!pl.alive) { s.state = 'leave'; s.timer = 20; break; }
        p.crouch = 0.75;
        p.headPitch = -0.2;
        const minR = pl.torchLit ? TORCH_R + 4 : 6.5;
        s.radius = Math.max(minR, s.radius - dt * 0.35);
        s.orbit += s.orbitDir * dt * (2.3 / s.radius);
        let tx = pl.feet.x + Math.sin(s.orbit) * s.radius;
        let tz = pl.feet.z + Math.cos(s.orbit) * s.radius;
        // Keep the orbit point outside every campfire's light.
        const f = this.closestFire(tx, tz);
        const fd = Math.hypot(tx - f.x, tz - f.z);
        if (fd < FIRE_R + 1.5) {
          const k = (FIRE_R + 1.5) / Math.max(fd, 0.01);
          tx = f.x + (tx - f.x) * k; tz = f.z + (tz - f.z) * k;
        }
        // Orbit point out at sea (player swimming or on the waterline): pace the shore
        // at the last dry spot towards it, or hold and watch when there is none.
        let shore = false, hold = false;
        if (this.env.habitat.isWater(tx, tz, SHORE_MARGIN)) {
          shore = true;
          if (this.shoreToward(p.x, p.z, tx, tz)) { tx = this.shore.x; tz = this.shore.z; } else hold = true;
        }
        // Head towards the orbit point, eyes locked on the player.
        const dx = tx - p.x, dz = tz - p.z;
        const off = Math.hypot(dx, dz);
        p.headYaw = Math.max(-1, Math.min(1, angleDiff(p.yaw, toPlayer)));
        if (hold || (shore && off < 0.6)) {
          s.wantYaw = toPlayer;
          s.wantSpeed = 0;
        } else {
          s.wantYaw = off > 0.6 ? yawOf(dx, dz) : toPlayer + s.orbitDir * Math.PI / 2;
          s.wantSpeed = Math.min(3.2, 1.3 + off * 0.6);
          this.steer(s, false);
        }
        // Being watched makes them hesitate; turning your back invites a lunge.
        const vx = this.env.viewDir.x, vz = this.env.viewDir.y;
        const facing = ((p.x - pl.feet.x) * vx + (p.z - pl.feet.z) * vz) / Math.max(dist, 0.01);
        s.watched = facing > 0.75 ? s.watched + dt : Math.max(0, s.watched - dt * 0.5);
        s.lungeIn -= dt * (facing > 0.75 ? 0.35 : 1);
        s.howl -= dt;
        if (s.howl <= 0) { s.howl = 10 + Math.random() * 14; this.env.vocal('stalker', 'growl', p.x, p.groundY + 0.6, p.z); }
        const safeByFire = this.nearFire(pl.feet.x, pl.feet.z) < FIRE_R;
        if (s.lungeIn <= 0 && !pl.torchLit && !pl.inWater && !safeByFire && dist < 16 && this.othersNotLunging(s)) {
          s.state = 'lunge';
          s.timer = 2.8;
          p.jaw = 1;
          this.env.vocal('stalker', 'snarl', p.x, p.groundY + 0.6, p.z);
        } else if (s.lungeIn <= 0) s.lungeIn = 1.5;
        break;
      }
      case 'lunge': {
        p.crouch = 0;
        p.jaw = 1;
        p.headPitch = 0.1;
        const lead = Math.min(0.35, dist / 20);
        s.wantYaw = yawOf(pl.feet.x + pl.velocity.x * lead - p.x, pl.feet.z + pl.velocity.z * lead - p.z);
        s.wantSpeed = 9.5;
        if (s.attackCd <= 0 && pl.alive && this.canStrike(s, dist, HIT_R)) {
          const fx = Math.sin(p.yaw), fz = Math.cos(p.yaw);
          events.emit('player:hurt', { amount: DAMAGE, source: 'stalker' });
          events.emit('creature:attack', { kind: 'stalker', position: { x: p.x + fx * 0.7, y: p.groundY + 0.8, z: p.z + fz * 0.7 } });
          events.emit('player:knockback', { x: fx * 3.5, y: 0, z: fz * 3.5 });
          s.attackCd = 2;
          s.state = 'retreat';
          s.timer = 1.4;
        } else if (s.timer <= 0 || !pl.alive || pl.inWater || this.nearFire(pl.feet.x, pl.feet.z) < FIRE_R) {
          s.state = 'retreat';
          s.timer = 1.2;
        }
        break;
      }
      case 'retreat':
        p.crouch = 0.2;
        s.wantYaw = toPlayer + Math.PI + s.orbitDir * 0.5;
        s.wantSpeed = 7;
        this.steer(s, false);
        if (s.timer <= 0) {
          s.state = 'stalk';
          s.radius = 11 + Math.random() * 3;
          s.orbit = Math.atan2(p.x - pl.feet.x, p.z - pl.feet.z);
          s.orbitDir = Math.random() < 0.5 ? 1 : -1;
          s.lungeIn = 5 + Math.random() * 6;
        }
        break;
      case 'flee': {
        p.crouch = 0.1;
        p.tailWag = 0.1;
        s.wantYaw = yawOf(p.x - s.fleeFromX, p.z - s.fleeFromZ);
        s.wantSpeed = 8;
        this.steer(s, false);
        const clear = Math.hypot(p.x - s.fleeFromX, p.z - s.fleeFromZ) > (pl.torchLit ? TORCH_R + 6 : FIRE_R + 3);
        if (s.timer <= 0 && clear) {
          if (s.hp < MAX_HP * 0.3) { s.state = 'leave'; s.timer = 20; break; }
          s.state = 'stalk';
          s.radius = Math.max(s.radius, pl.torchLit ? TORCH_R + 4 : 11);
          s.orbit = Math.atan2(p.x - pl.feet.x, p.z - pl.feet.z);
          s.lungeIn = 4 + Math.random() * 5;
          p.tailWag = 0.35;
        }
        break;
      }
      case 'leave':
        // Slip away from the player (into the jungle); despawn out of sight.
        p.crouch = 0;
        s.wantYaw = toPlayer + Math.PI;
        s.wantSpeed = 6;
        this.steer(s, false);
        if (dist > 55 || s.timer <= 0) this.despawn(s);
        break;
      case 'dead':
      case 'idle':
        break;
    }
  }

  private readonly fire = { x: 1e9, z: 1e9 };
  private readonly shore = { x: 0, z: 0 };

  /**
   * Last dry spot (to within half a metre) on the straight line from (x, z) towards
   * the wet point (tx, tz), written to `this.shore`. False when (x, z) itself is wet.
   */
  private shoreToward(x: number, z: number, tx: number, tz: number): boolean {
    const habitat = this.env.habitat;
    if (habitat.isWater(x, z, SHORE_MARGIN)) return false;
    // March out to the first water crossing (a sandbar beyond it is unreachable),
    // then bisect that interval: `lo` stays dry, `hi` stays wet.
    const len = Math.hypot(tx - x, tz - z);
    const dk = Math.min(1, 2 / Math.max(len, 0.01));
    let lo = 0, hi = 1;
    for (let k = dk; k < 1; k += dk) {
      if (habitat.isWater(x + (tx - x) * k, z + (tz - z) * k, SHORE_MARGIN)) { hi = k; break; }
      lo = k;
    }
    while ((hi - lo) * len > 0.5) {
      const k = (lo + hi) * 0.5;
      if (habitat.isWater(x + (tx - x) * k, z + (tz - z) * k, SHORE_MARGIN)) hi = k; else lo = k;
    }
    this.shore.x = x + (tx - x) * lo;
    this.shore.z = z + (tz - z) * lo;
    return true;
  }

  /** Closest lit campfire (far away sentinel when there are none). Returns a shared scratch object. */
  private closestFire(x: number, z: number): { x: number; z: number } {
    const fires = this.env.ctx.state.campfires;
    this.fire.x = this.fire.z = 1e9;
    let bd = Infinity;
    for (let i = 0; i < fires.length; i++) {
      const d = Math.hypot(fires[i].x - x, fires[i].z - z);
      if (d < bd) { bd = d; this.fire.x = fires[i].x; this.fire.z = fires[i].z; }
    }
    return this.fire;
  }

  private othersNotLunging(me: Stalker): boolean {
    for (const s of this.beasts) if (s !== me && s.active && s.state === 'lunge') return false;
    return true;
  }

  protected onPinned(s: Stalker, dist: number): boolean {
    const gone = super.onPinned(s, dist);
    if (gone) {
      this.badSpots.push({ x: s.homeX, z: s.homeZ });
      if (this.badSpots.length > 6) this.badSpots.shift();
    }
    if (gone && this.isNight() && s.state !== 'leave') this.spawned = Math.max(0, this.spawned - 1); // another will come
    return gone;
  }

  protected onHurt(s: Stalker, _damage: number, _tool: ItemId | null): void {
    const pl = this.env.ctx.state.player.feet;
    this.env.vocal('stalker', 'yelp', s.pose.x, s.pose.groundY + 0.6, s.pose.z);
    this.spot(s);
    this.startFlee(s, pl.x, pl.z, s.hp < MAX_HP * 0.3 ? 4 : 1.2);
  }

  protected onDeath(s: Stalker): void {
    this.env.vocal('stalker', 'death', s.pose.x, s.pose.groundY + 0.5, s.pose.z);
  }
}
