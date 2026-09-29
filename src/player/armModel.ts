import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/**
 * Procedural first-person arm: a clenched hand (rounded palm, four curled
 * fingers with knuckles, thumb over the top, thenar pad), a tapered forearm with
 * an elliptical cross-section and a muscle swell toward the elbow, and a rolled
 * linen sleeve. Built for the right arm; the left arm mirrors the same geometry.
 *
 * Arm space (as used by ViewModel): the item grip runs vertically (Y) through
 * the origin, fingers wrap around it at -Z, the back of the hand faces +X and
 * the forearm runs toward the elbow at +Z.
 */

const UP = new THREE.Vector3(0, 1, 0);

type Radius = (u: number) => [number, number];
type Bump = (u: number, theta: number) => number;

interface TubeOpts { capStart?: boolean; capEnd?: boolean; up?: THREE.Vector3; bump?: Bump; seg?: number; radial?: number }

/**
 * A tube along a Catmull-Rom path with an elliptical, varying cross-section
 * (rx along the side normal, ry along the up-ish binormal) and optional rounded
 * end caps. Rings are cosine-spaced so the caps get enough rings to look round.
 */
function tube(points: THREE.Vector3[], radius: Radius, opts: TubeOpts = {}): THREE.BufferGeometry {
  const seg = opts.seg ?? 24, radial = opts.radial ?? 16;
  const up = opts.up ?? UP;
  const curve = new THREE.CatmullRomCurve3(points, false, 'centripetal');
  const len = curve.getLength();
  const pos: number[] = [];
  const idx: number[] = [];
  const C = new THREE.Vector3(), T = new THREE.Vector3(), N = new THREE.Vector3(), B = new THREE.Vector3();
  const r0 = radius(0), r1 = radius(1);
  const capR0 = (r0[0] + r0[1]) * 0.5, capR1 = (r1[0] + r1[1]) * 0.5;
  for (let i = 0; i <= seg; i++) {
    const u = 0.5 - 0.5 * Math.cos((Math.PI * i) / seg);
    curve.getPointAt(u, C);
    curve.getTangentAt(u, T);
    N.crossVectors(up, T);
    if (N.lengthSq() < 1e-8) N.set(1, 0, 0);
    N.normalize();
    B.crossVectors(T, N).normalize();
    let f = 1;
    const d0 = u * len, d1 = (1 - u) * len;
    if (opts.capStart && d0 < capR0) f = Math.min(f, Math.sqrt(Math.max(0, 1 - (1 - d0 / capR0) ** 2)));
    if (opts.capEnd && d1 < capR1) f = Math.min(f, Math.sqrt(Math.max(0, 1 - (1 - d1 / capR1) ** 2)));
    f = Math.max(f, 0.03);
    const [rx, ry] = radius(u);
    for (let j = 0; j < radial; j++) {
      const th = (j / radial) * Math.PI * 2;
      const b = opts.bump ? opts.bump(u, th) : 0;
      const cx = Math.cos(th) * (rx + b) * f, cy = Math.sin(th) * (ry + b) * f;
      pos.push(C.x + N.x * cx + B.x * cy, C.y + N.y * cx + B.y * cy, C.z + N.z * cx + B.z * cy);
    }
  }
  for (let i = 0; i < seg; i++) {
    for (let j = 0; j < radial; j++) {
      const a = i * radial + j, b = i * radial + ((j + 1) % radial);
      const c = a + radial, d = b + radial;
      idx.push(a, c, b, b, c, d);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** Rounded box (superellipsoid): `e` < 1 flattens the sides; 1 is an ellipsoid. */
function roundedBlock(hx: number, hy: number, hz: number, e: number, shape?: (p: THREE.Vector3) => void): THREE.BufferGeometry {
  let g: THREE.BufferGeometry = new THREE.SphereGeometry(1, 28, 20);
  g.deleteAttribute('uv');
  g.deleteAttribute('normal');
  g = mergeVertices(g);
  const p = g.attributes.position as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  const sp = (x: number) => Math.sign(x) * Math.pow(Math.abs(x), e);
  for (let i = 0; i < p.count; i++) {
    v.set(sp(p.getX(i)) * hx, sp(p.getY(i)) * hy, sp(p.getZ(i)) * hz);
    shape?.(v);
    p.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  return g;
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
/** Piecewise-linear lookup in [u, value] keys. */
function keys(ks: [number, number][], u: number): number {
  if (u <= ks[0][0]) return ks[0][1];
  for (let i = 1; i < ks.length; i++) {
    if (u <= ks[i][0]) {
      const t = (u - ks[i - 1][0]) / (ks[i][0] - ks[i - 1][0]);
      const s = t * t * (3 - 2 * t);
      return lerp(ks[i - 1][1], ks[i][1], s);
    }
  }
  return ks[ks.length - 1][1];
}

/** Point on the fist's wrap circle around the grip: phi 0 = back of hand (+X), 90° = front (-Z), 180° = palm side. */
function wrap(phiDeg: number, r: number, y: number, dz = 0): THREE.Vector3 {
  const a = THREE.MathUtils.degToRad(phiDeg);
  return new THREE.Vector3(Math.cos(a) * r, y, -Math.sin(a) * r + dz);
}

/** 'grip' closes the fist around an item handle; 'relaxed' is the loose, empty-handed half-fist. */
export type HandPose = 'grip' | 'relaxed';

function fingers(pose: HandPose): THREE.BufferGeometry[] {
  const out: THREE.BufferGeometry[] = [];
  const relaxed = pose === 'relaxed';
  // Relaxed: each finger curls around a wider, imaginary cylinder and less far,
  // cascading from a straighter index to a more curled little finger.
  const open = [0.64, 0.7, 0.76, 0.82];
  const spread = [1.28, 1.3, 1.3, 1.26];
  // index, middle, ring, little (top to bottom; the thumb sits on top)
  const ys = [0.027, 0.0085, -0.0095, -0.0265];
  const rs = [0.0104, 0.0108, 0.0102, 0.009];
  const reach = [1, 1.04, 1, 0.9];
  for (let i = 0; i < 4; i++) {
    const y = ys[i], r = rs[i], k = reach[i];
    const dz = i === 3 ? 0.004 : 0;
    const a = (phi: number) => (relaxed ? -35 + (phi + 35) * open[i] : phi);
    const rr = (r0: number, j: number) => (relaxed ? r0 * lerp(1, spread[i], smooth(0, 3, j)) : r0) * k;
    const pts = [
      wrap(a(-35), rr(0.024, 0), y, 0.012 + dz),
      wrap(a(8), rr(0.032, 1), y, dz),
      wrap(a(42), rr(0.036, 2), y + (i === 0 ? 0.001 : 0), dz),
      wrap(a(78), rr(0.034, 3), y, dz),
      wrap(a(108), rr(0.031, 4), y, dz),
      wrap(a(134), rr(0.027, 5), y, dz),
      wrap(a(156), rr(0.021, 6), y, dz),
    ];
    // Knuckles: swell at MCP (u≈0.2) and PIP (u≈0.52), slimmer between, slightly flattened.
    const radius: Radius = (u) => {
      const s = keys([[0, 1.1], [0.2, 1.2], [0.36, 0.96], [0.52, 1.05], [0.68, 0.93], [0.8, 0.96], [1, 0.86]], u) * r;
      // Relaxed fingers are slimmer side to side so neighbours meet in a soft groove instead of intersecting.
      return [s, s * (relaxed ? 0.84 : 0.93)];
    };
    // Knuckle bumps are strongest on the back (outside) of the curled finger.
    const bump: Bump = (u, th) => {
      const back = Math.max(0, -Math.cos(th)); // the frame's +N side faces the grip
      return (0.0018 * Math.exp(-(((u - 0.2) / 0.06) ** 2)) + 0.0011 * Math.exp(-(((u - 0.52) / 0.05) ** 2))) * back;
    };
    out.push(tube(pts, radius, { capEnd: true, bump, seg: 30, radial: 14 }));
  }
  return out;
}

function thumb(pose: HandPose): { geo: THREE.BufferGeometry; curve: THREE.CatmullRomCurve3 } {
  // Relaxed: the thumb lies along the side of the index finger, tip resting on
  // its middle joint, instead of wrapping over the fingers.
  const pts = pose === 'relaxed' ? [
    new THREE.Vector3(0.0, 0.012, 0.05),
    new THREE.Vector3(-0.002, 0.031, 0.03),
    new THREE.Vector3(0.008, 0.042, 0.01),
    new THREE.Vector3(0.019, 0.045, -0.006),
    new THREE.Vector3(0.027, 0.043, -0.016),
    new THREE.Vector3(0.033, 0.039, -0.022),
  ] : [
    new THREE.Vector3(0.0, 0.012, 0.05),
    new THREE.Vector3(-0.014, 0.03, 0.027),
    new THREE.Vector3(-0.02, 0.04, 0.004),
    new THREE.Vector3(-0.016, 0.045, -0.018),
    new THREE.Vector3(-0.004, 0.044, -0.034),
    new THREE.Vector3(0.01, 0.04, -0.042),
  ];
  const radius: Radius = (u) => {
    const s = keys([[0, 0.017], [0.3, 0.0135], [0.55, 0.0118], [0.7, 0.0122], [1, 0.0098]], u);
    return [s * 1.05, s * 0.9];
  };
  return { geo: tube(pts, radius, { capEnd: true, seg: 30, radial: 14 }), curve: new THREE.CatmullRomCurve3(pts, false, 'centripetal') };
}

function forearm(): THREE.BufferGeometry {
  const z0 = 0.035, z1 = 0.47;
  const pts = [new THREE.Vector3(0.012, -0.004, z0), new THREE.Vector3(0.012, -0.006, (z0 + z1) / 2), new THREE.Vector3(0.012, -0.008, z1)];
  // rx: thickness (back of hand ↔ palm), ry: width (thumb side ↔ little-finger side).
  const radius: Radius = (u) => [
    keys([[0, 0.02], [0.12, 0.021], [0.45, 0.03], [0.8, 0.04], [1, 0.043]], u),
    keys([[0, 0.028], [0.12, 0.027], [0.45, 0.035], [0.8, 0.044], [1, 0.046]], u),
  ];
  // Brachioradialis / extensor swell on the upper-outer side toward the elbow, and
  // a faint ulna ridge along the bottom.
  const bump: Bump = (u, th) => {
    const outerTop = Math.max(0, Math.cos(th - 1.0));
    const swell = 0.006 * Math.exp(-(((u - 0.72) / 0.2) ** 2)) * outerTop * outerTop;
    const ulna = 0.0012 * Math.max(0, Math.cos(th + 1.7)) ** 6 * smooth(0.05, 0.3, u);
    return swell + ulna;
  };
  return tube(pts, radius, { seg: 28, radial: 22, bump, up: UP });
}

function palm(): THREE.BufferGeometry {
  const g = roundedBlock(0.02, 0.043, 0.04, 0.45, (v) => {
    // Narrow toward the wrist, slightly thicker at the knuckle line.
    const zt = (v.z + 0.04) / 0.08; // 0 front (knuckles) .. 1 back (wrist)
    v.y *= lerp(1, 0.62, smooth(0.3, 1, zt));
    v.x *= lerp(1.05, 0.9, zt);
    // Gentle arch across the back of the hand.
    v.x += 0.004 * (1 - (v.y / 0.044) ** 2) * (v.x > 0 ? 1 : 0.3);
  });
  g.translate(0.011, -0.001, 0.034);
  return g;
}

function thenar(): THREE.BufferGeometry {
  const g = roundedBlock(0.0095, 0.016, 0.024, 0.9);
  g.rotateX(-0.45);
  g.translate(-0.001, 0.02, 0.036);
  return g;
}

const cachedSkin: Partial<Record<HandPose, THREE.BufferGeometry>> = {};
const cachedNail: Partial<Record<HandPose, { geo: THREE.BufferGeometry; matrix: THREE.Matrix4 }>> = {};

/** Skin geometry of one (right) arm: hand, fingers, thumb and forearm merged into one mesh. */
export function armSkinGeometry(pose: HandPose = 'grip'): THREE.BufferGeometry {
  const hit = cachedSkin[pose];
  if (hit) return hit;
  const th = thumb(pose);
  const skin = mergeGeometries([palm(), thenar(), ...fingers(pose), th.geo, forearm()])!;
  skin.name = `arm-skin-${pose}`;
  cachedSkin[pose] = skin;
  // Thumbnail placed on the back of the thumb tip.
  const p = th.curve.getPointAt(0.84), t = th.curve.getTangentAt(0.84);
  const n = new THREE.Vector3().crossVectors(UP, t).normalize();
  const b = new THREE.Vector3().crossVectors(t, n).normalize(); // up-ish
  // A thin shell sunk into the thumb so only a gentle, flush nail plate shows.
  const nailGeo = roundedBlock(0.0062, 0.0016, 0.0078, 0.85);
  const m = new THREE.Matrix4().makeBasis(n, b, t);
  m.setPosition(p.clone().addScaledVector(b, 0.0079));
  cachedNail[pose] = { geo: nailGeo, matrix: m };
  return skin;
}

export function thumbnail(pose: HandPose = 'grip'): { geo: THREE.BufferGeometry; matrix: THREE.Matrix4 } {
  armSkinGeometry(pose);
  return cachedNail[pose]!;
}

/** Rolled cuff and the loose sleeve beyond it (open tube; DoubleSide material). */
export function sleeveGeometry(): { cuff: THREE.BufferGeometry; sleeve: THREE.BufferGeometry } {
  const cz = 0.395;
  const cuffPts = [new THREE.Vector3(0.012, -0.007, cz - 0.022), new THREE.Vector3(0.012, -0.007, cz), new THREE.Vector3(0.012, -0.008, cz + 0.024)];
  // A thick rolled band: fatter in the middle, uneven folds around it.
  const cuff = tube(cuffPts, (u) => {
    const s = 0.048 + 0.011 * Math.sin(Math.PI * u) ** 0.7;
    return [s, s * 1.04];
  }, {
    seg: 12, radial: 28, capStart: false, capEnd: false,
    bump: (u, th) => 0.0022 * Math.sin(th * 5 + 0.7) * Math.sin(Math.PI * u) + 0.0014 * Math.sin(th * 9 + u * 6),
  });
  const sleevePts = [new THREE.Vector3(0.012, -0.008, cz + 0.01), new THREE.Vector3(0.012, -0.01, cz + 0.12), new THREE.Vector3(0.012, -0.012, cz + 0.26)];
  const sleeve = tube(sleevePts, (u) => {
    const s = lerp(0.054, 0.062, u);
    return [s, s * 1.05];
  }, { seg: 10, radial: 24, bump: (u, th) => 0.0035 * Math.sin(th * 4 + u * 5) * (0.4 + u) });
  return { cuff, sleeve };
}

/**
 * Skin: MeshPhysical with a soft red sheen, per-channel wrap diffuse (light bleeds
 * further around the terminator in red, a cheap subsurface look) and a little
 * procedural roughness/tone variation so it isn't plastic.
 */
export function skinMaterial(color: THREE.ColorRepresentation): THREE.MeshPhysicalMaterial {
  const m = new THREE.MeshPhysicalMaterial({
    color, roughness: 0.56, metalness: 0,
    sheen: 0.35, sheenColor: new THREE.Color(0.95, 0.55, 0.45), sheenRoughness: 0.55,
    specularIntensity: 0.45,
  });
  m.name = 'skin';
  m.customProgramCacheKey = () => 'tidebound-skin-v1';
  m.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vSkinPos;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n  vSkinPos = position;');
    const lambert = 'reflectedLight.directDiffuse += irradiance * BRDF_Lambert( material.diffuseContribution ) * ( 1.0 - F );';
    const physical = THREE.ShaderChunk.lights_physical_pars_fragment;
    const wrapped = physical.includes(lambert)
      ? physical.replace(lambert, `{
    float nlw = dot( geometryNormal, directLight.direction );
    vec3 wrapK = vec3( 0.45, 0.22, 0.16 );
    vec3 wrapD = saturate( ( vec3( nlw ) + wrapK ) / ( 1.0 + wrapK ) );
    reflectedLight.directDiffuse += directLight.color * wrapD * BRDF_Lambert( material.diffuseContribution ) * ( 1.0 - F );
  }`)
      : physical;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec3 vSkinPos;
float skinHash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float skinNoise(vec3 x) {
  vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(skinHash(i), skinHash(i + vec3(1,0,0)), f.x), mix(skinHash(i + vec3(0,1,0)), skinHash(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(skinHash(i + vec3(0,0,1)), skinHash(i + vec3(1,0,1)), f.x), mix(skinHash(i + vec3(0,1,1)), skinHash(i + vec3(1,1,1)), f.x), f.y), f.z);
}`)
      .replace('#include <lights_physical_pars_fragment>', wrapped)
      .replace('#include <color_fragment>', `#include <color_fragment>
  float skinN1 = skinNoise(vSkinPos * 160.0);
  float skinN2 = skinNoise(vSkinPos * 42.0 + 3.1);
  diffuseColor.rgb *= vec3(1.0 + (skinN2 - 0.5) * 0.1, 1.0 - (skinN2 - 0.5) * 0.04, 1.0 - (skinN2 - 0.5) * 0.06);`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
  roughnessFactor = clamp(roughnessFactor + (skinN1 - 0.5) * 0.18 + (skinN2 - 0.5) * 0.1, 0.3, 0.95);`);
  };
  return m;
}
