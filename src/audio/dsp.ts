/**
 * Low-level synthesis toolkit shared by every sound in the game.
 *
 * Everything here works on any `BaseAudioContext`, so the same recipes run in
 * the live AudioContext and in an OfflineAudioContext (scripts/audio-render.mjs).
 */

// ── random helpers ───────────────────────────────────────────────────────────
export const rr = (a: number, b: number): number => a + Math.random() * (b - a);
/** `x` jittered by ±`amt` (relative). */
export const jit = (x: number, amt: number): number => x * (1 + (Math.random() * 2 - 1) * amt);
export const pick = <T>(arr: readonly T[]): T => arr[Math.floor(Math.random() * arr.length)];
export const chance = (p: number): boolean => Math.random() < p;
export const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);
export const mtof = (m: number): number => 440 * Math.pow(2, (m - 69) / 12);
/** Smallest positive value for exponential ramps. */
export const EPS = 0.0001;

// ── buffer cache (per sample rate) ───────────────────────────────────────────
// AudioBuffers are not tied to the context that made them, so every context at
// the same rate (the live one, pre-render and test contexts) shares one set of
// noise and texture loops instead of regenerating them in JS.
const caches = new Map<number, Map<string, AudioBuffer>>();

export function cached(ac: BaseAudioContext, key: string, make: () => AudioBuffer): AudioBuffer {
  let m = caches.get(ac.sampleRate);
  if (!m) caches.set(ac.sampleRate, (m = new Map()));
  let b = m.get(key);
  if (!b) m.set(key, (b = make()));
  return b;
}

export type NoiseColor = 'white' | 'pink' | 'brown';

/**
 * Seamlessly looping stereo noise with decorrelated channels, normalized to a
 * fixed RMS so colours are interchangeable level-wise.
 */
export function noiseBuffer(ac: BaseAudioContext, color: NoiseColor): AudioBuffer {
  return cached(ac, `noise:${color}`, () => {
    const sr = ac.sampleRate;
    const len = Math.floor(sr * 5);
    const fade = Math.floor(sr * 0.05);
    const buf = ac.createBuffer(2, len, sr);
    for (let c = 0; c < 2; c++) {
      const raw = new Float32Array(len + fade);
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0, br = 0;
      for (let i = 0; i < raw.length; i++) {
        const w = Math.random() * 2 - 1;
        if (color === 'white') raw[i] = w;
        else if (color === 'pink') {
          // Paul Kellet's refined pink filter.
          b0 = 0.99886 * b0 + w * 0.0555179;
          b1 = 0.99332 * b1 + w * 0.0750759;
          b2 = 0.969 * b2 + w * 0.153852;
          b3 = 0.8665 * b3 + w * 0.3104856;
          b4 = 0.55 * b4 + w * 0.5329522;
          b5 = -0.7616 * b5 - w * 0.016898;
          raw[i] = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362;
          b6 = w * 0.115926;
        } else {
          br = (br + 0.02 * w) / 1.02;
          raw[i] = br;
        }
      }
      // Remove DC (brown noise wanders), then crossfade the tail into the head.
      let mean = 0;
      for (let i = 0; i < raw.length; i++) mean += raw[i];
      mean /= raw.length;
      const out = buf.getChannelData(c);
      for (let i = 0; i < len; i++) out[i] = raw[i] - mean;
      for (let i = 0; i < fade; i++) {
        const w = i / fade;
        out[i] = out[i] * Math.sqrt(w) + (raw[len + i] - mean) * Math.sqrt(1 - w);
      }
      let rms = 0;
      for (let i = 0; i < len; i++) rms += out[i] * out[i];
      rms = Math.sqrt(rms / len) || 1;
      const k = 0.25 / rms;
      for (let i = 0; i < len; i++) out[i] *= k;
    }
    return buf;
  });
}

/**
 * Mono version of a noise colour (channel 0 of the stereo loop). One-shots use
 * it: everything downstream of a mono source processes one channel, which
 * halves filter cost, and short events get their width from panning anyway.
 */
export function monoNoiseBuffer(ac: BaseAudioContext, color: NoiseColor): AudioBuffer {
  return cached(ac, `noise:${color}:mono`, () => {
    const st = noiseBuffer(ac, color);
    const buf = ac.createBuffer(1, st.length, st.sampleRate);
    buf.copyToChannel(st.getChannelData(0), 0);
    return buf;
  });
}

// ── control-rate automation ──────────────────────────────────────────────────

/**
 * Switch params to k-rate (one value per 128-sample block). An automated
 * a-rate BiquadFilter recomputes its coefficients every sample, about 4x the
 * cost of a static one; at k-rate it updates every 2.9 ms, which is inaudible
 * for slow sweeps (pads, beds, vibrato). Fast percussive sweeps stay a-rate.
 */
export function kRate(...params: AudioParam[]): void {
  for (const p of params) {
    try { p.automationRate = 'k-rate'; } catch { /* unsupported or fixed-rate param */ }
  }
}

export function kRateFilter<T extends BiquadFilterNode>(f: T): T {
  kRate(f.frequency, f.Q, f.gain, f.detune);
  return f;
}

// ── Vox: a one-shot voice builder ────────────────────────────────────────────

/**
 * A single sound event. Recipes create nodes through it so that every node in
 * the voice hangs off one output gain: disconnecting `out` frees the whole
 * graph, and `stop()` cuts every source (used by voice stealing).
 */
export class Vox {
  readonly out: GainNode;
  /** Absolute time when the voice has fully decayed. */
  end: number;
  readonly sources: AudioScheduledSourceNode[] = [];

  constructor(readonly ac: BaseAudioContext, dest: AudioNode, readonly t: number, gain = 1) {
    this.out = ac.createGain();
    this.out.gain.value = gain;
    this.out.connect(dest);
    this.end = t;
  }

  until(t: number): void {
    if (t > this.end) this.end = t;
  }

  /** Noise source from a random offset (so no two events sound identical). */
  noise(color: NoiseColor, start: number, dur: number, rate = 1): AudioBufferSourceNode {
    const src = this.ac.createBufferSource();
    const buf = monoNoiseBuffer(this.ac, color);
    src.buffer = buf;
    src.loop = true;
    src.playbackRate.value = rate;
    src.start(start, Math.random() * (buf.duration - 0.1));
    src.stop(start + dur);
    this.sources.push(src);
    this.until(start + dur);
    return src;
  }

  buffer(buf: AudioBuffer, start: number, dur: number, rate = 1, loop = true): AudioBufferSourceNode {
    const src = this.ac.createBufferSource();
    src.buffer = buf;
    src.loop = loop;
    src.playbackRate.value = rate;
    src.start(start, loop ? Math.random() * buf.duration * 0.9 : 0);
    src.stop(start + dur);
    this.sources.push(src);
    this.until(start + dur);
    return src;
  }

  osc(type: OscillatorType, freq: number, start: number, dur: number, detune = 0): OscillatorNode {
    const o = this.ac.createOscillator();
    o.type = type;
    o.frequency.value = freq;
    o.detune.value = detune;
    o.start(start);
    o.stop(start + dur);
    this.sources.push(o);
    this.until(start + dur);
    return o;
  }

  gain(v = 1): GainNode {
    const g = this.ac.createGain();
    g.gain.value = v;
    return g;
  }

  /** `slow`: k-rate params, for filters whose sweeps last longer than ~50 ms. */
  filter(type: BiquadFilterType, freq: number, Q = 0.707, gainDb = 0, slow = false): BiquadFilterNode {
    const f = this.ac.createBiquadFilter();
    f.type = type;
    f.frequency.value = Math.min(freq, this.ac.sampleRate * 0.45);
    f.Q.value = Q;
    f.gain.value = gainDb;
    return slow ? kRateFilter(f) : f;
  }

  pan(v: number): StereoPannerNode {
    const p = this.ac.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, v));
    return p;
  }

  /** Connect nodes in series; returns the last. */
  chain(...nodes: AudioNode[]): AudioNode {
    for (let i = 0; i < nodes.length - 1; i++) nodes[i].connect(nodes[i + 1]);
    return nodes[nodes.length - 1];
  }

  /**
   * Percussive envelope: linear attack to `peak`, exponential decay reaching
   * -60 dB after `decay` seconds.
   */
  perc(start: number, attack: number, decay: number, peak = 1): GainNode {
    const g = this.ac.createGain();
    const p = g.gain;
    p.setValueAtTime(0, start);
    p.linearRampToValueAtTime(peak, start + Math.max(attack, 0.0005));
    p.setTargetAtTime(0, start + attack, decay / 6.9);
    this.until(start + attack + decay);
    return g;
  }

  /** Attack / hold / release envelope with smooth (exponential) release. */
  ahr(start: number, attack: number, hold: number, release: number, peak = 1): GainNode {
    const g = this.ac.createGain();
    const p = g.gain;
    p.setValueAtTime(0, start);
    p.linearRampToValueAtTime(peak, start + Math.max(attack, 0.001));
    p.setValueAtTime(peak, start + attack + hold);
    p.setTargetAtTime(0, start + attack + hold, release / 5);
    this.until(start + attack + hold + release);
    return g;
  }

  /**
   * Granular amplitude envelope on a gain param: `count` tiny bursts spread
   * over `dur` with amplitudes shaped by `shape(u)` (u = 0..1 across dur).
   * One source + one gain produces crunch, rustle, crackle, gravel...
   */
  grains(start: number, dur: number, count: number, peak: number, tauMin: number, tauMax: number,
    shape: (u: number) => number = (u) => 1 - u): GainNode {
    const g = this.ac.createGain();
    const p = g.gain;
    p.setValueAtTime(0, start);
    const times: number[] = [];
    for (let i = 0; i < count; i++) times.push(Math.random() * dur);
    times.sort((a, b) => a - b);
    for (const u of times) {
      const at = start + u;
      const amp = peak * shape(u / dur) * rr(0.25, 1);
      p.setValueAtTime(amp, at);
      p.setTargetAtTime(0, at, rr(tauMin, tauMax));
    }
    this.until(start + dur + tauMax * 7);
    return g;
  }

  /** Send the voice output to an additional destination (e.g. reverb). */
  send(dest: AudioNode | null | undefined, amount: number): void {
    if (!dest || amount <= 0) return;
    const g = this.gain(amount);
    this.out.connect(g);
    g.connect(dest);
  }

  /** Immediately fade and cut the voice (voice stealing). */
  stop(at = this.ac.currentTime): void {
    const p = this.out.gain;
    p.cancelScheduledValues(at);
    p.setTargetAtTime(0, at, 0.015);
    for (const s of this.sources) {
      try { s.stop(at + 0.1); } catch { /* already stopped */ }
    }
    this.end = at + 0.12;
  }
}

// ── pre-rendered one-shots ───────────────────────────────────────────────────

const renders = new WeakMap<BaseAudioContext, Map<string, AudioBuffer | null>>();

/**
 * A recipe rendered once per context into a mono buffer (asynchronously, on an
 * OfflineAudioContext at the same sample rate), for sounds that repeat many
 * times: music percussion, plucks, footsteps. Returns null until the render is
 * ready, and the caller synthesizes live meanwhile. Playing the buffer costs
 * one source and one gain instead of a dozen oscillators, filters and
 * envelopes per hit. `recipe` is rendered at unit gain and starts at time 0;
 * randomized recipes get variety from several keys (round-robin variants).
 */
export function prerendered(ac: BaseAudioContext, key: string, seconds: number, recipe: (v: Vox) => void): AudioBuffer | null {
  let m = renders.get(ac);
  if (!m) renders.set(ac, (m = new Map()));
  const hit = m.get(key);
  if (hit !== undefined) return hit;
  m.set(key, null);
  const store = m;
  try {
    const off = new OfflineAudioContext(1, Math.ceil(seconds * ac.sampleRate), ac.sampleRate);
    recipe(new Vox(off, off.destination, 0));
    off.startRendering().then((b) => store.set(key, trimTail(ac, b)), () => { /* keep synthesizing live */ });
  } catch { /* no OfflineAudioContext: live synthesis only */ }
  return null;
}

/** Drop the silent tail (below -80 dB) so cached one-shots hold only what they play. */
function trimTail(ac: BaseAudioContext, b: AudioBuffer): AudioBuffer {
  const d = b.getChannelData(0);
  let end = d.length - 1;
  while (end > 0 && Math.abs(d[end]) < 1e-4) end--;
  const len = Math.min(d.length, end + 1 + Math.floor(b.sampleRate * 0.01));
  if (len >= d.length - 64) return b;
  const out = ac.createBuffer(1, Math.max(1, len), b.sampleRate);
  out.copyToChannel(d.subarray(0, len), 0);
  return out;
}

/** Random variant index in [0, n), never the same as the previous pick for `key`. */
const lastPick = new Map<string, number>();
export function variant(key: string, n: number): number {
  const prev = lastPick.get(key) ?? -1;
  let k = Math.floor(Math.random() * n);
  if (k === prev && n > 1) k = (k + 1 + Math.floor(Math.random() * (n - 1))) % n;
  lastPick.set(key, k);
  return k;
}

/**
 * Play `key` from the pre-render cache at `at` with gain `peak` through `dest`
 * (default the voice output). Returns false (and starts the render) when the
 * buffer is not ready yet, so the caller can fall back to live synthesis.
 */
export function playPrerendered(v: Vox, key: string, seconds: number, at: number, peak: number, recipe: (v: Vox) => void,
  dest: AudioNode = v.out): boolean {
  const buf = prerendered(v.ac, key, seconds, recipe);
  if (!buf) return false;
  const src = v.buffer(buf, at, buf.duration, 1, false);
  const g = v.gain(peak);
  src.connect(g);
  g.connect(dest);
  return true;
}

/** Exponential frequency sweep helper. */
export function sweep(param: AudioParam, start: number, from: number, to: number, dur: number): void {
  param.setValueAtTime(Math.max(from, EPS), start);
  param.exponentialRampToValueAtTime(Math.max(to, EPS), start + dur);
}

/** Random-walk value curve for irregular modulation (creaks, growls). */
export function wanderCurve(n: number, base: number, spread: number, smooth = 0.6): Float32Array {
  const c = new Float32Array(n);
  let v = 0;
  for (let i = 0; i < n; i++) {
    v = v * smooth + (Math.random() * 2 - 1) * (1 - smooth);
    c[i] = base * (1 + v * spread);
  }
  return c;
}

// ── impulse responses ────────────────────────────────────────────────────────

export interface IrOptions {
  seconds: number;
  predelay?: number;
  /** One-pole low-pass cutoff at the start and end of the tail (Hz). */
  brightStart?: number;
  brightEnd?: number;
  /** Number of discrete early reflections. */
  early?: number;
  /** Mono IR on a mono-input convolver: half the cost of stereo. */
  mono?: boolean;
}

/**
 * Stereo reverb impulse: sparse early reflections followed by a decorrelated
 * noise tail that decays to -60 dB at `seconds` and darkens as it decays
 * (high frequencies die first, like real air and foliage absorption).
 */
export function makeImpulse(ac: BaseAudioContext, o: IrOptions): AudioBuffer {
  const sr = ac.sampleRate;
  const pre = Math.floor((o.predelay ?? 0.012) * sr);
  const len = pre + Math.floor(o.seconds * sr);
  const channels = o.mono ? 1 : 2;
  const buf = ac.createBuffer(channels, len, sr);
  const f0 = o.brightStart ?? 9000;
  const f1 = o.brightEnd ?? 1200;
  for (let c = 0; c < channels; c++) {
    const d = buf.getChannelData(c);
    let y = 0;
    const tailLen = len - pre;
    for (let i = 0; i < tailLen; i++) {
      const u = i / tailLen;
      const fc = f0 * Math.pow(f1 / f0, u);
      const a = Math.exp((-2 * Math.PI * fc) / sr);
      y = (1 - a) * (Math.random() * 2 - 1) + a * y;
      const env = Math.exp(-6.9 * u) * Math.min(1, i / (sr * 0.004));
      // Partly compensate the one-pole's energy loss so darker parts are not too quiet.
      const comp = Math.pow((1 + a) / (1 - a + 1e-6), 0.35);
      d[pre + i] = y * env * comp;
    }
    const early = o.early ?? 8;
    for (let k = 0; k < early; k++) {
      const at = pre + Math.floor(rr(0.003, 0.08) * sr);
      if (at < len) d[at] += rr(-0.6, 0.6) * (1 - k / (early + 1));
    }
  }
  return buf;
}

/**
 * A mono convolver whose tail is spread to stereo by delaying the right
 * channel a few milliseconds. A diffuse tail is uncorrelated with itself at
 * that lag, so it sounds wide at half the cost of a stereo IR.
 * Returns { input, output }.
 */
export function makeWideReverb(ac: BaseAudioContext, o: IrOptions): { input: AudioNode; output: AudioNode } {
  const conv = makeReverb(ac, { ...o, mono: true });
  const split = ac.createChannelMerger(2);
  const delay = ac.createDelay(0.05);
  delay.delayTime.value = 0.0113;
  conv.connect(split, 0, 0);
  conv.connect(delay);
  delay.connect(split, 0, 1);
  return { input: conv, output: split };
}

/** Audio cost tier. `ultra` shares `high`; the game reloads on a quality change. */
export type AudioTier = 'low' | 'medium' | 'high';

export function audioTier(level: string): AudioTier {
  return level === 'low' ? 'low' : level === 'medium' ? 'medium' : 'high';
}

/**
 * The shared room per tier. Convolver cost scales with IR length, and the
 * last half second of a 2.4 s tail sits 50-60 dB down, under the beds.
 */
export const SPACE: Record<AudioTier, IrOptions> = {
  high: { seconds: 2.4, predelay: 0.02, brightStart: 7500, brightEnd: 1100, early: 10 },
  medium: { seconds: 1.8, predelay: 0.02, brightStart: 7500, brightEnd: 1100, early: 10 },
  low: { seconds: 1.2, predelay: 0.02, brightStart: 7000, brightEnd: 1000, early: 8 },
};

/** The engine's shared reverb (also used by the offline renders and the CPU estimate). */
export function makeSpace(ac: BaseAudioContext, tier: string): { input: AudioNode; output: AudioNode } {
  return makeWideReverb(ac, SPACE[audioTier(tier)]);
}

export function makeReverb(ac: BaseAudioContext, o: IrOptions): ConvolverNode {
  const conv = ac.createConvolver();
  conv.normalize = true;
  if (o.mono) {
    conv.channelCount = 1;
    conv.channelCountMode = 'explicit';
  }
  conv.buffer = makeImpulse(ac, o);
  return conv;
}

// ── pre-rendered texture loops (cheap to play, rich to hear) ─────────────────

/** Fire crackle: sparse pops and snaps of damped resonances. 4 s stereo loop. */
export function crackleBuffer(ac: BaseAudioContext, mono = false): AudioBuffer {
  return cached(ac, mono ? 'crackle:mono' : 'crackle', () => {
    const sr = ac.sampleRate;
    const len = sr * 4;
    const channels = mono ? 1 : 2;
    const buf = ac.createBuffer(channels, len, sr);
    for (let c = 0; c < channels; c++) {
      const d = buf.getChannelData(c);
      let t = 0;
      while (t < len) {
        t += Math.floor(sr * rr(0.01, 0.16) * (Math.random() < 0.15 ? 3 : 1));
        const big = Math.random() < 0.08;
        const pops = big ? Math.floor(rr(3, 9)) : 1;
        let at = t;
        for (let p = 0; p < pops; p++) {
          const f = rr(900, 5200);
          const n = Math.floor(sr * rr(0.001, big ? 0.012 : 0.006));
          const amp = (big ? rr(0.4, 0.9) : rr(0.05, 0.45)) * (p === 0 ? 1 : rr(0.3, 0.8));
          const w = (2 * Math.PI * f) / sr;
          for (let i = 0; i < n && at + i < len; i++) {
            const e = Math.exp((-6 * i) / n);
            d[(at + i) % len] += Math.sin(w * i) * e * amp * (0.6 + 0.4 * (Math.random() * 2 - 1));
          }
          at += Math.floor(sr * rr(0.002, 0.02));
        }
      }
      let peak = 0;
      for (let i = 0; i < len; i++) peak = Math.max(peak, Math.abs(d[i]));
      for (let i = 0; i < len; i++) d[i] *= 0.9 / (peak || 1);
    }
    return buf;
  });
}

/** Rain on leaves and ground: dense tiny ticks with occasional plips. 3 s stereo loop. */
export function dropletBuffer(ac: BaseAudioContext): AudioBuffer {
  return cached(ac, 'droplets', () => {
    const sr = ac.sampleRate;
    const len = sr * 3;
    const buf = ac.createBuffer(2, len, sr);
    for (let c = 0; c < 2; c++) {
      const d = buf.getChannelData(c);
      const drops = 3 * 320;
      for (let k = 0; k < drops; k++) {
        const at = Math.floor(Math.random() * len);
        const plip = Math.random() < 0.06;
        const f0 = plip ? rr(900, 2600) : rr(2500, 8000);
        const n = Math.floor(sr * (plip ? rr(0.01, 0.025) : rr(0.0008, 0.004)));
        const amp = plip ? rr(0.15, 0.4) : Math.pow(Math.random(), 2) * 0.5;
        let ph = 0;
        for (let i = 0; i < n; i++) {
          const u = i / n;
          const f = plip ? f0 * (1 + u * 0.8) : f0;
          ph += (2 * Math.PI * f) / sr;
          d[(at + i) % len] += Math.sin(ph) * Math.exp(-5 * u) * amp;
        }
      }
      let peak = 0;
      for (let i = 0; i < len; i++) peak = Math.max(peak, Math.abs(d[i]));
      for (let i = 0; i < len; i++) d[i] *= 0.9 / (peak || 1);
    }
    return buf;
  });
}

/**
 * Field cricket song: 3-4 pulse syllables at ~4.6 kHz, one chirp every ~0.5 s,
 * with natural irregularity. 4 s mono loop (played at several rates for a chorus).
 */
export function cricketBuffer(ac: BaseAudioContext, variant = 0): AudioBuffer {
  return cached(ac, `cricket:${variant}`, () => {
    const sr = ac.sampleRate;
    const len = sr * 4;
    const buf = ac.createBuffer(1, len, sr);
    const d = buf.getChannelData(0);
    const f = 4300 + variant * 350 + rr(-80, 80);
    const period = 0.42 + variant * 0.09;
    let t = rr(0, 0.2);
    while (t < 3.9) {
      const syl = Math.random() < 0.3 ? 4 : 3;
      for (let s = 0; s < syl; s++) {
        const st = Math.floor((t + s * 0.028) * sr);
        const n = Math.floor(sr * 0.016);
        const amp = rr(0.6, 1) * (s === 0 ? 0.8 : 1);
        for (let i = 0; i < n && st + i < len; i++) {
          const w = Math.sin((Math.PI * i) / n);
          d[st + i] += Math.sin((2 * Math.PI * f * (st + i)) / sr) * w * w * amp * 0.5;
        }
      }
      t += period * rr(0.9, 1.12);
    }
    return buf;
  });
}
