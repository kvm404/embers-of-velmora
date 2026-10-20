import type { GameContext, ItemStack } from '../core/Game';
import type { System } from '../core/System';
import { ITEMS, RECIPES, wearLeft, type ItemId, type Recipe } from '../gameplay/Items';
import { el, esc, renderWear, toggle } from './dom';
import { glyph, itemIconImg } from './icons';
import { getModals } from './Modals';
import { createPanel } from './panel';

interface RecipeStatus {
  craftable: boolean;
  ingredients: Array<{ item: ItemId; need: number; have: number }>;
  needsFire: boolean;
  nearFire: boolean;
  reason: string | null;
}

/** gameplay/Crafting. Every method is optional; we fall back to counting the inventory. */
interface CraftingApi extends System {
  canCraft?(recipe: Recipe | ItemId): boolean;
  statusOf?(recipe: Recipe): RecipeStatus;
}

const FIRE_RANGE = 4; // fallback only: matches gameplay's FIRE_RADIUS
const CATEGORY: Record<string, string> = {
  resource: 'Resource', food: 'Food', tool: 'Tool', placeable: 'Structure', quest: 'Relic',
};

/**
 * Inventory & crafting modal (Tab / I). Never mutates the inventory: every
 * action is a `ui:*` request that gameplay/Inventory and Crafting handle.
 */
export class InventoryUi implements System {
  readonly name = 'inventoryUi';
  private ctx!: GameContext;
  private root!: HTMLElement;
  private frame!: HTMLElement;
  private grid!: HTMLElement;
  private slots: HTMLElement[] = [];
  private recipes!: HTMLElement;
  private recipeRows: HTMLElement[] = [];
  private tip!: HTMLElement;
  private weight!: HTMLElement;
  private hoverIndex = -1;
  private drag: { from: number; x: number; y: number; ghost: HTMLElement | null; pointer: number } | null = null;
  private open = false;

  init(ctx: GameContext): void {
    this.ctx = ctx;
    const { root, frame, body } = createPanel(ctx, 'inventory', 'tb-inv');
    this.root = root;
    this.frame = frame;
    body.innerHTML = `
      <section class="tb-inv-bag">
        <header class="tb-sec-head"><h2>Satchel</h2><span class="tb-inv-weight"></span></header>
        <div class="tb-inv-hotlabel"><span>Hotbar</span><i></i></div>
        <div class="tb-inv-grid"></div>
        <footer class="tb-legend">
          <span><b>Drag</b> to move</span>
          <span><kbd>RMB</kbd> eat or equip</span>
          <span><kbd>Q</kbd> or drag out to drop</span>
        </footer>
      </section>
      <section class="tb-inv-craft">
        <header class="tb-sec-head"><h2>Crafting</h2><span class="tb-craft-fire"></span></header>
        <div class="tb-recipes"></div>
      </section>`;
    this.grid = body.querySelector('.tb-inv-grid')!;
    this.recipes = body.querySelector('.tb-recipes')!;
    this.weight = body.querySelector('.tb-inv-weight')!;
    this.tip = el('div', 'tb-tip');
    root.appendChild(this.tip);

    const n = ctx.state.inventory.slots.length || 24;
    for (let i = 0; i < n; i++) {
      const s = el('div', `tb-islot${i < 6 ? ' hot' : ''}`);
      s.dataset.index = String(i);
      s.innerHTML = `${i < 6 ? `<span class="key">${i + 1}</span>` : ''}<span class="icon"></span><span class="count"></span><span class="tb-wear"><i></i></span>`;
      this.grid.appendChild(s);
      this.slots.push(s);
    }
    for (const r of RECIPES) {
      const row = el('div', 'tb-recipe');
      row.dataset.result = r.result;
      this.recipes.appendChild(row);
      this.recipeRows.push(row);
    }

    this.bindGrid();
    this.recipes.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-craft]');
      if (!btn || btn.disabled) return;
      ctx.events.emit('ui:craft', { result: btn.dataset.craft as ItemId });
      btn.closest('.tb-recipe')?.animate(
        [{ boxShadow: 'inset 0 0 0 1px rgba(246,213,138,0.9), 0 0 24px rgba(232,182,76,0.45)' }, { boxShadow: 'inset 0 0 0 1px rgba(246,213,138,0)' }],
        { duration: 700, easing: 'ease-out' },
      );
    });
    this.recipes.addEventListener('pointerover', (e) => {
      const res = (e.target as HTMLElement).closest<HTMLElement>('.res');
      const row = res?.closest<HTMLElement>('.tb-recipe');
      if (row) this.showTip({ item: row.dataset.result as ItemId, count: 1 }, res!);
    });
    this.recipes.addEventListener('pointerout', (e) => {
      if ((e.target as HTMLElement).closest('.res')) this.hideTip();
    });

    window.addEventListener('keydown', (e) => {
      if (!this.open || e.repeat) return;
      if (e.code === 'KeyQ' && this.hoverIndex >= 0 && ctx.state.inventory.slots[this.hoverIndex]) {
        ctx.events.emit('ui:dropSlot', { index: this.hoverIndex });
      }
    });

    getModals(ctx).register({
      id: 'inventory', kind: 'panel', action: 'inventory',
      show: () => this.show(), hide: () => this.hide(),
    });
    ctx.events.on('inventory:changed', () => { if (this.open) this.refresh(); });
  }

  private show(): void {
    this.open = true;
    this.refresh();
    this.root.classList.add('show');
  }

  private hide(): void {
    this.open = false;
    this.cancelDrag();
    this.hideTip();
    this.root.classList.remove('show');
  }

  private recipePoll = 0;

  update(dt: number): void {
    // Campfire proximity changes while the panel is open (cooking recipes); 4 Hz is plenty.
    if (!this.open) return;
    this.recipePoll -= dt;
    if (this.recipePoll <= 0) {
      this.recipePoll = 0.25;
      this.refreshRecipes();
    }
  }

  // ───────────────────────────────────────────── rendering

  private refresh(): void {
    const inv = this.ctx.state.inventory;
    let used = 0;
    for (let i = 0; i < this.slots.length; i++) {
      const s = inv.slots[i] ?? null;
      if (s) used++;
      this.renderSlot(this.slots[i], s);
      toggle(this.slots[i], 'sel', i === inv.selected);
    }
    this.weight.textContent = `${used} / ${this.slots.length} slots`;
    this.refreshRecipes(true);
    if (this.hoverIndex >= 0) {
      const s = inv.slots[this.hoverIndex];
      if (s) this.showTip(s, this.slots[this.hoverIndex]);
      else this.hideTip();
    }
  }

  private renderSlot(slot: HTMLElement, s: ItemStack | null): void {
    const icon = slot.querySelector<HTMLElement>('.icon')!;
    const want = s ? s.item : '';
    if (icon.dataset.item !== want) {
      icon.dataset.item = want;
      icon.innerHTML = s ? itemIconImg(s.item) : '';
    }
    slot.querySelector('.count')!.textContent = s && s.count > 1 ? String(s.count) : '';
    renderWear(slot, s ? wearLeft(s) : null);
    toggle(slot, 'filled', !!s);
  }

  private countOf(item: ItemId): number {
    let n = 0;
    for (const s of this.ctx.state.inventory.slots) if (s && s.item === item) n += s.count;
    return n;
  }

  private nearFire(): boolean {
    const { campfires, player } = this.ctx.state;
    const p = player.feet;
    for (const c of campfires) if (Math.hypot(c.x - p.x, c.z - p.z) < FIRE_RANGE) return true;
    return false;
  }

  private recipeSig = '';

  /** Status for every recipe: gameplay's statusOf() when present, else our own count. */
  private recipeStates(): RecipeStatus[] {
    const crafting = this.ctx.get<CraftingApi>('crafting');
    const fire = this.nearFire();
    return RECIPES.map((r) => {
      if (crafting?.statusOf) {
        try { return crafting.statusOf(r); } catch (err) { console.warn('[inventoryUi] statusOf failed', err); }
      }
      const ingredients = (Object.entries(r.cost) as [ItemId, number][]).map(([item, need]) => ({ item, need, have: this.countOf(item) }));
      const hasAll = ingredients.every((i) => i.have >= i.need);
      const nearFire = !r.needsFire || fire;
      const craftable = crafting?.canCraft ? crafting.canCraft(r) : hasAll && nearFire;
      return { craftable, ingredients, needsFire: !!r.needsFire, nearFire, reason: craftable ? null : !hasAll ? 'Missing materials' : 'Needs a campfire nearby' };
    });
  }

  private refreshRecipes(force = false): void {
    const states = this.recipeStates();
    const fire = states.some((st) => st.needsFire && st.nearFire) || this.nearFire();
    const sig = `${fire}|${states.map((st) => `${st.craftable ? 1 : 0}${st.nearFire ? 1 : 0}:${st.ingredients.map((i) => i.have).join(',')}`).join('|')}`;
    if (!force && sig === this.recipeSig) return;
    this.recipeSig = sig;

    const fireEl = this.root.querySelector<HTMLElement>('.tb-craft-fire')!;
    fireEl.innerHTML = fire ? `${glyph('flame')}<span>By the fire</span>` : '';
    toggle(fireEl, 'on', fire);

    RECIPES.forEach((r, i) => {
      const row = this.recipeRows[i];
      const def = ITEMS[r.result];
      const st = states[i];
      const ok = st.craftable;
      const ings = st.ingredients.map(({ item, need, have }) =>
        `<span class="ing ${have >= need ? 'has' : 'miss'}">${itemIconImg(item)}<b>${Math.min(have, 999)}/${need}</b><span>${esc(ITEMS[item].name)}</span></span>`).join('');
      const fireNote = st.needsFire
        ? `<span class="needs-fire ${st.nearFire ? 'has' : 'miss'}">${glyph('flame')}${st.nearFire ? 'Campfire nearby' : 'Needs a campfire nearby'}</span>`
        : '';
      row.className = `tb-recipe ${ok ? 'ok' : 'no'}`;
      row.title = ok ? '' : st.reason ?? '';
      row.innerHTML = `
        <div class="res">${itemIconImg(r.result)}${r.count > 1 ? `<span class="cnt">×${r.count}</span>` : ''}</div>
        <div class="info">
          <div class="name">${esc(def.name)}</div>
          <div class="ings">${ings}</div>
          ${fireNote}
        </div>
        <button type="button" class="tb-btn small" data-craft="${r.result}" ${ok ? '' : 'disabled'} aria-label="${ok ? 'Craft' : esc(st.reason ?? 'Locked')}: ${esc(def.name)}">${ok ? 'Craft' : glyph('lock')}</button>`;
    });
  }

  // ───────────────────────────────────────────── tooltip

  private showTip(stack: ItemStack, anchor: HTMLElement): void {
    const { item, count } = stack;
    const def = ITEMS[item];
    if (!def) return;
    const chips: string[] = [];
    if (def.food) {
      const f = def.food;
      const chip = (v: number, label: string, cls: string) => v !== 0 ? `<span class="chip ${cls} ${v < 0 ? 'neg' : ''}">${v > 0 ? '+' : ''}${v} ${label}</span>` : '';
      chips.push(chip(f.hunger, 'Hunger', 'hunger'), chip(f.thirst, 'Thirst', 'thirst'), chip(f.health, 'Health', 'health'));
    }
    if (def.tool && def.tool.damage > 0) chips.push(`<span class="chip">Damage ${def.tool.damage}</span>`, `<span class="chip">Reach ${def.tool.reach} m</span>`);
    if (def.durability) {
      const left = wearLeft(stack) ?? 1;
      chips.push(`<span class="chip ${left <= 0.25 ? 'neg' : ''}">Condition ${Math.ceil(left * 100)}%</span>`);
    }
    const use = def.category === 'food' ? 'Right-click to eat' : def.category === 'tool' ? 'Right-click to equip' : def.category === 'placeable' ? 'Right-click to place' : '';
    this.tip.innerHTML = `
      <div class="tb-tip-head">${itemIconImg(item)}<div><div class="cat">${CATEGORY[def.category] ?? def.category}</div><div class="nm">${esc(def.name)}${count > 1 ? ` <em>×${count}</em>` : ''}</div></div></div>
      <p>${esc(def.description)}</p>
      ${chips.join('') ? `<div class="chips">${chips.join('')}</div>` : ''}
      ${use ? `<div class="use"><kbd>RMB</kbd>${use.replace('Right-click to ', '')}</div>` : ''}`;
    const r = anchor.getBoundingClientRect();
    this.tip.classList.add('show');
    const tw = this.tip.offsetWidth;
    const th = this.tip.offsetHeight;
    let x = r.right + 12;
    if (x + tw > window.innerWidth - 12) x = r.left - tw - 12;
    const y = Math.max(12, Math.min(window.innerHeight - th - 12, r.top + r.height / 2 - th / 2));
    this.tip.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }

  private hideTip(): void {
    this.tip.classList.remove('show');
  }

  // ───────────────────────────────────────────── drag & drop

  private bindGrid(): void {
    const { events, state } = this.ctx;
    const indexOf = (t: EventTarget | null) => {
      const s = (t as HTMLElement | null)?.closest?.<HTMLElement>('.tb-islot');
      return s ? Number(s.dataset.index) : -1;
    };

    this.grid.addEventListener('pointerover', (e) => {
      const i = indexOf(e.target);
      if (i < 0 || this.drag?.ghost) return;
      this.hoverIndex = i;
      const s = state.inventory.slots[i];
      if (s) this.showTip(s, this.slots[i]);
      else this.hideTip();
    });
    this.grid.addEventListener('pointerleave', () => {
      this.hoverIndex = -1;
      this.hideTip();
    });
    this.grid.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const i = indexOf(e.target);
      if (i >= 0 && state.inventory.slots[i]) {
        events.emit('ui:useSlot', { index: i });
        this.slots[i].animate([{ transform: 'scale(0.9)' }, { transform: 'scale(1)' }], { duration: 220, easing: 'ease-out' });
      }
    });
    this.grid.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const i = indexOf(e.target);
      if (i < 0) return;
      this.drag = { from: i, x: e.clientX, y: e.clientY, ghost: null, pointer: e.pointerId };
    });
    window.addEventListener('pointermove', (e) => {
      const d = this.drag;
      if (!d || e.pointerId !== d.pointer) return;
      if (!d.ghost) {
        if (Math.hypot(e.clientX - d.x, e.clientY - d.y) < 5) return;
        const s = state.inventory.slots[d.from];
        if (!s) { this.drag = null; return; }
        d.ghost = el('div', 'tb-drag-ghost', `${itemIconImg(s.item)}${s.count > 1 ? `<span>${s.count}</span>` : ''}`);
        this.root.appendChild(d.ghost);
        this.slots[d.from].classList.add('dragging');
        this.frame.classList.add('dragging');
        this.hideTip();
      }
      d.ghost.style.transform = `translate(${e.clientX}px, ${e.clientY}px)`;
      const over = indexOf(document.elementFromPoint(e.clientX, e.clientY));
      this.slots.forEach((s, i) => toggle(s, 'drop', i === over && i !== d.from));
      const outside = !this.frame.contains(document.elementFromPoint(e.clientX, e.clientY));
      toggle(d.ghost, 'discard', outside);
    });
    window.addEventListener('pointerup', (e) => {
      const d = this.drag;
      if (!d || e.pointerId !== d.pointer) return;
      if (!d.ghost) {
        // Plain click: select hotbar slots.
        if (d.from < 6) events.emit('ui:selectSlot', { index: d.from });
        this.drag = null;
        return;
      }
      const target = document.elementFromPoint(e.clientX, e.clientY);
      const to = indexOf(target);
      if (to >= 0 && to !== d.from) events.emit('ui:moveSlot', { from: d.from, to });
      else if (to < 0 && !this.frame.contains(target)) events.emit('ui:dropSlot', { index: d.from });
      this.cancelDrag();
    });
  }

  private cancelDrag(): void {
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    d.ghost?.remove();
    this.frame.classList.remove('dragging');
    this.slots.forEach((s) => s.classList.remove('dragging', 'drop'));
  }
}
