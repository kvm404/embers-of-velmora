import { kRateFilter, crackleBuffer, cricketBuffer, dropletBuffer, noiseBuffer, monoNoiseBuffer, rr, jit, type NoiseColor } from './dsp';

/**
 * Continuous looping textures (ocean, wind, rain, insects, fire...). A Bed
 * builds its node graph lazily when faded in and tears it down after it has
 * been silent for a while, so idle beds cost nothing.
 */

export function setPannerPos(p: PannerNode, x: number, y: number, z: number): void {
  if (p.positionX) {
    p.positionX.value = x;
    p.positionY.value = y;
    p.positionZ.value = z;
  } else {
    (p as unknown as { setPosition(x: number, y: number, z: number): void }).setPosition(x, y, z);
  }
}

export function makePanner(ac: BaseAudioContext, model: PanningModelType, ref = 1, rolloff = 1, max = 10000): PannerNode {
  const p = ac.createPanner();
  p.panningModel = model;
  p.distanceModel = 'inverse';
  p.refDistance = ref;
  p.rolloffFactor = rolloff;
  p.maxDistance = max;
  return p;
}

const SILENT = 0.0005;

export abstract class Bed {
  readonly out: GainNode;
  running = false;
  protected target = 0;
  private silentAt = 0;
  private nodes: AudioNode[] = [];
  private srcs: AudioScheduledSourceNode[] = [];

  constructor(protected readonly ac: BaseAudioContext, protected readonly dest: AudioNode) {
    this.out = ac.createGain();
    this.out.gain.value = 0;
    this.out.connect(dest);
  }

  /** Fade to `level` (time-constant `tau` seconds). Builds the graph on demand. */
  set(level: number, tau = 1.5, at = this.ac.currentTime): void {
    if (!Number.isFinite(level)) return;
    if (level > SILENT && !this.running) {
      this.running = true;
      this.build(at);
    }
    const prev = this.target;
    if (Math.abs(level - prev) <= Math.max(0.002, prev * 0.02)) return;
    this.target = level;
    this.out.gain.setTargetAtTime(level, at, tau);
    if (level <= SILENT) this.silentAt = at + tau * 6;
  }

  get level(): number {
    return this.target;
  }

  /** Call a few times per second: releases the graph once fully faded. */
  tick(now: number): void {
    if (this.running && this.target <= SILENT && now > this.silentAt) {
      this.running = false;
      for (const s of this.srcs) { try { s.stop(); } catch { /* not started */ } }
      for (const n of this.nodes) n.disconnect();
      this.srcs = [];
      this.nodes = [];
      this.teardown();
    }
  }

  dispose(): void {
    this.target = 0;
    this.silentAt = 0;
    this.tick(Infinity);
    this.out.disconnect();
  }

  protected abstract build(at: number): void;
  protected teardown(): void { /* optional */ }

  // helpers (register nodes so tick() can free them)
  protected reg<T extends AudioNode>(n: T): T {
    this.nodes.push(n);
    return n;
  }
  protected loop(color: NoiseColor, at: number, mono = false): AudioBufferSourceNode {
    return this.loopBuf(mono ? monoNoiseBuffer(this.ac, color) : noiseBuffer(this.ac, color), at);
  }
  /**
   * Looped buffer at its native rate. Any playbackRate other than exactly 1
   * takes Chrome's interpolating path, which costs ~12x as much per source,
   * so variety comes from random start offsets instead.
   */
  protected loopBuf(buf: AudioBuffer, at: number): AudioBufferSourceNode {
    const s = this.ac.createBufferSource();
    s.buffer = buf;
    s.loop = true;
    s.start(at, Math.random() * buf.duration);
    this.srcs.push(s);
    this.nodes.push(s);
    return s;
  }
  protected osc(type: OscillatorType, f: number, at: number): OscillatorNode {
    const o = this.ac.createOscillator();
    o.type = type;
    o.frequency.value = f;
    o.start(at);
    this.srcs.push(o);
    this.nodes.push(o);
    return o;
  }
  protected gain(v: number): GainNode {
    const g = this.reg(this.ac.createGain());
    g.gain.value = v;
    return g;
  }
  protected filter(type: BiquadFilterType, f: number, Q = 0.707): BiquadFilterNode {
    // Bed sweeps (waves, gusts, swells) take seconds: k-rate is plenty.
    const b = this.reg(kRateFilter(this.ac.createBiquadFilter()));
    b.type = type;
    b.frequency.value = f;
    b.Q.value = Q;
    return b;
  }
  protected chain(...n: AudioNode[]): AudioNode {
    for (let i = 0; i < n.length - 1; i++) n[i].connect(n[i + 1]);
    return n[n.length - 1];
  }
  /** Amplitude modulation: returns a gain whose level = 1-depth/2 ± depth/2 at `hz`. */
  protected am(hz: number, depth: number, at: number, type: OscillatorType = 'sine'): GainNode {
    const g = this.gain(1 - depth * 0.5);
    const o = this.osc(type, hz, at);
    const d = this.gain(depth * 0.5);
    o.connect(d);
    d.connect(g.gain);
    return g;
  }
}

/** Optional directional output: part of the bed is panned toward a world point. */
abstract class SpatialBed extends Bed {
  panner: PannerNode | null = null;
  protected sink!: AudioNode;
  constructor(ac: BaseAudioContext, dest: AudioNode, protected readonly model: PanningModelType | null, protected readonly directMix = 0.35) {
    super(ac, dest);
  }
  protected makeSink(): AudioNode {
    const mix = this.gain(1);
    if (!this.model) {
      mix.connect(this.out);
    } else {
      this.panner = this.reg(makePanner(this.ac, this.model, 1, 0));
      const direct = this.gain(this.directMix);
      const pan = this.gain(1 - this.directMix);
      mix.connect(direct); direct.connect(this.out);
      mix.connect(pan); pan.connect(this.panner); this.panner.connect(this.out);
      if (this.pos) setPannerPos(this.panner, this.pos[0], this.pos[1], this.pos[2]);
    }
    return (this.sink = mix);
  }
  private pos: [number, number, number] | null = null;
  setPosition(x: number, y: number, z: number): void {
    this.pos = [x, y, z];
    if (this.panner) setPannerPos(this.panner, x, y, z);
  }
  protected teardown(): void {
    this.panner = null;
  }
}

// ── ocean ────────────────────────────────────────────────────────────────────

export class SurfBed extends SpatialBed {
  private body!: GainNode;
  private bodyLP!: BiquadFilterNode;
  private foam!: GainNode;
  private roar!: GainNode;

  constructor(ac: BaseAudioContext, dest: AudioNode, model: PanningModelType | null = null) {
    super(ac, dest, model, 0.45);
  }

  protected build(at: number): void {
    const sink = this.makeSink();
    this.roar = this.gain(0.5);
    this.chain(this.loop('brown', at), this.filter('lowpass', 380), this.roar, sink);
    this.bodyLP = this.filter('lowpass', 420, 0.5);
    this.body = this.gain(0.12);
    this.chain(this.loop('pink', at), this.bodyLP, this.body, sink);
    this.foam = this.gain(0.03);
    this.chain(this.loop('white', at), this.filter('highpass', 1500), this.filter('bandpass', 3500, 0.5), this.foam, sink);
  }

  /** Schedule one wave: build-up, crash, then the foamy wash receding. */
  wave(at: number, intensity: number): void {
    if (!this.running) return;
    const I = Math.max(0.1, Math.min(1.2, intensity));
    const build = rr(1.4, 2.6);
    this.body.gain.setTargetAtTime(0.15 + 0.2 * I, at, build * 0.4);
    this.bodyLP.frequency.setTargetAtTime(800 + 400 * I, at, build * 0.5);
    this.roar.gain.setTargetAtTime(0.5 + 0.15 * I, at, build * 0.5);
    const crash = at + build;
    this.body.gain.setTargetAtTime(0.3 + 0.35 * I, crash, 0.08);
    this.bodyLP.frequency.setTargetAtTime(1800 + 1500 * I, crash, 0.1);
    this.foam.gain.setTargetAtTime(0.35 * I, crash + 0.05, 0.15);
    const after = crash + rr(0.4, 0.8);
    this.body.gain.setTargetAtTime(0.1, after, 1.3);
    this.bodyLP.frequency.setTargetAtTime(420, after, 1.5);
    this.foam.gain.setTargetAtTime(0.03, after + 0.5, 1.6);
    this.roar.gain.setTargetAtTime(0.45, after, 2);
  }
}

// ── wind ─────────────────────────────────────────────────────────────────────

export class WindBed extends Bed {
  private gustBP!: BiquadFilterNode;
  private gustG!: GainNode;
  private leafG!: GainNode;
  private whBP!: BiquadFilterNode;
  private whG!: GainNode;
  private whistle = false;
  strength = 1;
  foliage = 0.5;
  altitude = 0;

  protected build(at: number): void {
    this.gustBP = this.filter('bandpass', 500, 0.6);
    this.gustG = this.gain(0.3);
    this.chain(this.loop('pink', at), this.gustBP, this.gustG, this.out);
    this.leafG = this.gain(0.05);
    this.chain(this.loop('white', at), this.filter('highpass', 2500), this.filter('lowpass', 9000), this.leafG, this.out);
    this.whistle = false;
  }

  /** The high-altitude whistle band is only built once the player climbs. */
  private buildWhistle(at: number): void {
    this.whistle = true;
    this.whBP = this.filter('bandpass', 900, 12);
    this.whG = this.gain(0);
    this.chain(this.loop('white', at), this.whBP, this.whG, this.out);
  }

  gust(at: number, g: number): void {
    if (!this.running) return;
    if (!this.whistle && this.altitude > 0.05) this.buildWhistle(at);
    const s = this.strength;
    const tau = rr(0.5, 1.3);
    this.gustBP.frequency.setTargetAtTime(280 + 600 * g, at, tau);
    this.gustG.gain.setTargetAtTime((0.25 + 0.75 * g) * s, at, tau);
    this.leafG.gain.setTargetAtTime(this.foliage * g * s * 0.45, at + 0.15, tau);
    if (this.whistle) {
      this.whBP.frequency.setTargetAtTime(jit(750, 0.25) + 300 * g, at, tau * 1.5);
      this.whG.gain.setTargetAtTime(this.altitude * g * s * 1.6, at, tau);
    }
  }
}

// ── rain ─────────────────────────────────────────────────────────────────────

export class RainBed extends Bed {
  private washG!: GainNode;
  private patterG!: GainNode;
  private heavyG!: GainNode;
  private intensity = 0.5;

  protected build(at: number): void {
    this.washG = this.gain(0);
    this.chain(this.loop('pink', at), this.filter('highpass', 500), this.filter('lowpass', 7000), this.washG, this.out);
    this.patterG = this.gain(0);
    this.chain(this.loopBuf(dropletBuffer(this.ac), at), this.filter('highpass', 900), this.patterG, this.out);
    this.heavyG = this.gain(0);
    this.chain(this.loop('brown', at), this.filter('lowpass', 300), this.heavyG, this.out);
    this.setIntensity(this.intensity, at);
  }

  setIntensity(r: number, at = this.ac.currentTime): void {
    this.intensity = r;
    if (!this.running) return;
    this.washG.gain.setTargetAtTime(0.15 + 0.45 * r, at, 1);
    this.patterG.gain.setTargetAtTime(0.25 + 0.3 * r, at, 1);
    this.heavyG.gain.setTargetAtTime(Math.max(0, r - 0.45) * 0.9, at, 1);
  }
}

// ── insects ──────────────────────────────────────────────────────────────────

/** Daytime insect chorus: two amplitude-modulated high bands. */
export class InsectBed extends Bed {
  protected build(at: number): void {
    this.chain(this.loop('white', at), this.filter('bandpass', jit(6500, 0.1), 3), this.am(jit(45, 0.15), 0.7, at), this.gain(0.5), this.out);
    this.chain(this.loop('white', at), this.filter('bandpass', jit(4800, 0.1), 5), this.am(jit(61, 0.15), 0.8, at), this.gain(0.5), this.out);
  }
}

/** Cicadas: a pulsing buzz that swells and fades in the midday heat. */
export class CicadaBed extends Bed {
  private swellG!: GainNode;
  private bp!: BiquadFilterNode;

  protected build(at: number): void {
    this.bp = this.filter('bandpass', 5200, 2.5);
    this.swellG = this.gain(0);
    this.chain(this.loop('white', at), this.bp, this.am(jit(180, 0.1), 0.85, at), this.filter('bandpass', 4800, 1.5), this.swellG, this.out);
  }

  swell(at: number, dur: number, peak = 1): void {
    if (!this.running) return;
    const g = this.swellG.gain;
    g.setTargetAtTime(peak * 0.3, at, 0.5);
    g.setTargetAtTime(peak, at + dur * 0.3, dur * 0.12);
    g.setTargetAtTime(0, at + dur * 0.75, dur * 0.1);
    this.bp.frequency.setTargetAtTime(5000, at, 1);
    this.bp.frequency.setTargetAtTime(5600, at + dur * 0.3, dur * 0.2);
  }
}

/** Night crickets: several individuals drifting in and out of phase. */
export class CricketBed extends Bed {
  protected build(at: number): void {
    const pans = [-0.6, 0.15, 0.7];
    const gains = [0.5, 0.35, 0.28];
    for (let i = 0; i < 3; i++) {
      const p = this.reg(this.ac.createStereoPanner());
      p.pan.value = pans[i] + rr(-0.1, 0.1);
      this.chain(this.loopBuf(cricketBuffer(this.ac, i), at), this.gain(gains[i]), p, this.out);
    }
    this.chain(this.loop('white', at), this.filter('bandpass', 4500, 10), this.am(32, 0.9, at), this.gain(0.6), this.out);
  }
}

// ── point sources ────────────────────────────────────────────────────────────

export class WaterfallBed extends SpatialBed {
  private air!: BiquadFilterNode;

  constructor(ac: BaseAudioContext, dest: AudioNode, model: PanningModelType | null = null) {
    super(ac, dest, model, 0.25);
  }

  protected build(at: number): void {
    const sink = this.makeSink();
    this.air = this.filter('lowpass', 6000, 0.5);
    const mix = this.am(0.31, 0.12, at);
    this.chain(this.loop('pink', at), this.filter('lowpass', 3500), this.gain(0.5), mix);
    this.chain(this.loop('white', at), this.filter('bandpass', 1500, 0.5), this.gain(0.25), mix);
    this.chain(this.loop('brown', at), this.filter('lowpass', 180), this.gain(0.55), mix);
    this.chain(mix, this.air, sink);
  }

  /** Air absorption: farther = darker. */
  setDistance(d: number, at = this.ac.currentTime): void {
    if (!this.running) return;
    this.air.frequency.setTargetAtTime(Math.max(700, 9000 / (1 + d / 30)), at, 0.5);
  }
}

export class LavaBed extends SpatialBed {
  constructor(ac: BaseAudioContext, dest: AudioNode, model: PanningModelType | null = null) {
    super(ac, dest, model, 0.4);
  }

  protected build(at: number): void {
    const sink = this.makeSink();
    // Brown noise is scale-invariant: the old 0.7x / 0.5x playback rates only
    // lowered its level (by sqrt(rate)), so play at 1x (the cheap path) and trim.
    this.chain(this.loop('brown', at), this.filter('lowpass', 110), this.am(0.13, 0.3, at), this.gain(0.8 * 0.84), sink);
    this.chain(this.loop('brown', at), this.filter('lowpass', 45, 2), this.gain(0.55 * 0.71), sink);
    this.chain(this.loop('white', at), this.filter('bandpass', 2500, 0.5), this.gain(0.035), sink);
  }
}

/** Campfire: a crackle loop plus a soft flickering roar, optionally positional. */
export class FireBed extends Bed {
  panner: PannerNode | null = null;
  constructor(ac: BaseAudioContext, dest: AudioNode, private readonly model: PanningModelType | null = null, private readonly size = 1,
    private readonly ref = 1.5) {
    super(ac, dest);
  }

  protected build(at: number): void {
    let sink: AudioNode = this.out;
    if (this.model) {
      this.panner = this.reg(makePanner(this.ac, this.model, this.ref, 1, this.ref * 55));
      this.panner.connect(this.out);
      sink = this.panner;
      if (this.pos) setPannerPos(this.panner, this.pos[0], this.pos[1], this.pos[2]);
    }
    // A positional fire is a point source: mono loops (half the filter cost),
    // the panner gives it its place. A held torch stays stereo.
    const mono = !!this.model;
    this.chain(this.loopBuf(crackleBuffer(this.ac, mono), at), this.filter('highpass', 600), this.gain(0.5 * this.size), sink);
    const flick = this.am(jit(0.7, 0.2), 0.5, at);
    const flick2 = this.am(jit(2.3, 0.2), 0.3, at);
    this.chain(this.loop('pink', at, mono), this.filter('bandpass', 500, 0.6), flick, flick2, this.gain(0.35 * this.size), sink);
  }

  private pos: [number, number, number] | null = null;
  setPosition(x: number, y: number, z: number): void {
    this.pos = [x, y, z];
    if (this.panner) setPannerPos(this.panner, x, y, z);
  }

  protected teardown(): void {
    this.panner = null;
  }
}

/** Muffled pressure rumble heard with your head under water. */
export class UnderwaterBed extends Bed {
  protected build(at: number): void {
    this.chain(this.loop('brown', at), this.filter('lowpass', 280), this.am(0.15, 0.4, at), this.gain(1.2), this.out);
    this.chain(this.loop('pink', at), this.filter('bandpass', 700, 3), this.am(0.37, 0.8, at), this.gain(0.12), this.out);
  }
}
