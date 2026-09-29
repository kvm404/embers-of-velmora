import { Vox, rr, jit, mtof, sweep, kRate, playPrerendered, prerendered, variant } from './dsp';
import { bell, VOWEL } from './sounds';

/**
 * Music instruments. Pitches are MIDI note numbers; `at` is absolute time.
 * Each returns nothing and writes into the given Vox.
 */

/** Warm analog pad: detuned saws through a 24 dB low-pass with a slow bloom. */
export function pad(v: Vox, at: number, notes: number[], dur: number, peak: number, bright = 0.5, attack = 1.6, release = 2.5, lite = false): void {
  const bus = v.gain(1);
  const lowest = Math.min(...notes);
  for (const m of notes) {
    const f = mtof(m);
    const p = v.pan(rr(-0.5, 0.5));
    // Lite (low quality): one saw per note instead of a detuned pair.
    const g = v.gain(lite ? 0.8 : 0.5);
    for (const det of lite ? [rr(-4, 4)] : [-7, 6]) v.osc('sawtooth', f, at, dur + release + 0.2, det + rr(-2, 2)).connect(g);
    g.connect(p);
    if (m === lowest) {
      // One sub-octave under the whole chord (not per note) for warmth.
      const sub = v.osc('triangle', f / 2, at, dur + release + 0.2);
      const sg = v.gain(0.35 * Math.sqrt(notes.length));
      v.chain(sub, sg, bus);
    }
    p.connect(bus);
  }
  const lp1 = v.filter('lowpass', 300, 0.6, 0, true);
  const lp2 = v.filter('lowpass', 300, 0.6, 0, true);
  const top = 450 + 1500 * bright;
  for (const lp of [lp1, lp2]) {
    lp.frequency.setValueAtTime(260, at);
    lp.frequency.setTargetAtTime(top, at, attack * 0.5);
    lp.frequency.setTargetAtTime(top * 0.6, at + attack + dur * 0.4, dur * 0.4);
  }
  v.chain(bus, lp1, lp2, v.ahr(at, attack, Math.max(0, dur - attack), release, peak / Math.sqrt(notes.length)), v.out);
}

/** Sustained low drone with slow beating. */
export function drone(v: Vox, at: number, notes: number[], dur: number, peak: number): void {
  const bus = v.gain(1);
  for (const m of notes) {
    const f = mtof(m);
    v.osc('sine', f, at, dur + 4).connect(bus);
    v.osc('sine', f * 1.004, at, dur + 4).connect(bus);
    const t = v.osc('triangle', f * 2, at, dur + 4);
    const tg = v.gain(0.25);
    t.connect(tg); tg.connect(bus);
  }
  v.chain(bus, v.filter('lowpass', 420, 0.7), v.ahr(at, 3, Math.max(0, dur - 3), 4, peak / notes.length), v.out);
}

type MalletKind = 'kalimba' | 'marimba' | 'glass';
const MALLET: Record<MalletKind, { p: number[]; a: number[]; d: number[] }> = {
  marimba: { p: [1, 3.93, 9.24], a: [1, 0.28, 0.08], d: [1, 0.22, 0.07] },
  kalimba: { p: [1, 6.26, 17.5], a: [1, 0.16, 0.05], d: [1.4, 0.12, 0.04] },
  glass: { p: [1, 2.76, 5.4], a: [1, 0.25, 0.1], d: [1.8, 0.6, 0.2] },
};

/** Struck bar / tine: modal partials plus a soft mallet click. */
export function mallet(v: Vox, at: number, m: number, peak: number, kind: MalletKind = 'kalimba', pan = 0): void {
  const f = mtof(m);
  const spec = MALLET[kind];
  const len = Math.max(0.35, Math.min(2.2, 1.6 * Math.pow(440 / f, 0.5)));
  const p = v.pan(pan);
  p.connect(v.out);
  for (let i = 0; i < spec.p.length; i++) {
    const fi = f * spec.p[i];
    if (fi > v.ac.sampleRate * 0.45) continue;
    const o = v.osc('sine', fi, at, len * spec.d[i] + 0.05);
    v.chain(o, v.perc(at, 0.002, len * spec.d[i], peak * spec.a[i]), p);
  }
  if (kind !== 'glass') {
    const c = v.noise('white', at, 0.03);
    v.chain(c, v.filter('bandpass', Math.min(f * 4, 6000), 1.5), v.perc(at, 0.0005, 0.015, peak * 0.25), p);
  }
}

/** Breathy wooden flute: pitch scoop, delayed vibrato and breath noise. */
export function flute(v: Vox, at: number, m: number, dur: number, peak: number): void {
  const f = mtof(m);
  const o = v.osc('sine', f, at, dur + 0.4);
  o.frequency.setValueAtTime(f * 0.975, at);
  o.frequency.setTargetAtTime(f, at, 0.03);
  const vib = v.osc('sine', rr(4.8, 5.6), at, dur + 0.4);
  const vg = v.gain(0);
  vg.gain.setValueAtTime(0, at);
  vg.gain.linearRampToValueAtTime(f * 0.007, at + Math.min(0.5, dur * 0.6));
  vib.connect(vg); vg.connect(o.frequency);
  const tri = v.osc('triangle', f, at, dur + 0.4);
  vg.connect(tri.frequency);
  // Vibrato at 5 Hz needs no per-sample pitch updates.
  kRate(o.frequency, tri.frequency);
  const mix = v.gain(1);
  o.connect(mix);
  const tg = v.gain(0.25);
  tri.connect(tg); tg.connect(mix);
  const n = v.noise('white', at, dur + 0.4);
  const ng = v.gain(0.4);
  v.chain(n, v.filter('bandpass', f * 2, 2), ng, mix);
  v.chain(mix, v.filter('lowpass', 3500, 0.7), v.ahr(at, 0.07, Math.max(0.02, dur - 0.07), 0.25, peak), v.out);
}

/** Bowed string: saw with vibrato and bow noise, slow swell. */
export function bowed(v: Vox, at: number, m: number, dur: number, peak: number, tremolo = 0): void {
  const f = mtof(m);
  const rel = 1.5;
  const o = v.osc('sawtooth', f, at, dur + rel + 0.2);
  const vib = v.osc('sine', rr(5, 6), at, dur + rel + 0.2);
  const vg = v.gain(f * 0.006);
  vib.connect(vg); vg.connect(o.frequency);
  kRate(o.frequency);
  const mix = v.gain(1);
  v.chain(o, v.filter('lowpass', Math.min(2200, f * 6), 0.7), mix);
  const n = v.noise('pink', at, dur + rel + 0.2);
  v.chain(n, v.filter('bandpass', Math.min(f * 4, 5000), 3), v.gain(0.35), mix);
  let pre: AudioNode = mix;
  if (tremolo > 0) {
    const am = v.gain(1 - tremolo * 0.5);
    const l = v.osc('sine', 12, at, dur + rel + 0.2);
    const d = v.gain(tremolo * 0.5);
    l.connect(d); d.connect(am.gain);
    mix.connect(am);
    pre = am;
  }
  const attack = Math.min(dur * 0.6, tremolo > 0 ? 0.4 : 1.4);
  v.chain(pre, v.filter('peaking', f * 2.5, 1, 4), v.ahr(at, attack, Math.max(0, dur - attack), rel, peak), v.out);
}

/**
 * The danger layer's tremolo tritone (two bowed strings). Rendered once with a
 * long hold; each use plays it from the start and applies the same release the
 * recipe would (ahr: time constant release / 5) at its own length.
 */
const STRINGS_HOLD = 7.5;
const STRINGS_RELEASE = 1.5;
export function dangerStrings(v: Vox, at: number, dur: number): void {
  const live = (o: Vox, t: number, d: number) => {
    bowed(o, t, 50, d, 0.035, 0.8);
    bowed(o, t, 56, d, 0.028, 0.8);
  };
  const buf = dur <= STRINGS_HOLD
    ? prerendered(v.ac, 'dangerStrings', STRINGS_HOLD + STRINGS_RELEASE + 0.4, (o) => live(o, 0, STRINGS_HOLD))
    : null;
  if (!buf) {
    live(v, at, dur);
    return;
  }
  const src = v.buffer(buf, at, dur + STRINGS_RELEASE + 0.2, 1, false);
  const g = v.gain(1);
  g.gain.setValueAtTime(1, at + dur);
  g.gain.setTargetAtTime(0, at + dur, STRINGS_RELEASE / 5);
  src.connect(g);
  g.connect(v.out);
}

/**
 * Choir "aah": two slightly detuned glottal sources per note, each with its own
 * vibrato and entry, summed into one shared breath + formant bank (a single
 * vowel filter for the whole section keeps it cheap).
 */
export function choir(v: Vox, at: number, notes: number[], dur: number, peak: number): void {
  const attack = 1.2;
  const release = 2;
  const hold = Math.max(0, dur - attack);
  const len = attack + hold + release + 0.2;
  const mix = v.gain(1 / Math.sqrt(notes.length * 2));
  for (const m of notes) {
    for (let k = 0; k < 2; k++) {
      const f = mtof(m) * jit(1, 0.003);
      const st = at + rr(0, 0.15);
      const o = v.osc('sawtooth', f, st, len);
      const lfo = v.osc('sine', rr(4.5, 5.5), st, len);
      const depth = v.gain(0);
      depth.gain.setValueAtTime(0, st);
      depth.gain.linearRampToValueAtTime(f * 0.008, st + 0.8);
      lfo.connect(depth);
      depth.connect(o.frequency);
      kRate(o.frequency);
      v.chain(o, v.ahr(st, attack, hold, release, 1), v.pan(rr(-0.4, 0.4)), mix);
    }
  }
  const breath = v.noise('pink', at, len);
  const bg = v.gain(0.4);
  breath.connect(bg);
  bg.connect(mix);
  const sum = v.gain(2.2);
  for (const fm of VOWEL.ah) {
    const bp = v.filter('bandpass', fm.f, fm.q);
    const g = v.gain(fm.g);
    mix.connect(bp);
    bp.connect(g);
    g.connect(sum);
  }
  v.chain(sum, v.filter('lowpass', 3500, 0.7), v.ahr(at, attack, hold, release, peak), v.out);
}

/** Soft brass: saws with a filter swell, for the finale theme. */
export function horn(v: Vox, at: number, m: number, dur: number, peak: number): void {
  const f = mtof(m);
  const mix = v.gain(0.5);
  v.osc('sawtooth', f, at, dur + 0.6, -4).connect(mix);
  v.osc('sawtooth', f, at, dur + 0.6, 5).connect(mix);
  const lp = v.filter('lowpass', 300, 1.2, 0, true);
  lp.frequency.setValueAtTime(300, at);
  lp.frequency.linearRampToValueAtTime(Math.min(4000, f * 5), at + 0.12);
  lp.frequency.setTargetAtTime(Math.min(2500, f * 3), at + 0.15, 0.3);
  v.chain(mix, lp, v.ahr(at, 0.1, Math.max(0.05, dur - 0.1), 0.45, peak), v.out);
}

/** Deterministic, so one cached render per pitch plays back identically. */
export function bassPluck(v: Vox, at: number, m: number, peak: number): void {
  if (!playPrerendered(v, `pluck:${m}`, 0.75, at, peak, (o) => bassPluckLive(o, 0, m, 1))) bassPluckLive(v, at, m, peak);
}

function bassPluckLive(v: Vox, at: number, m: number, peak: number): void {
  const f = mtof(m);
  const o = v.osc('sawtooth', f, at, 0.7);
  const lp = v.filter('lowpass', 1200, 4, 0, true);
  sweep(lp.frequency, at, 1400, 180, 0.25);
  v.chain(o, lp, v.perc(at, 0.004, 0.55, peak), v.out);
  const s = v.osc('sine', f, at, 0.7);
  v.chain(s, v.perc(at, 0.004, 0.5, peak * 0.6), v.out);
}

export function softBass(v: Vox, at: number, m: number, dur: number, peak: number): void {
  const f = mtof(m);
  const o = v.osc('triangle', f, at, dur + 1);
  v.chain(o, v.filter('lowpass', 500, 0.7), v.ahr(at, 0.06, Math.max(0, dur - 0.5), 0.8, peak), v.out);
}

// ── percussion ───────────────────────────────────────────────────────────────

// Percussion is cached as a few round-robin renders per instrument (their
// recipes only jitter pitch and noise slightly): one source per hit.
const PERC_VARIANTS = 4;

export function shaker(v: Vox, at: number, peak: number): void {
  const k = variant('shaker', PERC_VARIANTS);
  if (!playPrerendered(v, `shaker:${k}`, 0.13, at, peak, (o) => shakerLive(o, 0, 1))) shakerLive(v, at, peak);
}

function shakerLive(v: Vox, at: number, peak: number): void {
  const n = v.noise('white', at, 0.12);
  v.chain(n, v.filter('highpass', 5500, 0.7), v.filter('bandpass', 8000, 0.8), v.ahr(at, 0.012, 0.01, 0.05, peak), v.out);
}

export function handDrum(v: Vox, at: number, high: boolean, peak: number, slap = 0.3): void {
  const k = variant(`hand:${high}`, PERC_VARIANTS);
  if (!playPrerendered(v, `hand:${high ? 1 : 0}:${slap}:${k}`, 0.42, at, peak, (o) => handDrumLive(o, 0, high, 1, slap))) handDrumLive(v, at, high, peak, slap);
}

function handDrumLive(v: Vox, at: number, high: boolean, peak: number, slap: number): void {
  const f = high ? jit(330, 0.03) : jit(190, 0.03);
  const o = v.osc('sine', f * 1.3, at, 0.4);
  o.frequency.setValueAtTime(f * 1.3, at);
  o.frequency.exponentialRampToValueAtTime(f, at + 0.02);
  v.chain(o, v.perc(at, 0.001, high ? 0.14 : 0.24, peak), v.out);
  const n = v.noise('white', at, 0.08);
  v.chain(n, v.filter('bandpass', high ? 2600 : 1500, 1.2), v.perc(at, 0.0005, 0.035, peak * slap * 1.5), v.out);
}

export function frameDrum(v: Vox, at: number, peak: number): void {
  const k = variant('frame', PERC_VARIANTS);
  if (!playPrerendered(v, `frame:${k}`, 0.55, at, peak, (o) => frameDrumLive(o, 0, 1))) frameDrumLive(v, at, peak);
}

function frameDrumLive(v: Vox, at: number, peak: number): void {
  const o = v.osc('sine', 75, at, 0.5);
  sweep(o.frequency, at, 80, 50, 0.2);
  v.chain(o, v.perc(at, 0.002, 0.4, peak), v.out);
  const n = v.noise('brown', at, 0.3);
  v.chain(n, v.filter('lowpass', 220, 0.7), v.perc(at, 0.002, 0.2, peak * 0.6), v.out);
}

export function taiko(v: Vox, at: number, peak: number): void {
  const k = variant('taiko', PERC_VARIANTS);
  if (!playPrerendered(v, `taiko:${k}`, 1.05, at, peak, (o) => taikoLive(o, 0, 1))) taikoLive(v, at, peak);
}

function taikoLive(v: Vox, at: number, peak: number): void {
  const o = v.osc('sine', 60, at, 1);
  sweep(o.frequency, at, jit(62, 0.03), 38, 0.35);
  v.chain(o, v.perc(at, 0.002, 0.8, peak), v.out);
  const b = v.noise('brown', at, 0.5);
  v.chain(b, v.filter('lowpass', 320, 0.7), v.perc(at, 0.002, 0.4, peak * 0.7), v.out);
  const s = v.noise('white', at, 0.1);
  v.chain(s, v.filter('bandpass', 900, 1), v.perc(at, 0.0005, 0.05, peak * 0.35), v.out);
}

/** Timpani-style roll swelling over `dur`. */
export function roll(v: Vox, at: number, m: number, dur: number, peak: number): void {
  const f = mtof(m);
  const mix = v.gain(1);
  v.osc('sine', f, at, dur + 1.2).connect(mix);
  const n = v.noise('brown', at, dur + 1.2);
  v.chain(n, v.filter('lowpass', 250, 0.7), v.gain(1.2), mix);
  const am = v.gain(0.6);
  const l = v.osc('sine', 15, at, dur + 1.2);
  const d = v.gain(0.4);
  l.connect(d); d.connect(am.gain);
  const env = v.gain(0);
  env.gain.setValueAtTime(0.0001, at);
  env.gain.exponentialRampToValueAtTime(peak, at + dur);
  env.gain.setTargetAtTime(0, at + dur, 0.25);
  v.until(at + dur + 1.2);
  v.chain(mix, am, env, v.out);
}

export function cymbalSwell(v: Vox, at: number, dur: number, peak: number): void {
  const n = v.noise('white', at, dur + 2);
  v.chain(n, v.filter('highpass', 4500, 0.7), v.filter('bandpass', 9000, 0.5), v.ahr(at, dur, 0.02, 1.6, peak), v.out);
}

/** Distant temple bell for the night score. */
export function distantBell(v: Vox, at: number, m: number, peak: number): void {
  bell(v, at, mtof(m), rr(4, 6), peak, 2.76, 0.9);
}
