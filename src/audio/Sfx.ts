import type { GameContext } from '../core/Game';
import type { System } from '../core/System';
import type { THREEVec } from '../core/Events';
import type { AudioEngine, BusName, PlayOptions } from './AudioEngine';
import type { Vox } from './dsp';
import { rr, chance } from './dsp';
import { FireBed } from './beds';
import * as S from './sounds';

type Material = 'wood' | 'stone' | 'plant' | 'flesh';

/** Best guess of a harvest node's material from its kind id. */
function guessMaterial(kind: string): Material {
  const k = kind.toLowerCase();
  if (/rock|stone|boulder|flint|ore|cliff/.test(k)) return 'stone';
  if (/bush|grass|fiber|berry|plant|fern|leaf|reed/.test(k)) return 'plant';
  if (/boar|crab|fish|meat|stalker|flesh|animal/.test(k)) return 'flesh';
  return 'wood';
}

const MAX_FIRES = 4;
const FIRE_RANGE = 40;

/**
 * Event-driven sound effects: movement, tools, harvesting, inventory,
 * survival, creatures, UI, and positional campfire crackle.
 */
export class Sfx implements System {
  readonly name = 'sfx';
  private ctx!: GameContext;
  private engine: AudioEngine | undefined;
  private readonly lastMaterial = new Map<string, Material>();
  private readonly fires = new Map<string, FireBed>();
  private torch: FireBed | null = null;
  private stepSide = 1;
  private bubbleT = 2;
  private fireT = 0;
  private popT = 1;
  private last: Record<string, number> = {};
  private hovered: Element | null = null;

  init(ctx: GameContext): void {
    this.ctx = ctx;
    this.engine = ctx.get<AudioEngine>('audio');
    if (!this.engine) {
      console.warn('[sfx] audio engine missing; sound effects disabled');
      return;
    }
    const ev = ctx.events;
    const st = ctx.state;

    // ── movement ──
    ev.on('player:footstep', ({ surface, sprint }) => {
      this.stepSide = -this.stepSide;
      if (surface === 'water' && st.player.inWater) {
        this.fire('sfx', (v) => S.swimStroke(v, st.player.underwater), { priority: 2, gain: sprint ? 1.2 : 1 });
      } else {
        this.fire('sfx', (v) => S.footstep(v, surface, sprint), { priority: 2, pan: this.stepSide * 0.08, gain: 0.9 });
      }
    });
    ev.on('player:jump', ({ position }) => {
      const surface = ctx.world?.surfaceAt(position.x, position.z) ?? 'dirt';
      this.fire('sfx', (v) => {
        S.jump(v);
        if (!st.player.inWater) S.footstep(v, surface, true, 0.45);
      }, { priority: 2 });
    });
    ev.on('player:land', ({ surface, velocity }) => {
      this.fire('sfx', (v) => S.land(v, surface, velocity), { priority: 2 });
    });
    ev.on('player:enterWater', () => {
      if (this.throttle('splash', 0.3)) return;
      const k = Math.max(0.35, Math.min(1, Math.abs(st.player.velocity.y) / 8 + 0.3));
      this.fire('sfx', (v) => S.splashIn(v, k), { priority: 2 });
    });
    ev.on('player:exitWater', () => {
      if (this.throttle('splashOut', 0.5)) return;
      this.fire('sfx', (v) => S.splashOut(v), { priority: 2 });
    });
    ev.on('player:underwater', ({ value }) => {
      this.bubbleT = rr(1, 2.5);
      this.fire('sfx', (v) => (value ? S.submerge(v) : S.surfaceGasp(v)), { priority: 2 });
    });

    // ── tools & harvesting ──
    ev.on('player:swing', ({ item }) => this.fire('sfx', (v) => S.swing(v, item), { priority: 2 }));
    ev.on('harvest:hit', ({ kind, position, material }) => {
      this.lastMaterial.set(kind, material);
      this.fire('sfx', (v) => S.harvestHit(v, material, kind), this.at(position, 2, 4, 0.2));
    });
    ev.on('harvest:done', ({ kind, position }) => {
      const mat = this.lastMaterial.get(kind) ?? guessMaterial(kind);
      const tree = /tree|palm|trunk|jungle/.test(kind.toLowerCase());
      this.fire('sfx', (v) => {
        if (mat === 'wood') {
          if (tree) S.treeFall(v, /palm/.test(kind));
          else { S.chopWood(v, kind); S.plantDone(v); }
        } else if (mat === 'stone') S.rockCrumble(v);
        else if (mat === 'plant') S.plantDone(v);
        else S.fleshHit(v);
      }, this.at(position, 2, 8, 0.35));
    });

    // ── inventory & crafting ──
    ev.on('item:pickup', ({ item, count }) => {
      if (item === 'sun_shard') {
        this.fire('ui', (v) => S.shardPickup(v), { priority: 3 });
        return;
      }
      if (this.throttle('pickup', 0.07)) return;
      this.fire('ui', (v) => S.pickup(v, count), { priority: 3 });
    });
    ev.on('item:crafted', () => this.fire('ui', (v) => S.crafted(v), { priority: 3 }));
    ev.on('item:equipped', ({ item }) => {
      if (item) this.fire('sfx', (v) => S.equip(v), { priority: 2 });
    });
    ev.on('build:placed', ({ position }) => this.fire('sfx', (v) => S.placed(v), this.at(position, 2, 4, 0.25)));

    // ── survival ──
    ev.on('player:eat', ({ item }) => this.fire('sfx', (v) => S.eat(v, item), { priority: 2 }));
    ev.on('player:drink', ({ amount }) => this.fire('sfx', (v) => S.drink(v, amount), { priority: 2 }));
    ev.on('player:damaged', ({ amount, source }) => {
      if (this.throttle('hurt', 0.3)) return;
      this.fire('sfx', (v) => S.hurt(v, amount, source), { priority: 3 });
    });
    ev.on('player:died', () => this.fire('sfx', (v) => S.died(v), { priority: 3 }));

    // ── story & UI feedback ──
    ev.on('quest:updated', () => {
      if (this.throttle('quest', 0.5)) return;
      this.fire('ui', (v) => S.questUpdated(v), { priority: 3, wet: 0.3 });
    });
    ev.on('quest:completed', () => this.fire('ui', (v) => S.questCompleted(v), { priority: 3, wet: 0.35 }));
    ev.on('lore:found', () => this.fire('ui', (v) => S.loreReveal(v), { priority: 3, wet: 0.4 }));
    ev.on('toast', ({ kind }) => {
      if (this.throttle('toast', 0.12)) return;
      this.fire('ui', (v) => S.toastTick(v, kind), { priority: 3 });
    });
    ev.on('ui:selectSlot', () => {
      if (this.throttle('slot', 0.04)) return;
      this.fire('ui', (v) => S.uiClick(v), { priority: 3, gain: 0.6 });
    });
    ev.on('ui:moveSlot', () => this.fire('ui', (v) => S.equip(v), { priority: 3, gain: 0.7 }));
    ev.on('ui:dropSlot', () => this.fire('ui', (v) => S.equip(v), { priority: 3, gain: 0.9 }));
    ev.on('ui:modal', ({ open }) => {
      if (this.throttle('modal', 0.08)) return;
      this.fire('ui', (v) => S.uiPanel(v, open), { priority: 3 });
    });
    ev.on('game:win', () => {
      this.fire('sfx', (v) => S.shipHorn(v), { priority: 3, delay: 2.5, wet: 0.6 });
      this.fire('sfx', (v) => S.shipHorn(v), { priority: 3, delay: 8, wet: 0.7, gain: 0.8 });
    });

    // ── creatures ──
    ev.on('creature:alert', ({ kind, position }) => this.fire('sfx', (v) => S.creatureAlert(v, kind), this.at(position, 1, 5, 0.25)));
    ev.on('creature:attack', ({ kind, position }) => this.fire('sfx', (v) => S.creatureAttack(v, kind), this.at(position, 2, 5, 0.2)));
    ev.on('creature:died', ({ kind, position }) => this.fire('sfx', (v) => S.creatureDied(v, kind), this.at(position, 2, 5, 0.25)));

    // ── DOM UI clicks & hovers ──
    const clickable = 'button, [role="button"], a[href], .btn, [data-sfx="click"], input[type="range"], input[type="checkbox"], select';
    ctx.uiRoot.addEventListener('click', (e) => {
      const el = (e.target as Element | null)?.closest?.(clickable);
      if (el) this.fire('ui', (v) => S.uiClick(v), { priority: 3 });
    }, { capture: true });
    ctx.uiRoot.addEventListener('pointerover', (e) => {
      const el = (e.target as Element | null)?.closest?.('button, [role="button"], .btn, [data-sfx="hover"]') ?? null;
      if (el === this.hovered) return;
      this.hovered = el;
      if (el && !this.throttle('hover', 0.05)) this.fire('ui', (v) => S.uiHover(v), { priority: 0 });
    }, { capture: true });
  }

  private fire(bus: BusName, build: (v: Vox) => void, o?: PlayOptions): void {
    this.engine?.play(bus, build, o);
  }

  private at(pos: THREEVec, priority: number, ref: number, wet: number): PlayOptions {
    return { pos: { x: pos.x, y: pos.y + 0.5, z: pos.z }, priority, ref, wet };
  }

  /** True if `key` fired less than `gap` seconds ago (and records now otherwise). */
  private throttle(key: string, gap: number): boolean {
    const now = performance.now() / 1000;
    if (now - (this.last[key] ?? -1e9) < gap) return true;
    this.last[key] = now;
    return false;
  }

  update(dt: number): void {
    const engine = this.engine;
    if (!engine?.running) return;
    const st = this.ctx.state;
    const ac = engine.ac!;

    // Breath bubbles while submerged.
    if (st.player.underwater && st.player.alive) {
      this.bubbleT -= dt;
      if (this.bubbleT <= 0) {
        this.bubbleT = rr(2.5, 5);
        this.fire('sfx', (v) => S.bubbles(v, v.t, Math.floor(rr(6, 12)), 0.7, 250, 900, 0.07), { priority: 1 });
      }
    }

    // Held torch crackle.
    const torchOn = st.player.torchLit && st.player.alive && !st.player.underwater;
    if (torchOn && !this.torch) this.torch = new FireBed(ac, engine.buses.sfx, null, 0.45);
    if (this.torch) {
      this.torch.set(torchOn ? 0.3 : 0, 0.3);
      this.torch.tick(ac.currentTime);
      if (!torchOn && !this.torch.running) {
        this.torch.dispose();
        this.torch = null;
      }
    }

    // Campfires: keep the nearest few crackling in 3D.
    this.fireT -= dt;
    if (this.fireT <= 0) {
      this.fireT = 0.5;
      this.syncFires(engine);
    }
    this.popT -= dt;
    if (this.popT <= 0) {
      this.popT = rr(0.6, 2.5);
      const near = this.nearestFire();
      if (near && near.d < 15 && chance(0.7)) {
        this.fire('sfx', (v) => S.firePop(v), { pos: near.p, ref: 1.5, priority: 0 });
      }
    }
  }

  private nearestFire(): { p: THREEVec; d: number } | null {
    const pp = this.ctx.state.player.position;
    let best: { p: THREEVec; d: number } | null = null;
    for (const f of this.ctx.state.campfires) {
      const d = Math.hypot(f.x - pp.x, f.y - pp.y, f.z - pp.z);
      if (!best || d < best.d) best = { p: f, d };
    }
    return best;
  }

  private syncFires(engine: AudioEngine): void {
    const ac = engine.ac!;
    const pp = this.ctx.state.player.position;
    const list = this.ctx.state.campfires
      .map((f) => ({ f, d: Math.hypot(f.x - pp.x, f.y - pp.y, f.z - pp.z) }))
      .filter((e) => e.d < FIRE_RANGE)
      .sort((a, b) => a.d - b.d)
      .slice(0, MAX_FIRES);
    const keep = new Set<string>();
    for (const { f } of list) {
      const key = `${Math.round(f.x * 2)},${Math.round(f.z * 2)}`;
      keep.add(key);
      let bed = this.fires.get(key);
      if (!bed) {
        bed = new FireBed(ac, engine.buses.sfx, this.ctx.quality.level === 'low' ? 'equalpower' : 'HRTF');
        bed.setPosition(f.x, f.y + 0.4, f.z);
        this.fires.set(key, bed);
      }
      bed.set(1, 0.8);
    }
    for (const [key, bed] of this.fires) {
      if (!keep.has(key)) bed.set(0, 0.6);
      bed.tick(ac.currentTime);
      if (!keep.has(key) && !bed.running) {
        bed.dispose();
        this.fires.delete(key);
      }
    }
  }

  /** Debug/testing: number of active fire loops. */
  get fireCount(): number {
    return this.fires.size;
  }
}
