import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { mulberry32 } from '../utils/noise';
import type { ItemId } from './Items';

/**
 * Procedural low-poly models shared by the view model (held items), Building
 * (campfire, shelter, raft), Inventory (dropped items) and Quests (crate,
 * tablets, shards, beacon, rescue ship). Everything is built from primitives
 * with per-face colour variation and flat shading. No assets are loaded.
 */

// ── materials ────────────────────────────────────────────────────────────────
const cache = new Map<string, THREE.Material>();

interface MatOpts {
  rough?: number; metal?: number; emissive?: number; emissiveIntensity?: number;
  transparent?: boolean; opacity?: number; side?: THREE.Side; flat?: boolean; vc?: boolean;
}

/**
 * Free the GPU buffers of a removed model. Materials come from the shared cache and
 * stay alive; a geometry that is still in use elsewhere just gets re-uploaded.
 */
export function disposeModel(root: THREE.Object3D): void {
  root.traverse((o) => { (o as THREE.Mesh).geometry?.dispose(); });
}

export function mat(color: number, o: MatOpts = {}): THREE.MeshStandardMaterial {
  const key = `${color}|${JSON.stringify(o)}`;
  let m = cache.get(key) as THREE.MeshStandardMaterial | undefined;
  if (!m) {
    m = new THREE.MeshStandardMaterial({
      color: o.vc ? 0xffffff : color,
      roughness: o.rough ?? 0.85,
      metalness: o.metal ?? 0,
      flatShading: o.flat ?? true,
      emissive: o.emissive ?? 0x000000,
      emissiveIntensity: o.emissiveIntensity ?? 1,
      transparent: o.transparent ?? false,
      opacity: o.opacity ?? 1,
      side: o.side ?? THREE.FrontSide,
      vertexColors: o.vc ?? false,
    });
    cache.set(key, m);
  }
  return m;
}

/** Vertex-coloured variant: base colour lives in the geometry. */
const vcMat = (o: MatOpts = {}) => mat(0xffffff, { ...o, vc: true });

// ── geometry helpers ─────────────────────────────────────────────────────────
let seedCounter = 1;
const nextSeed = () => (seedCounter = (seedCounter * 16807) % 2147483647);

/** Welds, jitters vertices radially, then un-indexes for faceted shading. */
export function roughen(geo: THREE.BufferGeometry, amount: number, seed = nextSeed()): THREE.BufferGeometry {
  geo.deleteAttribute('normal');
  geo.deleteAttribute('uv');
  const g = mergeVertices(geo, 1e-4);
  const rnd = mulberry32(seed);
  const pos = g.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    pos.setXYZ(i,
      pos.getX(i) + (rnd() - 0.5) * amount,
      pos.getY(i) + (rnd() - 0.5) * amount,
      pos.getZ(i) + (rnd() - 0.5) * amount);
  }
  const out = g.toNonIndexed();
  out.computeVertexNormals();
  return out;
}

/** Per-face colour variation baked into a `color` attribute. */
export function faceColors(geo: THREE.BufferGeometry, color: number, variance = 0.12, seed = nextSeed()): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo;
  const rnd = mulberry32(seed);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const base = new THREE.Color(color);
  const c = new THREE.Color();
  for (let f = 0; f < n; f += 3) {
    const v = 1 + (rnd() - 0.5) * 2 * variance;
    c.copy(base).multiplyScalar(v);
    for (let k = 0; k < 3 && f + k < n; k++) arr.set([c.r, c.g, c.b], (f + k) * 3);
  }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  if (!g.attributes.normal) g.computeVertexNormals();
  return g;
}

function mesh(geo: THREE.BufferGeometry, m: THREE.Material | THREE.Material[], shadows = true): THREE.Mesh {
  const me = new THREE.Mesh(geo, m);
  me.castShadow = shadows;
  me.receiveShadow = shadows;
  return me;
}

/** A lumpy rock. */
export function rockGeo(r: number, seed = nextSeed(), detail = 0): THREE.BufferGeometry {
  return roughen(new THREE.IcosahedronGeometry(r, detail), r * 0.45, seed);
}

/** Cylinder between two points. */
function stick(a: THREE.Vector3, b: THREE.Vector3, r0: number, r1: number, m: THREE.Material, sides = 6): THREE.Mesh {
  const len = a.distanceTo(b);
  const geo = new THREE.CylinderGeometry(r1, r0, len, sides, 1);
  const me = mesh(geo, m);
  me.position.copy(a).add(b).multiplyScalar(0.5);
  me.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
  return me;
}

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

// ── palette ──────────────────────────────────────────────────────────────────
export const COLORS = {
  handle: 0x8a5a33, bark: 0x5b4029, woodLight: 0xb9874f, woodEnd: 0xc79a62, char: 0x231812,
  stone: 0x8b867e, darkStone: 0x5e5a55, flint: 0x34302e, fiber: 0xb8a468, cloth: 0x9c7a4a,
  leaf: 0x4f7d2c, palm: 0x5d8a34, dryLeaf: 0x9a8a4a, coconut: 0x6b4526, berry: 0x7b1e3a,
  fish: 0x7ea3b5, fishBelly: 0xd8e3e6, fishCooked: 0xa8672e, crab: 0xc2452a, crabCooked: 0xd9702f,
  meat: 0xb3444a, meatCooked: 0x7a4020, bone: 0xe9dfc8, shard: 0xffc45a, rope: 0xa88f5c,
};

// ── held / dropped items (origin = grip, long axis +Y) ───────────────────────
function stoneAxe(): THREE.Group {
  const g = new THREE.Group();
  g.add(stick(V(0, -0.1, 0), V(0, 0.37, -0.01), 0.021, 0.017, mat(COLORS.handle)));
  const head = mesh(faceColors(rockGeo(0.05, 11), COLORS.stone, 0.15), vcMat({ rough: 0.7 }));
  head.scale.set(0.7, 0.55, 1.6);
  head.position.set(0, 0.33, -0.045);
  g.add(head);
  const edge = mesh(faceColors(rockGeo(0.03, 12), COLORS.flint, 0.1), vcMat({ rough: 0.35 }));
  edge.scale.set(0.45, 0.8, 1.1);
  edge.position.set(0, 0.33, -0.1);
  g.add(edge);
  for (const [y, rz] of [[0.31, 0.5], [0.35, -0.5]] as const) {
    const t = mesh(new THREE.TorusGeometry(0.024, 0.008, 4, 8), mat(COLORS.fiber));
    t.rotation.set(Math.PI / 2, 0, rz);
    t.position.set(0, y, -0.01);
    g.add(t);
  }
  const grip = mesh(new THREE.CylinderGeometry(0.024, 0.024, 0.1, 6), mat(COLORS.rope));
  grip.position.y = 0.0;
  g.add(grip);
  return g;
}

function spear(): THREE.Group {
  const g = new THREE.Group();
  g.add(stick(V(0, -0.6, 0), V(0, 1.15, 0), 0.017, 0.014, mat(COLORS.handle)));
  const tip = mesh(faceColors(roughen(new THREE.ConeGeometry(0.032, 0.2, 4), 0.01, 7), COLORS.flint, 0.12), vcMat({ rough: 0.3 }));
  tip.position.y = 1.25;
  g.add(tip);
  for (const y of [1.13, 1.17]) {
    const t = mesh(new THREE.TorusGeometry(0.019, 0.007, 4, 8), mat(COLORS.fiber));
    t.rotation.x = Math.PI / 2;
    t.position.y = y;
    g.add(t);
  }
  const grip = mesh(new THREE.CylinderGeometry(0.021, 0.021, 0.14, 6), mat(COLORS.rope));
  g.add(grip);
  return g;
}

function torch(): THREE.Group {
  const g = new THREE.Group();
  g.add(stick(V(0, -0.17, 0), V(0, 0.34, 0), 0.02, 0.017, mat(COLORS.handle)));
  const wrap = mesh(faceColors(roughen(new THREE.CylinderGeometry(0.036, 0.028, 0.13, 7, 2), 0.012, 5), COLORS.cloth, 0.15), vcMat());
  wrap.position.y = 0.36;
  g.add(wrap);
  const top = mesh(faceColors(roughen(new THREE.SphereGeometry(0.033, 7, 4, 0, Math.PI * 2, 0, Math.PI / 2), 0.01, 6), COLORS.char, 0.2), vcMat({ emissive: 0x7a2408, emissiveIntensity: 0.6 }));
  top.position.y = 0.42;
  g.add(top);
  const anchor = new THREE.Object3D();
  anchor.name = 'flame';
  anchor.position.y = 0.46;
  g.add(anchor);
  return g;
}

function coconut(): THREE.Group {
  const g = new THREE.Group();
  const m = mesh(faceColors(roughen(new THREE.IcosahedronGeometry(0.075, 1), 0.02, 3), COLORS.coconut, 0.2), vcMat({ rough: 0.95 }));
  m.scale.set(1, 1.12, 1);
  g.add(m);
  return g;
}

function berries(): THREE.Group {
  const g = new THREE.Group();
  const rnd = mulberry32(42);
  for (let i = 0; i < 9; i++) {
    const b = mesh(new THREE.IcosahedronGeometry(0.018, 1), mat(i % 3 === 0 ? 0x9b2a4a : COLORS.berry, { rough: 0.35, flat: false }));
    b.position.set((rnd() - 0.5) * 0.06, (rnd() - 0.5) * 0.04 + 0.01, (rnd() - 0.5) * 0.06);
    g.add(b);
  }
  for (const s of [-1, 1]) {
    const leaf = mesh(new THREE.SphereGeometry(0.03, 6, 3), mat(COLORS.leaf, { side: THREE.DoubleSide }));
    leaf.scale.set(1.4, 0.15, 0.7);
    leaf.position.set(s * 0.035, 0.035, 0);
    leaf.rotation.z = s * 0.4;
    g.add(leaf);
  }
  return g;
}

function fish(cooked: boolean): THREE.Group {
  const g = new THREE.Group();
  const body = mesh(faceColors(new THREE.SphereGeometry(1, 9, 6), cooked ? COLORS.fishCooked : COLORS.fish, cooked ? 0.25 : 0.1), vcMat({ rough: cooked ? 0.8 : 0.35 }));
  body.scale.set(0.15, 0.05, 0.03);
  g.add(body);
  const tail = mesh(new THREE.ConeGeometry(0.045, 0.07, 4), mat(cooked ? 0x6e3f1a : 0x5f8497));
  tail.rotation.z = Math.PI / 2;
  tail.scale.z = 0.25;
  tail.position.x = -0.17;
  g.add(tail);
  const fin = mesh(new THREE.ConeGeometry(0.03, 0.05, 3), mat(cooked ? 0x6e3f1a : 0x5f8497));
  fin.scale.z = 0.2;
  fin.position.set(0, 0.055, 0);
  g.add(fin);
  if (!cooked) {
    for (const s of [-1, 1]) {
      const eye = mesh(new THREE.SphereGeometry(0.007, 5, 4), mat(0x111111, { rough: 0.2 }));
      eye.position.set(0.11, 0.012, s * 0.022);
      g.add(eye);
    }
  } else {
    for (let i = 0; i < 3; i++) {
      const stripe = mesh(new THREE.BoxGeometry(0.008, 0.07, 0.065), mat(0x2a160a));
      stripe.position.x = -0.05 + i * 0.05;
      stripe.rotation.z = 0.5;
      g.add(stripe);
    }
  }
  return g;
}

function crab(cooked: boolean): THREE.Group {
  const g = new THREE.Group();
  const c = cooked ? COLORS.crabCooked : COLORS.crab;
  const body = mesh(faceColors(roughen(new THREE.SphereGeometry(0.06, 8, 5), 0.01, 9), c, 0.12), vcMat({ rough: 0.5 }));
  body.scale.set(1, 0.5, 0.8);
  g.add(body);
  const legM = mat(cooked ? 0xb85a26 : 0xa33a22);
  for (let i = 0; i < 3; i++) {
    for (const s of [-1, 1]) {
      const a = V(s * 0.04, 0, -0.03 + i * 0.03);
      const b = V(s * 0.1, -0.03, -0.05 + i * 0.045);
      g.add(stick(a, b, 0.006, 0.004, legM, 4));
    }
  }
  for (const s of [-1, 1]) {
    const claw = mesh(new THREE.SphereGeometry(0.022, 6, 4), mat(c));
    claw.scale.set(1, 0.6, 1.4);
    claw.position.set(s * 0.05, 0.005, 0.075);
    g.add(claw);
  }
  return g;
}

function meat(cooked: boolean): THREE.Group {
  const g = new THREE.Group();
  const m = mesh(faceColors(rockGeo(0.065, 21, 1), cooked ? COLORS.meatCooked : COLORS.meat, 0.18), vcMat({ rough: cooked ? 0.75 : 0.45 }));
  m.scale.set(1.3, 0.8, 1);
  g.add(m);
  g.add(stick(V(0.05, 0, 0), V(0.14, 0.02, 0), 0.012, 0.01, mat(COLORS.bone, { rough: 0.6 })));
  const knob = mesh(new THREE.SphereGeometry(0.018, 6, 4), mat(COLORS.bone, { rough: 0.6 }));
  knob.position.set(0.145, 0.02, 0);
  g.add(knob);
  return g;
}

function flask(full: boolean): THREE.Group {
  const g = new THREE.Group();
  const pts = [
    [0.0, -0.1], [0.04, -0.095], [0.056, -0.06], [0.055, -0.01], [0.042, 0.03],
    [0.026, 0.055], [0.022, 0.085], [0.024, 0.1], [0.0, 0.1],
  ].map(([x, y]) => new THREE.Vector2(x, y));
  const body = mesh(faceColors(new THREE.LatheGeometry(pts, 9), full ? 0x8f6a36 : 0xa98a52, 0.1), vcMat({ rough: 0.6 }));
  g.add(body);
  const band = mesh(new THREE.TorusGeometry(0.052, 0.006, 4, 10), mat(COLORS.fiber));
  band.rotation.x = Math.PI / 2;
  band.position.y = -0.03;
  g.add(band);
  const cork = mesh(new THREE.CylinderGeometry(0.017, 0.015, 0.03, 6), mat(0x6b4a2a));
  cork.position.y = 0.115;
  g.add(cork);
  if (full) {
    const bead = mesh(new THREE.SphereGeometry(0.01, 6, 4), mat(0x6fc3e6, { rough: 0.05, flat: false }));
    bead.position.set(0.02, 0.097, 0.005);
    g.add(bead);
  }
  return g;
}

function log(): THREE.Group {
  const g = new THREE.Group();
  const geo = new THREE.CylinderGeometry(0.05, 0.055, 0.36, 7);
  const m = mesh(geo, [mat(COLORS.bark), mat(COLORS.woodEnd), mat(COLORS.woodEnd)]);
  g.add(m);
  return g;
}

function fiberBundle(): THREE.Group {
  const g = new THREE.Group();
  const rnd = mulberry32(5);
  for (let i = 0; i < 9; i++) {
    const a = rnd() * Math.PI * 2;
    const r = rnd() * 0.02;
    g.add(stick(V(Math.cos(a) * r, -0.12, Math.sin(a) * r), V(Math.cos(a) * r * 3, 0.14, Math.sin(a) * r * 3), 0.004, 0.002, mat(i % 2 ? COLORS.fiber : 0x9a9656), 3));
  }
  const tie = mesh(new THREE.TorusGeometry(0.022, 0.006, 4, 8), mat(COLORS.rope));
  tie.rotation.x = Math.PI / 2;
  g.add(tie);
  return g;
}

function palmLeaf(): THREE.Group {
  const g = new THREE.Group();
  const shape = new THREE.Shape();
  shape.moveTo(0, -0.18);
  shape.quadraticCurveTo(0.07, 0, 0, 0.22);
  shape.quadraticCurveTo(-0.07, 0, 0, -0.18);
  const geo = new THREE.ShapeGeometry(shape, 4);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) pos.setZ(i, Math.abs(pos.getX(i)) * 0.5); // fold along the rib
  geo.computeVertexNormals();
  g.add(mesh(geo, mat(COLORS.palm, { side: THREE.DoubleSide })));
  g.add(stick(V(0, -0.24, 0), V(0, 0.2, 0), 0.004, 0.002, mat(0x7a8a3a), 3));
  return g;
}

export function shardGeo(): THREE.BufferGeometry {
  const geo = new THREE.OctahedronGeometry(0.16, 0);
  geo.scale(0.75, 2.2, 0.75);
  return roughen(geo, 0.02, 77);
}

let shardMat: THREE.ShaderMaterial | null = null;
/**
 * Faceted, self-lit crystal: each facet gets its own brightness from a fixed
 * key direction, a white-hot core shows through where the surface faces the
 * viewer, and a slow pulse runs up the shard. Shared by every shard (world,
 * beacon, held item); `setShardTime` drives the pulse.
 */
export function shardMaterial(): THREE.ShaderMaterial {
  if (shardMat) return shardMat;
  shardMat = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 } },
    vertexShader: /* glsl */ `
      varying vec3 vView; varying vec3 vWorldN; varying float vY;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vView = -mv.xyz;
        vWorldN = normalize(mat3(modelMatrix) * normal);
        vY = position.y;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      varying vec3 vView; varying vec3 vWorldN; varying float vY;
      void main() {
        // Flat facet normal in view space from screen derivatives.
        vec3 n = normalize(cross(dFdx(vView), dFdy(vView)));
        vec3 v = normalize(vView);
        float facing = abs(dot(n, v));
        float facet = 0.55 + 0.45 * dot(normalize(vWorldN), normalize(vec3(0.4, 0.8, 0.3)));
        vec3 amber = vec3(1.0, 0.42, 0.08);
        vec3 gold = vec3(1.0, 0.78, 0.35);
        vec3 core = vec3(1.2, 1.0, 0.62);
        vec3 c = mix(amber, gold, facet);
        c = mix(c, core, pow(facing, 4.0) * 0.6);
        float pulse = 0.5 + 0.5 * sin(vY * 14.0 - uTime * 2.4);
        c *= 0.85 + 0.35 * pulse;
        // Bright rim so the silhouette reads against the sky.
        c += vec3(1.0, 0.6, 0.2) * pow(1.0 - facing, 2.5) * 0.9;
        gl_FragColor = vec4(c, 1.0);
      }`,
  });
  return shardMat;
}

/** Weathered Velmoran offering stone that a Sun Shard floats above. Origin at ground level. */
export function plinthModel(): THREE.Group {
  const g = new THREE.Group();
  const drum = mesh(faceColors(roughen(new THREE.CylinderGeometry(0.34, 0.46, 0.55, 6, 2), 0.025, 91), COLORS.stone, 0.14), vcMat({ rough: 0.95 }));
  drum.position.y = 0.26;
  g.add(drum);
  const cap = mesh(faceColors(roughen(new THREE.CylinderGeometry(0.4, 0.36, 0.1, 6, 1), 0.015, 92), COLORS.darkStone, 0.1), vcMat({ rough: 0.9 }));
  cap.position.y = 0.58;
  g.add(cap);
  // Sun rune carved into the cap, glowing faintly.
  const rune = mesh(new THREE.TorusGeometry(0.22, 0.014, 4, 6), mat(0xffb347, { emissive: 0xff9a2a, emissiveIntensity: 1.6 }), false);
  rune.rotation.x = -Math.PI / 2;
  rune.position.y = 0.635;
  g.add(rune);
  return g;
}

export function setShardTime(t: number): void {
  if (shardMat) shardMat.uniforms.uTime.value = t;
}

function sunShard(scale = 0.45): THREE.Group {
  const g = new THREE.Group();
  const m = mesh(shardGeo(), shardMaterial(), false);
  m.scale.setScalar(scale);
  g.add(m);
  return g;
}

function miniCampfire(): THREE.Group {
  const g = new THREE.Group();
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI;
    g.add(stick(V(Math.cos(a) * -0.1, -0.05 + i * 0.02, Math.sin(a) * -0.1), V(Math.cos(a) * 0.1, -0.03 + i * 0.02, Math.sin(a) * 0.1), 0.018, 0.016, mat(COLORS.bark)));
  }
  const s = mesh(faceColors(rockGeo(0.04, 3), COLORS.stone), vcMat());
  s.position.set(0.02, 0.03, 0);
  g.add(s);
  return g;
}

function miniShelter(): THREE.Group {
  const g = new THREE.Group();
  const roll = mesh(faceColors(new THREE.CylinderGeometry(0.06, 0.06, 0.26, 8, 1), COLORS.palm, 0.2), vcMat());
  roll.rotation.z = Math.PI / 2;
  g.add(roll);
  g.add(stick(V(-0.03, -0.12, 0.05), V(0.03, 0.22, 0.05), 0.012, 0.01, mat(COLORS.bark)));
  g.add(stick(V(0.03, -0.12, 0.07), V(-0.02, 0.22, 0.07), 0.012, 0.01, mat(COLORS.bark)));
  return g;
}

function miniRaft(): THREE.Group {
  const g = new THREE.Group();
  for (let i = 0; i < 4; i++) {
    const l = mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.3, 6), mat(COLORS.bark));
    l.position.x = -0.09 + i * 0.06;
    g.add(l);
  }
  for (const y of [-0.08, 0.08]) {
    const t = mesh(new THREE.BoxGeometry(0.26, 0.015, 0.07), mat(COLORS.rope));
    t.position.y = y;
    g.add(t);
  }
  return g;
}

function miniRainCatcher(): THREE.Group {
  const g = new THREE.Group();
  const bowl = mesh(new THREE.CylinderGeometry(0.1, 0.075, 0.07, 10), mat(0x6a4a2e));
  bowl.position.y = -0.08;
  g.add(bowl);
  const funnel = mesh(faceColors(new THREE.ConeGeometry(0.15, 0.16, 8, 1, true).rotateX(Math.PI), COLORS.palm, 0.2), vcMat({ side: THREE.DoubleSide }));
  funnel.position.y = 0.06;
  g.add(funnel);
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2;
    g.add(stick(V(Math.cos(a) * 0.13, -0.11, Math.sin(a) * 0.13), V(Math.cos(a) * 0.04, 0.16, Math.sin(a) * 0.04), 0.01, 0.008, mat(COLORS.bark)));
  }
  return g;
}

function stoneItem(): THREE.Group {
  const g = new THREE.Group();
  g.add(mesh(faceColors(rockGeo(0.065, 31), COLORS.stone, 0.15), vcMat()));
  return g;
}

function flintItem(): THREE.Group {
  const g = new THREE.Group();
  const m = mesh(faceColors(rockGeo(0.045, 32), COLORS.flint, 0.1), vcMat({ rough: 0.3 }));
  m.scale.set(1, 1.4, 0.55);
  g.add(m);
  return g;
}

/** Model for any item. Origin is where the hand grips it. */
export function itemModel(id: ItemId): THREE.Group {
  switch (id) {
    case 'stone_axe': return stoneAxe();
    case 'spear': return spear();
    case 'torch': return torch();
    case 'coconut': return coconut();
    case 'berries': return berries();
    case 'raw_fish': return fish(false);
    case 'cooked_fish': return fish(true);
    case 'raw_crab': return crab(false);
    case 'cooked_crab': return crab(true);
    case 'raw_meat': return meat(false);
    case 'cooked_meat': return meat(true);
    case 'water_flask': return flask(false);
    case 'water_flask_full': return flask(true);
    case 'wood': return log();
    case 'stone': return stoneItem();
    case 'fiber': return fiberBundle();
    case 'flint': return flintItem();
    case 'palm_leaf': return palmLeaf();
    case 'sun_shard': return sunShard();
    case 'campfire': return miniCampfire();
    case 'shelter': return miniShelter();
    case 'raft': return miniRaft();
    case 'rain_catcher': return miniRainCatcher();
  }
}

// ── world structures ─────────────────────────────────────────────────────────
export function campfireModel(): THREE.Group {
  const g = new THREE.Group();
  g.name = 'campfire';
  const rnd = mulberry32(nextSeed());
  const n = 9;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + rnd() * 0.2;
    const r = 0.12 + rnd() * 0.06;
    const s = mesh(faceColors(rockGeo(r, nextSeed()), i % 2 ? COLORS.stone : COLORS.darkStone, 0.15), vcMat());
    s.scale.y = 0.7;
    s.position.set(Math.cos(a) * 0.55, r * 0.45, Math.sin(a) * 0.55);
    s.rotation.y = rnd() * 6;
    g.add(s);
  }
  // Teepee logs, charred where they meet.
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2 + 0.3;
    const foot = V(Math.cos(a) * 0.42, 0.04, Math.sin(a) * 0.42);
    const top = V(Math.cos(a) * 0.05, 0.5, Math.sin(a) * 0.05);
    g.add(stick(foot, top.clone().lerp(foot, 0.35), 0.05, 0.045, mat(COLORS.bark)));
    g.add(stick(top.clone().lerp(foot, 0.35), top, 0.045, 0.03, mat(COLORS.char, { emissive: 0x6a1a04, emissiveIntensity: 0.9 })));
  }
  // Glowing coal bed.
  const coals = mesh(new THREE.CircleGeometry(0.34, 10).rotateX(-Math.PI / 2), mat(0x3a1a0a, { emissive: 0xff5a14, emissiveIntensity: 2.2 }), false);
  coals.position.y = 0.035;
  g.add(coals);
  for (let i = 0; i < 7; i++) {
    const c = mesh(rockGeo(0.045, nextSeed()), mat(0x2a1208, { emissive: 0xff7a22, emissiveIntensity: 1.6 }), false);
    const a = rnd() * Math.PI * 2, r = rnd() * 0.25;
    c.position.set(Math.cos(a) * r, 0.05, Math.sin(a) * r);
    g.add(c);
  }
  return g;
}

/** Lean-to: open side faces -Z. Origin at ground centre. */
export function shelterModel(): THREE.Group {
  const g = new THREE.Group();
  g.name = 'shelter';
  const wood = mat(COLORS.bark);
  const light = mat(COLORS.handle);
  // Front posts and ridge.
  g.add(stick(V(-1.15, 0, -0.05), V(-1.1, 1.9, 0), 0.06, 0.05, wood));
  g.add(stick(V(1.15, 0, -0.05), V(1.1, 1.9, 0), 0.06, 0.05, wood));
  g.add(stick(V(-1.45, 1.86, 0), V(1.45, 1.86, 0), 0.05, 0.05, light));
  // Rafters to the ground at the back.
  for (let i = 0; i < 5; i++) {
    const x = -1.2 + i * 0.6;
    g.add(stick(V(x, 1.9, 0.02), V(x * 1.05, 0, 2.0), 0.035, 0.035, wood));
  }
  // Thatch: overlapping palm strips down the slope.
  const rnd = mulberry32(88);
  const slopeLen = Math.hypot(1.9, 2.0);
  const angle = Math.atan2(1.9, 2.0);
  for (let row = 0; row < 3; row++) {
    for (let i = 0; i < 9; i++) {
      const w = 0.36;
      const geo = faceColors(new THREE.BoxGeometry(w, 0.025, slopeLen * 0.42, 2, 1, 3), rnd() > 0.3 ? COLORS.palm : COLORS.dryLeaf, 0.18);
      const pos = geo.attributes.position as THREE.BufferAttribute;
      for (let k = 0; k < pos.count; k++) pos.setY(k, pos.getY(k) + Math.abs(pos.getX(k)) * -0.25 + (rnd() - 0.5) * 0.01);
      geo.computeVertexNormals();
      const m = mesh(geo, vcMat({ side: THREE.DoubleSide }));
      const t = 0.2 + row * 0.3; // along slope from ridge
      m.position.set(-1.3 + i * 0.33 + (rnd() - 0.5) * 0.05, 1.9 - Math.sin(angle) * slopeLen * t + 0.06 + row * 0.01, Math.cos(angle) * slopeLen * t);
      m.rotation.set(angle, (rnd() - 0.5) * 0.12, (rnd() - 0.5) * 0.1);
      g.add(m);
    }
  }
  // Leaf bed.
  const bed = mesh(faceColors(roughen(new THREE.BoxGeometry(1.9, 0.1, 1.2, 4, 1, 3), 0.04, 4), COLORS.dryLeaf, 0.2), vcMat());
  bed.position.set(0, 0.05, 0.95);
  g.add(bed);
  return g;
}

/**
 * Rain catcher: a lashed tripod holding a palm-leaf funnel over a wooden basin.
 * The child named 'water' is the basin's water surface (Building scales it with the fill).
 */
export function rainCatcherModel(): THREE.Group {
  const g = new THREE.Group();
  g.name = 'rain_catcher';
  const wood = mat(COLORS.bark);
  // Basin: a hollowed log bowl with a rim.
  const bowl = mesh(faceColors(new THREE.CylinderGeometry(0.42, 0.34, 0.3, 14, 1, true), 0x6a4a2e, 0.12), vcMat({ side: THREE.DoubleSide }));
  bowl.position.y = 0.15;
  g.add(bowl);
  const floor = mesh(new THREE.CircleGeometry(0.34, 14).rotateX(-Math.PI / 2), mat(0x4a321e));
  floor.position.y = 0.02;
  g.add(floor);
  const rim = mesh(new THREE.TorusGeometry(0.42, 0.035, 5, 16).rotateX(Math.PI / 2), mat(COLORS.handle));
  rim.position.y = 0.3;
  g.add(rim);
  const water = mesh(new THREE.CircleGeometry(0.39, 16).rotateX(-Math.PI / 2),
    mat(0x2f6f8f, { rough: 0.05, metal: 0.1, transparent: true, opacity: 0.85 }), false);
  water.name = 'water';
  water.position.y = 0.04;
  water.visible = false;
  g.add(water);
  // Tripod of lashed poles.
  const top = V(0, 1.75, 0);
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2 + 0.3;
    g.add(stick(V(Math.cos(a) * 0.72, 0, Math.sin(a) * 0.72), top, 0.045, 0.035, wood));
  }
  const lash = mesh(new THREE.TorusGeometry(0.06, 0.02, 4, 8).rotateX(Math.PI / 2), mat(COLORS.rope));
  lash.position.set(0, 1.6, 0);
  g.add(lash);
  // Funnel of overlapping palm leaves, spout over the basin.
  const rnd = mulberry32(57);
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * Math.PI * 2;
    const geo = faceColors(new THREE.PlaneGeometry(0.42, 0.9, 1, 3), rnd() > 0.25 ? COLORS.palm : COLORS.dryLeaf, 0.18);
    const pos = geo.attributes.position as THREE.BufferAttribute;
    for (let k = 0; k < pos.count; k++) {
      const y = pos.getY(k), x = pos.getX(k);
      pos.setX(k, x * (0.35 + (y + 0.45) * 0.9)); // narrow at the spout
      pos.setZ(k, -Math.abs(x) * 0.25);
    }
    geo.computeVertexNormals();
    const leaf = mesh(geo, vcMat({ side: THREE.DoubleSide }));
    leaf.position.set(Math.cos(a) * 0.36, 1.08, Math.sin(a) * 0.36);
    leaf.rotation.set(0, -a + Math.PI / 2, 0);
    leaf.rotateX(-0.95);
    g.add(leaf);
  }
  // Spout: a rolled leaf pointing down into the basin.
  const spout = mesh(faceColors(new THREE.CylinderGeometry(0.07, 0.03, 0.35, 8, 1, true), COLORS.palm, 0.2), vcMat({ side: THREE.DoubleSide }));
  spout.position.y = 0.6;
  g.add(spout);
  return g;
}

/** Raft: long axis along Z (bow toward -Z). Origin at the waterline centre. */
export function raftModel(): THREE.Group {
  const g = new THREE.Group();
  g.name = 'raft';
  const rnd = mulberry32(19);
  for (let i = 0; i < 7; i++) {
    const len = 2.9 + (rnd() - 0.5) * 0.3;
    const geo = new THREE.CylinderGeometry(0.13, 0.14, len, 7);
    geo.rotateX(Math.PI / 2);
    const m = mesh(geo, [mat(i % 2 ? COLORS.bark : 0x6a4a2e), mat(COLORS.woodEnd), mat(COLORS.woodEnd)]);
    m.position.set(-0.81 + i * 0.27, 0.02, (rnd() - 0.5) * 0.15);
    g.add(m);
  }
  for (const z of [-1.0, 0, 1.0]) {
    g.add(stick(V(-1.0, 0.17, z), V(1.0, 0.17, z), 0.06, 0.06, mat(COLORS.handle)));
    for (let i = 0; i < 7; i += 2) {
      const t = mesh(new THREE.TorusGeometry(0.15, 0.015, 4, 8), mat(COLORS.rope));
      t.position.set(-0.81 + i * 0.27, 0.08, z);
      g.add(t);
    }
  }
  // Short mast with a palm-weave sail.
  g.add(stick(V(0, 0.15, -0.7), V(0, 2.2, -0.7), 0.05, 0.04, mat(COLORS.handle)));
  const sailGeo = new THREE.PlaneGeometry(1.2, 1.3, 4, 4);
  const sp = sailGeo.attributes.position as THREE.BufferAttribute;
  for (let k = 0; k < sp.count; k++) sp.setZ(k, Math.cos(sp.getX(k) * 2.2) * 0.12);
  sailGeo.computeVertexNormals();
  const sail = mesh(faceColors(sailGeo, 0xc8b27a, 0.08), vcMat({ side: THREE.DoubleSide }));
  sail.position.set(0, 1.45, -0.62);
  g.add(sail);
  // Paddle resting across the deck.
  g.add(stick(V(-0.7, 0.25, 0.7), V(0.8, 0.25, 0.45), 0.02, 0.02, mat(COLORS.handle)));
  const blade = mesh(new THREE.BoxGeometry(0.34, 0.02, 0.16), mat(COLORS.woodLight));
  blade.position.set(0.95, 0.25, 0.43);
  blade.rotation.y = 0.16;
  g.add(blade);
  return g;
}

/** Paddle for the view model (grip at origin, shaft along +Y, blade at the bottom). */
export function paddleModel(): THREE.Group {
  const g = new THREE.Group();
  g.add(stick(V(0, -0.9, 0), V(0, 0.35, 0), 0.02, 0.02, mat(COLORS.handle)));
  const blade = mesh(faceColors(new THREE.BoxGeometry(0.16, 0.42, 0.02), COLORS.woodLight, 0.1), vcMat());
  blade.position.y = -1.05;
  g.add(blade);
  return g;
}

/** Supply crate. The lid is a child named 'lid' pivoting at its back edge. */
export function crateModel(): THREE.Group {
  const g = new THREE.Group();
  g.name = 'crate';
  const frame = mat(0x5e4228);
  const W = 1.0, H = 0.55, D = 0.62;
  const body = mesh(faceColors(new THREE.BoxGeometry(W, H, D, 1, 3, 1), 0x9a7446, 0.08), vcMat());
  body.position.y = H / 2;
  g.add(body);
  for (const x of [-W / 2, W / 2]) for (const z of [-D / 2, D / 2]) {
    const post = mesh(new THREE.BoxGeometry(0.07, H + 0.02, 0.07), frame);
    post.position.set(x, H / 2, z);
    g.add(post);
  }
  for (const y of [0.04, H - 0.04]) for (const z of [-D / 2 - 0.01, D / 2 + 0.01]) {
    const b = mesh(new THREE.BoxGeometry(W + 0.04, 0.06, 0.03), frame);
    b.position.set(0, y, z);
    g.add(b);
  }
  // Painted stripe (the ship's colours).
  const stripe = mesh(new THREE.BoxGeometry(W * 0.7, 0.08, 0.005), mat(0x7a2a22));
  stripe.position.set(0, H * 0.55, D / 2 + 0.027);
  g.add(stripe);
  const straw = mesh(faceColors(roughen(new THREE.BoxGeometry(W - 0.1, 0.1, D - 0.1, 3, 1, 2), 0.05, 3), 0xd8c070, 0.2), vcMat());
  straw.position.y = H - 0.08;
  g.add(straw);
  const lid = new THREE.Group();
  lid.name = 'lid';
  lid.position.set(0, H, D / 2); // hinge at the back edge (+Z)
  const lidMesh = mesh(faceColors(new THREE.BoxGeometry(W + 0.04, 0.06, D + 0.04), 0x8a6640, 0.08), vcMat());
  lidMesh.position.set(0, 0.03, -D / 2);
  lid.add(lidMesh);
  for (const x of [-0.3, 0.3]) {
    const b = mesh(new THREE.BoxGeometry(0.07, 0.03, D + 0.04), frame);
    b.position.set(x, 0.07, -D / 2);
    lid.add(b);
  }
  g.add(lid);
  return g;
}

/** Canvas texture of carved Velmoran glyphs (emissive map for a faint golden glow). */
function glyphTexture(seed: number): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 384;
  const x = c.getContext('2d')!;
  x.fillStyle = '#000';
  x.fillRect(0, 0, c.width, c.height);
  const rnd = mulberry32(seed);
  x.strokeStyle = '#fff';
  x.lineCap = 'round';
  x.lineWidth = 5;
  // Sun disc at the top.
  x.beginPath(); x.arc(128, 62, 26, 0, Math.PI * 2); x.stroke();
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    x.beginPath(); x.moveTo(128 + Math.cos(a) * 34, 62 + Math.sin(a) * 34); x.lineTo(128 + Math.cos(a) * 46, 62 + Math.sin(a) * 46); x.stroke();
  }
  x.lineWidth = 4;
  for (let row = 0; row < 6; row++) {
    for (let col = 0; col < 5; col++) {
      const cx = 36 + col * 46, cy = 132 + row * 42;
      x.beginPath();
      const k = Math.floor(rnd() * 5);
      if (k === 0) { x.moveTo(cx - 12, cy + 12); x.lineTo(cx, cy - 12); x.lineTo(cx + 12, cy + 12); }
      else if (k === 1) { x.arc(cx, cy, 11, rnd() * 3, rnd() * 3 + 4); }
      else if (k === 2) { x.moveTo(cx - 12, cy); x.lineTo(cx + 12, cy); x.moveTo(cx, cy - 12); x.lineTo(cx, cy + 12); }
      else if (k === 3) { x.moveTo(cx - 10, cy - 12); x.lineTo(cx + 10, cy - 4); x.lineTo(cx - 10, cy + 4); x.lineTo(cx + 10, cy + 12); }
      else { x.rect(cx - 9, cy - 9, 18, 18); x.moveTo(cx, cy - 4); x.lineTo(cx, cy + 4); }
      x.stroke();
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Carved lore tablet. Face toward -Z. */
export function tabletModel(seed: number): THREE.Group {
  const g = new THREE.Group();
  g.name = 'tablet';
  const glyphs = glyphTexture(seed);
  const slabGeo = new THREE.BoxGeometry(1.0, 1.5, 0.2, 1, 1, 1);
  const stone = new THREE.MeshStandardMaterial({ color: 0x8e877c, roughness: 0.95, flatShading: true });
  const face = new THREE.MeshStandardMaterial({
    color: 0x8e877c, roughness: 0.9, bumpMap: glyphs, bumpScale: -3,
    emissive: 0xffb04a, emissiveMap: glyphs, emissiveIntensity: 0.9,
  });
  // BoxGeometry groups: +x, -x, +y, -y, +z, -z
  const slab = new THREE.Mesh(slabGeo, [stone, stone, stone, stone, stone, face]);
  slab.castShadow = slab.receiveShadow = true;
  slab.position.y = 0.95;
  slab.rotation.x = -0.08;
  g.add(slab);
  const moss = mesh(faceColors(roughen(new THREE.BoxGeometry(1.02, 0.08, 0.24, 3, 1, 1), 0.04, seed), 0x4d6b2a, 0.2), vcMat());
  moss.position.set(0, 1.72, 0.06);
  moss.rotation.x = -0.08;
  g.add(moss);
  for (let i = 0; i < 3; i++) {
    const b = mesh(faceColors(rockGeo(0.22, seed + i), COLORS.darkStone, 0.12), vcMat());
    b.scale.y = 0.6;
    b.position.set(-0.45 + i * 0.45, 0.1, 0.05);
    g.add(b);
  }
  return g;
}

/** Stone brazier for the beacon (used only when the land props don't provide one). */
export function brazierModel(): THREE.Group {
  const g = new THREE.Group();
  const base = mesh(faceColors(roughen(new THREE.CylinderGeometry(1.5, 1.8, 0.9, 10, 1), 0.08, 3), COLORS.darkStone, 0.1), vcMat());
  base.position.y = 0.45;
  g.add(base);
  const pts = [[0.6, 0], [1.1, 0.1], [1.45, 0.45], [1.5, 0.6], [1.35, 0.62], [1.0, 0.3], [0, 0.25]].map(([x, y]) => new THREE.Vector2(x, y));
  const bowl = mesh(faceColors(new THREE.LatheGeometry(pts, 12), 0x5a4a3a, 0.1), vcMat({ rough: 0.6, metal: 0.3, side: THREE.DoubleSide }));
  bowl.position.y = 0.9;
  g.add(bowl);
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2 + Math.PI / 2;
    const notch = mesh(new THREE.CylinderGeometry(0.16, 0.2, 0.25, 6), mat(0x3a302a));
    notch.position.set(Math.cos(a) * 1.3, 1.6, Math.sin(a) * 1.3);
    g.add(notch);
  }
  return g;
}

/** Rescue ship: three-masted, bow toward -Z, ~30 m long. */
export function shipModel(): THREE.Group {
  const g = new THREE.Group();
  g.name = 'rescueShip';
  const hullGeo = new THREE.BoxGeometry(7, 4, 30, 6, 3, 16);
  const hp = hullGeo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < hp.count; i++) {
    const x = hp.getX(i), y = hp.getY(i), z = hp.getZ(i);
    const t = z / 15; // -1 bow .. 1 stern
    const bow = t < 0 ? 1 - Math.pow(-t, 2.2) : 1 - Math.pow(t, 6) * 0.25;
    const keel = y < 0 ? 1 - (-y / 2) * 0.55 : 1;
    const sheer = Math.pow(Math.abs(t), 2) * 1.4 * (y > 0 ? 1 : 0.2);
    hp.setXYZ(i, x * bow * keel, y + sheer, z);
  }
  hullGeo.computeVertexNormals();
  const hull = mesh(faceColors(hullGeo, 0x3b2a1e, 0.08), vcMat({ rough: 0.8 }), false);
  hull.position.y = 1;
  g.add(hull);
  const stripe = mesh(new THREE.BoxGeometry(7.1, 0.35, 24), mat(0xc9b27a));
  stripe.position.y = 2.2;
  g.add(stripe);
  const sail = mat(0xefe6d0, { side: THREE.DoubleSide, rough: 0.9 });
  const masts: Array<[number, number]> = [[-8, 20], [0, 24], [8, 18]];
  for (const [z, h] of masts) {
    g.add(stick(V(0, 3, z), V(0, 3 + h, z), 0.28, 0.18, mat(0x4a3526)));
    for (let k = 0; k < 3; k++) {
      const w = 9 - k * 2.2, hh = h * 0.24;
      const geo = new THREE.PlaneGeometry(w, hh, 4, 2);
      const p = geo.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < p.count; i++) p.setZ(i, Math.cos((p.getX(i) / w) * Math.PI) * -0.9);
      geo.computeVertexNormals();
      const s = mesh(geo, sail, false);
      s.position.set(0, 3 + h * (0.28 + k * 0.27), z - 0.4);
      g.add(s);
      g.add(stick(V(-w / 2 - 0.3, 3 + h * (0.28 + k * 0.27) + hh / 2, z), V(w / 2 + 0.3, 3 + h * (0.28 + k * 0.27) + hh / 2, z), 0.1, 0.1, mat(0x4a3526)));
    }
  }
  const flag = mesh(new THREE.PlaneGeometry(2.4, 1.2), mat(0xb3261e, { side: THREE.DoubleSide }), false);
  flag.position.set(0, 28.5, -1.3);
  g.add(flag);
  for (const z of [-12, 12]) {
    const lantern = mesh(new THREE.SphereGeometry(0.35, 6, 4), mat(0xffd08a, { emissive: 0xffb050, emissiveIntensity: 4 }), false);
    lantern.position.set(0, 5, z);
    g.add(lantern);
  }
  return g;
}

/** Soft radial gradient used for glows under shards and around the beacon. */
let glowTex: THREE.CanvasTexture | null = null;
export function glowTexture(): THREE.CanvasTexture {
  if (glowTex) return glowTex;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const x = c.getContext('2d')!;
  const gr = x.createRadialGradient(64, 64, 0, 64, 64, 64);
  gr.addColorStop(0, 'rgba(255,255,255,1)');
  gr.addColorStop(0.25, 'rgba(255,255,255,0.55)');
  gr.addColorStop(1, 'rgba(255,255,255,0)');
  x.fillStyle = gr;
  x.fillRect(0, 0, 128, 128);
  glowTex = new THREE.CanvasTexture(c);
  return glowTex;
}
