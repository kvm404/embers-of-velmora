import type { GameContext } from './Game';

/**
 * A unit of game behaviour. Systems are created by Game, initialised in
 * registration order, then ticked every frame.
 */
export interface System {
  readonly name: string;
  /** Async setup (build meshes, compile shaders, create colliders). */
  init?(ctx: GameContext): Promise<void> | void;
  /** Fixed-timestep update (physics rate, 60 Hz). */
  fixedUpdate?(dt: number): void;
  /** Per-frame update with variable dt (seconds, clamped). */
  update?(dt: number, elapsed: number): void;
  /** Called after all updates, before render. */
  lateUpdate?(dt: number): void;
  dispose?(): void;
  /** Serializable state for save games. */
  save?(): unknown;
  load?(data: unknown): void;
}
