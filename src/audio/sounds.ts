import type { SurfaceType } from '../world/types';
import { Vox, rr, jit, pick, chance, sweep, wanderCurve, playPrerendered, variant, type NoiseColor } from './dsp';

/**
 * Sound-effect recipes. Each takes a Vox (which carries the context, start
 * time and output) so it can be rendered live or offline. Levels are tuned so
 * single events peak around 0.2–0.6 before the master bus.
 */

// ── building blocks ──────────────────────────────────────────────────────────

/** Scale a whole recipe's output (keeps single events peaking below ~0.6). */
function trim(v: Vox, k: number): void {
  v.out.gain.value *= k;
}

/** Sine "thump" with a downward pitch glide (body of impacts). */
export function thump(v: Vox, at: number, f0: number, f1: number, decay: number, peak: number, dest: AudioNode = v.out): void {
  const o = v.osc('sine', f0, at, decay + 0.05);
  sweep(o.frequency, at, f0, f1, decay * 0.6);
  v.chain(o, v.perc(at, 0.002, decay, peak), dest);
}

/** Filtered noise burst with a percussive envelope. */
export function burst(v: Vox, at: number, color: NoiseColor, type: BiquadFilterType, freq: number, Q: number,
  attack: number, decay: number, peak: number, dest: AudioNode = v.out): BiquadFilterNode {
  const f = v.filter(type, freq, Q);
  v.chain(v.noise(color, at, attack + decay + 0.05), f, v.perc(at, attack, decay, peak), dest);
  return f;
}

/** Granular noise texture (crunch, rustle, gravel, crackle). */
export function grit(v: Vox, at: number, dur: number, count: number, freq: number, Q: number, peak: number,
  tauMin = 0.003, tauMax = 0.01, shape?: (u: number) => number, dest: AudioNode = v.out, color: NoiseColor = 'white'): void {
  v.chain(v.noise(color, at, dur + tauMax * 8), v.filter('bandpass', freq, Q), v.grains(at, dur, count, peak, tauMin, tauMax, shape), dest);
}

/** Modal resonator bank from sine partials (wood, stone, metal bodies). */
export function modes(v: Vox, at: number, freqs: number[], decays: number[], amps: number[], peak: number, dest: AudioNode = v.out): void {
  for (let i = 0; i < freqs.length; i++) {
    if (freqs[i] > v.ac.sampleRate * 0.45) continue;
    const o = v.osc('sine', freqs[i], at, decays[i] + 0.05);
    v.chain(o, v.perc(at, 0.0006, decays[i], amps[i] * peak), dest);
  }
}

/** A rising "bloop" bubble (Minnaert resonance sweeping up as it surfaces). */
export function bubble(v: Vox, at: number, f0: number, dur: number, peak: number, dest: AudioNode = v.out): void {
  const o = v.osc('sine', f0, at, dur + 0.02);
  sweep(o.frequency, at, f0, f0 * rr(1.3, 1.9), dur);
  v.chain(o, v.perc(at, 0.0015, dur, peak), dest);
}

export function bubbles(v: Vox, at: number, n: number, spread: number, fmin: number, fmax: number, peak: number, dest: AudioNode = v.out): void {
  for (let i = 0; i < n; i++) bubble(v, at + Math.random() * spread, rr(fmin, fmax), rr(0.025, 0.08), peak * rr(0.4, 1), dest);
}

/** FM bell / chime. ratio 3.5 = glassy chime, 1.4 = gong-ish, 2.76 = temple bell. */
export function bell(v: Vox, at: number, f: number, decay: number, peak: number, ratio = 3.5, index = 1.6, dest: AudioNode = v.out): void {
  const car = v.osc('sine', f, at, decay + 0.05);
  const mod = v.osc('sine', f * ratio, at, decay + 0.05);
  const mg = v.gain(0);
  mg.gain.setValueAtTime(f * index, at);
  mg.gain.setTargetAtTime(f * index * 0.04, at, decay * 0.18);
  mod.connect(mg);
  mg.connect(car.frequency);
  v.chain(car, v.perc(at, 0.002, decay, peak), dest);
  // A soft octave partial for warmth.
  const o2 = v.osc('sine', f * 2.001, at, decay * 0.5);
  v.chain(o2, v.perc(at, 0.002, decay * 0.4, peak * 0.18), dest);
}

export interface Formant { f: number; q: number; g: number }
export const VOWEL = {
  uh: [{ f: 640, q: 5, g: 1 }, { f: 1100, q: 6, g: 0.5 }, { f: 2450, q: 8, g: 0.22 }],
  oh: [{ f: 450, q: 5, g: 1 }, { f: 820, q: 6, g: 0.45 }, { f: 2600, q: 8, g: 0.12 }],
  ah: [{ f: 760, q: 5, g: 1 }, { f: 1250, q: 6, g: 0.6 }, { f: 2650, q: 8, g: 0.25 }],
  oo: [{ f: 350, q: 5, g: 1 }, { f: 800, q: 6, g: 0.35 }, { f: 2300, q: 8, g: 0.08 }],
  ee: [{ f: 320, q: 5, g: 0.8 }, { f: 2300, q: 7, g: 0.6 }, { f: 3000, q: 8, g: 0.3 }],
  growl: [{ f: 330, q: 3, g: 1 }, { f: 880, q: 4, g: 0.7 }, { f: 1900, q: 5, g: 0.3 }],
  squeal: [{ f: 1400, q: 3, g: 1 }, { f: 2800, q: 4, g: 0.6 }, { f: 4200, q: 5, g: 0.2 }],
} satisfies Record<string, Formant[]>;

export interface VoiceSpec {
  at: number;
  /** Pitch contour: [time offset, Hz] pairs; first entry is the start. */
  pitch: Array<[number, number]>;
  formants: Formant[];
  attack: number;
  hold: number;
  release: number;
  peak: number;
  /** Breath (noise) mix 0..1. */
  breath?: number;
  /** Throat roughness: amplitude-modulation rate (Hz) and depth 0..1. */
  roughHz?: number;
  rough?: number;
  /** Vibrato rate/depth in Hz. */
  vibHz?: number;
  vib?: number;
  wave?: OscillatorType;
  dest?: AudioNode;
  lowpass?: number;
}

/**
 * Source-filter voice: a sawtooth "glottis" plus breath noise through a
 * parallel formant bank. Used for grunts, animal calls, howls and choir.
 */
export function formantVoice(v: Vox, s: VoiceSpec): void {
  const dur = s.attack + s.hold + s.release + 0.05;
  const src = v.osc(s.wave ?? 'sawtooth', s.pitch[0][1], s.at, dur);
  const fp = src.frequency;
  fp.setValueAtTime(s.pitch[0][1], s.at);
  for (let i = 1; i < s.pitch.length; i++) fp.exponentialRampToValueAtTime(s.pitch[i][1], s.at + s.pitch[i][0]);
  if (s.vib) {
    const lfo = v.osc('sine', s.vibHz ?? 5.5, s.at, dur);
    const lg = v.gain(s.vib);
    lfo.connect(lg);
    lg.connect(src.frequency);
  }
  const mix = v.gain(1);
  const sg = v.gain(1 - (s.breath ?? 0.2) * 0.5);
  src.connect(sg);
  sg.connect(mix);
  if ((s.breath ?? 0.2) > 0) {
    const n = v.noise('pink', s.at, dur);
    const ng = v.gain((s.breath ?? 0.2) * 1.6);
    n.connect(ng);
    ng.connect(mix);
  }
  let pre: AudioNode = mix;
  if (s.rough) {
    const am = v.gain(1 - s.rough * 0.5);
    const lfo = v.osc('sine', s.roughHz ?? 30, s.at, dur);
    const depth = v.gain(s.rough * 0.5);
    lfo.connect(depth);
    depth.connect(am.gain);
    mix.connect(am);
    pre = am;
  }
  const sum = v.gain(2.2);
  for (const f of s.formants) {
    const bp = v.filter('bandpass', f.f, f.q);
    const g = v.gain(f.g);
    pre.connect(bp);
    bp.connect(g);
    g.connect(sum);
  }
  v.chain(sum, v.filter('lowpass', s.lowpass ?? 4000, 0.7), v.ahr(s.at, s.attack, s.hold, s.release, s.peak), s.dest ?? v.out);
}

// ── footsteps & movement ─────────────────────────────────────────────────────

/**
 * Footsteps are the most frequent sound in the game, so each surface/gait is
 * rendered as a handful of round-robin variants (never the same one twice in
 * a row) and played back from a buffer.
 */
const STEP_VARIANTS = 6;

export function footstep(v: Vox, surface: SurfaceType, sprint: boolean, weight = 1): void {
  const id = `${surface}:${sprint ? 1 : 0}`;
  const k = variant(`step:${id}`, STEP_VARIANTS);
  if (!playPrerendered(v, `step:${id}:${k}`, 0.8, v.t, weight, (o) => footstepLive(o, surface, sprint, 1))) footstepLive(v, surface, sprint, weight);
}

function footstepLive(v: Vox, surface: SurfaceType, sprint: boolean, weight: number): void {
  const t = v.t;
  const k = (sprint ? 1.3 : 1) * weight;
  const sp = sprint ? 0.85 : 1;
  const br = sprint ? 1.15 : 1;
  const gap = sprint ? rr(0.025, 0.045) : rr(0.05, 0.085);
  const toe = t + gap;
  switch (surface) {
    case 'sand': {
      burst(v, t, 'brown', 'lowpass', jit(220, 0.2), 0.7, 0.004, 0.09 * sp, 0.3 * k);
      grit(v, t, 0.11 * sp, 14, jit(2200, 0.3) * br, 0.9, 0.9 * k, 0.003, 0.008);
      grit(v, toe, 0.07 * sp, 9, jit(2600, 0.3) * br, 0.9, 0.55 * k, 0.003, 0.007);
      break;
    }
    case 'wetsand': {
      burst(v, t, 'brown', 'lowpass', jit(300, 0.2), 0.7, 0.005, 0.12 * sp, 0.4 * k);
      const f = v.filter('bandpass', 1400, 3);
      sweep(f.frequency, t + 0.01, jit(1400, 0.15), jit(450, 0.15), 0.12);
      v.chain(v.noise('pink', t, 0.3), f, v.perc(t + 0.01, 0.01, 0.16 * sp, 1.3 * k), v.out);
      grit(v, t, 0.06, 6, 1300, 1, 0.3 * k);
      const lift = toe + rr(0.1, 0.16);
      const f2 = v.filter('bandpass', 800, 4);
      sweep(f2.frequency, lift, jit(800, 0.2), jit(1700, 0.2), 0.08);
      v.chain(v.noise('pink', lift, 0.2), f2, v.perc(lift, 0.02, 0.1, 0.7 * k), v.out);
      break;
    }
    case 'grass': {
      const hp = v.filter('highpass', 1500, 0.7);
      v.chain(v.noise('white', t, 0.4), hp, v.filter('bandpass', jit(4200, 0.25) * br, 0.6),
        v.grains(t, 0.18 * sp, 22, 0.8 * k, 0.006, 0.02, (u) => Math.sin(Math.PI * Math.min(1, u * 1.4 + 0.1))), v.out);
      burst(v, t, 'brown', 'lowpass', 160, 0.7, 0.006, 0.08, 0.22 * k);
      grit(v, toe, 0.12 * sp, 12, jit(5000, 0.2), 0.7, 0.45 * k, 0.005, 0.015);
      break;
    }
    case 'dirt': {
      burst(v, t, 'brown', 'lowpass', jit(260, 0.2), 0.7, 0.003, 0.08 * sp, 0.45 * k);
      grit(v, t, 0.06, 8, jit(1200, 0.25) * br, 1.2, 0.55 * k);
      burst(v, toe, 'brown', 'lowpass', jit(300, 0.2), 0.7, 0.003, 0.06 * sp, 0.25 * k);
      grit(v, toe, 0.05, 6, jit(1500, 0.25) * br, 1.2, 0.4 * k);
      break;
    }
    case 'rock': {
      burst(v, t, 'white', 'bandpass', jit(2600, 0.2) * br, 1.8, 0.0005, 0.025, 1.0 * k);
      burst(v, t, 'pink', 'lowpass', 600, 0.7, 0.003, 0.06 * sp, 0.3 * k);
      modes(v, t, [jit(1100, 0.15), jit(2300, 0.15)], [0.03, 0.02], [0.08, 0.04], k);
      burst(v, toe, 'white', 'bandpass', jit(3000, 0.2) * br, 1.8, 0.0005, 0.02, 0.6 * k);
      grit(v, toe + 0.01, 0.08, 6, 3500, 1, 0.35 * k);
      break;
    }
    case 'wood': {
      const b = jit(210, 0.12);
      modes(v, t, [b, b * 2.4, b * 4.1, b * 6.3], [0.14 * sp, 0.09, 0.06, 0.04], [0.14, 0.08, 0.045, 0.025], k);
      burst(v, t, 'white', 'highpass', 3000, 0.7, 0.0003, 0.01, 0.25 * k);
      burst(v, t, 'brown', 'lowpass', 250, 0.7, 0.003, 0.07, 0.25 * k);
      modes(v, toe, [b * 1.1, b * 2.6], [0.08, 0.05], [0.12, 0.06], k);
      break;
    }
    case 'water': {
      burst(v, t, 'white', 'bandpass', jit(1400, 0.25) * br, 0.8, 0.008, 0.22 * sp, 0.6 * k);
      burst(v, t, 'pink', 'lowpass', 500, 0.7, 0.02, 0.3, 0.4 * k);
      bubbles(v, t + 0.02, Math.floor(rr(2, 5)), 0.2, 600, 1400, 0.06 * k);
      break;
    }
  }
}

export function swimStroke(v: Vox, underwater: boolean): void {
  const t = v.t;
  if (underwater) {
    burst(v, t, 'brown', 'lowpass', 420, 0.7, 0.15, 0.4, 0.5);
    bubbles(v, t + 0.05, Math.floor(rr(4, 8)), 0.35, 280, 900, 0.07);
    return;
  }
  const f = v.filter('bandpass', 500, 0.7);
  sweep(f.frequency, t, jit(500, 0.15), jit(1100, 0.15), 0.3);
  v.chain(v.noise('pink', t, 0.6), f, v.ahr(t, 0.12, 0.05, 0.35, 0.55), v.out);
  grit(v, t + 0.2, 0.35, 12, 2500, 1, 0.3, 0.003, 0.01);
  bubbles(v, t + 0.1, 2, 0.2, 400, 800, 0.04);
}

export function jump(v: Vox): void {
  const t = v.t;
  burst(v, t, 'white', 'bandpass', 3000, 0.8, 0.02, 0.14, 0.1);
  const f1 = v.filter('bandpass', jit(1300, 0.1), 2);
  v.chain(v.noise('pink', t, 0.35), f1, v.ahr(t, 0.03, 0.05, 0.18, 0.18), v.out);
  burst(v, t, 'brown', 'lowpass', 300, 0.7, 0.003, 0.08, 0.2);
}

export function land(v: Vox, surface: SurfaceType, velocity: number): void {
  trim(v, 0.75);
  const t = v.t;
  const k = Math.max(0.15, Math.min(1, (velocity - 3) / 12));
  thump(v, t, 90, 42, 0.18 + 0.12 * k, 0.4 * k);
  burst(v, t, 'brown', 'lowpass', 350, 0.7, 0.003, 0.2, 0.35 * k);
  footstep(v, surface, true, 0.5 + 0.5 * k);
  if (velocity > 13) {
    formantVoice(v, { at: t + 0.04, pitch: [[0, 120], [0.05, 135], [0.25, 95]], formants: VOWEL.uh, attack: 0.02, hold: 0.06, release: 0.18, peak: 0.25, breath: 0.35 });
  }
}

export function splashIn(v: Vox, big = 1): void {
  const t = v.t;
  const f = v.filter('bandpass', 3000, 0.9);
  sweep(f.frequency, t, 3000, 700, 0.25);
  v.chain(v.noise('white', t, 0.7), f, v.perc(t, 0.005, 0.5, 0.6 * big), v.out);
  burst(v, t, 'brown', 'lowpass', 400, 0.7, 0.01, 0.6, 0.5 * big);
  thump(v, t, 70, 40, 0.2, 0.3 * big);
  const hp = v.filter('highpass', 4000, 0.7);
  v.chain(v.noise('white', t + 0.08, 1), hp, v.grains(t + 0.08, 0.7, 26, 0.6 * big, 0.002, 0.008), v.out);
  bubbles(v, t + 0.1, 10, 0.8, 350, 1300, 0.08 * big);
}

export function splashOut(v: Vox): void {
  const t = v.t;
  const f = v.filter('bandpass', 1800, 0.7);
  v.chain(v.noise('pink', t, 1.3), f, v.ahr(t, 0.02, 0.1, 0.9, 0.35), v.out);
  burst(v, t, 'brown', 'lowpass', 500, 0.7, 0.01, 0.3, 0.3);
  for (let i = 0; i < 8; i++) bubble(v, t + 0.2 + Math.random() * 1.4, rr(1200, 2500), rr(0.015, 0.03), rr(0.03, 0.07));
}

export function submerge(v: Vox): void {
  const t = v.t;
  burst(v, t, 'brown', 'lowpass', 600, 0.7, 0.02, 0.55, 0.5);
  bubbles(v, t, 8, 0.5, 250, 900, 0.07);
}

export function surfaceGasp(v: Vox): void {
  const t = v.t;
  formantVoice(v, { at: t + 0.05, pitch: [[0, 180]], formants: VOWEL.ah, attack: 0.08, hold: 0.06, release: 0.3, peak: 0.16, breath: 1, });
  splashOut(v);
}

/** Out of stamina: a heavy, ragged breath out as the arm sags. */
export function exhale(v: Vox): void {
  const t = v.t;
  formantVoice(v, { at: t + 0.05, pitch: [[0, 150], [0.4, 110]], formants: VOWEL.uh, attack: 0.06, hold: 0.12, release: 0.45, peak: 0.13, breath: 1, roughHz: 22, rough: 0.4 });
  formantVoice(v, { at: t + 0.85, pitch: [[0, 170]], formants: VOWEL.ah, attack: 0.12, hold: 0.05, release: 0.3, peak: 0.08, breath: 1 });
}

// ── tools & harvesting ───────────────────────────────────────────────────────

export function swing(v: Vox, item: string | null): void {
  trim(v, 0.7);
  const t = v.t;
  const spec = item === 'stone_axe' ? { a: 350, b: 1400, c: 500, d: 0.32, q: 1.2, g: 0.45 }
    : item === 'spear' ? { a: 700, b: 2600, c: 900, d: 0.22, q: 2, g: 0.4 }
    : item === 'torch' ? { a: 250, b: 900, c: 300, d: 0.35, q: 1, g: 0.4 }
    : { a: 500, b: 1800, c: 700, d: 0.18, q: 1, g: 0.3 };
  const d = jit(spec.d, 0.1);
  const f = v.filter('bandpass', spec.a, spec.q);
  const fp = f.frequency;
  fp.setValueAtTime(jit(spec.a, 0.15), t);
  fp.exponentialRampToValueAtTime(jit(spec.b, 0.15), t + d * 0.45);
  fp.exponentialRampToValueAtTime(jit(spec.c, 0.15), t + d);
  const env = v.gain(0);
  env.gain.setValueAtTime(0, t);
  env.gain.linearRampToValueAtTime(spec.g, t + d * 0.45);
  env.gain.setTargetAtTime(0, t + d * 0.45, d * 0.2);
  v.until(t + d * 1.6);
  const p = v.pan(0.35);
  p.pan.setValueAtTime(0.35, t);
  p.pan.linearRampToValueAtTime(-0.35, t + d);
  v.chain(v.noise('pink', t, d * 1.8), f, env, p, v.out);
  // Air detail
  const hp = v.filter('highpass', 3200, 0.7);
  const env2 = v.ahr(t + d * 0.25, d * 0.2, 0.01, d * 0.4, spec.g * 0.25);
  v.chain(v.noise('white', t, d * 1.8), hp, env2, v.out);
  if (item === 'torch') {
    // Flame flutter.
    const lp = v.filter('lowpass', 500, 0.7);
    const g = v.grains(t, d, 18, 0.9, 0.01, 0.03, (u) => Math.sin(Math.PI * u));
    v.chain(v.noise('brown', t, d + 0.3), lp, g, v.out);
  }
}

export function chopWood(v: Vox, kind: string): void {
  const t = v.t;
  const palm = /palm/.test(kind);
  const b = jit(palm ? 135 : 175, 0.08);
  burst(v, t, 'white', 'highpass', 2500, 0.7, 0.0005, 0.012, 0.45);
  burst(v, t, 'pink', 'bandpass', jit(1800, 0.2), 1, 0.001, 0.05, 0.4);
  modes(v, t, [b, b * 2.31, b * 3.93, b * 6.12, b * 8.9], [0.26, 0.18, 0.12, 0.07, 0.04], [0.3, 0.2, 0.12, 0.07, 0.04], 1);
  thump(v, t, 110, 70, 0.12, 0.35);
  grit(v, t + 0.01, 0.12, 5, 3000, 1, 0.25);
}

export function stoneHit(v: Vox): void {
  const t = v.t;
  burst(v, t, 'white', 'highpass', 3000, 0.7, 0.0003, 0.008, 0.5);
  const b = jit(1750, 0.1);
  modes(v, t, [b, b * 1.66, b * 2.46, b * 3.5], [0.09, 0.07, 0.05, 0.035], [0.14, 0.1, 0.07, 0.05], 1);
  grit(v, t, 0.04, 6, 3500, 0.8, 0.5);
  burst(v, t, 'brown', 'lowpass', 300, 0.7, 0.002, 0.06, 0.35);
  grit(v, t + 0.05, 0.2, 8, 4000, 1, 0.18, 0.002, 0.006, (u) => 1 - u);
}

export function plantHit(v: Vox): void {
  const t = v.t;
  const hp = v.filter('highpass', 1800, 0.7);
  v.chain(v.noise('white', t, 0.5), hp, v.filter('bandpass', jit(4500, 0.2), 0.5),
    v.grains(t, 0.35, 30, 0.8, 0.004, 0.015, (u) => Math.pow(1 - u, 1.5)), v.out);
  burst(v, t, 'white', 'bandpass', jit(1600, 0.2), 3, 0.0005, 0.025, 0.5);
  const f = v.filter('bandpass', 1200, 0.6);
  v.chain(v.noise('pink', t, 0.35), f, v.ahr(t, 0.03, 0.02, 0.25, 0.2), v.out);
}

export function fleshHit(v: Vox): void {
  const t = v.t;
  thump(v, t, 85, 50, 0.14, 0.5);
  burst(v, t, 'brown', 'lowpass', 450, 0.7, 0.002, 0.12, 0.45);
  burst(v, t, 'white', 'bandpass', 900, 1.5, 0.001, 0.04, 0.35);
  const f = v.filter('bandpass', 1100, 4);
  sweep(f.frequency, t + 0.01, 1100, 500, 0.08);
  v.chain(v.noise('pink', t, 0.2), f, v.perc(t + 0.01, 0.005, 0.09, 0.4), v.out);
}

export function harvestHit(v: Vox, material: string, kind: string): void {
  trim(v, 0.8);
  if (material === 'wood') chopWood(v, kind);
  else if (material === 'stone') stoneHit(v);
  else if (material === 'plant') plantHit(v);
  else fleshHit(v);
}

/** Creak under strain, crack, rush of foliage, then the ground-shaking crash. */
export function treeFall(v: Vox, palm = false): void {
  trim(v, 0.65);
  const t = v.t;
  const creakDur = 1.3;
  for (let c = 0; c < 2; c++) {
    const rate = rr(38, 62) * (c ? 1.35 : 1);
    const saw = v.osc('sawtooth', rate, t, creakDur + 0.2);
    saw.frequency.setValueCurveAtTime(wanderCurve(24, rate, 0.35, 0.7), t, creakDur);
    const body = v.gain(1);
    const b1 = v.filter('bandpass', jit(palm ? 440 : 520, 0.1), 6);
    const b2 = v.filter('bandpass', jit(palm ? 980 : 1150, 0.1), 7);
    saw.connect(b1); saw.connect(b2); b1.connect(body); b2.connect(body);
    const amp = v.gain(0);
    const curve = wanderCurve(20, 1, 0.8, 0.5);
    for (let i = 0; i < curve.length; i++) curve[i] = Math.max(0, curve[i]) * (0.3 + 0.7 * (i / curve.length)) * (c ? 0.6 : 1) * 0.55;
    // A value curve owns its param until it ends, and any event inside that
    // span throws. (start + duration) can round past t + creakDur, so the
    // release starts a hair after the curve's own end.
    const cs = t + c * 0.25;
    const cd = creakDur - c * 0.25;
    amp.gain.setValueCurveAtTime(curve, cs, cd);
    amp.gain.setTargetAtTime(0, cs + cd + 0.002, 0.05);
    v.chain(body, amp, v.out);
  }
  grit(v, t + 0.2, 1.1, 18, 2000, 1, 0.35, 0.002, 0.006, (u) => 0.3 + u);
  const crack = t + creakDur;
  burst(v, crack, 'white', 'bandpass', 1800, 0.7, 0.0005, 0.08, 0.6);
  modes(v, crack, [150, 345, 590], [0.3, 0.2, 0.12], [0.2, 0.12, 0.07], 1);
  // Falling: air rushing through the canopy.
  const fall = crack + 0.05;
  const ff = v.filter('bandpass', 800, 0.8);
  sweep(ff.frequency, fall, 700, 2600, 1.3);
  v.chain(v.noise('pink', fall, 1.8), ff, v.ahr(fall, 1.2, 0.05, 0.3, 0.35), v.out);
  grit(v, fall + 0.4, 1.0, 30, 5000, 0.6, 0.25, 0.004, 0.015, (u) => u);
  // Impact.
  const hit = crack + 1.3;
  thump(v, hit, 58, 30, 0.9, 0.6);
  const lp = v.filter('lowpass', 900, 0.7);
  sweep(lp.frequency, hit, 900, 180, 1.0);
  v.chain(v.noise('brown', hit, 1.6), lp, v.perc(hit, 0.005, 1.3, 0.6), v.out);
  grit(v, hit, 1.1, 40, 2800, 0.7, 0.45, 0.003, 0.012, (u) => Math.pow(1 - u, 2));
  thump(v, hit + 0.26, 70, 40, 0.3, 0.25);
  thump(v, hit + 0.47, 80, 45, 0.2, 0.12);
  if (palm) grit(v, hit + 0.05, 0.9, 20, 6000, 0.7, 0.2, 0.006, 0.02, (u) => 1 - u);
}

export function rockCrumble(v: Vox): void {
  const t = v.t;
  burst(v, t, 'white', 'highpass', 2500, 0.7, 0.0003, 0.012, 0.6);
  const b = jit(1400, 0.1);
  modes(v, t, [b, b * 1.7, b * 2.5], [0.1, 0.07, 0.05], [0.15, 0.1, 0.06], 1);
  burst(v, t, 'brown', 'lowpass', 180, 0.7, 0.05, 1.2, 0.45);
  grit(v, t + 0.03, 1.4, 34, 3500, 0.7, 0.45, 0.002, 0.007, (u) => Math.pow(1 - u, 1.5));
  grit(v, t + 0.05, 1.0, 9, 1500, 1, 0.5, 0.004, 0.012, (u) => Math.pow(1 - u, 1.2));
  burst(v, t + 0.1, 'white', 'highpass', 5000, 0.7, 0.1, 1.0, 0.05);
}

export function plantDone(v: Vox): void {
  plantHit(v);
  const t = v.t + 0.1;
  const hp = v.filter('highpass', 2000, 0.7);
  v.chain(v.noise('white', t, 0.8), hp, v.grains(t, 0.6, 30, 0.5, 0.005, 0.02, (u) => 1 - u), v.out);
  burst(v, t + 0.05, 'white', 'bandpass', 1400, 3, 0.0005, 0.03, 0.45);
}

// ── inventory, crafting, survival ────────────────────────────────────────────

const PLUCK_NOTES = [880, 987.77, 1108.73, 1318.51, 1479.98];

export function pickup(v: Vox, count = 1): void {
  const t = v.t;
  const f = pick(PLUCK_NOTES);
  pluckTone(v, t, f, 0.16);
  if (count > 1) pluckTone(v, t + 0.06, f * 1.3348, 0.1);
  const bp = v.filter('bandpass', 1400, 0.8);
  v.chain(v.noise('pink', t, 0.2), bp, v.ahr(t, 0.01, 0.01, 0.09, 0.12), v.out);
}

/** Soft harp-harmonic pluck. */
export function pluckTone(v: Vox, at: number, f: number, peak: number, decay = 0.35, dest: AudioNode = v.out): void {
  const o = v.osc('sine', f * 1.01, at, decay + 0.05);
  o.frequency.setTargetAtTime(f, at, 0.01);
  v.chain(o, v.perc(at, 0.003, decay, peak), dest);
  const o2 = v.osc('sine', f * 2, at, decay * 0.4);
  v.chain(o2, v.perc(at, 0.001, decay * 0.3, peak * 0.35), dest);
  const o3 = v.osc('triangle', f * 0.5, at, decay * 0.6);
  v.chain(o3, v.perc(at, 0.003, decay * 0.5, peak * 0.3), dest);
}

export function shardPickup(v: Vox): void {
  const t = v.t;
  const base = [1174.66, 1760, 2349.32, 2637.02, 3520];
  base.forEach((f, i) => bell(v, t + i * 0.07, f, 2.2 - i * 0.2, 0.07, 3.5, 0.8));
  const bp = v.filter('bandpass', 5000, 1.5);
  v.chain(v.noise('white', t, 2.5), bp, v.ahr(t, 0.6, 0.4, 1.4, 0.08), v.out);
  thump(v, t, 110, 55, 0.6, 0.2);
}

export function crafted(v: Vox): void {
  const t = v.t;
  grit(v, t, 0.22, 16, 2000, 0.8, 0.4, 0.004, 0.012, undefined, v.out, 'pink');
  const saw = v.osc('sawtooth', 170, t + 0.12, 0.2);
  sweep(saw.frequency, t + 0.12, 170, 260, 0.14);
  v.chain(saw, v.filter('bandpass', 1200, 3), v.ahr(t + 0.12, 0.03, 0.05, 0.08, 0.12), v.out);
  modes(v, t + 0.28, [260, 610, 1030], [0.12, 0.08, 0.05], [0.18, 0.1, 0.05], 1);
  const notes = [587.33, 880, 1174.66, 1318.51];
  notes.forEach((f, i) => bell(v, t + 0.34 + i * 0.075, f, 1.3, 0.09 - i * 0.01, 3.5, 1.2));
}

export function placed(v: Vox): void {
  trim(v, 0.8);
  const t = v.t;
  thump(v, t, 72, 44, 0.22, 0.45);
  burst(v, t, 'brown', 'lowpass', 300, 0.7, 0.003, 0.25, 0.45);
  for (let i = 0; i < 3; i++) {
    const b = rr(170, 260);
    modes(v, t + [0, 0.08, 0.17][i] + rr(-0.01, 0.01), [b, b * 2.4, b * 4], [0.12, 0.08, 0.05], [0.2, 0.1, 0.05], 1 - i * 0.25);
  }
  grit(v, t + 0.02, 0.3, 14, 3000, 0.7, 0.25);
}

export function equip(v: Vox): void {
  const t = v.t;
  grit(v, t, 0.1, 8, 2500, 0.8, 0.35, 0.003, 0.01, undefined, v.out, 'pink');
  modes(v, t + 0.06, [jit(330, 0.1), jit(760, 0.1)], [0.06, 0.04], [0.1, 0.05], 1);
}

type Food = 'crunchy' | 'soft' | 'coconut' | 'chewy';
function foodType(item: string): Food {
  if (item === 'coconut') return 'coconut';
  if (item === 'berries') return 'soft';
  if (/cooked|raw_meat|fish/.test(item)) return 'chewy';
  return 'crunchy';
}

function bite(v: Vox, at: number, food: Food, k = 1): void {
  if (food === 'crunchy' || food === 'coconut') {
    const lp = v.filter('lowpass', 3500, 0.7);
    v.chain(v.noise('white', at, 0.25), v.filter('bandpass', jit(2200, 0.2), 0.9), lp,
      v.grains(at, 0.09, Math.floor(rr(10, 16)), 0.9 * k, 0.003, 0.009), v.out);
  } else {
    const f = v.filter('bandpass', 1300, 2);
    sweep(f.frequency, at, jit(1300, 0.15), jit(600, 0.15), 0.1);
    v.chain(v.noise('pink', at, 0.25), f, v.perc(at, 0.01, 0.12, 0.7 * k), v.out);
    grit(v, at, 0.07, 5, 1500, 1, 0.25 * k);
  }
  burst(v, at, 'brown', 'lowpass', 200, 0.7, 0.002, 0.05, 0.2 * k);
}

export function eat(v: Vox, item: string): void {
  const t = v.t;
  const food = foodType(item);
  let at = t;
  if (food === 'coconut') {
    modes(v, t, [310, 720, 1230], [0.12, 0.08, 0.05], [0.25, 0.12, 0.06], 1);
    burst(v, t, 'white', 'highpass', 2500, 0.7, 0.0005, 0.02, 0.3);
    gulp(v, t + 0.35, 0.8);
    gulp(v, t + 0.8, 0.7);
    return;
  }
  const n = food === 'chewy' ? 4 : 3;
  for (let i = 0; i < n; i++) {
    bite(v, at, food, 1 - i * 0.12);
    at += rr(0.22, 0.32);
  }
  gulp(v, at + 0.1, 0.6);
}

/** Throat "glk" swallow with a little liquid. */
export function gulp(v: Vox, at: number, k = 1): void {
  const f = v.filter('bandpass', 1100, 8);
  sweep(f.frequency, at, jit(1100, 0.1), jit(350, 0.1), 0.07);
  v.chain(v.noise('white', at, 0.15), f, v.perc(at, 0.003, 0.08, 2.2 * k), v.out);
  thump(v, at + 0.01, 170, 95, 0.07, 0.22 * k);
  const f2 = v.filter('bandpass', 700, 2);
  v.chain(v.noise('pink', at, 0.3), f2, v.ahr(at, 0.03, 0.02, 0.15, 0.25 * k), v.out);
  bubble(v, at + 0.03, rr(300, 500), 0.05, 0.05 * k);
}

export function drink(v: Vox, amount: number): void {
  const n = Math.max(2, Math.min(4, Math.round(amount / 15)));
  for (let i = 0; i < n; i++) gulp(v, v.t + i * jit(0.42, 0.08), 1 - i * 0.08);
  const at = v.t + n * 0.42 + 0.1;
  formantVoice(v, { at, pitch: [[0, 170]], formants: VOWEL.ah, attack: 0.06, hold: 0.05, release: 0.35, peak: 0.1, breath: 1 });
}

export function hurt(v: Vox, amount: number, source: string): void {
  const t = v.t;
  const k = Math.max(0.3, Math.min(1, amount / 30));
  const internal = /hunger|thirst|starv|dehydrat/.test(source);
  if (!internal) {
    thump(v, t, 90, 45, 0.16, 0.45 * k);
    burst(v, t, 'brown', 'lowpass', 800, 0.7, 0.001, 0.12, 0.4 * k);
    burst(v, t, 'white', 'bandpass', 1500, 1, 0.0005, 0.03, 0.3 * k);
  }
  if (/drown|water/.test(source)) bubbles(v, t, 6, 0.3, 250, 700, 0.08);
  const f0 = rr(105, 130);
  formantVoice(v, {
    at: t + 0.03,
    pitch: internal ? [[0, f0 * 0.9], [0.4, f0 * 0.75]] : [[0, f0], [0.04, f0 * 1.15], [0.25, f0 * 0.8]],
    formants: internal ? VOWEL.oh : VOWEL.uh,
    attack: internal ? 0.1 : 0.025, hold: internal ? 0.15 : 0.06, release: internal ? 0.4 : 0.18,
    peak: (internal ? 0.18 : 0.3) * (0.7 + 0.3 * k), breath: 0.4, rough: 0.3, roughHz: rr(22, 30),
  });
}

export function died(v: Vox): void {
  trim(v, 0.6);
  const t = v.t;
  hurt(v, 40, 'fall');
  formantVoice(v, { at: t + 0.35, pitch: [[0, 95], [1.2, 68]], formants: VOWEL.oh, attack: 0.2, hold: 0.4, release: 0.9, peak: 0.2, breath: 0.6, rough: 0.35, roughHz: 20 });
  const beats = [0.9, 1.15, 2.1, 2.38, 3.6, 3.92];
  beats.forEach((b, i) => thump(v, t + b, 58, 38, 0.14, 0.4 * (1 - i / 7)));
  const lp = v.filter('lowpass', 400, 0.7);
  v.chain(v.noise('brown', t, 4.5), lp, v.ahr(t + 0.3, 1.5, 0.5, 2, 0.3), v.out);
}

// ── UI & feedback ────────────────────────────────────────────────────────────

export function questUpdated(v: Vox): void {
  bell(v, v.t, 880, 1.4, 0.1, 3.5, 0.9);
  bell(v, v.t + 0.11, 1174.66, 1.8, 0.1, 3.5, 0.9);
}

export function questCompleted(v: Vox): void {
  const t = v.t;
  [587.33, 739.99, 880, 1174.66].forEach((f, i) => bell(v, t + i * 0.12, f, 2.2, 0.11, 3.5, 1));
  const o = v.osc('sine', 146.83, t, 2.5);
  v.chain(o, v.perc(t, 0.01, 2.2, 0.14), v.out);
  const tri = v.osc('triangle', 1174.66, t + 0.4, 2.2);
  v.chain(tri, v.ahr(t + 0.4, 0.4, 0.3, 1.2, 0.035), v.out);
}

export function loreReveal(v: Vox): void {
  const t = v.t;
  const f = v.filter('bandpass', 800, 2.5);
  sweep(f.frequency, t, 700, 3200, 1.6);
  v.chain(v.noise('pink', t, 2.6), f, v.ahr(t, 1.0, 0.3, 1.2, 0.35), v.out);
  burst(v, t, 'brown', 'lowpass', 160, 0.7, 0.3, 1.2, 0.2);
}

export function toastTick(v: Vox, kind?: string): void {
  const t = v.t;
  if (kind === 'bad') {
    modes(v, t, [520, 390], [0.08, 0.1], [0.12, 0.1], 1);
    return;
  }
  burst(v, t, 'white', 'bandpass', 3000, 4, 0.0003, 0.018, 0.5);
  if (kind === 'good') pluckTone(v, t + 0.05, 1760, 0.06, 0.25);
  if (kind === 'warn') modes(v, t + 0.06, [900, 900 * 2.4], [0.06, 0.04], [0.08, 0.03], 1);
}

export function uiClick(v: Vox): void {
  const t = v.t;
  const o = v.osc('sine', 1200, t, 0.05);
  sweep(o.frequency, t, 1200, 780, 0.025);
  v.chain(o, v.perc(t, 0.0005, 0.03, 0.12), v.out);
  burst(v, t, 'white', 'bandpass', 4000, 3, 0.0003, 0.01, 0.3);
}

export function uiHover(v: Vox): void {
  const o = v.osc('sine', 2400, v.t, 0.03);
  v.chain(o, v.perc(v.t, 0.001, 0.02, 0.03), v.out);
}

export function uiPanel(v: Vox, open: boolean): void {
  const t = v.t;
  const f = v.filter('bandpass', open ? 900 : 2200, 1);
  sweep(f.frequency, t, open ? 900 : 2200, open ? 2200 : 900, 0.12);
  v.chain(v.noise('pink', t, 0.25), f, v.ahr(t, 0.04, 0.02, 0.12, 0.3), v.out);
}

/** Rescue ship horn on the horizon (a low, beating, slightly nasal chord). */
export function shipHorn(v: Vox): void {
  const t = v.t;
  const bus = v.gain(1);
  for (const [f, det] of [[98, 0], [98, 7], [123.47, -5], [146.83, 4]] as const) {
    const o = v.osc('sawtooth', f, t, 4.5, det);
    o.connect(bus);
  }
  const lp = v.filter('lowpass', 500, 1.5);
  lp.frequency.setValueAtTime(250, t);
  lp.frequency.linearRampToValueAtTime(700, t + 0.6);
  lp.frequency.setTargetAtTime(450, t + 1.2, 0.8);
  v.chain(bus, lp, v.filter('peaking', 350, 2, 6), v.ahr(t, 0.45, 2.5, 1.2, 0.1), v.out);
}

// ── creatures ────────────────────────────────────────────────────────────────

function boarSnort(v: Vox, at: number, peak: number): void {
  const b1 = v.filter('bandpass', jit(450, 0.1), 2);
  const b2 = v.filter('bandpass', jit(1100, 0.1), 3);
  const src = v.noise('pink', at, 0.3);
  const env = v.perc(at, 0.01, 0.16, peak);
  src.connect(b1); src.connect(b2); b1.connect(env); b2.connect(env);
  env.connect(v.out);
}

function boarGrunt(v: Vox, at: number, peak: number, dur = 0.25): void {
  formantVoice(v, { at, pitch: [[0, jit(95, 0.1)], [dur, 72]], formants: VOWEL.oh, attack: 0.02, hold: dur * 0.4, release: dur * 0.6, peak, breath: 0.4, rough: 0.8, roughHz: 18, lowpass: 900 });
}

function squeal(v: Vox, at: number, dur: number, a: number, b: number, c: number, peak: number): void {
  formantVoice(v, { at, pitch: [[0, a], [dur * 0.3, b], [dur, c]], formants: VOWEL.squeal, attack: 0.03, hold: dur * 0.5, release: dur * 0.5, peak, breath: 0.35, vibHz: 12, vib: 40, rough: 0.3, roughHz: 55, lowpass: 5000 });
}

function growl(v: Vox, at: number, dur: number, f: number, roughHz: number, peak: number): void {
  formantVoice(v, {
    at, pitch: [[0, f * 0.9], [dur * 0.3, f * 1.05], [dur, f * 0.85]], formants: VOWEL.growl,
    attack: dur * 0.25, hold: dur * 0.45, release: dur * 0.3, peak, breath: 0.5, rough: 0.75, roughHz, vibHz: 3, vib: f * 0.05, lowpass: 2500,
  });
}

function clicks(v: Vox, at: number, n: number, peak: number): void {
  for (let i = 0; i < n; i++) burst(v, at + i * rr(0.04, 0.08), 'white', 'bandpass', jit(3500, 0.2), 6, 0.0003, 0.006, peak);
}

type CreatureClass = 'boar' | 'stalker' | 'crab' | 'fish' | 'bird' | 'other';
export function creatureClass(kind: string): CreatureClass {
  const k = (kind ?? '').toLowerCase();
  if (/boar|pig|hog/.test(k)) return 'boar';
  if (/stalker|jackal|wolf|hound/.test(k)) return 'stalker';
  if (/crab/.test(k)) return 'crab';
  if (/fish/.test(k)) return 'fish';
  if (/bird|gull|parrot|bat/.test(k)) return 'bird';
  return 'other';
}

export function creatureAlert(v: Vox, kind: string): void {
  const t = v.t;
  switch (creatureClass(kind)) {
    case 'boar':
      boarSnort(v, t, 0.45); boarSnort(v, t + rr(0.15, 0.22), 0.4);
      boarGrunt(v, t + 0.4, 0.4);
      if (chance(0.6)) squeal(v, t + 0.75, 0.35, 850, 1250, 900, 0.22);
      break;
    case 'stalker':
      growl(v, t, rr(1.2, 1.6), rr(68, 82), rr(26, 34), 0.45);
      break;
    case 'crab': clicks(v, t, 5, 0.4); break;
    case 'fish': splashIn(v, 0.25); break;
    case 'bird': wingFlutter(v, t, 0.6); break;
    default: boarGrunt(v, t, 0.35);
  }
}

export function creatureAttack(v: Vox, kind: string): void {
  const t = v.t;
  switch (creatureClass(kind)) {
    case 'boar':
      squeal(v, t, 0.45, 950, 1400, 1000, 0.3);
      boarGrunt(v, t + 0.3, 0.45, 0.2);
      thump(v, t + 0.35, 90, 50, 0.12, 0.35);
      break;
    case 'stalker':
      growl(v, t, 0.5, rr(115, 140), 45, 0.5);
      burst(v, t + 0.38, 'white', 'bandpass', 2500, 2, 0.0005, 0.02, 0.6);
      modes(v, t + 0.38, [900, 1900], [0.03, 0.02], [0.15, 0.08], 1);
      break;
    case 'crab': clicks(v, t, 3, 0.55); break;
    default: fleshHit(v);
  }
}

export function creatureDied(v: Vox, kind: string): void {
  const t = v.t;
  switch (creatureClass(kind)) {
    case 'boar':
      squeal(v, t, 1.1, 1100, 1200, 480, 0.25);
      boarGrunt(v, t + 1.0, 0.3, 0.35);
      thump(v, t + 1.1, 70, 40, 0.3, 0.4);
      break;
    case 'stalker':
      formantVoice(v, { at: t, pitch: [[0, 720], [0.3, 380]], formants: VOWEL.ee, attack: 0.01, hold: 0.1, release: 0.2, peak: 0.28, breath: 0.3 });
      formantVoice(v, { at: t + 0.4, pitch: [[0, 600], [1.0, 300]], formants: VOWEL.oo, attack: 0.1, hold: 0.4, release: 0.5, peak: 0.15, breath: 0.4, vibHz: 7, vib: 15 });
      thump(v, t + 0.3, 70, 40, 0.25, 0.3);
      break;
    case 'crab':
      stoneHit(v);
      break;
    case 'fish':
      splashIn(v, 0.2);
      break;
    default:
      fleshHit(v);
  }
}

export function wingFlutter(v: Vox, at: number, peak: number): void {
  const bp = v.filter('bandpass', 1200, 0.7);
  const g = v.gain(0);
  const n = 12;
  for (let i = 0; i < n; i++) {
    const tt = at + i * rr(0.05, 0.07);
    g.gain.setValueAtTime(peak * (1 - i / n), tt);
    g.gain.setTargetAtTime(0, tt, 0.012);
  }
  v.until(at + 1);
  v.chain(v.noise('pink', at, 1), bp, g, v.out);
}

// ── fire ─────────────────────────────────────────────────────────────────────

/** A single louder log pop (layered over the crackle loop now and then). */
export function firePop(v: Vox): void {
  const t = v.t;
  burst(v, t, 'white', 'bandpass', jit(2200, 0.3), 1.5, 0.0003, 0.015, 0.5);
  grit(v, t + 0.01, 0.15, 6, 4000, 1, 0.3, 0.001, 0.004);
}


// ── survival-loop additions ──────────────────────────────────────────────────

/** Tool on metal (ship fittings, the beacon socket): inharmonic clang. */
export function metalHit(v: Vox): void {
  const t = v.t;
  trim(v, 0.8);
  burst(v, t, 'white', 'highpass', 4000, 0.7, 0.0003, 0.01, 0.4);
  const b = jit(620, 0.1);
  modes(v, t, [b, b * 2.76, b * 5.4, b * 8.93, b * 13.3], [0.9, 0.6, 0.35, 0.2, 0.12], [0.12, 0.09, 0.06, 0.04, 0.02], 1);
  thump(v, t, 140, 90, 0.08, 0.2);
}

/** Impact sound for a connected swing, by material. */
export function hitMaterial(v: Vox, material: string, kind: string): void {
  if (material === 'metal') metalHit(v);
  else if (material === 'none') burst(v, v.t, 'pink', 'bandpass', 900, 1, 0.001, 0.05, 0.15);
  else harvestHit(v, material, kind);
}

/** Flint strike, then the pitch-soaked rag catching: a soft whoomph. */
export function torchIgnite(v: Vox): void {
  const t = v.t;
  burst(v, t, 'white', 'bandpass', jit(4200, 0.1), 3, 0.0003, 0.02, 0.35);
  burst(v, t + 0.12, 'white', 'bandpass', jit(4800, 0.1), 3, 0.0003, 0.015, 0.25);
  const f = v.filter('bandpass', 300, 0.8);
  sweep(f.frequency, t + 0.18, 250, 1400, 0.35);
  v.chain(v.noise('pink', t + 0.18, 0.9), f, v.ahr(t + 0.18, 0.12, 0.08, 0.45, 0.4), v.out);
  thump(v, t + 0.2, 70, 40, 0.3, 0.2);
  grit(v, t + 0.3, 0.6, 14, 3000, 0.8, 0.25, 0.002, 0.006, (u) => 1 - u);
}

/** Torch put out: a short hiss and a puff. */
export function torchSnuff(v: Vox): void {
  const t = v.t;
  const f = v.filter('highpass', 2500, 0.7);
  v.chain(v.noise('white', t, 0.6), f, v.ahr(t, 0.01, 0.05, 0.4, 0.18), v.out);
  burst(v, t, 'pink', 'lowpass', 500, 0.7, 0.01, 0.15, 0.25);
}

/** Stepping onto the raft: lashed logs knock, creak and settle in the water. */
export function raftBoard(v: Vox): void {
  const t = v.t;
  const b = jit(150, 0.08);
  modes(v, t, [b, b * 2.3, b * 3.9], [0.22, 0.14, 0.08], [0.25, 0.14, 0.07], 1);
  modes(v, t + 0.09, [b * 1.2, b * 2.7], [0.15, 0.09], [0.12, 0.06], 1);
  thump(v, t, 80, 45, 0.25, 0.35);
  raftCreak(v, t + 0.2, 0.2);
  raftLap(v, t + 0.15, 0.35);
}

/** Wading off the raft: splash plus a last knock of the logs. */
export function raftDisembark(v: Vox): void {
  const t = v.t;
  burst(v, t, 'white', 'bandpass', 1300, 0.8, 0.01, 0.25, 0.4);
  burst(v, t, 'pink', 'lowpass', 500, 0.7, 0.02, 0.3, 0.3);
  bubbles(v, t + 0.03, 3, 0.2, 500, 1200, 0.05);
  const b = jit(170, 0.08);
  modes(v, t + 0.1, [b, b * 2.3], [0.15, 0.09], [0.14, 0.06], 1);
}

/** Lashing rope creaking under load. */
export function raftCreak(v: Vox, at = v.t, peak = 0.15): void {
  const dur = rr(0.35, 0.7);
  const rate = rr(30, 55);
  const saw = v.osc('sawtooth', rate, at, dur + 0.1);
  saw.frequency.setValueCurveAtTime(wanderCurve(12, rate, 0.4, 0.6), at, dur);
  const bp = v.filter('bandpass', jit(700, 0.2), 5);
  v.chain(saw, bp, v.ahr(at, dur * 0.3, dur * 0.3, dur * 0.4, peak), v.out);
}

/** Water slapping against the logs. */
export function raftLap(v: Vox, at = v.t, peak = 0.25): void {
  const f = v.filter('bandpass', jit(700, 0.2), 1.2);
  sweep(f.frequency, at, jit(500, 0.2), jit(1300, 0.2), 0.12);
  v.chain(v.noise('pink', at, 0.5), f, v.ahr(at, 0.02, 0.04, 0.3, peak), v.out);
  if (chance(0.5)) bubbles(v, at + 0.05, 2, 0.15, 500, 1100, 0.03);
}

/** Something set down on the ground. */
export function itemDrop(v: Vox, item: string): void {
  const t = v.t;
  const hard = /stone|flint|axe|spear|shard/.test(item);
  const soft = /leaf|fiber|berries|fish|crab|meat/.test(item);
  if (hard) {
    const b = jit(900, 0.15);
    modes(v, t, [b, b * 1.7], [0.05, 0.03], [0.08, 0.04], 1);
    burst(v, t, 'white', 'highpass', 3000, 0.7, 0.0003, 0.01, 0.3);
  }
  thump(v, t, soft ? 120 : 95, 55, 0.1, soft ? 0.12 : 0.25);
  grit(v, t, 0.1, soft ? 10 : 5, soft ? 3500 : 1800, 0.8, 0.3);
}

/**
 * The beacon catching: a deep boom, flame rushing up the pillar (a rising
 * whoosh), a roaring bloom and a shower of crackles.
 */
export function beaconIgnite(v: Vox): void {
  const t = v.t;
  trim(v, 0.8);
  thump(v, t, 55, 28, 1.8, 0.6);
  const lp = v.filter('lowpass', 200, 0.7);
  sweep(lp.frequency, t, 200, 1200, 1.2);
  v.chain(v.noise('brown', t, 6), lp, v.ahr(t, 0.4, 1.2, 3.5, 0.55), v.out);
  const w = v.filter('bandpass', 300, 1.1);
  sweep(w.frequency, t + 0.1, 250, 3800, 1.6);
  v.chain(v.noise('pink', t + 0.1, 3), w, v.ahr(t + 0.1, 1.2, 0.2, 1.2, 0.4), v.out);
  const hiss = v.filter('highpass', 5000, 0.7);
  v.chain(v.noise('white', t + 0.8, 3), hiss, v.ahr(t + 0.8, 0.5, 0.5, 1.8, 0.07), v.out);
  grit(v, t + 0.6, 3.5, 90, 3200, 0.7, 0.4, 0.002, 0.008, (u) => Math.pow(1 - u, 1.5));
  thump(v, t + 1.3, 70, 35, 1.0, 0.3);
}

/** One heartbeat ("lub-dub"), felt more than heard. */
export function heartbeat(v: Vox, k = 1): void {
  const t = v.t;
  thump(v, t, 62, 40, 0.18, 0.45 * k);
  thump(v, t + 0.22, 55, 36, 0.2, 0.32 * k);
  burst(v, t, 'brown', 'lowpass', 140, 0.7, 0.004, 0.1, 0.15 * k);
}

// ── creature vocal cues (creature:vocal) ─────────────────────────────────────

/** Bat echolocation squeaks: a few very high, fast FM chirps. */
function batScreech(v: Vox, at: number, peak: number): void {
  const n = Math.floor(rr(2, 5));
  for (let i = 0; i < n; i++) {
    const st = at + i * rr(0.05, 0.09);
    const f0 = rr(7000, 9500);
    const o = v.osc('sine', f0, st, 0.05);
    sweep(o.frequency, st, f0, f0 * 0.6, 0.03);
    v.chain(o, v.ahr(st, 0.004, 0.01, 0.025, peak * rr(0.6, 1)), v.out);
  }
}

/** Crab burrowing: quick scrapes of wet sand. */
function crabDig(v: Vox, at: number, peak: number): void {
  for (let i = 0; i < 4; i++) grit(v, at + i * rr(0.08, 0.13), 0.07, 6, jit(2400, 0.2), 1, peak, 0.002, 0.006, (u) => 1 - u);
  burst(v, at, 'brown', 'lowpass', 400, 0.7, 0.01, 0.2, peak * 0.4);
}

/** Shell cracking: brittle snaps and a wet crunch. */
function shellCrunch(v: Vox, at: number, peak: number): void {
  grit(v, at, 0.12, 12, 3200, 0.8, peak, 0.001, 0.004, (u) => 1 - u * 0.7);
  const b = jit(2100, 0.15);
  modes(v, at, [b, b * 1.5], [0.03, 0.02], [0.1, 0.05], 1);
  burst(v, at + 0.03, 'pink', 'bandpass', 900, 1.2, 0.002, 0.1, peak * 0.5);
}

/**
 * The creature soundboard: one call per cue, sized for positional playback.
 * Creatures throttle these globally, so each can be fairly characterful.
 */
export function creatureVocal(v: Vox, kind: string, sound: string): void {
  const t = v.t;
  switch (sound) {
    case 'snort':
      boarSnort(v, t, 0.4);
      if (chance(0.5)) boarSnort(v, t + rr(0.14, 0.22), 0.3);
      if (chance(0.3)) boarGrunt(v, t + 0.35, 0.28, 0.2);
      break;
    case 'squeal':
      squeal(v, t, rr(0.35, 0.6), jit(900, 0.1), jit(1350, 0.1), jit(950, 0.1), 0.28);
      break;
    case 'growl':
      growl(v, t, rr(1.1, 1.7), rr(66, 84), rr(24, 34), 0.4);
      break;
    case 'snarl':
      growl(v, t, rr(0.45, 0.7), rr(110, 140), rr(40, 55), 0.45);
      burst(v, t + 0.05, 'white', 'bandpass', 2200, 1.5, 0.01, 0.2, 0.12);
      break;
    case 'yelp': {
      const f = rr(650, 820);
      formantVoice(v, { at: t, pitch: [[0, f], [0.06, f * 1.25], [0.25, f * 0.6]], formants: VOWEL.ee, attack: 0.008, hold: 0.07, release: 0.15, peak: 0.3, breath: 0.3 });
      break;
    }
    case 'whine': {
      const f = rr(480, 620);
      formantVoice(v, { at: t, pitch: [[0, f], [0.4, f * 1.12], [1.1, f * 0.72]], formants: VOWEL.oo, attack: 0.12, hold: 0.55, release: 0.4, peak: 0.16, breath: 0.45, vibHz: 6, vib: 12 });
      break;
    }
    case 'caw':
      gullCaw(v, t);
      break;
    case 'chirp':
      jungleChirp(v, t);
      break;
    case 'screech':
      batScreech(v, t, 0.12);
      break;
    case 'dig':
      crabDig(v, t, 0.3);
      break;
    case 'crunch':
      shellCrunch(v, t, 0.45);
      break;
    case 'death':
      creatureDied(v, kind);
      break;
    default:
      creatureAlert(v, kind);
  }
}

/** Gull "kyow": a nasal, falling formant call, often doubled. */
function gullCaw(v: Vox, at: number): void {
  const n = chance(0.5) ? 2 : 1 + Math.floor(rr(0, 3));
  let st = at;
  for (let i = 0; i < n; i++) {
    const f = rr(900, 1150);
    formantVoice(v, { at: st, pitch: [[0, f * 1.15], [0.05, f * 1.25], [0.28, f * 0.8]], formants: VOWEL.squeal, attack: 0.02, hold: 0.1, release: 0.15, peak: 0.16 * (1 - i * 0.15), breath: 0.2, lowpass: 5000 });
    st += rr(0.3, 0.42);
  }
}

/** A small jungle bird: a quick run of FM chirps. */
function jungleChirp(v: Vox, at: number): void {
  const n = Math.floor(rr(2, 6));
  const base = rr(2800, 4200);
  let st = at;
  for (let i = 0; i < n; i++) {
    const f0 = base * rr(0.9, 1.15);
    const o = v.osc('sine', f0, st, 0.12);
    sweep(o.frequency, st, f0, f0 * rr(1.1, 1.4), rr(0.04, 0.08));
    const mod = v.osc('sine', f0 * 0.5, st, 0.12);
    const mg = v.gain(f0 * 0.08);
    mod.connect(mg); mg.connect(o.frequency);
    v.chain(o, v.ahr(st, 0.01, 0.02, 0.05, 0.1), v.out);
    st += rr(0.07, 0.13);
  }
}

/** Knocked back: air rushing past, feet scrabbling for purchase. */
export function knockback(v: Vox, strength = 1): void {
  const t = v.t;
  const k = Math.max(0.3, Math.min(1, strength));
  const f = v.filter('bandpass', 400, 0.9);
  sweep(f.frequency, t, 350, 1200, 0.25);
  v.chain(v.noise('pink', t, 0.5), f, v.ahr(t, 0.05, 0.05, 0.25, 0.3 * k), v.out);
  grit(v, t + 0.15, 0.35, 10, 1600, 1, 0.35 * k, 0.003, 0.01, (u) => 1 - u);
  thump(v, t + 0.3, 80, 45, 0.15, 0.25 * k);
}
