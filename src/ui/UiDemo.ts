import type { GameContext, ItemStack } from '../core/Game';
import type { System } from '../core/System';
import { ITEMS, RECIPES, type ItemId } from '../gameplay/Items';

/**
 * `?uidemo`: fills shared state with sample data so every UI screen can be
 * previewed before the gameplay branches merge. Stubs the `ui:*` handlers only
 * when no gameplay inventory system is registered. No-op without the flag.
 */
export class UiDemo implements System {
  readonly name = 'uiDemo';
  static readonly enabled = new URLSearchParams(location.search).has('uidemo');

  private ctx!: GameContext;
  /**
   * Values gameplay rewrites every frame, re-applied each update so screenshots hold them.
   * Scripts set them through `window.__uidemo.pin` (registered before the HUD so it wins).
   */
  readonly pin: {
    interaction?: Partial<GameContext['state']['interaction']>;
    underwater?: boolean;
    oxygen?: number;
    torchLit?: boolean;
  } = {};

  init(ctx: GameContext): void {
    if (!UiDemo.enabled) return;
    this.ctx = ctx;
    (window as unknown as { __uidemo: UiDemo }).__uidemo = this;
    this.apply();
    // A new game or a loaded save resets gameplay state; put the sample back.
    ctx.events.on('game:loaded', () => this.apply());

    // MapUi registers after us and resets on a fresh game, so chart the sample places once play starts.
    ctx.events.on('game:start', () => {
      ctx.get('mapUi')?.load?.({ discovered: ['spawn', 'shipwreck', 'volcano', 'ruins'] });
    });

    // Pretend there is a save so "Continue" is enabled (only without a real save system).
    const game = (window as unknown as { __game?: { add(s: System): void } }).__game;
    if (!ctx.get('save') && game) {
      game.add({
        name: 'save',
        hasSave: () => true,
        savedDay: () => 3,
        newGame: () => undefined,
        continueGame: () => true,
        saveNow: () => { ctx.events.emit('game:saved', {}); return true; },
      } as System);
    }

    if (!ctx.get('inventory')) this.stubInventory(ctx);
  }

  private apply(): void {
    const { state, world, events } = this.ctx;
    state.inventory.slots.fill(null);
    const put = (i: number, item: ItemId, count = 1) => { state.inventory.slots[i] = { item, count }; };
    put(0, 'stone_axe'); put(1, 'torch'); put(2, 'spear'); put(3, 'coconut', 4); put(4, 'cooked_fish', 2); put(5, 'water_flask_full');
    put(6, 'wood', 14); put(7, 'stone', 9); put(8, 'fiber', 11); put(9, 'palm_leaf', 3); put(10, 'flint', 2); put(11, 'berries', 7);
    put(12, 'raw_fish', 2); put(13, 'raw_crab', 1); put(14, 'raw_meat', 1); put(16, 'sun_shard', 1); put(17, 'campfire', 1);
    state.inventory.selected = 0;

    const temple = world.landmarks.temple;
    state.quest = {
      id: 'three_shards', title: 'Three Sun Shards',
      objective: 'Search the Jungle Temple for the first Sun Shard.', shards: 1,
      waypoint: temple ? { x: temple.x, y: temple.y, z: temple.z } : null,
    };
    Object.assign(state.survival, { health: 64, hunger: 38, thirst: 21, stamina: 55 });
    this.pin.interaction = { label: 'Palm Tree', action: '[LMB] Chop', hint: null, health: 0.62 };
    state.time.day = 3;
    state.time.hours = 16.3;
    const sp = world.landmarks.spawn;
    if (!state.campfires.length) state.campfires.push({ x: sp.x + 2, y: sp.y, z: sp.z + 1 });
    events.emit('inventory:changed', {});
  }

  update(): void {
    if (!UiDemo.enabled) return;
    const { state } = this.ctx;
    const p = this.pin;
    if (p.interaction) Object.assign(state.interaction, p.interaction);
    if (p.underwater !== undefined) state.player.underwater = p.underwater;
    if (p.oxygen !== undefined) state.survival.oxygen = p.oxygen;
    if (p.torchLit !== undefined) state.player.torchLit = p.torchLit;
  }

  private stubInventory(ctx: GameContext): void {
    const { state, events } = ctx;
    const slots = state.inventory.slots;
    const changed = () => events.emit('inventory:changed', {});
    events.on('ui:selectSlot', ({ index }) => { state.inventory.selected = index; changed(); });
    events.on('ui:moveSlot', ({ from, to }) => {
      const a = slots[from], b = slots[to];
      if (a && b && a.item === b.item) {
        const room = ITEMS[a.item].stack - b.count;
        const n = Math.min(room, a.count);
        b.count += n; a.count -= n;
        if (a.count <= 0) slots[from] = null;
      } else {
        slots[from] = b; slots[to] = a;
      }
      changed();
    });
    events.on('ui:dropSlot', ({ index }) => { slots[index] = null; changed(); });
    events.on('ui:useSlot', ({ index }) => {
      const s = slots[index];
      if (!s) return;
      const def = ITEMS[s.item];
      if (def.food) {
        const sv = state.survival;
        sv.hunger = Math.min(100, sv.hunger + def.food.hunger);
        sv.thirst = Math.min(100, sv.thirst + def.food.thirst);
        sv.health = Math.min(sv.maxHealth, sv.health + def.food.health);
        if (--s.count <= 0) slots[index] = null;
        events.emit('toast', { text: `Ate ${def.name}`, kind: 'good' });
      } else if (index >= 6) {
        const free = slots.findIndex((x, i) => i < 6 && !x);
        if (free >= 0) { slots[free] = s; slots[index] = null; }
      }
      changed();
    });
    events.on('ui:craft', ({ result }) => {
      const r = RECIPES.find((x) => x.result === result);
      if (!r) return;
      for (const [k, n] of Object.entries(r.cost) as [ItemId, number][]) {
        let need = n;
        for (let i = 0; i < slots.length && need > 0; i++) {
          const s = slots[i];
          if (s && s.item === k) {
            const take = Math.min(need, s.count);
            s.count -= take; need -= take;
            if (s.count <= 0) slots[i] = null;
          }
        }
      }
      const free = slots.findIndex((x) => !x);
      if (free >= 0) slots[free] = { item: result, count: r.count } as ItemStack;
      events.emit('item:crafted', { item: result });
      changed();
    });
  }
}
