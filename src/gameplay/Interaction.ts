import * as THREE from 'three';
import type RAPIER from '@dimforge/rapier3d-compat';
import type { GameContext, ItemStack } from '../core/Game';
import type { System } from '../core/System';
import type { Target, HitMaterial } from '../core/Targets';
import type { PlayerController } from '../player/PlayerController';
import type { Particles } from '../fx/Particles';
import { HARDNESS, ITEMS, type ItemId } from './Items';
import type { Inventory } from './Inventory';

const RAY_LENGTH = 3.5;
const DEFAULT_REACH = 3;
const FIST_REACH = 2.2;
const FIST_DAMAGE = 4;
const FIST_COOLDOWN = 0.5;
const TIRED_COOLDOWN = 1.8; // matches the length of the tired animation in ViewModel
/** Seconds from swing start to impact (matches the view-model anticipation). */
const WINDUP = 0.17;
const DRINK_AMOUNT = 22;

const VERBS: Record<HitMaterial, string> = {
  wood: 'Chop', stone: 'Mine', plant: 'Harvest', flesh: 'Attack', metal: 'Hit', none: 'Hit',
};

export type WaterKind = 'fresh' | 'sea' | null;

/**
 * Every frame: raycast from the eye, resolve the Target under the crosshair and
 * fill `state.interaction`. E interacts (or drinks at water), LMB swings the
 * equipped tool (or eats the equipped food).
 */
export class Interaction implements System {
  readonly name = 'interaction';
  private ctx!: GameContext;
  private ray!: RAPIER.Ray;
  private readonly origin = new THREE.Vector3();
  private readonly dir = new THREE.Vector3();
  private readonly point = new THREE.Vector3();
  private readonly tmp = new THREE.Vector3();
  private predicate!: (c: RAPIER.Collider) => boolean;
  /** What the crosshair is on this frame. */
  target: Target | null = null;
  targetDistance = Infinity;
  water: WaterKind = null;
  private cooldown = 0;
  private drinkCooldown = 0;
  private pendingHit: { t: number; item: ItemId | null; stack: ItemStack | null } | null = null;

  init(ctx: GameContext): void {
    this.ctx = ctx;
    this.ray = new ctx.physics.R.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -1 });
    const targets = ctx.targets;
    this.predicate = (c) => {
      const pc = this.ctx.get<PlayerController>('player');
      if (pc && c.handle === pc.collider.handle) return false;
      return !c.isSensor() || targets.get(c) !== undefined;
    };
  }

  private get particles(): Particles | undefined {
    return this.ctx.get<Particles>('particles');
  }

  /** Cast from the eye along the view. Returns distance or Infinity; fills `point`. */
  private cast(): { collider: RAPIER.Collider; toi: number } | null {
    const p = this.ctx.state.player;
    const cp = Math.cos(p.pitch);
    this.origin.copy(p.position);
    this.dir.set(-Math.sin(p.yaw) * cp, Math.sin(p.pitch), -Math.cos(p.yaw) * cp);
    this.ray.origin = this.origin;
    this.ray.dir = this.dir;
    const hit = this.ctx.physics.world.castRay(this.ray, RAY_LENGTH, true, undefined, undefined, undefined, undefined, this.predicate);
    if (!hit) return null;
    this.point.copy(this.origin).addScaledVector(this.dir, hit.timeOfImpact);
    return { collider: hit.collider, toi: hit.timeOfImpact };
  }

  isFreshWater(x: number, z: number): boolean {
    const { world } = this.ctx;
    const lag = world.landmarks.lagoon;
    if (lag && Math.hypot(x - lag.x, z - lag.z) < 34) return true;
    return world.surfaceAt(x, z) === 'water' && world.heightAt(x, z) > world.seaLevel + 0.4;
  }

  private waterLevelAt(x: number, z: number): number {
    const { world } = this.ctx;
    const lag = world.landmarks.lagoon;
    if (lag && Math.hypot(x - lag.x, z - lag.z) < 28) return lag.y;
    return world.waterHeightAt(x, z);
  }

  /** March along the view ray looking for a water surface before the ground. */
  private aimWater(maxDist: number): WaterKind {
    const { world, state } = this.ctx;
    const p = state.player;
    if (p.inWater) return this.isFreshWater(p.feet.x, p.feet.z) ? 'fresh' : 'sea';
    for (let d = 0.4; d <= maxDist; d += 0.2) {
      this.tmp.copy(this.origin).addScaledVector(this.dir, d);
      const ground = world.heightAt(this.tmp.x, this.tmp.z);
      const wl = this.waterLevelAt(this.tmp.x, this.tmp.z);
      if (this.tmp.y <= wl && ground < wl - 0.03) {
        this.point.copy(this.tmp);
        return this.isFreshWater(this.tmp.x, this.tmp.z) ? 'fresh' : 'sea';
      }
      if (this.tmp.y < ground) return null;
    }
    return null;
  }

  update(dt: number): void {
    const { state, input, targets } = this.ctx;
    const it = state.interaction;
    this.cooldown = Math.max(0, this.cooldown - dt);
    this.drinkCooldown = Math.max(0, this.drinkCooldown - dt);
    const pc = this.ctx.get<PlayerController>('player');
    const active = state.started && !state.paused && state.player.alive && !(pc?.frozen);
    if (!active) {
      if (!pc?.frozen) this.clearPrompt();
      this.pendingHit = null;
      state.player.blocking = false;
      return;
    }

    // Resolve the impact of a swing that started WINDUP seconds ago.
    if (this.pendingHit) {
      this.pendingHit.t -= dt;
      if (this.pendingHit.t <= 0) {
        const { item, stack } = this.pendingHit;
        this.pendingHit = null;
        this.resolveHit(item, stack);
      }
    }

    const equipped = state.player.equipped;
    const tool = equipped ? ITEMS[equipped].tool : undefined;
    const hitReach = tool?.reach ?? FIST_REACH;

    const hit = this.cast();
    const t = hit ? targets.get(hit.collider) : undefined;
    this.target = null;
    this.targetDistance = hit ? hit.toi : Infinity;
    this.water = null;
    if (t && hit) {
      const reach = Math.max(t.interact ? t.reach ?? DEFAULT_REACH : 0, t.hit ? Math.max(hitReach, t.reach ?? 0) : 0);
      if (hit.toi <= reach) this.target = t;
    }
    if (!this.target) this.water = this.aimWater(hit ? Math.min(hit.toi, RAY_LENGTH) : RAY_LENGTH);

    // Prompt.
    if (this.target) {
      const tg = this.target;
      const parts: string[] = [];
      if (tg.interact && hit!.toi <= (tg.reach ?? DEFAULT_REACH)) parts.push(`[E] ${tg.interactLabel ?? 'Use'}`);
      if (tg.hit) parts.push(`[LMB] ${VERBS[tg.material] ?? 'Hit'}`);
      it.label = tg.label;
      it.action = parts.length ? parts.join('   ') : null;
      it.hint = tg.requires && equipped !== tg.requires ? `Needs ${ITEMS[tg.requires].name}` : null;
      const h = tg.health?.();
      it.health = typeof h === 'number' ? h : null;
    } else if (this.water) {
      const inv = this.ctx.get<Inventory>('inventory');
      const hasFlask = !!inv && inv.indexOf('water_flask') >= 0;
      if (this.water === 'fresh') {
        it.label = 'Fresh Water';
        it.action = hasFlask ? '[E] Drink & fill flask' : '[E] Drink';
        it.hint = null;
      } else {
        it.label = 'Seawater';
        it.action = null;
        it.hint = 'Too salty to drink';
      }
      it.health = null;
    } else {
      this.clearPrompt();
    }

    // RMB: brace with whatever is in hand (placeables use RMB to rotate instead).
    const eqDef = equipped ? ITEMS[equipped] : null;
    state.player.blocking = input.enabled && input.isDown('secondary') && !state.player.inWater
      && eqDef?.category !== 'placeable' && !eqDef?.food && state.survival.stamina > 5;

    if (!input.enabled) return;

    // E: interact / drink. With a lore card up, E closes the card (Hud) instead.
    if (input.wasPressed('interact') && !state.loreOpen) {
      if (this.target?.interact && hit && hit.toi <= (this.target.reach ?? DEFAULT_REACH)) this.target.interact();
      else if (this.water) this.drink(this.water);
    }

    // LMB: eat, fill, or swing. Placeables are handled by Building.
    // Held LMB keeps swinging while pointer-locked; a click always counts, even one shorter than a frame.
    if (input.wasPressed('primary') || (input.locked && input.isDown('primary'))) {
      const def = equipped ? ITEMS[equipped] : null;
      if (def?.category === 'placeable') return;
      if (def?.food) {
        if (input.wasPressed('primary')) this.ctx.events.emit('ui:useSlot', { index: state.inventory.selected });
        return;
      }
      if (equipped === 'water_flask' && this.water && input.wasPressed('primary')) {
        this.drink(this.water, true);
        return;
      }
      if (this.cooldown <= 0 && !state.player.blocking) this.swing(equipped);
    }
  }

  /** Start a swing. The hit resolves after the wind-up. */
  swing(equipped: ItemId | null = this.ctx.state.player.equipped): void {
    const tool = equipped ? ITEMS[equipped].tool : undefined;
    // Nothing left in the arms: the swing never lands, the arm just sags and shakes (ViewModel).
    if (this.ctx.state.survival.stamina <= 0.5) {
      this.cooldown = TIRED_COOLDOWN;
      this.ctx.events.emit('player:tired', { item: equipped });
      return;
    }
    this.cooldown = tool?.cooldown ?? FIST_COOLDOWN;
    this.ctx.events.emit('player:swing', { item: equipped });
    const inv = this.ctx.state.inventory;
    const stack = inv.slots[inv.selected] ?? null;
    this.pendingHit = { t: tool ? WINDUP : WINDUP * 0.6, item: equipped, stack: stack?.item === equipped ? stack : null };
  }

  private resolveHit(item: ItemId | null, stack: ItemStack | null): void {
    const { targets, events, state } = this.ctx;
    if (!state.player.alive) return;
    const tool = item ? ITEMS[item].tool : undefined;
    const reach = tool?.reach ?? FIST_REACH;
    const hit = this.cast();
    if (!hit || hit.toi > reach + 0.4) return;
    const t = targets.get(hit.collider);
    const point = { x: this.point.x, y: this.point.y, z: this.point.z };
    if (t?.hit) {
      const damage = tool?.damage ?? FIST_DAMAGE;
      // 'player:hit' first: audio and particles skip the target's own 'harvest:hit' for the same blow.
      events.emit('player:hit', { kind: t.kind, material: t.material, damage, position: point });
      t.hit(damage, tool ? item : null, point);
      if (tool && item && t.material !== 'none') events.emit('tool:strike', { item, hardness: HARDNESS[t.material], stack });
    } else if (!t) {
      // Glancing off terrain or a plain collider.
      this.particles?.emit('dust', point, 4, { scale: 0.5 });
      if (tool && item) events.emit('tool:strike', { item, hardness: this.groundHardness(point), stack });
    }
  }

  /** Hardness of whatever untargeted surface a swing hit: the terrain's material, else masonry. */
  private groundHardness(p: { x: number; y: number; z: number }): number {
    const { world } = this.ctx;
    if (Math.abs(p.y - world.heightAt(p.x, p.z)) > 0.35) return HARDNESS.stone; // ruins, walls, cliffs
    return HARDNESS[world.surfaceAt(p.x, p.z)];
  }

  /** Drink at water (and fill an empty flask if we have one). */
  drink(kind: WaterKind, fillOnly = false): void {
    const { events } = this.ctx;
    if (!kind || this.drinkCooldown > 0) return;
    this.drinkCooldown = 0.8;
    if (kind === 'sea') {
      events.emit('toast', { text: 'Seawater will only make you thirstier.', kind: 'warn' });
      return;
    }
    const inv = this.ctx.get<Inventory>('inventory');
    const flask = inv ? inv.indexOf('water_flask') : -1;
    if (flask >= 0 && inv) {
      inv.replace(flask, 'water_flask_full');
      events.emit('item:pickup', { item: 'water_flask_full', count: 1 });
      events.emit('toast', { text: 'Filled your flask with fresh water.', kind: 'good' });
    }
    if (!fillOnly) events.emit('player:drink', { amount: DRINK_AMOUNT });
    this.particles?.emit('splash', this.point, 6, { scale: 0.6, speed: 0.5 });
  }

  private clearPrompt(): void {
    const it = this.ctx.state.interaction;
    it.label = it.action = it.hint = null;
    it.health = null;
    this.target = null;
    this.water = null;
  }
}
