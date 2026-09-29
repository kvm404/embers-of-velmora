import type { GameContext } from '../core/Game';
import type { System } from '../core/System';
import type { THREEVec } from '../core/Events';
import { listen, type AudioEngine } from './AudioEngine';
import { rr, pick, chance, clamp01 } from './dsp';
import { SurfBed, WindBed, RainBed, InsectBed, CicadaBed, CricketBed, WaterfallBed, LavaBed, UnderwaterBed, type Bed } from './beds';
import * as N from './nature';

const smooth = (a: number, b: number, x: number): number => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

const RINGS = [5, 12, 25, 45, 75, 115, 170];
/** Weather wind is in m/s (~2.5 calm, ~8.5 in a storm); this maps it to ~0.5..1.7. */
const WIND_REF = 5;
const ANGLES = 16;
const COS = Array.from({ length: ANGLES }, (_, i) => Math.cos((i / ANGLES) * Math.PI * 2));
const SIN = Array.from({ length: ANGLES }, (_, i) => Math.sin((i / ANGLES) * Math.PI * 2));

interface Bird { sp: N.BirdSpecies; x: number; y: number; z: number }

/**
 * Layered environmental soundscape driven by where the player is, the time
 * of day and the weather. Beds crossfade smoothly (setTargetAtTime), and
 * one-shot calls are scheduled randomly and spatialized around the player.
 */
export class Ambience implements System {
  readonly name = 'ambience';
  private ctx!: GameContext;
  private engine: AudioEngine | undefined;
  private beds: Bed[] = [];
  private surf!: SurfBed;
  private wind!: WindBed;
  private rain!: RainBed;
  private insects!: InsectBed;
  private cicada!: CicadaBed;
  private crickets!: CricketBed;
  private waterfall!: WaterfallBed;
  private lava!: LavaBed;
  private underwater!: UnderwaterBed;
  private built = false;

  // Probed environment (updated at 2 Hz).
  private probeT = 0;
  shoreDist = 200;
  private shoreX = 0;
  private shoreZ = 0;
  openness = 0;
  jungle = 0.5;
  beach = 0;
  private altitude = 0;
  private lagoonNear = 0;
  private waterfallPos = { x: 0, y: 0, z: 0 };
  private craterPos = { x: 0, y: 0, z: 0 };

  // One-shot timers (seconds until next).
  private t = { wave: 0.5, gust: 0.5, bird: 2, parrot: 20, gull: 4, cicada: 8, owl: 20, howl: 35, frog: 3, blorp: 1, thunder: 25 };
  private birds: Bird[] = [];
  private lastBird: Bird | null = null;
  private lightningSeen = false;
  private lastCaw = -1e9;

  init(ctx: GameContext): void {
    this.ctx = ctx;
    this.engine = ctx.get<AudioEngine>('audio');
    if (!this.engine) return;
    this.engine.onReady((ac) => this.build(ac));
    // A loaded save can put the player anywhere: re-seat the resident birds.
    listen(ctx.events, 'game:loaded', () => { if (this.built) this.spawnBirds(); });
    // Real gulls (Creatures) replace the ambient ones while they are around.
    listen(ctx.events, 'creature:vocal', ({ sound }) => {
      if (sound === 'caw') this.lastCaw = performance.now();
    });
    // A shower rolls in on a gust.
    listen(ctx.events, 'weather:changed', ({ raining }) => {
      const e = this.engine;
      if (raining && this.built && e?.running) this.wind.gust(e.ac!.currentTime + 0.1, 1);
    });
    // Thunder arrives distance / speed-of-sound after the flash.
    listen(ctx.events, 'weather:lightning', ({ distance = 1500, intensity = 0.5 }) => {
      this.lightningSeen = true;
      this.thunder(distance, clamp01(intensity));
    });
  }

  private build(ac: AudioContext): void {
    const e = this.engine!;
    const amb = e.buses.amb;
    const w = this.ctx.world;
    this.surf = new SurfBed(ac, amb, 'equalpower');
    this.wind = new WindBed(ac, amb);
    this.rain = new RainBed(ac, amb);
    this.insects = new InsectBed(ac, amb);
    this.cicada = new CicadaBed(ac, amb);
    this.crickets = new CricketBed(ac, amb);
    this.waterfall = new WaterfallBed(ac, amb, 'equalpower');
    this.lava = new LavaBed(ac, amb, 'equalpower');
    this.underwater = new UnderwaterBed(ac, e.direct);
    this.beds = [this.surf, this.wind, this.rain, this.insects, this.cicada, this.crickets, this.waterfall, this.lava, this.underwater];

    const lm = w?.landmarks ?? {};
    const lagoon = lm.lagoon ?? { x: 168, y: 5.5, z: -18 };
    const top = lm.waterfallTop ?? { x: 138, y: 25, z: -24 };
    this.waterfallPos = { x: top.x + (lagoon.x - top.x) * 0.3, y: lagoon.y + 8, z: top.z + (lagoon.z - top.z) * 0.3 };
    this.waterfall.setPosition(this.waterfallPos.x, this.waterfallPos.y, this.waterfallPos.z);
    const vol = lm.volcano ?? { x: 0, y: 70, z: -70 };
    this.craterPos = { x: vol.x, y: (w ? w.heightAt(vol.x, vol.z) : vol.y) + 2, z: vol.z };
    this.lava.setPosition(this.craterPos.x, this.craterPos.y, this.craterPos.z);
    this.built = true;
    this.probe();
    this.spawnBirds();
  }

  // ── environment probing ────────────────────────────────────────────────────

  private probe(): void {
    const w = this.ctx.world;
    if (!w) return;
    const p = this.ctx.state.player.position;
    const sea = w.seaLevel - 0.3;
    let dist = 220;
    let sx = 0, sz = 0;
    let found = false;
    let prevR = 0;
    this.openness = 0;
    if (w.heightAt(p.x, p.z) < sea) { dist = 0; found = true; }
    for (const r of RINGS) {
      let cnt = 0, ax = 0, az = 0;
      for (let i = 0; i < ANGLES; i++) {
        if (w.heightAt(p.x + COS[i] * r, p.z + SIN[i] * r) < sea) { cnt++; ax += COS[i]; az += SIN[i]; }
      }
      if (r === 25) this.openness = cnt / ANGLES;
      if (cnt > 0 && (!found || (dist === 0 && sx === 0 && sz === 0))) {
        if (!found) dist = prevR + (r - prevR) * (1 - cnt / ANGLES);
        found = true;
        sx = ax; sz = az;
      }
      prevR = r;
      if (found && r >= 25) break;
    }
    const len = Math.hypot(sx, sz);
    this.shoreX = len > 0.01 ? sx / len : 0;
    this.shoreZ = len > 0.01 ? sz / len : 0;
    this.shoreDist = dist;
    let g = w.surfaceAt(p.x, p.z) === 'grass' ? 1 : 0;
    for (let i = 0; i < ANGLES; i += 2) if (w.surfaceAt(p.x + COS[i] * 14, p.z + SIN[i] * 14) === 'grass') g++;
    this.jungle = g / (ANGLES / 2 + 1);
    this.beach = 1 - smooth(15, 70, dist);
    this.altitude = smooth(15, 85, p.y);
    const lg = w.landmarks.lagoon;
    this.lagoonNear = lg ? 1 - smooth(30, 110, Math.hypot(p.x - lg.x, p.z - lg.z)) : 0;
  }

  private applyLevels(): void {
    const st = this.ctx.state;
    const p = st.player.position;
    const day = st.time.daylight;
    const night = 1 - smooth(0.08, 0.4, day);
    const rain = st.weather.rain;
    const windMag = Math.hypot(st.weather.wind.x, st.weather.wind.y) / WIND_REF;
    const under = st.player.underwater;
    const hours = st.time.hours;

    const d = this.shoreDist;
    this.surf.set(0.04 + 0.85 * Math.pow(1 - smooth(3, 160, d), 1.6));
    const sd = Math.max(d, 6);
    this.surf.setPosition(p.x + this.shoreX * sd, 0, p.z + this.shoreZ * sd);

    const craterD = Math.hypot(p.x - this.craterPos.x, p.y - this.craterPos.y, p.z - this.craterPos.z);
    this.wind.strength = Math.min(1.6, windMag * (0.35 + 0.65 * this.altitude) + rain * 0.35 + (1 - smooth(40, 160, craterD)) * 0.3);
    this.wind.foliage = Math.min(1, this.jungle * 0.8 + this.beach * 0.35);
    this.wind.altitude = this.altitude;
    this.wind.set(0.22 + 0.3 * Math.min(1, this.wind.strength));

    this.rain.set(rain > 0.02 ? 0.25 + 0.75 * rain : 0, 2);
    if (rain > 0.02) this.rain.setIntensity(rain);

    const bright = smooth(0.3, 0.7, day);
    this.insects.set(0.08 * this.jungle * bright * (1 - rain * 0.8));
    const midday = hours > 10.5 && hours < 16;
    this.cicada.set(midday && this.jungle > 0.25 && rain < 0.3 ? 0.14 * this.jungle : 0, 3);
    this.crickets.set(night * (0.25 + 0.5 * this.jungle) * (1 - rain * 0.7) * (1 - this.beach * 0.4) * 0.4, 3);

    const wd = Math.hypot(p.x - this.waterfallPos.x, p.y - this.waterfallPos.y, p.z - this.waterfallPos.z);
    this.waterfall.set(Math.pow(clamp01(1 - wd / 150), 2) * 0.9, 0.8);
    this.waterfall.setDistance(wd);
    this.lava.set(Math.pow(clamp01(1 - craterD / 110), 2) * 0.8, 0.8);
    this.underwater.set(under ? 0.5 : 0, 0.15);
  }

  // ── one-shots ──────────────────────────────────────────────────────────────

  private spawnBirds(): void {
    this.birds = [];
    const kinds: N.BirdKind[] = ['chirper', 'trill', 'warbler', 'whistler', 'dove', 'chirper', 'warbler'];
    for (const k of kinds) {
      const b: Bird = { sp: N.makeSpecies(k), x: 0, y: 0, z: 0 };
      this.placeBird(b);
      this.birds.push(b);
    }
  }

  private placeBird(b: Bird): void {
    const p = this.ctx.state.player.position;
    const a = Math.random() * Math.PI * 2;
    const r = rr(15, 60);
    b.x = p.x + Math.cos(a) * r;
    b.z = p.z + Math.sin(a) * r;
    b.y = (this.ctx.world ? Math.max(this.ctx.world.heightAt(b.x, b.z), 0) : p.y) + rr(4, 16);
  }

  private around(minR: number, maxR: number, up: number): THREEVec {
    const p = this.ctx.state.player.position;
    const a = Math.random() * Math.PI * 2;
    const r = rr(minR, maxR);
    const x = p.x + Math.cos(a) * r;
    const z = p.z + Math.sin(a) * r;
    const g = this.ctx.world ? Math.max(this.ctx.world.heightAt(x, z), 0) : p.y;
    return { x, y: g + up, z };
  }

  private call(build: Parameters<AudioEngine['play']>[1], pos: THREEVec, ref: number, wet: number, delay = 0): void {
    const hq = this.ctx.quality.level === 'high' || this.ctx.quality.level === 'ultra';
    this.engine!.play('amb', build, { pos, ref, wet, priority: 0, cheap: !hq, delay });
  }

  private singBird(): void {
    const p = this.ctx.state.player.position;
    let b = this.lastBird && chance(0.55) ? this.lastBird : pick(this.birds);
    if (Math.hypot(b.x - p.x, b.z - p.z) > 110) this.placeBird(b);
    this.lastBird = b;
    const peak = b.sp.kind === 'dove' ? 0.28 : 0.2;
    const sp = b.sp;
    this.call((v) => N.birdSong(v, sp, peak), b, 10, 0.25);
    if (chance(0.25)) {
      // Another of the same species answers from elsewhere.
      b = pick(this.birds);
      const sp2 = b.sp;
      this.call((v) => N.birdSong(v, sp2, peak * 0.8), b, 10, 0.3, rr(0.8, 1.8));
    }
  }

  private thunder(distance: number, intensity: number): void {
    const e = this.engine;
    if (!e?.running) return;
    e.play('amb', (v) => N.thunder(v, distance, 0.6 * (0.5 + 0.5 * intensity), intensity), {
      priority: 1, wet: 0.35, delay: Math.min(10, distance / 343), pan: rr(-0.4, 0.4),
    });
  }

  update(dt: number): void {
    const e = this.engine;
    if (!this.built || !e?.running) return;
    const ac = e.ac!;
    this.probeT -= dt;
    if (this.probeT <= 0) {
      this.probeT = 0.5;
      this.probe();
      this.applyLevels();
      for (const b of this.beds) b.tick(ac.currentTime);
    }

    const st = this.ctx.state;
    const T = this.t;
    for (const k in T) T[k as keyof typeof T] -= dt;
    const now = ac.currentTime;
    const day = st.time.daylight;
    const night = 1 - smooth(0.08, 0.4, day);
    const rain = st.weather.rain;
    const under = st.player.underwater;
    const hours = st.time.hours;

    if (T.wave <= 0) {
      T.wave = rr(5, 10) * (1 + this.openness * 0.3);
      const windMag = Math.hypot(st.weather.wind.x, st.weather.wind.y) / WIND_REF;
      this.surf.wave(now + 0.05, (1 - this.openness * 0.6) * rr(0.5, 1.1) * (1 + windMag * 0.15));
    }
    if (T.gust <= 0) {
      T.gust = rr(1.2, 4);
      this.wind.gust(now + 0.05, rr(0.25, 1));
    }
    if (T.cicada <= 0) {
      T.cicada = rr(14, 35);
      if (this.cicada.running) this.cicada.swell(now + 0.1, rr(5, 10), rr(0.6, 1));
    }
    if (under) return;

    // Day chorus.
    if (T.bird <= 0) {
      const dawn = hours > 5.5 && hours < 8.5 ? 1.8 : 1;
      const density = (0.3 + 1.2 * this.jungle) * dawn * (1 - rain * 0.9) * smooth(0.2, 0.5, day);
      T.bird = density > 0.05 ? rr(0.8, 4) / density : 3;
      if (density > 0.05) this.singBird();
    }
    if (T.parrot <= 0) {
      T.parrot = rr(18, 50);
      if (day > 0.4 && this.jungle > 0.3 && rain < 0.5) this.call((v) => N.parrotSquawk(v), this.around(60, 120, 18), 12, 0.4);
    }
    if (T.gull <= 0) {
      T.gull = rr(5, 16) / Math.max(0.3, this.beach);
      const realGulls = performance.now() - this.lastCaw < 30000;
      if (!realGulls && this.beach > 0.25 && day > 0.3 && rain < 0.6) {
        const p = st.player.position;
        const off = Math.max(this.shoreDist, 5) + rr(10, 50);
        const side = rr(-30, 30);
        this.call((v) => N.gullCall(v), {
          x: p.x + this.shoreX * off - this.shoreZ * side, y: rr(15, 30), z: p.z + this.shoreZ * off + this.shoreX * side,
        }, 12, 0.3);
      }
    }

    // Night chorus.
    if (T.owl <= 0) {
      T.owl = rr(25, 70);
      if (night > 0.6 && rain < 0.5) this.call((v) => N.owl(v), this.around(40, 90, 12), 10, 0.4);
    }
    if (T.howl <= 0) {
      T.howl = rr(40, 110);
      if (night > 0.7) this.call((v) => N.howl(v), this.around(150, 300, 5), 25, 0.6);
    }
    if (T.frog <= 0) {
      const near = this.lagoonNear;
      T.frog = near > 0.2 ? rr(0.3, 1.5) : rr(3, 10);
      if (night > 0.4 && (near > 0.2 || this.jungle > 0.3)) {
        const lg = this.ctx.world.landmarks.lagoon;
        const pos = near > 0.2 && lg
          ? { x: lg.x + rr(-25, 25), y: lg.y + 0.5, z: lg.z + rr(-25, 25) }
          : this.around(10, 40, 0.5);
        this.call((v) => N.frog(v), pos, 6, 0.2);
      }
    }

    // Volcano.
    if (T.blorp <= 0) {
      T.blorp = rr(0.8, 3);
      if (this.lava.level > 0.05) {
        const c = this.craterPos;
        this.call((v) => N.lavaBlorp(v), { x: c.x + rr(-10, 10), y: c.y, z: c.z + rr(-10, 10) }, 8, 0.3);
      }
    }

    // Storms: without a Weather system (tests, stripped builds), fake the odd strike.
    if (T.thunder <= 0) {
      T.thunder = rr(20, 60);
      const hasWeather = !!this.ctx.get('weather');
      if (!hasWeather && !this.lightningSeen && rain > 0.65 && (night > 0.5 || rain > 0.85)) this.thunder(rr(800, 3000), rain);
    }
  }

  dispose(): void {
    for (const b of this.beds) b.dispose();
    this.beds = [];
  }
}
