import { Simplex2, clamp, lerp, smoothstep } from '../utils/noise';
import type { SurfaceType } from './types';

/**
 * Procedural island of Velmora.
 *
 * The analytic `sample()` function is evaluated once into a regular grid; the
 * render mesh, the Rapier heightfield collider and `heightAt()` all read from
 * that same grid so what you see is exactly what you stand on.
 *
 * Besides height, this class owns the *ground cover* model: `splatAt()` returns
 * the weights of the eight terrain layers at a point. TerrainMaterial bakes
 * those weights into textures, `surfaceAt()` returns the dominant one, and the
 * vegetation scatter reads `jungleAt()` / `clearingAt()`, so the drawn ground,
 * footstep sounds and plant placement all agree.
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

/** Volcano summit shape. The beacon pad sits on the inner lip of the south rim. */
export const VOLCANO = {
  rimRadius: 25,
  rimHeight: 106,
  floorRadius: 11,
  floorHeight: 80,
  /** Molten rock fills the crater floor up to this height. */
  lavaLevel: 81.2,
} as const;

/** Rocky alcove beside the waterfall (floor is a dry shelf above the lagoon). */
export const GROTTO = { x: 147, z: -39, floor: 7.0, halfX: 9, halfZ: 6 } as const;

/** Ground-cover layers, in bake order (two RGBA textures). */
export const SPLAT = {
  WETSAND: 0, SAND: 1, GRASS: 2, JUNGLE: 3,
  ROCK: 4, VOLCANIC: 5, PATH: 6, LAVA: 7,
} as const;
export const SPLAT_LAYERS = 8;
const SPLAT_SURFACE: SurfaceType[] = ['wetsand', 'sand', 'grass', 'dirt', 'rock', 'rock', 'dirt', 'rock'];

interface Pad { x: number; z: number; r: number; falloff: number; h: number | null; strength?: number }

interface Trail {
  name: string;
  /** Dense polyline (x, z pairs). */
  xs: Float32Array;
  zs: Float32Array;
  /** Arc length at each point. */
  s: Float32Array;
  halfWidth: number;
  /** Graded height profile for trails carved into the terrain. */
  profile: Float32Array | null;
}

/** Hand-placed control points; smoothed with Catmull-Rom and wobbled with noise. */
const TRAIL_DEFS: Array<{ name: string; pts: Array<[number, number]>; w: number }> = [
  // Starts a few metres inland of the spawn point, (-22, 279).
  { name: 'main', pts: [[-21, 271], [-19, 258], [-12, 232], [-4, 200], [2, 165], [5, 130]], w: 1.7 },
  { name: 'ruins', pts: [[5, 130], [-30, 117], [-70, 97], [-108, 73], [-133, 53], [-146, 43]], w: 1.4 },
  {
    name: 'volcano', w: 1.9,
    pts: [[5, 130], [16, 97], [28, 64], [44, 34], [62, 8], [62, -18], [44, -31], [22, -24], [8, -34], [0, -46]],
  },
  { name: 'lagoon', pts: [[28, 64], [70, 56], [110, 42], [138, 26], [158, 12]], w: 1.4 },
  {
    name: 'temple', w: 1.3,
    pts: [[158, 12], [182, 6], [201, -14], [199, -48], [186, -80], [166, -110], [142, -141], [121, -162], [108, -172]],
  },
];
const TRAIL_GRID = 16;                      // metres per acceleration cell
const TRAIL_GRID_N = (WORLD_HALF * 2) / TRAIL_GRID;
const TRAIL_REACH = 9;                      // max distance a trail influences

export class IslandGen {
  readonly noise: Simplex2;
  readonly warp: Simplex2;
  readonly detail: Simplex2;
  readonly heights: Float32Array;
  readonly size = GRID_CELLS + 1;
  /** Spawn beach and shipwreck positions (computed from the baked shore). */
  readonly spawn: { x: number; y: number; z: number };
  readonly wreck: { x: number; y: number; z: number };
  readonly trails: Trail[] = [];
  private pads: Pad[] = [];
  private carving = true;
  /** Per-cell list of (trail << 16 | segment) indices. */
  private trailGrid: Array<number[] | undefined> = new Array(TRAIL_GRID_N * TRAIL_GRID_N);
  private readonly nearest = { d: 1e9, trail: -1, s: 0, h: 0 };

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

    // 1) Trails are benched into the terrain along a graded profile of the un-carved field.
    this.carving = false;
    for (const def of TRAIL_DEFS) {
      this.addTrail(def.name, def.pts, def.w, true);
      this.indexTrails();
    }
    this.carving = true;

    // 2) Bake the grid.
    this.heights = new Float32Array(this.size * this.size);
    for (const p of this.pads) if (p.h === null) p.h = this.raw(p.x, p.z);
    for (let j = 0; j < this.size; j++) {
      for (let i = 0; i < this.size; i++) {
        const x = -WORLD_HALF + i * CELL;
        const z = -WORLD_HALF + j * CELL;
        this.heights[j * this.size + i] = this.sample(x, z);
      }
    }

    // 3) Shore anchors (same rule the scaffold used, so positions are stable).
    this.spawn = this.findShore(Math.PI * 0.5 + 0.08, 1.6);
    this.wreck = this.findShore(Math.PI * 0.5 + 0.55, 0.2);
  }

  // ───────────────────────────── trails ─────────────────────────────

  private addTrail(name: string, ctrl: Array<[number, number]>, halfWidth: number, carve: boolean): void {
    // Catmull-Rom through the control points, sampled every ~1.5 m.
    const xs: number[] = [];
    const zs: number[] = [];
    const P = (i: number) => ctrl[clamp(i, 0, ctrl.length - 1)];
    for (let i = 0; i < ctrl.length - 1; i++) {
      const p0 = P(i - 1), p1 = P(i), p2 = P(i + 1), p3 = P(i + 2);
      const len = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
      const steps = Math.max(2, Math.ceil(len / 1.5));
      for (let k = 0; k < steps; k++) {
        const t = k / steps, t2 = t * t, t3 = t2 * t;
        const cr = (a: number, b: number, c: number, d: number) =>
          0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
        xs.push(cr(p0[0], p1[0], p2[0], p3[0]));
        zs.push(cr(p0[1], p1[1], p2[1], p3[1]));
      }
    }
    const last = ctrl[ctrl.length - 1];
    xs.push(last[0]); zs.push(last[1]);
    const n = xs.length;
    // Arc length + gentle meander (perpendicular noise offset, pinned at the ends).
    const s = new Float32Array(n);
    for (let i = 1; i < n; i++) s[i] = s[i - 1] + Math.hypot(xs[i] - xs[i - 1], zs[i] - zs[i - 1]);
    const total = s[n - 1];
    const seed = this.trails.length * 13.7;
    const ox = new Float32Array(n), oz = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
      const tx = xs[b] - xs[a], tz = zs[b] - zs[a];
      const tl = Math.hypot(tx, tz) || 1;
      const pin = smoothstep(0, 12, s[i]) * smoothstep(total, total - 12, s[i]);
      const m = this.detail.noise(s[i] * 0.035, seed) * 2.2 * pin;
      ox[i] = xs[i] + (-tz / tl) * m;
      oz[i] = zs[i] + (tx / tl) * m;
    }
    for (let i = 1; i < n; i++) s[i] = s[i - 1] + Math.hypot(ox[i] - ox[i - 1], oz[i] - oz[i - 1]);

    let profile: Float32Array | null = null;
    if (carve) {
      // Natural heights along the route → smoothed → grade-limited both ways.
      const nat = new Float32Array(n);
      for (let i = 0; i < n; i++) nat[i] = this.raw(ox[i], oz[i]);
      profile = new Float32Array(n);
      const win = 10;
      for (let i = 0; i < n; i++) {
        let sum = 0, cnt = 0;
        for (let k = -win; k <= win; k++) {
          const j = clamp(i + k, 0, n - 1);
          sum += nat[j]; cnt++;
        }
        profile[i] = sum / cnt;
      }
      // Pin the ends: to a parent trail's profile at a junction, otherwise to natural ground.
      const pin = (i: number): number => {
        const j = this.nearestTrail(ox[i], oz[i], true);
        return j.trail >= 0 && j.d < 1 ? j.h : nat[i];
      };
      const h0 = pin(0), h1 = pin(n - 1);
      profile[0] = h0;
      profile[n - 1] = h1;
      const grade = 0.4; // ~22°
      for (let pass = 0; pass < 6; pass++) {
        for (let i = 1; i < n - 1; i++) {
          const ds = s[i] - s[i - 1];
          profile[i] = clamp(profile[i], profile[i - 1] - grade * ds, profile[i - 1] + grade * ds);
        }
        for (let i = n - 2; i >= 1; i--) {
          const ds = s[i + 1] - s[i];
          profile[i] = clamp(profile[i], profile[i + 1] - grade * ds, profile[i + 1] + grade * ds);
        }
      }
    }
    this.trails.push({ name, xs: ox, zs: oz, s, halfWidth, profile });
  }

  private indexTrails(): void {
    this.trailGrid.fill(undefined);
    this.trails.forEach((t, ti) => {
      for (let k = 0; k < t.xs.length - 1; k++) {
        const x0 = Math.min(t.xs[k], t.xs[k + 1]) - TRAIL_REACH, x1 = Math.max(t.xs[k], t.xs[k + 1]) + TRAIL_REACH;
        const z0 = Math.min(t.zs[k], t.zs[k + 1]) - TRAIL_REACH, z1 = Math.max(t.zs[k], t.zs[k + 1]) + TRAIL_REACH;
        const i0 = Math.floor((x0 + WORLD_HALF) / TRAIL_GRID), i1 = Math.floor((x1 + WORLD_HALF) / TRAIL_GRID);
        const j0 = Math.floor((z0 + WORLD_HALF) / TRAIL_GRID), j1 = Math.floor((z1 + WORLD_HALF) / TRAIL_GRID);
        for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
          if (i < 0 || j < 0 || i >= TRAIL_GRID_N || j >= TRAIL_GRID_N) continue;
          const c = j * TRAIL_GRID_N + i;
          (this.trailGrid[c] ??= []).push((ti << 16) | k);
        }
      }
    });
  }

  /** Nearest trail point (distance minus half-width, trail index, arc length, carved height). */
  private nearestTrail(x: number, z: number, carvedOnly: boolean): { d: number; trail: number; s: number; h: number } {
    const out = this.nearest;
    out.d = 1e9; out.trail = -1; out.s = 0; out.h = 0;
    const i = Math.floor((x + WORLD_HALF) / TRAIL_GRID), j = Math.floor((z + WORLD_HALF) / TRAIL_GRID);
    if (i < 0 || j < 0 || i >= TRAIL_GRID_N || j >= TRAIL_GRID_N) return out;
    const list = this.trailGrid[j * TRAIL_GRID_N + i];
    if (!list) return out;
    for (const code of list) {
      const t = this.trails[code >> 16];
      if (carvedOnly && !t.profile) continue;
      const k = code & 0xffff;
      const ax = t.xs[k], az = t.zs[k], bx = t.xs[k + 1], bz = t.zs[k + 1];
      const dx = bx - ax, dz = bz - az;
      const l2 = dx * dx + dz * dz || 1;
      const u = clamp(((x - ax) * dx + (z - az) * dz) / l2, 0, 1);
      const d = Math.hypot(x - (ax + dx * u), z - (az + dz * u)) - t.halfWidth;
      if (d < out.d) {
        out.d = d;
        out.trail = code >> 16;
        out.s = t.s[k] + (t.s[k + 1] - t.s[k]) * u;
        out.h = t.profile ? lerp(t.profile[k], t.profile[k + 1], u) : 0;
      }
    }
    return out;
  }

  /** 0..1 trail mask with a noisy, trodden edge. */
  pathAt(x: number, z: number): number {
    const d = this.trailDist(x, z);
    if (d > 1e8) return 0;
    const edge = this.detail.noise(x * 0.35, z * 0.35) * 0.45;
    return smoothstep(1.1, -0.3, d + edge);
  }

  private memoX = NaN;
  private memoZ = NaN;
  private memoD = 1e9;
  /** Distance to the nearest trail edge (1e9 if none); memoised for repeated queries at one point. */
  private trailDist(x: number, z: number): number {
    if (x === this.memoX && z === this.memoZ) return this.memoD;
    const n = this.nearestTrail(x, z, false);
    this.memoX = x;
    this.memoZ = z;
    this.memoD = n.trail < 0 ? 1e9 : n.d;
    return this.memoD;
  }

  // ───────────────────────────── height field ─────────────────────────────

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

  /**
   * Crater: outer cone up to a broad, walkable rim (a ~6 m wide band with a
   * gentle crown), then a steep inner wall down to the flat lava floor.
   */
  private summit(vx: number, vz: number, vr: number): number {
    const a = Math.atan2(vz, vx);
    const ca = Math.cos(a), sa = Math.sin(a);
    const rimR = VOLCANO.rimRadius + this.detail.noise(ca * 1.3 + 5, sa * 1.3) * 1.6;
    const rimH = VOLCANO.rimHeight + this.detail.noise(ca * 1.1 - 3, sa * 1.1 + 7) * 2.2
      + this.detail.noise(ca * 3.5, sa * 3.5) * 0.5;
    const inner = rimR - 4, outer = rimR + 2.5;
    if (vr >= outer) {
      const d = vr - outer;
      // Rounded shoulder (quadratic over the first 5 m), then ~30° easing to ~22°.
      const crest = d < 5 ? d * d / 10 : d - 2.5;
      return rimH - 0.6 * crest + 0.0024 * d * d;
    }
    if (vr >= inner) {
      // Rim walk: highest along the middle, dipping ~0.4 m toward both edges.
      const u = (vr - inner) / (outer - inner) * 2 - 1;
      return rimH - 0.4 * u * u;
    }
    const t = smoothstep(VOLCANO.floorRadius, inner, vr);
    const floor = VOLCANO.floorHeight + this.detail.fbm(vx * 0.12, vz * 0.12, 2) * 1.1;
    // Inner wall: steep and slightly concave, with a rounded lip.
    return lerp(floor, rimH - 0.4, Math.pow(t, 1.35));
  }

  /** Height before landmark pads are applied. */
  private raw(x: number, z: number): number {
    const d = this.islandD(x, z);
    const s = 1 - d; // >0 inland

    // Continental shelf → beach profile.
    const shelf = smoothstep(-0.3, 0.0, s);
    let h = lerp(-42, -1.8, shelf) + smoothstep(-0.005, 0.07, s) * 3.2;
    h += this.detail.fbm(x * 0.02, z * 0.02, 3) * 0.6 * shelf;

    const vx = x - LANDMARK_XZ.volcano.x;
    const vz = z - LANDMARK_XZ.volcano.z;
    const vr = Math.hypot(vx, vz);
    // Fade high-frequency ridging out towards the summit so the peak reads as one clean cone.
    const summitFade = smoothstep(40, 95, vr);

    // Rolling jungle hills.
    const inland = clamp(s / 0.45, 0, 1);
    const hills = this.noise.fbm(x * 0.0055 + 7, z * 0.0055 - 3, 5) * 0.5 + 0.5;
    h += hills * 16 * smoothstep(0.08, 0.5, inland);

    // Ridges spreading from the volcano.
    const ridge = this.noise.ridged(x * 0.0042, z * 0.0042, 4);
    h += ridge * 26 * smoothstep(0.3, 0.95, inland) * lerp(0.35, 1, summitFade);

    // Volcano cone with erosion gullies (gullies fade out near the top where their
    // angular coordinates would pinch into spikes).
    const angle = Math.atan2(vz, vx);
    const gully = this.detail.ridged(Math.cos(angle) * 3 + vr * 0.01, Math.sin(angle) * 3, 3);
    const cone = 92 * Math.exp(-Math.pow(vr / 135, 1.55));
    h += cone * (0.92 + gully * 0.16 * summitFade);
    // Replace the top with a sculpted crater.
    const sw = smoothstep(82, 46, vr);
    if (sw > 0) h = lerp(h, this.summit(vx, vz, vr), sw);

    // Cliff plateau behind the lagoon for the waterfall.
    const wx = x - LANDMARK_XZ.waterfallTop.x;
    const wz = z - LANDMARK_XZ.waterfallTop.z;
    const plateau = smoothstep(55, 30, Math.hypot(wx * 0.8, wz));
    h = lerp(h, Math.max(h, 24 + hills * 4), plateau * smoothstep(0, 18, LANDMARK_XZ.lagoon.x - x + 10));
    // Shallow stream channel feeding the waterfall lip.
    const ch = smoothstep(3.5, 1.2, Math.abs(z - LANDMARK_XZ.waterfallTop.z + Math.sin(x * 0.15) * 1.2))
      * smoothstep(112, 122, x) * smoothstep(149, 144, x);
    h -= ch * 1.3;

    // Lagoon: gentle shore all round except the west cliff, then a basin.
    const lx = x - LANDMARK_XZ.lagoon.x;
    const lz = z - LANDMARK_XZ.lagoon.z;
    const lr = Math.hypot(lx, lz);
    const shore = LAGOON_WATER_LEVEL + 2.2;
    const around = smoothstep(LAGOON_RADIUS + 26, LAGOON_RADIUS + 5, lr);
    h = lerp(h, Math.min(h, shore), around * smoothstep(LANDMARK_XZ.lagoon.x - 26, LANDMARK_XZ.lagoon.x - 12, x));
    const bowl = smoothstep(LAGOON_RADIUS + 3, LAGOON_RADIUS - 11, lr);
    h = lerp(h, LAGOON_WATER_LEVEL - 4.5, bowl);

    // Grotto: a dry rock shelf tucked against the cliff, south of the falls.
    const gx = Math.max(0, Math.abs(x - GROTTO.x) - GROTTO.halfX);
    const gz = Math.max(0, Math.abs(z - GROTTO.z) - GROTTO.halfZ);
    const gd = Math.hypot(gx, gz);
    const gw = smoothstep(4, 0, gd);
    if (gw > 0) {
      // Cut back into the cliff (x < centre) and fill up out of the water (x > centre).
      const floor = GROTTO.floor + this.detail.noise(x * 0.4, z * 0.4) * 0.12;
      h = lerp(h, floor, gw);
    }

    // Lighthouse islet.
    h = Math.max(h, this.islet(x, z));

    // Small-scale surface detail.
    h += this.detail.fbm(x * 0.08, z * 0.08, 2) * 0.35 * smoothstep(-0.02, 0.1, s) * (1 - gw);

    // Graded trail benches.
    if (this.carving) {
      const n = this.nearestTrail(x, z, true);
      if (n.trail >= 0 && n.d < 6) {
        const w = smoothstep(6, 0, n.d);
        h = lerp(h, n.h, w * w * (3 - 2 * w) * 0.98 + 0.02 * w);
      }
    }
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
    // Match the triangle split of the render mesh (PlaneGeometry) and the Rapier heightfield:
    // both cut each cell along the 01–10 diagonal.
    if (tx + tz <= 1) return h00 + (h10 - h00) * tx + (h01 - h00) * tz;
    return h11 + (h01 - h11) * (1 - tx) + (h10 - h11) * (1 - tz);
  }

  normalAt(x: number, z: number): [number, number, number] {
    const e = CELL * 0.5;
    const hx = this.heightAt(x + e, z) - this.heightAt(x - e, z);
    const hz = this.heightAt(x, z + e) - this.heightAt(x, z - e);
    const nx = -hx, ny = 2 * e, nz = -hz;
    const l = Math.hypot(nx, ny, nz);
    return [nx / l, ny / l, nz / l];
  }

  /** Upward component of the surface normal (1 = flat). Allocation-free. */
  normalY(x: number, z: number): number {
    const e = CELL * 0.5;
    const hx = this.heightAt(x + e, z) - this.heightAt(x - e, z);
    const hz = this.heightAt(x, z + e) - this.heightAt(x, z - e);
    return (2 * e) / Math.hypot(hx, 2 * e, hz);
  }

  /** Slope in degrees (0 = flat). */
  slopeAt(x: number, z: number): number {
    return (Math.acos(clamp(this.normalY(x, z), -1, 1)) * 180) / Math.PI;
  }

  // ───────────────────────────── ground cover ─────────────────────────────

  /** 0..1 how strongly a spot must stay free of plants/props (trails, landmark pads, spawn beach). */
  clearingAt(x: number, z: number): number {
    let c = 0;
    const td = this.trailDist(x, z);
    if (td < 1e8) c = smoothstep(2.2, 0.2, td);
    const discs = this.clearDiscs;
    for (let i = 0; i < discs.length; i += 4) {
      const d = Math.hypot(x - discs[i], z - discs[i + 1]);
      const r = discs[i + 2], f = discs[i + 3];
      if (d < r + f) c = Math.max(c, smoothstep(r + f, r, d));
    }
    return c;
  }

  /** x, z, radius, falloff for every spot that must stay clear. */
  private get clearDiscs(): number[] {
    return (this.discCache ??= [
      this.spawn.x, this.spawn.z, 14, 8,
      this.wreck.x, this.wreck.z, 20, 8,
      LANDMARK_XZ.ruins.x, LANDMARK_XZ.ruins.z, 30, 6,
      LANDMARK_XZ.temple.x, LANDMARK_XZ.temple.z, 26, 5,
      LANDMARK_XZ.beacon.x, LANDMARK_XZ.beacon.z, 12, 4,
      LANDMARK_XZ.lighthouse.x, LANDMARK_XZ.lighthouse.z, 12, 4,
      GROTTO.x, GROTTO.z, 11, 4,
    ]);
  }
  private discCache: number[] | null = null;

  /** 0..1 jungle density: 0 on beaches, dense in the humid lowlands, thinning up the volcano. */
  jungleAt(x: number, z: number): number {
    const h = this.heightAt(x, z);
    if (h < 2.5) return 0;
    const vr = Math.hypot(x - LANDMARK_XZ.volcano.x, z - LANDMARK_XZ.volcano.z);
    const inland = smoothstep(2.5, 11, h);
    const patch = this.warp.fbm(x * 0.009 + 11, z * 0.009 - 4, 3) * 0.5 + 0.5;
    const humid = smoothstep(0.34, 0.62, patch + 0.18 * smoothstep(10, 30, h));
    const high = smoothstep(125, 90, vr) * 0.85; // thins out up the volcano
    const j = inland * humid * (1 - high) * (1 - smoothstep(60, 85, h));
    return j * (1 - this.clearingAt(x, z));
  }

  /**
   * Weights of the eight ground layers at x,z (see SPLAT). Writes into `out`
   * (length ≥ 8) and returns it; the weights sum to 1.
   */
  splatAt(x: number, z: number, out: Float32Array): Float32Array {
    out.fill(0);
    const h = this.heightAt(x, z);
    const ny = this.normalY(x, z);
    const n1 = this.detail.noise(x * 0.05, z * 0.05);
    // Deep sea floor: sand with rocky outcrops.
    if (h < -6) {
      const rk = smoothstep(0.86, 0.7, ny + n1 * 0.05);
      out[SPLAT.WETSAND] = 1 - rk;
      out[SPLAT.ROCK] = rk;
      return out;
    }
    const vr = Math.hypot(x - LANDMARK_XZ.volcano.x, z - LANDMARK_XZ.volcano.z);
    const n2 = this.noise.noise(x * 0.021 + 3.1, z * 0.021 - 7.7);

    // Base: grass ↔ jungle floor.
    const j = smoothstep(0.42, 0.62, this.jungleAt(x, z));
    let grass = 1 - j;
    let jungle = j;
    // Volcanic ash replaces vegetation high on the cone.
    const vol = smoothstep(96, 60, vr + n2 * 14) * smoothstep(40, 62, h + n1 * 6);
    grass *= 1 - vol;
    jungle *= 1 - vol;
    let volcanic = vol;
    // Trails and landmark pads (trodden earth / paving dust).
    let path = this.pathAt(x, z);
    for (const p of this.pads) {
      const d = Math.hypot(x - p.x, z - p.z);
      const pr = p.r * 0.72 + n1 * p.r * 0.12;
      path = Math.max(path, smoothstep(pr + 2, pr - 2, d) * (0.75 + 0.25 * smoothstep(-0.2, 0.3, n2)));
    }
    // Trodden floors inside the grotto and the lighthouse (no grass indoors).
    {
      const gx = Math.max(0, Math.abs(x - GROTTO.x) - GROTTO.halfX), gz = Math.max(0, Math.abs(z - GROTTO.z) - GROTTO.halfZ);
      path = Math.max(path, smoothstep(2.5, 0.5, Math.hypot(gx, gz) + n1 * 0.8));
      const ld = Math.hypot(x - LANDMARK_XZ.lighthouse.x, z - LANDMARK_XZ.lighthouse.z);
      path = Math.max(path, smoothstep(6.5, 4.5, ld + n1 * 0.8));
    }
    grass *= 1 - path;
    jungle *= 1 - path;
    volcanic *= 1 - path;
    // Beach sand.
    const sandTop = 3.3 + n1 * 0.7;
    const beach = 1 - smoothstep(sandTop - 0.35, sandTop + 0.35, h);
    const wet = 1 - smoothstep(0.55, 1.1, h + n1 * 0.18);
    grass *= 1 - beach; jungle *= 1 - beach; volcanic *= 1 - beach; path *= 1 - beach;
    const wetsand = beach * wet;
    const sand = beach * (1 - wet);
    // Bare rock on steep slopes (dark basalt on the volcano).
    let rk = smoothstep(0.8, 0.72, ny + n1 * 0.025);
    // Keep the spawn beach soft: grass and sand instead of bare rock banks.
    if (this.spawn) rk *= smoothstep(22, 38, Math.hypot(x - this.spawn.x, z - this.spawn.z) + n1 * 4);
    const rockW = rk * (1 - vol * 0.85);
    const volRock = rk * vol * 0.85;
    const keep = 1 - rk;
    out[SPLAT.WETSAND] = wetsand * keep;
    out[SPLAT.SAND] = sand * keep;
    out[SPLAT.GRASS] = grass * keep;
    out[SPLAT.JUNGLE] = jungle * keep;
    out[SPLAT.ROCK] = rockW;
    out[SPLAT.VOLCANIC] = volcanic * keep + volRock;
    out[SPLAT.PATH] = path * keep;
    // Lava pool on the crater floor.
    if (vr < VOLCANO.rimRadius) {
      const lava = smoothstep(VOLCANO.lavaLevel + 0.35, VOLCANO.lavaLevel - 0.25, h);
      if (lava > 0) {
        for (let k = 0; k < 7; k++) out[k] *= 1 - lava;
        out[SPLAT.LAVA] = lava;
      }
    }
    let sum = 0;
    for (let k = 0; k < SPLAT_LAYERS; k++) sum += out[k];
    if (sum < 1e-5) { out[SPLAT.GRASS] = 1; return out; }
    for (let k = 0; k < SPLAT_LAYERS; k++) out[k] /= sum;
    return out;
  }

  private readonly splatTmp = new Float32Array(SPLAT_LAYERS);

  surfaceAt(x: number, z: number): SurfaceType {
    const h = this.heightAt(x, z);
    if (h < SEA_LEVEL - 0.1) return 'water';
    const lr = Math.hypot(x - LANDMARK_XZ.lagoon.x, z - LANDMARK_XZ.lagoon.z);
    if (lr < LAGOON_RADIUS - 1 && h < LAGOON_WATER_LEVEL) return 'water';
    const w = this.splatAt(x, z, this.splatTmp);
    let best = 0;
    for (let k = 1; k < SPLAT_LAYERS; k++) if (w[k] > w[best]) best = k;
    return SPLAT_SURFACE[best];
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
