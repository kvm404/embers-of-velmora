import type { GameContext } from '../core/Game';
import type { System } from '../core/System';
import type { THREEVec } from '../core/Events';
import type { PlayerController } from '../player/PlayerController';
import { ITEMS, type ItemId } from './Items';
import type { Survival } from './Survival';
import type { Quests } from './Quests';

/** True when the page was opened with `?dev`. */
export const DEV = typeof location !== 'undefined' && new URLSearchParams(location.search).has('dev');

/**
 * Debug cheats, only active with `?dev` in the URL. Exposes `window.__dev`
 * and a small panel (toggle with the backquote key):
 *   __dev.giveAll()            one of every tool/placeable, stacks of resources and food
 *   __dev.give(item, n)
 *   __dev.setTime(hours)
 *   __dev.teleport(name)       any landmark or story point (see __dev.places())
 *   __dev.god(on?)             no damage or drain
 *   __dev.noclip(on?)
 */
export class DevTools implements System {
  readonly name = 'dev';
  private ctx!: GameContext;
  private panel: HTMLElement | null = null;

  init(ctx: GameContext): void {
    this.ctx = ctx;
    if (!DEV) return;
    const api = {
      giveAll: () => this.giveAll(),
      give: (item: ItemId, n = 1) => this.give(item, n),
      setTime: (h: number) => this.setTime(h),
      teleport: (name: string) => this.teleport(name),
      places: () => Object.keys(this.places()),
      god: (on?: boolean) => this.setGod(on),
      noclip: (on?: boolean) => this.setNoclip(on),
    };
    (window as unknown as { __dev: typeof api }).__dev = api;
    this.buildPanel();
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Backquote' && this.panel) this.panel.style.display = this.panel.style.display === 'none' ? 'flex' : 'none';
    });
  }

  give(item: ItemId, n = 1): void {
    if (!ITEMS[item]) return;
    this.ctx.events.emit('inventory:add', { item, count: n });
  }

  giveAll(): void {
    for (const def of Object.values(ITEMS)) {
      if (def.category === 'quest' || def.id === 'water_flask') continue;
      const n = def.category === 'resource' ? Math.min(def.stack, 30) : def.category === 'food' ? Math.min(def.stack, 5) : 1;
      this.give(def.id, n);
    }
  }

  setTime(hours: number): void {
    const t = this.ctx.state.time;
    t.hours = ((hours % 24) + 24) % 24;
  }

  places(): Record<string, THREEVec> {
    const out: Record<string, THREEVec> = { ...this.ctx.world.landmarks };
    const q = this.ctx.get<Quests>('quests');
    if (q) Object.assign(out, q.pointsOfInterest());
    return out;
  }

  teleport(name: string): boolean {
    const p = this.places()[name];
    const pc = this.ctx.get<PlayerController>('player');
    if (!p || !pc) return false;
    const { world, state } = this.ctx;
    // Stand a couple of metres off the point, facing it.
    const x = p.x + 2.5, z = p.z + 2.5;
    pc.teleport(x, Math.max(world.heightAt(x, z), world.seaLevel) + 0.2, z);
    state.player.yaw = Math.atan2(x - p.x, z - p.z);
    state.player.pitch = -0.15;
    return true;
  }

  setGod(on?: boolean): boolean {
    const s = this.ctx.get<Survival>('survival');
    if (!s) return false;
    s.god = on ?? !s.god;
    return s.god;
  }

  setNoclip(on?: boolean): boolean {
    const pc = this.ctx.get<PlayerController>('player');
    if (!pc) return false;
    pc.noclip = on ?? !pc.noclip;
    return pc.noclip;
  }

  private buildPanel(): void {
    const el = document.createElement('div');
    el.className = 'dev-panel';
    el.style.cssText = 'position:fixed;top:8px;right:8px;z-index:9999;background:rgba(10,14,18,.85);color:#dde;'
      + 'font:12px/1.4 ui-monospace,monospace;padding:8px;border-radius:6px;display:none;flex-direction:column;gap:4px;pointer-events:auto;max-width:220px';
    const btn = (label: string, fn: () => unknown) => {
      const b = document.createElement('button');
      b.textContent = label;
      b.style.cssText = 'font:inherit;padding:2px 6px;cursor:pointer';
      b.addEventListener('click', (e) => { e.stopPropagation(); const r = fn(); if (typeof r === 'boolean') b.dataset.on = String(r); });
      return b;
    };
    const title = document.createElement('div');
    title.textContent = 'DEV  (` to hide)';
    el.append(title, btn('Give all items', () => this.giveAll()), btn('Give 3 sun shards', () => this.give('sun_shard', 3)));
    el.append(btn('God mode', () => this.setGod()), btn('Noclip', () => this.setNoclip()));
    const time = document.createElement('div');
    for (const h of [6, 12, 18, 21, 0]) time.append(btn(`${h}h`, () => this.setTime(h)));
    el.append(time);
    const sel = document.createElement('select');
    sel.style.font = 'inherit';
    const refresh = () => {
      sel.innerHTML = '';
      for (const k of Object.keys(this.places())) sel.append(new Option(k, k));
    };
    refresh();
    el.append(sel, btn('Teleport', () => this.teleport(sel.value)));
    this.ctx.uiRoot.appendChild(el);
    this.panel = el;
  }
}
