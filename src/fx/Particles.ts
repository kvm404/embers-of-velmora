import * as THREE from 'three';
import type { GameContext } from '../core/Game';
import type { System } from '../core/System';
import type { THREEVec } from '../core/Events';

/**
 * Pooled GPU particles. Each particle is written once into a ring buffer at
 * emission (start position, velocity, birth time, colours, physics params);
 * the vertex shader integrates motion analytically, so there is no per-particle
 * CPU work per frame. Two pools: additive (fire, embers, sparks) and alpha
 * (smoke, chips, leaves, splashes, blood).
 *
 * Other systems use it through `ctx.get<Particles>('particles')?.emit(...)`.
 */

export type ParticlePreset =
  | 'fire' | 'smoke' | 'embers' | 'sparks' | 'woodChips' | 'leaves' | 'dust'
  | 'splash' | 'blood' | 'shardGlow' | 'beaconFire' | 'beaconSmoke' | 'beaconEmbers' | 'torchFire';

type Shape = 0 | 1 | 2; // 0 soft round, 1 chip, 2 leaf

interface PresetDef {
  blend: 'add' | 'alpha';
  life: [number, number];
  speed: [number, number];
  /** Main emission direction and how much random direction is mixed in (0..1). */
  dir: [number, number, number];
  spread: number;
  /** Downward acceleration (negative rises). */
  gravity: number;
  drag: number;
  size: [number, number];
  /** End size as a multiple of the start size. */
  grow: number;
  color: [number, number];
  alpha: number;
  shape: Shape;
  jitter: number;
  /** Smoke drifts with the wind. */
  wind?: number;
}

const P: Record<ParticlePreset, PresetDef> = {
  fire: { blend: 'add', life: [0.45, 0.9], speed: [0.4, 1.0], dir: [0, 1, 0], spread: 0.35, gravity: -2.2, drag: 1.4, size: [0.35, 0.6], grow: 0.25, color: [0xffb347, 0xc2300c], alpha: 0.85, shape: 0, jitter: 0.18, wind: 0.15 },
  torchFire: { blend: 'add', life: [0.25, 0.45], speed: [0.2, 0.5], dir: [0, 1, 0], spread: 0.3, gravity: -1.6, drag: 1.5, size: [0.07, 0.12], grow: 0.2, color: [0xffc766, 0xd23a0c], alpha: 0.9, shape: 0, jitter: 0.02 },
  smoke: { blend: 'alpha', life: [2.6, 4.2], speed: [0.4, 0.8], dir: [0, 1, 0], spread: 0.25, gravity: -0.35, drag: 0.6, size: [0.5, 0.8], grow: 3.2, color: [0x55504a, 0x8a8680], alpha: 0.28, shape: 0, jitter: 0.2, wind: 0.8 },
  embers: { blend: 'add', life: [1.2, 2.6], speed: [0.8, 2.2], dir: [0, 1, 0], spread: 0.55, gravity: -0.6, drag: 0.8, size: [0.03, 0.06], grow: 0.4, color: [0xffd27a, 0xff4a10], alpha: 1, shape: 0, jitter: 0.25, wind: 0.5 },
  sparks: { blend: 'add', life: [0.25, 0.55], speed: [2.5, 5.5], dir: [0, 0.6, 0], spread: 0.9, gravity: 9, drag: 2.2, size: [0.03, 0.05], grow: 0.3, color: [0xfff1c0, 0xff8a2a], alpha: 1, shape: 0, jitter: 0.03 },
  woodChips: { blend: 'alpha', life: [0.6, 1.1], speed: [2, 4.2], dir: [0, 0.7, 0], spread: 0.85, gravity: 11, drag: 1.2, size: [0.045, 0.08], grow: 1, color: [0xc9a36b, 0x8a6a42], alpha: 1, shape: 1, jitter: 0.05 },
  leaves: { blend: 'alpha', life: [1.6, 2.8], speed: [0.6, 1.8], dir: [0, 0.2, 0], spread: 1, gravity: 1.2, drag: 2.2, size: [0.07, 0.12], grow: 1, color: [0x5f8f2f, 0x3f6a22], alpha: 1, shape: 2, jitter: 0.6, wind: 0.6 },
  dust: { blend: 'alpha', life: [0.7, 1.3], speed: [0.6, 1.6], dir: [0, 0.5, 0], spread: 1, gravity: 0.6, drag: 2.5, size: [0.12, 0.2], grow: 2.6, color: [0x9d958a, 0xb5ada0], alpha: 0.35, shape: 0, jitter: 0.08 },
  splash: { blend: 'alpha', life: [0.5, 0.95], speed: [1.6, 3.8], dir: [0, 1, 0], spread: 0.5, gravity: 9.8, drag: 0.9, size: [0.07, 0.14], grow: 1.8, color: [0xe8f6ff, 0xbfe3f2], alpha: 0.75, shape: 0, jitter: 0.35 },
  blood: { blend: 'alpha', life: [0.35, 0.7], speed: [1.2, 2.6], dir: [0, 0.5, 0], spread: 0.8, gravity: 7, drag: 2, size: [0.06, 0.11], grow: 1.6, color: [0x8a0e0e, 0x4a0606], alpha: 0.9, shape: 0, jitter: 0.05 },
  shardGlow: { blend: 'add', life: [1.2, 2.2], speed: [0.2, 0.5], dir: [0, 1, 0], spread: 0.8, gravity: -0.25, drag: 0.6, size: [0.05, 0.1], grow: 0.2, color: [0xfff0b0, 0xffa22a], alpha: 1, shape: 0, jitter: 0.5 },
  beaconFire: { blend: 'add', life: [0.8, 1.5], speed: [2, 5], dir: [0, 1, 0], spread: 0.3, gravity: -5, drag: 1.1, size: [2.2, 3.8], grow: 0.2, color: [0xffd07a, 0xd0340c], alpha: 0.9, shape: 0, jitter: 1.1, wind: 0.3 },
  beaconSmoke: { blend: 'alpha', life: [6, 9], speed: [3, 5], dir: [0, 1, 0], spread: 0.18, gravity: -0.8, drag: 0.35, size: [3, 5], grow: 4, color: [0x3a332e, 0x6e6a66], alpha: 0.32, shape: 0, jitter: 1.5, wind: 2 },
  beaconEmbers: { blend: 'add', life: [2.5, 5], speed: [4, 10], dir: [0, 1, 0], spread: 0.5, gravity: -1, drag: 0.5, size: [0.12, 0.22], grow: 0.4, color: [0xffe39a, 0xff5a10], alpha: 1, shape: 0, jitter: 1, wind: 1 },
};

export interface EmitOptions {
  /** Size multiplier. */
  scale?: number;
  /** Speed multiplier. */
  speed?: number;
  /** Overrides the preset direction (world space, need not be normalised). */
  dir?: THREEVec;
  /** Tint start colour. */
  color?: number;
}

const VERT = /* glsl */ `
uniform float uTime;
uniform float uScale;
uniform vec2 uWind;
attribute vec3 aVel;
attribute vec2 aTime;   // birth, life
attribute vec2 aSize;   // start, end
attribute vec4 aC0;     // rgb + alpha
attribute vec3 aC1;
attribute vec4 aPhys;   // gravity, drag, shape, seed
attribute float aWind;
varying vec4 vColor;
varying float vShape;
varying float vAngle;
#include <fog_pars_vertex>
void main() {
  float age = uTime - aTime.x;
  float t = age / aTime.y;
  if (t < 0.0 || t > 1.0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    vColor = vec4(0.0);
    return;
  }
  float k = max(aPhys.y, 0.05);
  float f = (1.0 - exp(-k * age)) / k;
  vec3 p = position + aVel * f;
  p.y -= aPhys.x * (age - f) / k;
  p.xz += uWind * aWind * age * age * 0.25;
  vec4 mvPosition = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  float size = mix(aSize.x, aSize.y, t);
  gl_PointSize = clamp(size * uScale / max(-mvPosition.z, 0.05), 0.0, 512.0);
  float fadeIn = smoothstep(0.0, 0.08, t);
  float fadeOut = 1.0 - smoothstep(0.55, 1.0, t);
  vColor = vec4(mix(aC0.rgb, aC1, t), aC0.a * fadeIn * fadeOut);
  vShape = aPhys.z;
  vAngle = aPhys.w * 6.2831 + age * (aPhys.w - 0.5) * 9.0;
  #include <fog_vertex>
}`;

const FRAG = /* glsl */ `
uniform float uLight;
varying vec4 vColor;
varying float vShape;
varying float vAngle;
#include <fog_pars_fragment>
void main() {
  vec2 uv = gl_PointCoord * 2.0 - 1.0;
  float c = cos(vAngle), s = sin(vAngle);
  uv = mat2(c, -s, s, c) * uv;
  float a;
  if (vShape < 0.5) {
    float d = length(uv);
    a = 1.0 - smoothstep(0.0, 1.0, d);
    a *= a;
  } else if (vShape < 1.5) {
    vec2 q = abs(uv * vec2(1.0, 1.7));
    a = 1.0 - smoothstep(0.62, 0.72, max(q.x, q.y));
  } else {
    vec2 q = uv * vec2(2.3, 1.0);
    a = 1.0 - smoothstep(0.8, 0.95, length(q));
  }
  a *= vColor.a;
  if (a < 0.003) discard;
#ifdef ADDITIVE
  gl_FragColor = vec4(vColor.rgb * a, 1.0);
  #ifdef USE_FOG
    #ifdef FOG_EXP2
      float fogFactor = 1.0 - exp(-fogDensity * fogDensity * vFogDepth * vFogDepth);
    #else
      float fogFactor = smoothstep(fogNear, fogFar, vFogDepth);
    #endif
    gl_FragColor.rgb *= 1.0 - fogFactor * 0.85;
  #endif
#else
  gl_FragColor = vec4(vColor.rgb * uLight, a);
  #include <fog_fragment>
#endif
}`;

/**
 * One ring-buffered pool of point sprites. Usable in any scene (ViewModel uses
 * a small one for the held torch flame).
 */
export class ParticlePool {
  readonly points: THREE.Points;
  readonly material: THREE.ShaderMaterial;
  private readonly geo = new THREE.BufferGeometry();
  private readonly attrs: Record<string, THREE.BufferAttribute> = {};
  private head = 0;
  private dirtyFrom = Infinity;
  private dirtyTo = -1;
  private wrapped = false;
  time = 0;

  constructor(readonly capacity: number, additive: boolean) {
    const mk = (name: string, size: number) => {
      const a = new THREE.BufferAttribute(new Float32Array(capacity * size), size);
      a.setUsage(THREE.DynamicDrawUsage);
      this.attrs[name] = a;
      this.geo.setAttribute(name, a);
    };
    mk('position', 3); mk('aVel', 3); mk('aTime', 2); mk('aSize', 2);
    mk('aC0', 4); mk('aC1', 3); mk('aPhys', 4); mk('aWind', 1);
    // Everything starts dead.
    const t = this.attrs.aTime.array as Float32Array;
    for (let i = 0; i < capacity; i++) { t[i * 2] = -1e6; t[i * 2 + 1] = 1; }
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: THREE.UniformsUtils.merge([
        THREE.UniformsLib.fog,
        { uTime: { value: 0 }, uScale: { value: 600 }, uWind: { value: new THREE.Vector2() }, uLight: { value: 1 } },
      ]),
      transparent: true,
      depthWrite: false,
      fog: true,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      defines: additive ? { ADDITIVE: '' } : {},
    });
    this.points = new THREE.Points(this.geo, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = additive ? 12 : 10;
  }

  spawn(
    x: number, y: number, z: number,
    vx: number, vy: number, vz: number,
    life: number, size0: number, size1: number,
    r0: number, g0: number, b0: number, a0: number,
    r1: number, g1: number, b1: number,
    gravity: number, drag: number, shape: number, wind: number,
  ): void {
    const i = this.head;
    this.head = (this.head + 1) % this.capacity;
    if (this.head === 0) this.wrapped = true;
    const A = this.attrs;
    const po = A.position.array as Float32Array; po[i * 3] = x; po[i * 3 + 1] = y; po[i * 3 + 2] = z;
    const ve = A.aVel.array as Float32Array; ve[i * 3] = vx; ve[i * 3 + 1] = vy; ve[i * 3 + 2] = vz;
    const tm = A.aTime.array as Float32Array; tm[i * 2] = this.time; tm[i * 2 + 1] = life;
    const sz = A.aSize.array as Float32Array; sz[i * 2] = size0; sz[i * 2 + 1] = size1;
    const c0 = A.aC0.array as Float32Array; c0[i * 4] = r0; c0[i * 4 + 1] = g0; c0[i * 4 + 2] = b0; c0[i * 4 + 3] = a0;
    const c1 = A.aC1.array as Float32Array; c1[i * 3] = r1; c1[i * 3 + 1] = g1; c1[i * 3 + 2] = b1;
    const ph = A.aPhys.array as Float32Array; ph[i * 4] = gravity; ph[i * 4 + 1] = drag; ph[i * 4 + 2] = shape; ph[i * 4 + 3] = Math.random();
    (A.aWind.array as Float32Array)[i] = wind;
    if (i < this.dirtyFrom) this.dirtyFrom = i;
    if (i > this.dirtyTo) this.dirtyTo = i;
  }

  /** Upload the attribute ranges written since the last flush. */
  flush(): void {
    if (this.dirtyTo < 0) return;
    const whole = this.wrapped;
    for (const a of Object.values(this.attrs)) {
      a.clearUpdateRanges();
      if (!whole) a.addUpdateRange(this.dirtyFrom * a.itemSize, (this.dirtyTo - this.dirtyFrom + 1) * a.itemSize);
      a.needsUpdate = true;
    }
    this.dirtyFrom = Infinity;
    this.dirtyTo = -1;
    this.wrapped = false;
  }

  setTime(t: number): void {
    this.time = t;
    this.material.uniforms.uTime.value = t;
  }

  dispose(): void {
    this.geo.dispose();
    this.material.dispose();
  }
}

const cA = new THREE.Color();
const cB = new THREE.Color();
const tmpDir = new THREE.Vector3();

/** Emit a preset burst into a pool. Shared by Particles and ViewModel. */
export function emitInto(pool: ParticlePool, preset: ParticlePreset, pos: THREEVec, count: number, opt?: EmitOptions): void {
  const d = P[preset];
  const scale = opt?.scale ?? 1;
  const spd = opt?.speed ?? 1;
  cA.setHex(opt?.color ?? d.color[0]);
  cB.setHex(d.color[1]);
  if (opt?.color !== undefined) cB.lerp(cA, 0.5);
  const dx = opt?.dir?.x ?? d.dir[0], dy = opt?.dir?.y ?? d.dir[1], dz = opt?.dir?.z ?? d.dir[2];
  for (let n = 0; n < count; n++) {
    // random unit vector
    const u = Math.random() * 2 - 1;
    const th = Math.random() * Math.PI * 2;
    const r = Math.sqrt(1 - u * u);
    tmpDir.set(r * Math.cos(th), u, r * Math.sin(th));
    tmpDir.multiplyScalar(d.spread);
    tmpDir.x += dx; tmpDir.y += dy; tmpDir.z += dz;
    if (tmpDir.lengthSq() < 1e-6) tmpDir.set(0, 1, 0);
    tmpDir.normalize();
    const speed = (d.speed[0] + Math.random() * (d.speed[1] - d.speed[0])) * spd * Math.sqrt(scale);
    const j = d.jitter * scale;
    const life = d.life[0] + Math.random() * (d.life[1] - d.life[0]);
    const s0 = (d.size[0] + Math.random() * (d.size[1] - d.size[0])) * scale;
    const v = 0.85 + Math.random() * 0.3; // colour variation
    pool.spawn(
      pos.x + (Math.random() - 0.5) * j, pos.y + (Math.random() - 0.5) * j * 0.5, pos.z + (Math.random() - 0.5) * j,
      tmpDir.x * speed, tmpDir.y * speed, tmpDir.z * speed,
      life, s0, s0 * d.grow,
      Math.min(1, cA.r * v), Math.min(1, cA.g * v), Math.min(1, cA.b * v), d.alpha,
      cB.r, cB.g, cB.b,
      d.gravity * (preset.startsWith('beacon') ? Math.sqrt(scale) : 1), d.drag, d.shape, d.wind ?? 0,
    );
  }
}

export interface Emitter {
  preset: ParticlePreset;
  /** Live position (mutate to move the emitter). */
  position: THREE.Vector3;
  /** Particles per second. */
  rate: number;
  options?: EmitOptions;
  /** Keeps emitting even when far from the player (e.g. the beacon). */
  always?: boolean;
  active: boolean;
  acc: number;
}

export class Particles implements System {
  readonly name = 'particles';
  private ctx!: GameContext;
  private add!: ParticlePool;
  private alpha!: ParticlePool;
  private emitters: Emitter[] = [];
  private readonly size = new THREE.Vector2();
  private lastBurst = { material: '', t: -1, x: 0, y: 0, z: 0 };

  init(ctx: GameContext): void {
    this.ctx = ctx;
    const q = ctx.quality.level;
    const mult = q === 'low' ? 0.5 : q === 'medium' ? 0.75 : 1;
    this.add = new ParticlePool(Math.round(6000 * mult), true);
    this.alpha = new ParticlePool(Math.round(5000 * mult), false);
    ctx.scene.add(this.add.points, this.alpha.points);

    const ev = ctx.events;
    // A swing emits 'player:hit' and then the target's 'harvest:hit'; burst once.
    let lastPlayerHit = -1e9;
    ev.on('harvest:hit', ({ kind, position, material }) => {
      if (performance.now() - lastPlayerHit < 120) return;
      this.burstFor(material, kind, position);
    });
    ev.on('player:hit', ({ kind, position, material }) => {
      lastPlayerHit = performance.now();
      this.burstFor(material, kind, position);
    });
    ev.on('harvest:done', ({ kind, position }) => {
      const k = kind.toLowerCase();
      if (/tree|palm|log|wood/.test(k)) { this.emit('woodChips', position, 24, { scale: 1.3 }); this.emit('leaves', { x: position.x, y: position.y + 3, z: position.z }, 30, { scale: 1.4 }); }
      else if (/rock|stone|boulder/.test(k)) this.emit('dust', position, 18, { scale: 2 });
      else this.emit('leaves', position, 14);
    });
    ev.on('player:enterWater', ({ position }) => this.emit('splash', position, 26, { scale: 1.2 }));
    ev.on('player:exitWater', ({ position }) => this.emit('splash', position, 8));
    ev.on('player:footstep', ({ surface, position, sprint }) => {
      if (surface === 'water') this.emit('splash', position, sprint ? 7 : 4, { scale: 0.7, speed: 0.6 });
      else if (sprint && (surface === 'sand' || surface === 'dirt')) this.emit('dust', position, 2, { scale: 0.5 });
    });
    ev.on('player:land', ({ position, surface, velocity }) => {
      if (velocity < 7) return;
      this.emit(surface === 'water' ? 'splash' : 'dust', position, 10, { scale: 0.9 });
    });
    ev.on('creature:died', ({ position }) => this.emit('blood', position, 18, { scale: 1.3 }));
    ev.on('player:damaged', ({ source }) => {
      if (source === 'fall' || source === 'drown' || source === 'starvation' || source === 'dehydration' || source === 'exhaustion') return;
      const p = this.ctx.state.player.position;
      // A little puff low in view so hits feel physical.
      this.emit('blood', { x: p.x, y: p.y - 0.6, z: p.z }, 6, { scale: 0.6 });
    });
  }

  private burstFor(material: string, kind: string, position: THREEVec): void {
    // Dedupe: land's Target and Interaction may both report the same hit.
    const t = this.add.time;
    const lb = this.lastBurst;
    if (lb.material === material && t - lb.t < 0.06 && Math.abs(lb.x - position.x) + Math.abs(lb.y - position.y) + Math.abs(lb.z - position.z) < 0.8) return;
    Object.assign(lb, { material, t, x: position.x, y: position.y, z: position.z });
    const k = kind.toLowerCase();
    switch (material) {
      case 'wood':
        this.emit('woodChips', position, 12);
        if (/tree|palm|jungle|bush/.test(k)) this.emit('leaves', { x: position.x, y: position.y + 2.5, z: position.z }, 6, { scale: 1.2 });
        break;
      case 'stone':
        this.emit('sparks', position, 10);
        this.emit('dust', position, 6);
        break;
      case 'plant':
        this.emit('leaves', position, 10);
        break;
      case 'flesh':
        this.emit('blood', position, 12);
        break;
      case 'metal':
        this.emit('sparks', position, 16, { speed: 1.3 });
        break;
      default:
        this.emit('dust', position, 5, { scale: 0.6 });
    }
  }

  /** Spawn `count` particles of a preset at a world position. */
  emit(preset: ParticlePreset, position: THREEVec, count = 8, options?: EmitOptions): void {
    const pool = P[preset].blend === 'add' ? this.add : this.alpha;
    emitInto(pool, preset, position, count, options);
  }

  /** Continuous emitter (campfires, torches, beacon). Call `remove` to stop it. */
  addEmitter(preset: ParticlePreset, position: THREEVec, rate: number, options?: EmitOptions, always = false): Emitter {
    const e: Emitter = {
      preset, position: new THREE.Vector3(position.x, position.y, position.z), rate, options, always, active: true, acc: Math.random(),
    };
    this.emitters.push(e);
    return e;
  }

  removeEmitter(e: Emitter): void {
    e.active = false;
    const i = this.emitters.indexOf(e);
    if (i >= 0) this.emitters.splice(i, 1);
  }

  update(dt: number, elapsed: number): void {
    const { state, renderer, camera } = this.ctx;
    this.add.setTime(elapsed);
    this.alpha.setTime(elapsed);
    if (!state.paused) {
      const pp = state.player.position;
      for (const e of this.emitters) {
        if (!e.active) continue;
        if (!e.always) {
          const dx = e.position.x - pp.x, dz = e.position.z - pp.z;
          if (dx * dx + dz * dz > 150 * 150) continue;
        }
        e.acc += e.rate * dt;
        const n = Math.floor(e.acc);
        if (n > 0) {
          e.acc -= n;
          this.emit(e.preset, e.position, n, e.options);
        }
      }
    }
    this.add.flush();
    this.alpha.flush();

    renderer.getDrawingBufferSize(this.size);
    const scale = this.size.y / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2));
    const w = state.weather.wind;
    this.add.material.uniforms.uScale.value = scale;
    this.alpha.material.uniforms.uScale.value = scale;
    (this.add.material.uniforms.uWind.value as THREE.Vector2).set(w.x, w.y);
    (this.alpha.material.uniforms.uWind.value as THREE.Vector2).set(w.x, w.y);
    // Alpha particles (smoke, chips) shouldn't glow at night.
    this.alpha.material.uniforms.uLight.value = 0.22 + 0.78 * state.time.daylight;
  }

  dispose(): void {
    this.add.dispose();
    this.alpha.dispose();
  }
}
