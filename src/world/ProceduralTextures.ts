import * as THREE from 'three';
import { mulberry32 } from '../utils/noise';

/**
 * Tileable procedural noise shared by the terrain, grass and rock shaders.
 *
 *   R: fractal value noise (5 octaves)
 *   G: Worley F1 (distance to nearest feature point, 0 at the point)
 *   B: random id of the nearest cell (for per-pebble / per-leaf tints)
 *   A: Worley F2 − F1 (0 on cell borders → cracks, grout, leaf edges)
 *
 * Generated once on first use (≈100 ms) and cached.
 */
const SIZE = 512;
let cached: THREE.DataTexture | null = null;

function smooth(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function valueLattice(period: number, rand: () => number): Float32Array {
  const l = new Float32Array(period * period);
  for (let i = 0; i < l.length; i++) l[i] = rand();
  return l;
}

export function noiseTexture(): THREE.DataTexture {
  if (cached) return cached;
  const rand = mulberry32(0x7ea11);
  const data = new Uint8Array(SIZE * SIZE * 4);

  // ── R: periodic fractal value noise ──
  const fbm = new Float32Array(SIZE * SIZE);
  let amp = 1;
  for (let o = 0, period = 8; o < 5; o++, period *= 2, amp *= 0.5) {
    const lat = valueLattice(period, rand);
    const scale = period / SIZE;
    for (let y = 0; y < SIZE; y++) {
      const fy = y * scale;
      const iy = Math.floor(fy);
      const ty = smooth(fy - iy);
      const y0 = (iy % period) * period, y1 = ((iy + 1) % period) * period;
      for (let x = 0; x < SIZE; x++) {
        const fx = x * scale;
        const ix = Math.floor(fx);
        const tx = smooth(fx - ix);
        const x0 = ix % period, x1 = (ix + 1) % period;
        const a = lat[y0 + x0] + (lat[y0 + x1] - lat[y0 + x0]) * tx;
        const b = lat[y1 + x0] + (lat[y1 + x1] - lat[y1 + x0]) * tx;
        fbm[y * SIZE + x] += (a + (b - a) * ty) * amp;
      }
    }
  }
  let lo = Infinity, hi = -Infinity;
  for (const v of fbm) { lo = Math.min(lo, v); hi = Math.max(hi, v); }

  // ── G/B/A: periodic Worley ──
  const C = 16; // cells per side
  const cell = SIZE / C;
  const px = new Float32Array(C * C), py = new Float32Array(C * C), pid = new Float32Array(C * C);
  for (let i = 0; i < C * C; i++) {
    px[i] = rand(); py[i] = rand(); pid[i] = rand();
  }
  for (let y = 0; y < SIZE; y++) {
    const cy = Math.floor(y / cell);
    for (let x = 0; x < SIZE; x++) {
      const cx = Math.floor(x / cell);
      let f1 = 1e9, f2 = 1e9, id = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = cx + dx, ny = cy + dy;
          const wx = ((nx % C) + C) % C, wy = ((ny % C) + C) % C;
          const k = wy * C + wx;
          const fx = (nx + px[k]) * cell - x, fy = (ny + py[k]) * cell - y;
          const d = Math.sqrt(fx * fx + fy * fy);
          if (d < f1) { f2 = f1; f1 = d; id = pid[k]; } else if (d < f2) f2 = d;
        }
      }
      const o = (y * SIZE + x) * 4;
      data[o] = Math.round(((fbm[y * SIZE + x] - lo) / (hi - lo)) * 255);
      data[o + 1] = Math.min(255, Math.round((f1 / cell) * 255));
      data[o + 2] = Math.round(id * 255);
      data[o + 3] = Math.min(255, Math.round(((f2 - f1) / cell) * 2 * 255));
    }
  }

  const tex = new THREE.DataTexture(data, SIZE, SIZE, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  cached = tex;
  return tex;
}

/** GLSL helpers shared by procedural shaders (paste into a shader once). */
export const GLSL_COMMON = /* glsl */ `
vec2 tbRot(vec2 p, float a) { float c = cos(a), s = sin(a); return vec2(c * p.x - s * p.y, s * p.x + c * p.y); }
vec3 tbSrgb(vec3 c) { return pow(c, vec3(2.2)); }
float tbHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123); }
// Bump-map a normal from a scalar height using screen-space derivatives (Mikkelsen 2010).
vec3 tbPerturb(vec3 surfPos, vec3 surfNorm, float h, float strength, float face) {
  vec3 sx = dFdx(surfPos);
  vec3 sy = dFdy(surfPos);
  vec3 r1 = cross(sy, surfNorm);
  vec3 r2 = cross(surfNorm, sx);
  float det = dot(sx, r1) * face;
  vec2 dh = vec2(dFdx(h), dFdy(h)) * strength;
  vec3 grad = sign(det) * (dh.x * r1 + dh.y * r2);
  // Cap the tilt (~35°): razor-thin features (cracks, pebble rims) otherwise
  // produce huge per-pixel gradients that sparkle in the sun.
  float gl = length(grad), lim = 0.7 * abs(det);
  if (gl > lim) grad *= lim / gl;
  return normalize(abs(det) * surfNorm - grad);
}
`;
