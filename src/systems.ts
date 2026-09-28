import type { Game } from './core/Game';
import { Terrain } from './world/Terrain';
import { BasicLighting } from './world/BasicLighting';
import { PlayerController } from './player/PlayerController';
import { CameraRig } from './player/CameraRig';

/**
 * System registration order matters: init() runs top-to-bottom and
 * update() is called in the same order every frame.
 *
 * Keep one line per system so parallel feature branches merge cleanly.
 */
export function registerSystems(game: Game): void {
  // ── world ──────────────────────────────────────────
  game.add(new Terrain());
  game.add(new BasicLighting());
  // ── player ─────────────────────────────────────────
  game.add(new PlayerController());
  game.add(new CameraRig());
  // ── gameplay ───────────────────────────────────────
  // ── creatures ──────────────────────────────────────
  // ── audio ──────────────────────────────────────────
  // ── ui ─────────────────────────────────────────────
  // ── fx ─────────────────────────────────────────────
}
