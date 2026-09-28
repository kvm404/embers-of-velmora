import { Vox, rr, jit, pick, chance, sweep } from './dsp';
import { burst, formantVoice, grit, thump, VOWEL } from './sounds';

/**
 * One-shot nature calls for the ambience layer: songbirds, doves, parrots,
 * gulls, owls, stalker howls, frogs, thunder and lava.
 */

// ── songbirds ────────────────────────────────────────────────────────────────

export type BirdKind = 'chirper' | 'trill' | 'warbler' | 'whistler' | 'dove';

/** A species identity: individuals keep their own voice through a session. */
export interface BirdSpecies {
  kind: BirdKind;
  base: number;
  notes: number[];
  tempo: number;
  size: number;
}

export function makeSpecies(kind: BirdKind = pick(['chirper', 'trill', 'warbler', 'whistler', 'dove'] as const)): BirdSpecies {
  const base = kind === 'dove' ? rr(460, 560)
    : kind === 'whistler' ? rr(1300, 2200)
    : kind === 'trill' ? rr(3200, 4600)
    : rr(2600, 4400);
  const notes = Array.from({ length: 4 }, () => base * pick([0.75, 0.84, 1, 1.12, 1.26, 1.5]));
  return { kind, base, notes, tempo: rr(0.07, 0.13), size: Math.floor(rr(3, 8)) };
}

function chirp(v: Vox, at: number, f0: number, f1: number, dur: number, peak: number): void {
  const o = v.osc('sine', f0, at, dur + 0.02);
  sweep(o.frequency, at, f0, f1, dur);
  v.chain(o, v.ahr(at, dur * 0.25, dur * 0.2, dur * 0.55, peak), v.out);
  const h = v.osc('sine', f0 * 2, at, dur + 0.02);
  sweep(h.frequency, at, f0 * 2, f1 * 2, dur);
  v.chain(h, v.ahr(at, dur * 0.25, dur * 0.1, dur * 0.4, peak * 0.1), v.out);
}

export function birdSong(v: Vox, sp: BirdSpecies, peak = 0.2): void {
  const t = v.t;
  switch (sp.kind) {
    case 'chirper': {
      let at = t;
      const n = Math.max(3, sp.size + Math.floor(rr(-1, 2)));
      for (let i = 0; i < n; i++) {
        const last = i === n - 1;
        const f0 = sp.base * jit(last ? 1.05 : 1.25, 0.05);
        const f1 = sp.base * jit(last ? 0.6 : 0.78, 0.05);
        const d = rr(0.04, 0.075) * (last ? 1.6 : 1);
        chirp(v, at, f0, f1, d, peak * rr(0.7, 1));
        at += d + sp.tempo * jit(1, 0.2);
      }
      break;
    }
    case 'trill': {
      const dur = rr(0.6, 1.2);
      const o = v.osc('sine', sp.base, t, dur + 0.05);
      sweep(o.frequency, t, sp.base, sp.base * rr(0.8, 0.95), dur);
      const rate = rr(26, 38);
      const lfo = v.osc('sine', rate, t, dur + 0.05);
      const fm = v.gain(sp.base * 0.1);
      lfo.connect(fm); fm.connect(o.frequency);
      const am = v.gain(0.5);
      const amd = v.gain(0.5);
      lfo.connect(amd); amd.connect(am.gain);
      v.chain(o, am, v.ahr(t, 0.08, dur - 0.2, 0.12, peak * 0.9), v.out);
      break;
    }
    case 'warbler': {
      const n = Math.floor(rr(5, 10));
      const o = v.osc('sine', sp.notes[0], t, n * 0.16 + 0.1);
      const g = v.gain(0);
      let at = t;
      for (let i = 0; i < n; i++) {
        const f = pick(sp.notes) * jit(1, 0.02);
        const d = rr(0.06, 0.12);
        o.frequency.setValueAtTime(f * 0.92, at);
        o.frequency.exponentialRampToValueAtTime(f, at + d * 0.4);
        g.gain.setValueAtTime(0, at);
        g.gain.linearRampToValueAtTime(peak * rr(0.6, 1), at + 0.012);
        g.gain.setTargetAtTime(0, at + d * 0.6, 0.015);
        at += d + rr(0.015, 0.05);
      }
      v.until(at + 0.1);
      v.chain(o, g, v.out);
      break;
    }
    case 'whistler': {
      let at = t;
      const n = Math.floor(rr(2, 4));
      for (let i = 0; i < n; i++) {
        const f = sp.notes[i % sp.notes.length] * 0.6;
        const d = rr(0.25, 0.45);
        const o = v.osc('sine', f, at, d + 0.05);
        sweep(o.frequency, at, f, f * pick([0.8, 1.2, 1.3, 0.85]), d);
        const vib = v.osc('sine', 6, at, d + 0.05);
        const vg = v.gain(f * 0.015);
        vib.connect(vg); vg.connect(o.frequency);
        v.chain(o, v.ahr(at, 0.05, d - 0.15, 0.1, peak * 0.8), v.out);
        at += d + rr(0.15, 0.35);
      }
      break;
    }
    case 'dove': {
      const pat = [[0.22, 1], [0.45, 1.08], [0.22, 0.97], [0.3, 0.92]] as const;
      let at = t;
      const lp = v.filter('lowpass', 1400, 0.7);
      lp.connect(v.out);
      for (const [d, m] of pat) {
        const f = sp.base * m;
        const o = v.osc('sine', f, at, d + 0.15);
        sweep(o.frequency, at, f * 1.02, f * 0.94, d);
        const tri = v.osc('triangle', f, at, d + 0.15);
        const tg = v.gain(0.15);
        tri.connect(tg);
        const env = v.ahr(at, 0.05, d - 0.1, 0.12, peak * 0.9);
        o.connect(env); tg.connect(env);
        env.connect(lp);
        at += d + rr(0.12, 0.2);
      }
      break;
    }
  }
}

export function parrotSquawk(v: Vox, peak = 0.3): void {
  const n = chance(0.5) ? 2 : 1;
  for (let i = 0; i < n; i++) {
    const at = v.t + i * rr(0.3, 0.45);
    formantVoice(v, {
      at, pitch: [[0, jit(1000, 0.1)], [0.08, jit(1350, 0.1)], [0.25, jit(850, 0.1)]],
      formants: [{ f: 1800, q: 2, g: 1 }, { f: 3200, q: 3, g: 0.6 }], attack: 0.015, hold: 0.12, release: 0.12,
      peak, breath: 0.5, rough: 0.9, roughHz: rr(60, 80), lowpass: 5000,
    });
  }
}

export function gullCall(v: Vox, peak = 0.22): void {
  const t = v.t;
  const k = rr(0.9, 1.1);
  formantVoice(v, {
    at: t, pitch: [[0, 900 * k], [0.06, 1650 * k], [0.38, 1050 * k]], formants: [{ f: 1500, q: 4, g: 1 }, { f: 3000, q: 5, g: 0.5 }],
    attack: 0.02, hold: 0.15, release: 0.2, peak, breath: 0.2, vibHz: 8, vib: 30, lowpass: 5000,
  });
  const laughs = Math.floor(rr(0, 5));
  for (let i = 0; i < laughs; i++) {
    formantVoice(v, {
      at: t + 0.5 + i * rr(0.13, 0.16), pitch: [[0, 1400 * k], [0.09, 1150 * k]], formants: [{ f: 1500, q: 4, g: 1 }, { f: 3000, q: 5, g: 0.5 }],
      attack: 0.01, hold: 0.04, release: 0.06, peak: peak * 0.8, breath: 0.2, lowpass: 5000,
    });
  }
}

// ── night ────────────────────────────────────────────────────────────────────

function hoot(v: Vox, at: number, f: number, d: number, peak: number, dest: AudioNode): void {
  const o = v.osc('sine', f, at, d + 0.2);
  sweep(o.frequency, at, f * 1.02, f * 0.93, d);
  v.chain(o, v.ahr(at, 0.06, d - 0.1, 0.15, peak), dest);
  const bp = v.filter('bandpass', f, 5);
  v.chain(v.noise('pink', at, d + 0.2), bp, v.ahr(at, 0.06, d - 0.1, 0.15, peak * 1.2), dest);
}

export function owl(v: Vox, peak = 0.25): void {
  const f = rr(340, 400);
  const lp = v.filter('lowpass', 1200, 0.7);
  lp.connect(v.out);
  const pat: Array<[number, number]> = [[0, 0.35], [0.7, 0.18], [0.95, 0.3], [1.55, 0.4], [2.1, 0.45]];
  for (const [at, d] of pat) hoot(v, v.t + at, f, d, peak, lp);
}

export function howl(v: Vox, peak = 0.3): void {
  const n = pick([1, 1, 2, 3]);
  const base = rr(380, 470);
  const ratios = [1, 1.26, 1.5];
  for (let i = 0; i < n; i++) {
    const f = base * ratios[i];
    formantVoice(v, {
      at: v.t + i * rr(0.5, 1.0), pitch: [[0, f * 0.72], [0.8, f * 1.1], [2.3, f * 1.04], [3.1, f * 0.78]],
      formants: VOWEL.oo, attack: 0.5, hold: 1.8, release: 0.8, peak: peak / Math.sqrt(n), breath: 0.25,
      vibHz: rr(4.5, 5.5), vib: f * 0.02, lowpass: 1500,
    });
  }
}

export type FrogKind = 'coqui' | 'ribbit' | 'peeper';

export function frog(v: Vox, kind: FrogKind = pick(['coqui', 'coqui', 'ribbit', 'peeper'] as const), peak = 0.15): void {
  const t = v.t;
  if (kind === 'coqui') {
    const k = rr(0.9, 1.1);
    const a = v.osc('sine', 1100 * k, t, 0.1);
    v.chain(a, v.ahr(t, 0.005, 0.04, 0.03, peak), v.out);
    const b = v.osc('sine', 1900 * k, t + 0.1, 0.15);
    sweep(b.frequency, t + 0.1, 1900 * k, 2150 * k, 0.1);
    v.chain(b, v.ahr(t + 0.1, 0.008, 0.07, 0.04, peak), v.out);
  } else if (kind === 'ribbit') {
    const saw = v.osc('sawtooth', rr(180, 260), t, 0.3);
    const g = v.gain(0);
    const pulses = Math.floor(rr(2, 4));
    for (let i = 0; i < pulses; i++) {
      const at = t + i * 0.045;
      g.gain.setValueAtTime(peak * 1.5, at);
      g.gain.setTargetAtTime(0, at + 0.02, 0.006);
    }
    v.until(t + 0.3);
    v.chain(saw, v.filter('bandpass', rr(500, 700), 3), g, v.out);
  } else {
    for (let i = 0; i < 3; i++) {
      const at = t + i * rr(0.18, 0.25);
      const o = v.osc('sine', 2800, at, 0.08);
      sweep(o.frequency, at, 2800, 3150, 0.05);
      v.chain(o, v.ahr(at, 0.005, 0.03, 0.02, peak * 0.6), v.out);
    }
  }
}

// ── weather & geology ────────────────────────────────────────────────────────

/** Thunder at `distance` metres: a crack if close, then a long rolling rumble. */
/**
 * Thunder `distance` metres away. Close strikes open with a bright crack and a
 * tearing rip; with distance the crack disappears, the roll lengthens and air
 * absorption leaves only a dark rumble. `intensity` (0..1) scales the crack,
 * the number of roll pulses and the low boom.
 */
export function thunder(v: Vox, distance = 1500, peak = 0.6, intensity = 0.8): void {
  const t = v.t;
  const I = Math.max(0.2, Math.min(1, intensity));
  const near = Math.max(0, Math.min(1, 1 - (distance - 300) / 2700));
  const crack = Math.max(0, 1 - distance / 1400) * I;
  let at = t + rr(0.1, 0.4) + (1 - near) * 0.3;
  if (crack > 0.02) {
    // Crack: a dense burst of broadband clicks, brighter the closer it is.
    const hp = v.filter('highpass', 600 + 2400 * crack, 0.7);
    v.chain(v.noise('white', t, 0.5), hp, v.grains(t, 0.12 + 0.1 * crack, 16, peak * (0.5 + 0.9 * crack), 0.004, 0.02, (u) => 1 - u * 0.5), v.out);
    if (distance < 900) {
      // Rip: the channel tearing across the sky, sweeping down.
      const bp = v.filter('bandpass', 3000, 0.9);
      sweep(bp.frequency, t + 0.03, 3200, 500, 0.5);
      v.chain(v.noise('pink', t + 0.03, 0.8), bp, v.ahr(t + 0.03, 0.02, 0.1, 0.5, peak * 0.6 * crack), v.out);
    }
    at = t + 0.05;
  }
  const dur = rr(4, 6) + distance / 700;
  const lp = v.filter('lowpass', 180 + 800 * near * (0.6 + 0.4 * I), 0.7);
  lp.frequency.setTargetAtTime(90 + 40 * near, at + 0.5, dur * 0.35);
  const env = v.gain(0);
  const g = env.gain;
  g.setValueAtTime(0, t);
  const rolls = Math.floor(rr(3, 5) + 6 * I);
  for (let i = 0; i < rolls; i++) {
    const amp = peak * (0.3 + 0.7 * near) * (0.6 + 0.4 * I) * Math.pow(1 - i / rolls, 1.2) * rr(0.6, 1);
    g.setTargetAtTime(amp, at, rr(0.05, 0.25) + (1 - near) * 0.2);
    at += rr(0.25, 1.1) * (1 + (1 - near) * 0.6);
    g.setTargetAtTime(amp * 0.3, at - 0.1, rr(0.2, 0.5));
  }
  g.setTargetAtTime(0, at, dur * 0.12);
  v.until(at + dur * 0.7);
  v.chain(v.noise('brown', t, at + dur * 0.7 - t), lp, env, v.out);
  thump(v, t + 0.05, 45, 28, 1.2, 0.3 * near * I);
}

/** Lava bubble bursting in the crater. */
export function lavaBlorp(v: Vox, peak = 0.35): void {
  const t = v.t;
  const o = v.osc('sine', 55, t, 0.3);
  sweep(o.frequency, t, jit(55, 0.2), jit(140, 0.2), 0.12);
  v.chain(o, v.perc(t, 0.005, 0.18, peak), v.out);
  burst(v, t + 0.1, 'brown', 'lowpass', 400, 0.7, 0.002, 0.12, peak * 0.8);
  if (chance(0.4)) grit(v, t + 0.12, 0.3, 6, 2500, 0.7, peak * 0.3);
}
