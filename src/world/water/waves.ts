/**
 * Gerstner wave set shared by the ocean vertex/fragment shaders and the CPU
 * `waterHeightAt` query, so what the player swims in matches what is drawn.
 *
 * Each wave i displaces a surface point p (xz, metres) at time t by
 *   theta = k (D . p) - w t + phase
 *   dx,dz = D * (c / k) * cos(theta)      (c = choppiness, sum of c < 1: no loops)
 *   dy    = A * sin(theta)
 * with the deep-water dispersion w = sqrt(g k). Amplitudes are scaled by
 * `scale` (weather) and by a shore factor from the water depth, identically on
 * the GPU and the CPU.
 */

export interface Wave {
  /** Unit direction of travel (xz). */
  dx: number; dz: number;
  /** Wavenumber 2pi/lambda (rad/m). */
  k: number;
  /** Angular frequency (rad/s). */
  w: number;
  /** Amplitude (m). */
  a: number;
  /** Choppiness: horizontal displacement is D * c / k. */
  c: number;
  phase: number;
}

/** Main swell travels roughly north (-z), slightly west, so it rolls onto the spawn beach. */
const SWELL_DEG = -100;
const SPEC: Array<[lambda: number, amp: number, angle: number, chop: number]> = [
  [62, 0.34, 0, 0.1],
  [38, 0.21, 21, 0.1],
  [24, 0.13, -33, 0.09],
  [15, 0.075, 12, 0.08],
  [9.5, 0.045, -54, 0.07],
  [6.1, 0.028, 66, 0.06],
  [3.7, 0.016, -18, 0.05],
  [2.3, 0.009, 41, 0.04],
];

export const WAVES: Wave[] = SPEC.map(([lambda, a, ang, c], i) => {
  const rad = ((SWELL_DEG + ang) * Math.PI) / 180;
  const k = (2 * Math.PI) / lambda;
  return {
    dx: Math.cos(rad), dz: Math.sin(rad), k, w: Math.sqrt(9.81 * k), a, c,
    phase: i * 1.7,
  };
});

/** Amplitude factor from local water depth (m). Waves shrink in the shallows and die on land. */
export function shoreFactor(depth: number): number {
  const t = Math.min(1, Math.max(0, (depth - 0.2) / 7));
  return 0.18 + 0.82 * t * t * (3 - 2 * t);
}

export const SHORE_FACTOR_GLSL = /* glsl */`
float shoreFactor(float depth) { return 0.18 + 0.82 * smoothstep(0.2, 7.2, depth); }
`;

/**
 * GLSL: `vec3 gerstner(vec2 p, float t, float amp, float lodSpacing, out vec3 nrm)` returns the
 * displacement; `nrm` gets the (unnormalised) surface normal, and `1.0 - nrm.y` doubles as a crest
 * (Jacobian) measure for foam. The wave table is baked in as constants.
 * `lodSpacing` fades waves shorter than ~4 grid cells so a coarse mesh doesn't alias.
 */
export function gerstnerGLSL(): string {
  const f = (v: number) => v.toFixed(6);
  const blocks = WAVES.map((wv) => /* glsl */`
  {
    const vec2 D = vec2(${f(wv.dx)}, ${f(wv.dz)});
    const float K = ${f(wv.k)};
    float fade = 1.0 - smoothstep(0.12, 0.3, lodSpacing * K / 6.2831853);
    float th = K * dot(D, p) - ${f(wv.w)} * t + ${f(wv.phase)};
    float s = sin(th), c = cos(th);
    float a = ${f(wv.a)} * amp * fade;
    float ch = ${f(wv.c)} * amp * fade;
    disp += vec3(D.x * ch / K * c, a * s, D.y * ch / K * c);
    nrm.x -= D.x * K * a * c; nrm.z -= D.y * K * a * c; nrm.y -= ch * s;
  }`).join('');
  return /* glsl */`
vec3 gerstner(vec2 p, float t, float amp, float lodSpacing, out vec3 nrm) {
  vec3 disp = vec3(0.0);
  nrm = vec3(0.0, 1.0, 0.0);${blocks}
  return disp;
}
`;
}

/**
 * CPU height of the displaced surface above sea level at world (x, z).
 * Gerstner moves points sideways, so we solve p + D(p) = (x, z) with a few
 * fixed-point iterations, then return the vertical displacement at p.
 */
export function gerstnerHeight(x: number, z: number, t: number, amp: number): number {
  let px = x, pz = z;
  for (let it = 0; it < 3; it++) {
    let ox = 0, oz = 0;
    for (const wv of WAVES) {
      const th = wv.k * (wv.dx * px + wv.dz * pz) - wv.w * t + wv.phase;
      const h = (wv.c * amp / wv.k) * Math.cos(th);
      ox += wv.dx * h;
      oz += wv.dz * h;
    }
    px = x - ox;
    pz = z - oz;
  }
  let y = 0;
  for (const wv of WAVES) {
    y += wv.a * amp * Math.sin(wv.k * (wv.dx * px + wv.dz * pz) - wv.w * t + wv.phase);
  }
  return y;
}
