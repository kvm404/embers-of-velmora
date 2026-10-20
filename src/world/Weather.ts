import * as THREE from 'three';
import type { GameContext } from '../core/Game';
import type { System } from '../core/System';
import './HeightFog';
import { clamp, lerp, mulberry32 } from '../utils/noise';

/** Rain box around the camera (m). Drops wrap inside it, so the box never "ends". */
const BOX = 36;
const BOX_H = 24;

const RAIN_VERT = /* glsl */`
attribute vec4 aSeed; // xyz: position in box (0..1), w: speed/phase
uniform float uTime;
uniform vec3 uCamera;
uniform vec2 uWind;
uniform float uRain;
varying float vAlpha;
#include <fog_pars_vertex>
void main() {
  float speed = 9.0 + aSeed.w * 4.0;
  vec3 box = vec3(${BOX.toFixed(1)}, ${BOX_H.toFixed(1)}, ${BOX.toFixed(1)});
  vec3 p = aSeed.xyz * box;
  p.y -= uTime * speed;
  p.xz += uWind * uTime * 0.6;
  // Wrap into a box centred on the camera.
  vec3 origin = uCamera - box * 0.5;
  p = origin + mod(p - origin, box);
  // Streak: the second vertex of each segment trails along the velocity.
  vec3 vel = vec3(uWind.x * 0.6, -speed, uWind.y * 0.6);
  p -= vel * 0.028 * position.y;
  // Hide drops beyond the current intensity (stable subset, no popping in/out of order).
  float on = step(fract(aSeed.w * 7.31), uRain);
  vec4 mvPosition = viewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  float d = -mvPosition.z;
  vAlpha = on * smoothstep(0.3, 2.0, d) * (1.0 - smoothstep(${(BOX * 0.35).toFixed(1)}, ${(BOX * 0.5).toFixed(1)}, d));
  #include <fog_vertex>
}
`;

const RAIN_FRAG = /* glsl */`
uniform vec3 uColor;
varying float vAlpha;
#include <fog_pars_fragment>
void main() {
  gl_FragColor = vec4(uColor, vAlpha * 0.32);
  #include <fog_fragment>
}
`;

interface Shower {
  /** Seconds until the next change. */
  timer: number;
  target: number;
}

/**
 * Tropical showers: a few minutes of rain every so often, heavier ones with
 * lightning at night. Writes `ctx.state.weather`:
 *
 * - `rain` 0..1 current intensity (drives rain streaks, fog, ocean chop)
 * - `cloudiness` 0..1 cloud cover (Sky turns it into cumulus coverage/overcast)
 * - `wind` direction and strength (m/s-ish), also moves clouds and ripples
 * - `wetness` 0..1: rises quickly in rain (≈20 s to soaked at full rain), dries
 *   over ≈3 game hours in sun (slower at night). The terrain/vegetation materials
 *   should darken albedo and lower roughness with it, e.g.
 *   `albedo *= mix(1.0, 0.6, wetness * porosity); roughness = mix(roughness, 0.15, wetness)`.
 * - `lightning` 0..1 flash brightness this frame (Sky and PostFX add it)
 *
 * Emits `'weather:changed'` when a shower starts or stops and `'weather:lightning'`
 * per strike (thunder should lag distance / 343 s). `force(value)` pins the rain
 * (debug, smoke-test screenshots); `force(null)` returns to the natural cycle.
 */
export class Weather implements System {
  readonly name = 'weather';
  private ctx!: GameContext;
  private rand = mulberry32(4242);
  private shower: Shower = { timer: 150, target: 0 };
  private forced: number | null = null;
  private raining = false;
  private cloudTarget = 0.3;
  /** Trade wind: the direction the island's air keeps coming from. Veers stay close to it. */
  private static readonly PREVAILING = 0.3;
  private static readonly VEER = 0.3; // max swing either side, radians (~17 degrees)
  private windAngle = Weather.PREVAILING;
  private windTarget = Weather.PREVAILING;
  private windSpeed = 3;
  private flash = 0;
  private flashTimer = 0;
  private strikeTimer = 8;
  private mesh!: THREE.LineSegments;
  private mat!: THREE.ShaderMaterial;
  private time = 0;

  init(ctx: GameContext): void {
    this.ctx = ctx;
    const count = { low: 1500, medium: 3000, high: 5000, ultra: 7000 }[ctx.quality.level];
    const seeds = new Float32Array(count * 2 * 4);
    const pos = new Float32Array(count * 2 * 3);
    for (let i = 0; i < count; i++) {
      const s = [this.rand(), this.rand(), this.rand(), this.rand()];
      for (let v = 0; v < 2; v++) {
        seeds.set(s, (i * 2 + v) * 4);
        pos[(i * 2 + v) * 3 + 1] = v; // 0 = head, 1 = tail
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 4));
    this.mat = new THREE.ShaderMaterial({
      name: 'Rain',
      uniforms: {
        ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog),
        uTime: { value: 0 },
        uCamera: { value: new THREE.Vector3() },
        uWind: { value: ctx.state.weather.wind },
        uRain: { value: 0 },
        uColor: { value: new THREE.Color(0.6, 0.65, 0.7) },
      },
      vertexShader: RAIN_VERT,
      fragmentShader: RAIN_FRAG,
      transparent: true,
      depthWrite: false,
      fog: true,
    });
    this.mesh = new THREE.LineSegments(geo, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.mesh.renderOrder = 5;
    ctx.scene.add(this.mesh);
  }

  /** Pin the rain intensity (0..1), or `null` to let the weather run naturally. */
  force(value: number | null): void {
    this.forced = value === null ? null : clamp(value, 0, 1);
    if (this.forced !== null) {
      const w = this.ctx.state.weather;
      w.rain = this.forced;
      w.cloudiness = Math.max(w.cloudiness, 0.3 + this.forced * 0.65);
      if (this.forced > 0.3) w.wetness = Math.max(w.wetness, 0.8);
      if (this.forced === 0) { w.cloudiness = Math.min(w.cloudiness, 0.35); this.cloudTarget = Math.min(this.cloudTarget, 0.35); }
    }
  }

  update(dt: number): void {
    const { state, events, camera } = this.ctx;
    const w = state.weather;
    const t = state.time;
    this.time += dt;
    const gameDt = state.paused ? 0 : dt;

    // ── Shower scheduling (real seconds; ~12 real minutes per game day) ──
    this.shower.timer -= gameDt;
    if (this.shower.timer <= 0) {
      if (this.shower.target > 0) {
        this.shower.target = 0;
        this.shower.timer = 240 + this.rand() * 420; // dry spell
      } else {
        const night = t.phase === 'night';
        this.shower.target = 0.35 + this.rand() * 0.65 * (night ? 1 : 0.8);
        this.shower.timer = 60 + this.rand() * 110;
      }
      this.cloudTarget = this.shower.target > 0 ? 0.75 + this.shower.target * 0.25 : 0.15 + this.rand() * 0.4;
      this.windTarget = Weather.PREVAILING + (this.rand() - 0.5) * 2 * Weather.VEER;
    }
    const target = this.forced ?? this.shower.target;
    const cloudTarget = this.forced !== null ? (this.forced > 0 ? 0.75 + this.forced * 0.25 : this.cloudTarget) : this.cloudTarget;
    // Clouds build before the rain arrives and linger after it.
    w.cloudiness = lerp(w.cloudiness, cloudTarget, 1 - Math.exp(-gameDt / 25));
    const rainReady = w.cloudiness > 0.6 || this.forced !== null ? 1 : 0;
    w.rain = lerp(w.rain, target * rainReady, 1 - Math.exp(-gameDt / (target > w.rain ? 8 : 14)));
    if (this.forced !== null) w.rain = this.forced;
    if (w.rain < 0.002) w.rain = 0;

    const nowRaining = w.rain > 0.08;
    if (nowRaining !== this.raining) {
      this.raining = nowRaining;
      events.emit('weather:changed', { raining: nowRaining, intensity: nowRaining ? target : 0 });
    }

    // ── Wind: slow veer, gusts with rain ──
    this.windAngle = lerp(this.windAngle, this.windTarget, 1 - Math.exp(-gameDt / 120));
    const gust = 1 + Math.sin(this.time * 0.37) * 0.15 + Math.sin(this.time * 1.13) * 0.08;
    this.windSpeed = lerp(this.windSpeed, (2.5 + w.rain * 6) * gust, 1 - Math.exp(-dt * 0.5));
    w.wind.set(Math.cos(this.windAngle), Math.sin(this.windAngle)).multiplyScalar(this.windSpeed);

    // ── Wetness: fast to soak, slow to dry (faster in strong sun) ──
    if (w.rain > 0.05) w.wetness = Math.min(1, w.wetness + gameDt * w.rain / 20);
    else {
      const dryHours = 3 / (0.35 + t.daylight);
      const perSecond = t.timeScale / 60 / dryHours;
      w.wetness = Math.max(0, w.wetness - gameDt * perSecond);
    }

    // ── Lightning: heavy showers after dark ──
    const dark = 1 - t.daylight;
    if (w.rain > 0.45 && dark > 0.5 && !state.paused) {
      this.strikeTimer -= dt;
      if (this.strikeTimer <= 0) {
        this.strikeTimer = 6 + this.rand() * 18;
        const intensity = 0.5 + this.rand() * 0.5;
        this.flash = intensity;
        this.flashTimer = 0;
        events.emit('weather:lightning', { distance: 400 + this.rand() * 2600, intensity });
      }
    }
    // Double-pulse flicker that decays over ~0.6 s.
    this.flashTimer += dt;
    const ft = this.flashTimer;
    const pulse = ft < 0.08 ? 1 : ft < 0.16 ? 0.25 : ft < 0.24 ? 0.8 : Math.exp(-(ft - 0.24) * 7);
    w.lightning = this.flash * pulse * (ft < 1 ? 1 : 0);

    // ── Rain streaks ──
    const u = this.mat.uniforms;
    u.uTime.value = this.time;
    u.uRain.value = w.rain;
    (u.uCamera.value as THREE.Vector3).copy(camera.position);
    const sky = this.ctx.get<{ ambient: THREE.Color; lightColor: THREE.Color } & System>('sky');
    if (sky) {
      (u.uColor.value as THREE.Color).copy(sky.ambient).multiplyScalar(2.2)
        .addScalar(w.lightning * 1.5 + 0.02);
    }
    this.mesh.visible = w.rain > 0.01 && !state.player.underwater;
  }

  save(): unknown {
    const w = this.ctx.state.weather;
    return { rain: w.rain, cloudiness: w.cloudiness, wetness: w.wetness, shower: this.shower };
  }

  load(data: unknown): void {
    const d = data as { rain?: unknown; cloudiness?: unknown; wetness?: unknown; shower?: { timer?: unknown; target?: unknown } } | null;
    const w = this.ctx.state.weather;
    const ok = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
    if (ok(d?.rain)) w.rain = clamp(d.rain, 0, 1);
    if (ok(d?.cloudiness)) w.cloudiness = clamp(d.cloudiness, 0, 1);
    if (ok(d?.wetness)) w.wetness = clamp(d.wetness, 0, 1);
    const sh = d?.shower;
    if (sh && ok(sh.timer)) {
      // Longest natural wait is a dry spell of 660 s.
      this.shower = { timer: clamp(sh.timer, 0, 660), target: ok(sh.target) ? clamp(sh.target, 0, 1) : 0 };
      this.cloudTarget = this.shower.target > 0 ? 0.75 + this.shower.target * 0.25 : 0.3;
    }
  }

  /** Back to the clear morning a new run starts with (new game / before loading a save). */
  reset(): void {
    const w = this.ctx.state.weather;
    w.rain = 0;
    w.cloudiness = 0.3;
    w.wetness = 0;
    w.lightning = 0;
    this.shower = { timer: 150, target: 0 };
    this.cloudTarget = 0.3;
    this.flash = 0;
    this.strikeTimer = 8;
    // `raining` is left alone so update() emits 'weather:changed' if a shower was running.
  }
}
