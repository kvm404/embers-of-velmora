import * as THREE from 'three';
import type { WorldQuery } from '../../world/types';
import { PartBatch } from './PartBatch';
import { solveTwoBone, segmentMatrix, rootMatrix, localMatrix, toWorld, dirToWorld, damp } from './rig';
import { smoothstep } from '../../utils/noise';

/** Proportions of a four-legged animal (metres, root-local: +z forward, y up, origin on the ground). */
export interface QuadSpec {
  hipY: number;
  /** Front (shoulder) and rear hip joints; x is the half-width. */
  front: { x: number; z: number };
  rear: { x: number; z: number };
  upper: number;
  lower: number;
  /** Neck joint (head part origin) and tail root. */
  neck: { y: number; z: number };
  tail: { y: number; z: number };
  tailLen: number;
  /** Jaw hinge in head space, if the head has a separate jaw. */
  jaw?: { y: number; z: number };
  /** Eye positions in head space (x mirrored), if eyes are a separate part. */
  eye?: { x: number; y: number; z: number };
  /** Stride length (m) per gait. */
  stride: { walk: number; trot: number; gallop: number };
  /** Speeds where trot and gallop take over. */
  trotAt: number;
  gallopAt: number;
  lift: number;
  /** Lateral half-extent of the lying body when dead (for the tip-over pose). */
  lieHalfWidth: number;
  /** Front leg bend: +1 carpus forward (ungulates), -1 elbow back (canines). */
  frontPole?: number;
  /** Size of the additive eye-glow billboards (m), when a glow batch is present. */
  glowSize?: number;
  /** Neutral paw placement relative to the front / rear joint along z (default +0.02 / -0.02). */
  footZ?: { front: number; rear: number };
  /** How far a full crouch lowers the hips (fraction of hipY) and dips the shoulders (rad). */
  crouchDepth?: { drop: number; pitch: number };
}

export interface QuadBatches {
  body: PartBatch;
  head: PartBatch;
  upper: PartBatch;
  lower: PartBatch;
  tail: PartBatch;
  tail2?: PartBatch;
  jaw?: PartBatch;
  eye?: PartBatch;
  /** Camera-facing additive halos around the eyes. */
  glow?: PartBatch;
}

// Phase offsets per leg [LF, RF, LH, RH] and duty factor for each gait.
const GAITS = {
  walk: { off: [0.25, 0.75, 0.0, 0.5], duty: 0.64 },
  trot: { off: [0.0, 0.5, 0.5, 0.0], duty: 0.5 },
  gallop: { off: [0.0, 0.12, 0.55, 0.65], duty: 0.36 },
};

/** Animation inputs + persistent pose state for one animal. */
export class QuadPose {
  // inputs (set by AI)
  x = 0; z = 0; groundY = 0;
  yaw = 0;
  speed = 0;
  headYaw = 0; headPitch = 0;
  /** 0..1 head down to the ground. */
  graze = 0;
  /** 0..1 body lowered (stalking crouch). */
  crouch = 0;
  jaw = 0;
  /** Snort/head-toss pulse, decays. */
  snort = 0;
  flinch = 0;
  flinchSide = 1;
  flash = 0;
  /** Seconds since death, or -1 while alive. */
  dead = -1;
  deadSide = 1;
  tailWag = 1;
  scale = 1;
  /** Sinks the carcass before despawn (m). */
  sink = 0;
  // state
  phase = Math.random();
  off = [...GAITS.walk.off];
  duty = GAITS.walk.duty;
  pitch = 0; roll = 0; bodyY = 0;
  hp = 0; hr = 0;
  t = Math.random() * 100;
  visible = false;
  readonly slots: {
    body: number; head: number; upper: number[]; lower: number[]; tail: number; tail2: number; jaw: number; eyes: number[]; glows: number[];
  };

  constructor(b: QuadBatches) {
    this.slots = {
      body: b.body.alloc(), head: b.head.alloc(),
      upper: [b.upper.alloc(), b.upper.alloc(), b.upper.alloc(), b.upper.alloc()],
      lower: [b.lower.alloc(), b.lower.alloc(), b.lower.alloc(), b.lower.alloc()],
      tail: b.tail.alloc(), tail2: b.tail2 ? b.tail2.alloc() : -1,
      jaw: b.jaw ? b.jaw.alloc() : -1,
      eyes: b.eye ? [b.eye.alloc(), b.eye.alloc()] : [],
      glows: b.glow ? [b.glow.alloc(), b.glow.alloc()] : [],
    };
  }
}

const ROOT = new THREE.Matrix4();
const HEAD = new THREE.Matrix4();
const TAIL = new THREE.Matrix4();
const M = new THREE.Matrix4();
const Q = new THREE.Quaternion();
const P = new THREE.Vector3();
const hip = new THREE.Vector3();
const knee = new THREE.Vector3();
const foot = new THREE.Vector3();
const reach = new THREE.Vector3();
const pole = new THREE.Vector3();
const GP = new THREE.Vector3();
const GS = new THREE.Vector3();

/**
 * Procedural quadruped animation: phase-based gait cycles (walk / trot /
 * rotary gallop) with planted feet on the terrain, 2-bone leg IK, terrain
 * pitch/roll, body bob, head look/graze/snort, jaw, tail swish, hit flinch and
 * a tip-over death.
 */
export class QuadAnimator {
  /** Camera orientation for billboards (set by the owner each frame). */
  readonly billboard = new THREE.Quaternion();

  constructor(private readonly spec: QuadSpec, private readonly b: QuadBatches, private readonly world: WorldQuery) {}

  hide(p: QuadPose): void {
    const b = this.b, s = p.slots;
    b.body.hide(s.body); b.head.hide(s.head); b.tail.hide(s.tail);
    if (b.tail2) b.tail2.hide(s.tail2);
    if (b.jaw) b.jaw.hide(s.jaw);
    for (let i = 0; i < 4; i++) { b.upper.hide(s.upper[i]); b.lower.hide(s.lower[i]); }
    if (b.eye) for (const e of s.eyes) b.eye.hide(e);
    if (b.glow) for (const e of s.glows) b.glow.hide(e);
    p.visible = false;
  }

  animate(p: QuadPose, dt: number): void {
    const sp = this.spec, b = this.b, w = this.world, sl = p.slots;
    const sc = p.scale;
    p.visible = true;
    p.t += dt;
    const alive = p.dead < 0;

    // ── gait selection & phase ──
    const speed = alive ? p.speed : 0;
    const g = speed >= sp.gallopAt ? GAITS.gallop : speed >= sp.trotAt ? GAITS.trot : GAITS.walk;
    const stride = (g === GAITS.gallop ? sp.stride.gallop : g === GAITS.trot ? sp.stride.trot : sp.stride.walk) * sc;
    const k = damp(5, dt);
    for (let i = 0; i < 4; i++) {
      let d = g.off[i] - p.off[i];
      d -= Math.round(d);
      p.off[i] = (p.off[i] + d * k + 1) % 1;
    }
    p.duty += (g.duty - p.duty) * k;
    const move = smoothstep(0.05, 0.45, speed);
    const freq = Math.max(speed / stride, 0.9 * move);
    p.phase = (p.phase + dt * freq) % 1;
    const galloping = g === GAITS.gallop ? move : 0;

    // ── root frame from terrain ──
    const fx = Math.sin(p.yaw), fz = Math.cos(p.yaw);
    const halfL = (sp.front.z - sp.rear.z) * 0.5 * sc;
    const hf = w.heightAt(p.x + fx * halfL, p.z + fz * halfL);
    const hb = w.heightAt(p.x - fx * halfL, p.z - fz * halfL);
    const wx = sp.front.x * sc;
    const hl = w.heightAt(p.x + fz * wx, p.z - fx * wx);
    const hr = w.heightAt(p.x - fz * wx, p.z + fx * wx);
    const tp = Math.atan2(hf - hb, halfL * 2);
    const tr = Math.atan2(hl - hr, wx * 2) * 0.6;
    p.pitch += (tp - p.pitch) * damp(6, dt);
    p.roll += (tr - p.roll) * damp(6, dt);
    const gy = Math.max(p.groundY, (hf + hb) * 0.5);
    p.bodyY += (gy - p.bodyY) * damp(p.bodyY === 0 ? 1000 : 14, dt);

    // Body bob: 2 bounces per cycle when trotting, rocking when galloping.
    const ph2 = p.phase * Math.PI * 2;
    const bob = (Math.abs(Math.sin(ph2 * 2)) * 0.022 * (1 - galloping) - Math.sin(ph2) * 0.05 * galloping) * move;
    const rock = Math.sin(ph2 + 0.8) * 0.09 * galloping;
    const breathe = Math.sin(p.t * 2.2) * 0.004;
    const cd = sp.crouchDepth ?? { drop: 0.22, pitch: 0 };
    const crouchDrop = p.crouch * sp.hipY * cd.drop;

    let rootPitch = p.pitch + rock - p.graze * 0.06 + p.flinch * 0.1 - p.crouch * cd.pitch;
    let rootRoll = p.roll + p.flinch * 0.12 * p.flinchSide;
    let lift = (bob + breathe - crouchDrop - p.sink) * sc;
    if (!alive) {
      // Tip over onto the side with a small bounce, legs stiffening.
      const tt = Math.min(1, p.dead / 0.7);
      const ease = 1 - Math.pow(1 - tt, 3);
      const bounce = tt >= 1 ? 0 : Math.sin(tt * Math.PI) * 0.1;
      rootRoll = p.roll + p.deadSide * ease * (Math.PI / 2 - 0.12);
      rootPitch = p.pitch;
      // Rolling about the ground contact swings the body centre down; lift it so it lies on its side.
      lift = (bounce + sp.lieHalfWidth * ease) * sc - p.sink;
    }
    P.set(p.x, p.bodyY + lift, p.z);
    rootMatrix(ROOT, P, p.yaw, rootPitch, rootRoll, sc, Q);

    // ── body ──
    b.body.set(sl.body, ROOT);
    b.body.setFlash(sl.body, p.flash);

    // ── head ──
    const headBob = Math.sin(ph2 * 2 + 0.5) * 0.05 * move * (1 - galloping) + Math.sin(ph2) * 0.12 * galloping;
    const chew = p.graze > 0.5 ? Math.sin(p.t * 9) * 0.04 : 0;
    const snortToss = Math.sin(Math.min(1, p.snort) * Math.PI) * 0.35;
    p.hp += ((p.headPitch - p.graze * 1.05 + snortToss) - p.hp) * damp(8, dt);
    p.hr += (p.headYaw - p.hr) * damp(6, dt);
    const deadHead = alive ? 0 : Math.min(1, p.dead / 0.7) * -0.3;
    localMatrix(HEAD, ROOT, 0, sp.neck.y, sp.neck.z, -(p.hp + headBob + chew) + p.flinch * 0.4 + deadHead, p.hr, p.flinch * 0.3 * p.flinchSide);
    b.head.set(sl.head, HEAD);
    b.head.setFlash(sl.head, p.flash);
    if (b.jaw && sp.jaw) {
      localMatrix(M, HEAD, 0, sp.jaw.y, sp.jaw.z, p.jaw * 0.6 + (alive ? 0 : 0.35), 0, 0);
      b.jaw.set(sl.jaw, M);
      b.jaw.setFlash(sl.jaw, p.flash);
    }
    if (b.eye && sp.eye) {
      for (let e = 0; e < 2; e++) {
        const open = alive ? 1 : Math.max(0, 1 - p.dead * 0.8);
        localMatrix(M, HEAD, (e === 0 ? 1 : -1) * sp.eye.x, sp.eye.y, sp.eye.z + 0.004, 0, 0, 0, open);
        b.eye.set(sl.eyes[e], M);
        if (b.glow) {
          GP.setFromMatrixPosition(M);
          GS.setScalar((sp.glowSize ?? 0.1) * sc * open);
          M.compose(GP, this.billboard, GS);
          b.glow.set(sl.glows[e], M);
        }
      }
    }

    // ── tail ──
    const wag = Math.sin(p.t * (alive ? 3 + speed * 1.2 : 0)) * 0.35 * p.tailWag;
    const tailUp = galloping * 0.6 + (alive ? 0 : -0.2);
    localMatrix(TAIL, ROOT, 0, sp.tail.y, sp.tail.z, tailUp, wag, 0);
    b.tail.set(sl.tail, TAIL);
    b.tail.setFlash(sl.tail, p.flash);
    if (b.tail2) {
      localMatrix(M, TAIL, 0, -sp.tailLen * 0.2, -sp.tailLen, tailUp * 0.3 - 0.1, wag * 0.8, 0);
      b.tail2.set(sl.tail2, M);
      b.tail2.setFlash(sl.tail2, p.flash);
    }

    // ── legs ──
    const U = sp.upper * sc, L = sp.lower * sc;
    for (let i = 0; i < 4; i++) {
      const isFront = i < 2;
      const s = i % 2 === 0 ? 1 : -1; // +x = left
      const j = isFront ? sp.front : sp.rear;
      toWorld(hip, ROOT, s * j.x, sp.hipY, j.z);
      if (!alive) {
        // Legs stick out stiffly, with a few dying kicks.
        const kick = p.dead < 1.6 ? Math.sin(p.dead * 18 + i * 1.3) * 0.08 * (1.6 - p.dead) : 0;
        toWorld(foot, ROOT, s * (j.x + 0.12), sp.hipY - (sp.upper + sp.lower) * 0.92, j.z + (isFront ? 0.14 : -0.1) + kick);
      } else {
        const lp = (p.phase + p.off[i]) % 1;
        const duty = p.duty;
        let offZ: number, up: number;
        const Ls = stride * duty * move;
        if (lp < duty) {
          const u = lp / duty;
          offZ = Ls * (0.5 - u);
          up = 0;
        } else {
          const u = (lp - duty) / (1 - duty);
          offZ = Ls * (-0.5 + (1 - Math.cos(Math.PI * u)) * 0.5);
          up = Math.sin(Math.PI * u) * sp.lift * sc * (0.4 + move * 0.6) * (1 + galloping * 0.6);
        }
        const fz0 = isFront ? (sp.footZ?.front ?? 0.02) : (sp.footZ?.rear ?? -0.02);
        const lx = s * j.x * sc * 1.05, lz = j.z * sc + offZ + fz0 * sc;
        foot.set(p.x + fz * lx + fx * lz, 0, p.z - fx * lx + fz * lz);
        foot.y = w.heightAt(foot.x, foot.z) + up;
      }
      // Front legs flex the carpus forward, hind legs point the hock back.
      dirToWorld(pole, Q, 0, -0.15, isFront ? (sp.frontPole ?? 1) : -1);
      solveTwoBone(hip, foot, U, L, pole, knee, reach);
      segmentMatrix(M, hip, knee, sc);
      b.upper.set(sl.upper[i], M);
      b.upper.setFlash(sl.upper[i], p.flash);
      segmentMatrix(M, knee, reach, sc);
      b.lower.set(sl.lower[i], M);
      b.lower.setFlash(sl.lower[i], p.flash);
    }

    // decay pulses
    p.flash = Math.max(0, p.flash - dt * 3.5);
    p.flinch = Math.max(0, p.flinch - dt * 4);
    p.snort = p.snort > 0 ? p.snort + dt * 2.5 : 0;
    if (p.snort > 1) p.snort = 0;
  }
}
