import { Vox, rr, pick, chance, mtof } from './dsp';
import * as I from './instruments';
import { bell } from './sounds';

/**
 * Generative, adaptive score. Independent of the game: give it a context, an
 * output and (optionally) a reverb input, set a mood, and call
 * `schedule(until)` regularly (a lookahead scheduler on ctx.currentTime).
 *
 * Structure: the music alternates *phrases* (4–8 bars of chords, melody and
 * percussion, all generated when the phrase begins) with *rests* (1–6 bars of
 * near silence), so it breathes. Harmony walks a per-mood Markov chain, the
 * melody develops a fresh 2-bar motif each phrase (or quotes the Tidebound
 * leitmotif), and nothing repeats verbatim. The danger layer is generated per
 * 16th step in real time so it can fade in and out at any moment.
 */

export type Mood = 'title' | 'day' | 'night' | 'finale' | 'silent';
export type StingerKind = 'discovery' | 'shard' | 'death' | 'beacon';

const MODES = {
  dorian: [0, 2, 3, 5, 7, 9, 10],
  aeolian: [0, 2, 3, 5, 7, 8, 10],
  ionian: [0, 2, 4, 5, 7, 9, 11],
} as const;
type ModeName = keyof typeof MODES;
const TONIC = 62; // D4

function deg(mode: readonly number[], d: number): number {
  const o = Math.floor(d / 7);
  const i = ((d % 7) + 7) % 7;
  return TONIC + 12 * o + mode[i];
}
/** Fold a MIDI note into [lo, hi). */
function fold(m: number, lo: number, hi: number): number {
  while (m < lo) m += 12;
  while (m >= hi) m -= 12;
  return m;
}
const randInt = (a: number, b: number): number => Math.floor(rr(a, b + 1));

function weighted<T>(opts: ReadonlyArray<readonly [T, number]>): T {
  let sum = 0;
  for (const [, w] of opts) sum += w;
  let r = Math.random() * sum;
  for (const [v, w] of opts) if ((r -= w) <= 0) return v;
  return opts[0][0];
}

/** The Tidebound leitmotif: [scale degree (0 = D4), length in 8ths]. 4 bars. */
const THEME: ReadonlyArray<readonly [number, number]> = [
  [4, 2], [7, 1], [8, 1], [9, 3], [8, 1],
  [7, 2], [6, 2], [4, 4],
  [3, 2], [4, 1], [6, 1], [7, 3], [6, 1],
  [4, 6],
];

type ChordTable = Record<number, ReadonlyArray<readonly [number, number]>>;
interface MoodSpec {
  mode: ModeName;
  bpm: number;
  chords: ChordTable;
  chordBars: [number, number];
  phraseBars: number[];
  restBars: [number, number];
  longRest: number;
}

const SPECS: Record<'title' | 'day' | 'night', MoodSpec> = {
  day: {
    mode: 'dorian', bpm: 80, chordBars: [1, 2], phraseBars: [4, 8, 8], restBars: [1, 3], longRest: 0.2,
    chords: {
      0: [[3, 3], [2, 2], [6, 2], [4, 1]],
      1: [[4, 1], [6, 2], [3, 1]],
      2: [[6, 3], [3, 2], [0, 1]],
      3: [[0, 3], [6, 2], [4, 1], [1, 1]],
      4: [[0, 2], [3, 2], [2, 1]],
      6: [[0, 3], [2, 1], [3, 1]],
    },
  },
  night: {
    mode: 'aeolian', bpm: 62, chordBars: [2, 4], phraseBars: [4, 6, 8], restBars: [1, 4], longRest: 0.3,
    chords: {
      0: [[5, 3], [3, 2], [6, 1]],
      5: [[0, 2], [3, 1], [6, 1]],
      3: [[0, 2], [5, 1]],
      6: [[0, 1], [5, 2], [2, 1]],
      2: [[5, 1], [6, 1]],
    },
  },
  title: {
    mode: 'aeolian', bpm: 66, chordBars: [2, 2], phraseBars: [8], restBars: [1, 2], longRest: 0,
    chords: {
      0: [[5, 4], [3, 1]],
      5: [[2, 3], [3, 1]],
      2: [[6, 3], [5, 1]],
      6: [[0, 3], [5, 1]],
      3: [[6, 2], [0, 1]],
    },
  },
};

type Ev =
  | { k: 'pad'; notes: number[]; steps: number; peak: number; bright: number }
  | { k: 'bass'; m: number; steps: number; peak: number }
  | { k: 'lead'; inst: 'kalimba' | 'marimba' | 'glass' | 'flute' | 'horn'; m: number; steps: number; peak: number; swing?: boolean }
  | { k: 'shaker' | 'frame'; peak: number }
  | { k: 'drum'; high: boolean; peak: number }
  | { k: 'taiko'; peak: number }
  | { k: 'drone'; notes: number[]; steps: number; peak: number }
  | { k: 'bowed'; m: number; steps: number; peak: number }
  | { k: 'bell'; m: number; peak: number }
  | { k: 'choir'; notes: number[]; steps: number; peak: number }
  | { k: 'roll'; m: number; steps: number; peak: number }
  | { k: 'cymbal'; steps: number; peak: number }
  | { k: 'end'; next: Mood };

interface Section {
  phrase: boolean;
  bars: number;
  bar: number;
  events: Map<number, Ev[]>;
  mode: ModeName;
}

interface Tracked { v: Vox; layer: 'main' | 'danger' | 'stinger' }

const DANGER_A = [1, 0, 0, 0.5, 0, 0, 0, 0, 0.85, 0, 0.5, 0, 0, 0, 0, 0];
const DANGER_B = [1, 0, 0, 0, 0, 0, 0.6, 0, 0.85, 0, 0, 0.6, 0, 0, 0.45, 0];
const DANGER_FILL = [1, 0, 0, 0, 0.6, 0, 0, 0, 0.9, 0, 0.5, 0, 0.6, 0.5, 0.7, 0.8];
const OSTINATO = [38, 38, 41, 38, 39, 38, 36, 38];
const MAX_VOICES = 64;
const MAX_VOICES_LITE = 36;

export class Composer {
  readonly out: GainNode;
  private readonly main: GainNode;
  private readonly danger: GainNode;
  private readonly sting: GainNode;
  private readonly voices: Tracked[] = [];

  mood: Mood = 'title';
  private bpm = 66;
  private nextStep = 0;
  private step = 0;
  private section: Section | null = null;
  private chordRoot = 0;
  private lastPhraseMood: Mood | null = null;
  private dangerTarget = 0;
  private dangerUntil = 0;
  private dangerBar = 0;
  private started = false;

  /**
   * `lite` (low quality): single-oscillator pads and a lower cap on optional
   * voices (melody ornaments and percussion are dropped first).
   */
  constructor(readonly ac: BaseAudioContext, dest: AudioNode, reverb: AudioNode | null, private readonly lite = false) {
    this.out = ac.createGain();
    this.out.connect(dest);
    const mk = (wet: number) => {
      const g = ac.createGain();
      g.connect(this.out);
      if (reverb) {
        const s = ac.createGain();
        s.gain.value = wet;
        g.connect(s);
        s.connect(reverb);
      }
      return g;
    };
    this.main = mk(0.55);
    this.danger = mk(0.25);
    this.danger.gain.value = 0;
    this.sting = mk(0.75);
  }

  private get stepDur(): number {
    return 60 / this.bpm / 4;
  }

  start(at = this.ac.currentTime + 0.1): void {
    this.nextStep = at;
    this.step = 0;
    this.started = true;
  }

  /**
   * Change mood. By default it takes effect when the current section ends;
   * `now` cuts the current phrase at the end of the bar (fading what rings).
   */
  setMood(m: Mood, now = false): void {
    if (m === this.mood && !now) return;
    const prev = this.mood;
    this.mood = m;
    if (!this.section) return;
    if (now || m === 'finale' || m === 'silent') {
      const s = this.section;
      s.bars = Math.min(s.bars, s.bar + 1);
      this.fadeMain(m === 'silent' ? 1.2 : 3);
    } else if (prev === 'title') {
      this.section.bars = Math.min(this.section.bars, this.section.bar + 1);
    }
  }

  /** 0..1: fades the danger layer in quickly, out slowly. */
  setDanger(level: number): void {
    const now = this.ac.currentTime;
    const rising = level > this.dangerTarget;
    this.dangerTarget = level;
    this.danger.gain.setTargetAtTime(level * 0.75, now, rising ? 0.6 : 3.5);
    this.main.gain.setTargetAtTime(1 - 0.55 * level, now, rising ? 0.8 : 3);
    if (level > 0) this.dangerUntil = Infinity;
    else this.dangerUntil = now + 14;
  }

  get dangerLevel(): number {
    return this.dangerTarget;
  }

  /** `level` escalates the shard stinger (1st, 2nd, 3rd shard). */
  stinger(kind: StingerKind, at = this.ac.currentTime + 0.05, level = 1): void {
    const v = this.voice('stinger', at);
    if (!v) return;
    this.main.gain.setTargetAtTime(0.3, at, 0.25);
    this.main.gain.setTargetAtTime(1 - 0.55 * this.dangerTarget, at + 5, 1.5);
    if (kind === 'discovery') {
      // D lydian bloom: bells climbing over a slow major-9#11 swell.
      [62, 66, 69, 73, 76, 80, 81].forEach((m, i) => bell(v, at + i * 0.13, mtof(m + 12), 3, 0.06, 3.5, 0.7));
      I.pad(v, at, [50, 57, 62, 66, 69, 73, 80], 3.2, 0.14, 0.55, 1.4, 3);
      I.choir(v, at + 0.6, [74, 78], 2.5, 0.05);
      I.drone(v, at, [38], 4, 0.09);
    } else if (kind === 'shard') {
      // Each shard climbs a step higher (D, E, then F# with a bigger swell).
      const n = Math.max(1, Math.min(3, level));
      const tr = [0, 2, 4][n - 1];
      I.choir(v, at, [62, 66, 69, 76].map((m) => m + tr), 3.5, 0.08);
      [86, 81, 78, 74, 78, 81, 86, 90].forEach((m, i) => bell(v, at + 0.2 + i * 0.09, mtof(m + tr), 2.4, 0.045, 3.5, 0.8));
      I.taiko(v, at, 0.3);
      I.pad(v, at, [50, 57, 62, 66, 69].map((m) => m + tr), 3.5 + n * 0.5, 0.12, 0.7, 0.8, 3);
      I.cymbalSwell(v, at, 1.2, 0.05);
      if (n === 3) {
        I.taiko(v, at + 0.6, 0.25);
        I.drone(v, at, [38 + tr, 45 + tr], 5, 0.1);
      }
    } else if (kind === 'beacon') {
      // The climax: a timpani roll into a full D-major bloom, the leitmotif's
      // first phrase on horns over it. The finale follows on the next bar.
      this.main.gain.setTargetAtTime(0.15, at, 0.3);
      I.roll(v, at, 38, 1.6, 0.2);
      I.cymbalSwell(v, at, 1.6, 0.07);
      const hit = at + 1.6;
      I.taiko(v, hit, 0.4);
      I.taiko(v, hit + 0.45, 0.25);
      I.pad(v, hit, [38, 50, 57, 62, 66, 69, 74, 78], 6, 0.18, 0.85, 0.3, 4);
      I.choir(v, hit, [62, 66, 69, 74, 78], 5.5, 0.1);
      [[74, 0, 1.2], [81, 1.2, 0.6], [83, 1.8, 0.6], [85, 2.4, 2]].forEach(([m, d, len]) => I.horn(v, hit + d, m - 12, len, 0.08));
      [86, 90, 93, 98].forEach((m, i) => bell(v, hit + 0.1 + i * 0.12, mtof(m), 3, 0.05, 3.5, 0.8));
      this.main.gain.setTargetAtTime(1, hit + 5, 1.5);
    } else {
      I.bowed(v, at, 38, 5, 0.07);
      I.bowed(v, at + 0.5, 45, 4.5, 0.05);
      [69, 67, 65, 62].forEach((m, i) => I.flute(v, at + 1 + i * 1.1, m, 1.0, 0.07));
    }
  }

  /** Schedule everything that starts before `until`. */
  schedule(until: number): void {
    if (!this.started) this.start();
    const now = this.ac.currentTime;
    if (this.nextStep < now - 0.2) {
      // We fell behind (tab hidden / hitch): skip ahead rather than cram notes.
      this.nextStep = now + 0.05;
    }
    while (this.nextStep < until) {
      const t = this.nextStep;
      if (this.step === 0) this.onBar(t);
      this.onStep(t, this.step);
      this.nextStep += this.stepDur;
      this.step = (this.step + 1) % 16;
    }
  }

  /** Disconnect finished voices. */
  prune(now = this.ac.currentTime): void {
    for (let i = this.voices.length - 1; i >= 0; i--) {
      if (this.voices[i].v.end + 0.2 < now) {
        this.voices[i].v.out.disconnect();
        this.voices.splice(i, 1);
      }
    }
  }

  get activeVoices(): number {
    return this.voices.length;
  }

  dispose(): void {
    for (const t of this.voices) t.v.stop();
    this.voices.length = 0;
    this.out.disconnect();
  }

  // ── internals ──────────────────────────────────────────────────────────────

  private voice(layer: Tracked['layer'], at: number, optional = false): Vox | null {
    if (optional && this.voices.length > (this.lite ? MAX_VOICES_LITE : MAX_VOICES)) return null;
    const bus = layer === 'main' ? this.main : layer === 'danger' ? this.danger : this.sting;
    const v = new Vox(this.ac, bus, at);
    this.voices.push({ v, layer });
    return v;
  }

  private fadeMain(fade: number): void {
    const now = this.ac.currentTime;
    for (const t of this.voices) {
      if (t.layer !== 'main' || t.v.end < now + fade) continue;
      const g = t.v.out.gain;
      g.cancelScheduledValues(now);
      g.setTargetAtTime(0, now, fade / 4);
      for (const s of t.v.sources) { try { s.stop(now + fade); } catch { /* ok */ } }
      t.v.end = now + fade;
    }
  }

  private onBar(t: number): void {
    const s = this.section;
    if (s) s.bar++;
    if (!s || s.bar >= s.bars) this.section = this.nextSection();
    // Tempo glides between moods at bar lines only.
    const spec = this.mood === 'title' || this.mood === 'day' || this.mood === 'night' ? SPECS[this.mood] : null;
    const target = this.dangerTarget > 0.5 ? 100 : this.mood === 'finale' ? 72 : spec?.bpm ?? this.bpm;
    this.bpm += (target - this.bpm) * (this.mood === 'finale' ? 1 : 0.4);
    if (this.dangerActive(t)) this.dangerBar++;
  }

  private dangerActive(t: number): boolean {
    return this.dangerTarget > 0.01 || t < this.dangerUntil;
  }

  private onStep(t: number, step: number): void {
    const s = this.section!;
    const evs = s.events.get(s.bar * 16 + step);
    if (evs) for (const e of evs) this.play(e, t, step);
    if (this.dangerActive(t)) this.dangerStep(t, step);
  }

  private play(e: Ev, t0: number, step: number): void {
    const sd = this.stepDur;
    const human = rr(-0.005, 0.005);
    const swing = step % 2 === 1 ? sd * 0.12 : 0;
    const t = Math.max(t0 + human, this.ac.currentTime + 0.005);
    switch (e.k) {
      case 'pad': { const v = this.voice('main', t); if (v) I.pad(v, t, e.notes, e.steps * sd, e.peak, e.bright, undefined, undefined, this.lite); break; }
      case 'bass': { const v = this.voice('main', t); if (v) I.softBass(v, t, e.m, e.steps * sd, e.peak); break; }
      case 'drone': { const v = this.voice('main', t); if (v) I.drone(v, t, e.notes, e.steps * sd, e.peak); break; }
      case 'bowed': { const v = this.voice('main', t); if (v) I.bowed(v, t, e.m, e.steps * sd, e.peak); break; }
      case 'choir': { const v = this.voice('main', t); if (v) I.choir(v, t, e.notes, e.steps * sd, e.peak); break; }
      case 'roll': { const v = this.voice('main', t); if (v) I.roll(v, t, e.m, e.steps * sd, e.peak); break; }
      case 'cymbal': { const v = this.voice('main', t); if (v) I.cymbalSwell(v, t, e.steps * sd, e.peak); break; }
      case 'lead': {
        const v = this.voice('main', t + (e.swing ? swing : 0), true);
        if (!v) break;
        const at = v.t;
        if (e.inst === 'flute') I.flute(v, at, e.m, Math.max(0.15, e.steps * sd * 0.92), e.peak);
        else if (e.inst === 'horn') I.horn(v, at, e.m, Math.max(0.15, e.steps * sd * 0.95), e.peak);
        else I.mallet(v, at, e.m, e.peak, e.inst, rr(-0.35, 0.35));
        break;
      }
      case 'bell': { const v = this.voice('main', t, true); if (v) I.distantBell(v, t, e.m, e.peak); break; }
      case 'shaker': { const v = this.voice('main', t + swing, true); if (v) I.shaker(v, v.t, e.peak); break; }
      case 'drum': { const v = this.voice('main', t + swing, true); if (v) I.handDrum(v, v.t, e.high, e.peak); break; }
      case 'frame': { const v = this.voice('main', t, true); if (v) I.frameDrum(v, t, e.peak); break; }
      case 'taiko': { const v = this.voice('main', t, true); if (v) I.taiko(v, t, e.peak); break; }
      case 'end': this.mood = e.next; break;
    }
  }

  private dangerStep(t: number, step: number): void {
    const bar = this.dangerBar;
    const pat = bar % 4 === 3 ? DANGER_FILL : bar % 2 ? DANGER_B : DANGER_A;
    if (pat[step] > 0) {
      const v = this.voice('danger', t, true);
      if (v) I.taiko(v, t, 0.26 * pat[step]);
    }
    if (step % 2 === 0) {
      const v = this.voice('danger', t, true);
      const m = OSTINATO[(step / 2 + (bar % 2) * 8) % 8];
      if (v) I.bassPluck(v, t, m + (bar % 8 >= 6 ? 3 : 0), step === 0 ? 0.13 : 0.09);
    }
    if (step === 0 && bar % 2 === 0) {
      const v = this.voice('danger', t, true);
      if (v) {
        const d = this.stepDur * 32;
        I.bowed(v, t, 50, d, 0.035, 0.8);
        I.bowed(v, t, 56, d, 0.028, 0.8);
      }
    }
    if (bar % 4 === 3 && step >= 12) {
      const v = this.voice('danger', t, true);
      if (v) I.handDrum(v, t, true, 0.12);
    }
  }

  // ── section generation ─────────────────────────────────────────────────────

  private nextSection(): Section {
    const prev = this.section;
    const m = this.mood;
    if (m === 'finale') return this.finale();
    const restNext = prev?.phrase || m === 'silent' || (!prev && m !== 'title' && m !== 'day');
    if (restNext) return this.rest(m);
    return this.phrase(m as 'title' | 'day' | 'night');
  }

  private rest(m: Mood): Section {
    const spec = m === 'title' || m === 'day' || m === 'night' ? SPECS[m] : SPECS.night;
    let bars = m === 'silent' ? 2 : randInt(spec.restBars[0], spec.restBars[1]);
    if (m !== 'silent' && chance(spec.longRest)) bars += randInt(2, 3);
    const s: Section = { phrase: false, bars, bar: 0, events: new Map(), mode: spec.mode };
    if (m !== 'silent' && chance(0.35)) {
      // A single echo in the silence.
      const mode = MODES[spec.mode];
      const d = pick([0, 2, 4, 7]);
      const ev: Ev = m === 'night'
        ? { k: 'bell', m: fold(deg(mode, d), 57, 69), peak: 0.05 }
        : { k: 'lead', inst: 'glass', m: fold(deg(mode, d), 74, 88), steps: 4, peak: 0.045 };
      this.add(s, randInt(0, 3) * 4, ev);
    }
    return s;
  }

  private add(s: Section, step: number, e: Ev): void {
    let a = s.events.get(step);
    if (!a) s.events.set(step, (a = []));
    a.push(e);
  }

  private voicing(mode: readonly number[], root: number, ninth: boolean, lo = 52, hi = 71): number[] {
    const tones = [0, 2, 4, 6];
    if (ninth) tones.push(8);
    const out = new Set<number>();
    for (const t of tones) out.add(fold(deg(mode, root + t), lo, hi));
    return [...out].sort((a, b) => a - b);
  }

  private phrase(m: 'title' | 'day' | 'night'): Section {
    const spec = SPECS[m];
    const mode = MODES[spec.mode];
    if (this.lastPhraseMood !== m) this.chordRoot = 0;
    this.lastPhraseMood = m;
    const bars = pick(spec.phraseBars);
    const s: Section = { phrase: true, bars, bar: 0, events: new Map(), mode: spec.mode };

    // Harmony plan.
    const plan: number[] = [];
    const starts: Array<[number, number]> = [];
    let root = this.chordRoot;
    while (plan.length < bars) {
      const len = Math.min(randInt(spec.chordBars[0], spec.chordBars[1]), bars - plan.length);
      starts.push([plan.length, len]);
      for (let k = 0; k < len; k++) plan.push(root);
      const table = spec.chords[root] ?? spec.chords[0];
      root = weighted(table);
    }
    this.chordRoot = root;

    const bassOn = m !== 'night' && chance(m === 'title' ? 0.5 : 0.6);
    for (const [b, len] of starts) {
      const r = plan[b];
      const padOn = m !== 'night' || chance(0.6);
      if (padOn) {
        this.add(s, b * 16, {
          k: 'pad', notes: this.voicing(mode, r, chance(0.5)), steps: len * 16,
          peak: m === 'night' ? 0.05 : m === 'title' ? 0.085 : 0.07, bright: m === 'night' ? 0.12 : m === 'title' ? 0.35 : 0.5,
        });
      }
      if (bassOn) this.add(s, b * 16, { k: 'bass', m: fold(deg(mode, r), 38, 50), steps: len * 16 - 2, peak: 0.1 });
    }

    if (m === 'title') {
      this.addTheme(s, 0, mode, 'flute', 0, 0.09, 0);
      this.addMotif(s, 4, bars, plan, mode, 'kalimba', 0.06, 0.8);
      for (let b = 0; b < bars; b++) this.addArp(s, b, plan[b], mode, 0.035, 0.35);
    } else if (m === 'day') {
      const inst = pick(['kalimba', 'kalimba', 'marimba'] as const);
      if (chance(0.3) && bars >= 4) {
        const themeInst = pick(['flute', 'marimba'] as const);
        this.addTheme(s, 0, mode, themeInst, themeInst === 'marimba' ? 12 : 0, themeInst === 'flute' ? 0.08 : 0.1, 0.3);
        if (bars > 4) this.addMotif(s, 4, bars, plan, mode, inst, 0.1, 1);
      } else {
        this.addMotif(s, 0, bars, plan, mode, inst, 0.1, 1);
      }
      if (chance(0.3)) for (let b = 1; b < bars; b += 2) this.addArp(s, b, plan[b], mode, 0.04, 0.5);
      if (chance(0.55)) this.addPerc(s, bars);
    } else {
      if (chance(0.75)) this.add(s, 0, { k: 'drone', notes: chance(0.6) ? [38, 45] : [38], steps: bars * 16, peak: 0.09 });
      for (let b = 0; b < bars; b += 2) {
        if (!chance(0.7)) continue;
        const note = fold(deg(mode, plan[b] + pick([0, 2, 4])), 50, 62);
        this.add(s, b * 16, { k: 'bowed', m: note, steps: Math.min(2, bars - b) * 16, peak: 0.045 });
        if (chance(0.2)) this.add(s, b * 16 + 16, { k: 'bowed', m: note + 1, steps: 12, peak: 0.022 });
      }
      for (let b = 0; b < bars; b++) {
        if (chance(0.45)) this.add(s, b * 16 + pick([0, 4, 8, 12]), { k: 'bell', m: fold(deg(mode, plan[b] + pick([0, 2, 4])), 57, 69), peak: 0.055 });
        if (chance(0.35)) this.add(s, b * 16 + randInt(0, 7) * 2, { k: 'lead', inst: 'glass', m: fold(deg(mode, plan[b] + pick([0, 2, 4, 1])), 74, 88), steps: 4, peak: 0.035 });
      }
    }
    return s;
  }

  /** Quote the leitmotif starting at `bar`, with light ornamentation. */
  private addTheme(s: Section, bar: number, mode: readonly number[], inst: 'flute' | 'marimba' | 'horn', transpose: number, peak: number, ornament: number): void {
    let pos = bar * 16;
    THEME.forEach(([d, len], i) => {
      let dd = d;
      if (i > 0 && i < THEME.length - 1 && chance(ornament)) dd += pick([-1, 1]);
      if (pos < s.bars * 16) this.add(s, pos, { k: 'lead', inst, m: deg(mode, dd) + transpose, steps: len * 2, peak: peak * rr(0.85, 1) });
      pos += len * 2;
    });
  }

  /** A fresh 2-bar motif developed over the phrase (transposed to each chord, varied, answered). */
  private addMotif(s: Section, fromBar: number, toBar: number, plan: number[], mode: readonly number[], inst: 'kalimba' | 'marimba', peak: number, density: number): void {
    const slots: Array<readonly [number, number]> = [];
    for (let p = 0; p < 32; p++) slots.push([p, p % 8 === 0 ? 3 : p % 4 === 0 ? 2 : p % 2 === 0 ? 1 : 0.35]);
    const n = randInt(3, 6);
    const pos = new Set<number>();
    while (pos.size < n) pos.add(weighted(slots));
    const motif: Array<{ p: number; rel: number }> = [];
    let rel = pick([0, 2, 4]);
    for (const p of [...pos].sort((a, b) => a - b)) {
      motif.push({ p, rel });
      rel += pick([-2, -1, -1, 1, 1, 2, 3]);
      if (p % 8 === 0) rel = Math.round(rel / 2) * 2; // chord tones on strong beats
      rel = Math.max(-2, Math.min(9, rel));
    }
    for (let b = fromBar; b < toBar; b += 2) {
      const last = b + 2 >= toBar;
      const answer = last && chance(0.5);
      for (const nt of motif) {
        const barOf = b + Math.floor(nt.p / 16);
        if (barOf >= toBar) continue;
        if (chance(0.2 * density) || !chance(density)) continue;
        let r = answer ? 4 - nt.rel : nt.rel;
        if (chance(0.15)) r += pick([-1, 1]);
        const m = fold(deg(mode, plan[barOf] + r + 7), 67, 89);
        this.add(s, b * 16 + nt.p, { k: 'lead', inst, m, steps: 4, peak: peak * rr(0.7, 1), swing: true });
        if (chance(0.1)) this.add(s, b * 16 + nt.p + 3, { k: 'lead', inst, m: m + 12 < 96 ? m + 12 : m, steps: 2, peak: peak * 0.35, swing: true });
      }
    }
  }

  /** Soft 8th-note arpeggio over one bar. */
  private addArp(s: Section, bar: number, root: number, mode: readonly number[], peak: number, prob: number): void {
    const tones = [0, 2, 4, 7, 4, 2, 0, 2];
    for (let i = 0; i < 8; i++) {
      if (!chance(prob)) continue;
      this.add(s, bar * 16 + i * 2, { k: 'lead', inst: 'kalimba', m: fold(deg(mode, root + tones[i]), 62, 86), steps: 2, peak: peak * rr(0.6, 1), swing: true });
    }
  }

  private addPerc(s: Section, bars: number): void {
    for (let b = 0; b < bars; b++) {
      const base = b * 16;
      const last = b === bars - 1;
      if (chance(0.85)) this.add(s, base, { k: 'drum', high: false, peak: 0.12 });
      if (last) continue;
      for (const st of [2, 6, 10, 14]) if (chance(0.7)) this.add(s, base + st, { k: 'shaker', peak: rr(0.05, 0.09) });
      for (let st = 1; st < 16; st += 2) if (chance(0.1)) this.add(s, base + st, { k: 'shaker', peak: 0.03 });
      if (chance(0.5)) this.add(s, base + 10, { k: 'drum', high: false, peak: 0.08 });
      for (const st of [4, 12]) if (chance(0.35)) this.add(s, base + st, { k: 'drum', high: true, peak: 0.07 });
      if (chance(0.2)) this.add(s, base + 7, { k: 'drum', high: true, peak: 0.035 });
      if (b % 2 === 0 && chance(0.5)) this.add(s, base, { k: 'frame', peak: 0.1 });
    }
  }

  /** Scripted triumphant finale (D major), then back to calm day music. */
  private finale(): Section {
    const mode = MODES.ionian;
    const bars = 22;
    const s: Section = { phrase: true, bars, bar: 0, events: new Map(), mode: 'ionian' };
    const chart = [0, 0, 0, 0, 0, 3, 5, 4, 3, 0, 1, 4, 5, 3, 1, 4];
    this.add(s, 0, { k: 'roll', m: 38, steps: 64, peak: 0.16 });
    this.add(s, 0, { k: 'pad', notes: this.voicing(mode, 0, true), steps: 64, peak: 0.1, bright: 0.45 });
    this.add(s, 32, { k: 'choir', notes: [62, 66, 69], steps: 32, peak: 0.07 });
    this.add(s, 32, { k: 'cymbal', steps: 32, peak: 0.05 });
    for (let b = 4; b < 16; b++) {
      const r = chart[b];
      this.add(s, b * 16, { k: 'pad', notes: this.voicing(mode, r, true), steps: 16, peak: 0.1, bright: 0.65 });
      this.add(s, b * 16, { k: 'bass', m: fold(deg(mode, r), 38, 50), steps: 15, peak: 0.12 });
      this.add(s, b * 16, { k: 'taiko', peak: 0.22 });
      this.add(s, b * 16 + 8, { k: 'taiko', peak: 0.14 });
      for (const st of [2, 6, 10, 14]) this.add(s, b * 16 + st, { k: 'shaker', peak: 0.06 });
      this.addArp(s, b, r, mode, 0.05, 0.9);
      if (b >= 8) this.add(s, b * 16, { k: 'choir', notes: this.voicing(mode, r, false, 60, 76), steps: 16, peak: 0.06 });
    }
    this.addTheme(s, 4, mode, 'horn', 0, 0.09, 0);
    this.addTheme(s, 8, mode, 'horn', 12, 0.08, 0);
    this.addTheme(s, 12, mode, 'marimba', 12, 0.1, 0.2);
    this.add(s, 160, { k: 'cymbal', steps: 32, peak: 0.06 });
    this.add(s, 224, { k: 'roll', m: 38, steps: 32, peak: 0.18 });
    this.add(s, 240, { k: 'cymbal', steps: 16, peak: 0.08 });
    // Final chord.
    const fin = 256;
    this.add(s, fin, { k: 'pad', notes: [50, 57, 62, 66, 69, 74], steps: 64, peak: 0.14, bright: 0.7 });
    this.add(s, fin, { k: 'choir', notes: [62, 66, 69, 74], steps: 48, peak: 0.08 });
    this.add(s, fin, { k: 'taiko', peak: 0.3 });
    this.add(s, fin, { k: 'lead', inst: 'horn', m: 62, steps: 40, peak: 0.07 });
    this.add(s, fin, { k: 'lead', inst: 'horn', m: 66, steps: 40, peak: 0.06 });
    this.add(s, fin, { k: 'bass', m: 38, steps: 48, peak: 0.14 });
    [74, 78, 81, 86, 90, 93].forEach((m, i) => this.add(s, fin + 2 + i * 2, { k: 'bell', m, peak: 0.05 }));
    this.add(s, bars * 16 - 1, { k: 'end', next: 'day' });
    return s;
  }
}
