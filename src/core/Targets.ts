import type RAPIER from '@dimforge/rapier3d-compat';
import type { ItemId } from '../gameplay/Items';
import type { THREEVec } from './Events';

export type HitMaterial = 'wood' | 'stone' | 'plant' | 'flesh' | 'metal' | 'none';

/**
 * Anything the player can aim at: trees, rocks, bushes, pickups, creatures,
 * campfires, tablets... Owners register a collider (solid or sensor) with a
 * Target; gameplay/Interaction raycasts from the camera and dispatches.
 */
export interface Target {
  /** Stable kind id, e.g. 'palm', 'rock', 'bush', 'pickup', 'crab', 'campfire'. */
  kind: string;
  /** Display name for the crosshair prompt ("Palm Tree", "Coconut"). */
  label: string;
  material: HitMaterial;
  /** World position (for distance checks & effects). Keep it cheap. */
  position: THREEVec;
  /** Max interaction distance override (default 3 m). */
  reach?: number;
  /** E-key action. `interactLabel` is the verb shown in the prompt ("Pick up", "Read", "Cook"). */
  interactLabel?: string;
  interact?(): void;
  /** Hit with a tool (or fists when tool is null). `point` is the ray hit point. */
  hit?(damage: number, tool: ItemId | null, point: THREEVec): void;
  /** Optional health readout for a prompt bar, 0..1. */
  health?(): number;
  /** Which tool is required to harvest (prompt shows "Needs Stone Axe"). */
  requires?: ItemId;
}

export class Targets {
  private map = new Map<number, Target>();

  register(collider: RAPIER.Collider, target: Target): void {
    this.map.set(collider.handle, target);
  }

  unregister(collider: RAPIER.Collider): void {
    this.map.delete(collider.handle);
  }

  get(collider: RAPIER.Collider): Target | undefined {
    return this.map.get(collider.handle);
  }

  get size(): number {
    return this.map.size;
  }
}
