import * as THREE from 'three';
import type { GameContext } from '../core/Game';
import type { System } from '../core/System';
import type { Sky } from './Sky';
import './HeightFog';
import { WATER_FRAG, WATER_VERT } from './water/waterShaders';
import { gerstnerHeight, shoreFactor } from './water/waves';
import { Waterfall } from './water/Waterfall';
import { causticsTexture, noiseTexture, waterNormalTexture } from '../utils/proceduralTextures';
import { lerp } from '../utils/noise';
import { LAGOON_RADIUS, LAGOON_WATER_LEVEL, LANDMARK_XZ, WORLD_HALF } from './IslandGen';

const HEIGHT_RES = 512;
/** Ocean grid reaches (almost) the camera far plane; fog hides the edge. */
const OCEAN_RADIUS = 3900;

/**
 * Ocean, freshwater lagoon and waterfall.
 *
 * - Ocean: Gerstner waves (see water/waves.ts) on a radial grid that follows the
 *   camera; depth colour, shore foam and wave damping come from a heightmap of
 *   the terrain baked into a texture at startup.
 * - Installs `ctx.world.waterHeightAt(x, z)` using the same waves on the CPU.
 * - Lagoon: calm freshwater disc at LAGOON_WATER_LEVEL with ripples where the
 *   waterfall lands. The waterfall itself lives in water/Waterfall.ts.
 *
 * Lighting comes from the Sky system's shared uniforms (`ctx.get<Sky>('sky')`);
 * without a sky it falls back to a fixed noon light.
 */
export class Water implements System {
  readonly name = 'water';
  ocean!: THREE.Mesh;
  lagoon!: THREE.Mesh;
  /** Seconds of wave animation (runs while paused so the title screen moves). */
  time = 0;
  private ctx!: GameContext;
  private oceanMat!: THREE.ShaderMaterial;
  private lagoonMat!: THREE.ShaderMaterial;
  private waterfall: Waterfall | null = null;
  private heightTex!: THREE.DataTexture;
  private waveAmp = 1;
  private envTex: THREE.Texture | null = null;

  init(ctx: GameContext): void {
    this.ctx = ctx;
    const { scene, world } = ctx;
    this.heightTex = this.bakeHeights();

    const sky = ctx.get<Sky>('sky');
    const light: Record<string, THREE.IUniform> = sky
      ? { uLightDir: sky.uniforms.uLightDir, uLightColor: sky.uniforms.uLightColor, uAmbient: sky.uniforms.uAmbient }
      : {
        uLightDir: { value: new THREE.Vector3(0.3, 0.9, 0.2).normalize() },
        uLightColor: { value: new THREE.Color(3, 2.9, 2.7) },
        uAmbient: { value: new THREE.Color(0.15, 0.22, 0.3) },
      };

    const shared = {
      uTime: { value: 0 },
      uWaveAmp: { value: 1 },
      uRain: { value: 0 },
      uWind: { value: ctx.state.weather.wind },
      envMap: { value: null as THREE.Texture | null },
      uEnvIntensity: { value: 1 },
      tHeight: { value: this.heightTex },
      uHeightXform: { value: new THREE.Vector4(0.5, 0.5, 1 / (WORLD_HALF * 2), 1 / (WORLD_HALF * 2)) },
      tNormal: { value: waterNormalTexture() },
      tNoise: { value: noiseTexture() },
      tCaustics: { value: causticsTexture() },
      uDetail: { value: ctx.quality.waterReflections ? 1 : 0.4 },
      ...light,
    };

    this.oceanMat = this.makeMaterial('Ocean', 'OCEAN', {
      ...shared,
      uLevel: { value: world.seaLevel },
      uAbsorb: { value: new THREE.Vector3(0.42, 0.07, 0.05) },
      uScatter: { value: new THREE.Vector3(0.002, 0.02, 0.038) },
      uShallowTint: { value: new THREE.Vector3(0.015, 0.1, 0.085) },
      uSSSColor: { value: new THREE.Vector3(0.02, 0.2, 0.16) },
      uSunGlint: { value: 1 },
      uFoamAmount: { value: 1 },
      uRipplePos: { value: new THREE.Vector3(0, -1e4, 0) },
    });
    this.ocean = new THREE.Mesh(this.buildRadialGrid(), this.oceanMat);
    this.ocean.name = 'ocean';
    this.ocean.frustumCulled = false;
    this.ocean.renderOrder = 1; // after other transparents at the same depth order
    scene.add(this.ocean);

    this.lagoonMat = this.makeMaterial('Lagoon', 'LAGOON', {
      ...shared,
      uLevel: { value: LAGOON_WATER_LEVEL },
      uAbsorb: { value: new THREE.Vector3(0.55, 0.17, 0.22) },
      uScatter: { value: new THREE.Vector3(0.003, 0.026, 0.02) },
      uShallowTint: { value: new THREE.Vector3(0.02, 0.08, 0.05) },
      uSSSColor: { value: new THREE.Vector3(0.05, 0.2, 0.1) },
      uSunGlint: { value: 1 },
      uFoamAmount: { value: 0 },
      uRipplePos: { value: new THREE.Vector3(0, LAGOON_WATER_LEVEL, 0) },
    });
    const lagoonGeo = new THREE.CircleGeometry(LAGOON_RADIUS + 6, 96).rotateX(-Math.PI / 2);
    this.lagoon = new THREE.Mesh(lagoonGeo, this.lagoonMat);
    this.lagoon.name = 'lagoon';
    this.lagoon.position.set(LANDMARK_XZ.lagoon.x, 0, LANDMARK_XZ.lagoon.z);
    scene.add(this.lagoon);

    this.waterfall = new Waterfall(ctx, sky);
    const impact = this.waterfall.impact;
    (this.lagoonMat.uniforms.uRipplePos.value as THREE.Vector3).copy(impact);

    // CPU wave query (the player floats and swims on this).
    world.waterHeightAt = (x: number, z: number) => {
      const amp = this.waveAmp * shoreFactor(world.seaLevel - world.heightAt(x, z));
      return world.seaLevel + gerstnerHeight(x, z, this.time, amp);
    };

    this.syncEnvironment(scene.environment);
    ctx.events.on('settings:changed', () => {
      const d = ctx.engine.quality.waterReflections ? 1 : 0.4;
      this.oceanMat.uniforms.uDetail.value = d;
    });
  }

  private makeMaterial(name: string, define: string, uniforms: Record<string, THREE.IUniform>): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      name,
      uniforms: { ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog), ...uniforms },
      vertexShader: WATER_VERT,
      fragmentShader: WATER_FRAG,
      defines: { [define]: '', CUBEUV_TEXEL_WIDTH: '0.0', CUBEUV_TEXEL_HEIGHT: '0.0', CUBEUV_MAX_MIP: '0.0' },
      transparent: true,
      premultipliedAlpha: true,
      depthWrite: true,
      side: THREE.DoubleSide,
      fog: true,
    });
  }

  /** Terrain heights in a half-float texture (world xz -> uv = xz / 1024 + 0.5). */
  private bakeHeights(): THREE.DataTexture {
    const n = HEIGHT_RES;
    const data = new Uint16Array(n * n);
    const cell = (WORLD_HALF * 2) / n;
    const w = this.ctx.world;
    for (let j = 0; j < n; j++) {
      const z = -WORLD_HALF + (j + 0.5) * cell;
      for (let i = 0; i < n; i++) {
        const x = -WORLD_HALF + (i + 0.5) * cell;
        data[j * n + i] = THREE.DataUtils.toHalfFloat(w.heightAt(x, z));
      }
    }
    const tex = new THREE.DataTexture(data, n, n, THREE.RedFormat, THREE.HalfFloatType);
    tex.magFilter = tex.minFilter = THREE.LinearFilter;
    tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    tex.name = 'water.heightmap';
    return tex;
  }

  /**
   * Concentric rings around the origin whose spacing grows with distance
   * (0.35 m + 2.4% of the radius), matching the LOD fade in the vertex shader.
   */
  private buildRadialGrid(): THREE.BufferGeometry {
    const segs = this.ctx.quality.level === 'low' ? 160 : 256;
    const radii: number[] = [0];
    while (radii[radii.length - 1] < OCEAN_RADIUS) {
      const r = radii[radii.length - 1];
      radii.push(r + 0.35 + r * 0.024);
    }
    const rings = radii.length;
    const pos = new Float32Array((1 + (rings - 1) * segs) * 3);
    let v = 3; // vertex 0 is the centre
    for (let i = 1; i < rings; i++) {
      for (let s = 0; s < segs; s++) {
        const a = (s / segs) * Math.PI * 2 + (i % 2) * (Math.PI / segs);
        pos[v++] = Math.cos(a) * radii[i];
        pos[v++] = 0;
        pos[v++] = Math.sin(a) * radii[i];
      }
    }
    const idx: number[] = [];
    const ringStart = (i: number) => 1 + (i - 1) * segs;
    for (let s = 0; s < segs; s++) idx.push(0, ringStart(1) + ((s + 1) % segs), ringStart(1) + s);
    for (let i = 1; i < rings - 1; i++) {
      const a0 = ringStart(i), b0 = ringStart(i + 1);
      for (let s = 0; s < segs; s++) {
        const s1 = (s + 1) % segs;
        idx.push(a0 + s, a0 + s1, b0 + s);
        idx.push(a0 + s1, b0 + s1, b0 + s);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setIndex(idx);
    return geo;
  }

  update(dt: number): void {
    const { state, camera, scene } = this.ctx;
    this.time += dt;
    const w = state.weather;
    this.waveAmp = lerp(this.waveAmp, 1 + w.rain * 0.45 + Math.min(w.wind.length(), 8) * 0.02, 1 - Math.exp(-dt * 0.5));
    const u = this.oceanMat.uniforms;
    u.uTime.value = this.time;
    u.uWaveAmp.value = this.waveAmp;
    u.uRain.value = w.rain;
    this.syncEnvironment(scene.environment);
    this.ocean.position.set(camera.position.x, 0, camera.position.z);
    this.waterfall?.update(dt, this.time);
  }

  /** Point both water materials at the Sky's PMREM (defines depend on its size). */
  private syncEnvironment(env: THREE.Texture | null): void {
    if (env === this.envTex) return;
    this.envTex = env;
    const h = (env?.image as { height?: number } | undefined)?.height ?? 0;
    for (const m of [this.oceanMat, this.lagoonMat]) {
      m.uniforms.envMap.value = env;
      if (h > 0) {
        const maxMip = Math.log2(h) - 2;
        m.defines.CUBEUV_TEXEL_HEIGHT = (1 / h).toFixed(8);
        m.defines.CUBEUV_TEXEL_WIDTH = (1 / (3 * Math.max(2 ** maxMip, 7 * 16))).toFixed(8);
        m.defines.CUBEUV_MAX_MIP = maxMip.toFixed(1);
        m.needsUpdate = true;
      }
    }
  }
}
