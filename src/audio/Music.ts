import type { GameContext } from '../core/Game';
import type { System } from '../core/System';
import { listen, type AudioEngine } from './AudioEngine';
import { Composer, type Mood } from './Composer';
import { creatureClass } from './sounds';

const LOOKAHEAD = 0.35;
/** Seconds of quiet after the last threat before the danger layer decays. */
const DANGER_HOLD = { alert: 12, attack: 16 };
const THREAT_RANGE = 60;

/**
 * Adaptive score: title theme before 'game:start', calm exploration by day,
 * sparse and eerie at night, a danger layer on creature alerts, stingers for
 * discoveries, and a triumphant finale on 'game:win'.
 */
export class Music implements System {
  readonly name = 'music';
  private ctx!: GameContext;
  private engine: AudioEngine | undefined;
  composer: Composer | null = null;
  private dangerHold = 0;
  private silentHold = 0;
  private won = false;
  /** Seconds until the finale starts after the beacon climax (0 = none pending). */
  private finaleIn = 0;

  init(ctx: GameContext): void {
    this.ctx = ctx;
    this.engine = ctx.get<AudioEngine>('audio');
    if (!this.engine) return;
    this.engine.onReady((ac) => {
      this.composer = new Composer(ac, this.engine!.buses.music, this.engine!.hallReverb, ctx.quality.level === 'low');
      this.composer.setMood(this.desiredMood(), true);
      this.composer.start(ac.currentTime + 0.3);
    });
    const ev = ctx.events;
    listen(ev, 'game:start', () => this.composer?.setMood(this.desiredMood()));
    listen(ev, 'creature:alert', ({ kind, position }) => this.threat(kind, position, DANGER_HOLD.alert));
    listen(ev, 'creature:attack', ({ kind, position }) => this.threat(kind, position, DANGER_HOLD.attack));
    listen(ev, 'player:damaged', ({ source }) => {
      if (/boar|stalker|creature|bite/.test(source ?? '')) this.raiseDanger(DANGER_HOLD.attack);
    });
    listen(ev, 'creature:died', () => {
      this.dangerHold = Math.min(this.dangerHold, 4);
    });
    listen(ev, 'lore:found', () => this.composer?.stinger('discovery'));
    listen(ev, 'shard:collected', ({ total }) => this.composer?.stinger('shard', undefined, total));
    listen(ev, 'beacon:lit', () => {
      // Climax now, the finale once it has rung out (game:win follows ~14 s later).
      if (this.won) return;
      this.won = true;
      this.dangerHold = 0;
      this.composer?.setDanger(0);
      this.composer?.setMood('silent', true);
      this.composer?.stinger('beacon');
      this.finaleIn = 6.5;
    });
    listen(ev, 'game:loaded', () => this.reset());
    listen(ev, 'game:explore', () => this.reset());
    listen(ev, 'player:died', () => {
      this.dangerHold = 0;
      this.composer?.setDanger(0);
      this.composer?.stinger('death');
      this.silentHold = 14;
      this.composer?.setMood('silent', true);
    });
    listen(ev, 'player:respawn', () => {
      this.silentHold = Math.min(this.silentHold, 3);
    });
    listen(ev, 'game:win', () => {
      // Normally the beacon already started the finale; this covers a win without it.
      if (this.won) return;
      this.won = true;
      this.dangerHold = 0;
      this.composer?.setDanger(0);
      this.composer?.setMood('finale', true);
    });
  }

  private threat(kind: string, pos: { x: number; y: number; z: number } | undefined, hold: number): void {
    if (!pos) return;
    const c = creatureClass(kind);
    if (c !== 'boar' && c !== 'stalker' && c !== 'other') return;
    const p = this.ctx.state.player.position;
    if (Math.hypot(pos.x - p.x, pos.z - p.z) > THREAT_RANGE) return;
    this.raiseDanger(hold);
  }

  private raiseDanger(hold: number): void {
    if (!this.ctx.state.player.alive || this.won) return;
    this.dangerHold = Math.max(this.dangerHold, hold);
    if (this.composer && this.composer.dangerLevel < 1) this.composer.setDanger(1);
  }

  /** A loaded save or new game: drop any danger, silence or finale state. */
  private reset(): void {
    this.won = false;
    this.finaleIn = 0;
    this.dangerHold = 0;
    this.silentHold = 0;
    this.composer?.setDanger(0);
    this.composer?.setMood(this.desiredMood(), true);
  }

  private desiredMood(): Mood {
    const st = this.ctx.state;
    if (!st.started) return 'title';
    if (this.finaleIn > 0) return 'silent';
    if (this.silentHold > 0 || !st.player.alive) return 'silent';
    if (this.won && this.composer?.mood === 'finale') return 'finale';
    return st.time.daylight < 0.3 ? 'night' : 'day';
  }

  update(dt: number): void {
    const c = this.composer;
    const e = this.engine;
    if (!c || !e?.running) return;
    if (this.silentHold > 0) this.silentHold -= dt;
    if (this.finaleIn > 0) {
      this.finaleIn -= dt;
      if (this.finaleIn <= 0) {
        this.finaleIn = 0;
        c.setMood('finale', true);
      }
    }
    if (this.dangerHold > 0) {
      this.dangerHold -= dt;
      if (this.dangerHold <= 0 && c.dangerLevel > 0) c.setDanger(0);
    }
    if (c.mood !== 'finale') {
      const m = this.desiredMood();
      if (m !== c.mood) c.setMood(m);
    }
    const now = e.ac!.currentTime;
    c.schedule(now + LOOKAHEAD);
    c.prune(now);
  }

  dispose(): void {
    this.composer?.dispose();
    this.composer = null;
  }
}
