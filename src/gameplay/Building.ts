import * as THREE from 'three';
import type RAPIER from '@dimforge/rapier3d-compat';
import type { GameContext } from '../core/Game';
import type { System } from '../core/System';
import type { THREEVec } from '../core/Events';
import { Groups, interactionGroups } from '../core/Physics';
import type { PlayerController } from '../player/PlayerController';
import type { Particles, Emitter } from '../fx/Particles';
import { ITEMS, type ItemId } from './Items';
import type { Inventory } from './Inventory';
import { campfireModel, disposeModel, rainCatcherModel, shelterModel, raftModel } from './Models';
import { dryPointNear, isDryLand } from '../world/dryLand';

export type Placeable = 'campfire' | 'shelter' | 'raft' | 'rain_catcher';
const PLACEABLES: readonly Placeable[] = ['campfire', 'shelter', 'raft', 'rain_catcher'];

/** Footprint radius (m) used for spacing and the ghost distance. */
const FOOTPRINT: Record<Placeable, number> = { campfire: 0.9, shelter: 1.8, raft: 1.7, rain_catcher: 0.8 };
/** Half extents for the overlap test. */
const BOX: Record<Placeable, [number, number, number]> = {
  campfire: [0.7, 0.4, 0.7], shelter: [1.4, 0.8, 1.1], raft: [1.0, 0.4, 1.45], rain_catcher: [0.7, 0.8, 0.7],
};
/** Rain catcher: fraction of the basin filled per second at full rain (~100 s of downpour). */
const CATCH_RATE = 1 / 100;
/** Thirst restored by a full basin. */
const CATCH_THIRST = 70;
const RAFT_SPEED = 4.2;
const RAFT_ACCEL = 0.9;
const RAFT_TURN = 1.1;
const CAMPFIRE_LIGHTS = 2;
const NO_AXIS = { x: 0, y: 0 } as const;
const RAW_TO_COOKED: Array<[ItemId, ItemId]> = [['raw_fish', 'cooked_fish'], ['raw_crab', 'cooked_crab'], ['raw_meat', 'cooked_meat']];

interface Structure {
  item: Placeable;
  group: THREE.Group;
  body: RAPIER.RigidBody;
  colliders: RAPIER.Collider[];
  yaw: number;
  emitters: Emitter[];
  /** Entry in state.campfires (campfire only). */
  fire?: { x: number; y: number; z: number };
  /** Rain catcher fill, 0..1, and its water surface mesh. */
  water?: number;
  waterMesh?: THREE.Object3D;
  /** Raft motion state. */
  vel?: THREE.Vector2;
  bob?: number;
}

interface BuildingSave {
  structures: Array<{ item: Placeable; x: number; y: number; z: number; yaw: number; water?: number }>;
  aboard: number;
}

/**
 * Placement ghost for campfire / shelter / raft, the placed structures (with
 * colliders and Targets), campfire light + fire FX, shelter sleep, and the raft
 * you can board and paddle (the player is frozen and carried along).
 */
export class Building implements System {
  readonly name = 'building';
  private ctx!: GameContext;
  readonly structures: Structure[] = [];
  /** Extra rotation of the placement ghost, stepped with RMB. */
  private ghostTurn = 0;
  private readonly ghostModels = new Map<Placeable, THREE.Group>();
  private ghost: { item: Placeable; group: THREE.Group; valid: boolean; x: number; y: number; z: number; yaw: number } | null = null;
  private ghostOk!: THREE.MeshBasicMaterial;
  private ghostBad!: THREE.MeshBasicMaterial;
  private shapes!: Record<Placeable, RAPIER.Cuboid>;
  /** Roughly the player's capsule, for respawn/landing clearance. */
  private standShape!: RAPIER.Capsule;
  private lights: THREE.PointLight[] = [];
  private readonly nearFires: Array<Structure | null> = new Array(CAMPFIRE_LIGHTS).fill(null);
  private boardedFrame = false;
  private landing: THREE.Vector3 | null = null;
  private landingAge = 0;
  /** The raft the player is standing on, if any. */
  aboard: Structure | null = null;
  private jumpConfirm = 0;
  private sleepT = -1;
  private sleepHours = 0;
  private time = 0;
  private readonly v = new THREE.Vector3();
  private readonly q = new THREE.Quaternion();
  private readonly e = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly landSpot = new THREE.Vector3();

  init(ctx: GameContext): void {
    this.ctx = ctx;
    this.ghostOk = new THREE.MeshBasicMaterial({ color: 0x5cff8a, transparent: true, opacity: 0.38, depthWrite: false });
    this.ghostBad = new THREE.MeshBasicMaterial({ color: 0xff4a3a, transparent: true, opacity: 0.38, depthWrite: false });
    const R = ctx.physics.R;
    this.shapes = {
      campfire: new R.Cuboid(...BOX.campfire),
      shelter: new R.Cuboid(...BOX.shelter),
      raft: new R.Cuboid(...BOX.raft),
      rain_catcher: new R.Cuboid(...BOX.rain_catcher),
    };
    this.standShape = new R.Capsule(0.5, 0.33);
    // Fixed pool of lights so the light count (and every shader) never changes.
    for (let i = 0; i < CAMPFIRE_LIGHTS; i++) {
      const l = new THREE.PointLight(0xff8a3c, 0, 22, 1.6);
      l.castShadow = false;
      ctx.scene.add(l);
      this.lights.push(l);
    }
    ctx.events.on('item:equipped', ({ item }) => this.setGhost(item));
    ctx.events.on('player:died', () => this.leaveRaft(null));
  }

  private get pc(): PlayerController | undefined {
    return this.ctx.get<PlayerController>('player');
  }

  private get particles(): Particles | undefined {
    return this.ctx.get<Particles>('particles');
  }

  // ── ghost ─────────────────────────────────────────────────────────────────
  private setGhost(item: ItemId | null): void {
    if (this.ghost) {
      this.ghost.group.removeFromParent();
      this.ghost = null;
    }
    if (!item || !PLACEABLES.includes(item as Placeable)) return;
    const p = item as Placeable;
    // One ghost model per placeable, reused across equips (no geometry churn).
    let group = this.ghostModels.get(p);
    if (!group) {
      group = this.buildModel(p);
      group.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh) { m.material = this.ghostOk; m.castShadow = false; m.receiveShadow = false; }
      });
      this.ghostModels.set(p, group);
    }
    group.visible = false;
    this.ctx.scene.add(group);
    this.ghost = { item: p, group, valid: false, x: 0, y: 0, z: 0, yaw: 0 };
  }

  private buildModel(item: Placeable): THREE.Group {
    return item === 'campfire' ? campfireModel() : item === 'shelter' ? shelterModel()
      : item === 'rain_catcher' ? rainCatcherModel() : raftModel();
  }

  /** Validity for placing `item` at x,z. Returns an error hint or null. */
  check(item: Placeable, x: number, z: number, yaw: number): { y: number; error: string | null } {
    const { world, physics, state } = this.ctx;
    const lag = world.landmarks.lagoon;
    const inLagoon = !!lag && Math.hypot(x - lag.x, z - lag.z) < 30;
    const ground = world.heightAt(x, z);
    const p = state.player.feet;
    if (Math.hypot(x - p.x, z - p.z) < FOOTPRINT[item] * 0.8) return { y: ground, error: 'Too close to you' };
    let y = ground;
    if (item === 'raft') {
      y = world.waterHeightAt(x, z);
      if (inLagoon || ground > world.seaLevel - 0.7) return { y, error: 'Place it on open water' };
    } else {
      if (world.surfaceAt(x, z) === 'water' || ground < world.seaLevel + 0.25) return { y, error: 'Can\'t build in water' };
      const r = FOOTPRINT[item] * 0.75;
      let lo = ground, hi = ground;
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        const h = world.heightAt(x + Math.cos(a) * r, z + Math.sin(a) * r);
        lo = Math.min(lo, h); hi = Math.max(hi, h);
      }
      if (hi - lo > (item === 'shelter' ? 0.8 : 0.45)) return { y, error: 'Ground is too uneven' };
      y = (lo + hi) * 0.5 - (hi - lo) * 0.25;
    }
    for (const s of this.structures) {
      const d = Math.hypot(s.group.position.x - x, s.group.position.z - z);
      if (d < FOOTPRINT[item] + FOOTPRINT[s.item] * 0.9) return { y, error: 'Too close to another structure' };
    }
    // Anything solid in the way (trees, rocks, props, creatures)?
    const [, hy] = BOX[item];
    this.q.setFromAxisAngle(this.v.set(0, 1, 0), yaw);
    let blocked = false;
    physics.world.intersectionsWithShape(
      { x, y: y + hy + 0.15, z }, this.q, this.shapes[item],
      () => { blocked = true; return false; },
      physics.R.QueryFilterFlags.EXCLUDE_SENSORS,
      interactionGroups(0xffff, Groups.STATIC | Groups.DYNAMIC | Groups.CREATURE),
      this.pc?.collider,
    );
    if (blocked) return { y, error: 'Something is in the way' };
    return { y, error: null };
  }

  private updateGhost(): void {
    const g = this.ghost!;
    const { state, input, events } = this.ctx;
    const p = state.player;
    const item = g.item;
    // Distance ahead follows the look pitch (look down = closer).
    const minD = FOOTPRINT[item] + 0.8;
    const maxD = item === 'raft' ? 6 : 5;
    const pitchT = THREE.MathUtils.clamp((p.pitch + 0.9) / 0.9, 0, 1);
    const d = THREE.MathUtils.lerp(minD, maxD, pitchT);
    const x = p.feet.x - Math.sin(p.yaw) * d;
    const z = p.feet.z - Math.cos(p.yaw) * d;
    // Shelter/campfire open side toward the player; raft bow away.
    if (input.enabled && input.wasPressed('secondary')) this.ghostTurn = (this.ghostTurn + Math.PI / 4) % (Math.PI * 2);
    const yaw = (item === 'raft' ? p.yaw : p.yaw + Math.PI) + this.ghostTurn;
    const { y, error } = this.check(item, x, z, yaw);
    g.x = x; g.y = y; g.z = z; g.yaw = yaw;
    g.valid = !error;
    g.group.visible = true;
    g.group.position.set(x, y, z);
    g.group.rotation.set(0, yaw, 0);
    const m = g.valid ? this.ghostOk : this.ghostBad;
    g.group.traverse((o) => { const me = o as THREE.Mesh; if (me.isMesh && me.material !== m) me.material = m; });
    const it = state.interaction;
    it.label = `Place ${ITEMS[item].name}`;
    it.action = g.valid ? '[LMB] Place' : null;
    it.hint = error ?? '[RMB] Rotate';
    it.health = null;
    if (input.enabled && input.wasPressed('primary')) {
      if (!g.valid) {
        events.emit('toast', { text: error ?? 'Can\'t place that here.', kind: 'warn' });
        return;
      }
      const inv = this.ctx.get<Inventory>('inventory');
      if (!inv || inv.remove(item, 1) < 1) return;
      this.place(item, x, y, z, yaw);
    }
  }

  // ── structures ────────────────────────────────────────────────────────────
  /** Build a structure (no inventory cost). Used by placement, save/load and dev tools. */
  place(item: Placeable, x: number, y: number, z: number, yaw: number, opts: { silent?: boolean } = {}): Structure {
    const { scene, physics, targets, state, events } = this.ctx;
    const R = physics.R;
    const group = this.buildModel(item);
    group.position.set(x, y, z);
    group.rotation.y = yaw;
    scene.add(group);
    const rot = { x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) };
    const body = physics.world.createRigidBody(
      (item === 'raft' ? R.RigidBodyDesc.kinematicPositionBased() : R.RigidBodyDesc.fixed())
        .setTranslation(x, y, z).setRotation(rot),
    );
    const solid = interactionGroups(Groups.STATIC, 0xffff);
    const sensor = interactionGroups(Groups.TRIGGER, Groups.PLAYER);
    const s: Structure = { item, group, body, colliders: [], yaw, emitters: [] };
    const col = (desc: RAPIER.ColliderDesc) => {
      const c = physics.world.createCollider(desc, body);
      s.colliders.push(c);
      return c;
    };

    if (item === 'campfire') {
      const ring = col(R.ColliderDesc.cylinder(0.16, 0.72).setTranslation(0, 0.16, 0).setCollisionGroups(solid));
      const flame = col(R.ColliderDesc.cylinder(0.45, 0.5).setTranslation(0, 0.75, 0).setSensor(true).setCollisionGroups(sensor));
      const target = {
        kind: 'campfire', label: 'Campfire', material: 'stone' as const, position: group.position,
        interactLabel: 'Cook / Rest', reach: 3.2, interact: () => this.cookOrRest(s),
      };
      targets.register(ring, target);
      targets.register(flame, target);
      s.fire = { x, y, z };
      state.campfires.push(s.fire);
      const fx = this.particles;
      if (fx) {
        s.emitters.push(
          fx.addEmitter('fire', { x, y: y + 0.28, z }, 34),
          fx.addEmitter('smoke', { x, y: y + 1.0, z }, 3.5),
          fx.addEmitter('embers', { x, y: y + 0.45, z }, 5),
        );
      }
      if (!opts.silent) this.setRespawnNear(x, y, z, 'campfire');
    } else if (item === 'shelter') {
      const slope = Math.hypot(1.9, 2.0);
      const angle = Math.atan2(1.9, 2.0);
      const roofRot = new THREE.Quaternion().setFromEuler(new THREE.Euler(angle, 0, 0));
      const roof = col(R.ColliderDesc.cuboid(1.45, 0.06, slope / 2).setTranslation(0, 0.98, 1.0)
        .setRotation({ x: roofRot.x, y: roofRot.y, z: roofRot.z, w: roofRot.w }).setCollisionGroups(solid));
      col(R.ColliderDesc.cylinder(0.95, 0.07).setTranslation(-1.12, 0.95, 0).setCollisionGroups(solid));
      col(R.ColliderDesc.cylinder(0.95, 0.07).setTranslation(1.12, 0.95, 0).setCollisionGroups(solid));
      const bed = col(R.ColliderDesc.cuboid(1.0, 0.5, 0.6).setTranslation(0, 0.5, 0.9).setSensor(true).setCollisionGroups(sensor));
      const target = {
        kind: 'shelter', label: 'Lean-to Shelter', material: 'wood' as const, position: group.position,
        interactLabel: 'Sleep', reach: 3.5, interact: () => this.sleep(s),
      };
      targets.register(roof, target);
      targets.register(bed, target);
      if (!opts.silent) this.setRespawnNear(x, y, z, 'shelter', yaw);
    } else if (item === 'rain_catcher') {
      const post = col(R.ColliderDesc.cylinder(0.85, 0.55).setTranslation(0, 0.85, 0).setCollisionGroups(solid));
      s.water = 0;
      s.waterMesh = group.getObjectByName('water') ?? undefined;
      targets.register(post, {
        kind: 'rain_catcher', material: 'wood', position: group.position, reach: 3,
        get label() { return `Rain Catcher · ${Math.round((s.water ?? 0) * 100)}% full`; },
        interactLabel: 'Drink / fill flask', interact: () => this.useCatcher(s),
      });
      this.syncCatcher(s);
    } else {
      const hull = col(R.ColliderDesc.cuboid(1.0, 0.2, 1.45).setTranslation(0, 0.1, 0).setCollisionGroups(solid));
      targets.register(hull, {
        kind: 'raft', label: 'Raft', material: 'wood', position: group.position,
        interactLabel: 'Board', reach: 3.5, interact: () => this.board(s),
      });
      s.vel = new THREE.Vector2();
      s.bob = Math.random() * 10;
    }
    this.structures.push(s);
    if (!opts.silent) events.emit('build:placed', { item, position: { x, y, z } });
    return s;
  }

  remove(s: Structure): void {
    const { physics, targets, state } = this.ctx;
    for (const c of s.colliders) targets.unregister(c);
    physics.world.removeRigidBody(s.body);
    s.group.removeFromParent();
    disposeModel(s.group);
    const fx = this.particles;
    for (const e of s.emitters) fx?.removeEmitter(e);
    if (s.fire) {
      const i = state.campfires.indexOf(s.fire);
      if (i >= 0) state.campfires.splice(i, 1);
    }
    if (this.aboard === s) this.leaveRaft(null);
    const i = this.structures.indexOf(s);
    if (i >= 0) this.structures.splice(i, 1);
  }

  /** Room for the player's capsule at (x, y, z) feet: no tree, rock or structure in the way. */
  private readonly standClear = (x: number, y: number, z: number): boolean => {
    const { physics } = this.ctx;
    let hit = false;
    this.q.identity();
    physics.world.intersectionsWithShape(
      { x, y: y + 0.95, z }, this.q, this.standShape,
      () => { hit = true; return false; },
      physics.R.QueryFilterFlags.EXCLUDE_SENSORS,
      interactionGroups(0xffff, Groups.STATIC | Groups.DYNAMIC),
    );
    return !hit;
  };

  private setRespawnNear(x: number, y: number, z: number, source: 'campfire' | 'shelter', yaw = 0): void {
    const { world, state, events } = this.ctx;
    let spot: { x: number; y: number; z: number } | null;
    if (source === 'shelter') {
      // Just in front of the open side, else somewhere clear of the frame.
      const px = x - Math.sin(yaw) * 1.3, pz = z - Math.cos(yaw) * 1.3;
      const clear = this.standClear;
      spot = isDryLand(world, px, pz) && clear(px, world.heightAt(px, pz), pz)
        ? { x: px, y: world.heightAt(px, pz), z: pz }
        : dryPointNear(world, x, z, [2.8, 4.5], Math.atan2(-Math.cos(yaw), -Math.sin(yaw)), clear);
    } else {
      // Beside the fire, preferring the side the player is standing on.
      const dx = state.player.feet.x - x, dz = state.player.feet.z - z;
      spot = dryPointNear(world, x, z, [1.7, 2.8, 4.5], Math.atan2(dz, dx), this.standClear);
    }
    if (!spot) {
      // Nowhere dry next to it (a campfire on a sandbar): keep waking on the beach.
      const s = world.landmarks.spawn;
      events.emit('respawn:set', { position: { x: s.x, y: s.y, z: s.z }, source: 'spawn' });
      return;
    }
    events.emit('respawn:set', { position: { x: spot.x, y: Math.max(spot.y, y), z: spot.z }, source });
  }

  private cookOrRest(s: Structure): void {
    const { events } = this.ctx;
    const inv = this.ctx.get<Inventory>('inventory');
    if (inv) {
      for (const [raw, cooked] of RAW_TO_COOKED) {
        if (inv.count(raw) > 0) {
          inv.remove(raw, 1);
          inv.add(cooked, 1, { silent: true });
          events.emit('item:crafted', { item: cooked });
          events.emit('toast', { text: `Cooked ${ITEMS[cooked].name}.`, kind: 'good' });
          this.particles?.emit('sparks', { x: s.group.position.x, y: s.group.position.y + 0.5, z: s.group.position.z }, 12);
          return;
        }
      }
    }
    this.setRespawnNear(s.group.position.x, s.group.position.y, s.group.position.z, 'campfire');
    events.emit('toast', { text: 'You rest by the fire. You\'ll return here if you fall.', kind: 'good' });
  }

  /** Is it night enough to sleep? */
  canSleep(): boolean {
    const h = this.ctx.state.time.hours;
    return h >= 19 || h < 5;
  }

  sleep(s: Structure): void {
    const { events } = this.ctx;
    const p = s.group.position;
    this.setRespawnNear(p.x, p.y, p.z, 'shelter', s.yaw);
    if (!this.canSleep()) {
      events.emit('toast', { text: 'You can only sleep at night. Your camp is set here.', kind: 'info' });
      return;
    }
    if (this.sleepT >= 0) return;
    const h = this.ctx.state.time.hours;
    this.sleepHours = h >= 19 ? 24 - h + 6 : 6 - h;
    this.sleepT = 0;
    const pc = this.pc;
    if (pc) pc.frozen = true;
    events.emit('screen:fade', { to: 1, seconds: 1.2 });
  }

  private updateSleep(dt: number): void {
    if (this.sleepT < 0) return;
    const { state, events } = this.ctx;
    const before = this.sleepT;
    this.sleepT += dt;
    if (before < 1.8 && this.sleepT >= 1.8) {
      const t = state.time;
      if (t.hours >= 19) t.day += 1;
      t.hours = 6;
      events.emit('player:sleep', { hours: this.sleepHours });
      events.emit('screen:fade', { to: 0, seconds: 2.2 });
      events.emit('toast', { text: `You sleep through the night. Day ${t.day} dawns.`, kind: 'good' });
    }
    if (this.sleepT >= 2.6) {
      this.sleepT = -1;
      const pc = this.pc;
      if (pc && !this.aboard) pc.frozen = false;
    }
  }

  // ── rain catcher ──────────────────────────────────────────────────────────
  private fillCatcher(s: Structure, dt: number): void {
    const rain = this.ctx.state.weather.rain;
    if (rain <= 0.02 || s.water! >= 1) return;
    const before = s.water!;
    s.water = Math.min(1, before + rain * CATCH_RATE * dt);
    if (Math.floor(before * 100) !== Math.floor(s.water * 100)) this.syncCatcher(s);
  }

  /** Water surface height and visibility follow the fill level. */
  private syncCatcher(s: Structure): void {
    const m = s.waterMesh;
    if (!m) return;
    const w = s.water ?? 0;
    m.visible = w > 0.02;
    m.position.y = 0.04 + w * 0.22;
  }

  /** E on a rain catcher: drink what you need, then fill an empty flask with what's left. */
  private useCatcher(s: Structure): void {
    const { state, events } = this.ctx;
    const w = s.water ?? 0;
    if (w < 0.08) {
      events.emit('toast', { text: 'The basin is dry. It fills when it rains.', kind: 'info' });
      return;
    }
    let used = false;
    const need = 100 - state.survival.thirst;
    if (need > 3) {
      const take = Math.min(w, need / CATCH_THIRST);
      s.water = w - take;
      events.emit('player:drink', { amount: take * CATCH_THIRST });
      used = true;
    }
    const inv = this.ctx.get<Inventory>('inventory');
    const flask = inv ? inv.indexOf('water_flask') : -1;
    if (inv && flask >= 0 && (s.water ?? 0) >= 0.5) {
      s.water! -= 0.5;
      inv.replace(flask, 'water_flask_full');
      events.emit('item:pickup', { item: 'water_flask_full', count: 1 });
      events.emit('toast', { text: 'Filled your flask from the rain catcher.', kind: 'good' });
      used = true;
    }
    if (!used) {
      events.emit('toast', {
        text: flask >= 0 ? 'Not enough water to fill a flask yet.' : 'You\'re not thirsty.', kind: 'info',
      });
    }
    this.syncCatcher(s);
  }

  // ── raft ──────────────────────────────────────────────────────────────────
  board(s: Structure): void {
    const { state, events } = this.ctx;
    const pc = this.pc;
    if (!pc || !state.player.alive || this.aboard) return;
    this.aboard = s;
    // The E press that boarded is still "pressed" when driveRaft runs this frame; don't
    // let it count as "Step ashore" too.
    this.boardedFrame = true;
    this.landingAge = 0;
    pc.frozen = true;
    state.player.inWater = false;
    state.player.underwater = false;
    state.player.sprinting = false;
    s.vel!.set(0, 0);
    events.emit('raft:board', { position: s.group.position });
  }

  /** Step off the raft. `to` null just releases the player where they are. */
  private leaveRaft(to: THREEVec | null): void {
    const s = this.aboard;
    if (!s) return;
    this.aboard = null;
    const pc = this.pc;
    if (pc) {
      pc.frozen = false;
      if (to) pc.teleport(to.x, to.y, to.z);
    }
    this.ctx.events.emit('raft:disembark', { position: to ?? s.group.position });
  }

  /** Nearest walkable land within ~7 m of the raft. */
  private findLanding(s: Structure): THREE.Vector3 | null {
    const { world } = this.ctx;
    const c = s.group.position;
    let best: THREE.Vector3 | null = null;
    let bestD = Infinity;
    for (let r = 2; r <= 7.5; r += 0.75) {
      for (let i = 0; i < 20; i++) {
        const a = (i / 20) * Math.PI * 2;
        const x = c.x + Math.cos(a) * r, z = c.z + Math.sin(a) * r;
        const h = world.heightAt(x, z);
        if (h < world.waterHeightAt(x, z) + 0.15 || world.normalAt(x, z)[1] < 0.72 || !this.standClear(x, h, z)) continue;
        if (r < bestD) { bestD = r; best = this.landSpot.set(x, h, z); }
      }
      if (best) break;
    }
    return best;
  }

  private driveRaft(s: Structure, dt: number): void {
    const { state, input, world, events } = this.ctx;
    const p = state.player;
    const pos = s.group.position;
    const vel = s.vel!;
    const axis = state.paused || !input.enabled ? NO_AXIS : input.moveAxis();
    const sin = Math.sin(p.yaw), cos = Math.cos(p.yaw);
    const tx = (-sin * axis.y + cos * axis.x) * RAFT_SPEED;
    const tz = (-cos * axis.y - sin * axis.x) * RAFT_SPEED;
    const k = 1 - Math.exp(-RAFT_ACCEL * dt);
    vel.x += (tx - vel.x) * k;
    vel.y += (tz - vel.y) * k;
    const speed = vel.length();
    if (speed > 0.25) {
      const target = Math.atan2(-vel.x, -vel.y);
      let dy = target - s.yaw;
      dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      // Rafts don't care which end is the bow.
      if (Math.abs(dy) > Math.PI / 2) dy = Math.atan2(Math.sin(dy + Math.PI), Math.cos(dy + Math.PI));
      s.yaw += THREE.MathUtils.clamp(dy, -RAFT_TURN * dt, RAFT_TURN * dt) * Math.min(1, speed / 2);
    }
    // Run aground in the shallows.
    const nx = pos.x + vel.x * dt, nz = pos.z + vel.y * dt;
    const lookX = nx + (vel.x / (speed || 1)) * 1.5, lookZ = nz + (vel.y / (speed || 1)) * 1.5;
    const lim = world.size - 20;
    if (world.heightAt(lookX, lookZ) > world.waterHeightAt(lookX, lookZ) - 0.45 || Math.abs(nx) > lim || Math.abs(nz) > lim) {
      vel.multiplyScalar(-0.15);
    } else {
      pos.x = nx;
      pos.z = nz;
    }
    this.floatRaft(s, dt);
    // Carry the player (sit slightly aft of the mast).
    const deckY = pos.y + 0.3;
    const fx = Math.sin(s.yaw) * 0.5, fz = Math.cos(s.yaw) * 0.5;
    this.pc?.teleport(pos.x + fx, deckY, pos.z + fz);
    // Paddle splashes.
    if (speed > 0.8 && Math.random() < dt * speed * 1.6) {
      const side = Math.random() < 0.5 ? -1 : 1;
      this.particles?.emit('splash', { x: pos.x + Math.cos(s.yaw) * 1.2 * side, y: pos.y, z: pos.z - Math.sin(s.yaw) * 1.2 * side }, 5, { scale: 0.7, speed: 0.6 });
    }
    // Prompt + E.
    // The landing search samples 160 spots; a few times a second is plenty for the prompt.
    this.landingAge -= dt;
    if (this.landingAge <= 0 || (input.enabled && input.wasPressed('interact'))) {
      this.landing = this.findLanding(s);
      this.landingAge = 0.25;
    }
    const landing = this.landing;
    const it = state.interaction;
    it.label = 'Raft';
    it.action = landing ? '[E] Step ashore' : '[E] Jump into the water';
    it.hint = 'WASD to paddle';
    it.health = null;
    this.jumpConfirm = Math.max(0, this.jumpConfirm - dt);
    const fresh = this.boardedFrame;
    this.boardedFrame = false;
    // E closes an open lore card first (Hud).
    if (!fresh && !state.paused && input.enabled && input.wasPressed('interact') && !state.loreOpen) {
      if (landing) this.leaveRaft(landing);
      else if (this.jumpConfirm > 0) this.leaveRaft({ x: pos.x + Math.cos(s.yaw) * 1.8, y: pos.y - 1.4, z: pos.z - Math.sin(s.yaw) * 1.8 });
      else {
        this.jumpConfirm = 2.5;
        events.emit('toast', { text: 'No land within reach. Press E again to jump into the water.', kind: 'warn' });
      }
    }
  }

  /** Bob on the waves and tilt with the surface. */
  private floatRaft(s: Structure, dt: number): void {
    const { world } = this.ctx;
    const pos = s.group.position;
    s.bob = (s.bob ?? 0) + dt;
    const c = Math.cos(s.yaw), sn = Math.sin(s.yaw);
    // Sample fore/aft (local z) and port/starboard (local x).
    const fz = 1.3, sx = 0.9;
    const hF = world.waterHeightAt(pos.x - sn * fz, pos.z - c * fz);
    const hA = world.waterHeightAt(pos.x + sn * fz, pos.z + c * fz);
    const hL = world.waterHeightAt(pos.x - c * sx, pos.z + sn * sx);
    const hR = world.waterHeightAt(pos.x + c * sx, pos.z - sn * sx);
    const bob = Math.sin(s.bob * 1.3) * 0.05;
    pos.y = (hF + hA + hL + hR) * 0.25 + bob;
    const pitch = Math.atan2(hF - hA, fz * 2) + Math.sin(s.bob * 0.9) * 0.02;
    const roll = Math.atan2(hR - hL, sx * 2) + Math.sin(s.bob * 1.1 + 1) * 0.025;
    this.e.set(pitch, s.yaw, roll);
    s.group.quaternion.setFromEuler(this.e);
    s.body.setNextKinematicTranslation(pos);
    s.body.setNextKinematicRotation(s.group.quaternion);
  }

  // ── tick ──────────────────────────────────────────────────────────────────
  update(dt: number): void {
    const { state } = this.ctx;
    this.time += dt;
    this.updateLights();
    if (state.paused) return;
    this.updateSleep(dt);
    for (const s of this.structures) {
      if (s.item === 'raft' && s !== this.aboard) this.floatRaft(s, dt);
      else if (s.water !== undefined) this.fillCatcher(s, dt);
    }
    if (this.aboard) {
      if (state.player.alive) this.driveRaft(this.aboard, dt);
      if (this.ghost) this.ghost.group.visible = false;
      return;
    }
    if (this.ghost) {
      const ok = state.started && state.player.alive && !this.pc?.frozen;
      if (ok) this.updateGhost();
      else this.ghost.group.visible = false;
    }
  }

  /** Assign the pooled lights to the nearest campfires, with flicker. */
  private updateLights(): void {
    const { state } = this.ctx;
    const pp = state.player.position;
    // Nearest CAMPFIRE_LIGHTS fires (insertion into a tiny fixed array).
    const near = this.nearFires;
    near.fill(null);
    for (const s of this.structures) {
      if (!s.fire) continue;
      const d = s.group.position.distanceToSquared(pp);
      for (let k = 0; k < near.length; k++) {
        const cur = near[k];
        if (!cur || d < cur.group.position.distanceToSquared(pp)) {
          for (let m = near.length - 1; m > k; m--) near[m] = near[m - 1];
          near[k] = s;
          break;
        }
      }
    }
    const t = this.time;
    for (let i = 0; i < this.lights.length; i++) {
      const l = this.lights[i];
      const f = near[i];
      if (!f || f.group.position.distanceTo(pp) > 90) { l.intensity = 0; continue; }
      const fl = 0.78 + Math.sin(t * 11.3 + i) * 0.07 + Math.sin(t * 17.9 + i * 2) * 0.06 + Math.sin(t * 5.1) * 0.05 + Math.random() * 0.05;
      l.intensity = 26 * fl;
      l.position.set(f.group.position.x + Math.sin(t * 7 + i) * 0.04, f.group.position.y + 0.75 + Math.sin(t * 9.3) * 0.03, f.group.position.z);
    }
  }

  // ── persistence ───────────────────────────────────────────────────────────
  save(): BuildingSave {
    return {
      structures: this.structures.map((s) => ({
        item: s.item, x: s.group.position.x, y: s.group.position.y, z: s.group.position.z, yaw: s.yaw,
        ...(s.water !== undefined ? { water: Math.round(s.water * 1000) / 1000 } : {}),
      })),
      aboard: this.aboard ? this.structures.indexOf(this.aboard) : -1,
    };
  }

  load(data: unknown): void {
    const d = (data ?? {}) as Partial<BuildingSave>;
    this.reset();
    const ok = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
    for (const s of Array.isArray(d.structures) ? d.structures : []) {
      if (!s || !PLACEABLES.includes(s.item) || !ok(s.x) || !ok(s.y) || !ok(s.z)) continue;
      const placed = this.place(s.item, s.x, s.y, s.z, ok(s.yaw) ? s.yaw : 0, { silent: true });
      if (placed.water !== undefined && ok(s.water)) {
        placed.water = Math.min(1, Math.max(0, s.water));
        this.syncCatcher(placed);
      }
    }
    const a = d.aboard ?? -1;
    if (a >= 0 && this.structures[a]?.item === 'raft') this.board(this.structures[a]);
  }

  reset(): void {
    this.leaveRaft(null);
    for (const s of [...this.structures]) this.remove(s);
    this.ctx.state.campfires.length = 0;
    // Quitting mid-sleep must not leave the next run frozen behind a black screen.
    if (this.sleepT >= 0) {
      const pc = this.pc;
      if (pc) pc.frozen = false;
      this.ctx.events.emit('screen:fade', { to: 0, seconds: 0.3 });
    }
    this.sleepT = -1;
  }
}
