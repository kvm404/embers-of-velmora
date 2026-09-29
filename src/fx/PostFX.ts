import * as THREE from 'three';
import {
  BlendFunction, BloomEffect, EdgeDetectionMode, EffectPass, GodRaysEffect, KernelSize,
  SMAAEffect, SMAAPreset, ToneMappingEffect, ToneMappingMode, VignetteEffect, type Pass,
} from 'postprocessing';
import { N8AOPostPass } from 'n8ao';
import type { GameContext } from '../core/Game';
import type { System } from '../core/System';
import type { QualitySettings } from '../core/Quality';
import { UnderwaterEffect } from './effects/UnderwaterEffect';
import { ColorGradeEffect } from './effects/ColorGradeEffect';
import { causticsTexture } from '../utils/proceduralTextures';
import { lerp, smoothstep } from '../utils/noise';
import { LAGOON_RADIUS, LAGOON_WATER_LEVEL, LANDMARK_XZ } from '../world/IslandGen';

interface SkyLike { lightColor: THREE.Color }

/**
 * Post-processing chain on `engine.composer` (after its RenderPass):
 *
 *   RenderPass, [N8AO], ViewModel RenderPass (arms), EffectPass(underwater, god rays, bloom,
 *   ACES/AgX tone mapping, grade, vignette), [SMAA]
 *
 * Our passes are appended after whatever is already on the composer; ViewModel then keeps
 * its pass right after the world-only passes (named 'world:*', i.e. AO), so AO never
 * darkens the arms while the effect pass still tone-maps them with the world.
 *
 * AO, bloom, god rays and SMAA follow `quality` (ao / bloom / antialias; god rays
 * need bloom and AO, i.e. High+). The chain is rebuilt on 'settings:changed'.
 * Exposure follows time of day so nights read as dark blue rather than black.
 */
export class PostFX implements System {
  readonly name = 'postfx';
  private ctx!: GameContext;
  private passes: Pass[] = [];
  private underwater!: UnderwaterEffect;
  private godRays: GodRaysEffect | null = null;
  private ao: N8AOPostPass | null = null;
  private grade: ColorGradeEffect | null = null;
  private sunProxy!: THREE.Mesh;
  private sunProxyMat!: THREE.MeshBasicMaterial;
  private underAmount = 0;
  /** Night eye adaptation, 0..1 (eases toward the target). */
  private adapt = 0;
  private time = 0;
  private builtFor = '';
  private readonly fwd = new THREE.Vector3();
  /** Tone mapping operator ('aces' default, 'agx' for a softer, less saturated roll-off). */
  private toneMapping: 'aces' | 'agx' = 'aces';

  setToneMapping(mode: 'aces' | 'agx'): void {
    if (mode === this.toneMapping) return;
    this.toneMapping = mode;
    this.builtFor = '';
    this.build(this.ctx.engine.quality);
  }

  init(ctx: GameContext): void {
    this.ctx = ctx;
    this.underwater = new UnderwaterEffect(causticsTexture());
    this.sunProxyMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, depthWrite: false, fog: false });
    this.sunProxy = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 12), this.sunProxyMat);
    this.sunProxy.frustumCulled = false;
    this.sunProxy.matrixAutoUpdate = true;
    this.build(ctx.engine.quality);
    ctx.events.on('settings:changed', () => this.build(ctx.engine.quality));
  }

  private build(q: QualitySettings): void {
    const key = `${q.ao}|${q.bloom}|${q.antialias}|${q.level}|${this.toneMapping}`;
    if (key === this.builtFor) return;
    this.builtFor = key;
    const { composer, camera, scene } = this.ctx.engine;
    for (const p of this.passes) {
      composer.removePass(p);
      p.dispose();
    }
    this.passes = [];
    this.godRays = null;
    this.ao = null;

    if (q.ao) {
      const ao = new N8AOPostPass(scene, camera, window.innerWidth, window.innerHeight);
      // 'world:' passes run before the view-model arms are drawn (see ViewModel.ensurePass).
      ao.name = 'world:ao';
      ao.configuration.aoRadius = 2.2;
      ao.configuration.distanceFalloff = 1.0;
      ao.configuration.intensity = 2.2;
      ao.configuration.color = new THREE.Color(0.02, 0.035, 0.06);
      ao.configuration.halfRes = q.level !== 'ultra';
      ao.configuration.depthAwareUpsampling = true;
      ao.configuration.gammaCorrection = false;
      ao.setQualityMode(q.level === 'ultra' ? 'Medium' : 'Low');
      this.passes.push(ao);
      this.ao = ao;
    }

    const effects = [];
    effects.push(this.underwater);
    if (q.bloom && q.ao) {
      this.godRays = new GodRaysEffect(camera, this.sunProxy, {
        blendFunction: BlendFunction.ADD,
        samples: 48,
        density: 0.94,
        decay: 0.93,
        weight: 0.5,
        exposure: 0.55,
        clampMax: 1,
        resolutionScale: 0.5,
        kernelSize: KernelSize.SMALL,
        blur: true,
      });
      effects.push(this.godRays);
    }
    if (q.bloom) {
      effects.push(new BloomEffect({
        mipmapBlur: true,
        luminanceThreshold: 1.1,
        luminanceSmoothing: 0.4,
        intensity: 0.85,
        radius: 0.72,
        levels: 7,
      }));
    }
    effects.push(new ToneMappingEffect({ mode: this.toneMapping === 'agx' ? ToneMappingMode.AGX : ToneMappingMode.ACES_FILMIC }));
    this.grade = new ColorGradeEffect();
    effects.push(this.grade);
    effects.push(new VignetteEffect({ offset: 0.32, darkness: 0.42 }));
    const main = new EffectPass(camera, ...effects);
    main.dithering = true;
    this.passes.push(main);

    if (q.antialias) {
      this.passes.push(new EffectPass(camera, new SMAAEffect({
        preset: SMAAPreset.HIGH,
        edgeDetectionMode: EdgeDetectionMode.COLOR,
      })));
    }
    for (const p of this.passes) composer.addPass(p);
    composer.setSize(window.innerWidth, window.innerHeight, false);
  }

  update(dt: number): void {
    const { state, engine } = this.ctx;
    const camera = engine.camera;
    this.time += dt;
    const t = state.time;

    // Exposure: lift nights a little, keep noon neutral.
    const under = state.player.underwater ? 1 : 0;
    this.underAmount = lerp(this.underAmount, under, 1 - Math.exp(-dt * 10));
    // Slow eye adaptation at night: open up a little under the jungle canopy (where the
    // moon can't reach), less so when a torch or campfire already lights the scene.
    const night = 1 - t.daylight;
    const pp = state.player.position;
    let dark = night * smoothstep(0.15, 0.7, this.ctx.world.jungleAt(pp.x, pp.z));
    if (state.player.torchLit) dark *= 0.35;
    for (const c of state.campfires) {
      const d2 = (c.x - pp.x) ** 2 + (c.z - pp.z) ** 2;
      if (d2 < 144) dark *= 0.35 + 0.65 * smoothstep(16, 144, d2);
    }
    this.adapt = lerp(this.adapt, dark, 1 - Math.exp(-dt * 0.8));
    engine.renderer.toneMappingExposure = lerp(1.6, 1.0, t.daylight) * (1 + this.adapt * 0.8) * (1 + this.underAmount * 0.15);

    // AO: at night the scene is lit almost entirely by ambient light, where full-strength
    // AO turns the forest floor black. Ease it off so moonlit shapes stay readable.
    if (this.ao) {
      const ai = Math.round(lerp(1.1, 2.2, t.daylight) * 50) / 50; // quantised: setting it resets n8ao's accumulation
      if (this.ao.configuration.intensity !== ai) this.ao.configuration.intensity = ai;
    }

    // Night grade: lower contrast, lift and cool the shadows, slightly desaturate
    // (scotopic vision), so shapes read by moonlight instead of crushing to black.
    if (this.grade) {
      const gu = this.grade.uniforms;
      gu.get('uContrast')!.value = lerp(0.02, 0.14, t.daylight);
      gu.get('uLift')!.value = lerp(0.03, 0.012, t.daylight);
      gu.get('uSaturation')!.value = lerp(0.9, 1.1, t.daylight);
      (gu.get('uShadowTint')!.value as THREE.Vector3).set(lerp(0.88, 0.95, t.daylight), lerp(0.97, 1.0, t.daylight), lerp(1.12, 1.04, t.daylight));
    }

    // Underwater uniforms.
    const u = this.underwater.uniforms;
    u.get('uAmount')!.value = this.underAmount;
    u.get('uTime')!.value = this.time;
    (u.get('uProjInv')!.value as THREE.Matrix4).copy(camera.projectionMatrixInverse);
    (u.get('uCamWorld')!.value as THREE.Matrix4).copy(camera.matrixWorld);
    const p = state.player.position;
    const inLagoon = Math.hypot(p.x - LANDMARK_XZ.lagoon.x, p.z - LANDMARK_XZ.lagoon.z) < LAGOON_RADIUS + 2 && p.y < LAGOON_WATER_LEVEL + 0.5;
    u.get('uWaterLevel')!.value = inLagoon ? LAGOON_WATER_LEVEL : this.ctx.world.waterHeightAt(p.x, p.z);
    (u.get('uTint')!.value as THREE.Color).setRGB(inLagoon ? 0.62 : 0.5, inLagoon ? 0.95 : 0.88, inLagoon ? 0.82 : 0.95);
    const sky = this.ctx.get('sky') as unknown as SkyLike | undefined;
    if (sky) (u.get('uLightColor')!.value as THREE.Color).copy(sky.lightColor).multiplyScalar(0.8);

    // God rays: strongest with a low sun in view, off at night/underwater.
    if (this.godRays) {
      const sun = t.sunDirection;
      camera.getWorldDirection(this.fwd);
      const facing = smoothstep(0.25, 0.75, this.fwd.dot(sun));
      const low = 1 - smoothstep(0.35, 0.75, sun.y);
      const up = smoothstep(-0.03, 0.05, sun.y);
      const amount = facing * up * (0.35 + 0.65 * low) * (1 - this.underAmount) * (1 - state.weather.rain * 0.8);
      this.godRays.blendMode.opacity.value = amount;
      const dist = 2000;
      this.sunProxy.position.copy(camera.position).addScaledVector(sun, dist);
      this.sunProxy.scale.setScalar(dist * 0.03);
      this.sunProxy.updateMatrixWorld();
      if (sky) this.sunProxyMat.color.copy(sky.lightColor).multiplyScalar(0.35);
    }
  }
}
