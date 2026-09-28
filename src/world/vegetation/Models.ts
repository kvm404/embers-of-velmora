import * as THREE from 'three';
import { mulberry32, lerp } from '../../utils/noise';
import { GeoBuilder } from './GeoBuilder';
import { atlasRect, type AtlasCell } from './LeafAtlas';
import { SURF } from './Materials';

/**
 * Procedural plant geometry (built once at load time; allocation here is fine).
 * Every model is authored at a reference size and varied per instance through
 * the instance matrix (yaw, scale) and instance colour.
 *
 * Models return separate builders for the opaque part (solid material) and the
 * alpha-cutout part (foliage material) so each species costs two draw calls.
 */
const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const UP = V(0, 1, 0);
const col = (hex: string) => new THREE.Color(hex);

export interface PlantModel {
  solid: GeoBuilder;
  leaves: GeoBuilder;
  /** Where the trunk collider runs (model space): base → top. */
  collA: THREE.Vector3;
  collB: THREE.Vector3;
  collR: number;
  /** Height of the crown (for falling-leaf effects and fall length). */
  crown: THREE.Vector3;
}

interface FrondOpts {
  origin: THREE.Vector3;
  yaw: number;
  elev: number;
  len: number;
  width: number;
  droop: number;
  segs: number;
  cell: AtlasCell;
  color: THREE.Color;
  flex0: number;
  flex1: number;
  fold: number;
  shape: (s: number) => number;
  roll?: number;
}

/** A leaf strip that arches from `origin` and droops under its own weight, V-folded along the midrib. */
export function frond(b: GeoBuilder, o: FrondOpts): void {
  const [u0, v0, u1, v1] = atlasRect(o.cell);
  const hx = Math.cos(o.yaw), hz = Math.sin(o.yaw);
  const side = V(-hz, 0, hx);
  const p = o.origin.clone();
  const d = V();
  const n = V();
  const tmp = V();
  const step = o.len / o.segs;
  const rows: number[] = [];
  const dirAt = (s: number, out: THREE.Vector3) => {
    const a = o.elev - o.droop * Math.pow(s, 1.4);
    return out.set(hx * Math.cos(a), Math.sin(a), hz * Math.cos(a));
  };
  for (let k = 0; k <= o.segs; k++) {
    const s = k / o.segs;
    if (k > 0) p.addScaledVector(dirAt((k - 0.5) / o.segs, tmp), step);
    dirAt(s, d);
    n.crossVectors(side, d).normalize();
    const roll = (o.roll ?? 0) * s;
    const sd = side.clone().applyAxisAngle(d, roll);
    const nn = n.clone().applyAxisAngle(d, roll);
    const w = o.width * o.shape(s);
    const flex = lerp(o.flex0, o.flex1, s);
    const v = lerp(v0, v1, s);
    const l = p.clone().addScaledVector(sd, w).addScaledVector(nn, -o.fold * w);
    const r = p.clone().addScaledVector(sd, -w).addScaledVector(nn, -o.fold * w);
    rows.push(
      b.vertex(l, nn.clone().addScaledVector(sd, 0.4).normalize(), u0, v, o.color, flex, s),
      b.vertex(p, nn, (u0 + u1) / 2, v, o.color, flex, s * 0.6),
      b.vertex(r, nn.clone().addScaledVector(sd, -0.4).normalize(), u1, v, o.color, flex, s),
    );
  }
  for (let k = 0; k < o.segs; k++) {
    const a = k * 3, c = (k + 1) * 3;
    b.quad(rows[a], rows[a + 1], rows[c + 1], rows[c]);
    b.quad(rows[a + 1], rows[a + 2], rows[c + 2], rows[c + 1]);
  }
}

/** A square leaf card. `shadeFrom` gives rounded canopy lighting (normals point away from it). */
export function card(
  b: GeoBuilder, center: THREE.Vector3, normal: THREE.Vector3, spin: number, half: number, cell: AtlasCell,
  color: THREE.Color, flex: number, flutter: number, shadeFrom: THREE.Vector3 | null,
): void {
  const [u0, v0, u1, v1] = atlasRect(cell);
  const nrm = normal.clone().normalize();
  const ref = Math.abs(nrm.y) > 0.9 ? V(1, 0, 0) : UP;
  const t1 = V().crossVectors(nrm, ref).normalize().applyAxisAngle(nrm, spin);
  const t2 = V().crossVectors(nrm, t1).normalize();
  const corners: Array<[number, number, number, number]> = [[-1, -1, u0, v0], [1, -1, u1, v0], [1, 1, u1, v1], [-1, 1, u0, v1]];
  const idx: number[] = [];
  for (const [a, c, u, v] of corners) {
    const p = center.clone().addScaledVector(t1, a * half).addScaledVector(t2, c * half);
    let sn = nrm;
    if (shadeFrom) sn = p.clone().sub(shadeFrom).multiply(V(1, 0.7, 1)).normalize().addScaledVector(UP, 0.6).normalize();
    idx.push(b.vertex(p, sn, u, v, color, flex, flutter));
  }
  b.quad(idx[0], idx[1], idx[2], idx[3]);
}

// ───────────────────────────── palm ─────────────────────────────

export function palmModel(seed: number, lean: number, lod: 0 | 1): PlantModel {
  const rand = mulberry32(seed);
  const solid = new GeoBuilder();
  const leaves = new GeoBuilder();
  const H = 9;
  const N = lod ? 5 : 13;
  const path: THREE.Vector3[] = [];
  const wob = rand() * 6;
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    path.push(V(
      lean * H * Math.pow(t, 1.8) + Math.sin(t * 4 + wob) * 0.12 * t,
      t * H,
      Math.sin(t * 3 + wob * 1.7) * 0.18 * t,
    ));
  }
  const base = col('#8a7a66'), mid = col('#a39680'), top = col('#8f8a62');
  solid.tube(
    path,
    (i) => {
      const t = i / N;
      return 0.17 + 0.06 * (1 - t) + 0.16 * Math.exp(-t * H / 0.55);
    },
    lod ? 5 : 9,
    (i) => {
      const t = i / N;
      return { color: t < 0.5 ? base.clone().lerp(mid, t * 2) : mid.clone().lerp(top, (t - 0.5) * 2), flex: 0.4 * t * t };
    },
    SURF.PALM,
  );
  const T = path[N].clone();
  const flexTop = 0.4;
  // Crown: frond boots and a coconut cluster.
  solid.sphere(T.clone().add(V(0, 0.05, 0)), 0.26, lod ? 5 : 8, lod ? 3 : 5, col('#6b5d3c'), flexTop, SURF.PLAIN, 1.3);
  if (!lod) {
    const nuts = 4 + Math.floor(rand() * 3);
    for (let k = 0; k < nuts; k++) {
      const a = (k / nuts) * Math.PI * 2 + rand() * 0.5;
      const c = V(Math.cos(a) * 0.25, -0.32 - rand() * 0.12, Math.sin(a) * 0.25).add(T);
      solid.sphere(c, 0.12 + rand() * 0.02, 7, 5, rand() < 0.5 ? col('#5a4822') : col('#66702c'), flexTop, SURF.PLAIN, 1.15);
    }
  }
  const F = lod ? 8 : 13;
  const greens = ['#5c8a2c', '#6c9632', '#4f7d27', '#7e9a3a'];
  for (let k = 0; k < F; k++) {
    const yaw = (k / F) * Math.PI * 2 + (rand() - 0.5) * 0.4;
    const young = k % 4 === 0;
    frond(leaves, {
      origin: T.clone().add(V(Math.cos(yaw) * 0.12, 0.1, Math.sin(yaw) * 0.12)),
      yaw,
      elev: young ? 0.9 + rand() * 0.3 : 0.15 + rand() * 0.5,
      len: 3.6 + rand() * 1.0,
      width: 0.62 + rand() * 0.12,
      droop: young ? 1.2 : 1.6 + rand() * 0.8,
      segs: lod ? 4 : 9,
      cell: 'palm',
      color: col(greens[Math.floor(rand() * greens.length)]),
      flex0: flexTop, flex1: flexTop + 0.55,
      fold: 0.35,
      shape: (s) => (s < 0.08 ? 0.06 : Math.pow(Math.sin(Math.PI * Math.min(1, (s - 0.05) * 1.02)), 0.5)),
      roll: (rand() - 0.5) * 0.6,
    });
  }
  if (!lod) {
    // One or two dead fronds hanging against the trunk.
    for (let k = 0; k < 2; k++) {
      const yaw = rand() * Math.PI * 2;
      frond(leaves, {
        origin: T.clone().add(V(0, -0.15, 0)), yaw, elev: -0.9, len: 2.8, width: 0.45, droop: 0.5, segs: 5,
        cell: 'palm', color: col('#9a7a45'), flex0: flexTop, flex1: flexTop + 0.2, fold: 0.5,
        shape: (s) => (s < 0.1 ? 0.08 : Math.pow(Math.sin(Math.PI * s), 0.6) * 0.8),
      });
    }
  }
  return { solid, leaves, collA: path[0].clone(), collB: path[Math.round(N * 0.45)].clone(), collR: 0.3, crown: T };
}

// ───────────────────────────── jungle broadleaf ─────────────────────────────

export function jungleModel(seed: number, emergent: boolean, lod: 0 | 1): PlantModel {
  const rand = mulberry32(seed);
  const solid = new GeoBuilder();
  const leaves = new GeoBuilder();
  const H = emergent ? 19 : 13;
  const hTop = H * (emergent ? 0.78 : 0.66);
  const r0 = emergent ? 0.55 : 0.4;
  const N = lod ? 4 : 10;
  const ph = rand() * 6;
  const path: THREE.Vector3[] = [];
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    path.push(V(Math.sin(t * 3.1 + ph) * 0.35 * t, t * hTop, Math.cos(t * 2.3 + ph) * 0.3 * t));
  }
  const barkCol = col(emergent ? '#9d9585' : '#85796a');
  const finPhase = rand() * 6;
  const fins = emergent ? 6 : 5;
  solid.tube(
    path,
    (i, ang) => {
      const t = i / N;
      const y = t * hTop;
      let r = lerp(r0, r0 * 0.5, t) * (1 + 0.45 * Math.exp(-y / 0.5));
      if (!lod) r += Math.pow(Math.max(0, Math.cos(fins * 0.5 * (ang + finPhase))), 8) * r0 * (emergent ? 2.4 : 1.6) * Math.exp(-y / (emergent ? 1.8 : 1.1));
      return r;
    },
    lod ? 6 : 14,
    (i) => ({ color: barkCol.clone().multiplyScalar(0.85 + 0.25 * (i / N)), flex: 0.25 * Math.pow(i / N, 2) }),
    SURF.BARK,
  );
  const top = path[N];
  // Branches
  const nb = lod ? 3 : emergent ? 6 : 5;
  const tips: THREE.Vector3[] = [top.clone().add(V(0, 1.2, 0))];
  const flexAt = (y: number) => 0.25 * Math.pow(Math.min(1, y / hTop), 2);
  for (let k = 0; k < nb; k++) {
    const yaw = (k / nb) * Math.PI * 2 + rand() * 0.8;
    const t0 = (emergent ? 0.82 : 0.55) + rand() * 0.4 * (emergent ? 0.45 : 1);
    const i0 = Math.min(N - 1, Math.floor(t0 * N));
    const start = path[i0].clone().lerp(path[i0 + 1], t0 * N - i0);
    const elev = emergent ? 0.25 + rand() * 0.3 : 0.45 + rand() * 0.45;
    const L = H * (emergent ? 0.34 : 0.3) * (0.8 + rand() * 0.4);
    const bp: THREE.Vector3[] = [];
    const segs = lod ? 2 : 4;
    for (let s = 0; s <= segs; s++) {
      const u = s / segs;
      const e = elev + u * 0.35;
      bp.push(start.clone().add(V(Math.cos(yaw) * Math.cos(e) * L * u, Math.sin(e) * L * u + u * u * 0.6, Math.sin(yaw) * Math.cos(e) * L * u)));
    }
    const f0 = flexAt(start.y);
    solid.tube(bp, (i) => lerp(r0 * 0.42, r0 * 0.12, i / segs), lod ? 4 : 6,
      (i) => ({ color: barkCol, flex: f0 + 0.15 * (i / segs) }), SURF.BARK);
    tips.push(bp[segs]);
    tips.push(bp[Math.floor(segs / 2)].clone().add(V(0, 0.9, 0)));
    if (!lod && k < 3) {
      // liana hanging from mid-branch
      const a = bp[Math.max(1, Math.floor(segs * 0.7))];
      const hang = 3 + rand() * 4;
      const vp: THREE.Vector3[] = [];
      for (let s = 0; s <= 6; s++) {
        const u = s / 6;
        vp.push(a.clone().add(V(Math.sin(u * 2.5) * 0.4, -u * hang, Math.cos(u * 2) * 0.25 * u)));
      }
      solid.tube(vp, () => 0.03, 3, (i) => ({ color: col('#4f5a2a'), flex: f0 + 0.2 + 0.25 * (i / 6) }), SURF.PLAIN);
    }
  }
  // Canopy
  const centre = V();
  for (const t of tips) centre.add(t);
  centre.divideScalar(tips.length).add(V(0, -1.2, 0));
  const greens = ['#3d6b22', '#4b7a2a', '#335e1d', '#557f2c'];
  const per = lod ? 3 : 6;
  const half = (lod ? 2.5 : 2.0) * (H / 13) * (emergent ? 1.05 : 1);
  for (const t of tips) {
    const cc = col(greens[Math.floor(rand() * greens.length)]);
    for (let k = 0; k < per; k++) {
      const c = t.clone().add(V((rand() - 0.5) * 2.4, (rand() - 0.35) * 1.4, (rand() - 0.5) * 2.4));
      const n = V((rand() - 0.5) * 1.2, 1.2 + rand(), (rand() - 0.5) * 1.2);
      card(leaves, c, n, rand() * 6.28, half * (0.8 + rand() * 0.4), 'broadleaf', cc, flexAt(c.y) + 0.12, 0.6, centre);
    }
  }
  return { solid, leaves, collA: path[0].clone(), collB: path[Math.round(N * 0.5)].clone(), collR: r0 * 1.15, crown: centre };
}

// ───────────────────────────── understory ─────────────────────────────

export function fernModel(seed: number): GeoBuilder {
  const rand = mulberry32(seed);
  const b = new GeoBuilder();
  const n = 11;
  for (let k = 0; k < n; k++) {
    const yaw = (k / n) * Math.PI * 2 + rand() * 0.4;
    frond(b, {
      origin: V(Math.cos(yaw) * 0.04, 0.02, Math.sin(yaw) * 0.04), yaw,
      elev: 0.6 + rand() * 0.6, len: 0.9 + rand() * 0.45, width: 0.21, droop: 1.7 + rand() * 0.7, segs: 5,
      cell: 'fern', color: col(rand() < 0.5 ? '#4a7a26' : '#5b8a2f'), flex0: 0, flex1: 0.16, fold: 0.25,
      shape: (s) => Math.pow(Math.sin(Math.PI * Math.min(1, 0.12 + s * 0.9)), 0.8),
      roll: (rand() - 0.5) * 0.8,
    });
  }
  return b;
}

export const BUSH_RADIUS = 0.8;

export function bushModel(seed: number): GeoBuilder {
  const rand = mulberry32(seed);
  const b = new GeoBuilder();
  const centre = V(0, 0.45, 0);
  for (let k = 0; k < 20; k++) {
    const a = rand() * Math.PI * 2;
    const e = Math.asin(rand() * 0.95);
    const dir = V(Math.cos(a) * Math.cos(e), Math.sin(e), Math.sin(a) * Math.cos(e));
    const c = centre.clone().addScaledVector(dir.clone().multiply(V(1, 0.75, 1)), BUSH_RADIUS * (0.45 + rand() * 0.4));
    const n = dir.clone().add(V((rand() - 0.5), rand(), (rand() - 0.5)));
    card(b, c, n, rand() * 6.28, 0.42 + rand() * 0.12, 'bush', col(rand() < 0.5 ? '#3d6a22' : '#4b7629'), 0.05 + c.y * 0.05, 0.5, V(0, 0.1, 0));
  }
  return b;
}

/** Berry clusters matching bushModel's silhouette (drawn as a separate mesh so they can be picked). */
export function berryModel(seed: number): GeoBuilder {
  const rand = mulberry32(seed);
  const b = new GeoBuilder();
  const centre = V(0, 0.45, 0);
  for (let k = 0; k < 16; k++) {
    const a = rand() * Math.PI * 2;
    const e = Math.asin(0.1 + rand() * 0.75);
    const dir = V(Math.cos(a) * Math.cos(e), Math.sin(e) * 0.75, Math.sin(a) * Math.cos(e));
    const c = centre.clone().addScaledVector(dir, BUSH_RADIUS * 0.92);
    for (let j = 0; j < 3; j++) {
      const p = c.clone().add(V((rand() - 0.5) * 0.08, (rand() - 0.5) * 0.08, (rand() - 0.5) * 0.08));
      b.sphere(p, 0.035 + rand() * 0.012, 6, 4, col('#b3122a').multiplyScalar(0.8 + rand() * 0.3), 0.06 + p.y * 0.05, SURF.PLAIN);
    }
  }
  return b;
}

/** Tall grass tuft: tapered, arching blades (opaque, double sided). */
export function grassClumpModel(seed: number, blades = 24): GeoBuilder {
  const rand = mulberry32(seed);
  const b = new GeoBuilder();
  const base = col('#2f4a14'), tip = col('#a3a650');
  for (let k = 0; k < blades; k++) {
    const yaw = rand() * Math.PI * 2;
    const r = Math.sqrt(rand()) * 0.16;
    const o = V(Math.cos(yaw) * r, 0, Math.sin(yaw) * r);
    const h = 0.55 + rand() * 0.55;
    const lean = 0.15 + rand() * 0.55;
    const segs = 4;
    const w0 = 0.028 + rand() * 0.018;
    const dx = Math.cos(yaw), dz = Math.sin(yaw);
    const side = V(-dz, 0, dx);
    const rows: number[] = [];
    const p = o.clone();
    for (let s = 0; s <= segs; s++) {
      const u = s / segs;
      const a = Math.PI / 2 - lean * (0.3 + u * u * 1.6);
      if (s > 0) p.add(V(dx * Math.cos(a), Math.sin(a), dz * Math.cos(a)).multiplyScalar(h / segs));
      const w = w0 * (1 - u * 0.92);
      const n = V(dx * 0.6, 1, dz * 0.6).normalize();
      const c = base.clone().lerp(tip, Math.pow(u, 0.8));
      rows.push(
        b.vertex(p.clone().addScaledVector(side, w), n, 0, u, c, u * u * 0.22, u * 0.35),
        b.vertex(p.clone().addScaledVector(side, -w), n, 1, u, c, u * u * 0.22, u * 0.35),
      );
    }
    for (let s = 0; s < segs; s++) b.quad(rows[s * 2], rows[s * 2 + 1], rows[s * 2 + 3], rows[s * 2 + 2]);
  }
  return b;
}

/** Wildflowers: a few stems with five-petal heads. Petals take the instance colour; stems don't. */
export function flowerModel(seed: number): GeoBuilder {
  const rand = mulberry32(seed);
  const b = new GeoBuilder();
  const stemC = col('#3d6a1f'), eye = col('#e8b52a');
  const stems = 3 + Math.floor(rand() * 3);
  for (let k = 0; k < stems; k++) {
    const a = rand() * Math.PI * 2;
    const o = V(Math.cos(a) * rand() * 0.18, 0, Math.sin(a) * rand() * 0.18);
    const h = 0.28 + rand() * 0.3;
    const lean = V((rand() - 0.5) * 0.12, 0, (rand() - 0.5) * 0.12);
    const path = [o.clone(), o.clone().add(V(0, h * 0.5, 0)).addScaledVector(lean, 0.4), o.clone().add(V(0, h, 0)).add(lean)];
    b.tube(path, () => 0.007, 3, (i) => ({ color: stemC, flex: (i / 2) * 0.08, flutter: 0 }), SURF.PLAIN);
    for (let i = b.tint.length - 12; i < b.tint.length; i++) b.tint[i] = 0;
    const head = path[2];
    const petals = 5 + Math.floor(rand() * 2);
    const pl = 0.05 + rand() * 0.035;
    for (let p = 0; p < petals; p++) {
      const ang = (p / petals) * Math.PI * 2 + rand() * 0.2;
      const d = V(Math.cos(ang), 0.35, Math.sin(ang)).normalize();
      const s = V(-Math.sin(ang), 0, Math.cos(ang));
      const tipP = head.clone().addScaledVector(d, pl);
      const n = V(0, 1, 0);
      const white = col('#f4f1ea');
      const i0 = b.vertex(head, n, 0.5, 0, white, 0.1, 0.4);
      const i1 = b.vertex(head.clone().addScaledVector(d, pl * 0.5).addScaledVector(s, pl * 0.32), n, 0, 0.5, white, 0.1, 0.4);
      const i2 = b.vertex(tipP, n, 0.5, 1, white, 0.1, 0.5);
      const i3 = b.vertex(head.clone().addScaledVector(d, pl * 0.5).addScaledVector(s, -pl * 0.32), n, 1, 0.5, white, 0.1, 0.4);
      b.quad(i0, i1, i2, i3);
    }
    b.sphere(head.clone().add(V(0, 0.008, 0)), 0.014, 5, 3, eye, 0.1, SURF.PLAIN);
    // the eye keeps its own colour
    for (let i = b.tint.length - 24; i < b.tint.length; i++) b.tint[i] = 0;
  }
  // basal leaves
  for (let k = 0; k < 5; k++) {
    const yaw = rand() * Math.PI * 2;
    const dx = Math.cos(yaw), dz = Math.sin(yaw);
    const side = V(-dz, 0, dx);
    const L = 0.18 + rand() * 0.1;
    const n = V(0, 1, 0);
    const a = b.vertex(V(0, 0.01, 0), n, 0, 0, stemC, 0, 0, SURF.PLAIN, 0);
    const m1 = b.vertex(V(dx * L * 0.5, 0.06, dz * L * 0.5).addScaledVector(side, 0.03), n, 0, 0.5, stemC, 0.02, 0.2, SURF.PLAIN, 0);
    const t = b.vertex(V(dx * L, 0.03, dz * L), n, 0, 1, stemC, 0.04, 0.3, SURF.PLAIN, 0);
    const m2 = b.vertex(V(dx * L * 0.5, 0.06, dz * L * 0.5).addScaledVector(side, -0.03), n, 0, 0.5, stemC, 0.02, 0.2, SURF.PLAIN, 0);
    b.quad(a, m1, t, m2);
  }
  return b;
}

// ───────────────────────────── pickups ─────────────────────────────

export function stickModel(seed: number): GeoBuilder {
  const rand = mulberry32(seed);
  const b = new GeoBuilder();
  const c = col('#7a5a3a');
  const main = [V(-0.45, 0.03, 0), V(-0.1, 0.045, 0.03), V(0.2, 0.04, -0.02), V(0.45, 0.03, 0.01)];
  b.tube(main, (i) => 0.032 - i * 0.004, 5, () => ({ color: c, flex: 0 }), SURF.BARK, true);
  const fork = [V(0.05, 0.04, 0.0), V(0.2, 0.05, 0.12), V(0.3, 0.05, 0.2 + rand() * 0.05)];
  b.tube(fork, (i) => 0.018 - i * 0.004, 4, () => ({ color: c, flex: 0 }), SURF.BARK, true);
  return b;
}

export function coconutModel(): GeoBuilder {
  const b = new GeoBuilder();
  b.sphere(V(0, 0.12, 0), 0.13, 9, 6, col('#6a5226'), 0, SURF.PLAIN, 1.15);
  return b;
}
