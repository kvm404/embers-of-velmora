import * as THREE from 'three';
import { LAGOON_WATER_LEVEL, LANDMARK_XZ, type IslandGen } from '../IslandGen';
import type { VegMaterials } from '../vegetation/Materials';

/**
 * The waterfall below the lagoon cliff: the stream along its carved channel,
 * a sheet that follows the cliff face down to the lagoon, and a ring of
 * churning foam where it lands. Transparent, animated (scrolling streaks from
 * the shared noise texture), fog-aware via MeshBasicMaterial.
 */
export class Waterfall {
  readonly meshes: THREE.Mesh[] = [];

  constructor(scene: THREE.Scene, gen: IslandGen, mats: VegMaterials) {
    const z0 = LANDMARK_XZ.waterfallTop.z;
    // Find the cliff profile along the stream line: for each height, the first x where terrain drops below it.
    const lipX = (() => {
      let best = 138, drop = 0;
      for (let x = 132; x < 152; x += 0.25) {
        const d = gen.heightAt(x, z0) - gen.heightAt(x + 1, z0);
        if (d > drop) { drop = d; best = x; }
      }
      return best - 2;
    })();
    const top = gen.heightAt(lipX, z0) + 0.35;
    const pts: THREE.Vector3[] = [];
    for (let x = 112; x < lipX; x += 1.5) pts.push(new THREE.Vector3(x, gen.heightAt(x, z0) + 0.35, z0));
    const fallStart = pts.length;
    pts.push(new THREE.Vector3(lipX, top, z0));
    for (let y = top - 0.8; y > LAGOON_WATER_LEVEL; y -= 1.2) {
      let x = lipX;
      while (x < 160 && gen.heightAt(x, z0) > y) x += 0.2;
      pts.push(new THREE.Vector3(x + 0.9 + (top - y) * 0.03, y, z0));
    }
    const last = pts[pts.length - 1];
    pts.push(new THREE.Vector3(last.x + 0.5, LAGOON_WATER_LEVEL - 0.3, z0));

    // Ribbon across z; v = distance along the flow (m), u = 0..1 across.
    const pos: number[] = [], uv: number[] = [], fall: number[] = [], idx: number[] = [];
    let s = 0;
    for (let i = 0; i < pts.length; i++) {
      if (i > 0) s += pts[i].distanceTo(pts[i - 1]);
      const inFall = i >= fallStart;
      const w = inFall ? 2.4 + (top - pts[i].y) * 0.06 : 1.5;
      for (const side of [-1, 1]) {
        pos.push(pts[i].x, pts[i].y, pts[i].z + side * w);
        uv.push(side < 0 ? 0 : 1, s);
        fall.push(inFall ? 1 : 0);
      }
      if (i > 0) {
        const a = (i - 1) * 2;
        idx.push(a, a + 1, a + 3, a, a + 3, a + 2);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('aWUv', new THREE.Float32BufferAttribute(uv, 2));
    g.setAttribute('aFall', new THREE.Float32BufferAttribute(fall, 1));
    g.setIndex(idx);
    g.computeBoundingSphere();

    const u = mats.uniforms;
    const sheet = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, depthWrite: false, side: THREE.DoubleSide });
    sheet.name = 'waterfall';
    sheet.customProgramCacheKey = () => 'tb-waterfall';
    sheet.onBeforeCompile = (sh) => {
      sh.uniforms.uTime = u.uTime;
      sh.uniforms.uNoise = u.uNoise;
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float aFall;\nattribute vec2 aWUv;\nvarying float vFall;\nvarying vec2 vWUv;')
        .replace('#include <uv_vertex>', '#include <uv_vertex>\nvFall = aFall;\nvWUv = aWUv;');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform float uTime;\nuniform sampler2D uNoise;\nvarying float vFall;\nvarying vec2 vWUv;')
        .replace('#include <color_fragment>', /* glsl */ `
          float speed = mix(1.2, 7.0, vFall);
          vec2 q = vec2(vWUv.x * mix(1.5, 3.0, vFall), vWUv.y * 0.06 - uTime * speed * 0.06);
          float n1 = texture2D(uNoise, q).r;
          float n2 = texture2D(uNoise, q * vec2(2.3, 1.7) + 0.37).r;
          float streak = smoothstep(0.35, 0.8, n1 * 0.6 + n2 * 0.4);
          float edge = smoothstep(0.0, 0.18, vWUv.x) * smoothstep(1.0, 0.82, vWUv.x);
          vec3 deep = vec3(0.12, 0.36, 0.38);
          vec3 foam = vec3(0.92, 0.97, 1.0);
          diffuseColor.rgb = mix(deep, foam, clamp(streak * mix(0.5, 1.0, vFall) + vFall * 0.25, 0.0, 1.0));
          diffuseColor.a = edge * mix(0.65, 0.88, vFall) * (0.7 + 0.3 * streak);
        `);
    };
    const mesh = new THREE.Mesh(g, sheet);
    mesh.name = 'waterfall';
    mesh.renderOrder = 2;
    scene.add(mesh);
    this.meshes.push(mesh);

    // Foam where the fall hits the lagoon.
    const foamGeo = new THREE.CircleGeometry(6, 32).rotateX(-Math.PI / 2);
    foamGeo.setAttribute('aWUv', foamGeo.attributes.uv);
    const foamMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, depthWrite: false });
    foamMat.name = 'waterfall-foam';
    foamMat.customProgramCacheKey = () => 'tb-waterfall-foam';
    foamMat.onBeforeCompile = (sh) => {
      sh.uniforms.uTime = u.uTime;
      sh.uniforms.uNoise = u.uNoise;
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec2 aWUv;\nvarying vec2 vFUv;')
        .replace('#include <uv_vertex>', '#include <uv_vertex>\nvFUv = aWUv;');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform float uTime;\nuniform sampler2D uNoise;\nvarying vec2 vFUv;')
        .replace('#include <color_fragment>', /* glsl */ `
          vec2 c = vFUv - 0.5;
          float r = length(c) * 2.0;
          float a = atan(c.y, c.x);
          float n = texture2D(uNoise, vec2(a * 0.3, r * 0.5 - uTime * 0.12)).r;
          float n2 = texture2D(uNoise, c * 1.3 + uTime * 0.03).g;
          float f = smoothstep(1.0, 0.2, r + (n - 0.5) * 0.5) * smoothstep(0.25, 0.6, n * 0.7 + n2 * 0.5);
          diffuseColor.rgb = vec3(0.95);
          diffuseColor.a = f * 0.85;
        `);
    };
    const foam = new THREE.Mesh(foamGeo, foamMat);
    foam.position.set(last.x - 0.5, LAGOON_WATER_LEVEL + 0.06, z0);
    foam.renderOrder = 3;
    foam.name = 'waterfall-foam';
    scene.add(foam);
    this.meshes.push(foam);
  }
}
