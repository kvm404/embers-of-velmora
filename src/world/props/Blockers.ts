/**
 * Footprints that plant scatter must avoid (rocks, landmark buildings). Props
 * fills it during init; Vegetation (registered after Props) reads it through
 * `ctx.get<BlockerSource>('props')`.
 */
export interface Blocker { x: number; z: number; r: number }

export interface BlockerSource { readonly blockers: BlockerGrid }

const BUCKET = 16;

/** Tiny spatial hash for "is anything within r of (x, z)" queries during scatter. */
export class BlockerGrid {
  private cells = new Map<number, Blocker[]>();
  readonly all: Blocker[] = [];

  private key(i: number, j: number): number {
    return (i + 512) * 4096 + (j + 512);
  }

  add(x: number, z: number, r: number): void {
    const b = { x, z, r };
    this.all.push(b);
    const i0 = Math.floor((x - r) / BUCKET), i1 = Math.floor((x + r) / BUCKET);
    const j0 = Math.floor((z - r) / BUCKET), j1 = Math.floor((z + r) / BUCKET);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const k = this.key(i, j);
      let list = this.cells.get(k);
      if (!list) this.cells.set(k, (list = []));
      list.push(b);
    }
  }

  /** True if (x, z) lies within `pad` metres of any blocker. */
  hit(x: number, z: number, pad = 0): boolean {
    const i0 = Math.floor((x - pad) / BUCKET), i1 = Math.floor((x + pad) / BUCKET);
    const j0 = Math.floor((z - pad) / BUCKET), j1 = Math.floor((z + pad) / BUCKET);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const list = this.cells.get(this.key(i, j));
      if (!list) continue;
      for (const b of list) {
        const rr = b.r + pad;
        const dx = x - b.x, dz = z - b.z;
        if (dx * dx + dz * dz < rr * rr) return true;
      }
    }
    return false;
  }
}
