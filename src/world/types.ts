export type SurfaceType = 'sand' | 'wetsand' | 'grass' | 'dirt' | 'rock' | 'water' | 'wood';

/** Read-only terrain queries shared by every system that needs to know about the ground. */
export interface WorldQuery {
  /** Terrain height (world units) at x,z. Returns sea-floor height below sea level. */
  heightAt(x: number, z: number): number;
  /** Surface normal at x,z (unit vector as a tuple). */
  normalAt(x: number, z: number): [number, number, number];
  /** Dominant ground material at x,z. */
  surfaceAt(x: number, z: number): SurfaceType;
  /** Ocean surface height at x,z and time t (includes waves). */
  waterHeightAt(x: number, z: number): number;
  /** Named points of interest (spawn, shipwreck, ruins, temple, ...). */
  landmarks: Record<string, { x: number; y: number; z: number }>;
  /** Half-size of the playable world square. */
  readonly size: number;
  readonly seaLevel: number;
}
