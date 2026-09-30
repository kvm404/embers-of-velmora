import { SKY_LUT_SAMPLE_GLSL } from './Atmosphere';

/**
 * Sky dome: samples the sky-view LUT and composites the sun disc, a phased moon,
 * twinkling stars with a faint milky way, and two cloud layers (puffy cumulus and
 * high cirrus) that follow the wind. Near the horizon it blends into the scene
 * fog colour, so fogged terrain and the ocean meet the sky without a seam.
 *
 * Rendered as a unit sphere around the camera at the far plane, after the opaque
 * geometry (renderOrder), so early-z skips pixels that terrain already covers.
 * The ENV_PASS define builds the variant used for the PMREM environment
 * (no sun disc or stars, and a ground colour below the horizon).
 */

export const SKY_VERT = /* glsl */`
varying vec3 vDir;
void main() {
  vDir = position;
  vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
  gl_Position = vec4(p.xy, p.w * 0.99999, p.w);
}
`;

/** Cloud functions shared by the sky dome and (cheaply) by water reflections. */
export const CLOUDS_GLSL = /* glsl */`
uniform sampler2D tNoise;
uniform sampler2D tCloud;
uniform float uCloudCover;
uniform float uOvercast;
uniform vec2 uWind;
uniform float uCloudTime;
uniform vec2 uCloudDrift; // accumulated wind displacement (integrated on the CPU)
uniform vec3 uCloudLightDir;
uniform vec3 uCloudLightColor;
uniform vec3 uCirrusLightColor;
uniform vec3 uCloudAmbient;

const float CLOUD_PLANET = 40.0; // fake planet radius (km) so layers curve into the horizon

float rayShell(vec3 d, float alt) {
  float camY = cameraPosition.y * 0.001;
  float b = (CLOUD_PLANET + camY) * d.y;
  float c = (CLOUD_PLANET + camY) * (CLOUD_PLANET + camY) - (CLOUD_PLANET + alt) * (CLOUD_PLANET + alt);
  return -b + sqrt(max(b * b - c, 0.0));
}

float remapc(float v, float a, float b) { return clamp((v - a) / max(b - a, 1e-4), 0.0, 1.0); }

// p in km on the cloud layer. tCloud: R Perlin-Worley shape, G Worley detail, B coverage map, A cirrus fBm.
float cumulusDensity(vec2 p) {
  vec2 w = uCloudDrift * 0.007;
  vec2 q = (p + w) / 9.0;
  float cov = clamp(uCloudCover + (texture2D(tCloud, q * 0.21 + 0.31).b - 0.5) * 0.55, 0.0, 1.0);
  float shape = texture2D(tCloud, q).r;
  float d = remapc(shape, 1.0 - cov * 1.2 - 0.2, 1.0);
  // Detail erodes the edges into puffs; it drifts a little against the wind so clouds evolve.
  float det = texture2D(tCloud, q * 3.3 - w * 0.02 + vec2(0.0, uCloudTime * 0.0004)).g;
  d = remapc(d, det * 0.3, 1.0);
  return clamp(d * (1.8 + uOvercast), 0.0, 1.0);
}

float cirrusDensity(vec2 p) {
  vec2 w = uCloudDrift * 0.012;
  vec2 dirW = normalize(uWind + vec2(1e-4));
  mat2 toWind = mat2(dirW.x, -dirW.y, dirW.y, dirW.x);
  vec2 q = toWind * ((p + w) / 32.0);
  q = vec2(q.x * 0.35, q.y * 1.5);
  float n = texture2D(tCloud, q).a * 0.65 + texture2D(tCloud, q * vec2(2.1, 2.7) + 0.37).a * 0.35;
  float mask = texture2D(tCloud, (p + w) / 70.0 + 0.5).b;
  return smoothstep(0.55, 0.92, n) * smoothstep(0.35, 0.75, mask) * (0.5 + 0.5 * uCloudCover) * (1.0 - uOvercast);
}

float hgPhase(float c, float g) {
  float g2 = g * g;
  return (1.0 - g2) / (4.0 * 3.14159265 * pow(max(1.0 + g2 - 2.0 * g * c, 1e-4), 1.5));
}

// Premultiplied cloud colour + alpha along direction d.
vec4 skyClouds(vec3 d, vec3 horizonCol) {
  if (d.y < 0.0) return vec4(0.0);
  vec4 acc = vec4(0.0);
  float cosT = dot(d, uCloudLightDir);
  vec2 l2 = normalize(uCloudLightDir.xz + vec2(1e-4));

  // High cirrus (8 km): thin, bright, catches the last light of sunset.
  float tc = rayShell(d, 8.0);
  vec3 pc = vec3(0.0, cameraPosition.y * 0.001, 0.0) + d * tc;
  float ci = cirrusDensity(pc.xz);
  float fadeC = exp(-tc * 0.012);
  vec3 cirrusCol = uCloudAmbient * 0.9 + uCirrusLightColor * (0.55 + 3.5 * hgPhase(cosT, 0.6));
  float aC = ci * 0.55 * fadeC;
  acc = vec4(cirrusCol * aC, aC);

  // Cumulus (1.6 km).
  float t = rayShell(d, 1.6);
  vec3 p = vec3(0.0, cameraPosition.y * 0.001, 0.0) + d * t;
  float dens = cumulusDensity(p.xz);
  if (dens > 0.002) {
    float towardLight = cumulusDensity(p.xz + l2 * 0.45);
    float shadow = exp(-towardLight * (2.4 + 2.0 * uOvercast));
    float powder = 1.0 - exp(-dens * 3.0);
    float phase = 0.55 + 3.2 * hgPhase(cosT, 0.55) + 0.4 * hgPhase(cosT, -0.25);
    vec3 lit = uCloudLightColor * shadow * phase * mix(0.6, 1.0, powder);
    // Silver lining on thin edges toward the light.
    lit += uCloudLightColor * pow(max(cosT, 0.0), 10.0) * (1.0 - dens) * 2.2;
    vec3 amb = uCloudAmbient * mix(1.05, 0.6, dens * (0.6 + 0.4 * uOvercast));
    vec3 col = amb + lit;
    // Rain clouds: grey, flat and dark underneath.
    col = mix(col, vec3(dot(col, vec3(0.2126, 0.7152, 0.0722))) * vec3(0.92, 0.95, 1.0), uOvercast * 0.85);
    col *= mix(1.0, 0.5 - 0.15 * dens, uOvercast);
    float fade = exp(-t * 0.028);
    col = mix(horizonCol, col, fade);
    float a = dens * smoothstep(0.0, 0.04, d.y) * mix(0.35, 1.0, fade);
    acc = vec4(col * a, a) + acc * (1.0 - a);
  }
  return acc;
}
`;

export const SKY_FRAG = /* glsl */`
uniform sampler2D tSkyLUT;
uniform vec3 uSunDir;
uniform vec3 uMoonDir;
uniform vec3 uSunDiscColor;
uniform float uMoonBrightness;
uniform mat3 uStarRot;
uniform float uStarBrightness;
uniform float uTime;
uniform vec3 uFogColor;
uniform vec3 uFogSunColor;
uniform vec3 uFogSunDir;
uniform float uFogSunExp;
uniform float uFlash;
uniform vec3 uGroundColor;
uniform vec3 uEnvFloor;
varying vec3 vDir;

${SKY_LUT_SAMPLE_GLSL}
${CLOUDS_GLSL}

float hash13(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}
vec3 hash33(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.xxy + p.yxx) * p.zyx);
}

vec3 starField(vec3 d) {
  vec3 p = uStarRot * d;
  vec3 col = vec3(0.0);
  // Two scales: many faint stars and a few bright ones.
  for (int layer = 0; layer < 2; layer++) {
    float scale = layer == 0 ? 210.0 : 90.0;
    float thresh = layer == 0 ? 0.972 : 0.988;
    vec3 q = p * scale;
    vec3 id = floor(q);
    vec3 f = fract(q) - 0.5;
    float h = hash13(id + float(layer) * 17.0);
    if (h > thresh) {
      vec3 off = (hash33(id) - 0.5) * 0.5;
      float dd = length(f - off);
      float px = fwidth(q.x) + fwidth(q.y);
      float r = max(0.12, px * 0.9);
      float b = smoothstep(r, r * 0.25, dd) * pow((h - thresh) / (1.0 - thresh), 3.0);
      b *= 0.65 + 0.35 * sin(uTime * (2.0 + h * 7.0) + h * 91.0);
      vec3 tint = mix(vec3(0.75, 0.85, 1.0), vec3(1.0, 0.85, 0.7), hash13(id + 7.0));
      col += tint * b * (layer == 0 ? 1.4 : 4.0);
    }
  }
  // Milky way: a soft band with dust lanes.
  vec3 bandN = normalize(vec3(0.3, 0.2, 0.93));
  float band = exp(-pow(dot(p, bandN) / 0.2, 2.0));
  vec2 bp = vec2(atan(p.z, p.x), p.y) * vec2(1.3, 2.6);
  float neb = texture2D(tNoise, bp * 0.25).r;
  float dust = texture2D(tNoise, bp * 0.7 + 0.3).g;
  col += vec3(0.55, 0.62, 0.85) * band * smoothstep(0.35, 0.75, neb) * (0.35 + 0.65 * smoothstep(0.55, 0.3, dust)) * 0.09;
  return col;
}

vec3 moonDisc(vec3 d) {
  const float R = 0.028;
  float c = dot(d, uMoonDir);
  float glow = pow(max(c, 0.0), 900.0) * 0.08 + pow(max(c, 0.0), 60.0) * 0.012;
  vec3 halo = vec3(0.6, 0.7, 0.9) * glow * uMoonBrightness;
  if (c < cos(R * 1.1)) return halo;
  vec3 T = normalize(cross(uMoonDir, vec3(0.0, 1.0, 0.0)));
  vec3 B = cross(T, uMoonDir);
  vec2 l = vec2(dot(d, T), dot(d, B)) / R;
  float rr = dot(l, l);
  float edge = 1.0 - smoothstep(0.92, 1.0, sqrt(rr));
  if (edge <= 0.0) return halo;
  float z = sqrt(max(1.0 - rr, 0.0));
  vec3 n = T * l.x + B * l.y - uMoonDir * z;
  float lit = smoothstep(-0.05, 0.12, dot(n, uSunDir));
  float maria = texture2D(tNoise, l * 0.18 + 0.4).r;
  float craters = texture2D(tNoise, l * 0.5 + 0.1).b;
  float albedo = 0.62 - smoothstep(0.45, 0.62, maria) * 0.22 + craters * 0.08;
  vec3 moon = vec3(1.0, 0.97, 0.92) * albedo * (lit + 0.012) * 1.6;
  return mix(halo, moon * uMoonBrightness + halo, edge);
}

vec3 sunDisc(vec3 d) {
  const float R = 0.0105;
  float c = dot(d, uSunDir);
  if (c < cos(R * 1.5)) return vec3(0.0);
  float ang = acos(clamp(c, -1.0, 1.0)) / R;
  float disc = 1.0 - smoothstep(0.85, 1.0, ang);
  float limb = pow(max(1.0 - ang * ang, 0.0), 0.4);
  return uSunDiscColor * disc * mix(0.5, 1.0, limb);
}

vec3 fogColorFor(vec3 d) {
  return uFogColor + uFogSunColor * pow(max(dot(d, uFogSunDir), 0.0), uFogSunExp);
}

void main() {
  vec3 d = normalize(vDir);
  vec3 horizon = fogColorFor(d);
  vec3 col;
  if (d.y >= 0.0) {
    col = sampleSkyLUT(tSkyLUT, d);
    // Storm: desaturate and darken the clear-sky gradient.
    float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
    col = mix(col, vec3(lum) * vec3(0.78, 0.82, 0.88), uOvercast * 0.85);
#ifndef ENV_PASS
    float night = uStarBrightness;
    if (night > 0.001) col += starField(d) * night;
    col += moonDisc(d);
    col += sunDisc(d) * (1.0 - uOvercast);
#endif
    vec4 clouds = skyClouds(d, horizon);
    col = col * (1.0 - clouds.a) + clouds.rgb;
    // Horizon haze meets the fog colour exactly at the horizon.
    float hb = pow(1.0 - clamp(d.y / 0.1, 0.0, 1.0), 5.0);
    col = mix(col, horizon, hb);
  } else {
#ifdef ENV_PASS
    col = mix(horizon, uGroundColor, smoothstep(0.0, -0.2, d.y));
#else
    col = horizon;
#endif
  }
  col += vec3(0.75, 0.8, 1.0) * uFlash * (0.6 + 0.4 * max(d.y, 0.0));
#ifdef ENV_PASS
  // Night floor for image-based lighting (starlight/airglow), brighter from above.
  col += uEnvFloor * (0.45 + 0.55 * clamp(d.y * 0.5 + 0.5, 0.0, 1.0));
#endif
  gl_FragColor = vec4(col, 1.0);
}
`;
