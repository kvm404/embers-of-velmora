import * as THREE from 'three';

/**
 * Physically based single-scattering atmosphere (Rayleigh + Mie + ozone), after
 * Bruneton & Hillaire, with a cheap isotropic multiple-scattering term.
 *
 * - The transmittance LUT is integrated once on the CPU and uploaded as a texture.
 * - The sky-view LUT (radiance for every view direction) is rendered on the GPU
 *   each frame by `SKY_VIEW_LUT_FRAG` (tiny render target, ~0.1 ms).
 * - `skyRadiance()` is the CPU twin of that shader for the few directions the
 *   lighting needs every frame (fog colour, ambient, sun colour).
 *
 * Distances are in km. Output radiance is already in scene units, so the noon
 * zenith is about 1 and the horizon about 1.5 before tone mapping.
 */

export const ATMO = {
  Rg: 6360,
  Rt: 6420,
  rayleigh: [5.802e-3, 13.558e-3, 33.1e-3] as const,
  rayleighH: 8,
  // Humid tropical air: a bit more aerosol than the standard atmosphere.
  mieScatter: 3.6e-3,
  mieExtinct: 4.0e-3,
  mieH: 1.25,
  mieG: 0.8,
  ozone: [0.65e-3, 1.881e-3, 0.085e-3] as const,
  /** Viewer altitude (km) for the sky LUT. Slightly raised for a softer horizon. */
  viewAlt: 0.3,
  /** Multiple-scattering strength (isotropic approximation). */
  multi: 0.3,
};

/** Solar illuminance in sky units (so the LUT is directly scene radiance). */
export const SUN_ILLUMINANCE = 13;
/** Moon illuminance in sky units. Much brighter than physical so nights stay playable. */
export const MOON_ILLUMINANCE = 0.55;

export const TRANS_W = 256;
export const TRANS_H = 64;

const H_TOP = Math.sqrt(ATMO.Rt * ATMO.Rt - ATMO.Rg * ATMO.Rg);

function distToTop(r: number, mu: number): number {
  const disc = r * r * (mu * mu - 1) + ATMO.Rt * ATMO.Rt;
  return Math.max(0, -r * mu + Math.sqrt(Math.max(disc, 0)));
}

/** Integrate the transmittance LUT (Bruneton parametrisation). RGBA float data. */
export function buildTransmittanceLUT(): Float32Array {
  const out = new Float32Array(TRANS_W * TRANS_H * 4);
  const steps = 48;
  for (let j = 0; j < TRANS_H; j++) {
    const xr = j / (TRANS_H - 1);
    const rho = H_TOP * xr;
    const r = Math.sqrt(rho * rho + ATMO.Rg * ATMO.Rg);
    for (let i = 0; i < TRANS_W; i++) {
      const xmu = i / (TRANS_W - 1);
      const dMin = ATMO.Rt - r;
      const dMax = rho + H_TOP;
      const d = dMin + xmu * (dMax - dMin);
      const mu = d === 0 ? 1 : Math.max(-1, Math.min(1, (H_TOP * H_TOP - rho * rho - d * d) / (2 * r * d)));
      const len = distToTop(r, mu);
      const dt = len / steps;
      let odR = 0, odM = 0, odO = 0;
      for (let s = 0; s < steps; s++) {
        const t = (s + 0.5) * dt;
        const rs = Math.sqrt(r * r + t * t + 2 * r * mu * t);
        const h = Math.max(0, rs - ATMO.Rg);
        odR += Math.exp(-h / ATMO.rayleighH) * dt;
        odM += Math.exp(-h / ATMO.mieH) * dt;
        odO += Math.max(0, 1 - Math.abs(h - 25) / 15) * dt;
      }
      const k = (j * TRANS_W + i) * 4;
      for (let c = 0; c < 3; c++) {
        out[k + c] = Math.exp(-(ATMO.rayleigh[c] * odR + ATMO.mieExtinct * odM + ATMO.ozone[c] * odO));
      }
      out[k + 3] = 1;
    }
  }
  return out;
}

export function transmittanceTexture(data: Float32Array): THREE.DataTexture {
  const half = new Uint16Array(data.length);
  for (let i = 0; i < data.length; i++) half[i] = THREE.DataUtils.toHalfFloat(data[i]);
  const tex = new THREE.DataTexture(half, TRANS_W, TRANS_H, THREE.RGBAFormat, THREE.HalfFloatType);
  tex.magFilter = tex.minFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  tex.name = 'atmo.transmittance';
  return tex;
}

/**
 * CPU atmosphere evaluator. Allocation-free after construction.
 */
export class AtmosphereCPU {
  constructor(private readonly lut: Float32Array) {}

  /** Transmittance from radius r (km) along cos-zenith mu to space. Writes out[0..2]. */
  transmittance(r: number, mu: number, out: Float32Array | number[]): void {
    // Below the geometric horizon the ray hits the planet. Soften the terminator by ~0.6°.
    const muHorizon = -Math.sqrt(Math.max(0, 1 - (ATMO.Rg / r) ** 2));
    const vis = Math.min(1, Math.max(0, (mu - muHorizon) / 0.011 + 0.5));
    const muC = Math.max(mu, muHorizon + 1e-4);
    const rho = Math.sqrt(Math.max(r * r - ATMO.Rg * ATMO.Rg, 0));
    const d = distToTop(r, muC);
    const dMin = ATMO.Rt - r;
    const dMax = rho + H_TOP;
    const xmu = (d - dMin) / Math.max(dMax - dMin, 1e-6);
    const xr = rho / H_TOP;
    const fx = Math.min(Math.max(xmu, 0), 1) * (TRANS_W - 1);
    const fy = Math.min(Math.max(xr, 0), 1) * (TRANS_H - 1);
    const x0 = Math.min(Math.floor(fx), TRANS_W - 2), y0 = Math.min(Math.floor(fy), TRANS_H - 2);
    const tx = fx - x0, ty = fy - y0;
    const L = this.lut;
    for (let c = 0; c < 3; c++) {
      const a = L[(y0 * TRANS_W + x0) * 4 + c], b = L[(y0 * TRANS_W + x0 + 1) * 4 + c];
      const e = L[((y0 + 1) * TRANS_W + x0) * 4 + c], f = L[((y0 + 1) * TRANS_W + x0 + 1) * 4 + c];
      out[c] = ((a + (b - a) * tx) * (1 - ty) + (e + (f - e) * tx) * ty) * vis;
    }
  }

  private readonly tA = new Float32Array(3);
  private readonly tB = new Float32Array(3);

  /**
   * Sky radiance seen from the viewer for direction (dx,dy,dz) (dy >= 0), lit by
   * the sun and the moon. Mirrors SKY_VIEW_LUT_FRAG. Writes out[0..2].
   */
  skyRadiance(
    dx: number, dy: number, dz: number,
    sun: THREE.Vector3, sunIllum: number,
    moon: THREE.Vector3, moonIllum: number,
    out: Float32Array | number[],
  ): void {
    const steps = 20;
    const r0 = ATMO.Rg + ATMO.viewAlt;
    const y = Math.max(dy, 0.0);
    const tMax = distToTop(r0, y);
    let Lr = 0, Lg = 0, Lb = 0;
    let Tr = 1, Tg = 1, Tb = 1;
    const cosSun = dx * sun.x + y * sun.y + dz * sun.z;
    const cosMoon = dx * moon.x + y * moon.y + dz * moon.z;
    const pRs = rayleighPhase(cosSun), pMs = miePhase(cosSun);
    const pRm = rayleighPhase(cosMoon), pMm = miePhase(cosMoon);
    let tPrev = 0;
    for (let i = 0; i < steps; i++) {
      const tn = (i + 1) / steps;
      const t1 = tMax * tn * tn;
      const tm = (tPrev + t1) * 0.5;
      const dt = t1 - tPrev;
      tPrev = t1;
      // Sample position (origin at (0, r0, 0)).
      const px = dx * tm, py = r0 + y * tm, pz = dz * tm;
      const r = Math.sqrt(px * px + py * py + pz * pz);
      const h = Math.max(0, r - ATMO.Rg);
      const dR = Math.exp(-h / ATMO.rayleighH);
      const dM = Math.exp(-h / ATMO.mieH);
      const dO = Math.max(0, 1 - Math.abs(h - 25) / 15);
      const eR = ATMO.rayleigh[0] * dR + ATMO.mieExtinct * dM + ATMO.ozone[0] * dO;
      const eG = ATMO.rayleigh[1] * dR + ATMO.mieExtinct * dM + ATMO.ozone[1] * dO;
      const eB = ATMO.rayleigh[2] * dR + ATMO.mieExtinct * dM + ATMO.ozone[2] * dO;
      const muS = (px * sun.x + py * sun.y + pz * sun.z) / r;
      const muM = (px * moon.x + py * moon.y + pz * moon.z) / r;
      this.transmittance(r, muS, this.tA);
      this.transmittance(r, muM, this.tB);
      const msS = multiScatter(muS) * sunIllum;
      const msM = multiScatter(muM) * moonIllum;
      const mie = ATMO.mieScatter * dM;
      for (let c = 0; c < 3; c++) {
        const ray = ATMO.rayleigh[c] * dR;
        const scat =
          (ray * pRs + mie * pMs) * this.tA[c] * sunIllum +
          (ray * pRm + mie * pMm) * this.tB[c] * moonIllum +
          (ray + mie) * (msS + msM);
        const ext = c === 0 ? eR : c === 1 ? eG : eB;
        const stepT = Math.exp(-ext * dt);
        const integ = (scat - scat * stepT) / Math.max(ext, 1e-7);
        if (c === 0) { Lr += Tr * integ; Tr *= stepT; }
        else if (c === 1) { Lg += Tg * integ; Tg *= stepT; }
        else { Lb += Tb * integ; Tb *= stepT; }
      }
    }
    out[0] = Lr + NIGHT_AIRGLOW[0];
    out[1] = Lg + NIGHT_AIRGLOW[1];
    out[2] = Lb + NIGHT_AIRGLOW[2];
  }
}

/** Faint base glow so a moonless night is not pitch black. */
export const NIGHT_AIRGLOW = [0.0012, 0.0022, 0.0048] as const;

function rayleighPhase(c: number): number {
  return (3 / (16 * Math.PI)) * (1 + c * c);
}

function miePhase(c: number): number {
  // Cornette-Shanks.
  const g = ATMO.mieG;
  const g2 = g * g;
  const k = 3 / (8 * Math.PI) * (1 - g2) / (2 + g2);
  return k * (1 + c * c) / Math.pow(Math.max(1 + g2 - 2 * g * c, 1e-4), 1.5);
}

/** Isotropic multiple-scattering source (per unit scattering coefficient). */
function multiScatter(mu: number): number {
  const s = Math.min(1, Math.max(0, (mu + 0.22) / 0.5));
  return ATMO.multi * s * s * (3 - 2 * s) * (1 / (4 * Math.PI));
}

/* ─────────────────────────────── GLSL ─────────────────────────────── */

/** Shared GLSL: constants, transmittance lookup and phase functions. */
export const ATMO_COMMON_GLSL = /* glsl */`
const float Rg = ${ATMO.Rg.toFixed(1)};
const float Rt = ${ATMO.Rt.toFixed(1)};
const vec3 BETA_R = vec3(${ATMO.rayleigh.map((v) => v.toExponential(4)).join(', ')});
const float H_R = ${ATMO.rayleighH.toFixed(3)};
const float BETA_MS = ${ATMO.mieScatter.toExponential(4)};
const float BETA_ME = ${ATMO.mieExtinct.toExponential(4)};
const float H_M = ${ATMO.mieH.toFixed(3)};
const float MIE_G = ${ATMO.mieG.toFixed(3)};
const vec3 BETA_O = vec3(${ATMO.ozone.map((v) => v.toExponential(4)).join(', ')});
const float VIEW_ALT = ${ATMO.viewAlt.toFixed(3)};
const float MULTI = ${ATMO.multi.toFixed(3)};
const float H_TOP = ${H_TOP.toFixed(4)};
const float PI = 3.14159265359;

uniform sampler2D tTransmittance;

float distToTop(float r, float mu) {
  float disc = r * r * (mu * mu - 1.0) + Rt * Rt;
  return max(0.0, -r * mu + sqrt(max(disc, 0.0)));
}

vec3 transmittanceToSpace(float r, float mu) {
  float muH = -sqrt(max(0.0, 1.0 - (Rg / r) * (Rg / r)));
  float vis = clamp((mu - muH) / 0.011 + 0.5, 0.0, 1.0);
  mu = max(mu, muH + 1e-4);
  float rho = sqrt(max(r * r - Rg * Rg, 0.0));
  float d = distToTop(r, mu);
  float dMin = Rt - r;
  float dMax = rho + H_TOP;
  float xmu = (d - dMin) / max(dMax - dMin, 1e-6);
  float xr = rho / H_TOP;
  vec2 uv = vec2(
    0.5 / ${TRANS_W.toFixed(1)} + clamp(xmu, 0.0, 1.0) * (1.0 - 1.0 / ${TRANS_W.toFixed(1)}),
    0.5 / ${TRANS_H.toFixed(1)} + clamp(xr, 0.0, 1.0) * (1.0 - 1.0 / ${TRANS_H.toFixed(1)})
  );
  return texture2D(tTransmittance, uv).rgb * vis;
}

float rayleighPhase(float c) { return 3.0 / (16.0 * PI) * (1.0 + c * c); }
float miePhase(float c) {
  float g2 = MIE_G * MIE_G;
  float k = 3.0 / (8.0 * PI) * (1.0 - g2) / (2.0 + g2);
  return k * (1.0 + c * c) / pow(max(1.0 + g2 - 2.0 * MIE_G * c, 1e-4), 1.5);
}
float multiScatter(float mu) {
  float s = clamp((mu + 0.22) / 0.5, 0.0, 1.0);
  return MULTI * s * s * (3.0 - 2.0 * s) / (4.0 * PI);
}
`;

/** Sky-view LUT: u = azimuth (atan(z, x)), v = sqrt(elevation / (pi/2)). */
export const SKY_VIEW_LUT_FRAG = /* glsl */`
${ATMO_COMMON_GLSL}
uniform vec3 uSunDir;
uniform vec3 uMoonDir;
uniform float uSunIllum;
uniform float uMoonIllum;
varying vec2 vUv;

void main() {
  float phi = (vUv.x - 0.5) * 2.0 * PI;
  float el = vUv.y * vUv.y * 0.5 * PI;
  vec3 dir = vec3(cos(el) * cos(phi), sin(el), cos(el) * sin(phi));
  float r0 = Rg + VIEW_ALT;
  float tMax = distToTop(r0, dir.y);
  float cS = dot(dir, uSunDir), cM = dot(dir, uMoonDir);
  float pRs = rayleighPhase(cS), pMs = miePhase(cS);
  float pRm = rayleighPhase(cM), pMm = miePhase(cM);
  vec3 L = vec3(0.0), T = vec3(1.0);
  float tPrev = 0.0;
  const int STEPS = 28;
  for (int i = 0; i < STEPS; i++) {
    float tn = float(i + 1) / float(STEPS);
    float t1 = tMax * tn * tn;
    float tm = 0.5 * (tPrev + t1);
    float dt = t1 - tPrev;
    tPrev = t1;
    vec3 p = vec3(0.0, r0, 0.0) + dir * tm;
    float r = length(p);
    float h = max(0.0, r - Rg);
    float dR = exp(-h / H_R), dM = exp(-h / H_M);
    float dO = max(0.0, 1.0 - abs(h - 25.0) / 15.0);
    vec3 ext = BETA_R * dR + BETA_ME * dM + BETA_O * dO;
    vec3 up = p / r;
    float muS = dot(up, uSunDir), muM = dot(up, uMoonDir);
    vec3 tS = transmittanceToSpace(r, muS) * uSunIllum;
    vec3 tMo = transmittanceToSpace(r, muM) * uMoonIllum;
    vec3 ray = BETA_R * dR;
    float mie = BETA_MS * dM;
    vec3 scat = (ray * pRs + mie * pMs) * tS + (ray * pRm + mie * pMm) * tMo
              + (ray + mie) * (multiScatter(muS) * uSunIllum + multiScatter(muM) * uMoonIllum);
    vec3 stepT = exp(-ext * dt);
    L += T * (scat - scat * stepT) / max(ext, vec3(1e-7));
    T *= stepT;
  }
  gl_FragColor = vec4(L + vec3(${NIGHT_AIRGLOW.join(', ')}), 1.0);
}
`;

/** GLSL helper to read the sky-view LUT (needs `uniform sampler2D tSkyLUT`). */
export const SKY_LUT_SAMPLE_GLSL = /* glsl */`
vec3 sampleSkyLUT(sampler2D lut, vec3 d) {
  float el = asin(clamp(d.y, 0.0, 1.0));
  float v = sqrt(el / 1.5707963);
  float u = atan(d.z, d.x) / 6.2831853 + 0.5;
  return texture2D(lut, vec2(u, v)).rgb;
}
`;
