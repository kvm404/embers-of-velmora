import * as THREE from 'three';
import type { GameContext } from '../core/Game';
import type { System } from '../core/System';
import type { DayPhase } from '../core/Events';
import { fogShared } from './HeightFog';
import {
  AtmosphereCPU, ATMO, MOON_ILLUMINANCE, SKY_VIEW_LUT_FRAG, SUN_ILLUMINANCE,
  buildTransmittanceLUT, transmittanceTexture,
} from './sky/Atmosphere';
import { SKY_FRAG, SKY_VERT } from './sky/skyShaders';
import { cloudNoiseTexture, noiseTexture } from '../utils/proceduralTextures';
import { clamp, lerp, smoothstep } from '../utils/noise';
import { LAGOON_RADIUS, LANDMARK_XZ, LAGOON_WATER_LEVEL } from './IslandGen';

/** Observer latitude and solar declination: a tropical sun that arcs high through the south (+z). */
const LATITUDE = THREE.MathUtils.degToRad(12);
const SUN_DECLINATION = THREE.MathUtils.degToRad(-8);
const MOON_DECLINATION = THREE.MathUtils.degToRad(4);
/** Directional light intensities (scene units). */
const SUN_LIGHT = 3.4;
const MOON_LIGHT = 0.55;
const MOON_TINT = new THREE.Color(0.5, 0.64, 1.0);
/**
 * Night floors: a cool blue minimum for the hemisphere light (sky / ground) and
 * the environment map, so the jungle under the canopy (where the moon can't reach)
 * still reads as shapes by starlight rather than pitch black.
 */
const NIGHT_SKY_FLOOR = new THREE.Color(0.085, 0.115, 0.21);
const NIGHT_GROUND_FLOOR = new THREE.Color(0.026, 0.032, 0.045);
const NIGHT_ENV_FLOOR = new THREE.Color(0.025, 0.035, 0.065);
/**
 * Solar-time warp: the clock runs slightly ahead of the sun in the afternoon and
 * behind it in the morning, so sunset lands around 18:35 (golden hour ≈ 17:00-18:30)
 * and dawn around 05:30, matching the HUD's day arc (06:00-18:30).
 */
const SOLAR_WARP = 0.65;
/** Sky-view LUT re-renders when the sun or moon moves more than this (radians). */
const LUT_REFRESH_ANGLE = 0.0015;
/** Sun disc radiance multiplier (HDR, drives bloom). */
const SUN_DISC = 42;
/** Env map regenerates when the sky has changed this much (game hours) or cloud cover moved. */
const ENV_REFRESH_HOURS = 4 / 60;
const LUT_W = 192;
const LUT_H = 108;

/** Pole and basis vectors for the celestial sphere (x: sunrise -> sunset is -x -> +x; south is +z). */
const E_SOUTH_UP = new THREE.Vector3(0, Math.cos(LATITUDE), Math.sin(LATITUDE));
const E_RISE = new THREE.Vector3(-1, 0, 0);
const POLE = new THREE.Vector3(0, Math.sin(LATITUDE), -Math.cos(LATITUDE));

function celestialDir(hourAngle: number, declination: number, out: THREE.Vector3): THREE.Vector3 {
  const cd = Math.cos(declination), sd = Math.sin(declination);
  const ch = Math.cos(hourAngle), sh = Math.sin(hourAngle);
  return out.set(
    cd * (ch * E_SOUTH_UP.x - sh * E_RISE.x) + sd * POLE.x,
    cd * (ch * E_SOUTH_UP.y - sh * E_RISE.y) + sd * POLE.y,
    cd * (ch * E_SOUTH_UP.z - sh * E_RISE.z) + sd * POLE.z,
  ).normalize();
}

const lum = (c: THREE.Color) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;

/**
 * Day/night cycle, physically based sky, sun and moon lighting, shadows, fog and
 * the image-based environment. Other rendering systems can read `sky.uniforms`
 * (shared uniform objects: sky LUT, noise, cloud and light parameters) through
 * `ctx.get<Sky>('sky')`.
 *
 * Writes `ctx.state.time` and emits `'time:phase'`. Handles `'player:sleep'`.
 */
export class Sky implements System {
  readonly name = 'sky';
  readonly sun = new THREE.DirectionalLight(0xffffff, SUN_LIGHT);
  readonly hemi = new THREE.HemisphereLight(0xbfd8ff, 0x6b5a3c, 0.5);
  readonly fog = new THREE.FogExp2(0x9cc9e6, 0.0011);
  /** Colour and direction of the light currently casting shadows (sun by day, moon by night). */
  readonly lightColor = new THREE.Color();
  readonly lightDirection = new THREE.Vector3(0, 1, 0);
  /** Diffuse sky ambient radiance (zenith-weighted), for custom shaders. */
  readonly ambient = new THREE.Color();
  /** Shared uniforms of the sky dome; other materials may reference these objects directly. */
  readonly uniforms: Record<string, THREE.IUniform>;

  private ctx!: GameContext;
  private atmo!: AtmosphereCPU;
  private lutTarget!: THREE.WebGLRenderTarget;
  private lutScene = new THREE.Scene();
  private lutCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private lutMaterial!: THREE.ShaderMaterial;
  private dome!: THREE.Mesh;
  private envScene = new THREE.Scene();
  private cubeTarget!: THREE.WebGLCubeRenderTarget;
  private cubeCamera!: THREE.CubeCamera;
  private pmrem!: THREE.PMREMGenerator;
  private envTarget: THREE.WebGLRenderTarget | null = null;
  private envHours = -999;
  private envCloud = -1;
  private lastHours = -1;
  private skyTime = 0;
  private readonly lutSun = new THREE.Vector3(0, -2, 0);
  private readonly lutMoon = new THREE.Vector3(0, -2, 0);

  // scratch (no per-frame allocations)
  private readonly tmpA = new Float32Array(3);
  private readonly tmpB = new Float32Array(3);
  private readonly tmpV = new THREE.Vector3();
  private readonly tmpV2 = new THREE.Vector3();
  private readonly right = new THREE.Vector3();
  private readonly upv = new THREE.Vector3();
  private readonly center = new THREE.Vector3();
  private readonly starMat4 = new THREE.Matrix4();
  private readonly horizonAvg = new THREE.Color();
  private readonly horizonSun = new THREE.Color();
  private readonly zenith = new THREE.Color();
  private readonly sunLightColor = new THREE.Color();
  private readonly moonLightColor = new THREE.Color();

  constructor() {
    const noise = noiseTexture();
    this.uniforms = {
      tSkyLUT: { value: null },
      tNoise: { value: noise },
      tCloud: { value: cloudNoiseTexture() },
      tTransmittance: { value: null },
      uSunDir: { value: new THREE.Vector3(0, 1, 0) },
      uMoonDir: { value: new THREE.Vector3(0, -1, 0) },
      uSunDiscColor: { value: new THREE.Color() },
      uMoonBrightness: { value: 1 },
      uStarRot: { value: new THREE.Matrix3() },
      uStarBrightness: { value: 0 },
      uTime: { value: 0 },
      uCloudTime: { value: 0 },
      uCloudDrift: { value: new THREE.Vector2() },
      uFogColor: { value: this.fog.color },
      uFogSunColor: { value: new THREE.Vector3() },
      uFogSunDir: { value: new THREE.Vector3(0, 1, 0) },
      uFogSunExp: { value: 6 },
      uFlash: { value: 0 },
      uGroundColor: { value: new THREE.Color() },
      uEnvFloor: { value: new THREE.Color() },
      uCloudCover: { value: 0.3 },
      uOvercast: { value: 0 },
      uWind: { value: new THREE.Vector2(1, 0.3) },
      uCloudLightDir: { value: new THREE.Vector3(0, 1, 0) },
      uCloudLightColor: { value: new THREE.Color() },
      uCirrusLightColor: { value: new THREE.Color() },
      uCloudAmbient: { value: new THREE.Color() },
      // For custom shaders (water etc.)
      uLightDir: { value: this.lightDirection },
      uLightColor: { value: this.lightColor },
      uAmbient: { value: this.ambient },
    };
  }

  init(ctx: GameContext): void {
    this.ctx = ctx;
    const { scene, renderer, state } = ctx;
    state.time.hours = 7.5;
    state.time.day = 1;

    // Atmosphere LUTs.
    const transData = buildTransmittanceLUT();
    this.atmo = new AtmosphereCPU(transData);
    this.uniforms.tTransmittance.value = transmittanceTexture(transData);
    this.lutTarget = new THREE.WebGLRenderTarget(LUT_W, LUT_H, {
      type: THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      depthBuffer: false,
      generateMipmaps: false,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      wrapS: THREE.RepeatWrapping,
      wrapT: THREE.ClampToEdgeWrapping,
    });
    this.lutTarget.texture.name = 'atmo.skyView';
    this.uniforms.tSkyLUT.value = this.lutTarget.texture;
    this.lutMaterial = new THREE.ShaderMaterial({
      uniforms: {
        tTransmittance: this.uniforms.tTransmittance,
        uSunDir: this.uniforms.uSunDir,
        uMoonDir: this.uniforms.uMoonDir,
        uSunIllum: { value: SUN_ILLUMINANCE },
        uMoonIllum: { value: MOON_ILLUMINANCE },
      },
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: SKY_VIEW_LUT_FRAG,
      depthTest: false,
      depthWrite: false,
    });
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.lutMaterial);
    quad.frustumCulled = false;
    this.lutScene.add(quad);

    // Sky dome (main) and its environment-pass twin sharing the same uniforms.
    const geo = new THREE.SphereGeometry(1, 64, 32);
    const domeMat = new THREE.ShaderMaterial({
      name: 'SkyDome',
      uniforms: this.uniforms,
      vertexShader: SKY_VERT,
      fragmentShader: SKY_FRAG,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    });
    this.dome = new THREE.Mesh(geo, domeMat);
    this.dome.name = 'sky';
    this.dome.frustumCulled = false;
    this.dome.renderOrder = 1000; // after opaques: early-z skips covered pixels
    scene.add(this.dome);
    const envMat = new THREE.ShaderMaterial({
      name: 'SkyDomeEnv',
      uniforms: this.uniforms,
      vertexShader: SKY_VERT,
      fragmentShader: SKY_FRAG,
      defines: { ENV_PASS: '' },
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    });
    const envDome = new THREE.Mesh(geo, envMat);
    envDome.frustumCulled = false;
    this.envScene.add(envDome);
    this.cubeTarget = new THREE.WebGLCubeRenderTarget(128, { type: THREE.HalfFloatType, generateMipmaps: false });
    this.cubeCamera = new THREE.CubeCamera(0.1, 10, this.cubeTarget);
    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.pmrem.compileCubemapShader();

    // Lights.
    scene.background = null;
    scene.fog = this.fog;
    this.sun.castShadow = true;
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.05;
    this.applyShadowQuality();
    scene.add(this.sun, this.sun.target, this.hemi);

    ctx.events.on('player:sleep', ({ hours }) => this.advance(hours));
    ctx.events.on('settings:changed', () => this.applyShadowQuality());

    this.updateCelestial();
    this.updateLighting(0);
    this.renderLUT();
    this.refreshEnvironment();
  }

  /** Advance the clock by `hours` game hours (sleeping, debugging). */
  advance(hours: number): void {
    const t = this.ctx.state.time;
    t.hours += hours;
    while (t.hours >= 24) {
      t.hours -= 24;
      t.day++;
    }
  }

  private applyShadowQuality(): void {
    const q = this.ctx.engine.quality;
    const cam = this.sun.shadow.camera;
    const half = q.shadowDistance * 0.5;
    cam.left = -half;
    cam.right = half;
    cam.top = half;
    cam.bottom = -half;
    cam.near = 1;
    cam.far = 1200;
    cam.updateProjectionMatrix();
    if (this.sun.shadow.mapSize.x !== q.shadowMapSize) {
      this.sun.shadow.mapSize.set(q.shadowMapSize, q.shadowMapSize);
      this.sun.shadow.map?.dispose();
      this.sun.shadow.map = null;
    }
  }

  update(dt: number): void {
    const { state } = this.ctx;
    const t = state.time;
    if (!state.paused) this.advance((dt * t.timeScale) / 60);
    this.skyTime += dt;
    this.uniforms.uTime.value = this.skyTime;
    const cloudDt = dt * (state.paused ? 0.3 : 1);
    this.uniforms.uCloudTime.value += cloudDt;
    // Integrate the drift so a change in wind changes the clouds' velocity, not their
    // position (wind * totalTime made the whole sky lurch whenever the wind veered).
    const wind = state.weather.wind;
    (this.uniforms.uCloudDrift.value as THREE.Vector2).x += wind.x * cloudDt;
    (this.uniforms.uCloudDrift.value as THREE.Vector2).y += wind.y * cloudDt;

    this.updateCelestial();
    this.updateLighting(dt);
    // The sky-view LUT depends only on the sun and moon directions: re-render when
    // either has moved a fraction of a degree (about every 0.2 s of game time at
    // the default clock speed; never while paused).
    const sd = t.sunDirection, md = t.moonDirection;
    if (sd.dot(this.lutSun) < Math.cos(LUT_REFRESH_ANGLE) || md.dot(this.lutMoon) < Math.cos(LUT_REFRESH_ANGLE)) this.renderLUT();

    // Environment: refresh every few game minutes, on cloud changes or big time jumps.
    const dh = Math.abs(t.hours - this.envHours);
    const jumped = Math.abs(t.hours - this.lastHours) > 0.05 && this.lastHours >= 0;
    if (Math.min(dh, 24 - dh) > ENV_REFRESH_HOURS || Math.abs(state.weather.cloudiness - this.envCloud) > 0.06 || jumped) {
      this.refreshEnvironment();
    }
    this.lastHours = t.hours;
  }

  lateUpdate(): void {
    this.followShadow();
  }

  /** Sun and moon directions, phase, daylight. */
  private updateCelestial(): void {
    const { state, events } = this.ctx;
    const t = state.time;
    const clockAngle = ((t.hours - 12) / 24) * Math.PI * 2;
    const H = clockAngle - SOLAR_WARP * Math.sin(clockAngle) * (Math.PI * 2 / 24);
    celestialDir(H, SUN_DECLINATION, t.sunDirection);
    // Moon runs roughly opposite the sun, drifting through gibbous phases over the days.
    const phaseOffset = 0.42 + 0.3 * Math.sin((t.day + t.hours / 24) * 0.7);
    celestialDir(H + Math.PI + phaseOffset, MOON_DECLINATION, t.moonDirection);
    t.daylight = smoothstep(-0.12, 0.3, t.sunDirection.y);

    const sy = t.sunDirection.y;
    let phase: DayPhase;
    if (sy > 0.2) phase = 'day';
    else if (sy < -0.2) phase = 'night';
    else phase = t.hours < 12 ? 'dawn' : 'dusk';
    if (phase !== t.phase) {
      t.phase = phase;
      events.emit('time:phase', { phase, day: t.day });
    }

    (this.uniforms.uSunDir.value as THREE.Vector3).copy(t.sunDirection);
    (this.uniforms.uMoonDir.value as THREE.Vector3).copy(t.moonDirection);
    this.starMat4.makeRotationAxis(POLE, -H);
    (this.uniforms.uStarRot.value as THREE.Matrix3).setFromMatrix4(this.starMat4);
  }

  private updateLighting(dt: number): void {
    const { state } = this.ctx;
    const { sunDirection: sun, moonDirection: moon } = state.time;
    const w = state.weather;
    const overcast = smoothstep(0.5, 0.95, w.cloudiness) * 0.7 + w.rain * 0.3;
    const u = this.uniforms;
    const atmo = this.atmo;
    const r0 = ATMO.Rg + ATMO.viewAlt;

    // Sky radiance samples on the CPU (same model as the GPU LUT).
    const A = this.tmpA;
    atmo.skyRadiance(0, 1, 0, sun, SUN_ILLUMINANCE, moon, MOON_ILLUMINANCE, A);
    this.zenith.setRGB(A[0], A[1], A[2]);
    let ar = 0, ag = 0, ab = 0;
    const N = 6;
    const el = 0.035, ce = Math.cos(el), se = Math.sin(el);
    for (let i = 0; i < N; i++) {
      const phi = (i / N) * Math.PI * 2 + 0.3;
      atmo.skyRadiance(Math.cos(phi) * ce, se, Math.sin(phi) * ce, sun, SUN_ILLUMINANCE, moon, MOON_ILLUMINANCE, A);
      ar += A[0]; ag += A[1]; ab += A[2];
    }
    this.horizonAvg.setRGB(ar / N, ag / N, ab / N);
    // Horizon toward the key light (sun by day, moon by night).
    const key = sun.y > -0.12 ? sun : moon;
    this.tmpV.set(key.x, 0, key.z).normalize();
    atmo.skyRadiance(this.tmpV.x * ce, se, this.tmpV.z * ce, sun, SUN_ILLUMINANCE, moon, MOON_ILLUMINANCE, A);
    this.horizonSun.setRGB(A[0], A[1], A[2]);

    // Direct light colours.
    const B = this.tmpB;
    atmo.transmittance(r0, sun.y, B);
    this.sunLightColor.setRGB(B[0], B[1], B[2]).multiplyScalar(SUN_LIGHT * (1 - 0.82 * overcast));
    // Golden hour: warm the low sun a touch beyond what the atmosphere alone gives.
    const golden = smoothstep(0.42, 0.1, sun.y) * smoothstep(-0.03, 0.04, sun.y) * (1 - overcast);
    this.sunLightColor.r *= 1 + 0.04 * golden;
    this.sunLightColor.g *= 1 - 0.07 * golden;
    this.sunLightColor.b *= 1 - 0.2 * golden;
    (u.uSunDiscColor.value as THREE.Color).setRGB(B[0], B[1], B[2]).multiplyScalar(SUN_DISC);
    atmo.transmittance(r0, moon.y, B);
    const moonVis = smoothstep(-0.02, 0.12, moon.y) * (1 - state.time.daylight);
    this.moonLightColor.copy(MOON_TINT).multiplyScalar(MOON_LIGHT * moonVis * (1 - 0.7 * overcast) * (0.5 + 0.5 * B[1]));

    const useSun = lum(this.sunLightColor) >= lum(this.moonLightColor);
    this.lightColor.copy(useSun ? this.sunLightColor : this.moonLightColor);
    this.lightDirection.copy(useSun ? sun : moon);
    this.sun.color.copy(this.lightColor);
    this.sun.intensity = 1;

    // Lightning flash (Weather writes state.weather.lightning).
    const flash = w.lightning ?? 0;
    u.uFlash.value = flash * 0.9;

    // Hemisphere: sky tint from the zenith, ground bounce from the sun on sand/foliage.
    const skyAmb = this.tmpV2.set(this.zenith.r * 0.6 + this.horizonAvg.r * 0.4, this.zenith.g * 0.6 + this.horizonAvg.g * 0.4, this.zenith.b * 0.6 + this.horizonAvg.b * 0.4);
    const grey = (skyAmb.x + skyAmb.y + skyAmb.z) / 3;
    skyAmb.lerp(this.tmpV.set(grey, grey, grey * 1.05), overcast * 0.7);
    this.ambient.setRGB(skyAmb.x, skyAmb.y, skyAmb.z);
    const night = (1 - state.time.daylight) * (1 - 0.45 * overcast);
    this.hemi.color.setRGB(skyAmb.x, skyAmb.y, skyAmb.z).multiplyScalar(0.55).add(this.tmpColor(NIGHT_SKY_FLOOR.r * night, NIGHT_SKY_FLOOR.g * night, NIGHT_SKY_FLOOR.b * night)).addScalar(flash * 1.5);
    const bounce = lum(this.sunLightColor) * Math.max(sun.y, 0) * 0.09 + lum(this.moonLightColor) * 0.03;
    this.hemi.groundColor.setRGB(0.55, 0.47, 0.34).multiplyScalar(bounce).add(this.tmpColor(skyAmb.x * 0.12, skyAmb.y * 0.12, skyAmb.z * 0.12));
    this.hemi.groundColor.add(this.tmpColor(NIGHT_GROUND_FLOOR.r * night, NIGHT_GROUND_FLOOR.g * night, NIGHT_GROUND_FLOOR.b * night));
    (u.uEnvFloor.value as THREE.Color).copy(NIGHT_ENV_FLOOR).multiplyScalar(night);
    this.hemi.intensity = 1;

    // Env ground colour for the PMREM (seen below the horizon by reflective surfaces).
    (u.uGroundColor.value as THREE.Color).setRGB(0.2, 0.2, 0.15).multiplyScalar(lum(this.sunLightColor) * Math.max(sun.y, 0) * 0.3 + grey * 0.3);

    // Clouds.
    u.uCloudCover.value = w.cloudiness;
    u.uOvercast.value = overcast;
    (u.uWind.value as THREE.Vector2).copy(w.wind);
    const cloudKeySun = sun.y > -0.1;
    const kdir = cloudKeySun ? sun : moon;
    (u.uCloudLightDir.value as THREE.Vector3).copy(kdir);
    if (cloudKeySun) {
      atmo.transmittance(ATMO.Rg + 1.6, sun.y, B);
      (u.uCloudLightColor.value as THREE.Color).setRGB(B[0], B[1], B[2]).multiplyScalar(1.9);
      atmo.transmittance(ATMO.Rg + 8, sun.y, B);
      (u.uCirrusLightColor.value as THREE.Color).setRGB(B[0], B[1], B[2]).multiplyScalar(1.5);
    } else {
      (u.uCloudLightColor.value as THREE.Color).copy(MOON_TINT).multiplyScalar(0.055 * smoothstep(-0.05, 0.1, moon.y));
      (u.uCirrusLightColor.value as THREE.Color).copy(u.uCloudLightColor.value as THREE.Color);
    }
    (u.uCloudAmbient.value as THREE.Color).setRGB(
      this.zenith.r * 1.1 + this.horizonAvg.r * 0.5,
      this.zenith.g * 1.1 + this.horizonAvg.g * 0.5,
      this.zenith.b * 1.1 + this.horizonAvg.b * 0.5,
    ).addScalar(flash * 0.6);
    // Stars come out after dusk (sun ~4° below the horizon), fully by nautical twilight.
    u.uStarBrightness.value = (1 - smoothstep(-0.2, -0.07, sun.y)) * (1 - overcast);
    u.uMoonBrightness.value = (1 - overcast * 0.9) * lerp(1, 0.35, state.time.daylight);

    // Fog: colour tracks the horizon; sun lobe adds the glow toward the key light.
    const p = state.player;
    const inLagoon = Math.hypot(p.position.x - LANDMARK_XZ.lagoon.x, p.position.z - LANDMARK_XZ.lagoon.z) < LAGOON_RADIUS + 2 && p.position.y < LAGOON_WATER_LEVEL + 0.5;
    if (p.underwater) {
      const light = lum(this.lightColor) * 0.12 + grey * 0.5 + flash * 0.3;
      if (inLagoon) this.fog.color.setRGB(0.05, 0.16, 0.13).multiplyScalar(light * 2.2);
      else this.fog.color.setRGB(0.02, 0.13, 0.16).multiplyScalar(light * 2.2);
      this.fog.density = inLagoon ? 0.05 : 0.038;
      fogShared.params[0] = 0; fogShared.params[1] = 0; fogShared.params[2] = 8; fogShared.params[3] = 0;
      fogShared.sunColor[0] = fogShared.sunColor[1] = fogShared.sunColor[2] = 0;
    } else {
      const hc = this.horizonAvg;
      const hg = (hc.r + hc.g + hc.b) / 3;
      this.fog.color.setRGB(
        lerp(hc.r, hg * 0.82, overcast * 0.8),
        lerp(hc.g, hg * 0.86, overcast * 0.8),
        lerp(hc.b, hg * 0.92, overcast * 0.8),
      ).multiplyScalar(1 - 0.5 * overcast).addScalar(flash * 0.4);
      const k = (1 - overcast) * 0.9;
      fogShared.sunColor[0] = Math.max(0, this.horizonSun.r - hc.r) * k;
      fogShared.sunColor[1] = Math.max(0, this.horizonSun.g - hc.g) * k;
      fogShared.sunColor[2] = Math.max(0, this.horizonSun.b - hc.b) * k;
      this.fog.density = 0.0007 * (1 + overcast * 1.2 + w.rain * 1.6);
      fogShared.params[0] = 0;
      fogShared.params[1] = 0.012;
      fogShared.params[2] = 6;
      fogShared.params[3] = 0.1 + w.rain * 0.3;
    }
    fogShared.sunDir[0] = key.x; fogShared.sunDir[1] = key.y; fogShared.sunDir[2] = key.z;
    (u.uFogSunColor.value as THREE.Vector3).fromArray(fogShared.sunColor);
    (u.uFogSunDir.value as THREE.Vector3).copy(key);
    u.uFogSunExp.value = fogShared.params[2];
    void dt;
  }

  private readonly scratchColor = new THREE.Color();
  private tmpColor(r: number, g: number, b: number): THREE.Color {
    return this.scratchColor.setRGB(r, g, b);
  }

  private renderLUT(): void {
    const { renderer } = this.ctx;
    const prev = renderer.getRenderTarget();
    renderer.setRenderTarget(this.lutTarget);
    renderer.render(this.lutScene, this.lutCamera);
    renderer.setRenderTarget(prev);
    const t = this.ctx.state.time;
    this.lutSun.copy(t.sunDirection);
    this.lutMoon.copy(t.moonDirection);
  }

  private refreshEnvironment(): void {
    const { renderer, scene, state } = this.ctx;
    this.cubeCamera.update(renderer, this.envScene);
    this.envTarget = this.pmrem.fromCubemap(this.cubeTarget.texture, this.envTarget);
    scene.environment = this.envTarget.texture;
    scene.environmentIntensity = 1;
    this.envHours = state.time.hours;
    this.envCloud = state.weather.cloudiness;
  }

  /** Shadow camera follows the player, texel-snapped so shadows don't shimmer. */
  private followShadow(): void {
    const { state, engine } = this.ctx;
    const q = engine.quality;
    const L = this.lightDirection;
    const p = state.player;
    // Bias the covered area toward where the player is looking.
    const fwdX = -Math.sin(p.yaw), fwdZ = -Math.cos(p.yaw);
    const ahead = q.shadowDistance * 0.3;
    this.center.set(p.position.x + fwdX * ahead, p.position.y, p.position.z + fwdZ * ahead);
    const texel = q.shadowDistance / q.shadowMapSize;
    this.right.set(0, 1, 0).cross(L);
    if (this.right.lengthSq() < 1e-6) this.right.set(1, 0, 0);
    this.right.normalize();
    this.upv.copy(L).cross(this.right).normalize();
    const cx = Math.round(this.center.dot(this.right) / texel) * texel;
    const cy = Math.round(this.center.dot(this.upv) / texel) * texel;
    const cz = this.center.dot(L);
    this.center.copy(this.right).multiplyScalar(cx).addScaledVector(this.upv, cy).addScaledVector(L, cz);
    this.sun.target.position.copy(this.center);
    this.sun.position.copy(this.center).addScaledVector(L, 500);
    this.sun.target.updateMatrixWorld();
  }

  save(): unknown {
    const t = this.ctx.state.time;
    return { hours: t.hours, day: t.day };
  }

  load(data: unknown): void {
    const d = data as { hours?: number; day?: number };
    const t = this.ctx.state.time;
    if (typeof d?.hours === 'number') t.hours = clamp(d.hours, 0, 23.999);
    if (typeof d?.day === 'number') t.day = Math.max(1, Math.floor(d.day));
  }
}
