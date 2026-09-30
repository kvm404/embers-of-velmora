import type { WorldQuery } from './types';
import { LAGOON_RADIUS, LAGOON_WATER_LEVEL, LANDMARK_XZ, VOLCANO } from './IslandGen';

/** Height above sea level a respawn point must clear (waves and tide wash the lower sand). */
const SEA_MARGIN = 0.6;

/** True if (x, z) is dry ground you can stand on: not sea, not the lagoon, not the lava. */
export function isDryLand(world: WorldQuery, x: number, z: number): boolean {
  if (!Number.isFinite(x) || !Number.isFinite(z)) return false;
  const h = world.heightAt(x, z);
  if (!(h > world.seaLevel + SEA_MARGIN)) return false;
  if (world.surfaceAt(x, z) === 'water') return false;
  const lagoon = Math.hypot(x - LANDMARK_XZ.lagoon.x, z - LANDMARK_XZ.lagoon.z);
  if (lagoon < LAGOON_RADIUS + 1 && h < LAGOON_WATER_LEVEL + SEA_MARGIN) return false;
  const crater = Math.hypot(x - LANDMARK_XZ.volcano.x, z - LANDMARK_XZ.volcano.z);
  if (crater < VOLCANO.floorRadius + 3 && h < VOLCANO.lavaLevel + 2) return false;
  return true;
}

/**
 * First dry point around (x, z): tries each radius in turn, starting at `angle`
 * (radians, measured from +x toward +z) and fanning out to either side in 45°
 * steps. `clear` can reject spots (e.g. inside a tree). Returns null when every candidate fails.
 */
export function dryPointNear(
  world: WorldQuery, x: number, z: number, radii: readonly number[], angle: number,
  clear?: (x: number, y: number, z: number) => boolean,
): { x: number; y: number; z: number } | null {
  for (const r of radii) {
    for (let k = 0; k < 8; k++) {
      const a = angle + Math.ceil(k / 2) * (k % 2 ? 1 : -1) * (Math.PI / 4);
      const px = x + Math.cos(a) * r, pz = z + Math.sin(a) * r;
      if (!isDryLand(world, px, pz)) continue;
      const py = world.heightAt(px, pz);
      if (!clear || clear(px, py, pz)) return { x: px, y: py, z: pz };
    }
  }
  return null;
}
