import * as THREE from 'three';
import type { GameContext } from '../core/Game';
import type { System } from '../core/System';
import type { THREEVec, EventBus, GameEvents } from '../core/Events';
import { Vox, makeSpace, audioTier, type AudioTier } from './dsp';
import { makePanner, setPannerPos } from './beds';

/** `direct` bypasses the underwater muffle (heard *as* underwater / inside your head). */
export type BusName = 'sfx' | 'amb' | 'music' | 'ui' | 'direct';

export interface PlayOptions {
  /** World position: the voice is spatialized with a PannerNode. */
  pos?: THREEVec;
  /** Distance at which attenuation starts (m). */
  ref?: number;
  rolloff?: number;
  /** 0 = ambient/birds, 1 = world, 2 = player actions, 3 = critical/UI. */
  priority?: number;
  /** Extra reverb send (0..1). */
  wet?: number;
  gain?: number;
  /** Force cheap equal-power panning even on high quality. */
  cheap?: boolean;
  /** Delay before the voice starts (s). */
  delay?: number;
  /** Stereo position for non-positional voices (-1..1). */
  pan?: number;
}

interface Active {
  v: Vox;
  nodes: AudioNode[];
  priority: number;
  bus: BusName;
}

/**
 * Subscribe an audio handler that tolerates malformed payloads: a missing
 * payload becomes `{}`, and a handler that still fails (a missing field
 * reaching an AudioParam, say) only skips its sound with a warning instead of
 * throwing into the event bus.
 */
export function listen<K extends keyof GameEvents>(bus: EventBus, type: K, fn: (payload: GameEvents[K]) => void): void {
  bus.on(type, (payload) => {
    try {
      fn((payload ?? {}) as GameEvents[K]);
    } catch (err) {
      console.warn(`[audio] ignored malformed '${String(type)}' payload`, err);
    }
  });
}

/** Perceptual slider curve: 0..1 slider -> linear gain. */
const curve = (x: number): number => Math.max(0, Math.min(1, x)) ** 2;

/** Trim so the three layers sit together at equal slider positions. */
const TRIM = { sfx: 0.9, amb: 0.75, music: 0.55, ui: 0.8 };

/** [total voices, ambient (priority 0) voices] per tier. */
const VOICES: Record<AudioTier, [number, number]> = { high: [40, 10], medium: [32, 8], low: [24, 5] };

/**
 * Owns the AudioContext and the mix:
 *
 *   sfx ─┬─ world ─ muffle(LPF) ─ pause duck ──────────┐
 *   amb ─┘   └ sends ─ send muffle ─┐                   │
 *   music ───┬─ hall send ──────────┴─ space (conv) ────┼─ master ─ glue comp ─ limiter ─ out
 *            └──────────────────────────────────────────┤
 *   direct: underwater bed (bypasses muffle) ───────────┤
 *   ui (never muffled) ─────────────────────────────────┘
 *
 * The context is created (or resumed) on the first user gesture or
 * 'game:start'. Other audio systems register `onReady` callbacks.
 */
export class AudioEngine implements System {
  readonly name = 'audio';
  ac: AudioContext | null = null;
  private ctx!: GameContext;

  master!: GainNode;
  /** Final post-limiter output (tap it with an AnalyserNode for metering/tests). */
  output!: GainNode;
  buses!: Record<BusName, GainNode>;
  /** Bypasses the underwater muffle (for sounds heard *as* underwater). */
  direct!: GainNode;
  /** Reverb send for world sounds (muffled underwater before it reaches the room). */
  worldReverb!: GainNode;
  /** Reverb send for music (the same convolver, a larger share of it). */
  hallReverb!: GainNode;
  private sendMuffle!: BiquadFilterNode;
  private world!: GainNode;
  private muffle!: BiquadFilterNode;
  private muffleBoost!: BiquadFilterNode;
  private pauseDuck!: GainNode;
  /** Follows 'screen:fade': the world sinks away while the screen is black. */
  private fadeGain!: GainNode;

  private active: Active[] = [];
  private readyFns: Array<(ac: AudioContext) => void> = [];
  private maxVoices = 40;
  /** Cap on priority-0 (ambient) voices within maxVoices. */
  private maxAmbient = 10;
  private muffled = -1;
  private lastSettings = [-1, -1, -1, -1];
  private duck = 1;
  private hrtf = true;
  /** Audio cost tier from ctx.quality.level (read once; quality changes reload the page). */
  tier: AudioTier = 'high';
  private readonly fwd = new THREE.Vector3();
  private readonly up = new THREE.Vector3();
  private readonly gestureEvents = ['pointerdown', 'keydown', 'touchend', 'mousedown'] as const;

  init(ctx: GameContext): void {
    this.ctx = ctx;
    this.tier = audioTier(ctx.quality.level);
    this.hrtf = this.tier !== 'low';
    this.maxVoices = VOICES[this.tier][0];
    this.maxAmbient = VOICES[this.tier][1];
    const unlock = () => this.unlock();
    for (const e of this.gestureEvents) window.addEventListener(e, unlock, { capture: true, passive: true });
    listen(ctx.events, 'game:start', unlock);
    listen(ctx.events, 'settings:changed', () => this.applySettings());
    listen(ctx.events, 'screen:fade', ({ to, seconds }) => {
      if (!this.ac) return;
      const k = Math.max(0, Math.min(1, to));
      this.fadeGain.gain.setTargetAtTime(1 - 0.85 * k, this.ac.currentTime, Math.max(0.05, seconds / 3));
    });
    document.addEventListener('visibilitychange', () => {
      if (!this.ac) return;
      if (document.hidden) void this.ac.suspend().catch(() => {});
      else void this.ac.resume().catch(() => {});
    });
  }

  get ready(): boolean {
    return !!this.ac;
  }

  get running(): boolean {
    return this.ac?.state === 'running';
  }

  /** Run `fn` once the context exists (immediately if it already does). */
  onReady(fn: (ac: AudioContext) => void): void {
    if (this.ac) fn(this.ac);
    else this.readyFns.push(fn);
  }

  /** Create or resume the context. Safe to call repeatedly. */
  unlock(): void {
    if (!this.ac) {
      let ac: AudioContext;
      try {
        ac = new AudioContext({ latencyHint: 'interactive' });
      } catch (err) {
        console.warn('[audio] WebAudio unavailable', err);
        return;
      }
      this.ac = ac;
      this.buildGraph(ac);
      this.applySettings();
      const fns = this.readyFns;
      this.readyFns = [];
      for (const fn of fns) {
        try { fn(ac); } catch (err) { console.error('[audio] ready callback failed', err); }
      }
    }
    if (this.ac.state === 'suspended' && !document.hidden) void this.ac.resume().catch(() => {});
  }

  private buildGraph(ac: AudioContext): void {
    const g = (v = 1) => {
      const n = ac.createGain();
      n.gain.value = v;
      return n;
    };
    this.master = g(0);
    const glue = ac.createDynamicsCompressor();
    glue.threshold.value = -18;
    glue.knee.value = 10;
    glue.ratio.value = 3;
    glue.attack.value = 0.008;
    glue.release.value = 0.25;
    const limiter = ac.createDynamicsCompressor();
    limiter.threshold.value = -3;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.001;
    limiter.release.value = 0.1;
    const out = (this.output = g(0.95));
    this.master.connect(glue).connect(limiter).connect(out).connect(ac.destination);

    this.world = g(1);
    this.pauseDuck = g(1);
    this.muffle = ac.createBiquadFilter();
    this.muffle.type = 'lowpass';
    this.muffle.frequency.value = 20000;
    this.muffle.Q.value = 0.9;
    this.muffleBoost = ac.createBiquadFilter();
    this.muffleBoost.type = 'lowshelf';
    this.muffleBoost.frequency.value = 250;
    this.muffleBoost.gain.value = 0;
    this.fadeGain = g(1);
    this.world.connect(this.muffle).connect(this.muffleBoost).connect(this.pauseDuck).connect(this.fadeGain).connect(this.master);

    // One shared convolution "space" (convolvers are the most expensive node
    // here, so there is exactly one). World sends pass through their own
    // muffle so the room also goes dull underwater; music sends go straight in.
    const space = makeSpace(ac, this.tier);
    space.output.connect(g(0.9)).connect(this.master);
    this.sendMuffle = ac.createBiquadFilter();
    this.sendMuffle.type = 'lowpass';
    this.sendMuffle.frequency.value = 20000;
    this.worldReverb = g(1);
    this.worldReverb.connect(this.sendMuffle).connect(space.input);
    this.hallReverb = g(1.3);
    this.hallReverb.connect(space.input);

    const sfx = g(1);
    const amb = g(1);
    const music = g(1);
    const ui = g(1);
    ui.connect(this.master);
    sfx.connect(this.world);
    amb.connect(this.world);
    music.connect(this.master);
    // Everything in the world gets a little air.
    const sfxWet = g(0.12);
    sfx.connect(sfxWet).connect(this.worldReverb);
    const ambWet = g(0.08);
    amb.connect(ambWet).connect(this.worldReverb);
    this.direct = g(1);
    this.direct.connect(this.pauseDuck);
    this.buses = { sfx, amb, music, ui, direct: this.direct };

    this.master.gain.setTargetAtTime(1, ac.currentTime, 0.5);
    const l = ac.listener;
    if (l.forwardX) {
      l.upX.value = 0; l.upY.value = 1; l.upZ.value = 0;
    }
  }

  applySettings(): void {
    if (!this.ac) return;
    const s = this.ctx.state.settings;
    this.lastSettings[0] = s.master;
    this.lastSettings[1] = s.music;
    this.lastSettings[2] = s.sfx;
    this.lastSettings[3] = s.ambience;
    const now = this.ac.currentTime;
    this.master.gain.setTargetAtTime(curve(s.master), now, 0.05);
    this.buses.music.gain.setTargetAtTime(curve(s.music) * TRIM.music, now, 0.05);
    this.buses.sfx.gain.setTargetAtTime(curve(s.sfx) * TRIM.sfx, now, 0.05);
    this.buses.amb.gain.setTargetAtTime(curve(s.ambience) * TRIM.amb, now, 0.05);
    this.buses.ui.gain.setTargetAtTime(curve(s.sfx) * TRIM.ui, now, 0.05);
    // In-head sounds (underwater pressure, low-oxygen heartbeat) stay on effects:
    // turning ambience down must not hide a survival warning.
    this.direct.gain.setTargetAtTime(curve(s.sfx) * TRIM.amb, now, 0.05);
  }

  /**
   * Start a one-shot voice. `build` receives a Vox whose output is already
   * routed (and spatialized if `pos` is given). Returns null when the voice
   * was rejected by the voice limiter or audio is not running.
   */
  play(bus: BusName, build: (v: Vox) => void, o: PlayOptions = {}): Vox | null {
    const ac = this.ac;
    if (!ac || ac.state !== 'running') return null;
    const priority = o.priority ?? 1;
    if (!this.reserve(priority)) return null;
    let dest: AudioNode = this.buses[bus];
    const nodes: AudioNode[] = [];
    if (o.pos) {
      const panner = makePanner(ac, this.hrtf && !o.cheap ? 'HRTF' : 'equalpower', o.ref ?? 3, o.rolloff ?? 1, 10000);
      setPannerPos(panner, o.pos.x, o.pos.y, o.pos.z);
      // Air absorption: distant sounds lose their highs.
      const p = this.ctx.state.player.position;
      const d = Math.hypot(o.pos.x - p.x, o.pos.y - p.y, o.pos.z - p.z);
      const air = ac.createBiquadFilter();
      air.type = 'lowpass';
      air.frequency.value = Math.max(700, Math.min(20000, 22000 / (1 + d / 40)));
      air.connect(panner);
      panner.connect(dest);
      dest = air;
      nodes.push(air, panner);
    } else if (o.pan) {
      const sp = ac.createStereoPanner();
      sp.pan.value = Math.max(-1, Math.min(1, o.pan));
      sp.connect(dest);
      dest = sp;
      nodes.push(sp);
    }
    const v = new Vox(ac, dest, ac.currentTime + 0.005 + (o.delay ?? 0), o.gain ?? 1);
    try {
      build(v);
    } catch (err) {
      v.stop();
      v.out.disconnect();
      for (const n of nodes) n.disconnect();
      throw err;
    }
    const wet = o.wet ?? (o.pos ? 0.15 : 0);
    if (wet > 0) v.send(bus === 'music' ? this.hallReverb : this.worldReverb, wet);
    this.active.push({ v, nodes, priority, bus });
    return v;
  }

  /** Make room for a voice of `priority`: steal the oldest lower/equal-priority voice if full. */
  private reserve(priority: number): boolean {
    if (priority === 0) {
      // Ambient calls are optional: past their own cap a new one is simply
      // skipped (cutting a bird mid-song would be audible, skipping one is not).
      let n = 0;
      for (const a of this.active) if (a.priority === 0) n++;
      if (n >= this.maxAmbient) return false;
    }
    if (this.active.length < this.maxVoices) return true;
    let idx = -1;
    for (let i = 0; i < this.active.length; i++) {
      const a = this.active[i];
      if (a.priority <= priority && (idx < 0 || a.priority < this.active[idx].priority)) idx = i;
    }
    if (idx < 0) return false;
    const a = this.active[idx];
    a.v.stop();
    this.active.splice(idx, 1);
    setTimeout(() => this.release(a), 200);
    return true;
  }

  private release(a: Active): void {
    a.v.out.disconnect();
    for (const n of a.nodes) n.disconnect();
  }

  get voiceCount(): number {
    return this.active.length;
  }

  /** Muffle the world (underwater / dying). 0 = clear, 1 = fully muffled. */
  private setMuffle(amount: number): void {
    if (amount === this.muffled || !this.ac) return;
    this.muffled = amount;
    const now = this.ac.currentTime;
    const f = amount >= 1 ? 480 : amount > 0 ? 1200 : 20000;
    this.muffle.frequency.setTargetAtTime(f, now, amount > 0 ? 0.06 : 0.15);
    this.sendMuffle.frequency.setTargetAtTime(f, now, amount > 0 ? 0.06 : 0.15);
    this.muffleBoost.gain.setTargetAtTime(amount > 0 ? 5 : 0, now, 0.1);
  }

  update(): void {
    const ac = this.ac;
    if (!ac) return;
    const now = ac.currentTime;
    for (let i = this.active.length - 1; i >= 0; i--) {
      const a = this.active[i];
      if (a.v.end + 0.25 < now) {
        this.release(a);
        this.active.splice(i, 1);
      }
    }
    const { state } = this.ctx;
    const s = state.settings;
    const ls = this.lastSettings;
    if (s.master !== ls[0] || s.music !== ls[1] || s.sfx !== ls[2] || s.ambience !== ls[3]) this.applySettings();
    this.setMuffle(state.player.underwater ? 1 : !state.player.alive ? 0.5 : 0);
    const duck = state.paused && state.started ? 0.45 : 1;
    if (duck !== this.duck) {
      this.duck = duck;
      this.pauseDuck.gain.setTargetAtTime(duck, now, 0.2);
    }
  }

  lateUpdate(): void {
    const ac = this.ac;
    if (!ac) return;
    const cam = this.ctx.camera;
    const l = ac.listener;
    const p = cam.position;
    this.fwd.set(0, 0, -1).applyQuaternion(cam.quaternion);
    this.up.set(0, 1, 0).applyQuaternion(cam.quaternion);
    // Never hand a non-finite pose to the listener (AudioParams throw on NaN).
    if (!Number.isFinite(p.x + p.y + p.z + this.fwd.x + this.fwd.y + this.fwd.z + this.up.x + this.up.y + this.up.z)) return;
    if (l.positionX) {
      l.positionX.value = p.x; l.positionY.value = p.y; l.positionZ.value = p.z;
      l.forwardX.value = this.fwd.x; l.forwardY.value = this.fwd.y; l.forwardZ.value = this.fwd.z;
      l.upX.value = this.up.x; l.upY.value = this.up.y; l.upZ.value = this.up.z;
    } else {
      const legacy = l as unknown as { setPosition(x: number, y: number, z: number): void; setOrientation(a: number, b: number, c: number, d: number, e: number, f: number): void };
      legacy.setPosition(p.x, p.y, p.z);
      legacy.setOrientation(this.fwd.x, this.fwd.y, this.fwd.z, this.up.x, this.up.y, this.up.z);
    }
  }

  dispose(): void {
    for (const a of this.active) this.release(a);
    this.active = [];
    void this.ac?.close();
    this.ac = null;
  }
}
