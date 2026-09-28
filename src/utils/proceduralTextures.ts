import * as THREE from 'three';
import { mulberry32 } from './noise';

/**
 * Tileable procedural textures generated on the CPU at startup (no asset downloads).
 * Each texture is cached, so every system that asks for one shares the same GPU texture.
 */

const cache = new Map<string, THREE.Texture>();

/** Periodic value-noise lattice so the result tiles seamlessly. */
class PeriodicNoise {
  private readonly values: Float32Array;
  constructor(private readonly period: number, seed: number) {
    const rand = mulberry32(seed);
    this.values = new Float32Array(period * period);
    for (let i = 0; i < this.values.length; i++) this.values[i] = rand();
  }

  /** Smooth value noise in [0,1] at lattice coords (x, y), wrapping every `period`. */
  sample(x: number, y: number): number {
    const p = this.period;
    const xi = Math.floor(x), yi = Math.floor(y);
    const tx = x - xi, ty = y - yi;
    const x0 = ((xi % p) + p) % p, y0 = ((yi % p) + p) % p;
    const x1 = (x0 + 1) % p, y1 = (y0 + 1) % p;
    const v = this.values;
    const sx = tx * tx * tx * (tx * (tx * 6 - 15) + 10);
    const sy = ty * ty * ty * (ty * (ty * 6 - 15) + 10);
    const a = v[y0 * p + x0] + (v[y0 * p + x1] - v[y0 * p + x0]) * sx;
    const b = v[y1 * p + x0] + (v[y1 * p + x1] - v[y1 * p + x0]) * sx;
    return a + (b - a) * sy;
  }
}

/** Tileable fBm in [0,1]: octave o uses a lattice of base * 2^o cells over the texture. */
function tileableFbm(size: number, baseCells: number, octaves: number, seed: number, gain = 0.5): Float32Array {
  const out = new Float32Array(size * size);
  const layers: PeriodicNoise[] = [];
  for (let o = 0; o < octaves; o++) layers.push(new PeriodicNoise(baseCells << o, seed + o * 101));
  let norm = 0;
  for (let o = 0, a = 1; o < octaves; o++, a *= gain) norm += a;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let sum = 0, amp = 1;
      for (let o = 0; o < octaves; o++) {
        const cells = baseCells << o;
        sum += amp * layers[o].sample((x / size) * cells, (y / size) * cells);
        amp *= gain;
      }
      out[y * size + x] = sum / norm;
    }
  }
  return out;
}

/** Tileable Worley F1/F2 on a jittered grid. Returns [F1, F2] per texel in cell units. */
function tileableWorley(size: number, cells: number, seed: number): { f1: Float32Array; f2: Float32Array } {
  const rand = mulberry32(seed);
  const pts = new Float32Array(cells * cells * 2);
  for (let i = 0; i < cells * cells; i++) {
    pts[i * 2] = rand();
    pts[i * 2 + 1] = rand();
  }
  const f1 = new Float32Array(size * size);
  const f2 = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const px = (x / size) * cells, py = (y / size) * cells;
      const cx = Math.floor(px), cy = Math.floor(py);
      let d1 = 9, d2 = 9;
      for (let j = -1; j <= 1; j++) {
        for (let i = -1; i <= 1; i++) {
          const gx = cx + i, gy = cy + j;
          const wx = ((gx % cells) + cells) % cells, wy = ((gy % cells) + cells) % cells;
          const k = (wy * cells + wx) * 2;
          const dx = gx + pts[k] - px, dy = gy + pts[k + 1] - py;
          const d = Math.sqrt(dx * dx + dy * dy);
          if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) d2 = d;
        }
      }
      f1[y * size + x] = d1;
      f2[y * size + x] = d2;
    }
  }
  return { f1, f2 };
}

function finish(tex: THREE.DataTexture, linear = true): THREE.DataTexture {
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.colorSpace = linear ? THREE.NoColorSpace : THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/**
 * RGBA8 tileable noise:
 *  R: low-frequency fBm (clouds, large variation)
 *  G: higher-frequency fBm (detail, foam breakup)
 *  B: Worley cells (1 - F1, puffy shapes)
 *  A: Worley edges (F2 - F1, streaks/cracks)
 */
export function noiseTexture(): THREE.DataTexture {
  const key = 'noise';
  if (cache.has(key)) return cache.get(key) as THREE.DataTexture;
  const size = 256;
  const r = tileableFbm(size, 4, 6, 11);
  const g = tileableFbm(size, 16, 4, 23);
  const w = tileableWorley(size, 8, 37);
  const data = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    data[i * 4] = Math.round(r[i] * 255);
    data[i * 4 + 1] = Math.round(g[i] * 255);
    data[i * 4 + 2] = Math.round(Math.max(0, Math.min(1, 1 - w.f1[i])) * 255);
    data[i * 4 + 3] = Math.round(Math.max(0, Math.min(1, w.f2[i] - w.f1[i])) * 255);
  }
  const tex = finish(new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType));
  tex.name = 'proc.noise';
  cache.set(key, tex);
  return tex;
}

/** Tileable fBm of Worley F1 (inverted, so cells are bright puffs), octave o uses cells * 2^o. */
function tileableWorleyFbm(size: number, cells: number, octaves: number, seed: number): Float32Array {
  const out = new Float32Array(size * size);
  let amp = 1, norm = 0;
  for (let o = 0; o < octaves; o++, amp *= 0.5) {
    const { f1 } = tileableWorley(size, cells << o, seed + o * 57);
    for (let i = 0; i < out.length; i++) out[i] += amp * Math.max(0, 1 - f1[i]);
    norm += amp;
  }
  for (let i = 0; i < out.length; i++) out[i] /= norm;
  return out;
}

/** Stretch values in place so the 1st..99th percentile maps to 0..1. */
function normalizeRange(a: Float32Array): void {
  const sorted = Float32Array.from(a).sort();
  const lo = sorted[Math.floor(a.length * 0.01)], hi = sorted[Math.floor(a.length * 0.99)];
  const k = 1 / Math.max(hi - lo, 1e-6);
  for (let i = 0; i < a.length; i++) a[i] = (a[i] - lo) * k;
}

const remap = (v: number, a: number, b: number, c: number, d: number) => c + ((v - a) / (b - a)) * (d - c);

/**
 * RGBA8 tileable cloud noise (after Schneider's Perlin-Worley):
 *  R: Perlin-Worley base shape (billowy fBm; low values are gaps)
 *  G: Worley fBm detail used to erode edges into cauliflower puffs
 *  B: very low-frequency fBm for cloud-cover variation (a "weather map")
 *  A: medium fBm with no cellular structure, used (stretched) for cirrus
 */
export function cloudNoiseTexture(): THREE.DataTexture {
  const key = 'cloudNoise';
  if (cache.has(key)) return cache.get(key) as THREE.DataTexture;
  const size = 256;
  const perlin = tileableFbm(size, 4, 6, 501, 0.55);
  const worleyBase = tileableWorleyFbm(size, 4, 3, 503);
  const detail = tileableWorleyFbm(size, 8, 3, 509);
  const cover = tileableFbm(size, 2, 3, 521);
  const cirrus = tileableFbm(size, 8, 5, 523, 0.6);
  const pw = new Float32Array(size * size);
  // Perlin-Worley: dilate the fBm with the Worley puffs so shapes are rounded, not smeared.
  for (let i = 0; i < pw.length; i++) pw[i] = remap(perlin[i], worleyBase[i] - 1, 1, 0, 1);
  for (const ch of [pw, detail, cover, cirrus]) normalizeRange(ch);
  const data = new Uint8Array(size * size * 4);
  const to8 = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 255);
  for (let i = 0; i < size * size; i++) {
    data[i * 4] = to8(pw[i]);
    data[i * 4 + 1] = to8(detail[i]);
    data[i * 4 + 2] = to8(cover[i]);
    data[i * 4 + 3] = to8(cirrus[i]);
  }
  const tex = finish(new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType));
  tex.name = 'proc.cloudNoise';
  cache.set(key, tex);
  return tex;
}

/** Tileable water normal map (RG = normal.xz * 0.5 + 0.5, B = normal.y, A = height). */
export function waterNormalTexture(): THREE.DataTexture {
  const key = 'waterNormal';
  if (cache.has(key)) return cache.get(key) as THREE.DataTexture;
  const size = 256;
  const h1 = tileableFbm(size, 8, 5, 311, 0.55);
  const w = tileableWorley(size, 12, 313);
  const h = new Float32Array(size * size);
  for (let i = 0; i < h.length; i++) h[i] = h1[i] * 0.75 + (1 - Math.min(1, w.f1[i])) * 0.25;
  const data = new Uint8Array(size * size * 4);
  const strength = 6;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const xl = (x - 1 + size) % size, xr = (x + 1) % size;
      const yd = (y - 1 + size) % size, yu = (y + 1) % size;
      const dx = (h[y * size + xr] - h[y * size + xl]) * strength;
      const dz = (h[yu * size + x] - h[yd * size + x]) * strength;
      const len = Math.hypot(dx, 1, dz);
      const i = (y * size + x) * 4;
      data[i] = Math.round((-dx / len * 0.5 + 0.5) * 255);
      data[i + 1] = Math.round((-dz / len * 0.5 + 0.5) * 255);
      data[i + 2] = Math.round((1 / len) * 255);
      data[i + 3] = Math.round(h[y * size + x] * 255);
    }
  }
  const tex = finish(new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType));
  tex.name = 'proc.waterNormal';
  cache.set(key, tex);
  return tex;
}

/**
 * Tileable caustics pattern (single channel in R, replicated to G/B for convenience).
 * Bright thin network of lines like light focused by a wavy surface.
 */
export function causticsTexture(): THREE.DataTexture {
  const key = 'caustics';
  if (cache.has(key)) return cache.get(key) as THREE.DataTexture;
  const size = 256;
  const a = tileableWorley(size, 6, 911);
  const b = tileableWorley(size, 9, 917);
  const warp = tileableFbm(size, 4, 3, 919);
  const data = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    const ea = Math.max(0, 1 - (a.f2[i] - a.f1[i]) * 3.2);
    const eb = Math.max(0, 1 - (b.f2[i] - b.f1[i]) * 3.6);
    let v = Math.pow(ea, 3.5) * 0.75 + Math.pow(eb, 4) * 0.45;
    v *= 0.75 + warp[i] * 0.5;
    const c = Math.round(Math.min(1, v) * 255);
    data[i * 4] = c;
    data[i * 4 + 1] = c;
    data[i * 4 + 2] = c;
    data[i * 4 + 3] = 255;
  }
  const tex = finish(new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType));
  tex.name = 'proc.caustics';
  cache.set(key, tex);
  return tex;
}

/** Soft radial sprite for particles (mist, spray, rain splashes). */
export function softSpriteTexture(): THREE.DataTexture {
  const key = 'softSprite';
  if (cache.has(key)) return cache.get(key) as THREE.DataTexture;
  const size = 64;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (x + 0.5) / size * 2 - 1, dy = (y + 0.5) / size * 2 - 1;
      const d = Math.min(1, Math.hypot(dx, dy));
      const a = Math.pow(1 - d, 2) * (1 - d * d);
      const i = (y * size + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = 255;
      data[i + 3] = Math.round(a * 255);
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  tex.name = 'proc.softSprite';
  cache.set(key, tex);
  return tex;
}
