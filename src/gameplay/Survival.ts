import type { GameContext } from '../core/Game';
import type { System } from '../core/System';
import type { THREEVec } from '../core/Events';
import type { PlayerController } from '../player/PlayerController';
import { clamp, smoothstep } from '../utils/noise';
import { ITEMS } from './Items';
import { isDryLand } from '../world/dryLand';

// Rates are per real second. A game day is ~12 real minutes.
const HUNGER_RATE = 100 / (15 * 60);
const THIRST_RATE = 100 / (11 * 60);
const SPRINT_DRAIN_MULT = 1.8;
const HEAT_THIRST_MULT = 0.7;          // +70% at the peak of midday
const STARVE_DPS = 1.0;
const DEHYDRATE_DPS = 1.2;
const REGEN_HPS = 0.35;
const CAMPFIRE_HPS = 1.4;
const CAMPFIRE_RADIUS = 6;
const STAMINA_SPRINT = 16;
const STAMINA_SWIM = 4;
const STAMINA_SWIM_SPRINT = 14;
const STAMINA_JUMP = 8;
const STAMINA_SWING = 7;
const STAMINA_REGEN = 22;
const STAMINA_DELAY = 0.7;
const WINDED_SECONDS = 3;              // gasping pause after stamina hits zero: no sprint, no recovery
const WINDED_REARM = 5;                // stamina needed before emptying it again winds the player again
const SPRINT_RECOVER = 0.25;           // fraction of max stamina needed to sprint again
const OXYGEN_DRAIN = 100 / 22;         // ~22 s of breath
const OXYGEN_REFILL = 35;
const DROWN_DPS = 10;
const FALL_SAFE_SPEED = 12;            // ≈ 3.8 m drop
const FALL_DAMAGE_PER_MS = 5.5;
/** Past this distance from any shore, open-sea swimming exhausts the player. */
export const DEEP_WATER_DISTANCE = 60;
const DEEP_STAMINA_DRAIN = 22;
const DEEP_DPS = 6;
const RESPAWN_DELAY = 3.2;
const BLOCK_REDUCTION = 0.7;
const BLOCK_STAMINA = 22;
const BLOCKABLE = new Set(['boar', 'stalker']);

interface SurvivalSave {
  health: number; hunger: number; thirst: number; stamina: number; oxygen: number;
  respawn: THREEVec | null;
}

/**
 * Hunger, thirst, stamina, oxygen and health. Applies damage (`player:hurt`,
 * falls, drowning, starvation, the open sea), handles eating/drinking events,
 * and runs death → fade → respawn at the last campfire/shelter (inventory kept).
 */
export class Survival implements System {
  readonly name = 'survival';
  private ctx!: GameContext;
  private player?: PlayerController;
  /** Dev cheat: ignore all damage and drain. */
  god = false;
  private exhausted = false;
  /** Stamina is at zero and the winded pause has fired; re-arms once some stamina is back. */
  private depleted = false;
  /** Seconds left of the gasping pause after stamina ran out. */
  private winded = 0;
  private sinceDrain = 10;
  private respawnPoint: THREEVec | null = null;
  private respawnTimer = 0;
  private dot = new Map<string, number>();
  private oxygenLow = false;
  private deepWarned = 0;
  private shore!: { data: Float32Array; n: number; cell: number; half: number };

  init(ctx: GameContext): void {
    this.ctx = ctx;
    this.buildShoreField();
    const ev = ctx.events;
    ev.on('player:hurt', ({ amount, source }) => this.damage(amount, source));
    ev.on('player:land', ({ velocity, surface }) => {
      if (surface === 'water' || ctx.state.player.inWater) return;
      const dmg = (velocity - FALL_SAFE_SPEED) * FALL_DAMAGE_PER_MS;
      if (dmg > 0) this.damage(Math.round(dmg), 'fall');
    });
    ev.on('player:jump', () => this.drainStamina(STAMINA_JUMP));
    ev.on('player:swing', ({ item }) => this.drainStamina(item ? STAMINA_SWING : STAMINA_SWING * 0.6));
    ev.on('player:eat', ({ item }) => {
      const f = ITEMS[item].food;
      if (!f) return;
      const s = ctx.state.survival;
      s.hunger = clamp(s.hunger + f.hunger, 0, 100);
      s.thirst = clamp(s.thirst + f.thirst, 0, 100);
      if (f.health >= 0) s.health = clamp(s.health + f.health, 0, s.maxHealth);
      else this.damage(-f.health, 'food');
    });
    ev.on('player:drink', ({ amount }) => {
      const s = ctx.state.survival;
      s.thirst = clamp(s.thirst + amount, 0, 100);
    });
    ev.on('player:sleep', ({ hours }) => {
      const s = ctx.state.survival;
      s.hunger = Math.max(10, s.hunger - hours * 1.6);
      s.thirst = Math.max(10, s.thirst - hours * 2.2);
      s.health = Math.min(s.maxHealth, s.health + hours * 5);
      s.stamina = s.maxStamina;
      this.winded = 0;
    });
    ev.on('respawn:set', ({ position, source }) => {
      this.respawnPoint = source === 'spawn' ? null : { x: position.x, y: position.y, z: position.z };
    });
  }

  private get pc(): PlayerController | undefined {
    return (this.player ??= this.ctx.get<PlayerController>('player'));
  }

  // ── shore distance field (for deep-water exhaustion) ──────────────────────
  private buildShoreField(): void {
    const { world } = this.ctx;
    const half = world.size;
    const cell = 4;
    const n = Math.ceil((half * 2) / cell);
    const INF = 1e9;
    const data = new Float32Array(n * n);
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const x = -half + (i + 0.5) * cell, z = -half + (j + 0.5) * cell;
        data[j * n + i] = world.heightAt(x, z) > world.seaLevel ? 0 : INF;
      }
    }
    // Two-pass chamfer distance transform (in cells).
    const D = Math.SQRT2;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      let v = data[j * n + i];
      if (v === 0) continue;
      if (i > 0) v = Math.min(v, data[j * n + i - 1] + 1);
      if (j > 0) {
        v = Math.min(v, data[(j - 1) * n + i] + 1);
        if (i > 0) v = Math.min(v, data[(j - 1) * n + i - 1] + D);
        if (i < n - 1) v = Math.min(v, data[(j - 1) * n + i + 1] + D);
      }
      data[j * n + i] = v;
    }
    for (let j = n - 1; j >= 0; j--) for (let i = n - 1; i >= 0; i--) {
      let v = data[j * n + i];
      if (v === 0) continue;
      if (i < n - 1) v = Math.min(v, data[j * n + i + 1] + 1);
      if (j < n - 1) {
        v = Math.min(v, data[(j + 1) * n + i] + 1);
        if (i < n - 1) v = Math.min(v, data[(j + 1) * n + i + 1] + D);
        if (i > 0) v = Math.min(v, data[(j + 1) * n + i - 1] + D);
      }
      data[j * n + i] = v;
    }
    for (let k = 0; k < data.length; k++) data[k] *= cell;
    this.shore = { data, n, cell, half };
  }

  /** Metres from (x, z) to the nearest land (0 on land). */
  distanceToShore(x: number, z: number): number {
    const { data, n, cell, half } = this.shore;
    const i = clamp(Math.floor((x + half) / cell), 0, n - 1);
    const j = clamp(Math.floor((z + half) / cell), 0, n - 1);
    return data[j * n + i];
  }

  // ── damage / death ────────────────────────────────────────────────────────
  damage(amount: number, source: string): void {
    const { state, events } = this.ctx;
    if (this.god || !state.player.alive || amount <= 0 || !state.started) return;
    const s = state.survival;
    // A braced block soaks most of an animal's blow, paid for in stamina.
    if (state.player.blocking && BLOCKABLE.has(source) && s.stamina >= BLOCK_STAMINA * 0.5) {
      this.drainStamina(BLOCK_STAMINA);
      amount = Math.max(1, Math.round(amount * (1 - BLOCK_REDUCTION)));
      events.emit('player:block', { source });
    }
    s.health = Math.max(0, s.health - amount);
    events.emit('player:damaged', { amount, source });
    if (s.health <= 0) this.die(source);
  }

  /** Continuous damage is batched so events/sfx don't fire every frame. */
  private dotDamage(source: string, dps: number, dt: number): void {
    const acc = (this.dot.get(source) ?? 0) + dps * dt;
    if (acc >= 2) {
      this.dot.set(source, 0);
      this.damage(acc, source);
    } else this.dot.set(source, acc);
  }

  private drainStamina(n: number): void {
    if (this.god) return;
    const s = this.ctx.state.survival;
    s.stamina = Math.max(0, s.stamina - n);
    this.sinceDrain = 0;
  }

  die(cause: string): void {
    const { state, events } = this.ctx;
    if (!state.player.alive) return;
    state.player.alive = false;
    state.player.sprinting = false;
    events.emit('player:died', { cause });
    events.emit('screen:fade', { to: 1, seconds: 1.4 });
    this.respawnTimer = RESPAWN_DELAY;
  }

  /** Where the player comes back: last campfire/shelter, else the beach. */
  getRespawnPoint(): THREEVec {
    const r = this.respawnPoint;
    if (r && isDryLand(this.ctx.world, r.x, r.z)) return r;
    const s = this.ctx.world.landmarks.spawn;
    return { x: s.x, y: s.y, z: s.z };
  }

  respawn(): void {
    const { state, events, world } = this.ctx;
    const p = this.getRespawnPoint();
    const y = Math.max(world.heightAt(p.x, p.z), p.y);
    const s = state.survival;
    s.health = s.maxHealth * 0.6;
    s.hunger = Math.max(s.hunger, 40);
    s.thirst = Math.max(s.thirst, 40);
    s.stamina = s.maxStamina;
    s.oxygen = s.maxOxygen;
    this.exhausted = false;
    this.depleted = false;
    this.winded = 0;
    this.dot.clear();
    state.player.alive = true;
    state.player.inWater = false;
    state.player.underwater = false;
    const pc = this.pc;
    if (pc) {
      pc.canSprint = true;
      pc.speedMultiplier = 1;
      pc.frozen = false;
    }
    events.emit('player:respawn', { position: { x: p.x, y, z: p.z } });
    events.emit('screen:fade', { to: 0, seconds: 1.6 });
    events.emit('toast', {
      text: this.respawnPoint === p ? 'You come to by your camp. Everything you carried is still with you.' : 'You wake on the beach, gasping. Everything you carried is still with you.',
      kind: 'info',
    });
  }

  // ── tick ──────────────────────────────────────────────────────────────────
  update(dt: number): void {
    const { state, events } = this.ctx;
    if (state.paused || !state.started) return;
    if (this.respawnTimer > 0) {
      this.respawnTimer -= dt;
      if (this.respawnTimer <= 0) this.respawn();
      return;
    }
    const p = state.player;
    if (!p.alive) return;
    const s = state.survival;
    const pc = this.pc;

    // Hunger & thirst.
    if (!this.god) {
      const sprint = p.sprinting ? SPRINT_DRAIN_MULT : 1;
      const h = state.time.hours;
      const heat = smoothstep(9.5, 12.5, h) * (1 - smoothstep(14.5, 17, h)) * (1 - state.weather.rain * 0.7);
      s.hunger = Math.max(0, s.hunger - HUNGER_RATE * sprint * dt);
      s.thirst = Math.max(0, s.thirst - THIRST_RATE * sprint * (1 + HEAT_THIRST_MULT * heat) * dt);
    }

    // Stamina.
    const moving = Math.hypot(p.velocity.x, p.velocity.z) > 0.6;
    let drain = 0;
    if (p.inWater && moving) drain = p.sprinting ? STAMINA_SWIM_SPRINT : STAMINA_SWIM;
    else if (p.sprinting) drain = STAMINA_SPRINT;
    const shoreDist = p.inWater ? this.distanceToShore(p.feet.x, p.feet.z) : 0;
    const deep = p.inWater && shoreDist > DEEP_WATER_DISTANCE;
    if (deep) {
      drain += DEEP_STAMINA_DRAIN * (0.5 + smoothstep(DEEP_WATER_DISTANCE, DEEP_WATER_DISTANCE + 30, shoreDist));
      this.deepWarned -= dt;
      if (this.deepWarned <= 0) {
        this.deepWarned = 12;
        events.emit('toast', { text: 'The open sea is too far to swim. Turn back, or build a raft.', kind: 'warn' });
      }
    }
    this.winded = Math.max(0, this.winded - dt);
    if (drain > 0) this.drainStamina(drain * dt);
    else {
      this.sinceDrain += dt;
      if (this.sinceDrain > STAMINA_DELAY && this.winded <= 0) {
        const starving = s.hunger < 15 || s.thirst < 15 ? 0.5 : 1;
        const rate = (p.inWater ? STAMINA_REGEN * 0.4 : STAMINA_REGEN) * starving;
        s.stamina = Math.min(s.maxStamina, s.stamina + rate * dt);
      }
    }
    // Every time stamina empties: winded. Sprinting stays locked until it is back to SPRINT_RECOVER.
    if (s.stamina <= 0.5 && !this.depleted) {
      this.depleted = true;
      this.exhausted = true;
      this.winded = WINDED_SECONDS;
      events.emit('player:winded', { seconds: WINDED_SECONDS });
    } else if (this.depleted && s.stamina >= WINDED_REARM) {
      this.depleted = false;
    }
    if (this.exhausted && s.stamina >= s.maxStamina * SPRINT_RECOVER) this.exhausted = false;
    if (pc) {
      pc.canSprint = !this.exhausted;
      pc.speedMultiplier = this.exhausted && p.inWater ? 0.6 : 1;
    }

    // Oxygen.
    if (p.underwater && !this.god) s.oxygen = Math.max(0, s.oxygen - OXYGEN_DRAIN * dt);
    else s.oxygen = Math.min(s.maxOxygen, s.oxygen + OXYGEN_REFILL * dt);
    const low = s.oxygen < s.maxOxygen * 0.3;
    if (low !== this.oxygenLow) {
      this.oxygenLow = low;
      events.emit('player:oxygen', { low });
    }

    // Health.
    if (s.hunger <= 0) this.dotDamage('starvation', STARVE_DPS, dt);
    if (s.thirst <= 0) this.dotDamage('dehydration', DEHYDRATE_DPS, dt);
    if (s.oxygen <= 0) this.dotDamage('drown', DROWN_DPS, dt);
    if (deep && s.stamina <= 0.5) this.dotDamage('exhaustion', DEEP_DPS, dt);
    if (!p.alive) return;
    let regen = 0;
    if (s.hunger > 70 && s.thirst > 70) regen += REGEN_HPS;
    if (this.nearCampfire() && s.hunger > 20 && s.thirst > 20) regen += CAMPFIRE_HPS;
    if (regen > 0 && s.oxygen > 0) s.health = Math.min(s.maxHealth, s.health + regen * dt);
  }

  nearCampfire(radius = CAMPFIRE_RADIUS): boolean {
    const f = this.ctx.state.player.feet;
    for (const c of this.ctx.state.campfires) {
      const dx = c.x - f.x, dy = c.y - f.y, dz = c.z - f.z;
      if (dx * dx + dy * dy + dz * dz < radius * radius) return true;
    }
    return false;
  }

  // ── persistence ───────────────────────────────────────────────────────────
  save(): SurvivalSave {
    const s = this.ctx.state.survival;
    return { health: s.health, hunger: s.hunger, thirst: s.thirst, stamina: s.stamina, oxygen: s.oxygen, respawn: this.respawnPoint };
  }

  load(data: unknown): void {
    const d = (data ?? {}) as Partial<SurvivalSave>;
    const s = this.ctx.state.survival;
    const ok = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
    const num = (v: unknown, def: number) => (ok(v) ? v : def);
    s.health = clamp(num(d.health, 100), 1, s.maxHealth);
    s.hunger = clamp(num(d.hunger, 100), 0, 100);
    s.thirst = clamp(num(d.thirst, 100), 0, 100);
    s.stamina = clamp(num(d.stamina, 100), 0, s.maxStamina);
    s.oxygen = clamp(num(d.oxygen, s.maxOxygen), 0, s.maxOxygen);
    const r = d.respawn;
    // Anything but three finite numbers means "no camp yet": respawn on the beach.
    this.respawnPoint = r && ok(r.x) && ok(r.y) && ok(r.z) ? { x: r.x, y: r.y, z: r.z } : null;
    this.respawnTimer = 0;
    this.ctx.state.player.alive = true;
  }

  reset(): void {
    const s = this.ctx.state.survival;
    s.health = s.maxHealth; s.hunger = 100; s.thirst = 100; s.stamina = s.maxStamina; s.oxygen = s.maxOxygen; this.winded = 0;
    this.respawnPoint = null;
    this.respawnTimer = 0;
    this.exhausted = false;
    this.depleted = false;
    this.dot.clear();
    this.sinceDrain = 10;
    this.deepWarned = 0;
    this.ctx.state.player.alive = true;
  }
}
