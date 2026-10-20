import * as THREE from 'three';
import { GLSL_COMMON, noiseTexture } from '../ProceduralTextures';
import { leafAtlas } from './LeafAtlas';

/**
 * Shared materials for every procedural plant and prop.
 *
 * All of them are MeshStandardMaterial patched with onBeforeCompile so PBR
 * lighting, shadows and fog keep working. Geometry comes from GeoBuilder and
 * carries these extra attributes:
 *   aFlex.x  wind bend amplitude in metres at unit wind (0 = rigid)
 *   aFlex.y  leaf flutter weight
 *   aBark    surface kind (see SURF)
 *   aTint    how much the per-instance colour applies (0..1)
 *
 * Wind is applied in world space after the instance transform, so one set of
 * uniforms drives every tree, frond, bush and grass clump. Shadow depth
 * materials run the same displacement so shadows sway with the leaves.
 */
export const SURF = {
  PLAIN: 0,
  PALM: 1,        // ringed palm trunk
  BARK: 2,        // fissured broadleaf bark
  ENDGRAIN: 3,    // cut log faces
  DRIFTWOOD: 4,   // sun-bleached grain
  STONE: 5,       // dressed masonry blocks (triplanar)
  PLANKS: 6,      // tarred ship planking
  METAL: 7,       // bronze / iron with patina
  ROCK: 8,        // natural rock, moss on top
  GLOW: 9,        // emissive (embers, lava crust)
} as const;

export interface WindUniforms {
  uTime: THREE.IUniform<number>;
  uWind: THREE.IUniform<THREE.Vector3>;
  uNoise: THREE.IUniform<THREE.Texture>;
  /** state.weather.wetness: darker albedo, glossier surfaces. */
  uWet: THREE.IUniform<number>;
}

const VERT_HEADER = /* glsl */ `
attribute vec2 aFlex;
attribute float aBark;
attribute float aTint;
uniform float uTime;
uniform vec3 uWind; // xy = direction, z = strength
#ifndef TB_DEPTH
varying vec3 vSWorldPos;
varying vec3 vSWorldNrm;
varying vec2 vSUv;
varying float vSKind;
#endif
vec3 tbWindOffset(vec3 wp, vec3 root, vec2 flex) {
  if (flex.x <= 0.0 && flex.y <= 0.0) return vec3(0.0);
  float s = uWind.z;
  vec2 d = uWind.xy;
  float ph = dot(root.xz, vec2(0.071, 0.053));
  // Gust fronts travel across the island along the wind direction.
  float g = sin(uTime * 0.8 - dot(root.xz, d) * 0.045 + ph * 0.3) * 0.5 + 0.5;
  g *= g;
  float sway = s * (0.3 + 0.7 * g) + sin(uTime * (1.2 + fract(ph) * 0.5) + ph * 5.0) * 0.22 * (0.25 + s);
  vec3 off = vec3(d.x, 0.0, d.y) * sway * flex.x;
  off.y -= abs(sway) * flex.x * 0.12;
  float fl = sin(uTime * (5.0 + fract(ph * 7.0) * 3.0) + dot(wp, vec3(1.7, 1.1, 1.3))) * flex.y * (0.02 + 0.05 * s);
  // Flutter mostly rides the wind direction; only a little lift, so trees do not shake every which way.
  off += vec3(d.x, 0.0, d.y) * fl * 0.8 + vec3(0.0, fl * 0.4, 0.0);
  return off;
}
`;

const PROJECT = /* glsl */ `
  vec4 mvPosition = vec4( transformed, 1.0 );
  vec3 tbRoot = vec3( 0.0 );
  #ifdef USE_INSTANCING
    mvPosition = instanceMatrix * mvPosition;
    tbRoot = instanceMatrix[3].xyz;
  #endif
  vec4 tbW = modelMatrix * mvPosition;
  tbRoot = ( modelMatrix * vec4( tbRoot, 1.0 ) ).xyz;
  tbW.xyz += tbWindOffset( tbW.xyz, tbRoot, aFlex );
  #ifndef TB_DEPTH
    vSWorldPos = tbW.xyz;
  #endif
  mvPosition = viewMatrix * tbW;
  gl_Position = projectionMatrix * mvPosition;
`;

const COLOR_VERTEX = /* glsl */ `
#if defined( USE_COLOR ) || defined( USE_INSTANCING_COLOR )
  vColor = vec4( 1.0 );
#endif
#ifdef USE_COLOR
  vColor.rgb *= color.rgb;
#endif
#ifdef USE_INSTANCING_COLOR
  vColor.rgb *= mix( vec3( 1.0 ), instanceColor.rgb, aTint );
#endif
`;

function patchVertex(shader: THREE.WebGLProgramParametersWithUniforms, depth: boolean): void {
  shader.vertexShader = (depth ? '#define TB_DEPTH\n' : '') + shader.vertexShader
    .replace('#include <common>', `#include <common>\n${VERT_HEADER}`)
    .replace('#include <project_vertex>', PROJECT);
  if (!depth) {
    shader.vertexShader = shader.vertexShader
      .replace('#include <color_vertex>', COLOR_VERTEX)
      .replace(
        '#include <defaultnormal_vertex>',
        '#include <defaultnormal_vertex>\n  vSWorldNrm = normalize( ( vec4( transformedNormal, 0.0 ) * viewMatrix ).xyz );\n  vSUv = uv;\n  vSKind = aBark;',
      );
  }
}

/** Procedural surfaces keyed by aBark. Outputs albedo multiplier, roughness, metalness, bump height, emissive. */
const SOLID_FRAG = /* glsl */ `
uniform sampler2D uNoise;
uniform float uTime;
uniform float uWet;
varying vec3 vSWorldPos;
varying vec3 vSWorldNrm;
varying vec2 vSUv;
varying float vSKind;
${GLSL_COMMON}
struct SSurf { vec3 albedo; float rough; float metal; float bump; vec3 emissive; };
vec4 sN(vec2 uv) { return texture2D(uNoise, uv); }
vec4 sTri(vec3 p, vec3 w, float s) {
  return sN(p.zy * s) * w.x + sN(p.xz * s + 0.37) * w.y + sN(p.xy * s + 0.71) * w.z;
}
SSurf solidSurface() {
  SSurf o;
  o.albedo = vec3(1.0); o.rough = 0.85; o.metal = 0.0; o.bump = 0.0; o.emissive = vec3(0.0);
  float k = floor(vSKind + 0.5);
  vec2 uv = vSUv;
  vec3 wp = vSWorldPos;
  vec3 wn = normalize(vSWorldNrm);
  if (k < 0.5) {
    // plain: subtle mottling
    float n = sN(wp.xz * 0.9 + wp.y * 0.3).r;
    o.albedo = vec3(0.9 + 0.2 * n);
    o.rough = 0.75;
  } else if (k < 1.5) {
    // palm: leaf-scar rings + fibrous vertical streaks
    vec4 a = sN(vec2(uv.x * 0.12, uv.y * 0.05));
    float ring = fract(uv.y * 3.2 + a.r * 0.6);
    float ridge = smoothstep(0.0, 0.18, ring) * smoothstep(1.0, 0.72, ring);
    float fib = sN(vec2(uv.x * 1.5, uv.y * 0.15)).r;
    o.albedo = vec3(0.72 + 0.3 * ridge) * (0.85 + 0.25 * fib);
    o.albedo *= mix(vec3(1.0), vec3(0.85, 0.92, 0.8), smoothstep(0.55, 0.8, a.r) * (1.0 - smoothstep(1.0, 2.5, uv.y)));
    o.rough = 0.9;
    o.bump = ridge * 0.9 + fib * 0.25;
  } else if (k < 2.5) {
    // fissured bark: vertical plates split by cracks, lichen blotches
    vec4 a = sN(vec2(uv.x * 0.35, uv.y * 0.07));
    vec4 b = sN(vec2(uv.x * 1.1, uv.y * 0.25) + 0.5);
    float crack = 1.0 - smoothstep(0.02, 0.12, a.a);
    float plate = a.r * 0.5 + b.r * 0.5;
    o.albedo = vec3(0.78 + 0.3 * plate) * (1.0 - 0.45 * crack);
    float lichen = smoothstep(0.62, 0.8, sN(uv * vec2(0.18, 0.09) + 0.2).r);
    o.albedo = mix(o.albedo, vec3(1.05, 1.15, 0.95), lichen * 0.5);
    o.rough = 0.92;
    o.bump = plate * 0.5 - crack * 0.7;
  } else if (k < 3.5) {
    // end grain: growth rings
    float r = length(uv - 0.5) * 2.0;
    float n = sN(uv * 0.6).r;
    float ring = sin((r + n * 0.12) * 42.0) * 0.5 + 0.5;
    o.albedo = mix(vec3(1.25, 1.05, 0.75), vec3(0.95, 0.75, 0.5), ring) * mix(1.0, 0.55, smoothstep(0.85, 1.0, r));
    o.rough = 0.8;
    o.bump = ring * 0.3;
  } else if (k < 4.5) {
    // driftwood: bleached, long grain, cracks
    float g = sN(vec2(uv.x * 2.5, uv.y * 0.08)).r;
    float c = 1.0 - smoothstep(0.01, 0.07, sN(vec2(uv.x * 0.8, uv.y * 0.05) + 0.3).a);
    o.albedo = vec3(0.85 + 0.25 * g) * (1.0 - 0.4 * c);
    o.rough = 0.95;
    o.bump = g * 0.6 - c * 0.6;
  } else if (k < 5.5 || (k > 7.5 && k < 8.5)) {
    // stone: triplanar; masonry gets chisel marks, natural rock gets strata + moss
    vec3 tw = pow(abs(wn), vec3(4.0));
    tw /= tw.x + tw.y + tw.z;
    vec4 r1 = sTri(wp, tw, 0.11);
    vec4 r2 = sTri(wp, tw, 0.45);
    vec4 r3 = sTri(wp, tw, 1.7);
    float crack = 1.0 - smoothstep(0.012, 0.05, r1.a);
    float pits = smoothstep(0.14, 0.06, r3.g) * (1.0 - smoothstep(6.0, 20.0, length(vViewPosition)));
    float b = r1.r * 0.45 + r2.r * 0.35 + r3.r * 0.2;
    o.albedo = vec3(0.78 + 0.36 * b) * (1.0 - 0.3 * crack) * (1.0 - 0.1 * pits);
    o.rough = 0.88;
    o.bump = b - crack * 0.25 - pits * 0.15;
    float mossMask = smoothstep(0.35, 0.85, wn.y + (r2.r - 0.5) * 0.9);
    if (k > 7.5) {
      float strata = smoothstep(0.1, 0.5, fract(wp.y * 0.9 + r1.r * 1.4));
      o.albedo *= 0.85 + 0.2 * strata;
      o.bump += strata * 0.3;
    } else {
      // dressed masonry: running-bond courses with recessed joints and per-block tint
      vec2 bc = vec2(abs(wn.x) > abs(wn.z) ? wp.z : wp.x, wp.y);
      if (abs(wn.y) > 0.7) bc = wp.xz * vec2(1.0, 1.9);
      bc /= vec2(1.25, 0.6);
      bc.x += floor(bc.y) * 0.5;
      vec2 bf = fract(bc);
      float jd = min(min(bf.x, 1.0 - bf.x) * 1.25 * 0.5, min(bf.y, 1.0 - bf.y));
      float fw = fwidth(jd) + 1e-4;
      float joint = 1.0 - smoothstep(0.025, 0.025 + fw * 1.5 + 0.02, jd);
      float bh = fract(sin(dot(floor(bc), vec2(12.9898, 78.233))) * 43758.5453);
      o.albedo *= (0.88 + 0.24 * bh) * (1.0 - 0.38 * joint);
      o.bump -= joint * 0.5;
      mossMask *= 0.8;
      mossMask += joint * 0.35 * smoothstep(0.4, 0.8, r2.r); // moss in the joints
      // grime runs down from joints
      mossMask += smoothstep(0.55, 0.9, r2.r) * 0.25;
    }
    float mossAmt = mossMask * (1.0 - smoothstep(60.0, 90.0, wp.y)) * smoothstep(0.35, 0.65, sN(wp.xz * 0.03).r + 0.2);
    o.albedo = mix(o.albedo, vec3(0.42, 0.62, 0.22) * (0.6 + 0.5 * r3.r), mossAmt * 0.85);
  } else if (k < 6.5) {
    // tarred planks: boards along v, dark seams, salt bleaching near the waterline
    float board = fract(uv.x * 3.0);
    float seam = smoothstep(0.0, 0.04, board) * smoothstep(1.0, 0.96, board);
    float g = sN(vec2(uv.x * 3.0 + floor(uv.x * 3.0) * 0.37, uv.y * 0.12)).r;
    float rot = smoothstep(0.55, 0.8, sN(uv * vec2(0.3, 0.05)).r);
    o.albedo = vec3(0.7 + 0.35 * g) * (0.45 + 0.55 * seam);
    o.albedo = mix(o.albedo, vec3(1.3, 1.25, 1.15), smoothstep(1.2, 0.2, wp.y) * 0.35);
    o.albedo *= 1.0 - rot * 0.35;
    o.rough = 0.8;
    o.bump = seam * 0.6 + g * 0.3;
  } else if (k < 7.5) {
    // metal: bronze with green patina
    vec4 a = sN(wp.xz * 0.9 + wp.y * 0.5);
    float pat = smoothstep(0.4, 0.75, a.r + (wn.y > 0.5 ? 0.15 : 0.0));
    o.albedo = mix(vec3(1.0), vec3(0.5, 1.15, 0.95), pat);
    o.metal = mix(0.85, 0.1, pat);
    o.rough = mix(0.35, 0.8, pat);
    o.bump = a.r * 0.3;
  } else {
    // glow: embers / molten crust
    vec4 a = sN(wp.xz * 0.5 + uTime * 0.02);
    float c = 1.0 - smoothstep(0.02, 0.15, a.a);
    o.albedo = vec3(0.3);
    o.emissive = vec3(1.0, 0.35, 0.05) * (c * 3.0 + 0.4) * (0.8 + 0.2 * sin(uTime * 2.0 + a.r * 6.0));
    o.rough = 0.6;
  }
  // Rain: porous surfaces darken, everything turns glossy.
  float por = k < 0.5 ? 0.5 : (k > 6.5 && k < 7.5) ? 0.1 : k > 8.5 ? 0.0 : 1.0;
  o.albedo *= mix(1.0, 0.62, uWet * por);
  o.rough = mix(o.rough, 0.16, uWet * 0.8);
  return o;
}
`;

function patchSolidFragment(shader: THREE.WebGLProgramParametersWithUniforms, keepBackNormals: boolean): void {
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>\n${SOLID_FRAG}`)
    .replace('#include <map_fragment>', '#include <map_fragment>\n  SSurf sSurf = solidSurface();\n  diffuseColor.rgb *= sSurf.albedo;')
    .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = roughness * sSurf.rough;')
    .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = max(metalness, sSurf.metal);')
    .replace(
      '#include <normal_fragment_maps>',
      '#include <normal_fragment_maps>\n  if (sSurf.bump != 0.0) normal = tbPerturb(-vViewPosition, normal, sSurf.bump, 0.05, faceDirection);',
    )
    .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n  totalEmissiveRadiance += sSurf.emissive;');
  if (keepBackNormals) {
    // Plants: light both faces as if they were the front (soft, translucent look).
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <normal_fragment_begin>',
      '#include <normal_fragment_begin>\n  #ifdef DOUBLE_SIDED\n  normal *= faceDirection;\n  #endif',
    );
  }
}

const FOLIAGE_FRAG_ALPHA = /* glsl */ `
#ifdef USE_MAP
  {
    // Keep cut-out coverage stable in lower mips (otherwise distant canopies thin out).
    vec2 tsz = vec2(textureSize(map, 0));
    vec2 dx = dFdx(vMapUv * tsz), dy = dFdy(vMapUv * tsz);
    float lod = 0.5 * log2(max(dot(dx, dx), dot(dy, dy)));
    diffuseColor.a *= 1.0 + max(lod, 0.0) * 0.28;
  }
#endif
#include <alphatest_fragment>
`;

export class VegMaterials {
  readonly uniforms: WindUniforms;
  /** Opaque, single sided: trunks, branches, props, rocks, masonry. */
  readonly solid: THREE.MeshStandardMaterial;
  /** Opaque, double sided with front-lit backfaces: grass clumps, flowers, thin leaves. */
  readonly solidDouble: THREE.MeshStandardMaterial;
  /** Alpha-cutout leaf cards (palm fronds, canopy, ferns, bushes). */
  readonly foliage: THREE.MeshStandardMaterial;
  readonly depthSolid: THREE.MeshDepthMaterial;
  readonly depthFoliage: THREE.MeshDepthMaterial;
  private readonly windDir = new THREE.Vector2(1, 0);

  constructor() {
    this.uniforms = {
      uTime: { value: 0 },
      uWind: { value: new THREE.Vector3(1, 0, 0.5) },
      uNoise: { value: noiseTexture() },
      uWet: { value: 0 },
    };
    const u = this.uniforms;

    const solid = (name: string, side: THREE.Side, plant: boolean) => {
      const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0, side });
      m.name = name;
      m.customProgramCacheKey = () => `tb-${name}`;
      m.onBeforeCompile = (shader) => {
        Object.assign(shader.uniforms, u);
        patchVertex(shader, false);
        patchSolidFragment(shader, plant);
      };
      return m;
    };
    this.solid = solid('veg-solid', THREE.FrontSide, false);
    this.solidDouble = solid('veg-solid2', THREE.DoubleSide, true);

    const atlas = leafAtlas();
    const fol = new THREE.MeshStandardMaterial({
      vertexColors: true, map: atlas, alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.72, metalness: 0,
    });
    fol.name = 'veg-foliage';
    fol.customProgramCacheKey = () => 'tb-veg-foliage';
    fol.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, u);
      patchVertex(shader, false);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <alphatest_fragment>', FOLIAGE_FRAG_ALPHA)
        .replace(
          '#include <normal_fragment_begin>',
          '#include <normal_fragment_begin>\n  #ifdef DOUBLE_SIDED\n  normal *= faceDirection;\n  #endif',
        )
        .replace('#include <common>', '#include <common>\nuniform float uWet;')
        .replace(
          '#include <roughnessmap_fragment>',
          '#include <roughnessmap_fragment>\n  roughnessFactor = mix(roughnessFactor, 0.22, uWet * 0.8);\n  diffuseColor.rgb *= 1.0 - 0.18 * uWet;',
        )
        // Cheap translucency: leaves lit from behind still glow a little.
        .replace(
          '#include <emissivemap_fragment>',
          '#include <emissivemap_fragment>\n  totalEmissiveRadiance += diffuseColor.rgb * vec3(0.05, 0.07, 0.02);',
        );
    };
    this.foliage = fol;

    const depth = (name: string, map: THREE.Texture | null) => {
      const d = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map, alphaTest: map ? 0.5 : 0 });
      d.name = name;
      d.side = THREE.DoubleSide;
      d.customProgramCacheKey = () => `tb-${name}`;
      d.onBeforeCompile = (shader) => {
        Object.assign(shader.uniforms, u);
        patchVertex(shader, true);
      };
      return d;
    };
    this.depthSolid = depth('veg-depth', null);
    this.depthFoliage = depth('veg-depth-leaf', atlas);
  }

  /** Assign the right shadow-depth material to a mesh built with one of these materials. */
  applyDepth(mesh: THREE.Mesh): void {
    mesh.customDepthMaterial = mesh.material === this.foliage ? this.depthFoliage : this.depthSolid;
  }

  update(dt: number, wind: THREE.Vector2, wetness = 0): void {
    this.uniforms.uTime.value += dt;
    this.uniforms.uWet.value = wetness;
    const len = wind.length();
    if (len > 1e-4) this.windDir.copy(wind).divideScalar(len);
    // Weather wind is m/s-ish: ~2.5 on a calm day, up to ~8.5 in a storm.
    const target = Math.min(2, len * 0.2);
    const w = this.uniforms.uWind.value;
    w.x = this.windDir.x;
    w.y = this.windDir.y;
    w.z += (target - w.z) * Math.min(1, dt * 0.8);
  }
}

let shared: VegMaterials | null = null;
/** One set of materials for the whole world (vegetation and props share shader programs). */
export function vegMaterials(): VegMaterials {
  return (shared ??= new VegMaterials());
}
