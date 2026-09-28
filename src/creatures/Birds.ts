import * as THREE from 'three';
import type { DayPhase } from '../core/Events';
import { PartBatch, creatureMaterial } from './common/PartBatch';
import { cone, deform, ellipsoid, flatShape, latheZ, limbBetween, merge, paint } from './common/geo';
import { angleDiff, damp, localMatrix, rootMatrix } from './common/rig';
import type { CreatureEnv, DebugSpawnOptions, Species } from './common/types';
import type { Biome } from './common/Habitat';

/** Per-kind tuning. Wing spans are per segment, from shoulder / elbow. */
interface BirdConfig {
  kind: 'gull' | 'jungle_bird' | 'bat';
  groups: number;
  perGroup: number;
  biome: Biome;
  /** Ring around the player where groups appear. */
  spawnR: [number, number];
  when: (phase: DayPhase) => boolean;
  cruise: number;
  /** Height above ground / sea while flying. */
  height: [number, number];
  flapFreq: number;
  flapAmp: number;
  /** Steering responsiveness (higher = twitchier). */
  agility: number;
  shoulder: { x: number; y: number; z: number };
  innerSpan: number;
  sound: string;
  scale: [number, number];
}

const GULL: BirdConfig = {
  kind: 'gull', groups: 3, perGroup: 6, biome: 'beach', spawnR: [25, 110],
  when: (p) => p !== 'night', cruise: 7, height: [9, 22], flapFreq: 2.6, flapAmp: 0.55, agility: 1.1,
  shoulder: { x: 0.05, y: 0.035, z: 0.05 }, innerSpan: 0.3, sound: 'caw', scale: [0.9, 1.1],
};
const JUNGLE: BirdConfig = {
  kind: 'jungle_bird', groups: 3, perGroup: 3, biome: 'jungle', spawnR: [20, 90],
  when: (p) => p === 'day' || p === 'dawn', cruise: 6.5, height: [7, 15], flapFreq: 7, flapAmp: 0.8, agility: 1.8,
  shoulder: { x: 0.04, y: 0.03, z: 0.05 }, innerSpan: 0.17, sound: 'chirp', scale: [0.9, 1.15],
};
const BAT: BirdConfig = {
  kind: 'bat', groups: 3, perGroup: 5, biome: 'edge', spawnR: [14, 45],
  when: (p) => p === 'night' || p === 'dusk', cruise: 5.5, height: [3, 10], flapFreq: 9, flapAmp: 1.0, agility: 4,
  shoulder: { x: 0.022, y: 0.012, z: 0.025 }, innerSpan: 0.11, sound: 'screech', scale: [0.9, 1.2],
};

type Mode = 'fly' | 'perch' | 'takeoff';

interface Group {
  active: boolean;
  perched: boolean;
  leaving: boolean;
  cx: number; cz: number;
  /** Drift goal for the group centre. */
  gx: number; gz: number;
  timer: number;
  dir: number;
  leaveX: number; leaveZ: number;
  members: number[];
  bodyTint: THREE.Color;
  wingTint: THREE.Color;
}

interface Bird {
  id: number;
  active: boolean;
  group: number;
  mode: Mode;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  yaw: number;
  pitch: number;
  bank: number;
  phase: number;
  flap: number;
  flapWant: number;
  glideTimer: number;
  orbitA: number;
  radius: number;
  alt: number;
  wx: number; wy: number; wz: number;
  retarget: number;
  scale: number;
  peck: number;
  timer: number;
  visible: boolean;
  puppet: DebugSpawnOptions['puppet'] | null;
  // slots
  sBody: number; sPerch: number; sIn: [number, number]; sOut: [number, number];
}

const ROOT = new THREE.Matrix4();
const INNER = new THREE.Matrix4();
const M = new THREE.Matrix4();
const T = new THREE.Vector3();
const D = new THREE.Vector3();

/**
 * Ambient flyers: seagull flocks circling (and resting on) the beaches,
 * colourful jungle birds in bounding flight by day, and erratic bats at
 * night. One class, three configs; wings are two articulated segments
 * (shoulder + wrist) flapped procedurally, with gliding and banking.
 */
export class Birds implements Species {
  readonly kind: string;
  private birds: Bird[] = [];
  private groups: Group[] = [];
  private b: { body: PartBatch; perch?: PartBatch; inner: [PartBatch, PartBatch]; outer: [PartBatch, PartBatch] };
  private spawnTimer = Math.random();
  private readonly flyH: [number, number];

  constructor(private readonly env: CreatureEnv, private readonly cfg: BirdConfig) {
    this.kind = cfg.kind;
    const groups = Math.max(1, Math.round(cfg.groups * (env.density < 1 ? 0.67 : 1)));
    const n = groups * cfg.perGroup;
    this.flyH = cfg.height;
    const g = cfg.kind === 'gull' ? gullGeometry() : cfg.kind === 'bat' ? batGeometry() : jungleGeometry();
    const body = creatureMaterial({ roughness: cfg.kind === 'bat' ? 0.95 : 0.8 });
    const wing = creatureMaterial({ roughness: 0.85, side: THREE.DoubleSide });
    const tint = cfg.kind === 'jungle_bird';
    this.b = {
      body: new PartBatch(g.body, body, n, { name: `${cfg.kind}-body`, shadow: false, tint }),
      perch: g.perch ? new PartBatch(g.perch, body, n, { name: `${cfg.kind}-perched`, shadow: true }) : undefined,
      // Separate mirrored geometry per side: a negative-scale instance matrix would flip facing and shading.
      inner: [
        new PartBatch(g.inner, wing, n, { name: `${cfg.kind}-wing-l`, shadow: false, tint }),
        new PartBatch(mirrorX(g.inner), wing, n, { name: `${cfg.kind}-wing-r`, shadow: false, tint }),
      ],
      outer: [
        new PartBatch(g.outer, wing, n, { name: `${cfg.kind}-hand-l`, shadow: false, tint }),
        new PartBatch(mirrorX(g.outer), wing, n, { name: `${cfg.kind}-hand-r`, shadow: false, tint }),
      ],
    };
    for (const pb of this.allBatches()) env.root.add(pb.mesh);
    for (let gi = 0; gi < groups; gi++) {
      const grp: Group = {
        active: false, perched: false, leaving: false, cx: 0, cz: 0, gx: 0, gz: 0, timer: 0, dir: 1, leaveX: 0, leaveZ: 0,
        members: [], bodyTint: new THREE.Color(1, 1, 1), wingTint: new THREE.Color(1, 1, 1),
      };
      for (let k = 0; k < cfg.perGroup; k++) {
        const id = this.birds.length;
        this.birds.push({
          id, active: false, group: gi, mode: 'fly', pos: new THREE.Vector3(), vel: new THREE.Vector3(),
          yaw: 0, pitch: 0, bank: 0, phase: Math.random(), flap: 1, flapWant: 1, glideTimer: 0, orbitA: 0, radius: 10, alt: 12,
          wx: 0, wy: 0, wz: 0, retarget: 0, scale: 1, peck: 0, timer: 0, visible: false, puppet: null,
          sBody: this.b.body.alloc(), sPerch: this.b.perch ? this.b.perch.alloc() : -1,
          sIn: [this.b.inner[0].alloc(), this.b.inner[1].alloc()], sOut: [this.b.outer[0].alloc(), this.b.outer[1].alloc()],
        });
        grp.members.push(id);
      }
      this.groups.push(grp);
    }
  }

  active(): number {
    let n = 0;
    for (const b of this.birds) if (b.active) n++;
    return n;
  }

  // ── spawning ─────────────────────────────────────────────────────────────
  private groundY(x: number, z: number): number {
    return Math.max(this.env.ctx.world.heightAt(x, z), this.env.ctx.world.seaLevel);
  }

  private spawnGroup(g: Group, x: number, z: number, perched: boolean, count = this.cfg.perGroup): void {
    const cfg = this.cfg;
    g.active = true;
    g.perched = perched;
    g.leaving = false;
    g.cx = g.gx = x; g.cz = g.gz = z;
    g.timer = 8 + Math.random() * 10;
    g.dir = Math.random() < 0.5 ? 1 : -1;
    if (cfg.kind === 'jungle_bird') {
      const palettes = JUNGLE_TINTS[Math.floor(Math.random() * JUNGLE_TINTS.length)];
      g.bodyTint.copy(palettes[0]);
      g.wingTint.copy(palettes[1]);
    }
    for (let k = 0; k < g.members.length; k++) {
      const b = this.birds[g.members[k]];
      if (k >= count) { if (b.active) this.hide(b, true); continue; }
      b.active = true;
      b.puppet = null;
      b.scale = cfg.scale[0] + Math.random() * (cfg.scale[1] - cfg.scale[0]);
      b.radius = cfg.kind === 'gull' ? 7 + Math.random() * 14 : 3 + Math.random() * 6;
      b.alt = this.flyH[0] + Math.random() * (this.flyH[1] - this.flyH[0]);
      b.orbitA = Math.random() * Math.PI * 2;
      b.retarget = 0;
      b.peck = 0;
      b.timer = Math.random() * 3;
      b.glideTimer = Math.random() * 3;
      b.bank = 0;
      if (perched) {
        b.mode = 'perch';
        const a = Math.random() * Math.PI * 2, r = 0.8 + Math.random() * 3.5;
        const px = x + Math.cos(a) * r, pz = z + Math.sin(a) * r;
        b.pos.set(px, this.env.ctx.world.heightAt(px, pz), pz);
        b.vel.set(0, 0, 0);
        b.yaw = Math.random() * Math.PI * 2;
        b.pitch = 0;
      } else {
        b.mode = 'fly';
        const a = b.orbitA;
        const px = x + Math.cos(a) * b.radius, pz = z + Math.sin(a) * b.radius;
        b.pos.set(px, this.groundY(px, pz) + b.alt, pz);
        b.yaw = a + g.dir * Math.PI / 2;
        b.vel.set(Math.sin(b.yaw), 0, Math.cos(b.yaw)).multiplyScalar(cfg.cruise);
        b.pitch = 0;
      }
      if (this.cfg.kind === 'jungle_bird') {
        this.b.body.setColor(b.sBody, g.bodyTint);
        for (let s = 0; s < 2; s++) { this.b.inner[s].setColor(b.sIn[s], g.wingTint); this.b.outer[s].setColor(b.sOut[s], g.wingTint); }
      }
    }
  }

  private hide(b: Bird, deactivate: boolean): void {
    const pb = this.b;
    pb.body.hide(b.sBody);
    if (pb.perch) pb.perch.hide(b.sPerch);
    for (let s = 0; s < 2; s++) { pb.inner[s].hide(b.sIn[s]); pb.outer[s].hide(b.sOut[s]); }
    b.visible = false;
    if (deactivate) { b.active = false; b.puppet = null; }
  }

  private despawnGroup(g: Group): void {
    g.active = false;
    for (const id of g.members) this.hide(this.birds[id], true);
  }

  private populate(): void {
    const env = this.env;
    const cfg = this.cfg;
    const pl = env.ctx.state.player.position;
    const allowed = cfg.when(env.ctx.state.time.phase);
    let free: Group | undefined;
    let perchedGroups = 0;
    for (const g of this.groups) {
      if (!g.active) { free ??= g; continue; }
      const puppet = this.birds[g.members[0]].puppet;
      if (puppet) continue;
      const d = Math.hypot(g.cx - pl.x, g.cz - pl.z);
      if (d > 170 || (g.leaving && d > 110)) { this.despawnGroup(g); free ??= g; continue; }
      if (!allowed && !g.leaving) this.leave(g);
      if (g.perched) perchedGroups++;
    }
    if (!allowed || !free) return;
    const h = env.habitat;
    const set = h.sites[cfg.biome].size > 0 ? h.sites[cfg.biome] : h.sites.jungle;
    const i = set.pick(pl.x, pl.z, cfg.spawnR[0], cfg.spawnR[1], h.rand, (x, z) => {
      for (const g of this.groups) if (g.active && Math.hypot(g.cx - x, g.cz - z) < 25) return false;
      return true;
    });
    if (i < 0) return;
    const perch = cfg.kind === 'gull' && perchedGroups === 0 && Math.hypot(set.xs[i] - pl.x, set.zs[i] - pl.z) > 30;
    this.spawnGroup(free, set.xs[i], set.zs[i], perch);
  }

  private leave(g: Group): void {
    g.leaving = true;
    const pl = this.env.ctx.state.player.position;
    const dx = g.cx - pl.x, dz = g.cz - pl.z, l = Math.hypot(dx, dz) || 1;
    g.leaveX = g.cx + (dx / l) * 400;
    g.leaveZ = g.cz + (dz / l) * 400;
    for (const id of g.members) this.takeOff(this.birds[id]);
    g.perched = false;
  }

  private takeOff(b: Bird): void {
    if (b.mode !== 'perch' || b.puppet) return;
    const pl = this.env.ctx.state.player.position;
    const dx = b.pos.x - pl.x, dz = b.pos.z - pl.z, l = Math.hypot(dx, dz) || 1;
    b.mode = 'takeoff';
    b.timer = 1.2 + Math.random() * 0.5;
    b.vel.set((dx / l) * 3.5, 3.2 + Math.random(), (dz / l) * 3.5);
    b.yaw = Math.atan2(dx, dz);
    b.flap = 1;
    this.env.vocal(this.cfg.kind, this.cfg.sound, b.pos.x, b.pos.y + 0.3, b.pos.z);
  }

  // ── frame loop ───────────────────────────────────────────────────────────
  update(dt: number, elapsed: number): void {
    const { state } = this.env.ctx;
    if (state.paused) return;
    this.spawnTimer -= dt;
    if (this.spawnTimer <= 0) { this.spawnTimer = 1.5; this.populate(); }
    const pl = state.player.position;
    for (const g of this.groups) if (g.active) this.updateGroup(g, dt);
    for (const b of this.birds) {
      if (!b.active) continue;
      const g = this.groups[b.group];
      if (b.puppet) this.puppetPose(b, dt);
      else if (b.mode === 'perch') this.perch(b, g, dt, pl);
      else this.fly(b, g, dt, elapsed);
      const dist = Math.hypot(b.pos.x - pl.x, b.pos.z - pl.z);
      if (dist < 180) this.draw(b, dt, elapsed); else if (b.visible) this.hide(b, false);
    }
    const list = this.allBatches();
    for (let i = 0; i < list.length; i++) list[i].commit();
  }

  private updateGroup(g: Group, dt: number): void {
    const cfg = this.cfg;
    const env = this.env;
    const pl = env.ctx.state.player.position;
    g.timer -= dt;
    if (g.leaving) { g.gx = g.leaveX; g.gz = g.leaveZ; }
    else if (g.timer <= 0) {
      g.timer = 10 + Math.random() * 12;
      if (cfg.kind === 'bat') {
        // Bats hunt insects around whoever carries warmth: hang near the player.
        const a = Math.random() * Math.PI * 2, r = 10 + Math.random() * 18;
        g.gx = pl.x + Math.cos(a) * r; g.gz = pl.z + Math.sin(a) * r;
      } else if (!g.perched) {
        const set = env.habitat.sites[cfg.biome];
        const i = set.size ? set.pick(g.cx, g.cz, 0, 45, env.habitat.rand) : -1;
        if (i >= 0) { g.gx = set.xs[i]; g.gz = set.zs[i]; }
        if (Math.random() < 0.3) g.dir = -g.dir;
      }
    }
    const k = damp(g.leaving ? 0.6 : 0.12, dt);
    g.cx += (g.gx - g.cx) * k;
    g.cz += (g.gz - g.cz) * k;
    if (g.perched) {
      // Spook the resting flock.
      const d = Math.hypot(g.cx - pl.x, g.cz - pl.z);
      if (d < (env.ctx.state.player.sprinting ? 14 : 9) && env.ctx.state.player.alive) {
        g.perched = false;
        for (const id of g.members) this.takeOff(this.birds[id]);
      }
    }
  }

  private perch(b: Bird, _g: Group, dt: number, pl: THREE.Vector3): void {
    b.timer -= dt;
    b.peck = Math.max(0, b.peck - dt * 2.5);
    if (b.timer <= 0) {
      b.timer = 0.8 + Math.random() * 3;
      const r = Math.random();
      if (r < 0.4) b.peck = 1;
      else if (r < 0.8) b.yaw += (Math.random() - 0.5) * 2;
      else b.yaw = Math.atan2(pl.x - b.pos.x, pl.z - b.pos.z) + (Math.random() - 0.5);
      if (Math.random() < 0.08) this.env.vocal('gull', 'caw', b.pos.x, b.pos.y + 0.3, b.pos.z);
    }
    b.pos.y = this.env.ctx.world.heightAt(b.pos.x, b.pos.z);
  }

  private fly(b: Bird, g: Group, dt: number, t: number): void {
    const cfg = this.cfg;
    let cruise = cfg.cruise;
    if (b.mode === 'takeoff') {
      b.timer -= dt;
      b.flapWant = 1;
      b.vel.y += (3.5 - b.vel.y) * damp(2, dt);
      if (b.timer <= 0) b.mode = 'fly';
    } else {
      // Choose where to go.
      if (cfg.kind === 'gull') {
        b.orbitA += g.dir * (cruise / b.radius) * dt;
        T.set(g.cx + Math.cos(b.orbitA) * b.radius, 0, g.cz + Math.sin(b.orbitA) * b.radius);
        T.y = this.groundY(T.x, T.z) + b.alt + Math.sin(t * 0.4 + b.id) * 2;
      } else {
        b.retarget -= dt;
        const near = Math.hypot(b.wx - b.pos.x, b.wz - b.pos.z) < (cfg.kind === 'bat' ? 1.5 : 3);
        if (b.retarget <= 0 || near) {
          const bat = cfg.kind === 'bat';
          b.retarget = bat ? 0.35 + Math.random() * 0.7 : 2 + Math.random() * 3;
          const a = Math.random() * Math.PI * 2, r = Math.random() * (bat ? 9 : 22);
          b.wx = g.cx + Math.cos(a) * r; b.wz = g.cz + Math.sin(a) * r;
          b.wy = this.groundY(b.wx, b.wz) + this.flyH[0] + Math.random() * (this.flyH[1] - this.flyH[0]);
        }
        T.set(b.wx, b.wy, b.wz);
      }
      if (g.leaving) { T.set(g.leaveX, this.groundY(b.pos.x, b.pos.z) + 40, g.leaveZ); cruise *= 1.3; }
      D.subVectors(T, b.pos);
      const l = D.length();
      if (l > 1e-3) D.multiplyScalar(cruise / l);
      D.y = Math.max(-2.5, Math.min(2.5, D.y));
      b.vel.lerp(D, damp(cfg.agility, dt));
      // Flapping pattern.
      if (cfg.kind === 'gull') {
        b.glideTimer -= dt;
        if (b.glideTimer <= 0) { b.flapWant = b.flapWant > 0.5 ? 0 : 1; b.glideTimer = b.flapWant ? 0.8 + Math.random() : 2 + Math.random() * 4; }
        if (b.vel.y > 0.8) b.flapWant = 1;
      } else if (cfg.kind === 'jungle_bird') {
        // Bounding flight: bursts of flaps, then a short swoop with folded wings.
        b.glideTimer -= dt;
        if (b.glideTimer <= 0) { b.flapWant = b.flapWant > 0.5 ? 0 : 1; b.glideTimer = b.flapWant ? 0.45 + Math.random() * 0.3 : 0.25 + Math.random() * 0.2; }
        b.vel.y += (b.flapWant > 0.5 ? 1.8 : -2.4) * dt;
      } else b.flapWant = 1;
    }
    // Never clip the ground or dip under the sea.
    const floor = this.groundY(b.pos.x, b.pos.z) + 1.5;
    if (b.pos.y < floor) { b.pos.y = floor; b.vel.y = Math.max(b.vel.y, 1); }
    b.pos.addScaledVector(b.vel, dt);
    const hs = Math.hypot(b.vel.x, b.vel.z);
    const newYaw = hs > 0.2 ? Math.atan2(b.vel.x, b.vel.z) : b.yaw;
    const turn = angleDiff(b.yaw, newYaw) / Math.max(dt, 1e-3);
    b.yaw = newYaw;
    b.bank += (Math.max(-0.9, Math.min(0.9, -turn * hs * 0.12)) - b.bank) * damp(4, dt);
    b.pitch += (Math.atan2(b.vel.y, Math.max(hs, 0.5)) * 0.7 - b.pitch) * damp(5, dt);
  }

  private puppetPose(b: Bird, dt: number): void {
    b.flapWant = b.puppet === 'glide' ? 0 : 1;
    b.bank += (0 - b.bank) * damp(4, dt);
    if (b.mode === 'perch') b.peck = 0;
  }

  // ── pose ─────────────────────────────────────────────────────────────────
  private draw(b: Bird, dt: number, t: number): void {
    const cfg = this.cfg;
    const pb = this.b;
    b.visible = true;
    b.flap += (b.flapWant - b.flap) * damp(6, dt);
    const freq = cfg.flapFreq * (b.mode === 'takeoff' ? 1.4 : 1) * (0.9 + (b.id % 5) * 0.05);
    b.phase = (b.phase + dt * freq * (0.35 + 0.65 * b.flap)) % 1;
    const ph = b.phase * Math.PI * 2;

    if (b.mode === 'perch' && pb.perch) {
      rootMatrix(ROOT, b.pos, b.yaw, -b.peck * 0.3, 0, b.scale);
      pb.perch.set(b.sPerch, ROOT);
      pb.body.hide(b.sBody);
      for (let s = 0; s < 2; s++) { pb.inner[s].hide(b.sIn[s]); pb.outer[s].hide(b.sOut[s]); }
      return;
    }
    if (pb.perch) pb.perch.hide(b.sPerch);
    const f = b.flap;
    const bob = -Math.sin(ph) * 0.025 * f * b.scale;
    T.copy(b.pos);
    T.y += bob;
    rootMatrix(ROOT, T, b.yaw, b.pitch, b.bank, b.scale);
    pb.body.set(b.sBody, ROOT);

    // Wing angles (rotation about the body's forward axis; + raises the wing).
    let inner: number, outer: number, sweep: number;
    if (cfg.kind === 'jungle_bird' && f < 0.5) {
      // Folded swoop between bursts.
      inner = -0.15; outer = -0.4; sweep = 1.0 * (1 - f * 2);
    } else {
      const glideIn = cfg.kind === 'gull' ? 0.12 : 0.05;
      const glideOut = cfg.kind === 'gull' ? -0.12 : 0;
      inner = f * (Math.sin(ph) * cfg.flapAmp + 0.1) + (1 - f) * glideIn;
      outer = f * (Math.sin(ph - 0.7) * cfg.flapAmp * 0.8) + (1 - f) * glideOut;
      // Upstroke: tuck the hand back a little.
      sweep = f * Math.max(0, Math.cos(ph)) * 0.35;
    }
    if (cfg.kind === 'bat') { outer *= 1.2; sweep += 0.1 * Math.sin(t * 13 + b.id); }
    const sh = cfg.shoulder;
    for (let s = 0; s < 2; s++) {
      // Right side mirrors the left chain: x, yaw and roll flip sign.
      const m = s === 0 ? 1 : -1;
      localMatrix(INNER, ROOT, m * sh.x, sh.y, sh.z, 0, m * sweep * 0.5, m * inner);
      pb.inner[s].set(b.sIn[s], INNER);
      localMatrix(M, INNER, m * cfg.innerSpan, 0, 0, 0, m * sweep, m * (outer - inner * 0.2));
      pb.outer[s].set(b.sOut[s], M);
    }
  }

  /** Cached flat list so the per-frame commit doesn't allocate an iterator. */
  private batchList: PartBatch[] | null = null;
  private allBatches(): PartBatch[] {
    if (!this.batchList) {
      this.batchList = [this.b.body, ...this.b.inner, ...this.b.outer];
      if (this.b.perch) this.batchList.push(this.b.perch);
    }
    return this.batchList;
  }

  // ── dev / tests ──────────────────────────────────────────────────────────
  clear(): void {
    for (const g of this.groups) if (g.active) this.despawnGroup(g);
  }

  debugSpawn(x: number, z: number, opts: DebugSpawnOptions = {}): number {
    const g = this.groups.find((k) => !k.active) ?? this.groups[0];
    if (g.active) this.despawnGroup(g);
    const perch = opts.puppet === 'perch' && this.cfg.kind === 'gull';
    this.spawnGroup(g, x, z, perch, opts.puppet ? 1 : this.cfg.perGroup);
    const b = this.birds[g.members[0]];
    if (opts.puppet) {
      b.puppet = opts.puppet;
      b.pos.set(x, perch ? this.env.ctx.world.heightAt(x, z) : this.env.ctx.world.heightAt(x, z) + 1.5, z);
      const pl = this.env.ctx.state.player.position;
      b.yaw = opts.yaw ?? Math.atan2(pl.x - x, pl.z - z);
      b.vel.set(0, 0, 0);
      b.pitch = 0;
      b.scale = 1;
    }
    return b.id;
  }

  debugInfo(id: number): Record<string, unknown> | null {
    const b = this.birds[id];
    if (!b) return null;
    const g = this.groups[b.group];
    return { active: b.active, mode: b.mode, x: b.pos.x, y: b.pos.y, z: b.pos.z, speed: b.vel.length(), leaving: g.leaving, perched: g.perched };
  }

  dispose(): void {
    for (const pb of this.allBatches()) pb.dispose();
  }
}

export function makeBirds(env: CreatureEnv): Birds[] {
  return [new Birds(env, GULL), new Birds(env, JUNGLE), new Birds(env, BAT)];
}

const JUNGLE_TINTS: Array<[THREE.Color, THREE.Color]> = [
  [new THREE.Color(1.0, 0.12, 0.08), new THREE.Color(0.15, 0.4, 1.0)], // scarlet macaw
  [new THREE.Color(0.2, 0.45, 1.0), new THREE.Color(1.0, 0.8, 0.15)], // blue-and-gold
  [new THREE.Color(0.25, 0.8, 0.2), new THREE.Color(0.1, 0.55, 0.35)], // green parrot
  [new THREE.Color(1.0, 0.75, 0.1), new THREE.Color(0.95, 0.35, 0.1)], // sun conure
];

/** Mirror a part across x (fixing the triangle winding so faces stay front-facing). */
function mirrorX(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const m = g.clone().scale(-1, 1, 1);
  if (!m.index) {
    const n = m.attributes.position.count;
    const arr: number[] = new Array(n);
    for (let i = 0; i < n; i++) arr[i] = i;
    m.setIndex(arr);
  }
  const idx = m.index!;
  for (let i = 0; i < idx.count; i += 3) {
    const a = idx.getX(i + 1);
    idx.setX(i + 1, idx.getX(i + 2));
    idx.setX(i + 2, a);
  }
  m.computeVertexNormals();
  return m;
}

// ── geometry ─────────────────────────────────────────────────────────────
interface BirdGeo { body: THREE.BufferGeometry; perch?: THREE.BufferGeometry; inner: THREE.BufferGeometry; outer: THREE.BufferGeometry }

/** Paints the top (y > 0) and underside of a flat wing differently, with a tip colour past `tipX`. */
function wingPaint(g: THREE.BufferGeometry, top: string, under: string, tip?: { x: number; color: string }): THREE.BufferGeometry {
  const ct = new THREE.Color(top), cu = new THREE.Color(under), ck = new THREE.Color(tip?.color ?? top);
  return paint(g, (x, _y, _z, _nx, ny) => (tip && x > tip.x ? ck : ny >= 0 ? ct : cu));
}

function gullGeometry(): BirdGeo {
  // Body along +z (≈0.45 m), white with a pale grey mantle, yellow bill with a red spot.
  const trunk = deform(latheZ([[-0.2, 0.0], [-0.17, 0.03], [-0.08, 0.06], [0.02, 0.065], [0.1, 0.055], [0.15, 0.04]], 12), (p) => { p.x *= 0.9; });
  const head = ellipsoid(0.042, 0.042, 0.05, 10, 8).translate(0, 0.03, 0.17);
  const feathers = merge([trunk, head]);
  paint(feathers, (x, y, z) => (y > 0.03 && z < 0.1 && Math.abs(x) < 0.05 ? '#aab3bd' : '#f4f5f2'));
  const bill = paint(deform(cone(0.012, 0.07, 6).rotateX(Math.PI / 2).translate(0, 0.022, 0.205), (p) => { if (p.z > 0.26) p.y -= (p.z - 0.26) * 0.3; }), '#f0c63a');
  const spot = paint(ellipsoid(0.005, 0.005, 0.006, 5, 4).translate(0, 0.012, 0.25), '#d0301a');
  const eyes = paint(merge([ellipsoid(0.007, 0.007, 0.007, 6, 5).translate(0.03, 0.04, 0.19), ellipsoid(0.007, 0.007, 0.007, 6, 5).translate(-0.03, 0.04, 0.19)]), '#101010');
  const tail = paint(flatShape([[-0.04, -0.14], [0.04, -0.14], [0.05, -0.27], [-0.05, -0.27]], 0.004), (_x, _y, z) => (z < -0.25 ? '#2a2a2a' : '#f4f5f2'));
  const body = merge([feathers, bill, spot, eyes, tail]);
  // Perched: legs, folded grey wings with black primaries crossing over the tail.
  const leg = (s: number) => paint(merge([
    limbBetween(s * 0.03, 0.14, 0.0, s * 0.032, 0.0, 0.01, 0.007, 0.005, 5),
    flatShape([[s * 0.032 - 0.02, 0.045], [s * 0.032 + 0.02, 0.045], [s * 0.032, -0.005]], 0.003),
  ]), '#e3a86a');
  const foldWing = (s: number) => deform(ellipsoid(0.03, 0.035, 0.17, 8, 6), (p) => { p.z -= Math.max(0, -p.z) * 0.3; })
    .translate(s * 0.055, 0.175, -0.06);
  const folded = paint(merge([foldWing(1), foldWing(-1)]), (_x, _y, z) => (z < -0.17 ? '#1d1d1f' : '#9aa4ae'));
  // Standing posture: chest up, tail down, wings folded over the back.
  const upper = merge([body.clone(), folded.translate(0, -0.16, 0)]).rotateX(-0.28).translate(0, 0.17, 0);
  const perch = merge([upper, leg(1), leg(-1)]);
  const inner = wingPaint(flatShape([[0, 0.07], [0.3, 0.055], [0.3, -0.085], [0, -0.12]], 0.006), '#b2bbc5', '#f2f2f0');
  const outer = wingPaint(flatShape([[0, 0.055], [0.2, 0.045], [0.38, -0.03], [0.3, -0.07], [0, -0.085]], 0.005), '#b2bbc5', '#f2f2f0', { x: 0.22, color: '#1c1c1e' });
  return { body, perch, inner, outer };
}

function jungleGeometry(): BirdGeo {
  // Parrot/macaw: chunky head, hooked bill, long pointed tail. Painted light so group tints read as colour.
  const trunk = latheZ([[-0.15, 0.0], [-0.12, 0.035], [-0.04, 0.05], [0.05, 0.05], [0.1, 0.04]], 10);
  const head = ellipsoid(0.042, 0.045, 0.05, 10, 8).translate(0, 0.02, 0.12);
  const feathers = paint(merge([trunk, head]), (_x, y) => (y < -0.02 ? '#e8e8e8' : '#ffffff'));
  const face = paint(ellipsoid(0.02, 0.022, 0.02, 6, 5).translate(0, 0.02, 0.155).scale(1.6, 1, 1), '#ffffff');
  const bill = paint(deform(cone(0.018, 0.05, 6).rotateX(Math.PI / 2 + 0.6).translate(0, 0.0, 0.17), (p) => { p.y -= Math.max(0, p.z - 0.18) * 0.6; }), '#26221e');
  const eyes = paint(merge([ellipsoid(0.007, 0.007, 0.007, 6, 5).translate(0.035, 0.03, 0.14), ellipsoid(0.007, 0.007, 0.007, 6, 5).translate(-0.035, 0.03, 0.14)]), '#101010');
  const tail = paint(flatShape([[-0.035, -0.1], [0.035, -0.1], [0.022, -0.42], [0, -0.45], [-0.022, -0.42]], 0.004), (_x, _y, z) => (z < -0.3 ? '#d8d8d8' : '#ffffff'));
  const body = merge([feathers, face, bill, eyes, tail]);
  const inner = wingPaint(flatShape([[0, 0.05], [0.17, 0.04], [0.17, -0.07], [0, -0.08]], 0.005), '#ffffff', '#d8d8d8');
  const outer = wingPaint(flatShape([[0, 0.04], [0.14, 0.03], [0.24, -0.04], [0.18, -0.07], [0, -0.07]], 0.004), '#ffffff', '#cfcfcf', { x: 0.14, color: '#9a9a9a' });
  return { body, inner, outer };
}

function batGeometry(): BirdGeo {
  const fur = '#3a2d26';
  const body = merge([
    paint(ellipsoid(0.03, 0.028, 0.06, 8, 6), fur),
    paint(ellipsoid(0.022, 0.022, 0.022, 8, 6).translate(0, 0.008, 0.06), fur),
    paint(cone(0.01, 0.028, 4).translate(0.012, 0.022, 0.058), '#2a201b'),
    paint(cone(0.01, 0.028, 4).translate(-0.012, 0.022, 0.058), '#2a201b'),
  ]);
  const membrane = '#261c19';
  const inner = wingPaint(flatShape([[0, 0.03], [0.11, 0.04], [0.11, -0.055], [0, -0.05]], 0.003), membrane, '#342621');
  const outer = wingPaint(flatShape([[0, 0.04], [0.14, 0.07], [0.2, 0.0], [0.15, -0.02], [0.12, -0.065], [0.06, -0.04], [0, -0.055]], 0.003), membrane, '#342621');
  return { body, inner, outer };
}
