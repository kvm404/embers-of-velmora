import * as THREE from 'three';
import type RAPIER from '@dimforge/rapier3d-compat';
import type { GameContext } from '../core/Game';
import type { System } from '../core/System';
import { Groups, interactionGroups } from '../core/Physics';
import type { Target } from '../core/Targets';
import { ITEMS, type ItemId } from '../gameplay/Items';
import { mulberry32, smoothstep } from '../utils/noise';
import type { Terrain } from './Terrain';
import { LANDMARK_XZ, SPLAT, SPLAT_LAYERS, type IslandGen } from './IslandGen';
import { vegMaterials, type VegMaterials } from './vegetation/Materials';
import { CullTracker, InstanceLayer } from './vegetation/InstanceLayer';
import { BlockerGrid, type BlockerSource } from './props/Blockers';
import { PickupLayer } from './props/Pickups';
import { Landmarks } from './props/Landmarks';
import { driftwoodModel, flintModel, rockShape, shellModel, type RockShape } from './props/Rocks';

/**
 * Rocks, boulders, beach debris, loose pickups and the island's landmarks
 * (shipwreck, ruins, jungle temple, waterfall grotto, lighthouse, Beacon of
 * Velmora); the waterfall and lagoon water belong to world/Water. Publishes quest anchors into `ctx.world.landmarks` during init and
 * exposes `blockers` so Vegetation (registered after this) keeps clear of
 * rocks and buildings.
 *
 * Harvesting: medium boulders are 'stone' targets that need an axe (each hit
 * yields stone, breaking one may give flint); pickups are sensor targets.
 */

interface BoulderRec {
  layer: InstanceLayer;
  i: number;
  hp: number;
  volcanic: boolean;
  collider: RAPIER.Collider | null;
  /** Kept so reset() can put a broken boulder back. */
  desc: RAPIER.ColliderDesc;
  target: Target;
}

const BOULDER_HP = 4;
const EXTENT = 340;
/** Index list from a save slice; anything that is not an array reads as empty. */
const list = (v: unknown): number[] => (Array.isArray(v) ? v : []);

export class Props implements System, BlockerSource {
  readonly name = 'props';
  readonly blockers = new BlockerGrid();
  private ctx!: GameContext;
  private gen!: IslandGen;
  private mats!: VegMaterials;
  private shapes: RockShape[] = [];
  rockLayers: InstanceLayer[] = [];
  shells!: InstanceLayer;
  logs!: InstanceLayer;
  stones!: PickupLayer;
  flint!: PickupLayer;
  driftwood!: PickupLayer;
  readonly boulders: BoulderRec[] = [];
  private layers: InstanceLayer[] = [];
  private readonly cull = new CullTracker();
  private readonly mtx = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly e = new THREE.Euler();
  private readonly p = new THREE.Vector3();
  private readonly s = new THREE.Vector3();
  private readonly c = new THREE.Color();
  private readonly splat = new Float32Array(SPLAT_LAYERS);

  init(ctx: GameContext): void {
    this.ctx = ctx;
    const terrain = ctx.get<Terrain>('terrain');
    if (!terrain) {
      console.warn('[props] terrain system missing; skipping');
      return;
    }
    this.gen = terrain.gen;
    this.mats = vegMaterials();
    const drawDist = Math.min(ctx.quality.treeDrawDistance, 500);

    // Landmarks first: they reserve space and publish anchors.
    const lm = new Landmarks(ctx, this.gen, this.mats, this.blockers).build();
    Object.assign(ctx.world.landmarks, lm.anchors);

    this.shapes = [0, 1, 2].map((v) => rockShape(v));
    this.rockLayers = this.shapes.map((s, v) => {
      const l = new InstanceLayer(`rock-${v}`, 3000, [{ near: s.geometry, material: this.mats.solid }]);
      l.drawDistance = drawDist;
      l.fade = 0.06;
      return l;
    });
    for (const r of lm.rocks) {
      this.addRock(r.variant, r.x, r.y, r.z, r.yaw, r.scale, r.tint, 0, false, false);
    }
    this.shells = new InstanceLayer('shell', 900, [{ near: shellModel().build(), material: this.mats.solid, castShadow: false }]);
    this.shells.drawDistance = 55;
    this.logs = new InstanceLayer('driftwood-log', 120, [{ near: driftwoodModel(12, 4.2, 0.22).build(), material: this.mats.solid }]);
    this.logs.drawDistance = Math.min(drawDist, 250);

    const R = 0.35;
    this.stones = new PickupLayer(ctx, { kind: 'stone', label: 'Stone', item: 'stone', count: 1, material: 'stone', radius: R, lift: 0.1 },
      rockShape(0, 1).geometry, this.mats.solid, 800);
    this.flint = new PickupLayer(ctx, { kind: 'flint', label: 'Flint', item: 'flint', count: 1, material: 'stone', radius: R, lift: 0.08 },
      flintModel().build(), this.mats.solid, 400);
    this.driftwood = new PickupLayer(ctx, { kind: 'driftwood', label: 'Driftwood', item: 'wood', count: 2, material: 'wood', radius: 0.5, lift: 0.12 },
      driftwoodModel(31, 1.3, 0.06).build(), this.mats.solid, 300);

    this.scatterRocks();
    this.scatterBeach();
    this.scatterPickups();

    for (const l of [...this.rockLayers, this.shells, this.logs]) l.build(ctx.scene, this.mats);
    for (const p of [this.stones, this.flint, this.driftwood]) p.build(this.mats);
    this.layers = [...this.rockLayers, this.shells, this.logs, this.stones.layer, this.flint.layer, this.driftwood.layer];
  }

  // ───────────────────────────── rocks ─────────────────────────────

  private groundMin(x: number, z: number, r: number): number {
    const g = this.gen;
    return Math.min(g.heightAt(x, z), g.heightAt(x + r, z), g.heightAt(x - r, z), g.heightAt(x, z + r), g.heightAt(x, z - r));
  }

  private addRock(
    variant: number, x: number, y: number, z: number, yaw: number, scale: number, tint: THREE.Color,
    tilt: number, harvest: boolean, volcanic: boolean,
  ): void {
    const layer = this.rockLayers[variant];
    this.e.set(tilt, yaw, tilt * 0.6);
    this.q.setFromEuler(this.e);
    this.p.set(x, y, z);
    this.s.setScalar(scale);
    this.mtx.compose(this.p, this.q, this.s);
    const i = layer.add(this.mtx, tint, scale * 1.3);
    if (i < 0) return;
    this.blockers.add(x, z, scale * 0.95);
    if (scale < 0.45) return;
    const { physics } = this.ctx;
    const hull = this.shapes[variant].hull;
    const pts = new Float32Array(hull.length);
    for (let k = 0; k < hull.length; k += 3) {
      this.p.set(hull[k], hull[k + 1], hull[k + 2]).applyMatrix4(this.mtx);
      pts[k] = this.p.x; pts[k + 1] = this.p.y; pts[k + 2] = this.p.z;
    }
    const desc = physics.R.ColliderDesc.convexHull(pts);
    if (!desc) return;
    desc.setCollisionGroups(interactionGroups(Groups.STATIC, 0xffff));
    const collider = physics.world.createCollider(desc);
    if (!harvest) return;
    const rec: BoulderRec = { layer, i, hp: BOULDER_HP, volcanic, collider, desc, target: null as unknown as Target };
    rec.target = {
      kind: 'boulder', label: 'Boulder', material: 'stone',
      position: { x, y: y + scale * 0.5, z },
      requires: 'stone_axe',
      health: () => rec.hp / BOULDER_HP,
      hit: (_d, tool, point) => this.hitBoulder(rec, tool, point),
    };
    this.ctx.targets.register(collider, rec.target);
    this.boulders.push(rec);
  }

  private scatterRocks(): void {
    const gen = this.gen;
    const w = this.splat;
    const rand = mulberry32(0xb01d);
    const cell = 6;
    const n = Math.ceil((EXTENT * 2) / cell);
    const grey = new THREE.Color('#a39d93'), sand = new THREE.Color('#b8aa92'), basalt = new THREE.Color('#57504c');
    const moss = new THREE.Color('#8f9280'), tint = new THREE.Color();
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const r1 = rand(), r2 = rand(), r3 = rand(), r4 = rand(), r5 = rand(), r6 = rand();
        const x = -EXTENT + (i + 0.5) * cell + (r4 - 0.5) * cell * 0.8;
        const z = -EXTENT + (j + 0.5) * cell + (r5 - 0.5) * cell * 0.8;
        const h = gen.heightAt(x, z);
        if (h < -7) continue;
        if (gen.clearingAt(x, z) > 0.15) continue;
        let p = 0, smin = 0.7, smax = 1.8, variant = Math.floor(r6 * 3), volcanic = false;
        tint.copy(grey);
        if (h < 2.4) {
          // shoreline boulders and a few sea stacks off the beaches
          const seaStack = h < -1.5;
          p = seaStack ? 0.012 : 0.05;
          smin = seaStack ? 3.5 : 0.7;
          smax = seaStack ? 7 : 2.6;
          tint.copy(sand).lerp(grey, 0.5);
        } else {
          gen.splatAt(x, z, w);
          if (w[SPLAT.PATH] > 0.3) continue;
          const rock = w[SPLAT.ROCK], vol = w[SPLAT.VOLCANIC], jung = w[SPLAT.JUNGLE];
          p = 0.3 * smoothstep(0.3, 0.7, rock) + 0.1 * vol + 0.035 * jung + 0.015 * w[SPLAT.GRASS];
          if (rock > 0.5) { smin = 1.4; smax = 4.5; variant = r6 < 0.6 ? 2 : 0; }
          if (vol > 0.5) {
            smin = 0.6; smax = 2.6; volcanic = true;
            tint.copy(basalt);
            if (Math.hypot(x - LANDMARK_XZ.volcano.x, z - LANDMARK_XZ.volcano.z) < 27) continue; // keep the crater rim walkable
          } else if (jung > 0.5) tint.copy(moss);
        }
        if (r1 >= p) continue;
        const scale = smin + (smax - smin) * Math.pow(r2, 1.8);
        if (this.blockers.hit(x, z, scale * 0.8)) continue;
        const y = this.groundMin(x, z, scale * 0.7) + scale * 0.12;
        tint.multiplyScalar(0.88 + r3 * 0.24);
        const harvest = scale >= 0.7 && scale <= 1.3 && h > 0.4 && variant !== 1;
        this.addRock(variant, x, y, z, r3 * Math.PI * 2, scale, tint, (r5 - 0.5) * 0.4, harvest, volcanic);
      }
    }
  }

  // ───────────────────────────── beach debris ─────────────────────────────

  private scatterBeach(): void {
    const gen = this.gen;
    const rand = mulberry32(0x5e11);
    const colours = ['#f1e7d6', '#f0cdb8', '#e9b38a', '#d9c2a0', '#f5efe6'];
    for (let k = 0; k < 20000 && !this.shells.full; k++) {
      const x = (rand() - 0.5) * 2 * EXTENT, z = (rand() - 0.5) * 2 * EXTENT;
      const h = gen.heightAt(x, z);
      if (h < 0.3 || h > 2.4) continue;
      if (this.blockers.hit(x, z, 0.3)) continue;
      this.e.set(0, rand() * 6.28, 0);
      this.q.setFromEuler(this.e);
      this.mtx.compose(this.p.set(x, h, z), this.q, this.s.setScalar(0.8 + rand() * 0.9));
      this.c.set(colours[Math.floor(rand() * colours.length)]);
      this.shells.add(this.mtx, this.c, 0.1);
    }
    // Big driftwood logs washed up along the high-tide line.
    const grey = new THREE.Color('#ffffff');
    for (let k = 0; k < 6000 && this.logs.count < 40; k++) {
      const x = (rand() - 0.5) * 2 * EXTENT, z = (rand() - 0.5) * 2 * EXTENT;
      const h = gen.heightAt(x, z);
      if (h < 0.7 || h > 2.2 || gen.clearingAt(x, z) > 0.2) continue;
      const s = 0.7 + rand() * 0.7;
      if (this.blockers.hit(x, z, 2.2 * s)) continue;
      const yaw = rand() * Math.PI * 2;
      this.e.set(0, yaw, (rand() - 0.5) * 0.1);
      this.q.setFromEuler(this.e);
      this.mtx.compose(this.p.set(x, h - 0.12 * s, z), this.q, this.s.setScalar(s));
      if (this.logs.add(this.mtx, grey.setScalar(0.9 + rand() * 0.2), 2.2 * s) < 0) break;
      this.blockers.add(x, z, 2 * s);
      const { physics } = this.ctx;
      const half = 2.1 * s, r = 0.22 * s;
      physics.world.createCollider(physics.R.ColliderDesc.capsule(Math.max(0.1, half - r), r)
        .setTranslation(x, h + r * 0.6, z)
        .setRotation(this.q.setFromEuler(this.e.set(0, yaw, Math.PI / 2)))
        .setCollisionGroups(interactionGroups(Groups.STATIC, 0xffff)));
    }
  }

  // ───────────────────────────── pickups ─────────────────────────────

  private scatterPickups(): void {
    const gen = this.gen;
    const w = this.splat;
    const rand = mulberry32(0x9e11);
    const stoneTint = new THREE.Color('#a8a298');
    // Stones: beaches, rocky ground, trail sides.
    for (let k = 0; k < 40000 && this.stones.layer.count < 520; k++) {
      const x = (rand() - 0.5) * 2 * EXTENT, z = (rand() - 0.5) * 2 * EXTENT;
      const h = gen.heightAt(x, z);
      if (h < 0.5 || h > 95) continue;
      gen.splatAt(x, z, w);
      const p = 0.35 * w[SPLAT.SAND] + 0.5 * w[SPLAT.ROCK] + 0.12 * w[SPLAT.GRASS] + 0.08 * w[SPLAT.JUNGLE] + 0.25 * w[SPLAT.PATH] * (gen.clearingAt(x, z) < 0.9 ? 1 : 0);
      if (rand() > p * 0.25) continue;
      if (gen.slopeAt(x, z) > 35 || this.blockers.hit(x, z, 0.3)) continue;
      this.stones.add(x, h + 0.02, z, rand() * 6.28, 0.16 + rand() * 0.07, this.c.copy(stoneTint).multiplyScalar(0.85 + rand() * 0.3), (rand() - 0.5) * 0.5);
    }
    // A handful near the spawn beach so the first axe is quick to make.
    const sp = this.ctx.world.landmarks.spawn;
    for (let k = 0, placed = 0; k < 400 && placed < 7; k++) {
      const a = rand() * Math.PI * 2, r = 16 + rand() * 22;
      const x = sp.x + Math.cos(a) * r, z = sp.z + Math.sin(a) * r;
      const h = gen.heightAt(x, z);
      if (h < 0.8 || this.blockers.hit(x, z, 0.3)) continue;
      this.stones.add(x, h + 0.02, z, rand() * 6.28, 0.2, stoneTint, 0.2);
      placed++;
    }
    // Flint: on the volcano's ash slopes, a little on rocky ground.
    for (let k = 0; k < 40000 && this.flint.layer.count < 170; k++) {
      const x = (rand() - 0.5) * 2 * EXTENT, z = (rand() - 0.5) * 2 * EXTENT;
      const h = gen.heightAt(x, z);
      if (h < 1) continue;
      gen.splatAt(x, z, w);
      const p = 0.6 * w[SPLAT.VOLCANIC] + 0.05 * w[SPLAT.ROCK];
      if (rand() > p * 0.3) continue;
      if (gen.slopeAt(x, z) > 38 || this.blockers.hit(x, z, 0.3)) continue;
      if (Math.hypot(x - LANDMARK_XZ.volcano.x, z - LANDMARK_XZ.volcano.z) < 12) continue; // not in the lava
      this.flint.add(x, h + 0.01, z, rand() * 6.28, 0.9 + rand() * 0.5, undefined, (rand() - 0.5) * 0.4);
    }
    // Driftwood pieces on the sand.
    for (let k = 0; k < 20000 && this.driftwood.layer.count < 110; k++) {
      const x = (rand() - 0.5) * 2 * EXTENT, z = (rand() - 0.5) * 2 * EXTENT;
      const h = gen.heightAt(x, z);
      if (h < 0.5 || h > 2.6 || this.blockers.hit(x, z, 0.8)) continue;
      this.driftwood.add(x, h, z, rand() * 6.28, 0.9 + rand() * 0.3, undefined, (rand() - 0.5) * 0.15);
    }
  }

  // ───────────────────────────── harvesting ─────────────────────────────

  private hitBoulder(rec: BoulderRec, tool: ItemId | null, point: { x: number; y: number; z: number }): void {
    if (rec.hp <= 0) return;
    const pl = this.ctx.state.player.position;
    rec.layer.shake(rec.i, rec.target.position.x - pl.x, rec.target.position.z - pl.z, 0.2);
    this.ctx.events.emit('harvest:hit', { kind: 'boulder', position: point, material: 'stone' });
    // Only the required tool breaks stone; anything else just knocks on it.
    const req = rec.target.requires;
    const mine = tool && (!req || tool === req) ? ITEMS[tool].tool?.mine ?? 0 : 0;
    if (mine <= 0) return;
    rec.hp -= mine;
    this.ctx.events.emit('inventory:add', { item: 'stone', count: 1 });
    if (rec.hp <= 0) {
      this.breakBoulder(rec);
      this.ctx.events.emit('harvest:done', { kind: 'boulder', position: rec.target.position });
      this.ctx.events.emit('inventory:add', { item: 'stone', count: 1 });
      if (Math.random() < (rec.volcanic ? 0.6 : 0.3)) this.ctx.events.emit('inventory:add', { item: 'flint', count: 1 });
    }
  }

  private breakBoulder(rec: BoulderRec): void {
    rec.hp = 0;
    rec.layer.alive[rec.i] = 0;
    rec.layer.markDirty();
    if (rec.collider) {
      this.ctx.targets.unregister(rec.collider);
      this.ctx.physics.world.removeCollider(rec.collider, false);
      rec.collider = null;
    }
  }

  // ───────────────────────────── frame / saves ─────────────────────────────

  update(dt: number): void {
    if (!this.mats) return;
    // Vegetation normally advances the shared wind/time uniforms.
    if (!this.ctx.get('vegetation')) this.mats.update(dt, this.ctx.state.weather.wind, this.ctx.state.weather.wetness);
    const moved = this.cull.update(this.ctx.camera);
    for (const l of this.layers) if (l.tick(dt) || moved) l.refresh(this.cull.view);
  }

  save(): unknown {
    return {
      boulders: this.boulders.flatMap((b, k) => (b.hp <= 0 ? [k] : [])),
      stones: [...this.stones.collected],
      flint: [...this.flint.collected],
      driftwood: [...this.driftwood.collected],
    };
  }

  /** Restore every boulder and pickup harvested this run (new game / before loading a save). */
  reset(): void {
    if (!this.mats) return;
    const { physics, targets } = this.ctx;
    for (const b of this.boulders) {
      b.hp = BOULDER_HP;
      if (b.collider) continue;
      b.collider = physics.world.createCollider(b.desc);
      targets.register(b.collider, b.target);
      b.layer.alive[b.i] = 1;
      b.layer.markDirty();
    }
    for (const p of [this.stones, this.flint, this.driftwood]) p.reset();
  }

  load(data: unknown): void {
    const d = data as Partial<Record<'boulders' | 'stones' | 'flint' | 'driftwood', number[]>>;
    if (!this.mats || !d) return;
    for (const k of list(d.boulders)) { const b = this.boulders[k]; if (b && b.hp > 0) this.breakBoulder(b); }
    for (const k of list(d.stones)) this.stones.collect(k, true);
    for (const k of list(d.flint)) this.flint.collect(k, true);
    for (const k of list(d.driftwood)) this.driftwood.collect(k, true);
  }

  stats(): Record<string, number> {
    const out: Record<string, number> = { boulders: this.boulders.length };
    for (const l of this.layers) out[l.name] = l.count;
    return out;
  }
}
