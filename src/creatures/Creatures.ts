import * as THREE from 'three';
import type { GameContext } from '../core/Game';
import type { System } from '../core/System';
import { Habitat } from './common/Habitat';
import type { CreatureEnv, DebugSpawnOptions, Species } from './common/types';
import { Crabs } from './Crabs';
import { Boars } from './Boars';
import { Stalkers } from './Stalkers';
import { Fish } from './Fish';
import { makeBirds } from './Birds';

const VOCAL_GAP = 0.35;

/**
 * Owns every creature population. Each species manager pools its own
 * creatures, spawns/despawns them in a ring around the player and renders
 * them with shared instanced part meshes.
 *
 * Dev/test helpers (via `window.__game.ctx.get('creatures')`):
 *   spawnInFront('boar', 6, { puppet: 'walk' })  → { kind, id }
 *   info(kind, id), clear(kind?)
 */
export class Creatures implements System {
  readonly name = 'creatures';
  private ctx!: GameContext;
  private env!: CreatureEnv;
  readonly species = new Map<string, Species>();
  private lastVocal = 0;
  private clock = 0;

  init(ctx: GameContext): void {
    this.ctx = ctx;
    const root = new THREE.Group();
    root.name = 'creatures';
    ctx.scene.add(root);
    const density = ctx.quality.level === 'low' ? 0.6 : ctx.quality.level === 'medium' ? 0.8 : 1;
    this.env = {
      ctx,
      habitat: new Habitat(ctx.world),
      root,
      time: { value: 0 },
      viewDir: new THREE.Vector2(0, -1),
      density,
      vocal: (kind, sound, x, y, z) => {
        if (this.clock - this.lastVocal < VOCAL_GAP) return;
        this.lastVocal = this.clock;
        ctx.events.emit('creature:vocal', { kind, sound, position: { x, y, z } });
      },
    };
    const all: Species[] = [new Crabs(this.env), new Fish(this.env), ...makeBirds(this.env), new Boars(this.env), new Stalkers(this.env)];
    for (const s of all) this.species.set(s.kind, s);
    ctx.events.on('player:respawn', () => {
      // Give the player a clean slate: hostile animals forget about them.
      this.species.get('stalker')?.clear();
    });
  }

  fixedUpdate(dt: number): void {
    if (this.ctx.state.paused) return;
    for (const s of this.species.values()) s.fixedUpdate?.(dt);
  }

  update(dt: number, elapsed: number): void {
    const { state, camera } = this.ctx;
    if (state.paused) return;
    this.clock += dt;
    this.env.time.value = elapsed;
    // Camera forward on XZ (for spawn-out-of-sight checks).
    const e = camera.matrixWorld.elements;
    const fx = -e[8], fz = -e[10];
    const l = Math.hypot(fx, fz) || 1;
    this.env.viewDir.set(fx / l, fz / l);
    for (const s of this.species.values()) s.update(dt, elapsed);
  }

  // ── dev / test helpers ─────────────────────────────────────────────────
  spawnInFront(kind: string, distance = 5, opts: DebugSpawnOptions = {}): { kind: string; id: number } | null {
    const s = this.species.get(kind);
    if (!s) return null;
    const p = this.ctx.state.player;
    const x = p.position.x - Math.sin(p.yaw) * distance;
    const z = p.position.z - Math.cos(p.yaw) * distance;
    return { kind, id: s.debugSpawn(x, z, opts) };
  }

  spawnAt(kind: string, x: number, z: number, opts: DebugSpawnOptions = {}): { kind: string; id: number } | null {
    const s = this.species.get(kind);
    return s ? { kind, id: s.debugSpawn(x, z, opts) } : null;
  }

  info(kind: string, id: number): Record<string, unknown> | null {
    return this.species.get(kind)?.debugInfo(id) ?? null;
  }

  counts(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [k, s] of this.species) out[k] = s.active();
    return out;
  }

  clear(kind?: string): void {
    for (const [k, s] of this.species) if (!kind || k === kind) s.clear();
  }

  /** Despawn everything; populations refill around the player (new game / load). */
  reset(): void {
    this.clear();
  }

  dispose(): void {
    for (const s of this.species.values()) s.dispose();
    this.species.clear();
    this.env.root.removeFromParent();
  }
}
