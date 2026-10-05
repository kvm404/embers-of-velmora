import type { WorldQuery } from '../../world/types';
import { mulberry32 } from '../../utils/noise';

export type Biome = 'beach' | 'jungle' | 'edge' | 'shallows' | 'lagoon';

const BUCKET = 32;

/** Spawn sites for one biome, bucketed on a coarse grid for fast "near the player" lookups. */
class SiteSet {
  readonly xs: number[] = [];
  readonly zs: number[] = [];
  private buckets = new Map<number, number[]>();

  add(x: number, z: number): void {
    const i = this.xs.length;
    this.xs.push(x);
    this.zs.push(z);
    const k = key(Math.floor(x / BUCKET), Math.floor(z / BUCKET));
    let b = this.buckets.get(k);
    if (!b) this.buckets.set(k, (b = []));
    b.push(i);
  }

  get size(): number { return this.xs.length; }

  /** Random site in the ring [minR, maxR] around (px, pz), or -1. `accept` can veto candidates. */
  pick(px: number, pz: number, minR: number, maxR: number, rand: () => number, accept?: (x: number, z: number) => boolean): number {
    const c0x = Math.floor((px - maxR) / BUCKET), c1x = Math.floor((px + maxR) / BUCKET);
    const c0z = Math.floor((pz - maxR) / BUCKET), c1z = Math.floor((pz + maxR) / BUCKET);
    const w = c1x - c0x + 1, h = c1z - c0z + 1;
    // Probe random buckets in the square, then random sites inside them.
    for (let attempt = 0; attempt < 40; attempt++) {
      const bx = c0x + Math.floor(rand() * w);
      const bz = c0z + Math.floor(rand() * h);
      const b = this.buckets.get(key(bx, bz));
      if (!b || b.length === 0) continue;
      const i = b[Math.floor(rand() * b.length)];
      const d = Math.hypot(this.xs[i] - px, this.zs[i] - pz);
      if (d < minR || d > maxR) continue;
      if (accept && !accept(this.xs[i], this.zs[i])) continue;
      return i;
    }
    return -1;
  }
}

function key(i: number, j: number): number {
  return (i + 1000) * 4096 + (j + 1000);
}

/**
 * Terrain knowledge for AI: where each species may live, where water is
 * (ocean and the raised freshwater lagoon), and what ground is walkable.
 */
export class Habitat {
  readonly sites: Record<Biome, SiteSet> = {
    beach: new SiteSet(), jungle: new SiteSet(), edge: new SiteSet(), shallows: new SiteSet(), lagoon: new SiteSet(),
  };
  readonly rand = mulberry32(7331);
  private readonly lagoon: { x: number; y: number; z: number };
  private readonly lagoonR = 25;
  /** Stream + falls corridor: from upstream of the waterfall lip down to the pool. */
  private readonly fall: { ax: number; az: number; bx: number; bz: number; r: number } | null;

  constructor(readonly world: WorldQuery) {
    this.lagoon = world.landmarks.lagoon ?? { x: 1e9, y: -1e9, z: 1e9 };
    const top = world.landmarks.waterfallTop;
    if (top && world.landmarks.lagoon) {
      const dx = this.lagoon.x - top.x, dz = this.lagoon.z - top.z;
      const l = Math.hypot(dx, dz) || 1;
      this.fall = { ax: top.x - (dx / l) * 14, az: top.z - (dz / l) * 14, bx: this.lagoon.x, bz: this.lagoon.z, r: 5 };
    } else this.fall = null;
    const step = 3;
    const lim = Math.min(world.size - 8, 380);
    const r = mulberry32(99);
    for (let z = -lim; z <= lim; z += step) {
      for (let x = -lim; x <= lim; x += step) {
        const jx = x + (r() - 0.5) * step;
        const jz = z + (r() - 0.5) * step;
        this.classify(jx, jz);
      }
    }
  }

  private classify(x: number, z: number): void {
    const w = this.world;
    const h = w.heightAt(x, z);
    if (this.inWaterfall(x, z)) return;
    if (this.inLagoon(x, z)) {
      if (h < this.lagoon.y - 1.4 && Math.hypot(x - this.lagoon.x, z - this.lagoon.z) < this.lagoonR - 4) this.sites.lagoon.add(x, z);
      return;
    }
    if (h < -1.3 && h > -7.5) { this.sites.shallows.add(x, z); return; }
    if (h < 0.25) return;
    const ny = w.normalAt(x, z)[1];
    const s = w.surfaceAt(x, z);
    if ((s === 'sand' || s === 'wetsand') && ny > 0.93 && h < 2.8) { this.sites.beach.add(x, z); return; }
    if (s === 'grass' && ny > 0.86) {
      if (h > 5.5 && h < 55) this.sites.jungle.add(x, z);
      if (h > 3 && h < 14) this.sites.edge.add(x, z);
    }
  }

  /** In the stream above the falls or under the falling water. */
  inWaterfall(x: number, z: number): boolean {
    const f = this.fall;
    if (!f) return false;
    const ex = f.bx - f.ax, ez = f.bz - f.az;
    const t = Math.max(0, Math.min(1, ((x - f.ax) * ex + (z - f.az) * ez) / (ex * ex + ez * ez)));
    return Math.hypot(x - (f.ax + ex * t), z - (f.az + ez * t)) < f.r;
  }

  inLagoon(x: number, z: number): boolean {
    return Math.hypot(x - this.lagoon.x, z - this.lagoon.z) < this.lagoonR && this.world.heightAt(x, z) < this.lagoon.y;
  }

  /** Water surface height if (x, z) is water (ocean or lagoon), else NaN. */
  waterSurface(x: number, z: number): number {
    const g = this.world.heightAt(x, z);
    if (Math.hypot(x - this.lagoon.x, z - this.lagoon.z) < this.lagoonR && g < this.lagoon.y) return this.lagoon.y;
    const wy = this.world.waterHeightAt(x, z);
    return g < wy ? wy : NaN;
  }

  /**
   * Sea or lagoon at (x, z): ground lower than `margin` above sea level (the shore
   * waves wash up to ~0.25 m) or under the lagoon surface. Walkers never step in.
   */
  isWater(x: number, z: number, margin = 0.35): boolean {
    return this.world.heightAt(x, z) < this.world.seaLevel + margin || this.inLagoon(x, z);
  }

  /** Dry, not too steep ground for walkers. */
  walkable(x: number, z: number, minNy = 0.8, minH = 0.35): boolean {
    const w = this.world;
    const h = w.heightAt(x, z);
    if (h < w.seaLevel + minH) return false;
    if (this.inLagoon(x, z) || this.inWaterfall(x, z)) return false;
    return w.normalAt(x, z)[1] >= minNy;
  }

  distToNearestCampfire(x: number, z: number, fires: ReadonlyArray<{ x: number; z: number }>): number {
    let best = Infinity;
    for (let i = 0; i < fires.length; i++) {
      const d = Math.hypot(fires[i].x - x, fires[i].z - z);
      if (d < best) best = d;
    }
    return best;
  }
}
