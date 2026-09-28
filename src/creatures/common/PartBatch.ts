import * as THREE from 'three';

const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);

/**
 * One InstancedMesh per rigid body part (a crab leg segment, a boar head...).
 * Every creature of a species owns fixed slots in its species' batches, so a
 * whole population of articulated creatures costs one draw call per part type.
 *
 * Each instance also has a `flash` value (0..1) that adds a red emissive glow
 * for hit reactions, and an optional tint through `instanceColor`.
 */
export class PartBatch {
  readonly mesh: THREE.InstancedMesh;
  private readonly flash: THREE.InstancedBufferAttribute;
  private next = 0;
  private dirtyM = false;
  private dirtyF = false;
  private dirtyC = false;

  constructor(
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    readonly capacity: number,
    opts: { shadow?: boolean; tint?: boolean; name?: string } = {},
  ) {
    const flash = new THREE.InstancedBufferAttribute(new Float32Array(capacity), 1);
    flash.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('iFlash', flash);
    this.flash = flash;
    this.mesh = new THREE.InstancedMesh(geometry, material, capacity);
    this.mesh.name = opts.name ?? 'creature-part';
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false; // instances move every frame; bounds would be stale
    this.mesh.castShadow = opts.shadow ?? true;
    this.mesh.receiveShadow = true;
    for (let i = 0; i < capacity; i++) this.mesh.setMatrixAt(i, ZERO);
    if (opts.tint) {
      const white = new THREE.Color(1, 1, 1);
      for (let i = 0; i < capacity; i++) this.mesh.setColorAt(i, white);
      this.mesh.instanceColor!.setUsage(THREE.DynamicDrawUsage);
    }
  }

  alloc(): number {
    if (this.next >= this.capacity) throw new Error(`[creatures] batch ${this.mesh.name} is full`);
    return this.next++;
  }

  set(slot: number, m: THREE.Matrix4): void {
    this.mesh.setMatrixAt(slot, m);
    this.dirtyM = true;
  }

  hide(slot: number): void {
    this.mesh.setMatrixAt(slot, ZERO);
    this.dirtyM = true;
  }

  setFlash(slot: number, v: number): void {
    if (this.flash.array[slot] === v) return;
    this.flash.array[slot] = v;
    this.dirtyF = true;
  }

  setColor(slot: number, c: THREE.Color): void {
    this.mesh.setColorAt(slot, c);
    this.dirtyC = true;
  }

  commit(): void {
    if (this.dirtyM) this.mesh.instanceMatrix.needsUpdate = true;
    if (this.dirtyF) this.flash.needsUpdate = true;
    if (this.dirtyC && this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    this.dirtyM = this.dirtyF = this.dirtyC = false;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.dispose();
  }
}

/**
 * Adds per-instance hit flash (red emissive) to a standard material. Optional
 * `swim` adds a travelling body wave along +z for fish (uniform time, per-instance phase).
 */
export function creatureMaterial(
  params: THREE.MeshStandardMaterialParameters,
  opts: { swim?: { time: { value: number }; amplitude: number; frequency: number } } = {},
): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, metalness: 0, ...params });
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
attribute float iFlash;
varying float vFlash;
${opts.swim ? 'uniform float uTime; uniform float uSwimAmp; uniform float uSwimFreq;' : ''}`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vFlash = iFlash;
${opts.swim ? `
// Body wave: head (z>0) nearly still, tail swings. iFlash doubles as the per-fish phase/speed.
float tailW = smoothstep(0.12, -0.5, position.z);
float ph = uTime * uSwimFreq * (0.8 + fract(iFlash * 7.31) * 0.6) + iFlash * 6.2831 - position.z * 5.0;
transformed.x += sin(ph) * uSwimAmp * (0.15 + tailW * tailW * 1.6);` : ''}`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying float vFlash;`)
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
${opts.swim ? '' : 'totalEmissiveRadiance += vec3(1.0, 0.08, 0.04) * vFlash * 0.9;\ndiffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.9, 0.12, 0.08), vFlash * 0.6);'}`,
      );
    if (opts.swim) {
      shader.uniforms.uTime = opts.swim.time;
      shader.uniforms.uSwimAmp = { value: opts.swim.amplitude };
      shader.uniforms.uSwimFreq = { value: opts.swim.frequency };
    }
  };
  mat.customProgramCacheKey = () => (opts.swim ? 'creature-swim' : 'creature-flash');
  return mat;
}
