import type { GameContext } from '../core/Game';
import type { System } from '../core/System';
import type { THREEVec } from '../core/Events';
import { listen, type AudioEngine, type BusName, type PlayOptions } from './AudioEngine';
import type { Vox } from './dsp';
import { rr, chance } from './dsp';
import { FireBed } from './beds';
import * as S from './sounds';

type Material = 'wood' | 'stone' | 'plant' | 'flesh';

/** Best guess of a harvest node's material from its kind id. */
function guessMaterial(kind: string): Material {
  const k = (kind ?? '').toLowerCase();
  if (/rock|stone|boulder|flint|ore|cliff/.test(k)) return 'stone';
  if (/bush|grass|fiber|berry|plant|fern|leaf|reed/.test(k)) return 'plant';
  if (/boar|crab|fish|meat|stalker|flesh|animal/.test(k)) return 'flesh';
  return 'wood';
}

const MAX_FIRES = 4;
/** Creature vocals farther than this are inaudible anyway; skip them. */
const VOCAL_RANGE = 90;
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
  private lastHit = -1e9;
  private readonly lastVocal = new Map<string, number>();
  private readonly pending: Array<{ kind: string; what: 'alert' | 'died'; at: number; pos: THREEVec }> = [];
  private onRaft = false;
  private raftT = 0;
  private oxygenLow = false;
  private heartT = 0;
  private beaconPos: THREEVec | null = null;
  private beacon: FireBed | null = null;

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
    listen(ev, 'player:footstep', ({ surface, sprint }) => {
      this.stepSide = -this.stepSide;
      if (surface === 'water' && st.player.inWater) {
        this.fire('sfx', (v) => S.swimStroke(v, st.player.underwater), { priority: 2, gain: sprint ? 1.2 : 1 });
      } else {
        this.fire('sfx', (v) => S.footstep(v, surface ?? 'dirt', !!sprint), { priority: 2, pan: this.stepSide * 0.08, gain: 0.9 });
      }
    });
    listen(ev, 'player:jump', ({ position = st.player.position }) => {
      const surface = ctx.world?.surfaceAt(position.x, position.z) ?? 'dirt';
      this.fire('sfx', (v) => {
        S.jump(v);
        if (!st.player.inWater) S.footstep(v, surface, true, 0.45);
      }, { priority: 2 });
    });
    listen(ev, 'player:tired', () => this.fire('sfx', (v) => S.exhale(v), { priority: 2 }));
    listen(ev, 'player:land', ({ surface, velocity }) => {
      this.fire('sfx', (v) => S.land(v, surface ?? 'dirt', velocity ?? 5), { priority: 2 });
    });
    listen(ev, 'player:enterWater', () => {
      if (this.throttle('splash', 0.3)) return;
      const k = Math.max(0.35, Math.min(1, Math.abs(st.player.velocity.y) / 8 + 0.3));
      this.fire('sfx', (v) => S.splashIn(v, k), { priority: 2 });
    });
    listen(ev, 'player:exitWater', () => {
      if (this.throttle('splashOut', 0.5)) return;
      this.fire('sfx', (v) => S.splashOut(v), { priority: 2 });
    });
    listen(ev, 'player:underwater', ({ value }) => {
      this.bubbleT = rr(1, 2.5);
      this.fire('sfx', (v) => (value ? S.submerge(v) : S.surfaceGasp(v)), { priority: 2 });
    });

    // ── tools & harvesting ──
    listen(ev, 'player:swing', ({ item }) => this.fire('sfx', (v) => S.swing(v, item), { priority: 2 }));
    listen(ev, 'player:hit', ({ kind, material, position }) => {
      this.lastHit = performance.now();
      if (material !== 'none' && material !== 'metal') this.lastMaterial.set(kind, material);
      this.fire('sfx', (v) => S.hitMaterial(v, material, kind), this.at(position, 2, 4, 0.2));
    });
    listen(ev, 'harvest:hit', ({ kind, position, material }) => {
      this.lastMaterial.set(kind, material);
      // Interaction already voiced this swing through 'player:hit'.
      if (performance.now() - this.lastHit < 120) return;
      this.fire('sfx', (v) => S.harvestHit(v, material, kind), this.at(position, 2, 4, 0.2));
    });
    // A tool snapping: a hard crack of stone on wood.
    listen(ev, 'tool:broken', () => this.fire('sfx', (v) => S.harvestHit(v, 'stone', 'tool'), { priority: 3, gain: 1.4 }));
    listen(ev, 'harvest:done', ({ kind = '', position }) => {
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
    listen(ev, 'item:pickup', ({ item, count }) => {
      // Shards are voiced by 'shard:collected' (with the music stinger).
      if (item === 'sun_shard') return;
      if (this.throttle('pickup', 0.07)) return;
      this.fire('ui', (v) => S.pickup(v, count), { priority: 3 });
    });
    listen(ev, 'item:crafted', () => this.fire('ui', (v) => S.crafted(v), { priority: 3 }));
    listen(ev, 'item:equipped', ({ item }) => {
      if (item) this.fire('sfx', (v) => S.equip(v), { priority: 2 });
    });
    listen(ev, 'build:placed', ({ position }) => this.fire('sfx', (v) => S.placed(v), this.at(position, 2, 4, 0.25)));

    // ── survival ──
    listen(ev, 'player:eat', ({ item }) => this.fire('sfx', (v) => S.eat(v, item), { priority: 2 }));
    listen(ev, 'player:drink', ({ amount }) => this.fire('sfx', (v) => S.drink(v, amount ?? 20), { priority: 2 }));
    listen(ev, 'player:damaged', ({ amount, source }) => {
      if (this.throttle('hurt', 0.3)) return;
      this.fire('sfx', (v) => S.hurt(v, amount ?? 10, source ?? ''), { priority: 3 });
    });
    listen(ev, 'player:block', () => this.fire('sfx', (v) => S.hitMaterial(v, 'wood', 'block'), { priority: 3, gain: 1.3 }));
    listen(ev, 'player:died', () => this.fire('sfx', (v) => S.died(v), { priority: 3 }));

    // ── story & UI feedback ──
    listen(ev, 'quest:updated', () => {
      if (this.throttle('quest', 0.5)) return;
      this.fire('ui', (v) => S.questUpdated(v), { priority: 3, wet: 0.3 });
    });
    listen(ev, 'quest:completed', () => this.fire('ui', (v) => S.questCompleted(v), { priority: 3, wet: 0.35 }));
    listen(ev, 'lore:found', () => this.fire('ui', (v) => S.loreReveal(v), { priority: 3, wet: 0.4 }));
    listen(ev, 'toast', ({ kind }) => {
      if (this.throttle('toast', 0.12)) return;
      this.fire('ui', (v) => S.toastTick(v, kind), { priority: 3 });
    });
    listen(ev, 'ui:selectSlot', () => {
      if (this.throttle('slot', 0.04)) return;
      this.fire('ui', (v) => S.uiClick(v), { priority: 3, gain: 0.6 });
    });
    listen(ev, 'ui:moveSlot', () => this.fire('ui', (v) => S.equip(v), { priority: 3, gain: 0.7 }));
    listen(ev, 'ui:dropSlot', () => this.fire('ui', (v) => S.equip(v), { priority: 3, gain: 0.9 }));
    listen(ev, 'ui:modal', ({ open }) => {
      if (this.throttle('modal', 0.08)) return;
      this.fire('ui', (v) => S.uiPanel(v, open), { priority: 3 });
    });
    listen(ev, 'shard:collected', () => this.fire('ui', (v) => S.shardPickup(v), { priority: 3, wet: 0.3 }));
    listen(ev, 'item:dropped', ({ item, position }) => {
      if (this.throttle('drop', 0.05)) return;
      this.fire('sfx', (v) => S.itemDrop(v, item), this.at(position, 2, 3, 0.15));
    });
    listen(ev, 'torch:toggled', ({ lit }) => this.fire('sfx', (v) => (lit ? S.torchIgnite(v) : S.torchSnuff(v)), { priority: 2 }));
    listen(ev, 'raft:board', () => {
      this.onRaft = true;
      this.raftT = rr(1, 2);
      this.fire('sfx', (v) => S.raftBoard(v), { priority: 2 });
    });
    listen(ev, 'raft:disembark', () => {
      this.onRaft = false;
      this.fire('sfx', (v) => S.raftDisembark(v), { priority: 2 });
    });
    listen(ev, 'player:oxygen', ({ low }) => {
      this.oxygenLow = low;
      this.heartT = 0;
    });
    listen(ev, 'beacon:lit', ({ position }) => {
      this.beaconPos = { x: position.x, y: position.y + 2, z: position.z };
      this.fire('sfx', (v) => S.beaconIgnite(v), { pos: this.beaconPos, ref: 25, priority: 3, wet: 0.5 });
    });
    listen(ev, 'rescue:ship', ({ position }) => {
      const pos = { x: position.x, y: position.y + 10, z: position.z };
      this.fire('sfx', (v) => S.shipHorn(v), { pos, ref: 70, priority: 3, wet: 0.6, delay: 0.8 });
      this.fire('sfx', (v) => S.shipHorn(v), { pos, ref: 70, priority: 3, wet: 0.7, delay: 6.5, gain: 0.85 });
    });
    listen(ev, 'game:loaded', () => {
      this.onRaft = false;
      this.oxygenLow = false;
      this.beaconPos = null;
      // A save with the beacon already burning never emits 'beacon:lit':
      // bring the summit fire loop back quietly (no ignition roar).
      if (st.quest.id === 'rescued') {
        const b = this.ctx.get<System & { pointsOfInterest(): Record<string, THREEVec> }>('quests')?.pointsOfInterest?.().beaconSocket
          ?? ctx.world?.landmarks.beaconSocket ?? ctx.world?.landmarks.beacon;
        if (b) this.beaconPos = { x: b.x, y: b.y + 2, z: b.z };
      }
    });

    // ── creatures ──
    // 'creature:vocal' is the main creature voice. Alerts and deaths usually
    // come with a vocal in the same frame, so their generic calls wait a frame
    // and only play if no vocal from that kind turned up.
    listen(ev, 'creature:vocal', ({ kind, sound, position }) => {
      if (!position || !kind) return;
      const p = st.player.position;
      if (Math.hypot(position.x - p.x, position.y - p.y, position.z - p.z) > VOCAL_RANGE) return;
      this.lastVocal.set(kind, performance.now());
      const ref = /bat/.test(kind) ? 2 : /crab/.test(kind) ? 1.5 : /gull/.test(kind) ? 8 : /bird/.test(kind) ? 5 : 5;
      this.fire('sfx', (v) => S.creatureVocal(v, kind, sound), this.at(position, sound === 'death' ? 2 : 1, ref, 0.25));
    });
    listen(ev, 'creature:alert', ({ kind, position }) => this.defer(kind, position, 'alert'));
    listen(ev, 'creature:attack', ({ kind, position }) => this.fire('sfx', (v) => S.creatureAttack(v, kind), this.at(position, 2, 5, 0.2)));
    listen(ev, 'creature:died', ({ kind, position }) => this.defer(kind, position, 'died'));
    listen(ev, 'player:knockback', ({ x, y, z }) => {
      if (this.throttle('knock', 0.3)) return;
      const k = Math.hypot(x ?? 0, y ?? 0, z ?? 0) / 7;
      this.fire('sfx', (v) => S.knockback(v, k), { priority: 2 });
    });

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

  private defer(kind: string, position: THREEVec | undefined, what: 'alert' | 'died'): void {
    if (this.pending.length > 16 || !position) return;
    this.pending.push({ kind, what, at: performance.now(), pos: { x: position.x, y: position.y, z: position.z } });
  }

  /** Play deferred alert/death calls that no creature vocal covered. */
  private flushPending(): void {
    const now = performance.now();
    for (let i = this.pending.length - 1; i >= 0; i--) {
      const e = this.pending[i];
      if (now - e.at < 60) continue;
      this.pending.splice(i, 1);
      if (now - (this.lastVocal.get(e.kind) ?? -1e9) < 500) continue;
      const kind = e.kind;
      if (e.what === 'alert') this.fire('sfx', (v) => S.creatureAlert(v, kind), this.at(e.pos, 1, 5, 0.25));
      else this.fire('sfx', (v) => S.creatureDied(v, kind), this.at(e.pos, 2, 5, 0.25));
    }
  }

  private fire(bus: BusName, build: (v: Vox) => void, o?: PlayOptions): void {
    this.engine?.play(bus, build, o);
  }

  /** Positional options; a missing position falls back to the player's. */
  private at(pos: THREEVec | undefined, priority: number, ref: number, wet: number): PlayOptions {
    const p = pos ?? this.ctx.state.player.position;
    return { pos: { x: p.x, y: p.y + 0.5, z: p.z }, priority, ref, wet };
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

    if (this.pending.length) this.flushPending();

    // Low oxygen: a heartbeat that quickens as you stay down.
    if (this.oxygenLow && st.player.underwater && st.player.alive) {
      this.heartT -= dt;
      if (this.heartT <= 0) {
        this.heartT = 0.78;
        this.fire('direct', (v) => S.heartbeat(v), { priority: 3 });
      }
    }

    // Riding the raft: water lapping at the logs, the odd creak of the lashings.
    if (this.onRaft && st.player.alive) {
      this.raftT -= dt;
      if (this.raftT <= 0) {
        this.raftT = rr(1.2, 3.2);
        this.fire('sfx', (v) => {
          S.raftLap(v, v.t, rr(0.12, 0.25));
          if (chance(0.35)) S.raftCreak(v, v.t + rr(0.1, 0.4), 0.1);
        }, { priority: 1, pan: rr(-0.6, 0.6) });
      }
    }

    // The lit beacon roars on the summit (audible from well down the slopes).
    if (this.beaconPos) {
      const b = this.beaconPos;
      const d = Math.hypot(b.x - st.player.position.x, b.y - st.player.position.y, b.z - st.player.position.z);
      const want = d < 220;
      if (want && !this.beacon) {
        this.beacon = new FireBed(ac, engine.buses.sfx, this.ctx.quality.level === 'low' ? 'equalpower' : 'HRTF', 1.8, 6);
        this.beacon.setPosition(b.x, b.y, b.z);
      }
      if (this.beacon) {
        this.beacon.set(want ? 0.9 : 0, 2);
        this.beacon.tick(ac.currentTime);
        if (!want && !this.beacon.running) {
          this.beacon.dispose();
          this.beacon = null;
        }
      }
    } else if (this.beacon) {
      this.beacon.dispose();
      this.beacon = null;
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

  /** Debug/testing: the summit beacon is burning (its loop plays when in range). */
  get beaconBurning(): boolean {
    return !!this.beaconPos;
  }

  /** Debug/testing: number of active fire loops. */
  get fireCount(): number {
    return this.fires.size;
  }
}
