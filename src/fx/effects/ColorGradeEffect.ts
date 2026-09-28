import * as THREE from 'three';
import { BlendFunction, Effect } from 'postprocessing';

const frag = /* glsl */`
uniform vec3 uShadowTint;
uniform vec3 uHighlightTint;
uniform float uSaturation;
uniform float uContrast;
uniform float uLift;

void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
  // Runs after tone mapping: input is display-referred linear [0,1].
  vec3 g = pow(max(inputColor.rgb, 0.0), vec3(1.0 / 2.2));
  g = mix(g, g * g * (3.0 - 2.0 * g), uContrast);
  float l = dot(g, vec3(0.2126, 0.7152, 0.0722));
  vec3 tint = mix(uShadowTint, uHighlightTint, smoothstep(0.15, 0.75, l));
  g *= tint;
  g += uLift * (1.0 - g) * vec3(0.9, 1.0, 1.05) * (1.0 - smoothstep(0.0, 0.3, l));
  float l2 = dot(g, vec3(0.2126, 0.7152, 0.0722));
  g = mix(vec3(l2), g, uSaturation);
  outputColor = vec4(pow(clamp(g, 0.0, 1.0), vec3(2.2)), inputColor.a);
}
`;

/** Subtle filmic grade: teal shadows, warm highlights, gentle S-curve and saturation. */
export class ColorGradeEffect extends Effect {
  constructor() {
    super('ColorGradeEffect', frag, {
      blendFunction: BlendFunction.SRC,
      uniforms: new Map<string, THREE.Uniform>([
        ['uShadowTint', new THREE.Uniform(new THREE.Vector3(0.95, 1.0, 1.04))],
        ['uHighlightTint', new THREE.Uniform(new THREE.Vector3(1.04, 1.0, 0.94))],
        ['uSaturation', new THREE.Uniform(1.1)],
        ['uContrast', new THREE.Uniform(0.14)],
        ['uLift', new THREE.Uniform(0.012)],
      ]),
    });
  }
}
