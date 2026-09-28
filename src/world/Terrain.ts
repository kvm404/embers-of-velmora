import * as THREE from 'three';
import type { GameContext } from '../core/Game';
import type { System } from '../core/System';
import { Groups, interactionGroups } from '../core/Physics';
import {
  IslandGen, WORLD_HALF, GRID_CELLS, SEA_LEVEL, LANDMARK_XZ, LAGOON_WATER_LEVEL,
} from './IslandGen';
import type { WorldQuery } from './types';

/**
 * Builds the island: generates the heightfield, the render mesh and the
 * physics collider, and publishes `ctx.world` for everyone else.
 *
 * Visual shading lives in TerrainMaterial (world agent owns it); this file
 * keeps a simple vertex-coloured fallback so the game runs without it.
 */
export class Terrain implements System {
  readonly name = 'terrain';
  gen!: IslandGen;
  mesh!: THREE.Mesh;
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
    const spawn = gen.findShore(Math.PI * 0.5 + 0.08, 1.6);
    put('spawn', spawn.x, spawn.z);
    const wreck = gen.findShore(Math.PI * 0.5 + 0.55, 0.2);
    put('shipwreck', wreck.x, wreck.z);
    landmarks.lagoon.y = LAGOON_WATER_LEVEL;

    // Any system can override waterHeightAt (Water system installs wave-accurate version).
    const world: WorldQuery = {
      heightAt: (x, z) => gen.heightAt(x, z),
      normalAt: (x, z) => gen.normalAt(x, z),
      surfaceAt: (x, z) => gen.surfaceAt(x, z),
      waterHeightAt: () => SEA_LEVEL,
      landmarks,
      size: WORLD_HALF,
      seaLevel: SEA_LEVEL,
    };
    ctx.world = world;

    this.mesh = this.buildMesh();
    ctx.scene.add(this.mesh);
    this.buildCollider();
  }

  /** Geometry shared with TerrainMaterial. Attributes: position, normal, uv. */
  private buildMesh(): THREE.Mesh {
    const gen = this.gen;
    const n = GRID_CELLS + 1;
    const geo = new THREE.PlaneGeometry(WORLD_HALF * 2, WORLD_HALF * 2, GRID_CELLS, GRID_CELLS);
    geo.rotateX(-Math.PI / 2);
    // PlaneGeometry rows go +z→-z after rotation? After rotateX(-90°), row 0 is at z = -half.
    const pos = geo.attributes.position as THREE.BufferAttribute;
    for (let k = 0; k < pos.count; k++) {
      const i = k % n;
      const j = Math.floor(k / n);
      pos.setY(k, gen.heights[j * n + i]);
    }
    geo.computeVertexNormals();
    geo.computeBoundingSphere();

    // Fallback vertex colours (sand / grass / rock / seabed).
    const colors = new Float32Array(pos.count * 3);
    const nrm = geo.attributes.normal as THREE.BufferAttribute;
    const sand = new THREE.Color('#d8c49a');
    const grass = new THREE.Color('#4f7a2e');
    const rock = new THREE.Color('#6b625a');
    const seabed = new THREE.Color('#9c8d6a');
    const c = new THREE.Color();
    for (let k = 0; k < pos.count; k++) {
      const h = pos.getY(k);
      const ny = nrm.getY(k);
      if (h < 0.5) c.copy(seabed);
      else if (h < 2.6) c.copy(sand);
      else c.copy(grass);
      if (ny < 0.8 || h > 70) c.lerp(rock, 0.85);
      colors.set([c.r, c.g, c.b], k * 3);
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0 });
    const mesh = new THREE.Mesh(geo, mat);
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
