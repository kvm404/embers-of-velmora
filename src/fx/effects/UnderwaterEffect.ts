import * as THREE from 'three';
import { BlendFunction, Effect, EffectAttribute } from 'postprocessing';

const frag = /* glsl */`
uniform float uAmount;
uniform float uTime;
uniform vec3 uTint;
uniform sampler2D tCaustics;
uniform mat4 uProjInv;
uniform mat4 uCamWorld;
uniform float uWaterLevel;
uniform vec3 uLightColor;

void mainUv(inout vec2 uv) {
  if (uAmount > 0.001) {
    vec2 w = vec2(
      sin(uv.y * 21.0 + uTime * 1.9) + sin(uv.y * 9.0 - uTime * 1.1),
      cos(uv.x * 17.0 + uTime * 1.4) + cos(uv.x * 7.0 + uTime * 0.8)
    );
    uv += w * 0.0018 * uAmount;
  }
}

void mainImage(const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 outputColor) {
  if (uAmount < 0.001) { outputColor = inputColor; return; }
  vec3 c = inputColor.rgb;
  if (depth < 0.9999) {
    // Reconstruct the world position of the surface to project caustics onto it.
    vec4 vp = uProjInv * vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
    vp /= vp.w;
    vec3 wp = (uCamWorld * vec4(vp.xyz, 1.0)).xyz;
    float below = uWaterLevel - wp.y;
    if (below > 0.0) {
      // Upward-facing surfaces receive most light (normal from depth derivatives).
      vec3 n = normalize(cross(dFdx(wp), dFdy(wp)));
      float up = abs(n.y);
      vec2 cuv = wp.xz * 0.11;
      float c1 = texture2D(tCaustics, cuv + vec2(uTime * 0.031, uTime * 0.017)).r;
      float c2 = texture2D(tCaustics, cuv * 1.37 + vec2(-uTime * 0.022, uTime * 0.029)).r;
      float caus = min(c1, c2) * 3.2 + (c1 + c2) * 0.15;
      float dist = length(vp.xyz);
      caus *= exp(-below * 0.09) * exp(-dist * 0.045) * mix(0.35, 1.0, up);
      c += c * caus * uLightColor;
    }
  }
  // Absorption tint and a soft lens vignette.
  c *= mix(vec3(1.0), uTint, uAmount);
  float v = smoothstep(1.25, 0.25, length(uv - 0.5) * 1.7);
  c *= mix(1.0, v, 0.45 * uAmount);
  outputColor = vec4(c, inputColor.a);
}
`;

/**
 * Screen-space underwater look: wobbling refraction, caustics projected onto
 * submerged surfaces (world position reconstructed from depth), absorption tint
 * and vignette. The distance fog itself comes from Sky (it switches scene fog to
 * dense blue-green while `state.player.underwater`).
 */
export class UnderwaterEffect extends Effect {
  constructor(caustics: THREE.Texture) {
    super('UnderwaterEffect', frag, {
      blendFunction: BlendFunction.SRC,
      attributes: EffectAttribute.DEPTH,
      uniforms: new Map<string, THREE.Uniform>([
        ['uAmount', new THREE.Uniform(0)],
        ['uTime', new THREE.Uniform(0)],
        ['uTint', new THREE.Uniform(new THREE.Color(0.55, 0.9, 0.95))],
        ['tCaustics', new THREE.Uniform(caustics)],
        ['uProjInv', new THREE.Uniform(new THREE.Matrix4())],
        ['uCamWorld', new THREE.Uniform(new THREE.Matrix4())],
        ['uWaterLevel', new THREE.Uniform(0)],
        ['uLightColor', new THREE.Uniform(new THREE.Color(1, 1, 1))],
      ]),
    });
  }

  get amount(): THREE.Uniform<number> {
    return this.uniforms.get('uAmount') as THREE.Uniform<number>;
  }
}
