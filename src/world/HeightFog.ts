import * as THREE from 'three';

/**
 * Global upgrade of three's fog chunks: exponential-squared distance fog with
 * an analytic height falloff (thick low over the sea, clear up the volcano),
 * a floor for very long rays (the horizon always hazes out), and a warm
 * in-scattering lobe toward the sun.
 *
 * It is applied by patching `THREE.ShaderChunk` at import time (Sky imports this
 * module), so every material that includes `<fog_pars_*>` / `<fog_*>` gets it:
 * built-in materials and any ShaderMaterial with `fog: true` whose uniforms merge
 * `THREE.UniformsLib.fog`. The extra uniforms hold `Float32Array` values;
 * `UniformsUtils.clone` keeps those by reference, so every material sees Sky's
 * per-frame updates without extra bookkeeping.
 *
 * Materials whose uniforms were built before this patch still compile: the extra
 * uniforms read as zero, which reduces exactly to stock `FogExp2`.
 */

/** Shared fog values (written by Sky every frame). */
export const fogShared = {
  /** World-space direction toward the sun (or moon at night). */
  sunDir: new Float32Array([0, 1, 0]),
  /** Colour added to the fog when looking toward `sunDir` (linear HDR). */
  sunColor: new Float32Array([0, 0, 0]),
  /** x: reference height (m), y: height falloff (1/m, 0 = uniform), z: sun lobe exponent, w: long-ray floor. */
  params: new Float32Array([0, 0, 8, 0]),
};

const parsVertex = /* glsl */`
#ifdef USE_FOG
	varying float vFogDepth;
	varying vec3 vFogWorldPos;
#endif
`;

const vertex = /* glsl */`
#ifdef USE_FOG
	vFogDepth = - mvPosition.z;
	// World position from the view-space position (viewMatrix is rigid: R | t).
	vFogWorldPos = transpose( mat3( viewMatrix ) ) * ( mvPosition.xyz - viewMatrix[ 3 ].xyz );
#endif
`;

const parsFragment = /* glsl */`
#ifdef USE_FOG
	uniform vec3 fogColor;
	uniform vec3 fogSunDir;
	uniform vec3 fogSunColor;
	uniform vec4 fogHeight;
	varying float vFogDepth;
	varying vec3 vFogWorldPos;
	#ifdef FOG_EXP2
		uniform float fogDensity;
	#else
		uniform float fogNear;
		uniform float fogFar;
	#endif
#endif
`;

const fragment = /* glsl */`
#ifdef USE_FOG
	#ifdef FOG_EXP2
		vec3 fogRay = vFogWorldPos - cameraPosition;
		float fogDist = length( fogRay );
		float fogHeightTerm = 1.0;
		if ( fogHeight.y > 0.0 ) {
			float fogE0 = exp( - fogHeight.y * ( cameraPosition.y - fogHeight.x ) );
			float fogDy = fogRay.y * fogHeight.y;
			fogHeightTerm = abs( fogDy ) > 1e-4 ? fogE0 * ( 1.0 - exp( - fogDy ) ) / fogDy : fogE0;
		}
		fogHeightTerm = min( fogHeightTerm + fogHeight.w, 8.0 );
		float fogFactor = 1.0 - exp( - fogDensity * fogDensity * fogDist * fogDist * fogHeightTerm );
		vec3 fogCol = fogColor + fogSunColor * pow( max( dot( fogRay / max( fogDist, 1e-4 ), fogSunDir ), 0.0 ), max( fogHeight.z, 1.0 ) );
	#else
		float fogFactor = smoothstep( fogNear, fogFar, vFogDepth );
		vec3 fogCol = fogColor;
	#endif
	gl_FragColor.rgb = mix( gl_FragColor.rgb, fogCol, fogFactor );
#endif
`;

let installed = false;

/** Idempotent. Called at module load (below); exported for explicitness in tests. */
export function installHeightFog(): void {
  if (installed) return;
  installed = true;
  const chunks = THREE.ShaderChunk as unknown as Record<string, string>;
  chunks.fog_pars_vertex = parsVertex;
  chunks.fog_vertex = vertex;
  chunks.fog_pars_fragment = parsFragment;
  chunks.fog_fragment = fragment;

  const extra = () => ({
    fogSunDir: { value: fogShared.sunDir },
    fogSunColor: { value: fogShared.sunColor },
    fogHeight: { value: fogShared.params },
  });
  Object.assign(THREE.UniformsLib.fog, extra());
  for (const shader of Object.values(THREE.ShaderLib)) {
    if (shader.uniforms && 'fogColor' in shader.uniforms) Object.assign(shader.uniforms, extra());
  }
}

installHeightFog();
