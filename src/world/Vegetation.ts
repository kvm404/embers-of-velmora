import * as THREE from 'three';
import type RAPIER from '@dimforge/rapier3d-compat';
import type { GameContext } from '../core/Game';
import type { System } from '../core/System';
import { Groups, interactionGroups } from '../core/Physics';
import type { Target } from '../core/Targets';
import { ITEMS, type ItemId } from '../gameplay/Items';
import { mulberry32, smoothstep } from '../utils/noise';
import type { Terrain } from './Terrain';
import { LANDMARK_XZ, LAGOON_RADIUS, LAGOON_WATER_LEVEL, SPLAT, SPLAT_LAYERS, type IslandGen } from './IslandGen';
import { vegMaterials, type VegMaterials } from './vegetation/Materials';
import { CullTracker, InstanceLayer } from './vegetation/InstanceLayer';
import * as Models from './vegetation/Models';
import { GrassField } from './vegetation/GrassField';
import { FallingTrees } from './vegetation/FallingTrees';
import { LeafFx } from './vegetation/LeafFx';
import { PickupLayer } from './props/Pickups';
import { BlockerGrid, type BlockerSource } from './props/Blockers';

/**
 * Island flora: palms, jungle broadleaf trees, ferns, bushes (some with
 * berries), tall grass clumps, wildflowers, the GPU grass field, fallen
 * coconuts and sticks.
 *
 * Everything is instanced (see InstanceLayer) and scattered deterministically
 * from the terrain's ground-cover model, so plants follow the painted ground:
 * palms along beaches and lowlands, a dense jungle between the beach and the
 * volcano with glades, clear trails and landmark pads, nothing in water, on
 * pads or at the spawn beach.
 *
 * Harvesting goes through ctx.targets: trees are chopped with an axe (shake,
 * falling leaves, 'harvest:hit', then a toppling fall, 'harvest:done' and
 * 'inventory:add'); bushes, berries and tall grass are gathered with E.
 */

type TreeKind = 'palm' | 'jungle';

interface Species {
  kind: TreeKind;
  label: string;
  hp: number;
  model: Models.PlantModel;
  farModel: Models.PlantModel;
  layer: InstanceLayer;
  near: { solid: THREE.BufferGeometry; leaves: THREE.BufferGeometry };
}

interface TreeRec {
  sp: number;
  i: number;
  hp: number;
  collider: RAPIER.Collider | null;
  /** Kept so reset() can stand a felled tree back up. */
  desc: RAPIER.ColliderDesc;
  target: Target;
}

interface PlantRec {
  i: number;
  berry: number; // index in the berry layer, -1 for plain bushes
  collider: RAPIER.Collider | null;
  target: Target;
  stripped: boolean;
}

interface Placement { sp: number; x: number; y: number; z: number; yaw: number; s: number }

const EXTENT = 340;
/** Index list from a save slice; anything that is not an array reads as empty. */
const list = (v: unknown): number[] => (Array.isArray(v) ? v : []);
const TREE_CELL = 5;
const PLANT_CELL = 2;

const DROPS: Record<TreeKind, Array<{ item: ItemId; count: number; chance?: number }>> = {
  palm: [{ item: 'wood', count: 3 }, { item: 'palm_leaf', count: 2 }, { item: 'coconut', count: 1, chance: 0.5 }],
  jungle: [{ item: 'wood', count: 4 }],
};

export class Vegetation implements System {
  readonly name = 'vegetation';
  private ctx!: GameContext;
  private mats!: VegMaterials;
  private gen!: IslandGen;
  readonly species: Species[] = [];
  readonly trees: TreeRec[] = [];
  readonly bushes: PlantRec[] = [];
  readonly clumps: PlantRec[] = [];
  layers: InstanceLayer[] = [];
  fern!: InstanceLayer;
  bush!: InstanceLayer;
  berries!: InstanceLayer;
  clump!: InstanceLayer;
  flower!: InstanceLayer;
  coconuts!: PickupLayer;
  sticks!: PickupLayer;
  grass: GrassField | null = null;
  private falling!: FallingTrees;
  private leaves!: LeafFx;
  private readonly felled = new Set<number>();
  /** Bush matrices as scattered (stripBush shrinks them; reset() restores). */
  private bushMatrices!: Float32Array;
  private readonly cull = new CullTracker();
  private readonly mtx = new THREE.Matrix4();
  private readonly v3 = new THREE.Vector3();
  private readonly splat = new Float32Array(SPLAT_LAYERS);

  init(ctx: GameContext): void {
    this.ctx = ctx;
    const terrain = ctx.get<Terrain>('terrain');
    if (!terrain) {
      console.warn('[vegetation] terrain system missing; skipping');
      return;
    }
    this.gen = terrain.gen;
    this.mats = vegMaterials();
    const blockers = ctx.get<System & BlockerSource>('props')?.blockers ?? new BlockerGrid();

    this.buildSpecies();
    const smallDist = Math.min(170, 55 + ctx.quality.treeDrawDistance * 0.16);
    this.fern = new InstanceLayer('fern', 20000, [{ near: Models.fernModel(3).build(), material: this.mats.foliage, castShadow: false }]);
    this.bush = new InstanceLayer('bush', 6000, [{ near: Models.bushModel(4).build(), material: this.mats.foliage }]);
    this.berries = new InstanceLayer('berries', 2000, [{ near: Models.berryModel(4).build(), material: this.mats.solid, castShadow: false }]);
    this.clump = new InstanceLayer('grass-clump', 12000, [{ near: Models.grassClumpModel(5).build(), material: this.mats.solidDouble, castShadow: false }]);
    this.flower = new InstanceLayer('flower', 8000, [{ near: Models.flowerModel(6).build(), material: this.mats.solidDouble, castShadow: false }]);
    for (const l of [this.bush, this.clump]) l.drawDistance = smallDist;
    this.fern.drawDistance = smallDist * 0.7;
    this.flower.drawDistance = Math.min(smallDist, 90);
    this.berries.drawDistance = Math.min(smallDist, 80);

    this.coconuts = new PickupLayer(ctx, {
      kind: 'coconut', label: 'Coconut', item: 'coconut', count: 1, material: 'plant', radius: 0.3, lift: 0.14,
    }, Models.coconutModel().build(), this.mats.solid, 1500);
    this.sticks = new PickupLayer(ctx, {
      kind: 'stick', label: 'Stick', item: 'wood', count: 1, material: 'wood', radius: 0.4, lift: 0.1,
    }, Models.stickModel(8).build(), this.mats.solid, 1500);

    this.scatter(blockers);

    for (const sp of this.species) sp.layer.build(ctx.scene, this.mats);
    for (const l of [this.fern, this.bush, this.berries, this.clump, this.flower]) l.build(ctx.scene, this.mats);
    this.bushMatrices = this.bush.matrices.slice();
    this.coconuts.build(this.mats);
    this.sticks.build(this.mats);
    this.layers = [...this.species.map((s) => s.layer), this.fern, this.bush, this.berries, this.clump, this.flower, this.coconuts.layer, this.sticks.layer];

    if (ctx.quality.grassDensity > 0) {
      this.grass = new GrassField(ctx.scene, ctx.quality, this.mats, terrain.heightTexture, terrain.splat.a);
    }
    this.falling = new FallingTrees(ctx.scene, this.mats);
    this.leaves = new LeafFx(ctx.scene, this.mats, (x, z) => this.gen.heightAt(x, z));
  }

  // ───────────────────────────── species ─────────────────────────────

  private buildSpecies(): void {
    const defs: Array<{ kind: TreeKind; label: string; hp: number; make: (lod: 0 | 1) => Models.PlantModel; cap: number }> = [
      { kind: 'palm', label: 'Palm Tree', hp: 12, make: (lod) => Models.palmModel(11, 0.1, lod), cap: 1400 },
      { kind: 'palm', label: 'Palm Tree', hp: 12, make: (lod) => Models.palmModel(23, 0.26, lod), cap: 1400 },
      { kind: 'jungle', label: 'Jungle Tree', hp: 14, make: (lod) => Models.jungleModel(5, false, lod), cap: 4500 },
      { kind: 'jungle', label: 'Kapok Tree', hp: 14, make: (lod) => Models.jungleModel(9, true, lod), cap: 1200 },
    ];
    const lodDist = Math.max(60, Math.min(150, this.ctx.quality.treeDrawDistance * 0.22));
    for (const d of defs) {
      const model = d.make(0);
      const farModel = d.make(1);
      const near = { solid: model.solid.build(), leaves: model.leaves.build() };
      const layer = new InstanceLayer(`${d.kind}-${this.species.length}`, d.cap, [
        { near: near.solid, far: farModel.solid.build(), material: this.mats.solid },
        { near: near.leaves, far: farModel.leaves.build(), material: this.mats.foliage },
      ]);
      layer.drawDistance = this.ctx.quality.treeDrawDistance;
      layer.lodDistance = lodDist;
      layer.fade = 0.08;
      this.species.push({ kind: d.kind, label: d.label, hp: d.hp, model, farModel, layer, near });
    }
  }

  // ───────────────────────────── scatter ─────────────────────────────

  private inLagoon(x: number, z: number, h: number): boolean {
    const d = Math.hypot(x - LANDMARK_XZ.lagoon.x, z - LANDMARK_XZ.lagoon.z);
    return d < LAGOON_RADIUS + 3 && h < LAGOON_WATER_LEVEL + 1.2;
  }

  private scatter(blockers: BlockerGrid): void {
    const gen = this.gen;
    const w = this.splat;
    const rand = mulberry32(0x7a1e);
    const tn = Math.ceil((EXTENT * 2) / TREE_CELL);
    const treeGrid = new Int32Array(tn * tn).fill(-1);
    const placed: Placement[] = [];
    const vol = LANDMARK_XZ.volcano;

    // Trees on a jittered 5 m grid.
    for (let gj = 0; gj < tn; gj++) {
      for (let gi = 0; gi < tn; gi++) {
        const r1 = rand(), r2 = rand(), r3 = rand(), r4 = rand(), r5 = rand();
        const x = -EXTENT + (gi + 0.5) * TREE_CELL + (r4 - 0.5) * 3.4;
        const z = -EXTENT + (gj + 0.5) * TREE_CELL + (r5 - 0.5) * 3.4;
        const h = gen.heightAt(x, z);
        if (h < 1.1 || h > 75) continue;
        if (Math.hypot(x - vol.x, z - vol.z) < 40) continue;
        if (this.inLagoon(x, z, h)) continue;
        if (gen.clearingAt(x, z) > 0.12) continue;
        if (gen.slopeAt(x, z) > 33) continue;
        if (blockers.hit(x, z, 1.5)) continue;
        gen.splatAt(x, z, w);
        if (w[SPLAT.VOLCANIC] + w[SPLAT.ROCK] > 0.5 || w[SPLAT.PATH] > 0.2 || w[SPLAT.WETSAND] > 0.3) continue;
        const j = gen.jungleAt(x, z);
        const glade = smoothstep(0.45, 0.6, gen.detail.noise(x * 0.017 + 40, z * 0.017 - 13));
        const pJungle = smoothstep(0.22, 0.6, j) * 0.82 * (1 - glade * 0.92);
        const beach = smoothstep(1.1, 1.7, h) * smoothstep(12, 4, h);
        const pPalm = (0.2 * beach * (1 - j) + 0.035 * (1 - j) * smoothstep(35, 12, h) + 0.07 * j * smoothstep(22, 8, h)) * (1 - glade * 0.5);
        let sp = -1;
        if (r1 < pJungle) sp = r2 < 0.13 ? 3 : 2;
        else if (r1 < pJungle + pPalm) sp = beach > 0.5 && r2 < 0.65 ? 1 : 0;
        if (sp < 0) continue;
        let yaw = r3 * Math.PI * 2;
        if (sp <= 1) {
          // palms lean out over the downhill side (toward the sea on beaches)
          const n = gen.normalAt(x, z);
          const hl = Math.hypot(n[0], n[2]);
          if (hl > 0.03) yaw = Math.atan2(-n[2] / hl, n[0] / hl) + (r3 - 0.5) * 1.2;
        }
        const s = sp <= 1 ? 0.8 + r2 * 0.45 : sp === 3 ? 0.85 + r3 * 0.35 : 0.72 + r3 * 0.6;
        treeGrid[gj * tn + gi] = placed.length;
        placed.push({ sp, x, y: h, z, yaw, s });
      }
    }
    for (const p of placed) this.addTree(p);

    const nearTree = (x: number, z: number, pad: number): boolean => {
      const gi = Math.floor((x + EXTENT) / TREE_CELL), gj = Math.floor((z + EXTENT) / TREE_CELL);
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        const i = gi + di, jj = gj + dj;
        if (i < 0 || jj < 0 || i >= tn || jj >= tn) continue;
        const k = treeGrid[jj * tn + i];
        if (k < 0) continue;
        const t = placed[k];
        const r = (t.sp >= 2 ? 1.3 : 0.6) * t.s + pad;
        if ((t.x - x) ** 2 + (t.z - z) ** 2 < r * r) return true;
      }
      return false;
    };

    // Understory and meadow plants on a jittered 2 m grid.
    const pn = Math.ceil((EXTENT * 2) / PLANT_CELL);
    const c = new THREE.Color();
    for (let gj = 0; gj < pn; gj++) {
      for (let gi = 0; gi < pn; gi++) {
        const r1 = rand(), r2 = rand(), r3 = rand(), r4 = rand(), r5 = rand();
        const x = -EXTENT + (gi + 0.5) * PLANT_CELL + (r4 - 0.5) * 1.8;
        const z = -EXTENT + (gj + 0.5) * PLANT_CELL + (r5 - 0.5) * 1.8;
        const h = gen.heightAt(x, z);
        if (h < 1.4 || h > 80) continue;
        if (this.inLagoon(x, z, h)) continue;
        const clear = gen.clearingAt(x, z);
        if (clear > 0.3) continue;
        if (gen.slopeAt(x, z) > 36) continue;
        gen.splatAt(x, z, w);
        const grassW = w[SPLAT.GRASS], jungW = w[SPLAT.JUNGLE], sandW = w[SPLAT.SAND];
        if (grassW + jungW + sandW * 0.3 < 0.25) continue;
        if (blockers.hit(x, z, 0.6)) continue;
        if (nearTree(x, z, 0.5)) continue;
        const meadow = gen.detail.noise(x * 0.03 - 7, z * 0.03 + 19) * 0.5 + 0.5;
        const pFern = 0.4 * jungW + 0.04 * grassW * gen.jungleAt(x, z);
        const pBush = 0.075 * jungW + 0.022 * grassW;
        const pClump = 0.11 * grassW * smoothstep(0.35, 0.75, meadow) + 0.03 * sandW * smoothstep(2.6, 3.6, h) + 0.02 * jungW;
        const pFlower = 0.07 * grassW * smoothstep(0.55, 0.85, 1 - meadow) + 0.012 * jungW;
        const yaw = r3 * Math.PI * 2;
        this.mtx.makeRotationY(yaw);
        let t = r1;
        if (t < pFern) {
          const s = 0.75 + r2 * 0.7;
          this.mtx.scale(this.v3.setScalar(s)).setPosition(x, h - 0.05, z);
          c.setRGB(0.85 + r2 * 0.3, 0.9 + r3 * 0.2, 0.8 + r2 * 0.2);
          this.fern.add(this.mtx, c, 1.2 * s);
          continue;
        }
        t -= pFern;
        if (t < pBush) {
          const s = 0.7 + r2 * 0.6;
          this.mtx.scale(this.v3.set(s, s * (0.8 + r3 * 0.4), s)).setPosition(x, h - 0.08, z);
          c.setRGB(0.85 + r2 * 0.3, 0.9 + r3 * 0.25, 0.8 + r3 * 0.2);
          const i = this.bush.add(this.mtx, c, Models.BUSH_RADIUS * s);
          if (i < 0) continue;
          let berry = -1;
          if (r2 * 7 % 1 < 0.3) {
            c.setRGB(1, 1, 1);
            if (r3 < 0.3) c.setRGB(0.45, 0.2, 1.0); // blueberry-ish
            berry = this.berries.add(this.mtx, c, Models.BUSH_RADIUS * s);
          }
          this.bushes.push({ i, berry, collider: null, target: null as unknown as Target, stripped: false });
          continue;
        }
        t -= pBush;
        if (t < pClump) {
          const s = 0.75 + r2 * 0.6;
          this.mtx.scale(this.v3.setScalar(s)).setPosition(x, h - 0.03, z);
          c.setRGB(0.9 + r2 * 0.2, 0.9 + r3 * 0.2, 0.85 + r2 * 0.15);
          const i = this.clump.add(this.mtx, c, 0.6 * s);
          if (i >= 0) this.clumps.push({ i, berry: -1, collider: null, target: null as unknown as Target, stripped: false });
          continue;
        }
        t -= pClump;
        if (t < pFlower) {
          const s = 0.8 + r2 * 0.5;
          this.mtx.scale(this.v3.setScalar(s)).setPosition(x, h - 0.02, z);
          const palette = [[1, 0.95, 0.9], [1, 0.85, 0.2], [0.95, 0.25, 0.3], [1, 0.5, 0.75], [0.65, 0.4, 1], [1, 0.55, 0.15]];
          const p = palette[Math.floor(r3 * 37) % palette.length];
          c.setRGB(p[0], p[1], p[2]);
          this.flower.add(this.mtx, c, 0.4 * s);
        }
      }
    }

    // Fallen coconuts under palms, sticks under jungle trees.
    const prand = mulberry32(0x5eed);
    for (const t of placed) {
      const r = prand(), r2 = prand(), r3 = prand();
      if (t.sp <= 1 && r < 0.35) {
        const lean = (t.sp === 1 ? 0.26 : 0.1) * 9 * t.s;
        const n = 1 + (r2 < 0.3 ? 1 : 0);
        for (let k = 0; k < n; k++) {
          const a = prand() * Math.PI * 2;
          const x = t.x + Math.cos(t.yaw) * lean + Math.cos(a) * (0.6 + prand() * 1.4);
          const z = t.z - Math.sin(t.yaw) * lean + Math.sin(a) * (0.6 + prand() * 1.4);
          const h = gen.heightAt(x, z);
          if (h < 0.6 || gen.clearingAt(x, z) > 0.5) continue;
          this.coconuts.add(x, h - 0.03, z, a, 0.9 + r3 * 0.25, undefined, (r3 - 0.5) * 0.6);
        }
      } else if (t.sp >= 2 && r < 0.3) {
        const a = r2 * Math.PI * 2;
        const x = t.x + Math.cos(a) * (2 + r3 * 2.5);
        const z = t.z + Math.sin(a) * (2 + r3 * 2.5);
        const h = gen.heightAt(x, z);
        if (h < 1 || gen.slopeAt(x, z) > 30 || gen.clearingAt(x, z) > 0.4) continue;
        this.sticks.add(x, h + 0.01, z, prand() * 6.28, 0.9 + r3 * 0.3);
      }
    }
    // A few sticks along the lowland edges too, so the first axe is reachable from the beach.
    for (let k = 0; k < 260; k++) {
      const x = (prand() - 0.5) * 2 * EXTENT, z = (prand() - 0.5) * 2 * EXTENT;
      const h = gen.heightAt(x, z);
      if (h < 2.2 || h > 30 || gen.clearingAt(x, z) > 0.3 || gen.slopeAt(x, z) > 25) continue;
      if (blockers.hit(x, z, 0.5) || nearTree(x, z, 0.2)) continue;
      this.sticks.add(x, h + 0.01, z, prand() * 6.28, 0.9 + prand() * 0.3);
    }

    // And a few within sight of the spawn beach.
    const sp = this.ctx.world.landmarks.spawn;
    for (let k = 0, n = 0; k < 400 && n < 6; k++) {
      const a = prand() * Math.PI * 2, r = 18 + prand() * 24;
      const x = sp.x + Math.cos(a) * r, z = sp.z + Math.sin(a) * r;
      const h = gen.heightAt(x, z);
      if (h < 1.6 || gen.slopeAt(x, z) > 25 || blockers.hit(x, z, 0.5)) continue;
      this.sticks.add(x, h + 0.01, z, prand() * 6.28, 1);
      n++;
    }

    this.buildPlantColliders();
  }

  private addTree(p: Placement): void {
    const sp = this.species[p.sp];
    this.mtx.makeRotationY(p.yaw).scale(this.v3.setScalar(p.s)).setPosition(p.x, p.y - 0.15, p.z);
    const tint = new THREE.Color();
    const r = Math.sin(p.x * 12.9898 + p.z * 78.233) * 43758.5453 % 1;
    const t = Math.abs(r);
    if (sp.kind === 'palm') tint.setRGB(0.92 + t * 0.16, 0.95 + t * 0.1, 0.85 + (1 - t) * 0.15);
    else tint.setRGB(0.85 + t * 0.25, 0.9 + (1 - t) * 0.15, 0.85 + t * 0.12);
    const i = sp.layer.add(this.mtx, tint, (sp.kind === 'palm' ? 4.5 : 7) * p.s);
    if (i < 0) return;
    // Trunk collider: a capsule along the lower trunk.
    const m = sp.model;
    const a = this.v3.copy(m.collA).applyMatrix4(this.mtx);
    const ax = a.x, ay = a.y, az = a.z;
    const b = this.v3.copy(m.collB).applyMatrix4(this.mtx);
    const dx = b.x - ax, dy = b.y - ay, dz = b.z - az;
    const len = Math.hypot(dx, dy, dz);
    const rad = m.collR * p.s;
    const R = this.ctx.physics.R;
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(dx / len, dy / len, dz / len));
    const desc = R.ColliderDesc.capsule(Math.max(0.1, len / 2 - rad), rad)
      .setTranslation(ax + dx / 2, ay + dy / 2, az + dz / 2)
      .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
      .setCollisionGroups(interactionGroups(Groups.STATIC, 0xffff));
    const collider = this.ctx.physics.world.createCollider(desc);
    const rec: TreeRec = { sp: p.sp, i, hp: sp.hp, collider, desc, target: null as unknown as Target };
    rec.target = {
      kind: sp.kind, label: sp.label, material: 'wood',
      position: { x: p.x, y: p.y + 1.2, z: p.z },
      requires: 'stone_axe',
      health: () => rec.hp / sp.hp,
      hit: (_damage, tool, point) => this.hitTree(rec, tool, point),
    };
    this.ctx.targets.register(collider, rec.target);
    this.trees.push(rec);
  }

  private buildPlantColliders(): void {
    const { physics, targets } = this.ctx;
    const R = physics.R;
    const sensor = (x: number, y: number, z: number, r: number) => physics.world.createCollider(
      R.ColliderDesc.ball(r).setTranslation(x, y, z).setSensor(true)
        .setCollisionGroups(interactionGroups(Groups.TRIGGER, Groups.PLAYER)),
    );
    for (const b of this.bushes) {
      const L = this.bush;
      const s = L.radius[b.i] / Models.BUSH_RADIUS;
      const pos = { x: L.px[b.i], y: L.py[b.i] + 0.5 * s, z: L.pz[b.i] };
      b.collider = sensor(pos.x, pos.y, pos.z, 0.75 * s);
      b.target = { kind: 'bush', label: 'Bush', material: 'plant', position: pos };
      this.freshBushTarget(b);
      targets.register(b.collider, b.target);
    }
    for (const g of this.clumps) {
      const L = this.clump;
      const pos = { x: L.px[g.i], y: L.py[g.i] + 0.35, z: L.pz[g.i] };
      g.collider = sensor(pos.x, pos.y, pos.z, 0.42);
      g.target = {
        kind: 'tall_grass', label: 'Tall Grass', material: 'plant', position: pos,
        interactLabel: 'Gather fiber',
        interact: () => this.gatherClump(g),
        hit: () => this.gatherClump(g),
      };
      targets.register(g.collider, g.target);
    }
  }

  /** Prompt and actions of an untouched bush (with berries if it has any). */
  private freshBushTarget(b: PlantRec): void {
    const berry = b.berry >= 0;
    Object.assign(b.target, {
      kind: berry ? 'berry_bush' : 'bush', label: berry ? 'Berry Bush' : 'Bush',
      interactLabel: berry ? 'Pick berries' : 'Gather fiber',
      interact: () => this.gatherBush(b),
      hit: () => this.gatherBush(b, true),
    });
  }

  // ───────────────────────────── harvesting ─────────────────────────────

  private hitTree(rec: TreeRec, tool: ItemId | null, point: { x: number; y: number; z: number }): void {
    if (rec.hp <= 0) return;
    const sp = this.species[rec.sp];
    const L = sp.layer;
    const p = this.ctx.state.player.position;
    const dx = L.px[rec.i] - p.x, dz = L.pz[rec.i] - p.z;
    L.shake(rec.i, dx, dz);
    this.emitCrownLeaves(sp, rec.i, 7);
    this.ctx.events.emit('harvest:hit', { kind: sp.kind, position: point, material: 'wood' });
    // Only the required tool fells a tree; anything else just shakes it.
    const req = rec.target.requires;
    const chop = tool && (!req || tool === req) ? ITEMS[tool].tool?.chop ?? 0 : 0;
    if (chop <= 0) return;
    rec.hp -= chop;
    if (rec.hp <= 0) this.fell(rec, dx, dz, false);
  }

  private emitCrownLeaves(sp: Species, i: number, n: number): void {
    sp.layer.getMatrix(i, this.mtx);
    const c = this.v3.copy(sp.model.crown).applyMatrix4(this.mtx);
    const s = sp.layer.radius[i] / (sp.kind === 'palm' ? 4.5 : 7);
    this.leaves.emit(c.x, c.y, c.z, (sp.kind === 'palm' ? 2.5 : 4) * s, n, sp.kind === 'palm' ? 1 : 0);
  }

  private fell(rec: TreeRec, dx: number, dz: number, silent: boolean): void {
    const sp = this.species[rec.sp];
    const L = sp.layer;
    rec.hp = 0;
    L.alive[rec.i] = 0;
    L.markDirty();
    if (rec.collider) {
      this.ctx.targets.unregister(rec.collider);
      this.ctx.physics.world.removeCollider(rec.collider, false);
      rec.collider = null;
    }
    this.felled.add(this.trees.indexOf(rec));
    if (silent) return;
    L.getMatrix(rec.i, this.mtx);
    const x = L.px[rec.i], z = L.pz[rec.i];
    const scale = L.radius[rec.i] / (sp.kind === 'palm' ? 4.5 : 7);
    const length = sp.model.crown.y * scale;
    const l = Math.hypot(dx, dz) || 1;
    const ahead = this.gen.heightAt(x + (dx / l) * length * 0.7, z + (dz / l) * length * 0.7);
    const drop = L.py[rec.i] - ahead;
    this.falling.spawn(
      [{ geo: sp.near.solid, mat: this.mats.solid }, { geo: sp.near.leaves, mat: this.mats.foliage }],
      this.mtx, dx, dz, length, drop,
      () => {
        const tx = x + (dx / l) * length * 0.8, tz = z + (dz / l) * length * 0.8;
        this.leaves.emit(tx, this.gen.heightAt(tx, tz) + 1.5, tz, 3.5 * scale, 26, sp.kind === 'palm' ? 1 : 0);
      },
    );
    const pos = { x, y: L.py[rec.i] + 1, z };
    this.ctx.events.emit('harvest:done', { kind: sp.kind, position: pos });
    for (const d of DROPS[sp.kind]) {
      if (d.chance !== undefined && Math.random() > d.chance) continue;
      this.ctx.events.emit('inventory:add', { item: d.item, count: d.count });
    }
  }

  private gatherBush(b: PlantRec, fromHit = false): void {
    const L = this.bush;
    const pos = b.target.position;
    const p = this.ctx.state.player.position;
    L.shake(b.i, pos.x - p.x, pos.z - p.z, 0.35);
    this.ctx.events.emit('harvest:hit', { kind: b.target.kind, position: pos, material: 'plant' });
    if (b.berry >= 0 && this.berries.alive[b.berry]) {
      if (fromHit) return; // berries are picked by hand (E), not knocked off
      this.berries.alive[b.berry] = 0;
      this.berries.markDirty();
      this.ctx.events.emit('inventory:add', { item: 'berries', count: 3 });
      this.ctx.events.emit('harvest:done', { kind: 'berry_bush', position: pos });
      b.target.label = 'Picked Bush';
      b.target.interactLabel = 'Gather fiber';
      return;
    }
    if (b.stripped) return;
    this.stripBush(b);
    this.ctx.events.emit('inventory:add', { item: 'fiber', count: 2 });
    this.ctx.events.emit('harvest:done', { kind: 'bush', position: pos });
  }

  private stripBush(b: PlantRec): void {
    b.stripped = true;
    b.target.label = 'Stripped Bush';
    b.target.interactLabel = undefined;
    b.target.interact = undefined;
    b.target.hit = undefined;
    // Shrink it a little so it reads as picked over.
    const L = this.bush;
    L.getMatrix(b.i, this.mtx);
    const tx = L.px[b.i], ty = L.py[b.i], tz = L.pz[b.i];
    this.mtx.setPosition(0, 0, 0);
    this.mtx.premultiply(this.tmpScale.makeScale(0.8, 0.65, 0.8)).setPosition(tx, ty, tz);
    this.mtx.toArray(L.matrices, b.i * 16);
    L.markDirty();
  }
  private readonly tmpScale = new THREE.Matrix4();

  private gatherClump(g: PlantRec, silent = false): void {
    if (!g.collider) return;
    this.ctx.targets.unregister(g.collider);
    this.ctx.physics.world.removeCollider(g.collider, false);
    g.collider = null;
    g.stripped = true;
    this.clump.alive[g.i] = 0;
    this.clump.markDirty();
    if (silent) return;
    this.ctx.events.emit('harvest:hit', { kind: 'tall_grass', position: g.target.position, material: 'plant' });
    this.ctx.events.emit('inventory:add', { item: 'fiber', count: Math.random() < 0.4 ? 2 : 1 });
  }

  // ───────────────────────────── frame ─────────────────────────────

  update(dt: number, elapsed: number): void {
    if (!this.mats) return;
    const { camera, state } = this.ctx;
    this.mats.update(dt, state.weather.wind, state.weather.wetness);
    const moved = this.cull.update(camera);
    const v = this.cull.view;
    for (const l of this.layers) {
      if (l.tick(dt) || moved) l.refresh(v);
    }
    this.grass?.update(this.cull.position, state.player.feet);
    this.falling.update(dt);
    this.leaves.update(dt, state.weather.wind, elapsed);
  }

  // ───────────────────────────── saves & debug ─────────────────────────────

  save(): unknown {
    return {
      felled: [...this.felled],
      bushes: this.bushes.flatMap((b, k) => (b.stripped ? [k] : [])),
      berries: this.bushes.flatMap((b, k) => (b.berry >= 0 && !this.berries.alive[b.berry] ? [k] : [])),
      clumps: this.clumps.flatMap((g, k) => (g.stripped ? [k] : [])),
      coconuts: [...this.coconuts.collected],
      sticks: [...this.sticks.collected],
    };
  }

  /** Regrow everything harvested this run (new game / before loading a save). */
  reset(): void {
    if (!this.mats) return;
    const { physics, targets } = this.ctx;
    this.falling.clear();
    for (const t of this.trees) {
      const sp = this.species[t.sp];
      t.hp = sp.hp;
      if (t.collider) continue;
      t.collider = physics.world.createCollider(t.desc);
      targets.register(t.collider, t.target);
      sp.layer.alive[t.i] = 1;
      sp.layer.markDirty();
    }
    this.felled.clear();
    for (const b of this.bushes) {
      if (b.berry >= 0) this.berries.alive[b.berry] = 1;
      if (b.stripped) {
        b.stripped = false;
        this.bush.matrices.set(this.bushMatrices.subarray(b.i * 16, b.i * 16 + 16), b.i * 16);
      }
      this.freshBushTarget(b);
    }
    this.bush.markDirty();
    this.berries.markDirty();
    for (const g of this.clumps) {
      g.stripped = false;
      if (g.collider) continue;
      const p = g.target.position;
      g.collider = physics.world.createCollider(physics.R.ColliderDesc.ball(0.42).setTranslation(p.x, p.y, p.z).setSensor(true)
        .setCollisionGroups(interactionGroups(Groups.TRIGGER, Groups.PLAYER)));
      targets.register(g.collider, g.target);
      this.clump.alive[g.i] = 1;
    }
    this.clump.markDirty();
    this.coconuts.reset();
    this.sticks.reset();
  }

  load(data: unknown): void {
    const d = data as Partial<Record<'felled' | 'bushes' | 'berries' | 'clumps' | 'coconuts' | 'sticks', number[]>>;
    if (!this.mats || !d) return;
    for (const k of list(d.felled)) { const t = this.trees[k]; if (t && t.hp > 0) this.fell(t, 1, 0, true); }
    for (const k of list(d.berries)) {
      const b = this.bushes[k];
      if (b && b.berry >= 0) {
        this.berries.alive[b.berry] = 0;
        b.target.label = 'Picked Bush';
        b.target.interactLabel = 'Gather fiber';
      }
    }
    for (const k of list(d.bushes)) { const b = this.bushes[k]; if (b && !b.stripped) this.stripBush(b); }
    for (const k of list(d.clumps)) { const g = this.clumps[k]; if (g) this.gatherClump(g, true); }
    for (const k of list(d.coconuts)) this.coconuts.collect(k, true);
    for (const k of list(d.sticks)) this.sticks.collect(k, true);
    this.berries.markDirty();
  }

  /** Counts and draw calls (debugging / smoke tests). */
  stats(): Record<string, number> {
    const out: Record<string, number> = {};
    let calls = 0;
    for (const l of this.layers) {
      out[l.name] = l.count;
      out[`${l.name}:drawn`] = l.drawn;
      for (const m of [...l.nearMeshes, ...l.farMeshes]) if (m.visible) calls++;
    }
    calls += this.grass ? this.grass.meshes.length : 0;
    out.drawCalls = calls;
    out.colliders = this.trees.length + this.bushes.length + this.clumps.length + this.coconuts.layer.count + this.sticks.layer.count;
    return out;
  }
}
