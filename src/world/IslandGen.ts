import { Simplex2, clamp, lerp, smoothstep } from '../utils/noise';
import type { SurfaceType } from './types';

/**
 * Procedural island of Kaelu.
 *
 * The analytic `sample()` function is evaluated once into a regular grid; the
 * render mesh, the Rapier heightfield collider and `heightAt()` all read from
 * that same grid so what you see is exactly what you stand on.
 */

export const WORLD_HALF = 512;          // terrain spans [-512, 512] on x and z
export const GRID_CELLS = 512;          // 2 m cells
export const CELL = (WORLD_HALF * 2) / GRID_CELLS;
export const SEA_LEVEL = 0;
export const ISLAND_RADIUS = 300;

export interface Landmark { x: number; z: number; y?: number }

/** Fixed layout for readable, hand-feeling geography. */
export const LANDMARK_XZ = {
  volcano: { x: 0, z: -70 },
  beacon: { x: 0, z: -48 },        // pad on the south rim of the crater
  lagoon: { x: 168, z: -18 },      // freshwater pool below the cliff
  waterfallTop: { x: 138, z: -24 },
  ruins: { x: -150, z: 40 },
  temple: { x: 105, z: -175 },
  lighthouse: { x: -335, z: -310 }, // separate islet, reach by raft
  shipwreck: { x: -95, z: 0 },     // placed on the SW shore at runtime
  spawn: { x: 0, z: 0 },           // placed on the S shore at runtime
} as const;

export const LAGOON_WATER_LEVEL = 5.5;
export const LAGOON_RADIUS = 26;

interface Pad { x: number; z: number; r: number; falloff: number; h: number | null; strength?: number }

export class IslandGen {
  readonly noise: Simplex2;
  readonly warp: Simplex2;
  readonly detail: Simplex2;
  readonly heights: Float32Array;
  readonly size = GRID_CELLS + 1;
  private pads: Pad[] = [];

  constructor(seed = 20260928) {
    this.noise = new Simplex2(seed);
    this.warp = new Simplex2(seed + 17);
    this.detail = new Simplex2(seed + 91);
    // Flat pads for landmarks (height null = keep natural height at centre).
    this.pads.push(
      { ...LANDMARK_XZ.ruins, r: 34, falloff: 30, h: null, strength: 0.85 },
      { ...LANDMARK_XZ.temple, r: 26, falloff: 26, h: null, strength: 0.9 },
      { ...LANDMARK_XZ.beacon, r: 7, falloff: 10, h: null, strength: 1 },
    );
    this.heights = new Float32Array(this.size * this.size);
    // Resolve pad heights from the un-padded field.
    for (const p of this.pads) if (p.h === null) p.h = this.raw(p.x, p.z);
    for (let j = 0; j < this.size; j++) {
      for (let i = 0; i < this.size; i++) {
        const x = -WORLD_HALF + i * CELL;
        const z = -WORLD_HALF + j * CELL;
        this.heights[j * this.size + i] = this.sample(x, z);
      }
    }
  }

  /** Island distance field: <1 is land, >1 is sea. */
  islandD(x: number, z: number): number {
    const wx = this.warp.fbm(x * 0.0035, z * 0.0035, 4);
    const wz = this.warp.fbm(x * 0.0035 + 31.7, z * 0.0035 - 12.1, 4);
    const px = x + wx * 60;
    const pz = z + wz * 60;
    // Slightly elongated north-south.
    const r = Math.hypot(px * 1.05, pz * 0.92);
    return r / ISLAND_RADIUS + this.noise.fbm(x * 0.006, z * 0.006, 3) * 0.12;
  }

  private islet(x: number, z: number): number {
    const lx = x - LANDMARK_XZ.lighthouse.x;
    const lz = z - LANDMARK_XZ.lighthouse.z;
    const r = Math.hypot(lx, lz) + this.detail.noise(x * 0.05, z * 0.05) * 5;
    // Seabed rises to a beach ring, then a rocky knoll for the lighthouse.
    return lerp(-40, -1.5, smoothstep(85, 40, r)) + smoothstep(40, 20, r) * 4.5 + smoothstep(24, 8, r) * 12;
  }

  /** Height before landmark pads are applied. */
  private raw(x: number, z: number): number {
    const d = this.islandD(x, z);
    const s = 1 - d; // >0 inland

    // Continental shelf → beach profile.
    const shelf = smoothstep(-0.3, 0.0, s);
    let h = lerp(-42, -1.8, shelf) + smoothstep(-0.005, 0.07, s) * 3.2;
    h += this.detail.fbm(x * 0.02, z * 0.02, 3) * 0.6 * shelf;

    // Rolling jungle hills.
    const inland = clamp(s / 0.45, 0, 1);
    const hills = this.noise.fbm(x * 0.0055 + 7, z * 0.0055 - 3, 5) * 0.5 + 0.5;
    h += hills * 16 * smoothstep(0.08, 0.5, inland);

    // Ridges spreading from the volcano.
    const ridge = this.noise.ridged(x * 0.0042, z * 0.0042, 5);
    h += ridge * 26 * smoothstep(0.3, 0.95, inland);

    // Volcano cone with a crater.
    const vx = x - LANDMARK_XZ.volcano.x;
    const vz = z - LANDMARK_XZ.volcano.z;
    const vr = Math.hypot(vx, vz);
    const angle = Math.atan2(vz, vx);
    const gully = this.detail.ridged(Math.cos(angle) * 3 + vr * 0.01, Math.sin(angle) * 3, 3);
    const cone = 92 * Math.exp(-Math.pow(vr / 135, 1.55));
    h += cone * (0.92 + gully * 0.16);
    const crater = smoothstep(26, 8, vr);
    h -= crater * 22;

    // Cliff plateau behind the lagoon for the waterfall.
    const wx = x - LANDMARK_XZ.waterfallTop.x;
    const wz = z - LANDMARK_XZ.waterfallTop.z;
    const plateau = smoothstep(55, 30, Math.hypot(wx * 0.8, wz));
    h = lerp(h, Math.max(h, 24 + hills * 4), plateau * smoothstep(0, 18, LANDMARK_XZ.lagoon.x - x + 10));

    // Lagoon basin (below cliff).
    const lx = x - LANDMARK_XZ.lagoon.x;
    const lz = z - LANDMARK_XZ.lagoon.z;
    const lr = Math.hypot(lx, lz);
    const rim = LAGOON_WATER_LEVEL + 1.2;
    const around = smoothstep(LAGOON_RADIUS + 22, LAGOON_RADIUS + 6, lr);
    h = lerp(h, Math.min(h, rim + 1.5) + 0, around * 0.85 * smoothstep(LANDMARK_XZ.lagoon.x - 26, LANDMARK_XZ.lagoon.x - 10, x));
    const bowl = smoothstep(LAGOON_RADIUS + 2, LAGOON_RADIUS - 10, lr);
    h = lerp(h, LAGOON_WATER_LEVEL - 4.5, bowl);

    // Lighthouse islet.
    h = Math.max(h, this.islet(x, z));

    // Small-scale surface detail.
    h += this.detail.fbm(x * 0.08, z * 0.08, 2) * 0.35 * smoothstep(-0.02, 0.1, s);
    return h;
  }

  sample(x: number, z: number): number {
    let h = this.raw(x, z);
    for (const p of this.pads) {
      const r = Math.hypot(x - p.x, z - p.z);
      const t = smoothstep(p.r + p.falloff, p.r, r) * (p.strength ?? 1);
      h = lerp(h, p.h!, t);
    }
    return h;
  }

  /** Bilinear lookup in the baked grid (matches the physics heightfield). */
  heightAt(x: number, z: number): number {
    const fx = clamp((x + WORLD_HALF) / CELL, 0, GRID_CELLS - 1e-4);
    const fz = clamp((z + WORLD_HALF) / CELL, 0, GRID_CELLS - 1e-4);
    const i = Math.floor(fx);
    const j = Math.floor(fz);
    const tx = fx - i;
    const tz = fz - j;
    const n = this.size;
    const h00 = this.heights[j * n + i];
    const h10 = this.heights[j * n + i + 1];
    const h01 = this.heights[(j + 1) * n + i];
    const h11 = this.heights[(j + 1) * n + i + 1];
    // Match the triangle split used by the mesh/heightfield (diagonal from 00 to 11).
    if (tx >= tz) return h00 + (h10 - h00) * tx + (h11 - h10) * tz;
    return h00 + (h11 - h01) * tx + (h01 - h00) * tz;
  }

  normalAt(x: number, z: number): [number, number, number] {
    const e = CELL * 0.5;
    const hx = this.heightAt(x + e, z) - this.heightAt(x - e, z);
    const hz = this.heightAt(x, z + e) - this.heightAt(x, z - e);
    const nx = -hx, ny = 2 * e, nz = -hz;
    const l = Math.hypot(nx, ny, nz);
    return [nx / l, ny / l, nz / l];
  }

  surfaceAt(x: number, z: number): SurfaceType {
    const h = this.heightAt(x, z);
    if (h < SEA_LEVEL - 0.1) return 'water';
    const lr = Math.hypot(x - LANDMARK_XZ.lagoon.x, z - LANDMARK_XZ.lagoon.z);
    if (lr < LAGOON_RADIUS - 1 && h < LAGOON_WATER_LEVEL) return 'water';
    const ny = this.normalAt(x, z)[1];
    if (ny < 0.78) return 'rock';
    if (h < 0.9) return 'wetsand';
    if (h < 2.6 + this.detail.noise(x * 0.05, z * 0.05) * 0.8) return 'sand';
    const vr = Math.hypot(x - LANDMARK_XZ.volcano.x, z - LANDMARK_XZ.volcano.z);
    if (vr < 70 || h > 60) return 'rock';
    for (const p of this.pads) if (Math.hypot(x - p.x, z - p.z) < p.r * 0.8) return 'dirt';
    return 'grass';
  }

  /** Walk from the island centre along an angle until reaching a beach at `targetH`. */
  findShore(angle: number, targetH = 1.0): { x: number; z: number; y: number } {
    const dx = Math.cos(angle);
    const dz = Math.sin(angle);
    let last = { x: 0, z: 0, y: this.heightAt(0, 0) };
    for (let r = 120; r < WORLD_HALF - 10; r += 1) {
      const x = dx * r, z = dz * r;
      const y = this.heightAt(x, z);
      if (y < targetH) return last;
      last = { x, z, y };
    }
    return last;
  }
}
