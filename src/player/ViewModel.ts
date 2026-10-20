import * as THREE from 'three';
import { CopyPass, RenderPass, type Pass } from 'postprocessing';
import type { GameContext } from '../core/Game';
import type { System } from '../core/System';
import { ITEMS, type ItemId } from '../gameplay/Items';
import { itemModel, paddleModel, glowTexture } from '../gameplay/Models';
import { ParticlePool, emitInto } from '../fx/Particles';
import type { Building } from '../gameplay/Building';
import type { CameraRig } from './CameraRig';
import { clamp, lerp } from '../utils/noise';
import { armSkinGeometry, skinMaterial, sleeveGeometry, thumbnail, type HandPose } from './armModel';

/**
 * First-person arms holding the equipped item.
 *
 * Rendered as a separate scene with its own camera (fixed FOV) through a second
 * RenderPass inserted after the main RenderPass and the AO pass. That pass clears
 * depth only and does not blit depth, so the arms never clip into the world, AO
 * never darkens them, and effect passes still see the main scene's depth. Also draws the full-screen
 * fade used by death/sleep (`screen:fade`).
 */

type Style = 'chop' | 'thrust' | 'punch' | 'swipe';

interface Pose { px: number; py: number; pz: number; rx: number; ry: number; rz: number }
interface Key extends Pose { t: number; ease: 'in' | 'out' | 'inout' }

const REST: Pose = { px: 0, py: 0, pz: 0, rx: 0, ry: 0, rz: 0 };
const k = (t: number, ease: Key['ease'], px: number, py: number, pz: number, rx: number, ry: number, rz: number): Key =>
  ({ t, ease, px, py, pz, rx, ry, rz });

/** Swing keyframes: anticipation → strike (impact ≈ 0.19 s) → follow-through → recover. */
const SWINGS: Record<Style, Key[]> = {
  chop: [
    k(0, 'out', 0, 0, 0, 0, 0, 0),
    k(0.13, 'out', -0.01, 0.21, -0.21, 0.98, -0.09, -0.29),
    k(0.19, 'in', -0.01, 0.09, -0.08, -1.06, 0.15, 0.23),
    k(0.3, 'out', -0.07, -0.03, -0.17, -1.28, 0.21, 0.33),
    k(0.62, 'inout', 0, 0, 0, 0, 0, 0),
  ],
  thrust: [
    k(0, 'out', 0, 0, 0, 0, 0, 0),
    k(0.13, 'out', 0.01, -0.01, 0.13, 0.05, 0, -0.03),
    k(0.19, 'in', -0.027, 0.022, -0.34, 0, 0, 0),
    k(0.32, 'out', -0.029, 0.023, -0.36, 0, 0, 0),
    k(0.7, 'inout', 0, 0, 0, 0, 0, 0),
  ],
  punch: [
    k(0, 'out', 0, 0, 0, 0, 0, 0),
    k(0.07, 'out', 0.03, -0.02, 0.06, 0.1, 0, -0.1),
    k(0.12, 'in', -0.12, 0.06, -0.3, -0.25, 0.2, 0.3),
    k(0.2, 'out', -0.11, 0.05, -0.27, -0.2, 0.18, 0.3),
    k(0.45, 'inout', 0, 0, 0, 0, 0, 0),
  ],
  swipe: [
    k(0, 'out', 0, 0, 0, 0, 0, 0),
    k(0.13, 'out', 0.12, 0.06, 0.04, 0.3, -0.5, -0.5),
    k(0.19, 'in', -0.16, -0.02, -0.14, -0.3, 0.55, 0.6),
    k(0.3, 'out', -0.2, -0.05, -0.1, -0.4, 0.65, 0.7),
    k(0.6, 'inout', 0, 0, 0, 0, 0, 0),
  ],
};

const ease = (t: number, e: Key['ease']) =>
  e === 'in' ? t * t * t : e === 'out' ? 1 - Math.pow(1 - t, 3) : t * t * (3 - 2 * t);

function sampleKeys(keys: Key[], t: number, out: Pose): boolean {
  const last = keys[keys.length - 1];
  if (t >= last.t) { Object.assign(out, REST); return false; }
  for (let i = 1; i < keys.length; i++) {
    const b = keys[i];
    if (t <= b.t) {
      const a = keys[i - 1];
      const f = ease((t - a.t) / (b.t - a.t), b.ease);
      out.px = lerp(a.px, b.px, f); out.py = lerp(a.py, b.py, f); out.pz = lerp(a.pz, b.pz, f);
      out.rx = lerp(a.rx, b.rx, f); out.ry = lerp(a.ry, b.ry, f); out.rz = lerp(a.rz, b.rz, f);
      return true;
    }
  }
  return false;
}

interface ArmPose { p: THREE.Vector3; r: THREE.Euler }
type V3 = [number, number, number];
/** Rest pose for one item: right (and left) arm transforms in view space, and the item in the fist. */
/** `block` overrides the guard offset (added to R at full block). */
interface HoldPose { R: [...V3, ...V3]; L?: [...V3, ...V3]; hold?: { p: V3; r: V3; s?: number }; block?: [...V3, ...V3] }
const BLOCK: NonNullable<HoldPose['block']> = [-0.13, 0.1, 0.06, 0.35, 0, 0.95];

/**
 * Arm space has the grip vertical through the fist, fingers wrapping toward -Z,
 * the back of the hand at +X and the elbow at +Z. A positive roll (rz) pronates
 * the forearm so the back of the hand and the knuckles turn up toward the camera
 * (and a held handle leans in toward the centre of the screen). Item rotations in
 * the fist stay small around X/Z, so handles run along the grip channel instead
 * of cutting through the fingers; spinning around the handle (Y) is free.
 * The left arm mirrors the right, so its ry and rz are negated.
 */
const LEFT_TUCKED: HoldPose['R'] = [-0.21, -0.2, -0.43, 0.4, -0.28, -0.1];
const FOOD: HoldPose = { R: [0.2, -0.17, -0.4, 0.45, 0.3, 0.55], hold: { p: [0, 0.058, -0.022], r: [0.2, 0.4, 0] } };
const POSES: Partial<Record<ItemId | 'empty' | 'placeable', HoldPose>> = {
  empty: { R: [0.25, -0.172, -0.39, 0.7, 0.6, 1.4], L: [-0.25, -0.172, -0.39, 0.7, -0.6, -1.4] },
  placeable: { R: [0.13, -0.195, -0.38, 0.75, 0.9, 1.2], L: [-0.13, -0.195, -0.38, 0.75, -0.9, -1.2] },
  stone_axe: { R: [0.32, -0.22, -0.4, 0.59, 0.33, 0.49], hold: { p: [0, 0, 0], r: [-0.4, 0.9, 0] } },
  spear: { R: [0.2, -0.17, -0.4, 0.33, 0.1, 0.96], hold: { p: [0, 0, 0], r: [-1.75, 0.05, 0.21] } },
  // Carried low and wide so the flame stays out of the centre; the guard raises it into view.
  torch: { R: [0.4, -0.32, -0.5, 0.42, 0.33, 0.55], hold: { p: [0, -0.07, 0], r: [-0.15, 0, 0] }, block: [-0.17, 0.22, 0.06, 0.15, 0, 0.8] },
  water_flask: { R: [0.2, -0.17, -0.4, 0.45, 0.3, 0.5], hold: { p: [0, 0.045, -0.01], r: [0.1, 0.3, 0] } },
  water_flask_full: { R: [0.2, -0.17, -0.4, 0.45, 0.3, 0.5], hold: { p: [0, 0.045, -0.01], r: [0.1, 0.3, 0] } },
  sun_shard: { ...FOOD, hold: { p: [0, 0.05, -0.02], r: [0.3, 0.5, 0], s: 0.5 } },
  coconut: { ...FOOD, hold: { p: [0, 0.05, -0.03], r: [0.2, 0.4, 0], s: 0.62 } },
  raw_fish: { ...FOOD, hold: { p: [0.02, 0.05, -0.03], r: [0.2, 1.4, 0.3] } },
  cooked_fish: { ...FOOD, hold: { p: [0.02, 0.05, -0.03], r: [0.2, 1.4, 0.3] } },
  wood: { R: [0.2, -0.15, -0.42, 0.45, 0.3, 0.55], hold: { p: [0, 0.03, -0.035], r: [0.2, 0.3, 1.35], s: 0.8 } },
};

function poseFor(id: ItemId | null): HoldPose {
  if (!id) return POSES.empty!;
  if (ITEMS[id].category === 'placeable') return POSES.placeable!;
  return POSES[id] ?? FOOD;
}

const toArm = (a: HoldPose['R']): ArmPose => ({ p: new THREE.Vector3(a[0], a[1], a[2]), r: new THREE.Euler(a[3], a[4], a[5]) });

const SKIN = 0xc48a68;
const Y_AXIS = new THREE.Vector3(0, 1, 0);

export class ViewModel implements System {
  readonly name = 'viewmodel';
  private ctx!: GameContext;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(56, 1, 0.01, 20);
  private pass!: RenderPass;
  /** Blits the frame to screen when no effect pass follows ours (a RenderPass can't be last). */
  private copy = new CopyPass();
  private rig = new THREE.Group();
  private armR = new THREE.Group();
  private armL = new THREE.Group();
  private socket = new THREE.Group();
  private twoHand = new THREE.Group();
  private held: THREE.Object3D | null = null;
  private heldId: ItemId | null = null;
  private pendingId: ItemId | null = null;
  private paddle!: THREE.Group;
  private skin: THREE.MeshPhysicalMaterial | null = null;
  private nailMat: THREE.MeshPhysicalMaterial | null = null;
  private cloth: THREE.MeshStandardMaterial | null = null;
  private flameAnchor: THREE.Object3D | null = null;
  /** Per arm: the skin and thumbnail meshes, whose geometry swaps between grip and relaxed hands. */
  private hands: { skin: THREE.Mesh; nail: THREE.Mesh }[] = [];
  private handPose: HandPose | null = null;
  /** Rest scale of the held model (eating shrinks it from here). */
  private heldScale = 1;
  // lights
  private hemi = new THREE.HemisphereLight(0xcfe6ff, 0x5a4632, 1);
  private sun = new THREE.DirectionalLight(0xfff1d6, 2);
  private torchLightVm = new THREE.PointLight(0xff9a40, 0, 3, 1.5);
  private fireLightVm = new THREE.PointLight(0xff8a3c, 0, 14, 1.6);
  private torchLight = new THREE.PointLight(0xff9a48, 0, 16, 1.5);
  private flamePool = new ParticlePool(500, true);
  private flameCore!: THREE.Sprite;
  // fade
  private fade!: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private fadeFrom = 0;
  private fadeTo = 0;
  private fadeT = 1;
  private fadeDur = 1;
  // animation state
  private swing: { style: Style; t: number } | null = null;
  private hitPause = 0;
  /** Out-of-stamina swing attempt: shift the grip, then shake the arm a few times. */
  private tired: { t: number } | null = null;
  private use: { kind: 'eat' | 'drink'; t: number } | null = null;
  private equipT = 1; // 0..1 raise progress; <0 while lowering
  private equipLowering = false;
  private bobPhase = 0;
  private bobAmp = 0;
  private sway = new THREE.Vector2();
  private sprintT = 0;
  private swimT = 0;
  private land = 0;
  private jolt = 0;
  private blockT = 0;
  /** Photo mode: arms hidden along with the HUD. */
  private photo = false;
  private paddleT = 0;
  private time = 0;
  private readonly pose: Pose = { ...REST };
  private readonly v = new THREE.Vector3();
  private readonly v2 = new THREE.Vector3();
  private readonly qInv = new THREE.Quaternion();
  private readonly qa = new THREE.Quaternion();
  private readonly size = new THREE.Vector2();
  private baseR: ArmPose = toArm(POSES.empty!.R);
  private block: NonNullable<HoldPose['block']> = BLOCK;
  private baseL: ArmPose = toArm(POSES.empty!.L!);

  private won = false;

  init(ctx: GameContext): void {
    this.ctx = ctx;
    ctx.events.on('game:win', () => { this.won = true; });
    ctx.events.on('game:loaded', () => { this.won = false; });
    // The board-or-stay choice flies the camera like the win screen: put the arms away too.
    ctx.events.on('rescue:offer', () => { this.won = true; });
    ctx.events.on('game:explore', () => { this.won = false; });
    this.scene.name = 'viewmodel';
    this.scene.add(this.camera, this.hemi, this.sun, this.sun.target, this.torchLightVm, this.fireLightVm);
    this.scene.add(this.rig);
    ctx.scene.add(this.torchLight);
    this.torchLight.castShadow = false;

    this.buildArm(this.armR, 1);
    this.buildArm(this.armL, -1);
    this.armR.add(this.socket);
    this.rig.add(this.armR, this.armL, this.twoHand);
    this.paddle = paddleModel();
    this.paddle.visible = false;
    this.rig.add(this.paddle);
    this.twoHand.position.set(0, -0.2, -0.42);

    // Torch flame: a small particle pool in a world-aligned frame + a glowing core.
    this.flamePool.points.renderOrder = 5;
    this.scene.add(this.flamePool.points);
    this.flameCore = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glowTexture(), color: 0xffb35a, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true,
    }));
    this.flameCore.scale.setScalar(0.12);
    this.flameCore.visible = false;
    this.scene.add(this.flameCore);

    // Full-screen fade (clip-space quad).
    this.fade = new THREE.Mesh(
      new THREE.PlaneGeometry(2, 2),
      new THREE.ShaderMaterial({
        uniforms: { uAlpha: { value: 0 } },
        vertexShader: 'void main(){ gl_Position = vec4(position.xy, 0.0, 1.0); }',
        fragmentShader: 'uniform float uAlpha; void main(){ gl_FragColor = vec4(0.0, 0.0, 0.0, uAlpha); }',
        transparent: true, depthTest: false, depthWrite: false,
      }),
    );
    this.fade.frustumCulled = false;
    this.fade.renderOrder = 10000;
    this.fade.visible = false;
    this.scene.add(this.fade);

    // Render pass: after the main scene, before effects.
    this.pass = new RenderPass(this.scene, this.camera);
    this.pass.clearPass.setClearFlags(false, true, false);
    this.pass.needsDepthBlit = false;
    this.pass.skipShadowMapUpdate = true;
    this.ensurePass();

    const ev = ctx.events;
    ev.on('item:equipped', ({ item }) => this.onEquip(item));
    ev.on('player:swing', ({ item }) => this.startSwing(item));
    // Layers on top of a swing still recovering (hit-pause can stretch it past the cooldown).
    ev.on('player:tired', () => { if (!this.use) this.tired = { t: 0 }; });
    ev.on('player:hit', () => {
      this.hitPause = 0.075;
      ctx.get<CameraRig>('cameraRig')?.addShake(0.12);
    });
    ev.on('player:eat', () => { this.use = { kind: 'eat', t: 0 }; });
    ev.on('player:drink', () => { this.use = { kind: this.heldId?.startsWith('water_flask') ? 'drink' : 'eat', t: 0 }; });
    ev.on('player:land', ({ velocity }) => { this.land = Math.min(0.08, velocity * 0.006); });
    ev.on('player:damaged', ({ amount }) => { this.jolt = Math.min(1, amount / 20); });
    ev.on('player:block', () => { this.jolt = 0.6; });
    ev.on('ui:hud', ({ visible }) => { this.photo = !visible; });
    ev.on('screen:fade', ({ to, seconds }) => this.fadeScreen(to, seconds));
    const douse = (wet: boolean) => {
      if (wet && ctx.state.player.torchLit) {
        this.setTorch(false);
        ev.emit('toast', { text: 'Your torch hissed out.', kind: 'warn' });
      }
    };
    ev.on('player:enterWater', () => douse(true));
    ev.on('player:underwater', ({ value }) => douse(value));
    this.onEquip(ctx.state.player.equipped);
  }

  /**
   * Keep our pass right after the world-only passes: the main RenderPass plus any
   * directly following passes named `world:*` (PostFX's AO), so ambient occlusion,
   * which works from the world depth, never darkens the arms. Everything after
   * (bloom, tone mapping, grade, SMAA) still applies to the arms. PostFX may rebuild
   * the chain at any time, so this runs every frame. Both RenderPasses draw into the
   * composer's input buffer, so when nothing follows ours a CopyPass presents the frame.
   */
  private ensurePass(): void {
    const composer = this.ctx.engine.composer;
    const passes = (composer as unknown as { passes: Pass[] }).passes;
    const main = this.ctx.engine.renderPass as unknown as Pass;
    // The last world-only pass: the main RenderPass and any `world:*` passes right after it.
    let after = -1;
    for (let i = 0; i < passes.length; i++) {
      const p = passes[i];
      if (p === this.pass || p === this.copy) continue;
      if (p === main) after = i;
      else if (after >= 0) {
        if (p.name.startsWith('world:')) after = i;
        else break;
      }
    }
    const mine = passes.indexOf(this.pass);
    let ok = mine > after;
    for (let i = after + 1; ok && i < mine; i++) if (passes[i] !== this.copy) ok = false;
    if (!ok) {
      if (mine >= 0) composer.removePass(this.pass);
      composer.addPass(this.pass, mine >= 0 && mine < after ? after : after + 1);
    }
    const at = passes.indexOf(this.pass);
    const copyAt = passes.indexOf(this.copy);
    const othersAfter = passes.length - 1 - at - (copyAt > at ? 1 : 0);
    if (othersAfter > 0 && copyAt >= 0) composer.removePass(this.copy);
    else if (othersAfter === 0 && copyAt !== passes.length - 1) {
      if (copyAt >= 0) composer.removePass(this.copy);
      composer.addPass(this.copy);
    }
  }

  fadeScreen(to: number, seconds: number): void {
    this.fadeFrom = this.fade.material.uniforms.uAlpha.value as number;
    this.fadeTo = clamp(to, 0, 1);
    this.fadeDur = Math.max(0.01, seconds);
    this.fadeT = 0;
  }

  // ── model building ────────────────────────────────────────────────────────
  private buildArm(arm: THREE.Group, side: 1 | -1): void {
    this.skin ??= skinMaterial(SKIN);
    // Same wrap-lit skin shader, a shade lighter and pinker, so it reads as a nail, not a white highlight.
    this.nailMat ??= skinMaterial(0xdcaa94);
    this.nailMat.roughness = 0.4;
    this.cloth ??= new THREE.MeshStandardMaterial({ color: 0x6f8190, roughness: 0.95, side: THREE.DoubleSide });
    // Geometry is built for the right arm; the left mirrors it (three flips the
    // winding for negative-determinant transforms).
    const body = new THREE.Group();
    body.scale.x = side;
    const skinMesh = new THREE.Mesh(armSkinGeometry(), this.skin);
    const nailMesh = new THREE.Mesh(thumbnail().geo, this.nailMat);
    nailMesh.matrixAutoUpdate = false;
    body.add(skinMesh, nailMesh);
    this.hands.push({ skin: skinMesh, nail: nailMesh });
    const sl = sleeveGeometry();
    body.add(new THREE.Mesh(sl.cuff, this.cloth), new THREE.Mesh(sl.sleeve, this.cloth));
    arm.add(body);
    // Socket: the grip axis runs vertically through the fist.
    if (side === 1) this.socket.position.set(0, 0, -0.004);
  }

  private onEquip(item: ItemId | null): void {
    if (item === this.heldId && this.held) return;
    this.pendingId = item;
    if (!this.held && this.heldId === null && item === null) {
      this.applyItem(null);
      return;
    }
    // Lower, swap at the bottom, raise.
    this.equipLowering = true;
  }

  private readonly heldModels = new Map<ItemId, THREE.Group>();

  private applyItem(item: ItemId | null): void {
    if (this.held) {
      this.held.removeFromParent();
      this.held = null;
    }
    this.heldId = item;
    const pose = poseFor(item);
    this.baseR = toArm(pose.R);
    this.block = pose.block ?? BLOCK;
    this.baseL = toArm(pose.L ?? LEFT_TUCKED);
    this.flameAnchor = null;
    const { state } = this.ctx;
    if (item) {
      // Reuse each item's model: building a fresh one per swap leaked GPU geometry.
      let m = this.heldModels.get(item);
      if (!m) {
        m = itemModel(item);
        m.traverse((o) => { o.castShadow = false; o.receiveShadow = false; });
        this.heldModels.set(item, m);
      }
      const def = ITEMS[item];
      if (def.category === 'placeable') {
        m.scale.setScalar(1.25);
        this.heldScale = 1.25;
        this.twoHand.add(m);
      } else {
        const h = pose.hold ?? FOOD.hold!;
        m.position.set(...h.p);
        m.rotation.set(...h.r);
        m.scale.setScalar(h.s ?? 1);
        this.heldScale = h.s ?? 1;
        this.socket.add(m);
      }
      this.held = m;
      this.flameAnchor = m.getObjectByName('flame') ?? null;
    }
    const wasLit = state.player.torchLit;
    if (item === 'torch') this.setTorch(!this.torchWet());
    else if (wasLit) this.setTorch(false);
  }

  private setHandPose(pose: HandPose): void {
    if (pose === this.handPose) return;
    this.handPose = pose;
    const nail = thumbnail(pose);
    for (const h of this.hands) {
      h.skin.geometry = armSkinGeometry(pose);
      h.nail.geometry = nail.geo;
      h.nail.matrix.copy(nail.matrix);
    }
  }

  /** Swimming or under the surface: the torch can't burn. */
  private torchWet(): boolean {
    const p = this.ctx.state.player;
    return p.inWater || p.underwater;
  }

  setTorch(lit: boolean): void {
    const p = this.ctx.state.player;
    if (lit && (this.heldId !== 'torch' || this.torchWet())) return;
    if (p.torchLit === lit) return;
    p.torchLit = lit;
    this.ctx.events.emit('torch:toggled', { lit });
  }

  private startSwing(item: ItemId | null): void {
    const style: Style = item === 'spear' ? 'thrust' : item === 'torch' ? 'swipe' : item && ITEMS[item].tool ? 'chop' : 'punch';
    this.swing = { style, t: 0 };
  }

  // ── per frame ─────────────────────────────────────────────────────────────
  update(): void {
    const { state, input } = this.ctx;
    // Torch toggle (F). If the torch is in the hotbar but not in hand, equip it.
    if (!state.paused && state.started && state.player.alive && input.enabled && input.wasPressed('torch')) {
      if (this.heldId === 'torch') {
        if (!state.player.torchLit && this.torchWet()) this.ctx.events.emit('toast', { text: 'You can\'t light a torch in the water.', kind: 'warn' });
        else this.setTorch(!state.player.torchLit);
      } else {
        const idx = state.inventory.slots.findIndex((s, i) => i < 6 && s?.item === 'torch');
        if (idx >= 0) {
          this.ctx.events.emit('ui:selectSlot', { index: idx });
          if (this.torchWet()) this.ctx.events.emit('toast', { text: 'You can\'t light a torch in the water.', kind: 'warn' });
        }
        else if (state.inventory.slots.some((s) => s?.item === 'torch')) this.ctx.events.emit('toast', { text: 'Move your torch to the hotbar to use it.', kind: 'info' });
      }
    }
  }

  lateUpdate(dt: number): void {
    const { state, camera, input } = this.ctx;
    this.ensurePass();
    this.time += dt;
    const t = this.time;
    const paused = state.paused;
    const p = state.player;

    // Camera follows the main camera's aspect; its transform stays at the origin.
    if (this.camera.aspect !== camera.aspect) {
      this.camera.aspect = camera.aspect;
      this.camera.updateProjectionMatrix();
    }
    this.updateFade(dt);

    const building = this.ctx.get<Building>('building');
    const aboard = !!building?.aboard;
    // Hidden on the title flyover and during the win cinematic.
    const show = state.started && p.alive && !this.won;
    this.rig.visible = show;
    if (!show) {
      this.torchLight.intensity = 0;
      this.flameCore.visible = false;
      return;
    }
    // Photo mode hides the arms but keeps equipping and the torch running.
    this.rig.visible = !this.photo;
    const adt = paused ? 0 : dt;

    // Equip transition.
    if (this.equipLowering) {
      this.equipT -= adt / 0.14;
      if (this.equipT <= 0) {
        this.equipT = 0;
        this.equipLowering = false;
        this.use = null;
        this.swing = null;
        this.tired = null;
        this.applyItem(this.pendingId);
      }
    } else if (this.equipT < 1) this.equipT = Math.min(1, this.equipT + adt / 0.24);
    const eq = ease(this.equipT, 'out');

    // Locomotion.
    const hs = Math.hypot(p.velocity.x, p.velocity.z);
    const moving = (p.grounded || p.inWater) && hs > 0.4 && !aboard;
    this.bobPhase += adt * (p.sprinting ? 12.5 : 9) * (moving ? 1 : 0);
    this.bobAmp = lerp(this.bobAmp, moving ? Math.min(1, hs / 5) : 0, 1 - Math.exp(-adt * 7));
    this.sprintT = lerp(this.sprintT, p.sprinting && !this.swing ? 1 : 0, 1 - Math.exp(-adt * 8));
    this.swimT = lerp(this.swimT, p.inWater ? 1 : 0, 1 - Math.exp(-adt * 5));
    this.land = lerp(this.land, 0, 1 - Math.exp(-adt * 10));
    this.jolt = Math.max(0, this.jolt - adt * 4);
    // Look sway (lags behind the mouse).
    const tx = clamp(-input.mouseDX * 0.0011, -0.09, 0.09);
    const ty = clamp(-input.mouseDY * 0.0011, -0.07, 0.07);
    this.sway.x = lerp(this.sway.x, paused ? 0 : tx, 1 - Math.exp(-adt * 10));
    this.sway.y = lerp(this.sway.y, paused ? 0 : ty, 1 - Math.exp(-adt * 10));

    const breathe = Math.sin(t * 1.7);
    const bx = Math.sin(this.bobPhase * 0.5) * 0.013 * this.bobAmp;
    const by = -Math.abs(Math.cos(this.bobPhase * 0.5)) * 0.016 * this.bobAmp;
    this.rig.position.set(bx + this.sway.x * 0.25, by + breathe * 0.0035 - this.land - (1 - eq) * 0.32 - this.swimT * 0.12, 0);
    this.rig.rotation.set(this.sway.y + (1 - eq) * 0.45 + this.jolt * 0.08 * Math.sin(t * 40), this.sway.x, bx * 0.8);

    // Swing (with hit-pause).
    const pose = this.pose;
    Object.assign(pose, REST);
    if (this.swing) {
      if (this.hitPause > 0) this.hitPause -= adt;
      else this.swing.t += adt;
      if (!sampleKeys(SWINGS[this.swing.style], this.swing.t, pose)) this.swing = null;
    }
    // Tired: the tool sags and slides toward the middle as if changing grip, the arm shakes
    // three times with a heave of the shoulders, then it is hauled back up.
    if (this.tired) {
      const u = (this.tired.t += adt);
      const shift = u < 0.3 ? ease(u / 0.3, 'out') : u > 1.45 ? 1 - ease(Math.min(1, (u - 1.45) / 0.35), 'inout') : 1;
      const shake = u > 0.35 && u < 1.45 ? Math.sin((u - 0.35) * Math.PI * 2 * 3 / 1.1) : 0; // 3 jerks
      const decay = u > 0.35 ? 1 - (u - 0.35) / 1.4 : 1;
      pose.px += -0.16 * shift + shake * 0.012;
      pose.py += -0.13 * shift + Math.abs(shake) * 0.035 * decay;
      pose.pz += 0.05 * shift;
      pose.rx += 0.45 * shift - Math.abs(shake) * 0.12 * decay;
      pose.rz += -0.25 * shift + shake * 0.16 * decay;
      this.jolt = Math.max(this.jolt, Math.abs(shake) * 0.5 * decay);
      if (u >= 1.8) this.tired = null;
    }
    // Eat / drink: bring to the mouth, chew/tilt, lower.
    if (this.use) {
      this.use.t += adt;
      const u = this.use.t;
      const dur = 1.1;
      const up = u < 0.28 ? ease(u / 0.28, 'out') : u > 0.85 ? 1 - ease((u - 0.85) / 0.25, 'inout') : 1;
      const drink = this.use.kind === 'drink';
      pose.px += -0.15 * up;
      pose.py += (drink ? 0.15 : 0.11) * up;
      pose.pz += (drink ? 0.12 : 0.2) * up;
      pose.rx += (drink ? 0.7 : 0.55) * up;
      pose.rz += (drink ? -0.2 : 0.5) * up;
      if (!drink && u > 0.3 && u < 0.85) pose.py += Math.abs(Math.sin((u - 0.3) * 18)) * 0.012;
      if (this.held && !drink) {
        const s = u > 0.45 && u < 0.85 ? Math.max(0.35, 1 - (u - 0.45) * 1.6) : 1;
        this.held.scale.setScalar(s * this.heldScale);
      }
      if (u >= dur) {
        this.use = null;
        if (this.held) this.held.scale.setScalar(this.heldScale);
      }
    }
    // Block: bring the tool (or fists) up and across the face.
    this.blockT = lerp(this.blockT, p.blocking ? 1 : 0, 1 - Math.exp(-adt * 14));
    const bk = this.blockT, g = this.block;
    pose.px += g[0] * bk;
    pose.py += g[1] * bk;
    pose.pz += g[2] * bk;
    pose.rx += g[3] * bk;
    pose.ry += g[4] * bk;
    pose.rz += g[5] * bk;
    // Sprint & swim poses.
    pose.rx += this.sprintT * 0.3 + this.swimT * 0.2;
    pose.rz += this.sprintT * 0.25;
    pose.py -= this.sprintT * 0.03;
    pose.px += Math.sin(this.bobPhase) * 0.012 * this.sprintT;
    pose.rx += breathe * 0.012;

    const placeable = !!this.heldId && ITEMS[this.heldId].category === 'placeable';
    const fists = this.heldId === null;
    // Loose half-fists when empty-handed or carrying a placeable; a closed grip on tools and the paddle.
    // A punch clenches the fist for the length of the swing.
    this.setHandPose((fists || placeable) && !aboard && this.swing?.style !== 'punch' ? 'relaxed' : 'grip');

    // Right arm.
    const R = this.armR, bR = this.baseR;
    R.visible = !aboard;
    R.position.set(bR.p.x + pose.px, bR.p.y + pose.py, bR.p.z + pose.pz);
    R.rotation.set(bR.r.x + pose.rx, bR.r.y + pose.ry, bR.r.z + pose.rz);
    this.socket.visible = !placeable;

    // Left arm: up for fists, placeables and the paddle, otherwise tucked away.
    const L = this.armL, bL = this.baseL;
    const leftUp = fists || placeable || aboard;
    L.visible = leftUp;
    if (leftUp) {
      const lb = fists ? Math.sin(this.bobPhase * 0.5 + 1.2) * 0.01 * this.bobAmp : 0;
      const guard = fists ? this.blockT : 0;
      L.position.set(bL.p.x + 0.1 * guard, bL.p.y + lb + 0.1 * guard, bL.p.z + 0.05 * guard);
      L.rotation.set(bL.r.x + 0.35 * guard, bL.r.y, bL.r.z - 0.8 * guard);
    }
    this.twoHand.visible = placeable;
    this.twoHand.position.set(0, -0.2 + pose.py * 0.5, -0.42 + pose.pz * 0.5);
    this.twoHand.rotation.set(0.3 + pose.rx * 0.3, 0.2, 0);

    // Paddle on the raft.
    this.paddle.visible = aboard;
    if (aboard) {
      const vel = building!.aboard!.vel!;
      const spd = vel.length();
      this.paddleT += adt * (0.6 + spd * 0.5);
      const stroke = Math.sin(this.paddleT * 2.2) * Math.min(1, spd / 2);
      this.paddle.position.set(0.14 + stroke * 0.05, -0.18 + Math.abs(stroke) * 0.04, -0.52 - stroke * 0.1);
      this.paddle.rotation.set(0.5 + stroke * 0.5, 0, 0.5);
      // Both fists sit on the shaft (top hand left, lower hand right), gripping along it.
      this.paddle.updateMatrix();
      R.visible = true;
      this.socket.visible = false;
      L.position.set(0, 0.22, 0).applyMatrix4(this.paddle.matrix);
      L.quaternion.copy(this.paddle.quaternion).multiply(this.qa.setFromAxisAngle(Y_AXIS, -0.5));
      R.position.set(0, -0.2, 0).applyMatrix4(this.paddle.matrix);
      R.quaternion.copy(this.paddle.quaternion).multiply(this.qa.setFromAxisAngle(Y_AXIS, 0.5));
    }

    this.updateLighting();
    this.updateTorch(dt);
  }

  private updateFade(dt: number): void {
    const u = this.fade.material.uniforms.uAlpha;
    if (this.fadeT < 1) {
      this.fadeT = Math.min(1, this.fadeT + dt / this.fadeDur);
      u.value = lerp(this.fadeFrom, this.fadeTo, ease(this.fadeT, 'inout'));
    }
    this.fade.visible = (u.value as number) > 0.001;
  }

  private updateLighting(): void {
    const { state, camera, scene } = this.ctx;
    const tm = state.time;
    this.qInv.copy(camera.quaternion).invert();
    const day = tm.daylight;
    this.hemi.intensity = 0.28 + 0.9 * day;
    this.hemi.color.setRGB(lerp(0.45, 0.82, day), lerp(0.55, 0.9, day), lerp(0.85, 1, day));
    const sunUp = tm.sunDirection.y > -0.05;
    const dir = sunUp ? tm.sunDirection : tm.moonDirection;
    this.sun.position.copy(dir).applyQuaternion(this.qInv).multiplyScalar(5);
    this.sun.intensity = sunUp ? 2.4 * clamp(tm.sunDirection.y * 3 + 0.2, 0, 1) : 0.25;
    // Hue of the world's key light (golden at dusk, blue by moonlight), normalised.
    const sky = this.ctx.get('sky') as unknown as { lightColor: THREE.Color } | undefined;
    const lc = sky?.lightColor;
    const lm = lc ? Math.max(lc.r, lc.g, lc.b) : 0;
    if (lc && lm > 1e-4) this.sun.color.setRGB(lc.r / lm, lc.g / lm, lc.b / lm);
    else this.sun.color.set(sunUp ? 0xfff1d6 : 0x9fb6ff);
    if (scene.environment !== this.scene.environment) this.scene.environment = scene.environment;

    // Nearest campfire lights the hands too.
    let best = Infinity;
    const pp = state.player.position;
    for (const c of state.campfires) {
      const d = (c.x - pp.x) ** 2 + (c.y - pp.y) ** 2 + (c.z - pp.z) ** 2;
      if (d < best) { best = d; this.v.set(c.x, c.y + 0.7, c.z); }
    }
    if (best < 14 * 14) {
      this.fireLightVm.position.copy(this.v).sub(camera.position).applyQuaternion(this.qInv);
      this.fireLightVm.intensity = 14 * (0.85 + Math.sin(this.time * 13) * 0.08 + Math.random() * 0.07);
    } else this.fireLightVm.intensity = 0;
  }

  private updateTorch(dt: number): void {
    const { state, camera, renderer } = this.ctx;
    const lit = state.player.torchLit && !!this.flameAnchor && this.held?.visible !== false;
    this.flameCore.visible = lit && !this.photo;
    this.flamePool.points.visible = !this.photo;
    this.flamePool.setTime(this.time);
    if (!lit || !this.flameAnchor) {
      this.torchLight.intensity = 0;
      this.torchLightVm.intensity = 0;
      this.flamePool.flush();
      return;
    }
    // Anchor in view space (the vm camera sits at the origin with identity rotation).
    this.rig.updateMatrixWorld(true);
    this.flameAnchor.getWorldPosition(this.v);
    const flick = 0.85 + Math.sin(this.time * 17) * 0.06 + Math.sin(this.time * 29 + 1) * 0.05 + Math.random() * 0.06;
    this.flameCore.position.copy(this.v);
    this.flameCore.scale.setScalar(0.1 * flick);
    this.torchLightVm.position.copy(this.v).add(this.v2.set(0, 0.05, 0));
    this.torchLightVm.intensity = 1.6 * flick;
    // The particle frame is world-aligned so flames rise "up" as you look around.
    this.flamePool.points.quaternion.copy(this.qInv);
    this.v2.copy(this.v).applyQuaternion(camera.quaternion);
    if (!state.paused) emitInto(this.flamePool, 'torchFire', this.v2, Math.random() < dt * 90 ? 2 : 1, { scale: 0.9 });
    this.flamePool.flush();
    renderer.getDrawingBufferSize(this.size);
    this.flamePool.material.uniforms.uScale.value = this.size.y / (2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2));
    // World light at the same spot.
    this.torchLight.position.copy(camera.position).add(this.v2);
    this.torchLight.intensity = 9 * flick;
  }

  dispose(): void {
    this.ctx.engine.composer.removePass(this.pass);
    this.ctx.engine.composer.removePass(this.copy);
    this.flamePool.dispose();
  }
}

