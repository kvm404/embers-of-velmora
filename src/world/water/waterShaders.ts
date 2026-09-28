import { SHORE_FACTOR_GLSL, gerstnerGLSL } from './waves';

/**
 * Water surface shaders, shared by the ocean (`#define OCEAN`, Gerstner waves on a
 * camera-following radial grid) and the freshwater lagoon (flat, gentle ripples).
 *
 * Shading, per pixel:
 *  - analytic Gerstner normal + two scrolling detail normal maps, both filtered by
 *    the pixel footprint so distant water turns glossy instead of sparkling noise;
 *  - fresnel reflection of the PMREM sky environment (clouds included);
 *  - sun glints (normalised Blinn-Phong, HDR so bloom catches them);
 *  - absorption + in-scattering from the optical depth of the water column (the
 *    terrain height comes from a baked heightmap), output as premultiplied alpha so
 *    the real seabed shows through in the shallows, with fake caustics on top;
 *  - subsurface glow through wave crests facing the sun; crest + shore foam.
 * Seen from below (underwater) it shows Snell's window and total internal reflection.
 */

export const WATER_VERT = /* glsl */`
uniform float uTime;
uniform float uWaveAmp;
uniform sampler2D tHeight;
uniform vec4 uHeightXform; // xy: offset, zw: scale (world xz -> uv)
uniform float uLevel;

varying vec3 vWorld;
varying vec2 vGrid;
varying float vCrest;
varying float vLod;

#include <fog_pars_vertex>

${SHORE_FACTOR_GLSL}
#ifdef OCEAN
${gerstnerGLSL()}
#endif

void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vGrid = wp.xz;
  vCrest = 0.0;
  vLod = 0.0;
#ifdef OCEAN
  // Grid spacing grows with distance from the camera (radial rings); fade waves it can't resolve.
  float r = length(position.xz);
  float spacing = 0.35 + r * 0.024;
  vLod = spacing;
  float ground = texture2D(tHeight, wp.xz * uHeightXform.zw + uHeightXform.xy).r;
  float amp = uWaveAmp * shoreFactor(uLevel - ground);
  vec3 n;
  vec3 d = gerstner(wp.xz, uTime, amp, spacing, n);
  wp.xyz += d;
  vCrest = 1.0 - n.y;
#endif
  wp.y += uLevel;
  vWorld = wp.xyz;
  vec4 mvPosition = viewMatrix * wp;
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}
`;

export const WATER_FRAG = /* glsl */`
#define ENVMAP_TYPE_CUBE_UV
uniform sampler2D envMap;
uniform float uEnvIntensity;
uniform float uTime;
uniform float uWaveAmp;
uniform float uLevel;
uniform sampler2D tHeight;
uniform vec4 uHeightXform;
uniform sampler2D tNormal;
uniform sampler2D tNoise;
uniform sampler2D tCaustics;
uniform vec3 uLightDir;
uniform vec3 uLightColor;
uniform vec3 uAmbient;
uniform float uSunGlint;
uniform vec3 uAbsorb;
uniform vec3 uScatter;
uniform vec3 uShallowTint;
uniform vec3 uSSSColor;
uniform float uFoamAmount;
uniform float uRain;
uniform vec2 uWind;
uniform vec3 uRipplePos; // waterfall impact point (lagoon)
uniform float uDetail;

varying vec3 vWorld;
varying vec2 vGrid;
varying float vCrest;
varying float vLod;

#include <common>
#include <cube_uv_reflection_fragment>
#include <fog_pars_fragment>

${SHORE_FACTOR_GLSL}
#ifdef OCEAN
${gerstnerGLSL()}
#endif

vec3 detailNormal(vec2 p, float footprint) {
  // Two layers of ripples moving with the wind; fade out when a texel gets smaller than a pixel.
  vec2 w = uWind * 0.06;
  float f1 = 1.0 - smoothstep(0.25, 1.2, footprint / 7.0);
  float f2 = 1.0 - smoothstep(0.25, 1.2, footprint / 2.6);
  vec3 n1 = texture2D(tNormal, p / 7.0 + w * uTime * 0.02 + vec2(uTime * 0.011, 0.0)).xzy * 2.0 - 1.0;
  vec3 n2 = texture2D(tNormal, p / 2.6 - vec2(uTime * 0.017, uTime * 0.023)).xzy * 2.0 - 1.0;
  vec2 slope = n1.xz / max(n1.y, 0.2) * 0.22 * f1 + n2.xz / max(n2.y, 0.2) * 0.16 * f2 * uDetail;
  // Rain: small pitted rings everywhere.
  if (uRain > 0.01) {
    vec2 rp = p * 1.3;
    vec3 rn = texture2D(tNormal, rp + vec2(fract(uTime * 3.7), fract(uTime * 2.3))).xzy * 2.0 - 1.0;
    slope += rn.xz * 0.35 * uRain * (1.0 - smoothstep(0.1, 0.5, footprint));
  }
  return vec3(slope.x, 0.0, slope.y);
}

void main() {
  vec3 toCam = cameraPosition - vWorld;
  float dist = length(toCam);
  vec3 V = toCam / dist;
  float footprint = max(length(fwidth(vGrid)), 1e-3);

  float ground = texture2D(tHeight, vGrid * uHeightXform.zw + uHeightXform.xy).r;
  float depth = vWorld.y - ground; // water column under this pixel

  // ── Normal ────────────────────────────────────────────────
  vec3 N = vec3(0.0, 1.0, 0.0);
  float crest = 0.0;
#ifdef OCEAN
  float amp = uWaveAmp * shoreFactor(uLevel - ground);
  vec3 gn;
  // Evaluate the wave normals per pixel (at the undisplaced grid point), filtered by the footprint.
  gerstner(vGrid, uTime, amp, footprint * 1.5, gn);
  N = gn;
  crest = max(vCrest, 1.0 - gn.y);
#endif
  vec3 dn = detailNormal(vGrid, footprint);
#ifdef LAGOON
  // Waterfall impact: expanding rings.
  vec2 dr = vGrid - uRipplePos.xz;
  float rd = length(dr);
  float ring = sin(rd * 3.2 - uTime * 6.0) * exp(-rd * 0.16) * 0.35;
  dn.xz += dr / max(rd, 1e-3) * ring;
#endif
  N = normalize(N + dn);
  // Filtered-away slope variance becomes roughness (keeps distant water from looking like a mirror).
  float rough = clamp(0.035 + footprint * 0.012 + uRain * 0.1, 0.03, 0.35);

  bool below = !gl_FrontFacing || dot(V, vec3(0.0, 1.0, 0.0)) < 0.0;
  if (below) N = -N;
  float NdV = max(dot(N, V), 1e-3);

  // ── Reflection & refraction weights ───────────────────────
  float F = 0.02 + 0.98 * pow(1.0 - NdV, 5.0);
  vec3 L = normalize(uLightDir);

  vec3 col;
  float alpha;

  if (!below) {
    vec3 R = reflect(-V, N);
    R.y = abs(R.y); // no reflections of the ground below the horizon
    vec3 refl = textureCubeUV(envMap, R, rough).rgb * uEnvIntensity;
    // Occlusion of the sky by the island near the shore: darken reflections in the shallows slightly.
    refl *= mix(0.75, 1.0, smoothstep(0.0, 4.0, depth));

    // Sun glint: normalised Blinn-Phong, sharp core + softer sheen.
    vec3 H = normalize(L + V);
    float NdH = max(dot(N, H), 0.0);
    float n1 = 2.0 / (rough * rough) - 2.0;
    float spec = pow(NdH, n1) * (n1 + 8.0) / 25.13 + pow(NdH, n1 * 0.1) * (n1 * 0.1 + 8.0) / 25.13 * 0.08;
    vec3 glint = uLightColor * spec * F * uSunGlint * step(0.0, L.y + 0.02) * max(dot(N, L), 0.0);

    // Absorption along the refracted path to the sea floor.
    float path = max(depth, 0.0) / max(NdV * 0.85 + 0.15, 0.15);
    vec3 T = exp(-uAbsorb * path);
    float Tavg = dot(T, vec3(0.2, 0.5, 0.3));

    // In-scattered light: sky ambient plus sun, tinted by the water body.
    float sunUp = max(L.y, 0.0);
    vec3 light = uLightColor * (0.35 + 0.65 * sunUp) + uAmbient * 2.2;
    vec3 scatter = uScatter * light;
    // Shallow water over sand glows turquoise.
    scatter += uShallowTint * light * exp(-max(depth, 0.0) * 0.35) * 0.6;

    // Subsurface light through thin crests facing the sun.
    float sssView = pow(clamp(dot(V, -vec3(L.x, 0.0, L.z)) * 0.5 + 0.5, 0.0, 1.0), 3.0);
    float sss = sssView * clamp(crest * 3.0 + 0.15, 0.0, 1.0) * (0.3 + 0.7 * (1.0 - sunUp));
    scatter += uSSSColor * uLightColor * sss * 0.6;

    // Caustics dancing on the visible seabed (added to what shows through).
    vec2 cuv = vGrid * 0.09 + N.xz * 0.15;
    float c1 = texture2D(tCaustics, cuv + vec2(uTime * 0.021, uTime * 0.013)).r;
    float c2 = texture2D(tCaustics, cuv * 1.31 + vec2(-uTime * 0.017, uTime * 0.019)).r;
    float caus = min(c1, c2) * 2.6 * exp(-max(depth, 0.0) * 0.25) * (1.0 - smoothstep(20.0, 80.0, dist));
    vec3 causLight = uLightColor * sunUp * caus * 0.06 * Tavg;

    // ── Foam ─────────────────────────────────────────────────
    float foam = 0.0;
    vec2 fuv = vGrid * 0.11;
    float fn = texture2D(tNoise, fuv + vec2(uTime * 0.01, 0.0)).g * 0.6 + texture2D(tNoise, fuv * 2.7 - vec2(0.0, uTime * 0.02)).b * 0.4;
#ifdef OCEAN
    // Whitecaps where the crest folds.
    foam += smoothstep(0.38, 0.62, crest + fn * 0.22) * uFoamAmount * 0.8;
    // Shore: a thin contact line plus a band of spent breakers washing up the beach.
    float shore = 1.0 - smoothstep(0.0, 0.7, depth);
    float band = sin(depth * 7.0 + uTime * 1.4 + fn * 2.5) * 0.5 + 0.5;
    foam += shore * smoothstep(0.55, 0.9, band * (0.6 + fn * 0.6));
    foam += smoothstep(0.18, 0.02, depth) * smoothstep(0.25, 0.6, fn + 0.2) * 0.85;
#else
    foam += smoothstep(0.25, 0.0, depth) * 0.5 * fn;
    float splash = exp(-length(vGrid - uRipplePos.xz) * 0.45);
    foam += smoothstep(0.4, 0.8, fn + splash * 0.5) * splash;
#endif
    foam = clamp(foam, 0.0, 1.0) * (1.0 - smoothstep(150.0, 600.0, dist));
    // Lambertian white (albedo 0.85) under the key light and the sky.
    vec3 foamCol = (uLightColor * max(L.y, 0.0) / PI + uAmbient * 1.3) * 0.85;

    // Premultiplied: what the water adds, and how much of the seabed it hides.
    vec3 body = scatter * (1.0 - T) + causLight;
    col = refl * F + (body * (1.0 - F)) + glint;
    alpha = 1.0 - Tavg * (1.0 - F);
    col = mix(col, foamCol, foam);
    alpha = mix(alpha, 1.0, foam);
  } else {
    // Underside: Snell's window. Inside the critical angle we see the sky, outside a mirror of the deep.
    vec3 Rr = refract(-V, N, 1.333);
    vec3 deep = uScatter * (uLightColor * 0.4 + uAmbient * 2.2);
    if (dot(Rr, Rr) < 1e-4) {
      col = deep;
    } else {
      vec3 sky = textureCubeUV(envMap, Rr, 0.08).rgb * uEnvIntensity;
      col = mix(sky, deep, F);
    }
    alpha = 1.0;
  }

  gl_FragColor = vec4(col, alpha);
  #include <fog_fragment>
#ifdef USE_FOG
  gl_FragColor.a = mix(gl_FragColor.a, 1.0, fogFactor);
#endif
}
`;
