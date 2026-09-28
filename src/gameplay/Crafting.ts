import type { GameContext } from '../core/Game';
import type { System } from '../core/System';
import { ITEMS, RECIPES, type ItemId, type Recipe } from './Items';
import type { Inventory } from './Inventory';

/** Campfire must be this close for `needsFire` recipes. */
export const FIRE_RADIUS = 4;

export interface RecipeStatus {
  recipe: Recipe;
  /** All requirements met right now. */
  craftable: boolean;
  /** Per-ingredient have/need, in recipe order. */
  ingredients: Array<{ item: ItemId; need: number; have: number }>;
  needsFire: boolean;
  nearFire: boolean;
  /** Why it can't be crafted (null when craftable). */
  reason: string | null;
}

/**
 * Hand crafting from `RECIPES`. The UI sends `ui:craft { result }`; the UI can
 * call `canCraft(recipe)` / `status()` through `ctx.get<Crafting>('crafting')`.
 */
export class Crafting implements System {
  readonly name = 'crafting';
  private ctx!: GameContext;

  init(ctx: GameContext): void {
    this.ctx = ctx;
    ctx.events.on('ui:craft', ({ result }) => this.craft(result));
  }

  private get inv(): Inventory | undefined {
    return this.ctx.get<Inventory>('inventory');
  }

  recipeFor(result: ItemId): Recipe | undefined {
    return RECIPES.find((r) => r.result === result);
  }

  nearFire(radius = FIRE_RADIUS): boolean {
    const f = this.ctx.state.player.feet;
    return this.ctx.state.campfires.some((c) => (c.x - f.x) ** 2 + (c.y - f.y) ** 2 + (c.z - f.z) ** 2 < radius * radius);
  }

  /** Detailed status for one recipe (for the crafting panel). */
  statusOf(recipe: Recipe): RecipeStatus {
    const inv = this.inv;
    const ingredients = (Object.entries(recipe.cost) as Array<[ItemId, number]>).map(([item, need]) => ({
      item, need, have: inv ? inv.count(item) : 0,
    }));
    const needsFire = !!recipe.needsFire;
    const nearFire = !needsFire || this.nearFire();
    let reason: string | null = null;
    const missing = ingredients.filter((i) => i.have < i.need);
    if (missing.length) reason = `Needs ${missing.map((m) => `${m.need - m.have} ${ITEMS[m.item].name}`).join(', ')}`;
    else if (!nearFire) reason = 'Needs a campfire nearby';
    else if (inv && inv.room(recipe.result) < recipe.count && !this.freesSlot(recipe)) reason = 'Inventory full';
    return { recipe, craftable: reason === null, ingredients, needsFire, nearFire, reason };
  }

  /** True if crafting would empty an ingredient stack (so the result has a slot). */
  private freesSlot(recipe: Recipe): boolean {
    const inv = this.inv;
    if (!inv) return false;
    return (Object.entries(recipe.cost) as Array<[ItemId, number]>).some(([item, n]) => inv.count(item) === n);
  }

  /** All recipes with their status, in RECIPES order. */
  status(): RecipeStatus[] {
    return RECIPES.map((r) => this.statusOf(r));
  }

  canCraft(recipe: Recipe | ItemId): boolean {
    const r = typeof recipe === 'string' ? this.recipeFor(recipe) : recipe;
    return !!r && this.statusOf(r).craftable;
  }

  craft(result: ItemId): boolean {
    const { events, state } = this.ctx;
    const r = this.recipeFor(result);
    const inv = this.inv;
    if (!r || !inv || !state.player.alive) return false;
    const st = this.statusOf(r);
    if (!st.craftable) {
      events.emit('toast', { text: st.reason ?? 'Can\'t craft that yet.', kind: 'warn' });
      return false;
    }
    for (const [item, n] of Object.entries(r.cost) as Array<[ItemId, number]>) inv.remove(item, n);
    inv.add(r.result, r.count, { silent: true });
    events.emit('item:crafted', { item: r.result });
    events.emit('toast', { text: `Crafted ${ITEMS[r.result].name}${r.count > 1 ? ` x${r.count}` : ''}.`, kind: 'good' });
    return true;
  }
}
