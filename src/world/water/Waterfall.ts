import * as THREE from 'three';
import type { GameContext } from '../../core/Game';
import type { Sky } from '../Sky';
import { noiseTexture, softSpriteTexture } from '../../utils/proceduralTextures';
import { mulberry32 } from '../../utils/noise';
import { LAGOON_WATER_LEVEL, LANDMARK_XZ } from '../IslandGen';

const G = 9.81;

const FALL_VERT = /* glsl */`
attribute float aSpeed;
varying vec2 vUv;
varying float vSpeed;
varying vec3 vWorld;
varying vec3 vNormal;
#include <fog_pars_vertex>
void main() {
  vUv = uv;
  vSpeed = aSpeed;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorld = wp.xyz;
  vNormal = normalize(mat3(modelMatrix) * normal);
  vec4 mvPosition = viewMatrix * wp;
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}
`;

const FALL_FRAG = /* glsl */`
uniform sampler2D tNoise;
uniform float uTime;
uniform vec3 uLightDir;
uniform vec3 uLightColor;
uniform vec3 uAmbient;
varying vec2 vUv;
varying float vSpeed;
varying vec3 vWorld;
varying vec3 vNormal;
#include <fog_pars_fragment>
void main() {
  // v is metres along the flow; streaks stretch as the water accelerates.
  float v = vUv.y;
  float u = vUv.x;
  float scroll = uTime * (1.5 + vSpeed);
  float s1 = texture2D(tNoise, vec2(u * 1.7, v * 0.05 - scroll * 0.05)).g;
  float s2 = texture2D(tNoise, vec2(u * 3.9 + 0.3, v * 0.11 - scroll * 0.09)).r;
  float streak = smoothstep(0.35, 0.8, s1 * 0.6 + s2 * 0.55);
  float edge = smoothstep(0.0, 0.14, u) * smoothstep(1.0, 0.86, u);
  // Frothier as it falls; a sheet of glassy water at the lip.
  float froth = smoothstep(0.0, 14.0, v);
  float alpha = edge * mix(0.55, 0.9, max(streak, froth * 0.7));
  alpha *= smoothstep(0.0, 2.0, v);
  vec3 L = normalize(uLightDir);
  float wrap = max(dot(normalize(vNormal), L) * 0.5 + 0.5, 0.0);
  vec3 lit = uLightColor * wrap / 3.14159 + uAmbient * 1.4;
  vec3 water = vec3(0.35, 0.55, 0.55) * lit;
  vec3 foam = vec3(0.95) * lit;
  vec3 col = mix(water, foam, clamp(streak * 0.8 + froth * 0.5, 0.0, 1.0));
  gl_FragColor = vec4(col, alpha);
  #include <fog_fragment>
  gl_FragColor.rgb *= gl_FragColor.a;
}
`;

const MIST_VERT = /* glsl */`
attribute vec4 aSeed; // xyz: random offsets, w: phase
uniform float uTime;
uniform float uScale;
uniform vec3 uOrigin;
varying float vAlpha;
#include <fog_pars_vertex>
void main() {
  float life = fract(uTime * 0.16 + aSeed.w);
  vec3 p = uOrigin;
  p.xz += (aSeed.xz - 0.5) * (3.0 + life * 9.0);
  p.y += life * (4.0 + aSeed.y * 8.0);
  vec4 mvPosition = viewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  gl_PointSize = (2.0 + life * 5.0) * uScale / max(-mvPosition.z, 0.5);
  vAlpha = sin(life * 3.14159) * 0.22;
  #include <fog_vertex>
}
`;

const MIST_FRAG = /* glsl */`
uniform sampler2D tSprite;
uniform vec3 uLightColor;
uniform vec3 uAmbient;
varying float vAlpha;
#include <fog_pars_fragment>
void main() {
  float a = texture2D(tSprite, gl_PointCoord).a * vAlpha;
  vec3 col = uLightColor * 0.12 + uAmbient * 1.5;
  gl_FragColor = vec4(col, a);
  #include <fog_fragment>
  gl_FragColor.rgb *= gl_FragColor.a;
}
`;

/**
 * The waterfall from `LANDMARK_XZ.waterfallTop` into the lagoon: a short stream
 * over the plateau, a ballistic sheet of water that clears the cliff face, and
 * mist at the plunge point. `impact` is where it lands (the lagoon ripples there).
 */
export class Waterfall {
  readonly impact = new THREE.Vector3();
  readonly mesh: THREE.Mesh;
  readonly mist: THREE.Points;
  private readonly fallMat: THREE.ShaderMaterial;
  private readonly mistMat: THREE.ShaderMaterial;

  constructor(private readonly ctx: GameContext, sky: Sky | undefined) {
    const light = sky
      ? { uLightDir: sky.uniforms.uLightDir, uLightColor: sky.uniforms.uLightColor, uAmbient: sky.uniforms.uAmbient }
      : {
        uLightDir: { value: new THREE.Vector3(0.3, 0.9, 0.2).normalize() },
        uLightColor: { value: new THREE.Color(3, 2.9, 2.7) },
        uAmbient: { value: new THREE.Color(0.15, 0.22, 0.3) },
      };
    this.fallMat = new THREE.ShaderMaterial({
      name: 'Waterfall',
      uniforms: { ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog), tNoise: { value: noiseTexture() }, uTime: { value: 0 }, ...light },
      vertexShader: FALL_VERT,
      fragmentShader: FALL_FRAG,
      transparent: true,
      premultipliedAlpha: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: true,
    });
    this.mesh = new THREE.Mesh(this.buildRibbon(), this.fallMat);
    this.mesh.name = 'waterfall';
    this.mesh.renderOrder = 2;
    ctx.scene.add(this.mesh);

    const count = ctx.quality.level === 'low' ? 60 : ctx.quality.level === 'medium' ? 110 : 180;
    const rand = mulberry32(77);
    const seeds = new Float32Array(count * 4);
    for (let i = 0; i < seeds.length; i++) seeds[i] = rand();
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 4));
    this.mistMat = new THREE.ShaderMaterial({
      name: 'WaterfallMist',
      uniforms: {
        ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog),
        tSprite: { value: softSpriteTexture() },
        uTime: { value: 0 },
        uScale: { value: 400 },
        uOrigin: { value: this.impact },
        uLightColor: light.uLightColor,
        uAmbient: light.uAmbient,
      },
      vertexShader: MIST_VERT,
      fragmentShader: MIST_FRAG,
      transparent: true,
      premultipliedAlpha: true,
      depthWrite: false,
      fog: true,
    });
    this.mist = new THREE.Points(geo, this.mistMat);
    this.mist.frustumCulled = false;
    this.mist.renderOrder = 3;
    ctx.scene.add(this.mist);
  }

  /** Builds the ribbon in world space and sets `impact`. */
  private buildRibbon(): THREE.BufferGeometry {
    const w = this.ctx.world;
    const top = LANDMARK_XZ.waterfallTop;
    const pool = LANDMARK_XZ.lagoon;
    const dir = new THREE.Vector2(pool.x - top.x, pool.z - top.z).normalize();
    const side = new THREE.Vector2(-dir.y, dir.x);

    // Walk toward the pool until the ground drops away: that's the lip.
    let lipS = 0;
    for (let s = 0; s < 40; s += 0.5) {
      const h0 = w.heightAt(top.x + dir.x * s, top.z + dir.y * s);
      const h1 = w.heightAt(top.x + dir.x * (s + 0.5), top.z + dir.y * (s + 0.5));
      lipS = s;
      if (h0 - h1 > 0.9) break;
    }
    const lipX = top.x + dir.x * lipS, lipZ = top.z + dir.y * lipS;
    const lipY = w.heightAt(lipX, lipZ) + 0.25;

    // Slowest launch speed whose arc stays at least 1.2 m off the cliff.
    const clearance = (v: number) => {
      for (let t = 0.05; t < 6; t += 0.05) {
        const y = lipY - 0.5 * G * t * t;
        if (y < LAGOON_WATER_LEVEL) return true;
        const d = v * t;
        if (y < w.heightAt(lipX + dir.x * d, lipZ + dir.y * d) + 1.2) return false;
      }
      return true;
    };
    let v0 = 1.5;
    while (v0 < 12 && !clearance(v0)) v0 += 0.25;
    const tEnd = Math.sqrt((2 * (lipY - LAGOON_WATER_LEVEL)) / G);

    // Path: stream over the plateau (hugging the ground), then the free fall.
    const pts: Array<{ x: number; y: number; z: number; speed: number; width: number }> = [];
    const streamLen = 10;
    for (let i = 0; i <= 10; i++) {
      const s = lipS - streamLen + (i / 10) * streamLen;
      const x = top.x + dir.x * s, z = top.z + dir.y * s;
      pts.push({ x, y: w.heightAt(x, z) + 0.2, z, speed: 0.6 + i * 0.08, width: 4.2 + i * 0.05 });
    }
    const steps = 36;
    for (let i = 1; i <= steps; i++) {
      const t = (i / steps) * tEnd;
      const d = v0 * t;
      pts.push({
        x: lipX + dir.x * d, y: lipY - 0.5 * G * t * t, z: lipZ + dir.y * d,
        speed: 1.4 + G * t * 0.35, width: 4.7 + t * 1.3,
      });
    }
    const last = pts[pts.length - 1];
    this.impact.set(last.x, LAGOON_WATER_LEVEL, last.z);

    const across = 8;
    const nV = pts.length;
    const pos = new Float32Array(nV * (across + 1) * 3);
    const uv = new Float32Array(nV * (across + 1) * 2);
    const speed = new Float32Array(nV * (across + 1));
    let arc = 0;
    for (let i = 0; i < nV; i++) {
      const p = pts[i];
      if (i > 0) arc += Math.hypot(p.x - pts[i - 1].x, p.y - pts[i - 1].y, p.z - pts[i - 1].z);
      for (let j = 0; j <= across; j++) {
        const u = j / across;
        const off = (u - 0.5) * p.width;
        // Slight bulge so the sheet reads as a curtain rather than a flat card.
        const bulge = Math.sin(u * Math.PI) * 0.35 * Math.min(1, i / 12);
        const k = i * (across + 1) + j;
        pos[k * 3] = p.x + side.x * off + dir.x * bulge;
        pos[k * 3 + 1] = p.y;
        pos[k * 3 + 2] = p.z + side.y * off + dir.y * bulge;
        uv[k * 2] = u;
        uv[k * 2 + 1] = arc;
        speed[k] = p.speed;
      }
    }
    const idx: number[] = [];
    for (let i = 0; i < nV - 1; i++) {
      for (let j = 0; j < across; j++) {
        const a = i * (across + 1) + j, b = a + across + 1;
        idx.push(a, b, a + 1, a + 1, b, b + 1);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setAttribute('aSpeed', new THREE.BufferAttribute(speed, 1));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    return geo;
  }

  update(_dt: number, time: number): void {
    this.fallMat.uniforms.uTime.value = time;
    this.mistMat.uniforms.uTime.value = time;
    const cam = this.ctx.camera;
    const h = this.ctx.renderer.domElement.height;
    this.mistMat.uniforms.uScale.value = h / (2 * Math.tan(THREE.MathUtils.degToRad(cam.fov) * 0.5));
  }
}
