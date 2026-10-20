import * as THREE from 'three';
import type RAPIER from '@dimforge/rapier3d-compat';
import type { GameContext } from '../core/Game';
import type { System } from '../core/System';
import type { Target } from '../core/Targets';
import { Groups, interactionGroups } from '../core/Physics';
import type { Particles, Emitter } from '../fx/Particles';
import type { CameraRig } from '../player/CameraRig';
import { ITEMS } from './Items';
import type { Inventory } from './Inventory';
import {
  crateModel, tabletModel, shardGeo, shardMaterial, setShardTime, plinthModel, brazierModel, shipModel, glowTexture,
} from './Models';

type StageId = 'washed_ashore' | 'make_camp' | 'old_stones' | 'sun_shards' | 'light_beacon' | 'rescued' | 'another_route';
const STAGES: Array<{ id: StageId; title: string }> = [
  { id: 'washed_ashore', title: 'Washed Ashore' },
  { id: 'make_camp', title: 'Make Camp' },
  { id: 'old_stones', title: 'The Old Stones' },
  { id: 'sun_shards', title: 'Three Sun Shards' },
  { id: 'light_beacon', title: 'Light the Beacon' },
  { id: 'rescued', title: 'Rescue' },
  // Only reached by staying behind when the ship comes. Open-ended: the hook for the next chapter.
  { id: 'another_route', title: 'Another Route' },
];

type ShardId = 'temple' | 'cave' | 'lighthouse';
const SHARD_NAMES: Record<ShardId, string> = { temple: 'Jungle Temple', cave: 'Waterfall Cave', lighthouse: 'Lighthouse Rock' };

type TabletId = 'shipwreck' | 'shipwreck2' | 'ruins' | 'temple';
export const LORE: Record<TabletId, { title: string; text: string }> = {
  shipwreck: {
    title: 'The Reef Stone',
    text: 'Carved where the reef bares its teeth, in the old Velmoran hand: "Sailor, the island keeps what the sea gives it. Wake the fire on the mountain, and it may yet let you go."',
  },
  shipwreck2: {
    title: 'The Reef Stone, Second Face',
    text: 'Round the back of the stone, in a hurried hand: "Three hundred sunrises we fed the light, and it fed us. Whoever you are, you walked out of the sea alone. That means the island has already chosen you. It is not a kindness."',
  },
  ruins: {
    title: 'The Old Stones',
    text: 'We were the Velmorans, keepers of the Sun Beacon. When the great wave came we broke the sun-stone in three and hid the shards where the island could guard them: in the temple of roots, behind the falling water, and on the rock where the sea-light stands. Whoever brings them home to the mountain wakes the Beacon, and the Beacon calls the ships.',
  },
  temple: {
    title: 'Temple of Roots',
    text: 'Here the sun fell. In the first days a burning stone came down out of the sky and would not cool, and around it we raised this temple. By day the stone drank the light; by night it gave it back. The priests learned to carry its fire up the mountain, and so the Beacon was born. The jungle drank our city in a single lifetime. The priests stayed until the last lamp went out, singing so the shard would not be alone in the dark. If you hear humming in the stone, it is only the sun, waiting.',
  },
};

/** Wren's private log: Act 1. Each is written once, when its trigger fires. */
const LOG: Record<string, { title: string; text: string }> = {
  compass: {
    title: 'The compass',
    text: 'It does not point north. It never did, not since Mother gave it to me. It points at the mountain, and the brass is warm, as if someone were holding the other end. It is why I asked the Marrow Lark to chart the Silent Reach, where ships have been vanishing for two hundred years.',
  },
  logbook: {
    title: 'Mother\u2019s page',
    text: 'Found in the crate, folded small, in Mother\u2019s hand. "Marit Calloway, navigator, Sable Heron. If anyone finds this: the light is real. It shows on the dark of the moon, west of the Reach, and ships that follow it do not wreck. They are answered. I mean to be answered." The date is nineteen years ago. I was six.',
  },
  night: {
    title: 'First night',
    text: 'They do not rush the fire. They come to the edge of the light, and watch, and withdraw, and come again, in a pattern like a patrol. They are not hunting me. They are guarding something, and I am standing in it.',
  },
};

/** What each Sun Shard remembers, shown when it is taken. Together they tell why the temple and Beacon exist. */
const SHARD_LORE: Record<ShardId, { title: string; text: string }> = {
  temple: {
    title: 'Memory of the Sun-Stone',
    text: 'The shard is warm, and holding it you see what it saw: priests in gold-thread robes carrying the whole stone up the mountain road at dusk, and far out on the dark water, a hundred ship-lights answering. The Beacon was never for strangers. It was how Velmora called its own sailors home.',
  },
  cave: {
    title: 'Memory of the Fleet',
    text: 'Behind the falling water the shard shows you ships: the Velmoran fleet, sails dyed sunrise-red, leaving the harbour on the last calm morning to follow the Sunward Way west, past the edge of every chart. The Beacon was their road home. None of them came back.',
  },
  lighthouse: {
    title: 'Memory of the Wave',
    text: 'On the sea-rock the shard remembers the night the wave came. With the fleet gone and the city drowning, the Keepers broke the stone in three so the sea could never swallow the light, and swore the Beacon would burn again only for someone who had earned the island.',
  },
};

/** Cut into the Beacon's basin: read the first time the player reaches it. */
const BEACON_LORE = {
  id: 'beacon',
  title: 'The Keepers\' Watch',
  text: 'Cut into the rim of the basin: "This fire is a road. Lit, it calls every ship on the dark sea. But a road runs both ways, and the ship that answers may not be ours. If it is a stranger, go or stay as your heart says. There are other roads off Velmora: under the mountain, and over the water where our fleet went."',
};

/** Shown when the player stays behind and the ship sails off for good. */
const FAREWELL_LORE = {
  id: 'stayed',
  title: 'The Ship Turns Away',
  text: 'You watch its lanterns shrink to nothing. No captain answers the same light twice; that ship will never come this way again. If you are ever to leave Velmora, it will not be by the Beacon. The Keepers spoke of other roads, under the mountain and over the water. Find another route.',
};

interface Shard {
  id: ShardId;
  base: THREE.Vector3;
  group: THREE.Group;
  crystal: THREE.Mesh;
  collider: RAPIER.Collider;
  emitter?: Emitter;
  collected: boolean;
}

interface Tablet { id: TabletId; pos: THREE.Vector3; group: THREE.Group; collider: RAPIER.Collider }

interface QuestSave {
  stage: number; crateOpened: boolean; axe: boolean; campfire: boolean;
  tablets: TabletId[]; shards: ShardId[]; beaconLit: boolean; won: boolean; seen: string[];
  /** Stayed on the island when the ship came: it is gone for good. */
  declined?: boolean;
}

/**
 * Story state machine (writes `state.quest`, emits quest events) plus every
 * story object: the supply crate, lore tablets, the three Sun Shards, the
 * beacon socket with its ignition and the rescue ship. Also shows first-time
 * tutorial toasts.
 *
 * The ending is a choice: once the ship has come in, `rescue:offer` asks the UI,
 * and `rescue:choose` either boards (game:win, the run is over) or stays behind,
 * which sends the ship away for good and opens the 'another_route' stage.
 */
export class Quests implements System {
  readonly name = 'quests';
  private ctx!: GameContext;
  private stage = 0;
  private crateOpened = false;
  private hasAxe = false;
  private builtFire = false;
  private tabletsRead = new Set<TabletId>();
  private seen = new Set<string>();
  private tipQueue: Array<{ t: number; id: string; text: string; kind?: 'info' | 'warn' | 'good' }> = [];
  private playTime = 0;
  private time = 0;
  // world objects
  private crate!: { group: THREE.Group; lid: THREE.Object3D; target: Target; lidT: number };
  private tablets: Tablet[] = [];
  readonly shards: Shard[] = [];
  private beacon!: {
    pos: THREE.Vector3; target: Target; lit: boolean; litT: number;
    pillar: THREE.Group; pillarMats: THREE.ShaderMaterial[]; ring: THREE.Mesh;
    orbit: THREE.Group; emitters: Emitter[];
  };
  private ship: THREE.Group | null = null;
  private won = false;
  private compassTimer = 0;
  /** The board-or-stay choice is on screen (not saved: a reload asks again). */
  private offered = false;
  private declined = false;
  /** A finished (boarded) run was continued: show the ending again on the next tick. */
  private replayWin = false;
  private questLight!: THREE.PointLight;
  private readonly tmp = new THREE.Vector3();

  init(ctx: GameContext): void {
    this.ctx = ctx;
    this.questLight = new THREE.PointLight(0xffc062, 0, 10, 1.6);
    ctx.scene.add(this.questLight);
    this.spawnCrate();
    this.spawnTablets();
    this.spawnShards();
    this.spawnBeacon();

    const ev = ctx.events;
    ev.on('item:crafted', ({ item }) => {
      if (item === 'stone_axe') { this.hasAxe = true; this.refresh(); }
      if (item === 'torch') this.tip('torch', 'Press F to light or douse your torch. Stalkers keep away from the flame.');
      if (item === 'raft') this.tip('raftCraft', 'Equip the raft and look out over open sea to launch it.');
      if (item === 'rain_catcher') this.tip('catcherCraft', 'Place the rain catcher in the open. When it rains, drink from it or fill your flask with E.');
    });
    ev.on('weather:changed', ({ raining }) => {
      if (raining && this.ctx.state.started) this.tip('rain', 'It is raining. A rain catcher (Tab → crafting) collects fresh water while it pours.');
    });
    ev.on('inventory:changed', () => {
      const inv = this.inv;
      if (!this.hasAxe && inv && inv.count('stone_axe') > 0) { this.hasAxe = true; this.refresh(); }
    });
    ev.on('build:placed', ({ item }) => {
      if (item === 'campfire') { this.builtFire = true; this.refresh(); this.tip('fire', 'A campfire heals you, cooks food (E) and becomes your respawn point.', 'good'); }
      if (item === 'shelter') this.tip('shelter', 'Sleep in the shelter at night (E) to skip to dawn. It also sets your respawn point.');
    });
    ev.on('creature:alert', ({ kind }) => {
      if (kind === 'stalker' && this.ctx.state.started && this.ctx.state.time.day <= 3) this.log('night');
    });
    ev.on('game:start', () => {
      if (this.won) this.replayWin = true;
      if (this.stage === 0 && !this.crateOpened) {
        window.clearTimeout(this.compassTimer);
        this.compassTimer = window.setTimeout(() => { if (this.ctx.state.started) this.log('compass'); }, 9000);
        this.tip('intro', 'You wash up on Velmora. Search the shipwreck down the beach for supplies.', 'info', 1.5);
        this.tip('move', 'WASD to move, Shift to sprint, Space to jump. Follow the compass marker.', 'info', 7);
      }
    });
    ev.on('item:pickup', ({ item }) => {
      if (item === 'raw_fish' || item === 'raw_crab' || item === 'raw_meat') this.tip('raw', 'Raw food can make you sick. Cook it at a campfire: press E on the fire.');
      if (item === 'coconut' || item === 'berries') this.tip('eat', 'Select food in the hotbar and click to eat it.');
    });
    ev.on('item:equipped', ({ item }) => {
      if (!item) return;
      const def = ITEMS[item];
      if (def.category === 'placeable') this.tip('place', 'Look where you want it: green means it fits. Click to place.');
      else if (def.tool && item !== 'water_flask') this.tip('swing', 'Click to swing. Hold it to keep chopping.');
    });
    ev.on('rescue:choose', ({ board }) => (board ? this.boardShip() : this.stayBehind()));
    ev.on('raft:board', () => this.tip('raft', 'WASD to paddle. Press E near land to step ashore.'));
    ev.on('player:oxygen', ({ low }) => { if (low) this.tip('oxygen', 'You\'re running out of air. Surface!', 'warn', 0, true); });
    ev.on('time:phase', ({ phase }) => {
      if (phase === 'dusk' && this.ctx.state.campfires.length === 0) this.tip('night', 'Night is coming: build a fire.', 'warn');
      if (phase === 'night' && this.ctx.state.campfires.length > 0) this.tip('nightFire', 'Stay near the fire tonight. The things that hunt in the dark fear the light.');
    });
    this.refresh(true);
  }

  private get inv(): Inventory | undefined {
    return this.ctx.get<Inventory>('inventory');
  }

  private get particles(): Particles | undefined {
    return this.ctx.get<Particles>('particles');
  }

  /** Show a toast the first time only. */
  tip(id: string, text: string, kind: 'info' | 'warn' | 'good' = 'info', delay = 0, repeat = false): void {
    if (this.seen.has(id) && !repeat) return;
    this.seen.add(id);
    this.tipQueue.push({ t: delay, id, text, kind });
  }

  /** A line in Wren's log, written once. */
  private log(id: keyof typeof LOG): void {
    if (this.seen.has(`log:${id}`)) return;
    this.seen.add(`log:${id}`);
    this.ctx.events.emit('log:entry', { id, ...LOG[id] });
  }

  // ── placement helpers ─────────────────────────────────────────────────────
  private lm(name: string): { x: number; y: number; z: number } | undefined {
    return this.ctx.world.landmarks[name];
  }

  private ground(x: number, z: number): number {
    return this.ctx.world.heightAt(x, z);
  }

  /** Walk from `from` toward `to` until dry ground above `minH` is found. */
  private walkToLand(from: { x: number; z: number }, to: { x: number; z: number }, minH: number, extra: number, maxDist = 60): THREE.Vector3 {
    const { world } = this.ctx;
    const dx = to.x - from.x, dz = to.z - from.z;
    const l = Math.hypot(dx, dz) || 1;
    for (let d = 0; d < maxDist; d += 0.5) {
      const x = from.x + (dx / l) * d, z = from.z + (dz / l) * d;
      if (world.surfaceAt(x, z) !== 'water' && world.heightAt(x, z) > minH) {
        const fx = x + (dx / l) * extra, fz = z + (dz / l) * extra;
        return new THREE.Vector3(fx, world.heightAt(fx, fz), fz);
      }
    }
    return new THREE.Vector3(from.x, world.heightAt(from.x, from.z), from.z);
  }

  private sensorTarget(pos: THREE.Vector3, shape: RAPIER.ColliderDesc, target: Target, solid = false): RAPIER.Collider {
    const { physics, targets } = this.ctx;
    shape.setTranslation(pos.x, pos.y, pos.z);
    if (solid) shape.setCollisionGroups(interactionGroups(Groups.STATIC, 0xffff));
    else shape.setSensor(true).setCollisionGroups(interactionGroups(Groups.TRIGGER, Groups.PLAYER));
    const c = physics.world.createCollider(shape);
    targets.register(c, target);
    return c;
  }

  // ── crate ─────────────────────────────────────────────────────────────────
  private spawnCrate(): void {
    const { scene, physics } = this.ctx;
    const wreck = this.lm('shipwreck') ?? this.lm('spawn')!;
    const pos = this.walkToLand(wreck, { x: 0, z: 0 }, 1.0, 2.5);
    const group = crateModel();
    group.position.copy(pos);
    group.rotation.y = Math.atan2(-pos.x, -pos.z) + 0.4;
    scene.add(group);
    const lid = group.getObjectByName('lid')!;
    const target: Target = {
      kind: 'crate', label: 'Supply Crate', material: 'wood', position: group.position,
      interactLabel: 'Open', reach: 3, interact: () => this.openCrate(),
    };
    const desc = physics.R.ColliderDesc.cuboid(0.52, 0.3, 0.34)
      .setRotation({ x: 0, y: Math.sin(group.rotation.y / 2), z: 0, w: Math.cos(group.rotation.y / 2) });
    this.sensorTarget(this.tmp.copy(pos).add({ x: 0, y: 0.3, z: 0 } as THREE.Vector3), desc, target, true);
    this.crate = { group, lid, target, lidT: 0 };
  }

  openCrate(): void {
    if (this.crateOpened) return;
    const { events } = this.ctx;
    this.crateOpened = true;
    this.crate.target.label = 'Empty Crate';
    this.crate.target.interact = undefined;
    this.crate.target.interactLabel = undefined;
    events.emit('inventory:add', { item: 'fiber', count: 2 });
    events.emit('inventory:add', { item: 'flint', count: 1 });
    events.emit('inventory:add', { item: 'water_flask', count: 1 });
    events.emit('inventory:add', { item: 'berries', count: 2 });
    events.emit('toast', { text: 'Supplies from the Marrow Lark: fiber, flint, an empty flask, a handful of berries, and a folded page in your mother\'s hand (J).', kind: 'good' });
    this.log('logbook');
    this.tip('craft', 'Press Tab to open crafting. A Stone Axe needs 2 Wood, 2 Stone and 2 Fiber.', 'info', 3.5);
    this.refresh();
  }

  // ── tablets ───────────────────────────────────────────────────────────────
  private spawnTablets(): void {
    const { scene, physics } = this.ctx;
    const spots: Array<[TabletId, string, string, [number, number]]> = [
      ['ruins', 'tabletRuins', 'ruins', [0, 9]],
      ['temple', 'tabletTemple', 'temple', [-9, 15]],
      ['shipwreck', 'tabletShipwreck', 'shipwreck', [0, 0]],
      ['shipwreck2', 'tabletShipwreck2', 'shipwreck', [0, 0]],
    ];
    let seed = 3;
    for (const [id, key, fallback, off] of spots) {
      let pos: THREE.Vector3;
      const exact = this.lm(key);
      if (exact) pos = new THREE.Vector3(exact.x, this.ground(exact.x, exact.z), exact.z);
      else if (id === 'shipwreck' || id === 'shipwreck2') {
        // Up the beach from the wreck, beside the crate.
        const c = this.crate.group.position;
        const side = new THREE.Vector3(-(c.z), 0, c.x).normalize().multiplyScalar(id === 'shipwreck' ? 4.5 : -6);
        pos = new THREE.Vector3(c.x + side.x, 0, c.z + side.z);
        pos.y = this.ground(pos.x, pos.z);
      } else {
        const b = this.lm(fallback)!;
        pos = new THREE.Vector3(b.x + off[0], 0, b.z + off[1]);
        pos.y = this.ground(pos.x, pos.z);
      }
      const group = tabletModel(seed++);
      group.position.copy(pos);
      // Face the player's likely approach (toward the island centre / spawn side).
      const face = this.lm('spawn')!;
      group.rotation.y = Math.atan2(pos.x - face.x, pos.z - face.z);
      scene.add(group);
      const lore = LORE[id];
      const target: Target = {
        kind: 'tablet', label: lore.title, material: 'stone', position: group.position,
        interactLabel: 'Read', reach: 3.2, interact: () => this.readTablet(id),
      };
      const desc = physics.R.ColliderDesc.cuboid(0.55, 0.9, 0.16)
        .setRotation({ x: 0, y: Math.sin(group.rotation.y / 2), z: 0, w: Math.cos(group.rotation.y / 2) });
      const collider = this.sensorTarget(this.tmp.copy(pos).setY(pos.y + 0.9), desc, target, true);
      this.tablets.push({ id, pos, group, collider });
    }
  }

  readTablet(id: TabletId): void {
    const lore = LORE[id];
    this.ctx.events.emit('lore:found', { id, title: lore.title, text: lore.text });
    const first = !this.tabletsRead.has(id);
    this.tabletsRead.add(id);
    if (first) this.tip('journal', 'Lore is kept in your journal (J).', 'info', 2);
    this.refresh();
  }

  // ── shards ────────────────────────────────────────────────────────────────
  private shardSpot(id: ShardId): THREE.Vector3 {
    const { world } = this.ctx;
    const key = id === 'temple' ? 'shardTemple' : id === 'cave' ? 'shardCave' : 'shardLighthouse';
    const exact = this.lm(key);
    if (exact) return new THREE.Vector3(exact.x, exact.y ?? this.ground(exact.x, exact.z), exact.z);
    if (id === 'temple') {
      const t = this.lm('temple')!;
      return new THREE.Vector3(t.x, this.ground(t.x, t.z + 8), t.z + 8);
    }
    if (id === 'cave') {
      // The flat shelf above the lagoon closest to the waterfall cliff.
      const lag = this.lm('lagoon')!;
      const top = this.lm('waterfallTop') ?? { x: lag.x - 30, z: lag.z - 6 };
      let best: THREE.Vector3 | null = null;
      let bestD = Infinity;
      for (let a = 0; a < 72; a++) {
        const ang = (a / 72) * Math.PI * 2;
        for (let r = 22; r <= 40; r += 1) {
          const x = lag.x + Math.cos(ang) * r, z = lag.z + Math.sin(ang) * r;
          const h = world.heightAt(x, z);
          if (h < lag.y + 1 || world.normalAt(x, z)[1] < 0.95) continue;
          const d = Math.hypot(x - top.x, z - top.z);
          if (d < bestD) { bestD = d; best = new THREE.Vector3(x, h, z); }
          break;
        }
      }
      return best ?? this.walkToLand(lag, top, lag.y + 0.3, 1.5);
    }
    const l = this.lm('lighthouse')!;
    const x = l.x + 7, z = l.z + 7;
    return new THREE.Vector3(x, Math.max(world.heightAt(x, z), world.seaLevel + 0.5), z);
  }

  private spawnShards(): void {
    const { scene, physics } = this.ctx;
    const glow = new THREE.SpriteMaterial({ map: glowTexture(), color: 0xffa040, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0.32 });
    const halo = new THREE.MeshBasicMaterial({ map: glowTexture(), color: 0xff9a2a, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0.3 });
    const geo = shardGeo();
    const matl = shardMaterial();
    for (const id of ['temple', 'cave', 'lighthouse'] as ShardId[]) {
      const g = this.shardSpot(id);
      const base = new THREE.Vector3(g.x, g.y + 1.35, g.z);
      const plinth = plinthModel();
      plinth.position.copy(g).setY(g.y - 0.05);
      plinth.rotation.y = g.x * 0.37;
      scene.add(plinth);
      physics.world.createCollider(physics.R.ColliderDesc.cylinder(0.32, 0.42).setTranslation(g.x, g.y + 0.3, g.z)
        .setCollisionGroups(interactionGroups(Groups.STATIC, 0xffff)));
      const group = new THREE.Group();
      group.position.copy(base);
      const crystal = new THREE.Mesh(geo, matl);
      group.add(crystal);
      for (const [s, x, y, r] of [[0.5, 0.13, -0.12, 0.6], [0.4, -0.12, -0.16, -0.7]] as const) {
        const c = new THREE.Mesh(geo, matl);
        c.scale.setScalar(s);
        c.position.set(x, y, 0.02);
        c.rotation.z = r;
        crystal.add(c);
      }
      const sprite = new THREE.Sprite(glow);
      sprite.scale.setScalar(1.3);
      group.add(sprite);
      const ring = new THREE.Mesh(new THREE.PlaneGeometry(1.4, 1.4).rotateX(-Math.PI / 2), halo);
      ring.position.set(g.x, g.y + 0.66, g.z);
      scene.add(group, ring);
      group.userData.ring = ring;
      const shard: Shard = { id, base, group, crystal, collider: null as unknown as RAPIER.Collider, collected: false };
      shard.collider = this.sensorTarget(base.clone(), physics.R.ColliderDesc.ball(0.55), {
        kind: 'sun_shard', label: `Sun Shard (${SHARD_NAMES[id]})`, material: 'none', position: group.position,
        interactLabel: 'Take', reach: 3.2, interact: () => this.collectShard(shard),
      });
      this.shards.push(shard);
    }
  }

  get shardCount(): number {
    return this.shards.filter((s) => s.collected).length;
  }

  collectShard(s: Shard, silent = false): void {
    if (s.collected) return;
    const { events, targets, physics } = this.ctx;
    // With a full pack the shard would be dropped as loose loot, possibly inside the temple
    // floor where it can't be reached again. Leave it on its pedestal instead.
    if (!silent && (this.ctx.get<Inventory>('inventory')?.room('sun_shard') ?? 1) < 1) {
      events.emit('toast', { text: 'Your pack is full. Make room to carry the Sun Shard.', kind: 'warn' });
      return;
    }
    s.collected = true;
    s.group.visible = false;
    (s.group.userData.ring as THREE.Object3D).visible = false;
    targets.unregister(s.collider);
    physics.world.removeCollider(s.collider, false);
    if (s.emitter) this.particles?.removeEmitter(s.emitter);
    s.emitter = undefined;
    if (silent) return;
    this.particles?.emit('shardGlow', s.base, 40, { scale: 2, speed: 3 });
    events.emit('inventory:add', { item: 'sun_shard', count: 1 });
    const n = this.shardCount;
    events.emit('shard:collected', { id: s.id, total: n, position: s.base });
    const lore = SHARD_LORE[s.id];
    events.emit('lore:found', { id: `shard_${s.id}`, title: lore.title, text: lore.text });
    this.refresh();
  }

  // ── beacon ────────────────────────────────────────────────────────────────
  private spawnBeacon(): void {
    const { scene, physics } = this.ctx;
    const socket = this.lm('beaconSocket');
    const b = socket ?? this.lm('beacon')!;
    const gy = this.ground(b.x, b.z);
    let top: number;
    if (!socket) {
      const brazier = brazierModel();
      brazier.position.set(b.x, gy, b.z);
      scene.add(brazier);
      physics.world.createCollider(physics.R.ColliderDesc.cylinder(0.75, 1.7).setTranslation(b.x, gy + 0.75, b.z)
        .setCollisionGroups(interactionGroups(Groups.STATIC, 0xffff)));
      top = gy + 1.5;
    } else top = socket.y ?? gy;
    const pos = new THREE.Vector3(b.x, top, b.z);
    const target: Target = {
      kind: 'beacon', label: 'Beacon of Velmora', material: 'stone', position: pos,
      interactLabel: 'Place Sun Shards', reach: 4, interact: () => this.tryLightBeacon(),
    };
    this.sensorTarget(pos.clone().setY(top + 0.3), physics.R.ColliderDesc.cylinder(0.9, 1.8), target);

    // Pillar of light (hidden until lit): two additive open cylinders.
    const pillar = new THREE.Group();
    pillar.position.copy(pos);
    const pillarMats: THREE.ShaderMaterial[] = [];
    for (const [r, inten, col] of [[1.1, 3.2, 0xfff2d0], [3.6, 1.4, 0xffa640]] as const) {
      const geo = new THREE.CylinderGeometry(r, r * 1.35, 1, 28, 1, true).translate(0, 0.5, 0);
      const m = new THREE.ShaderMaterial({
        uniforms: { uTime: { value: 0 }, uIntensity: { value: 0 }, uColor: { value: new THREE.Color(col) }, uGain: { value: inten } },
        vertexShader: /* glsl */ `
          varying vec2 vUv; varying vec3 vN; varying vec3 vV;
          void main() {
            vUv = uv;
            vec4 mv = modelViewMatrix * vec4(position, 1.0);
            vN = normalize(normalMatrix * normal);
            vV = normalize(-mv.xyz);
            gl_Position = projectionMatrix * mv;
          }`,
        fragmentShader: /* glsl */ `
          uniform float uTime; uniform float uIntensity; uniform vec3 uColor; uniform float uGain;
          varying vec2 vUv; varying vec3 vN; varying vec3 vV;
          void main() {
            float facing = pow(abs(dot(normalize(vN), normalize(vV))), 2.0);
            float h = vUv.y;
            float fade = exp(-h * 3.2) * smoothstep(0.0, 0.004, h);
            float bands = 0.8 + 0.2 * sin(h * 260.0 - uTime * 7.0) * sin(vUv.x * 18.0 + uTime * 1.3);
            vec3 c = uColor * facing * fade * bands * uIntensity * uGain;
            gl_FragColor = vec4(c, 1.0);
          }`,
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false,
      });
      pillarMats.push(m);
      const mesh = new THREE.Mesh(geo, m);
      mesh.scale.set(1, 900, 1);
      mesh.frustumCulled = false;
      mesh.renderOrder = 20;
      pillar.add(mesh);
    }
    pillar.visible = false;
    scene.add(pillar);
    const ring = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ map: glowTexture(), color: 0xff9a3a, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0 }),
    );
    ring.position.copy(pos).setY(gy + 0.1);
    ring.renderOrder = 19;
    scene.add(ring);
    const orbit = new THREE.Group();
    orbit.position.copy(pos).setY(top + 3);
    for (let i = 0; i < 3; i++) {
      const c = new THREE.Mesh(shardGeo(), shardMaterial());
      c.scale.setScalar(1.4);
      const a = (i / 3) * Math.PI * 2;
      c.position.set(Math.cos(a) * 1.6, 0, Math.sin(a) * 1.6);
      orbit.add(c);
    }
    orbit.visible = false;
    scene.add(orbit);
    this.beacon = { pos, target, lit: false, litT: 0, pillar, pillarMats, ring, orbit, emitters: [] };
  }

  tryLightBeacon(): void {
    const { events } = this.ctx;
    if (this.beacon.lit) return;
    if (!this.seen.has('beaconLore')) {
      this.seen.add('beaconLore');
      events.emit('lore:found', BEACON_LORE);
    }
    const inv = this.inv;
    const have = inv ? inv.count('sun_shard') : 0;
    if (have < 3) {
      events.emit('toast', { text: `Three empty sockets, shaped like shards of the sun. You carry ${have} of 3.`, kind: 'info' });
      return;
    }
    inv!.remove('sun_shard', 3);
    this.lightBeacon(false);
  }

  /** Ignite. `instant` restores a lit beacon from a save (no cinematic). */
  lightBeacon(instant: boolean): void {
    const { events } = this.ctx;
    const b = this.beacon;
    b.lit = true;
    b.litT = instant ? 30 : 0;
    b.target.label = 'Beacon of Velmora (burning)';
    b.target.interact = undefined;
    b.target.interactLabel = undefined;
    b.pillar.visible = true;
    b.orbit.visible = true;
    const fx = this.particles;
    if (fx) {
      const p = b.pos;
      b.emitters.push(
        fx.addEmitter('beaconFire', { x: p.x, y: p.y + 0.4, z: p.z }, 55, undefined, true),
        fx.addEmitter('beaconEmbers', { x: p.x, y: p.y + 1.5, z: p.z }, 24, undefined, true),
        fx.addEmitter('beaconSmoke', { x: p.x, y: p.y + 6, z: p.z }, 5, undefined, true),
      );
      if (!instant) {
        fx.emit('beaconEmbers', { x: p.x, y: p.y + 1, z: p.z }, 160, { speed: 1.6 });
        fx.emit('sparks', { x: p.x, y: p.y + 1, z: p.z }, 80, { scale: 3, speed: 2 });
      }
    }
    if (!instant) {
      this.ctx.get<CameraRig>('cameraRig')?.addShake(0.9);
      events.emit('beacon:lit', { position: b.pos });
    }
    this.refresh();
  }

  private spawnShip(instant: boolean): void {
    if (this.ship) return;
    const { scene, events } = this.ctx;
    const spawn = this.lm('spawn')!;
    const b = this.beacon.pos;
    const dir = new THREE.Vector3(spawn.x - b.x, 0, spawn.z - b.z).normalize();
    const ship = shipModel();
    const dist = instant ? 70 : 170;
    ship.position.set(spawn.x + dir.x * dist, 0, spawn.z + dir.z * dist);
    ship.rotation.y = Math.atan2(dir.x, dir.z); // bow (-Z) toward the island
    ship.userData.dir = dir.clone().negate();
    scene.add(ship);
    this.ship = ship;
    if (!instant) {
      events.emit('rescue:ship', { position: ship.position });
    }
    this.refresh();
  }

  /** Go home: the run ends on the win screen. */
  boardShip(): void {
    if (this.won || this.declined || !this.beacon.lit) return;
    this.offered = false;
    this.won = true;
    this.ctx.events.emit('game:win', {});
  }

  /** Stay on Velmora: the ship turns for the horizon and never comes back. */
  stayBehind(): void {
    if (this.won || this.declined || !this.beacon.lit) return;
    const { events } = this.ctx;
    this.offered = false;
    this.declined = true;
    if (this.ship) {
      const dir = this.ship.userData.dir as THREE.Vector3;
      dir.negate();
      this.ship.rotation.y += Math.PI;
    }
    events.emit('game:explore', {});
    events.emit('toast', { text: 'The ship will never come back. Find another route off Velmora.', kind: 'warn' });
    events.emit('lore:found', FAREWELL_LORE);
    this.refresh();
  }

  /** Story object positions (dev teleports, playtests, map markers). */
  pointsOfInterest(): Record<string, { x: number; y: number; z: number }> {
    const out: Record<string, { x: number; y: number; z: number }> = { crate: this.crate.group.position };
    for (const t of this.tablets) out[`tablet_${t.id}`] = t.pos;
    for (const s of this.shards) out[`shard_${s.id}`] = s.base;
    out.beaconSocket = this.beacon.pos;
    return out;
  }

  // ── state machine ─────────────────────────────────────────────────────────
  private done(id: StageId): boolean {
    switch (id) {
      case 'washed_ashore': return this.crateOpened;
      case 'make_camp': return this.hasAxe && (this.builtFire || this.ctx.state.campfires.length > 0);
      case 'old_stones': return this.tabletsRead.has('ruins');
      case 'sun_shards': return this.shardCount >= 3;
      case 'light_beacon': return this.beacon.lit;
      case 'rescued': return this.declined;
      case 'another_route': return false;
    }
  }

  private objective(id: StageId): string {
    switch (id) {
      case 'washed_ashore': return 'Search the shipwreck for supplies.';
      case 'make_camp': {
        const f = this.builtFire || this.ctx.state.campfires.length > 0;
        return `Before nightfall: craft a Stone Axe (${this.hasAxe ? 1 : 0}/1) and build a campfire (${f ? 1 : 0}/1).`;
      }
      case 'old_stones': return 'Find the old stone ruins in the west and read the carved tablet.';
      case 'sun_shards': {
        const left = this.shards.filter((s) => !s.collected).map((s) => SHARD_NAMES[s.id]);
        return `Recover the Sun Shards (${this.shardCount}/3). Still hidden: ${left.join(', ')}.`;
      }
      case 'light_beacon': return 'Climb the volcano and place the three Sun Shards in the Beacon.';
      case 'rescued': return this.ship ? 'A ship has answered the Beacon. Go home, or stay?' : 'The Beacon burns. Watch the sea.';
      case 'another_route': return 'The ship is gone and will never return. Find another route off Velmora.';
    }
  }

  /** Re-evaluate progress, advance stages, publish state.quest. */
  refresh(silent = false): void {
    const { state, events } = this.ctx;
    while (this.stage < STAGES.length - 1 && this.done(STAGES[this.stage].id)) {
      const s = STAGES[this.stage];
      if (!silent) {
        events.emit('quest:completed', { id: s.id, title: s.title });
        events.emit('toast', { text: `Completed: ${s.title}`, kind: 'good' });
      }
      this.stage++;
    }
    const cur = STAGES[this.stage];
    const q = state.quest;
    const objective = this.objective(cur.id);
    const changed = q.id !== cur.id || q.objective !== objective || q.shards !== this.shardCount;
    q.id = cur.id;
    q.title = cur.title;
    q.objective = objective;
    q.shards = this.shardCount;
    this.updateWaypoint();
    if (changed || silent) events.emit('quest:updated', { id: q.id, title: q.title, objective: q.objective });
  }

  private updateWaypoint(): void {
    const { state } = this.ctx;
    const id = STAGES[this.stage].id;
    let w: { x: number; y: number; z: number } | null = null;
    if (id === 'washed_ashore') w = this.crate.group.position;
    else if (id === 'old_stones') w = this.tablets.find((t) => t.id === 'ruins')!.pos;
    else if (id === 'sun_shards') {
      const p = state.player.position;
      let best = Infinity;
      for (const s of this.shards) {
        if (s.collected) continue;
        const d = s.base.distanceToSquared(p);
        if (d < best) { best = d; w = s.base; }
      }
    } else if (id === 'light_beacon') w = this.beacon.pos;
    else if (id === 'rescued' && this.ship && !this.declined) w = this.ship.position;
    const q = state.quest;
    if (!w) q.waypoint = null;
    else if (!q.waypoint) q.waypoint = { x: w.x, y: w.y, z: w.z };
    else { q.waypoint.x = w.x; q.waypoint.y = w.y; q.waypoint.z = w.z; }
  }

  // ── tick ──────────────────────────────────────────────────────────────────
  update(dt: number): void {
    const { state, events } = this.ctx;
    this.time += dt;
    const t = this.time;
    setShardTime(t);
    // Boarding ends the run: continuing that save goes straight back to the ending.
    if (this.replayWin) {
      this.replayWin = false;
      events.emit('game:win', {});
    }
    // Shards float and turn; the nearest one borrows the quest light.
    const pp = state.player.position;
    let near: Shard | null = null;
    let nd = Infinity;
    for (const s of this.shards) {
      if (s.collected) continue;
      s.group.position.y = s.base.y + Math.sin(t * 1.4 + s.base.x) * 0.14;
      s.crystal.rotation.y += dt * 0.9;
      s.crystal.rotation.z = Math.sin(t * 0.7) * 0.12;
      const d = s.base.distanceToSquared(pp);
      if (d < nd) { nd = d; near = s; }
      const fx = this.particles;
      if (fx && !s.emitter) s.emitter = fx.addEmitter('shardGlow', s.base, 5);
    }
    const b = this.beacon;
    if (b.lit) {
      this.questLight.position.set(b.pos.x, b.pos.y + 3, b.pos.z);
      this.questLight.distance = 90;
      this.questLight.intensity = (140 + Math.sin(t * 9) * 12) * Math.min(1, b.litT / 1.5);
    } else if (near && nd < 45 * 45) {
      this.questLight.position.copy(near.group.position);
      this.questLight.distance = 10;
      this.questLight.intensity = 4.5 + Math.sin(t * 3) * 0.6;
    } else this.questLight.intensity = 0;

    if (b.lit) {
      b.litT += dt;
      const ramp = Math.min(1, b.litT / 2.5);
      for (const m of b.pillarMats) {
        m.uniforms.uTime.value = t;
        m.uniforms.uIntensity.value = ramp * (0.9 + Math.sin(t * 2.3) * 0.1);
      }
      const rm = b.ring.material as THREE.MeshBasicMaterial;
      rm.opacity = ramp * 0.9;
      const rs = 26 + Math.sin(t * 2) * 1.5 + (b.litT < 2 ? (2 - b.litT) * 30 : 0);
      b.ring.scale.set(rs, 1, rs);
      b.orbit.rotation.y += dt * 0.7;
      b.orbit.position.y = b.pos.y + 3 + Math.min(1, b.litT / 3) * 3 + Math.sin(t * 1.2) * 0.3;
      if (!state.paused) {
        if (b.litT >= 6 && !this.ship && !this.declined) this.spawnShip(false);
        if (b.litT >= 14 && !this.won && !this.declined && !this.offered) {
          this.offered = true;
          events.emit('rescue:offer', {});
        }
      }
    }
    if (this.ship && !state.paused) {
      // Sail in slowly; rock on the swell.
      const s = this.ship;
      const spawn = this.lm('spawn')!;
      const dist = Math.hypot(s.position.x - spawn.x, s.position.z - spawn.z);
      if (this.declined) {
        // Sailing away for good; gone once it is over the horizon.
        s.position.addScaledVector(s.userData.dir as THREE.Vector3, dt * 7);
        if (dist > 480) { s.removeFromParent(); this.ship = null; }
      } else if (dist > 60) s.position.addScaledVector(s.userData.dir as THREE.Vector3, dt * 5);
      s.position.y = this.ctx.world.waterHeightAt(s.position.x, s.position.z) - 0.6 + Math.sin(t * 0.6) * 0.3;
      s.rotation.z = Math.sin(t * 0.5) * 0.03;
      s.rotation.x = Math.sin(t * 0.37) * 0.015;
    }

    // Crate lid swings open.
    if (this.crateOpened && this.crate.lidT < 1) {
      this.crate.lidT = Math.min(1, this.crate.lidT + dt * 2.2);
      const e = 1 - Math.pow(1 - this.crate.lidT, 3);
      this.crate.lid.rotation.x = -1.95 * e;
    }

    if (state.paused || !state.started) return;
    this.playTime += dt;
    this.updateWaypoint();
    // Tips.
    if (state.interaction.action?.includes('[E]')) this.tip('e', 'Press E to pick up and interact.');
    if (this.playTime > 50) this.tip('drain', 'Hunger and thirst drain over time. Eat, and drink fresh water at the lagoon or from your flask.');
    if (state.time.hours >= 17 && state.time.hours < 19 && state.campfires.length === 0 && this.playTime > 5) this.tip('night', 'Night is coming: build a fire.', 'warn');
    if (state.survival.stamina < 1) this.tip('stamina', 'Out of breath. Stamina recovers when you stop sprinting.');
    for (let i = this.tipQueue.length - 1; i >= 0; i--) {
      const q = this.tipQueue[i];
      q.t -= dt;
      if (q.t <= 0) {
        this.tipQueue.splice(i, 1);
        events.emit('toast', { text: q.text, kind: q.kind });
      }
    }
  }

  // ── persistence ───────────────────────────────────────────────────────────
  save(): QuestSave {
    return {
      stage: this.stage, crateOpened: this.crateOpened, axe: this.hasAxe, campfire: this.builtFire,
      tablets: [...this.tabletsRead], shards: this.shards.filter((s) => s.collected).map((s) => s.id),
      beaconLit: this.beacon.lit, won: this.won, seen: [...this.seen], declined: this.declined,
    };
  }

  load(data: unknown): void {
    const d = (data ?? {}) as Partial<QuestSave>;
    this.reset(true);
    const stage = typeof d.stage === 'number' && Number.isFinite(d.stage) ? Math.floor(d.stage) : 0;
    this.stage = Math.max(0, Math.min(STAGES.length - 1, stage));
    if (d.crateOpened) {
      this.openCrateSilently();
    }
    this.hasAxe = !!d.axe;
    this.builtFire = !!d.campfire;
    for (const t of Array.isArray(d.tablets) ? d.tablets : []) this.tabletsRead.add(t);
    for (const id of Array.isArray(d.shards) ? d.shards : []) {
      const s = this.shards.find((x) => x.id === id);
      if (s) this.collectShard(s, true);
    }
    for (const s of Array.isArray(d.seen) ? d.seen : []) this.seen.add(s);
    if (d.beaconLit) this.lightBeacon(true);
    if (d.won) {
      this.won = true;
      this.spawnShip(true);
    } else if (d.declined && d.beaconLit) this.declined = true;
    this.refresh(true);
  }

  private openCrateSilently(): void {
    this.crateOpened = true;
    this.crate.lidT = 1;
    this.crate.lid.rotation.x = -1.95;
    this.crate.target.label = 'Empty Crate';
    this.crate.target.interact = undefined;
    this.crate.target.interactLabel = undefined;
  }

  reset(quiet = false): void {
    const { physics, targets } = this.ctx;
    this.stage = 0;
    this.crateOpened = false;
    this.crate.lidT = 0;
    this.crate.lid.rotation.x = 0;
    Object.assign(this.crate.target, { label: 'Supply Crate', interactLabel: 'Open', interact: () => this.openCrate() });
    this.hasAxe = false;
    this.builtFire = false;
    this.tabletsRead.clear();
    this.seen.clear();
    window.clearTimeout(this.compassTimer);
    this.tipQueue.length = 0;
    this.playTime = 0;
    this.won = false;
    this.offered = false;
    this.declined = false;
    this.replayWin = false;
    for (const s of this.shards) {
      if (!s.collected) continue;
      s.collected = false;
      s.group.visible = true;
      (s.group.userData.ring as THREE.Object3D).visible = true;
      s.collider = this.sensorTarget(s.base.clone(), physics.R.ColliderDesc.ball(0.55), {
        kind: 'sun_shard', label: `Sun Shard (${SHARD_NAMES[s.id]})`, material: 'none', position: s.group.position,
        interactLabel: 'Take', reach: 3.2, interact: () => this.collectShard(s),
      });
    }
    const b = this.beacon;
    if (b.lit) {
      b.lit = false;
      b.pillar.visible = false;
      b.orbit.visible = false;
      (b.ring.material as THREE.MeshBasicMaterial).opacity = 0;
      for (const e of b.emitters) this.particles?.removeEmitter(e);
      b.emitters.length = 0;
      Object.assign(b.target, { label: 'Beacon of Velmora', interactLabel: 'Place Sun Shards', interact: () => this.tryLightBeacon() });
    }
    if (this.ship) {
      this.ship.removeFromParent();
      this.ship = null;
    }
    void targets;
    if (!quiet) this.refresh(true);
  }
}
