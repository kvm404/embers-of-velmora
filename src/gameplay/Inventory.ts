import * as THREE from 'three';
import type RAPIER from '@dimforge/rapier3d-compat';
import type { GameContext, ItemStack } from '../core/Game';
import type { System } from '../core/System';
import { Groups, interactionGroups } from '../core/Physics';
import { ITEMS, TOOL_WEAR, type ItemId } from './Items';
import { disposeModel, itemModel } from './Models';

export const SLOT_COUNT = 24;
export const HOTBAR = 6;

/** A worn tool's strike count and durability, carried through drops and saves. */
type Wear = Pick<ItemStack, 'strikes' | 'durability'>;

interface Drop {
  item: ItemId;
  count: number;
  wear?: Wear;
  mesh: THREE.Object3D;
  collider: RAPIER.Collider;
}

interface InventorySave {
  slots: Array<ItemStack | null>;
  selected: number;
  drops: Array<{ item: ItemId; count: number; x: number; y: number; z: number } & Wear>;
}

/**
 * 24-slot inventory in `ctx.state.inventory` (0..5 = hotbar).
 * Handles pickups (`inventory:add`), UI requests (`ui:*Slot`), hotbar keys and
 * wheel, and keeps `state.player.equipped` in sync with the selected slot.
 * Items that don't fit, or that the player drops, become world pickups.
 * Also wears tools down on `tool:strike` and breaks them when they run out.
 */
export class Inventory implements System {
  readonly name = 'inventory';
  private ctx!: GameContext;
  private drops: Drop[] = [];
  private useCooldown = 0;

  init(ctx: GameContext): void {
    this.ctx = ctx;
    const ev = ctx.events;
    ev.on('inventory:add', ({ item, count }) => this.add(item, count));
    ev.on('ui:selectSlot', ({ index }) => this.select(index));
    ev.on('ui:moveSlot', ({ from, to }) => this.move(from, to));
    ev.on('ui:useSlot', ({ index }) => this.use(index));
    ev.on('ui:dropSlot', ({ index }) => this.drop(index));
    ev.on('tool:strike', ({ item, hardness, stack }) => this.wear(item, hardness, stack));
    this.syncEquipped(true);
  }

  get slots(): Array<ItemStack | null> {
    return this.ctx.state.inventory.slots;
  }

  get selected(): number {
    return this.ctx.state.inventory.selected;
  }

  /** Total count of an item across all slots. */
  count(item: ItemId): number {
    let n = 0;
    for (const s of this.slots) if (s && s.item === item) n += s.count;
    return n;
  }

  has(cost: Partial<Record<ItemId, number>>): boolean {
    for (const [item, n] of Object.entries(cost) as Array<[ItemId, number]>) if (this.count(item) < n) return false;
    return true;
  }

  indexOf(item: ItemId): number {
    return this.slots.findIndex((s) => s?.item === item);
  }

  /** How many of `item` would fit right now. */
  room(item: ItemId): number {
    const max = ITEMS[item].stack;
    let n = 0;
    for (const s of this.slots) {
      if (!s) n += max;
      else if (s.item === item) n += Math.max(0, max - s.count);
    }
    return n;
  }

  /**
   * Adds items: tops up existing stacks, then fills empty slots (hotbar first).
   * Overflow is dropped at the player's feet. Returns the number that didn't fit.
   */
  add(item: ItemId, count: number, opts: { silent?: boolean; dropOverflow?: boolean; wear?: Wear } = {}): number {
    if (!ITEMS[item] || count <= 0) return 0;
    const max = ITEMS[item].stack;
    let left = count;
    const slots = this.slots;
    for (let i = 0; i < SLOT_COUNT && left > 0; i++) {
      const s = slots[i];
      if (s && s.item === item && s.count < max) {
        const k = Math.min(left, max - s.count);
        s.count += k;
        left -= k;
      }
    }
    for (let i = 0; i < SLOT_COUNT && left > 0; i++) {
      if (!slots[i]) {
        const k = Math.min(left, max);
        slots[i] = { item, count: k, ...opts.wear };
        left -= k;
      }
    }
    const added = count - left;
    if (added > 0 && !opts.silent) this.ctx.events.emit('item:pickup', { item, count: added });
    if (left > 0) {
      if (opts.dropOverflow !== false) {
        this.spawnDrop(item, left, undefined, opts.wear);
        this.ctx.events.emit('toast', { text: `Inventory full. ${ITEMS[item].name} x${left} dropped at your feet.`, kind: 'warn' });
      } else {
        this.ctx.events.emit('toast', { text: 'Inventory full.', kind: 'warn' });
      }
    }
    this.changed();
    return opts.dropOverflow === false ? left : 0;
  }

  /** Removes up to `count`, taking from the last slots first so the hotbar keeps its tools. */
  remove(item: ItemId, count: number): number {
    let left = count;
    const slots = this.slots;
    for (let i = SLOT_COUNT - 1; i >= 0 && left > 0; i--) {
      const s = slots[i];
      if (s && s.item === item) {
        const k = Math.min(left, s.count);
        s.count -= k;
        left -= k;
        if (s.count <= 0) slots[i] = null;
      }
    }
    this.changed();
    return count - left;
  }

  /** Swap the item in a slot for another (flask fill/empty). Keeps the slot position. */
  replace(index: number, item: ItemId): void {
    const s = this.slots[index];
    if (!s) return;
    if (s.count > 1) {
      s.count -= 1;
      this.add(item, 1, { silent: true });
    } else {
      this.slots[index] = { item, count: 1 };
    }
    this.changed();
  }

  select(index: number): void {
    if (!Number.isInteger(index) || index < 0 || index >= HOTBAR) return;
    if (this.ctx.state.inventory.selected === index) return;
    this.ctx.state.inventory.selected = index;
    this.changed();
  }

  move(from: number, to: number): void {
    const slots = this.slots;
    if (from === to || from < 0 || to < 0 || from >= SLOT_COUNT || to >= SLOT_COUNT) return;
    const a = slots[from];
    const b = slots[to];
    if (!a) return;
    // Tools don't stack (and each carries its own wear): swap them instead of merging.
    if (b && b.item === a.item && ITEMS[a.item].stack > 1) {
      const max = ITEMS[a.item].stack;
      const k = Math.min(a.count, max - b.count);
      b.count += k;
      a.count -= k;
      if (a.count <= 0) slots[from] = null;
    } else {
      slots[from] = b;
      slots[to] = a;
    }
    this.changed();
  }

  /** Eat/drink food, or equip a tool/placeable. */
  use(index: number): void {
    const s = this.slots[index];
    if (!s) return;
    const def = ITEMS[s.item];
    const { events, state } = this.ctx;
    if (!state.player.alive) return;
    if (def.food) {
      if (this.useCooldown > 0) return;
      // Holding LMB with food selected shouldn't waste it once you're full.
      const sv = state.survival, f = def.food;
      const helps = (f.hunger > 0 && sv.hunger < 97) || (f.thirst > 0 && sv.thirst < 97)
        || (f.health > 0 && sv.health < sv.maxHealth - 1);
      if (!helps) {
        this.useCooldown = 0.9;
        events.emit('toast', { text: `You're not hungry or thirsty enough for ${def.name.toLowerCase()}.`, kind: 'info' });
        return;
      }
      this.useCooldown = 0.9;
      if (s.item === 'water_flask_full') {
        this.replace(index, 'water_flask');
        events.emit('player:drink', { amount: def.food.thirst });
        return;
      }
      s.count -= 1;
      if (s.count <= 0) this.slots[index] = null;
      events.emit('player:eat', { item: def.id });
      this.changed();
      return;
    }
    if (s.item === 'water_flask') {
      events.emit('toast', { text: 'Fill the flask at fresh water: aim at the lagoon or a stream and press E.', kind: 'info' });
      return;
    }
    if (def.category === 'tool' || def.category === 'placeable') {
      if (index < HOTBAR) this.select(index);
      else {
        this.move(index, this.selected);
      }
    }
  }

  /** Drop a whole stack in front of the player as a world pickup. */
  drop(index: number, count?: number): void {
    const s = this.slots[index];
    if (!s) return;
    const def = ITEMS[s.item];
    if (def.category === 'quest') {
      this.ctx.events.emit('toast', { text: 'The Sun Shard hums in your hand. You can\'t bring yourself to leave it.', kind: 'info' });
      return;
    }
    const n = Math.min(count ?? s.count, s.count);
    s.count -= n;
    if (s.count <= 0) this.slots[index] = null;
    const d = this.spawnDrop(s.item, n, undefined, wearOf(s));
    this.ctx.events.emit('item:dropped', { item: s.item, count: n, position: d.mesh.position });
    this.changed();
  }

  private spawnDrop(item: ItemId, count: number, at?: { x: number; y: number; z: number }, wear?: Wear): Drop {
    const { state, world, physics, scene, targets } = this.ctx;
    const p = state.player;
    let x: number, z: number;
    if (at) { x = at.x; z = at.z; }
    else {
      x = p.feet.x - Math.sin(p.yaw) * 1.1 + (Math.random() - 0.5) * 0.3;
      z = p.feet.z - Math.cos(p.yaw) * 1.1 + (Math.random() - 0.5) * 0.3;
    }
    const ground = world.heightAt(x, z);
    const y = at ? at.y : Math.max(ground, Math.min(p.feet.y, ground + 0.5));
    const mesh = itemModel(item);
    mesh.position.set(x, y + 0.06, z);
    // Lay long items on their side.
    if (!['coconut', 'stone', 'berries', 'raw_crab', 'cooked_crab', 'campfire'].includes(item)) mesh.rotation.z = Math.PI / 2;
    mesh.rotation.y = Math.random() * Math.PI * 2;
    mesh.scale.setScalar(1.4);
    scene.add(mesh);
    const R = physics.R;
    const collider = physics.world.createCollider(
      R.ColliderDesc.ball(0.35).setSensor(true).setTranslation(x, y + 0.2, z)
        .setCollisionGroups(interactionGroups(Groups.TRIGGER, Groups.PLAYER)),
    );
    const drop: Drop = { item, count, wear, mesh, collider };
    const label = () => (drop.count > 1 ? `${ITEMS[item].name} x${drop.count}` : ITEMS[item].name);
    targets.register(collider, {
      kind: 'pickup',
      get label() { return label(); },
      material: 'none',
      position: mesh.position,
      interactLabel: 'Pick up',
      interact: () => {
        const left = this.add(item, drop.count, { dropOverflow: false, wear: drop.wear });
        if (left <= 0) this.removeDrop(drop);
        else drop.count = left;
      },
    });
    this.drops.push(drop);
    return drop;
  }

  // ── tool wear ─────────────────────────────────────────────────────────────
  /**
   * One blow with `item`: free during the grace strikes, then durability drops by surface hardness.
   * `stack` is the stack that swung; if it has left the inventory since, nothing wears.
   */
  private wear(item: ItemId, hardness: number, stack?: ItemStack | null): void {
    const max = ITEMS[item]?.durability;
    if (!max) return;
    const sel = this.slots[this.selected];
    const index = stack ? this.slots.indexOf(stack) : sel?.item === item ? this.selected : this.indexOf(item);
    if (index < 0) return;
    const s = this.slots[index];
    if (!s) return;
    s.strikes = (s.strikes ?? 0) + 1;
    if (s.strikes <= TOOL_WEAR.graceStrikes) return;
    const before = s.durability ?? max;
    const after = Math.max(0, before - TOOL_WEAR.perStrike * hardness);
    s.durability = after;
    const { events } = this.ctx;
    const name = ITEMS[item].name;
    if (after <= 0) {
      this.slots[index] = null;
      events.emit('tool:broken', { item });
      events.emit('toast', { text: `Your ${name} broke. Craft a new one (Tab).`, kind: 'bad' });
    } else if (before > max * TOOL_WEAR.warnAt && after <= max * TOOL_WEAR.warnAt) {
      events.emit('toast', { text: `Your ${name} is badly worn. Rock dulls it fastest.`, kind: 'warn' });
    }
    this.changed();
  }

  private removeDrop(d: Drop): void {
    const { physics, targets } = this.ctx;
    targets.unregister(d.collider);
    physics.world.removeCollider(d.collider, false);
    d.mesh.removeFromParent();
    disposeModel(d.mesh);
    const i = this.drops.indexOf(d);
    if (i >= 0) this.drops.splice(i, 1);
  }

  /** Emits inventory:changed and syncs the equipped item. */
  changed(): void {
    this.ctx.events.emit('inventory:changed', {});
    this.syncEquipped();
  }

  private syncEquipped(force = false): void {
    const { state, events } = this.ctx;
    const s = state.inventory.slots[state.inventory.selected];
    const item = s ? s.item : null;
    if (force || item !== state.player.equipped) {
      state.player.equipped = item;
      events.emit('item:equipped', { item });
    }
  }

  update(dt: number): void {
    const { input, state } = this.ctx;
    this.useCooldown = Math.max(0, this.useCooldown - dt);
    if (state.paused || !state.started || !input.enabled || !state.player.alive) return;
    const keys = ['slot1', 'slot2', 'slot3', 'slot4', 'slot5', 'slot6'] as const;
    for (let i = 0; i < HOTBAR; i++) if (input.wasPressed(keys[i])) this.select(i);
    if (input.wheel !== 0) {
      const n = (((state.inventory.selected + Math.sign(input.wheel)) % HOTBAR) + HOTBAR) % HOTBAR;
      this.select(n);
    }
  }

  // ── persistence ───────────────────────────────────────────────────────────
  save(): InventorySave {
    return {
      slots: this.slots.map((s) => (s ? { item: s.item, count: s.count, ...wearOf(s) } : null)),
      selected: this.selected,
      drops: this.drops.map((d) => ({ item: d.item, count: d.count, ...d.wear, x: d.mesh.position.x, y: d.mesh.position.y - 0.06, z: d.mesh.position.z })),
    };
  }

  load(data: unknown): void {
    const d = (data ?? {}) as Partial<InventorySave>;
    this.clear();
    const ok = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
    const isItem = (v: unknown): v is ItemId => typeof v === 'string' && Object.hasOwn(ITEMS, v);
    /** Whole count clamped to the item's stack size, or 0 when unusable. */
    const count = (item: ItemId, v: unknown) => (ok(v) ? Math.min(Math.floor(v), ITEMS[item].stack) : 0);
    /** Saved wear, clamped to the item's durability; dropped for items that don't wear. */
    const wear = (item: ItemId, w: Wear): Wear | undefined => {
      const max = ITEMS[item].durability;
      if (!max) return undefined;
      const out: Wear = {};
      if (ok(w.strikes)) out.strikes = Math.max(0, Math.floor(w.strikes));
      if (ok(w.durability)) out.durability = Math.max(0.01, Math.min(max, w.durability));
      return out;
    };
    if (Array.isArray(d.slots)) {
      for (let i = 0; i < SLOT_COUNT; i++) {
        const s = d.slots[i] as Partial<ItemStack> | null | undefined;
        const n = s && isItem(s.item) ? count(s.item, s.count) : 0;
        this.slots[i] = s && isItem(s.item) && n >= 1 ? { item: s.item, count: n, ...wear(s.item, s) } : null;
      }
    }
    const sel = d.selected;
    this.ctx.state.inventory.selected = ok(sel) ? Math.max(0, Math.min(HOTBAR - 1, Math.floor(sel))) : 0;
    for (const dr of Array.isArray(d.drops) ? d.drops : []) {
      if (!dr || !isItem(dr.item) || !ok(dr.x) || !ok(dr.y) || !ok(dr.z)) continue;
      const n = count(dr.item, dr.count);
      if (n >= 1) this.spawnDrop(dr.item, n, dr, wear(dr.item, dr));
    }
    this.changed();
  }

  reset(): void {
    this.clear();
    this.ctx.state.inventory.selected = 0;
    this.changed();
  }

  private clear(): void {
    this.slots.fill(null);
    for (const d of [...this.drops]) this.removeDrop(d);
  }
}

/** The wear fields of a stack, or undefined for an unworn one. */
function wearOf(s: ItemStack): Wear | undefined {
  if (s.strikes === undefined && s.durability === undefined) return undefined;
  return { strikes: s.strikes, durability: s.durability };
}
