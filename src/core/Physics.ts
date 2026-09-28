import RAPIER from '@dimforge/rapier3d-compat';

export type Rapier = typeof RAPIER;

/** Collision groups (membership << 16 | filter). */
export const Groups = {
  TERRAIN: 1 << 0,
  STATIC: 1 << 1,
  PLAYER: 1 << 2,
  CREATURE: 1 << 3,
  DYNAMIC: 1 << 4,
  TRIGGER: 1 << 5,
} as const;

export function interactionGroups(membership: number, filter: number): number {
  return ((membership & 0xffff) << 16) | (filter & 0xffff);
}

/** Thin wrapper around a Rapier world with a fixed timestep. */
export class Physics {
  static readonly STEP = 1 / 60;
  R!: Rapier;
  world!: RAPIER.World;
  /** Callbacks after each step, e.g. to sync meshes to bodies. */
  private synced: Array<() => void> = [];

  async init(): Promise<void> {
    await RAPIER.init();
    this.R = RAPIER;
    this.world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    this.world.timestep = Physics.STEP;
  }

  step(): void {
    this.world.step();
    for (const fn of this.synced) fn();
  }

  onAfterStep(fn: () => void): () => void {
    this.synced.push(fn);
    return () => {
      const i = this.synced.indexOf(fn);
      if (i >= 0) this.synced.splice(i, 1);
    };
  }

  /** Cast a ray, returning the hit distance and collider, or null. */
  raycast(
    origin: { x: number; y: number; z: number },
    dir: { x: number; y: number; z: number },
    maxToi: number,
    filterGroups?: number,
    excludeCollider?: RAPIER.Collider,
  ): { toi: number; collider: RAPIER.Collider } | null {
    const ray = new this.R.Ray(origin, dir);
    const hit = this.world.castRay(ray, maxToi, true, undefined, filterGroups, excludeCollider);
    if (!hit) return null;
    return { toi: hit.timeOfImpact, collider: hit.collider };
  }
}
