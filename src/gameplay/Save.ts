import type { Game, GameContext } from '../core/Game';
import type { System } from '../core/System';
import type { PlayerController } from '../player/PlayerController';
import { LEGACY_SAVE_KEY, readSave } from '../core/legacyStorage';

export const SAVE_KEY = 'velmora.save.v1';
const AUTOSAVE_SECONDS = 60;

interface SaveFile {
  version: 1;
  savedAt: number;
  data: Record<string, unknown>;
}

interface WorldSave {
  player: { x: number; y: number; z: number; yaw: number; pitch: number };
  time: { hours: number; day: number };
}

/** Anything with a `reset()` that puts it back to the start of a run. */
interface Resettable { reset(): void }

/** Systems holding run-scoped state; each has a `reset()` back to a fresh run. */
const RUN_SYSTEMS = ['props', 'vegetation', 'weather', 'creatures', 'building', 'inventory', 'survival', 'quests', 'murals'];

/**
 * Persists the run to localStorage through `Game.saveAll()` / `loadAll()`.
 * Every system with `save()`/`load()` takes part; this system itself stores
 * the player position and the time of day.
 *
 * Title-screen API (via `ctx.get<Save>('save')`):
 *   hasSave()       is there a save to continue?
 *   continueGame()  load it into the running game (returns false if missing/corrupt)
 *   newGame()       reset every system to a fresh run and delete the old save
 *   saveNow()       write immediately (also runs every 60 s and after sleeping)
 */
export class Save implements System {
  readonly name = 'save';
  private ctx!: GameContext;
  private timer = 0;
  /** Suppresses autosave until the player has actually started or continued. */
  private armed = false;

  constructor(private readonly game: Game) {}

  init(ctx: GameContext): void {
    this.ctx = ctx;
    const ev = ctx.events;
    ev.on('game:start', () => { this.armed = true; this.timer = 0; });
    // Wait for the sleep fade to finish so the saved time is the new morning.
    ev.on('player:sleep', () => setTimeout(() => this.saveNow(), 50));
    ev.on('game:win', () => this.saveNow());
    const flush = () => { if (document.visibilityState === 'hidden') this.saveNow(); };
    document.addEventListener('visibilitychange', flush);
    window.addEventListener('pagehide', () => this.saveNow());
  }

  hasSave(): boolean {
    return this.read() !== null;
  }

  /** Timestamp (ms) of the stored save, or null. */
  savedAt(): number | null {
    return this.read()?.savedAt ?? null;
  }

  private read(): SaveFile | null {
    try {
      const raw = readSave(SAVE_KEY);
      if (!raw) return null;
      const f = JSON.parse(raw) as SaveFile;
      if (!f || f.version !== 1 || typeof f.data !== 'object' || f.data === null) return null;
      return f;
    } catch {
      return null;
    }
  }

  /** Write the current run. Returns false when storage is unavailable or the player can't be saved right now. */
  saveNow(): boolean {
    const { state, events } = this.ctx;
    if (!state.started || !state.player.alive) return false;
    try {
      const file: SaveFile = { version: 1, savedAt: Date.now(), data: this.game.saveAll() };
      localStorage.setItem(SAVE_KEY, JSON.stringify(file));
      localStorage.removeItem(LEGACY_SAVE_KEY); // superseded by the save just written
    } catch (err) {
      console.warn('[save] could not write save', err);
      return false;
    }
    this.timer = 0;
    events.emit('game:saved', {});
    return true;
  }

  continueGame(): boolean {
    const f = this.read();
    if (!f) return false;
    try {
      // Start from a fresh run so slices missing from the save don't keep stale state.
      this.resetRun();
      this.game.loadAll(f.data);
    } catch (err) {
      console.warn('[save] corrupt save, starting fresh', err);
      this.newGame();
      return false;
    }
    this.armed = true;
    this.timer = 0;
    this.ctx.events.emit('screen:fade', { to: 0, seconds: 1.2 });
    this.ctx.events.emit('game:loaded', { fresh: false });
    return true;
  }

  newGame(): void {
    const { events } = this.ctx;
    try { localStorage.removeItem(SAVE_KEY); localStorage.removeItem(LEGACY_SAVE_KEY); } catch { /* ignore */ }
    this.resetRun();
    this.timer = 0;
    events.emit('screen:fade', { to: 0, seconds: 0.8 });
    events.emit('game:loaded', { fresh: true });
  }

  /** Put every run-scoped system, the clock and the player back to the start of a run. */
  private resetRun(): void {
    const { state, world } = this.ctx;
    for (const name of RUN_SYSTEMS) {
      const s = this.ctx.get(name) as unknown as Partial<Resettable> | undefined;
      s?.reset?.();
    }
    state.time.hours = 7.5;
    state.time.day = 1;
    state.player.torchLit = false;
    const spawn = world.landmarks.spawn;
    const pc = this.ctx.get<PlayerController>('player');
    pc?.teleport(spawn.x, spawn.y + 0.5, spawn.z);
    state.player.yaw = 0;
    state.player.pitch = 0;
  }

  update(dt: number): void {
    const { state } = this.ctx;
    if (!this.armed || state.paused || !state.started || !state.player.alive) return;
    this.timer += dt;
    if (this.timer >= AUTOSAVE_SECONDS) this.saveNow();
  }

  // ── own slice: player transform + clock ───────────────────────────────────
  save(): WorldSave {
    const { state } = this.ctx;
    const p = state.player;
    return {
      player: { x: p.feet.x, y: p.feet.y, z: p.feet.z, yaw: p.yaw, pitch: p.pitch },
      time: { hours: state.time.hours, day: state.time.day },
    };
  }

  load(data: unknown): void {
    const d = (data ?? {}) as Partial<WorldSave>;
    const { state, world } = this.ctx;
    const ok = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
    if (d.time && ok(d.time.hours) && ok(d.time.day)) {
      state.time.hours = ((d.time.hours % 24) + 24) % 24;
      state.time.day = Math.max(1, Math.floor(d.time.day));
    }
    const p = d.player;
    const pc = this.ctx.get<PlayerController>('player');
    // Building.load() may already have put the player on a raft; don't pull them off it.
    if (p && ok(p.x) && ok(p.y) && ok(p.z) && pc && !pc.frozen) {
      const y = Math.max(p.y, world.heightAt(p.x, p.z));
      pc.teleport(p.x, y + 0.05, p.z);
      if (ok(p.yaw)) state.player.yaw = p.yaw;
      if (ok(p.pitch)) state.player.pitch = p.pitch;
    }
  }
}
