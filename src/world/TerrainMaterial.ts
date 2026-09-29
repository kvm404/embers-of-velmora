import * as THREE from 'three';
import { SPLAT_LAYERS, VOLCANO, WORLD_HALF, LANDMARK_XZ, type IslandGen } from './IslandGen';
import { GLSL_COMMON, noiseTexture } from './ProceduralTextures';

/**
 * Splat-mapped terrain shading on top of MeshStandardMaterial (PBR lighting,
 * shadows, fog and the environment map keep working).
 *
 * Layer weights come from IslandGen.splatAt() baked into two RGBA textures
 * (1 m texels) so the drawn ground matches surfaceAt(). The fragment shader
 * then height-blends eight procedural layers:
 *
 *   A.r wet sand   A.g dry sand   A.b grass (two tints, patchy)   A.a jungle floor / leaf litter
 *   B.r rock (triplanar, mossy)   B.g volcanic basalt & ash   B.b trails / pads   B.a lava
 *
 * Detail: albedo noise + bump normals from a tileable noise texture at several
 * rotated scales (macro variation far away, micro detail up close) so no tiling
 * is visible. Everything is procedural; nothing is downloaded.
 *
 * Hooks for other systems: `uniforms.uWetness` (0..1, rain darkening/gloss),
 * fed from `state.weather.wetness` by Terrain.
 */
export interface TerrainUniforms {
  uSplatA: THREE.IUniform<THREE.Texture>;
  uSplatB: THREE.IUniform<THREE.Texture>;
  uNoise: THREE.IUniform<THREE.Texture>;
  uTime: THREE.IUniform<number>;
  uWetness: THREE.IUniform<number>;
  uWorldHalf: THREE.IUniform<number>;
  uVolcano: THREE.IUniform<THREE.Vector4>;
  uBumpScale: THREE.IUniform<number>;
  [name: string]: THREE.IUniform;
}

export interface SplatBake { a: THREE.DataTexture; b: THREE.DataTexture; res: number }

/** Bake the eight layer weights at `res`×`res` texels covering the whole world. */
export function bakeSplat(gen: IslandGen, res = 1024): SplatBake {
  const a = new Uint8Array(res * res * 4);
  const b = new Uint8Array(res * res * 4);
  const w = new Float32Array(SPLAT_LAYERS);
  const step = (WORLD_HALF * 2) / res;
  for (let j = 0; j < res; j++) {
    const z = -WORLD_HALF + (j + 0.5) * step;
    for (let i = 0; i < res; i++) {
      const x = -WORLD_HALF + (i + 0.5) * step;
      gen.splatAt(x, z, w);
      const o = (j * res + i) * 4;
      a[o] = w[0] * 255 + 0.5; a[o + 1] = w[1] * 255 + 0.5; a[o + 2] = w[2] * 255 + 0.5; a[o + 3] = w[3] * 255 + 0.5;
      b[o] = w[4] * 255 + 0.5; b[o + 1] = w[5] * 255 + 0.5; b[o + 2] = w[6] * 255 + 0.5; b[o + 3] = w[7] * 255 + 0.5;
    }
  }
  const make = (data: Uint8Array) => {
    const t = new THREE.DataTexture(data, res, res, THREE.RGBAFormat, THREE.UnsignedByteType);
    t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
    t.magFilter = THREE.LinearFilter;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.generateMipmaps = true;
    t.colorSpace = THREE.NoColorSpace;
    t.needsUpdate = true;
    return t;
  };
  return { a: make(a), b: make(b), res };
}

const FRAG_HEADER = /* glsl */ `
uniform sampler2D uSplatA;
uniform sampler2D uSplatB;
uniform sampler2D uNoise;
uniform float uTime;
uniform float uWetness;
uniform float uWorldHalf;
uniform vec4 uVolcano;   // x, z, rim radius, lava level
uniform float uBumpScale;
varying vec3 vTWorldPos;
varying vec3 vTWorldNormal;
${GLSL_COMMON}

struct TSurf { vec3 albedo; float rough; float bump; vec3 emissive; };

vec4 tN(vec2 uv) { return texture2D(uNoise, uv); }

vec3 leafTint(float id) {
  return id < 0.25 ? tbSrgb(vec3(0.47, 0.31, 0.15))
       : id < 0.5  ? tbSrgb(vec3(0.53, 0.44, 0.2))
       : id < 0.75 ? tbSrgb(vec3(0.33, 0.35, 0.15))
       :             tbSrgb(vec3(0.4, 0.21, 0.1));
}

TSurf terrainSurface() {
  TSurf o;
  vec3 wp = vTWorldPos;
  vec3 wn = normalize(vTWorldNormal);
  float dist = length(vViewPosition);
  vec2 p = wp.xz;
  vec2 cuv = (p + uWorldHalf) / (2.0 * uWorldHalf);
  vec4 wA = texture2D(uSplatA, cuv);
  vec4 wB = texture2D(uSplatB, cuv);

  vec4 nMacro = tN(tbRot(p, 0.61) * 0.0021);
  vec4 nLarge = tN(tbRot(p, 1.73) * 0.013);
  vec4 nMed   = tN(p * 0.071);
  vec4 nFine  = tN(tbRot(p, 2.41) * 0.37);
  vec4 nMicro = tN(tbRot(p, 0.93) * 1.9);
  float nearF = 1.0 - smoothstep(15.0, 55.0, dist);

  // ── height-based blending of the eight layers ──
  vec4 hA = vec4(0.45 * nFine.r + 0.25 * nMed.r,
                 0.55 * nMed.r + 0.3 * nFine.r,
                 0.55 * nMed.r + 0.35 * nLarge.r + 0.1 * nFine.r,
                 0.5 * (1.0 - nFine.g) + 0.4 * nMed.r);
  vec4 hB = vec4(0.25 + 0.8 * (1.0 - nMed.g),
                 0.5 * nFine.r + 0.4 * nMed.r,
                 0.3 + 0.35 * nFine.r,
                 0.0);
  vec4 mA = step(0.004, wA), mB = step(0.004, wB);
  vec4 zA = (wA + hA * 0.6) * mA;
  vec4 zB = (wB + hB * 0.6) * mB;
  float m = max(max(max(zA.x, zA.y), max(zA.z, zA.w)), max(max(zB.x, zB.y), max(zB.z, zB.w)));
  vec4 bA = max(zA - m + 0.09, 0.0) * mA;
  vec4 bB = max(zB - m + 0.09, 0.0) * mB;
  float bs = max(dot(bA, vec4(1.0)) + dot(bB, vec4(1.0)), 1e-4);
  bA /= bs; bB /= bs;

  vec3 col = vec3(0.0);
  float rough = 0.0;
  float bump = 0.0;
  vec3 emis = vec3(0.0);

  // wet sand (shore line)
  if (bA.x > 0.0) {
    vec3 c = mix(tbSrgb(vec3(0.45, 0.38, 0.28)), tbSrgb(vec3(0.55, 0.47, 0.35)), nMed.r);
    c *= 0.9 + 0.2 * nMicro.r;
    float swash = sin(dot(p, vec2(0.3, 1.0)) * 0.9 + nLarge.r * 9.0) * 0.5 + 0.5;
    col += c * bA.x;
    rough += mix(0.32, 0.5, swash) * bA.x;
    bump += (0.4 * nFine.r + 0.3 * nMicro.r * nearF) * bA.x;
  }
  // dry sand with wind ripples and grit
  if (bA.y > 0.0) {
    vec2 rp = tbRot(p, 0.35 + nLarge.r * 0.8);
    float ripple = (sin(rp.x * 3.1 + nFine.r * 7.0 + nMed.r * 12.0) * 0.5 + 0.5) * smoothstep(0.25, 0.7, nMed.g + nFine.r * 0.3) * smoothstep(0.88, 0.97, wn.y);
    vec3 c = mix(tbSrgb(vec3(0.87, 0.8, 0.63)), tbSrgb(vec3(0.8, 0.7, 0.52)), nMed.r * 0.6 + nLarge.r * 0.4);
    c *= 0.94 + 0.1 * nMicro.r;
    c = mix(c, tbSrgb(vec3(0.6, 0.53, 0.42)), step(0.9, nMicro.b) * smoothstep(0.35, 0.15, nMicro.g) * 0.6 * nearF);
    col += c * bA.y;
    rough += 0.93 * bA.y;
    bump += (ripple * 0.18 * nearF + nFine.r * 0.3 + nMicro.r * 0.12 * nearF) * bA.y;
  }
  // grass: lush ↔ sun-dried tints, darker clumps
  if (bA.z > 0.0) {
    vec3 lush = tbSrgb(vec3(0.3, 0.46, 0.14));
    vec3 dry = tbSrgb(vec3(0.55, 0.57, 0.24));
    vec3 deep = tbSrgb(vec3(0.19, 0.32, 0.1));
    float tint = smoothstep(0.35, 0.8, nLarge.r * 0.65 + nMacro.g * 0.35);
    vec3 c = mix(lush, dry, tint * 0.7);
    c = mix(c, deep, smoothstep(0.5, 0.85, nMed.r) * 0.55);
    c *= 0.84 + 0.28 * mix(nFine.r, nMicro.r, nearF * 0.6);
    col += c * bA.z;
    rough += 0.9 * bA.z;
    bump += (0.35 * nFine.r + 0.45 * nMicro.r * nearF) * bA.z;
  }
  // jungle floor: humus with small, low-contrast leaf litter (two stretched,
  // rotated layers so the leaves read as ovals in many directions) and moss
  if (bA.w > 0.0) {
    vec4 l1 = tN(tbRot(p, 0.37) * vec2(1.5, 0.75) * 1.3 + 0.17);
    vec4 l2 = tN(tbRot(p, 2.2) * vec2(1.4, 0.7) * 1.7 + 0.61);
    vec3 soil = mix(tbSrgb(vec3(0.25, 0.19, 0.13)), tbSrgb(vec3(0.33, 0.26, 0.18)), nMed.r * 0.7 + nFine.r * 0.3);
    float m1 = smoothstep(0.34, 0.22, l1.g) * smoothstep(0.3, 0.4, l1.b) * nearF;
    float m2 = smoothstep(0.3, 0.2, l2.g) * smoothstep(0.45, 0.55, l2.b) * nearF;
    vec3 c = soil * (0.9 + 0.2 * nFine.r);
    c = mix(c, leafTint(l1.b) * 0.75 * (0.85 + 0.3 * l1.r), m1 * 0.45);
    c = mix(c, leafTint(fract(l2.b * 3.7)) * 0.7, m2 * 0.4);
    // far away: an even, slightly warmer litter tone instead of detail
    c = mix(c, mix(soil, tbSrgb(vec3(0.36, 0.27, 0.16)), 0.35), (1.0 - nearF) * 0.5);
    c = mix(c, tbSrgb(vec3(0.27, 0.34, 0.13)), smoothstep(0.58, 0.85, nLarge.r * 0.7 + nMed.r * 0.3) * 0.45); // moss
    col += c * bA.w;
    rough += 0.88 * bA.w;
    bump += (m1 * 0.3 + m2 * 0.2 + nFine.r * 0.35 + nMicro.r * 0.15 * nearF) * bA.w;
  }
  // rock + volcanic rock: triplanar so steep faces don't stretch. Everything that
  // feeds the bump height is continuous (no fract/cell-id steps) and fades with its
  // screen-space footprint, because the bump normal comes from dFdx/dFdy of it:
  // hard steps there turn into dotted, stair-stepped highlights on cliffs.
  if (bB.x > 0.0 || bB.y > 0.0) {
    vec3 tw = pow(abs(wn), vec3(4.0));
    tw /= tw.x + tw.y + tw.z;
    vec4 r1 = tN(wp.zy * 0.07) * tw.x + tN(wp.xz * 0.07) * tw.y + tN(wp.xy * 0.07) * tw.z;
    vec4 r2 = tN(wp.zy * 0.33 + 0.31) * tw.x + tN(wp.xz * 0.33 + 0.31) * tw.y + tN(wp.xy * 0.33 + 0.31) * tw.z;
    // Horizontal coordinate along the face (for vertical streaks on cliffs).
    float hz = dot(wp.zx, tw.xz) / max(tw.x + tw.z, 1e-3);
    // Sedimentary layering: bands follow height, warped by low-frequency noise;
    // a smooth periodic profile (rounded ledges with softer undercuts) instead of fract().
    float L = wp.y * 0.36 + r1.r * 0.55 + nLarge.r * 1.1;
    float fw = fwidth(L);
    float band = sin(L * 6.2832);
    float band2 = sin(L * 12.566 + r2.r * 2.0);
    float ledge = (0.5 + 0.5 * band) * 0.7 + (0.5 + 0.5 * band2) * 0.3;
    // Only on steep faces: on gentle slopes height bands would read as contour lines.
    float steep = 1.0 - smoothstep(0.35, 0.65, wn.y);
    ledge = mix(0.55, ledge, (1.0 - smoothstep(0.12, 0.35, fw)) * steep);
    float layerTone = mix(0.5, tN(vec2(L * 0.11, 0.37)).r, steep); // per-layer colour shift
    // Weathering streaks running down steep faces.
    float streak = tN(vec2(hz * 0.35, wp.y * 0.018) + 0.53).r;
    streak = smoothstep(0.45, 0.8, streak) * (1.0 - tw.y);
    // Soft joints (broad, low-contrast, faded with distance).
    // Sparse soft joints, only in some patches, so they never form a crazed net.
    float joint = (1.0 - smoothstep(0.03, 0.12, r1.a)) * smoothstep(0.55, 0.75, r2.g * 0.3 + nLarge.g * 0.7) * (1.0 - smoothstep(15.0, 50.0, dist));
    float rb = r1.r * 0.45 + r2.r * 0.25 * mix(0.4, 1.0, nearF) + ledge * 0.3 - joint * 0.1;
    if (bB.x > 0.0) {
      vec3 c = mix(tbSrgb(vec3(0.4, 0.37, 0.33)), tbSrgb(vec3(0.6, 0.57, 0.51)), r1.r * 0.6 + r2.r * 0.25 + layerTone * 0.15);
      c *= mix(vec3(0.97, 1.0, 1.03), vec3(1.05, 0.99, 0.93), layerTone); // warm/cool layers
      c *= mix(0.86, 1.03, ledge);
      c *= 1.0 - 0.22 * streak;
      c *= 1.0 - 0.18 * joint;
      float moss = smoothstep(0.6, 0.9, wn.y + (r2.r - 0.5) * 0.5) * smoothstep(4.0, 12.0, wp.y) * (1.0 - smoothstep(55.0, 80.0, wp.y));
      c = mix(c, tbSrgb(vec3(0.28, 0.37, 0.14)), moss * 0.75);
      col += c * bB.x;
      rough += mix(0.8, 0.88, streak) * bB.x;
      bump += rb * bB.x;
    }
    if (bB.y > 0.0) {
      // Ash and scoria: warm grey-brown tephra, dark basalt streaks running down the
      // slope, rusty oxidised patches, drifts of fine pale ash and scattered clinker.
      float vd = length(p - uVolcano.xy);
      float ang = atan(p.y - uVolcano.y, p.x - uVolcano.x);
      vec2 sp = vec2(ang * 9.0 + nLarge.r * 1.6, vd * 0.035);
      float streakA = tN(sp).r * 0.65 + tN(sp * vec2(2.3, 1.7) + 0.4).r * 0.35;
      float drift = smoothstep(0.4, 0.75, nLarge.r * 0.5 + nMed.r * 0.35 + r1.r * 0.15);
      vec3 c = mix(tbSrgb(vec3(0.31, 0.27, 0.24)), tbSrgb(vec3(0.45, 0.39, 0.33)), r1.r * 0.5 + nFine.r * 0.3 + nMed.r * 0.2);
      c = mix(c, tbSrgb(vec3(0.36, 0.29, 0.23)), smoothstep(0.35, 0.7, nMacro.g * 0.5 + nLarge.r * 0.5) * 0.5); // browner tephra
      c = mix(c, tbSrgb(vec3(0.5, 0.47, 0.43)), drift * 0.45); // pale fine ash
      float dark = smoothstep(0.48, 0.78, streakA) * smoothstep(uVolcano.z * 0.8, uVolcano.z + 12.0, vd);
      c = mix(c, tbSrgb(vec3(0.17, 0.155, 0.15)), dark * 0.55);
      c = mix(c, tbSrgb(vec3(0.48, 0.3, 0.21)), smoothstep(0.55, 0.85, nLarge.g * 0.6 + nMed.r * 0.4) * 0.45); // oxidised
      // Scoria clinker: sparse, irregular, clustered (random cell ids gated by a
      // cluster mask) instead of one dot per Worley cell.
      vec2 cp = tbRot(p, 0.7) * 0.9;
      vec4 sc = tN(cp);
      vec4 sc2 = tN(tbRot(p, 2.1) * 2.3 + 0.2);
      float cluster = smoothstep(0.4, 0.7, nMed.g * 0.5 + nFine.r * 0.5);
      float clink = step(0.7, sc.b) * smoothstep(0.32, 0.18, sc.g + (sc2.r - 0.5) * 0.25) * cluster;
      float grit = step(0.7, sc2.b) * smoothstep(0.3, 0.12, sc2.g) * (0.4 + 0.6 * cluster);
      float fp = 1.0 - smoothstep(0.08, 0.3, fwidth(cp.x)); // fade once smaller than a pixel
      clink *= fp; grit *= fp;
      c = mix(c, tbSrgb(vec3(0.2, 0.16, 0.14)) * (0.8 + 0.4 * sc.r), clink * 0.7);
      c *= 1.0 - 0.12 * grit;
      c *= 0.92 + 0.16 * nMicro.r * nearF; // fine grain
      col += c * bB.y;
      rough += 0.93 * bB.y;
      bump += (r1.r * 0.35 + r2.r * 0.2 + clink * 0.35 + grit * 0.1 + nMicro.r * 0.2 * nearF - dark * 0.05) * bB.y;
    }
  }
  // trails and landmark pads: packed earth with pebbles
  if (bB.z > 0.0) {
    vec3 c = mix(tbSrgb(vec3(0.56, 0.45, 0.32)), tbSrgb(vec3(0.46, 0.36, 0.25)), nFine.r * 0.7 + nMed.r * 0.3);
    float pm = smoothstep(0.22, 0.12, nMicro.g) * step(0.45, nMicro.b) * nearF;
    c = mix(c, tbSrgb(vec3(0.55, 0.5, 0.43)) * (0.8 + 0.3 * nMicro.b), pm * 0.8);
    float rut = smoothstep(0.3, 0.7, nMed.r) * 0.12;
    c *= 1.0 - rut;
    col += c * bB.z;
    rough += 0.95 * bB.z;
    bump += (pm * 0.6 + nFine.r * 0.3) * bB.z;
  }
  // lava: dark crust plates with glowing, slowly drifting cracks
  if (bB.w > 0.0) {
    vec2 lp = p * 0.07 + vec2(uTime * 0.004, uTime * 0.0025);
    vec4 l1 = tN(lp);
    vec4 l2 = tN(tbRot(p, 1.1) * 0.19 - uTime * 0.006);
    float cracks = 1.0 - smoothstep(0.02, 0.22, l1.a * (0.6 + 0.8 * l2.r));
    float pulse = 0.8 + 0.2 * sin(uTime * 1.4 + l2.r * 6.2832);
    vec3 hot = mix(vec3(1.0, 0.22, 0.02), vec3(1.0, 0.62, 0.14), l2.r * cracks);
    col += tbSrgb(vec3(0.1, 0.07, 0.06)) * (0.6 + 0.4 * l1.r) * bB.w;
    rough += 0.55 * bB.w;
    bump += (1.0 - cracks) * 0.4 * bB.w;
    emis += hot * (cracks * 5.0 + 0.25) * pulse * bB.w;
  }

  // Heat glow on the crater walls just above the lava.
  float cr = length(p - uVolcano.xy);
  float heat = (1.0 - smoothstep(uVolcano.z * 0.55, uVolcano.z * 0.9, cr)) * smoothstep(uVolcano.w + 7.0, uVolcano.w, wp.y);
  emis += vec3(1.0, 0.28, 0.05) * heat * heat * 0.5 * (1.0 - bB.w);

  // Large-scale tone variation breaks up any remaining repetition.
  col *= mix(0.86, 1.1, nMacro.r) * mix(0.94, 1.05, nLarge.g);

  // Rain wetness (porous ground darkens, everything gets glossier).
  float porous = bA.x + bA.y + bA.w + bB.z + 0.5 * (bA.z + bB.x + bB.y);
  float wet = clamp(uWetness, 0.0, 1.0) * (1.0 - bB.w);
  col *= mix(1.0, 0.6, wet * porous);
  rough = mix(rough, 0.15, wet * (0.55 + 0.45 * porous));

  o.albedo = col;
  o.rough = rough;
  o.bump = bump * mix(0.35, 1.0, nearF);
  o.emissive = emis;
  return o;
}
`;

export class TerrainMaterial {
  readonly material: THREE.MeshStandardMaterial;
  readonly uniforms: TerrainUniforms;

  constructor(splat: SplatBake) {
    this.uniforms = {
      uSplatA: { value: splat.a },
      uSplatB: { value: splat.b },
      uNoise: { value: noiseTexture() },
      uTime: { value: 0 },
      uWetness: { value: 0 },
      uWorldHalf: { value: WORLD_HALF },
      uVolcano: { value: new THREE.Vector4(LANDMARK_XZ.volcano.x, LANDMARK_XZ.volcano.z, VOLCANO.rimRadius, VOLCANO.lavaLevel) },
      uBumpScale: { value: 0.06 },
    };
    const mat = new THREE.MeshStandardMaterial({ roughness: 1, metalness: 0, envMapIntensity: 0.6 });
    mat.name = 'terrain';
    mat.customProgramCacheKey = () => 'tidebound-terrain-v2';
    mat.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, this.uniforms);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vTWorldPos;\nvarying vec3 vTWorldNormal;')
        .replace(
          '#include <project_vertex>',
          '#include <project_vertex>\n  vTWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;\n  vTWorldNormal = normalize(mat3(modelMatrix) * objectNormal);',
        );
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>\n${FRAG_HEADER}`)
        .replace('#include <map_fragment>', 'TSurf tSurf = terrainSurface();\n  diffuseColor.rgb *= tSurf.albedo;')
        .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = tSurf.rough;')
        .replace(
          '#include <normal_fragment_maps>',
          '#include <normal_fragment_maps>\n  normal = tbPerturb(-vViewPosition, normal, tSurf.bump, uBumpScale, faceDirection);',
        )
        .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n  totalEmissiveRadiance += tSurf.emissive;');
    };
    this.material = mat;
  }

  /** Set false if another system drives `uniforms.uWetness` itself. */
  autoWetness = true;

  /** `wetness` is state.weather.wetness (Weather already eases it in and out). */
  update(dt: number, wetness: number): void {
    this.uniforms.uTime.value += dt;
    if (this.autoWetness) this.uniforms.uWetness.value = wetness;
  }
}
