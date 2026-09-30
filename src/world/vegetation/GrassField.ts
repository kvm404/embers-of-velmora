import * as THREE from 'three';
import type { QualitySettings } from '../../core/Quality';
import { CELL, GRID_CELLS, WORLD_HALF } from '../IslandGen';
import type { VegMaterials } from './Materials';

/**
 * GPU grass around the player.
 *
 * A fixed disc of 4 m patches (split into four quadrant meshes so each can be
 * frustum-culled) follows the camera, snapped to the patch grid. Every blade
 * derives its position, height, lean and colour from a hash of its *world*
 * patch and blade index, so blades stay put as the disc slides along. The
 * vertex shader reads the terrain height grid (same triangle split as
 * heightAt) and the baked splat weights, so grass grows exactly where the
 * terrain shader paints grass and never on sand, trails, pads or rock.
 * Wind comes from the shared vegetation uniforms; blades also part around the
 * player's feet.
 */
const PATCH = 4;
const SEGS = 3; // blade rows below the tip

const VERT_HEADER = /* glsl */ `
attribute vec2 aPatch;
attribute float aBlade;
uniform sampler2D uHeight;
uniform sampler2D uSplatA;
uniform sampler2D uNoise;
uniform float uTime;
uniform vec3 uWind;
uniform vec3 uPlayer;
uniform float uRadius;
uniform float uPatch;
uniform vec3 uGrid; // world half, cell size, grid cells
varying vec3 vGrassCol;
vec2 tbRot(vec2 p, float a) { float c = cos(a), s = sin(a); return vec2(c * p.x - s * p.y, s * p.x + c * p.y); }
vec3 tbSrgb(vec3 c) { return pow(c, vec3(2.2)); }
vec3 gHash3(vec2 p, float i) {
  vec3 q = vec3(dot(p, vec2(127.1, 311.7)) + i * 17.13, dot(p, vec2(269.5, 183.3)) + i * 7.77, dot(p, vec2(419.2, 371.9)) + i * 3.31);
  return fract(sin(q) * 43758.5453);
}
float gTerrainH(vec2 p) {
  vec2 f = clamp((p + uGrid.x) / uGrid.y, vec2(0.0), vec2(uGrid.z - 0.001));
  ivec2 i = ivec2(floor(f));
  vec2 t = f - vec2(i);
  float h00 = texelFetch(uHeight, i, 0).r;
  float h10 = texelFetch(uHeight, i + ivec2(1, 0), 0).r;
  float h01 = texelFetch(uHeight, i + ivec2(0, 1), 0).r;
  float h11 = texelFetch(uHeight, i + ivec2(1, 1), 0).r;
  // Same 01–10 triangle split as the terrain mesh and IslandGen.heightAt.
  return t.x + t.y <= 1.0 ? h00 + (h10 - h00) * t.x + (h01 - h00) * t.y
                          : h11 + (h01 - h11) * (1.0 - t.x) + (h10 - h11) * (1.0 - t.y);
}
`;

const VERT_BODY = /* glsl */ `
  vec2 gCentre = vec2(modelMatrix[3].x, modelMatrix[3].z);
  vec2 gCell = gCentre + aPatch;
  vec3 r1 = gHash3(gCell, aBlade);
  vec3 r2 = gHash3(gCell + 71.3, aBlade * 1.37 + 5.0);
  vec2 gxz = gCell + r1.xy * uPatch;
  float gT = position.y;
  float gSide = position.x;

  float gDist = length(gxz - cameraPosition.xz);
  vec2 suv = (gxz + uGrid.x) / (2.0 * uGrid.x);
  vec4 sa = textureLod(uSplatA, suv, 0.0);
  float dens = sa.b + 0.18 * sa.a;
  float fadeD = 1.0 - smoothstep(uRadius * 0.5, uRadius, gDist);
  float meadow = textureLod(uNoise, gxz * 0.021, 0.0).r;
  float keep = step(r1.z, (dens * 1.35 - 0.2) * (0.3 + 0.7 * fadeD));
  float baseY = gTerrainH(gxz);
  keep *= step(0.4, baseY);

  float hgt = (0.2 + 0.26 * r2.x) * mix(0.6, 1.45, smoothstep(0.3, 0.75, meadow)) * mix(0.35, 1.0, fadeD) * smoothstep(0.1, 0.5, dens);
  hgt *= keep;
  float yaw = r2.y * 6.2831;
  vec3 F = vec3(-sin(yaw), 0.0, cos(yaw));
  vec3 S = vec3(cos(yaw), 0.0, sin(yaw));
  float w = (0.018 + 0.02 * r2.z) * (1.0 - gT * 0.92) * keep;
  float bend = 0.15 + 0.35 * r1.z;

  // wind: travelling gust waves + fine flutter, bending grows with t^2
  vec2 wd = uWind.xy;
  float gust = sin(uTime * 2.1 - dot(gxz, wd) * 0.33 + r2.x * 1.2) * 0.5 + 0.5;
  float sway = uWind.z * (0.25 + 0.75 * gust) * 0.45 + sin(uTime * 3.7 + r2.y * 40.0) * 0.05;
  vec3 disp = vec3(wd.x, 0.0, wd.y) * sway * gT * gT * hgt * 1.6;
  // part around the player's feet
  vec2 away = gxz - uPlayer.xz;
  float pd = length(away) + 1e-3;
  float push = (1.0 - smoothstep(0.25, 1.3, pd)) * (1.0 - smoothstep(0.5, 2.0, abs(uPlayer.y - baseY)));
  disp.xz += away / pd * push * 0.55 * gT * hgt * 1.4;
  disp.y -= push * 0.4 * gT * hgt;

  vec3 gW = vec3(gxz.x, baseY, gxz.y) + S * gSide * w + vec3(0.0, gT * hgt, 0.0) + F * bend * gT * gT * hgt + disp;
  vec3 objectNormal = normalize(vec3(0.0, 1.0, 0.0) + F * 0.12 + S * gSide * 0.12);

  // colour matches the terrain's grass tints (same noise lookups as TerrainMaterial)
  vec4 nLarge = textureLod(uNoise, tbRot(gxz, 1.73) * 0.013, 0.0);
  vec4 nMacro = textureLod(uNoise, tbRot(gxz, 0.61) * 0.0021, 0.0);
  float tint = smoothstep(0.35, 0.8, nLarge.r * 0.65 + nMacro.g * 0.35);
  vec3 lush = tbSrgb(vec3(0.34, 0.5, 0.15));
  vec3 dry = tbSrgb(vec3(0.62, 0.62, 0.27));
  vec3 tipC = mix(lush, dry, tint * 0.75 + r2.z * 0.15);
  vec3 baseC = tipC * vec3(0.72, 0.78, 0.66);
  vGrassCol = mix(baseC, tipC * 1.12, smoothstep(0.0, 1.0, gT)) * (0.9 + 0.2 * r1.x);
`;

export class GrassField {
  readonly meshes: THREE.Mesh[] = [];
  readonly material: THREE.MeshStandardMaterial;
  readonly radius: number;
  private readonly uPlayer = { value: new THREE.Vector3() };

  constructor(scene: THREE.Scene, quality: QualitySettings, mats: VegMaterials, heightTex: THREE.Texture, splatA: THREE.Texture) {
    const density = Math.max(0.1, quality.grassDensity);
    this.radius = 20 + 30 * density;
    const blades = Math.round(60 + 220 * density);
    const mat = new THREE.MeshStandardMaterial({ roughness: 0.85, metalness: 0, side: THREE.DoubleSide });
    mat.name = 'grass-field';
    mat.customProgramCacheKey = () => 'tb-grass-field';
    const uniforms = {
      uHeight: { value: heightTex },
      uSplatA: { value: splatA },
      uNoise: mats.uniforms.uNoise,
      uTime: mats.uniforms.uTime,
      uWind: mats.uniforms.uWind,
      uWet: mats.uniforms.uWet,
      uPlayer: this.uPlayer,
      uRadius: { value: this.radius },
      uPatch: { value: PATCH },
      uGrid: { value: new THREE.Vector3(WORLD_HALF, CELL, GRID_CELLS) },
    };
    mat.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniforms);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>\n${VERT_HEADER}`)
        .replace('#include <beginnormal_vertex>', VERT_BODY)
        .replace('#include <begin_vertex>', 'vec3 transformed = gW - vec3(modelMatrix[3].xyz);');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vGrassCol;\nuniform float uWet;')
        .replace('#include <color_fragment>', 'diffuseColor.rgb *= vGrassCol * (1.0 - 0.25 * uWet);')
        .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n  roughnessFactor = mix(roughnessFactor, 0.25, uWet * 0.8);')
        .replace(
          '#include <normal_fragment_begin>',
          '#include <normal_fragment_begin>\n  #ifdef DOUBLE_SIDED\n  normal *= faceDirection;\n  #endif',
        );
    };
    this.material = mat;

    const R = this.radius;
    const n = Math.ceil(R / PATCH) + 1;
    for (let q = 0; q < 4; q++) {
      const sx = q & 1 ? 1 : -1, sz = q & 2 ? 1 : -1;
      const patches: Array<[number, number]> = [];
      for (let j = -n; j < n; j++) {
        for (let i = -n; i < n; i++) {
          if ((i >= 0 ? 1 : -1) !== sx || (j >= 0 ? 1 : -1) !== sz) continue;
          const cx = (i + 0.5) * PATCH, cz = (j + 0.5) * PATCH;
          if (Math.hypot(cx, cz) > R + PATCH * 0.7) continue;
          patches.push([i * PATCH, j * PATCH]);
        }
      }
      const vpb = SEGS * 2 + 1;
      const vcount = patches.length * blades * vpb;
      const pos = new Float32Array(vcount * 3);
      const aPatch = new Float32Array(vcount * 2);
      const aBlade = new Float32Array(vcount);
      const idx: number[] = [];
      let v = 0;
      for (const [px, pz] of patches) {
        for (let b = 0; b < blades; b++) {
          const base = v;
          for (let s = 0; s < SEGS; s++) {
            const t = [0, 0.4, 0.75][s];
            for (const side of [-1, 1]) {
              pos[v * 3] = side; pos[v * 3 + 1] = t;
              aPatch[v * 2] = px; aPatch[v * 2 + 1] = pz; aBlade[v] = b;
              v++;
            }
          }
          pos[v * 3] = 0; pos[v * 3 + 1] = 1;
          aPatch[v * 2] = px; aPatch[v * 2 + 1] = pz; aBlade[v] = b;
          v++;
          for (let s = 0; s < SEGS - 1; s++) {
            const a = base + s * 2;
            idx.push(a, a + 1, a + 3, a, a + 3, a + 2);
          }
          const a = base + (SEGS - 1) * 2;
          idx.push(a, a + 1, a + 2);
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('aPatch', new THREE.BufferAttribute(aPatch, 2));
      g.setAttribute('aBlade', new THREE.BufferAttribute(aBlade, 1));
      // Unused by the shader (normals are computed per blade), but without a normal
      // attribute three.js compiles the material as FLAT_SHADED.
      g.setAttribute('normal', new THREE.BufferAttribute(new Int8Array(vcount * 3), 3, true));
      g.setIndex(vcount > 65535 ? new THREE.Uint32BufferAttribute(idx, 1) : new THREE.Uint16BufferAttribute(idx, 1));
      g.boundingSphere = new THREE.Sphere(new THREE.Vector3(sx * R * 0.5, 0, sz * R * 0.5), R * 0.75 + 30);
      const mesh = new THREE.Mesh(g, mat);
      mesh.name = `grass-field-${q}`;
      mesh.receiveShadow = true;
      mesh.castShadow = false;
      scene.add(mesh);
      this.meshes.push(mesh);
    }
  }

  update(cam: THREE.Vector3, feet: THREE.Vector3): void {
    const cx = Math.floor(cam.x / PATCH) * PATCH;
    const cz = Math.floor(cam.z / PATCH) * PATCH;
    for (const m of this.meshes) m.position.set(cx, cam.y, cz);
    this.uPlayer.value.copy(feet);
  }
}
