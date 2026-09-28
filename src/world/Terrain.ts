import * as THREE from 'three';
import type { GameContext } from '../core/Game';
import type { System } from '../core/System';
import { Groups, interactionGroups } from '../core/Physics';
import {
  IslandGen, WORLD_HALF, GRID_CELLS, SEA_LEVEL, LANDMARK_XZ, LAGOON_WATER_LEVEL,
} from './IslandGen';
import { TerrainMaterial, bakeSplat, type SplatBake } from './TerrainMaterial';
import type { WorldQuery } from './types';

/**
 * Builds the island: generates the heightfield, the render mesh and the
 * physics collider, and publishes `ctx.world` for everyone else.
 *
 * Shading lives in TerrainMaterial. The baked textures are exposed so other
 * GPU effects (grass placement, etc.) can sample exactly the same data:
 *  - `splat`: ground-cover weights (see IslandGen.SPLAT)
 *  - `heightTexture`: R32F copy of the height grid (use texelFetch; same triangle split as heightAt)
 */
export class Terrain implements System {
  readonly name = 'terrain';
  gen!: IslandGen;
  mesh!: THREE.Mesh;
  terrainMaterial!: TerrainMaterial;
  splat!: SplatBake;
  heightTexture!: THREE.DataTexture;
  private ctx!: GameContext;

  async init(ctx: GameContext): Promise<void> {
    this.ctx = ctx;
    this.gen = new IslandGen();
    const gen = this.gen;

    const landmarks: WorldQuery['landmarks'] = {};
    const put = (name: string, x: number, z: number, yOffset = 0) => {
      landmarks[name] = { x, y: gen.heightAt(x, z) + yOffset, z };
    };
    for (const [k, v] of Object.entries(LANDMARK_XZ)) put(k, v.x, v.z);
    // Spawn on the south beach, shipwreck on the south-west shore.
    put('spawn', gen.spawn.x, gen.spawn.z);
    put('shipwreck', gen.wreck.x, gen.wreck.z);
    landmarks.lagoon.y = LAGOON_WATER_LEVEL;

    // Any system can override waterHeightAt (Water system installs wave-accurate version).
    const world: WorldQuery = {
      heightAt: (x, z) => gen.heightAt(x, z),
      normalAt: (x, z) => gen.normalAt(x, z),
      surfaceAt: (x, z) => gen.surfaceAt(x, z),
      slopeAt: (x, z) => gen.slopeAt(x, z),
      jungleAt: (x, z) => gen.jungleAt(x, z),
      clearingAt: (x, z) => gen.clearingAt(x, z),
      waterHeightAt: () => SEA_LEVEL,
      landmarks,
      size: WORLD_HALF,
      seaLevel: SEA_LEVEL,
    };
    ctx.world = world;

    // Yield so the loading screen can repaint between the heavy steps.
    await new Promise((r) => setTimeout(r, 0));
    this.splat = bakeSplat(gen, 1024);
    this.heightTexture = this.buildHeightTexture();
    this.terrainMaterial = new TerrainMaterial(this.splat);
    this.mesh = this.buildMesh();
    ctx.scene.add(this.mesh);
    this.buildCollider();
  }

  update(dt: number): void {
    this.terrainMaterial.update(dt, this.ctx.state.weather.wetness);
  }

  private buildHeightTexture(): THREE.DataTexture {
    const n = GRID_CELLS + 1;
    const t = new THREE.DataTexture(this.gen.heights, n, n, THREE.RedFormat, THREE.FloatType);
    t.magFilter = t.minFilter = THREE.NearestFilter;
    t.generateMipmaps = false;
    t.needsUpdate = true;
    return t;
  }

  /** Geometry: position, normal, uv on the 2 m grid. */
  private buildMesh(): THREE.Mesh {
    const gen = this.gen;
    const n = GRID_CELLS + 1;
    const geo = new THREE.PlaneGeometry(WORLD_HALF * 2, WORLD_HALF * 2, GRID_CELLS, GRID_CELLS);
    geo.rotateX(-Math.PI / 2);
    // After rotateX(-90°), row 0 is at z = -half.
    const pos = geo.attributes.position as THREE.BufferAttribute;
    for (let k = 0; k < pos.count; k++) {
      const i = k % n;
      const j = Math.floor(k / n);
      pos.setY(k, gen.heights[j * n + i]);
    }
    geo.computeVertexNormals();
    geo.computeBoundingSphere();

    const mesh = new THREE.Mesh(geo, this.terrainMaterial.material);
    mesh.name = 'terrain';
    mesh.receiveShadow = true;
    mesh.castShadow = true;
    return mesh;
  }

  private buildCollider(): void {
    const { physics } = this.ctx;
    const R = physics.R;
    const n = GRID_CELLS + 1;
    // Rapier heightfield is column-major: heights[i * (nrows+1) + j] with i along x? It
    // expects the matrix indexed by (row = x, col = z) in column-major order, which equals
    // our row-major (z, x) layout. Scale spans the full world.
    const heights = new Float32Array(n * n);
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        heights[i * n + j] = this.gen.heights[j * n + i];
      }
    }
    const body = physics.world.createRigidBody(R.RigidBodyDesc.fixed());
    const desc = R.ColliderDesc.heightfield(
      GRID_CELLS, GRID_CELLS, heights,
      { x: WORLD_HALF * 2, y: 1, z: WORLD_HALF * 2 },
    )
      .setFriction(0.9)
      .setCollisionGroups(interactionGroups(Groups.TERRAIN, 0xffff));
    physics.world.createCollider(desc, body);
  }
}
