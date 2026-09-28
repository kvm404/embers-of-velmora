import type * as THREE from 'three';
import type { GameContext } from '../../core/Game';
import type { Habitat } from './Habitat';

/** Shared services handed to every species manager by the creatures system. */
export interface CreatureEnv {
  ctx: GameContext;
  habitat: Habitat;
  /** Scene group holding every creature mesh. */
  root: THREE.Group;
  /** Shared shader time uniform (seconds). */
  time: { value: number };
  /** Camera forward on the XZ plane (normalised), refreshed each frame. */
  viewDir: THREE.Vector2;
  /** Emit a throttled vocalisation hint for audio. */
  vocal(kind: string, sound: string, x: number, y: number, z: number): void;
  /** Population multiplier from the quality preset (0.6..1). */
  density: number;
}

export interface DebugSpawnOptions {
  /** Freeze AI: the creature stays in place and loops an animation. */
  puppet?: 'idle' | 'walk' | 'run' | 'fly' | 'glide' | 'perch';
  /** Yaw in radians (default: faces the player). */
  yaw?: number;
}

/** A population of one kind of creature. */
export interface Species {
  readonly kind: string;
  update(dt: number, elapsed: number): void;
  fixedUpdate?(dt: number): void;
  /** Number of live (spawned) creatures. */
  active(): number;
  /** Spawn at x,z (y resolved from terrain/water) for tests and dev tools. Returns an id. */
  debugSpawn(x: number, z: number, opts?: DebugSpawnOptions): number;
  /** Debug read-out of one creature's state (tests). */
  debugInfo(id: number): Record<string, unknown> | null;
  /** Despawn everything (e.g. on respawn / dev reset). */
  clear(): void;
  dispose(): void;
}

/** Distance-based update throttling: returns how often (in frames) to run AI. */
export function aiStride(dist: number): number {
  return dist < 30 ? 1 : dist < 70 ? 3 : 6;
}
