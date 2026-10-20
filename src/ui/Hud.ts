import './styles/hud.css';
import type { GameContext } from '../core/Game';
import type { System } from '../core/System';
import { ITEMS, wearLeft, type ItemId } from '../gameplay/Items';
import { el, esc, renderWear, setText, splitAction, toggle } from './dom';
import { glyph, itemIconImg, preloadItemIcons } from './icons';
import { getModals } from './Modals';

type GaugeKey = 'health' | 'hunger' | 'thirst';

interface Gauge {
  root: HTMLElement;
  arc: SVGCircleElement;
  last: number;
}

const ARC = 82; // % of the ring used by the gauge (gap at the bottom)
const COMPASS_SPAN = 150; // degrees visible in the strip

/**
 * In-game heads-up display: vitals, hotbar, crosshair & prompt, compass,
 * quest tracker, day dial, toasts, pickup feed, lore cards and screen FX.
 * Reads ctx.state every frame but only touches the DOM when values change.
 */
export class Hud implements System {
  readonly name = 'hud';
  private ctx!: GameContext;
  private root!: HTMLElement;
  /** Photo mode (H). */
  private hidden = false;
  private gauges = {} as Record<GaugeKey, Gauge>;
  private stamina!: { root: HTMLElement; arc: SVGCircleElement; last: number; hideAt: number };
  private breath!: { root: HTMLElement; arc: SVGCircleElement; last: number };
  private saved!: HTMLElement;
  private savedTimer = 0;
  private momentEl!: HTMLElement;
  private momentTimer = 0;
  private torchSig = '';
  private slots: HTMLElement[] = [];
  private slotSig = '';
  private selected = -1;
  private itemName!: HTMLElement;
  private itemNameTimer = 0;
  private cross!: HTMLElement;
  private prompt!: HTMLElement;
  private promptLabel!: HTMLElement;
  private promptAction!: HTMLElement;
  private promptHint!: HTMLElement;
  private promptBar!: HTMLElement;
  private promptBarFill!: HTMLElement;
  private promptSig = '';
  private compassTrack!: HTMLElement;
  private compassW = 0;
  private wp!: HTMLElement;
  private wpDist!: HTMLElement;
  private clockSun!: HTMLElement;
  private clockDay!: HTMLElement;
  private clockPhase!: HTMLElement;
  private clockSig = '';
  private quest!: HTMLElement;
  private questTitle!: HTMLElement;
  private questObjective!: HTMLElement;
  private questShards!: HTMLElement;
  private questSig = '';
  private toasts!: HTMLElement;
  private feed!: HTMLElement;
  private feedRows = new Map<ItemId, { row: HTMLElement; count: number; timer: number }>();
  private lore!: HTMLElement;
  private loreTimer = 0;
  private fxDamage!: HTMLElement;
  private fxLow!: HTMLElement;
  private fxWater!: HTMLElement;
  private fps!: HTMLElement;
  private fpsFrames = 0;
  private fpsTime = 0;
  private pollT = 0;

  init(ctx: GameContext): void {
    this.ctx = ctx;
    preloadItemIcons();
    this.build();
    const ev = ctx.events;
    ev.on('inventory:changed', () => this.refreshHotbar(true));
    ev.on('player:damaged', ({ amount }) => this.flashDamage(amount));
    ev.on('toast', ({ text, kind }) => this.toast(text, kind ?? 'info'));
    ev.on('item:pickup', ({ item, count }) => this.pickup(item, count));
    ev.on('lore:found', ({ title, text }) => this.showLore(title, text));
    ev.on('quest:updated', () => this.refreshQuest(true));
    // Gameplay already toasts crafting and quest completion; we only animate the tracker.
    ev.on('game:saved', () => this.flashSaved());
    ev.on('game:loaded', () => this.onLoaded());
    ev.on('player:oxygen', ({ low }) => toggle(this.breath.root, 'crit', low));
    ev.on('shard:collected', ({ total }) => this.moment('shard', 'Sun Shard recovered', `${Math.min(total, 3)} of 3`, total));
    ev.on('beacon:lit', () => this.moment('beacon', 'The Beacon burns', 'Its light climbs into the sky'));
    ev.on('rescue:ship', () => this.moment('ship', 'A sail on the horizon', 'A ship is turning toward Velmora'));
    ev.on('ui:modal', ({ open }) => toggle(this.root, 'modal', open));
    ev.on('player:respawn', () => this.fxDamage.getAnimations().forEach((a) => a.cancel()));
    // A card frozen behind the death screen shouldn't come back (and claim E) after respawn.
    ev.on('player:died', () => this.hideLore());
    window.addEventListener('resize', () => this.measure());
  }

  // ───────────────────────────────────────────────────────── build

  private build(): void {
    const root = (this.root = el('div', 'tb-hud'));
    root.setAttribute('aria-hidden', 'true');

    // Screen effects sit underneath everything else.
    this.fxWater = el('div', 'tb-fx tb-fx-water');
    this.fxLow = el('div', 'tb-fx tb-fx-low');
    this.fxDamage = el('div', 'tb-fx tb-fx-damage');

    // Compass.
    const compass = el('div', 'tb-compass');
    const track = (this.compassTrack = el('div', 'tb-compass-track'));
    const labels: Record<number, string> = { 0: 'N', 45: 'NE', 90: 'E', 135: 'SE', 180: 'S', 225: 'SW', 270: 'W', 315: 'NW' };
    let ticks = '';
    for (let d = -180; d <= 540; d += 5) {
      const n = ((d % 360) + 360) % 360;
      const pos = `left:calc(var(--ppd) * ${d + 180})`;
      if (labels[n] !== undefined) {
        ticks += `<span class="tb-ctick label ${n % 90 === 0 ? 'card' : ''}" style="${pos}">${labels[n]}</span>`;
      } else {
        ticks += `<span class="tb-ctick ${n % 15 === 0 ? 'mid' : ''}" style="${pos}"></span>`;
      }
    }
    track.innerHTML = ticks;
    this.wp = el('div', 'tb-compass-wp', `${glyph('diamond')}<span></span>`);
    this.wpDist = this.wp.querySelector('span')!;
    compass.append(el('div', 'tb-compass-band'), track, this.wp, el('div', 'tb-compass-needle'));

    // Day dial + quest tracker (top right).
    const clock = el('div', 'tb-clock');
    clock.innerHTML = `
      <div class="tb-clock-dial">
        <svg viewBox="0 0 64 36" aria-hidden="true"><path d="M4 32a28 28 0 0 1 56 0" class="arc"/><path d="M1 32.5h62" class="horizon"/></svg>
        <div class="tb-clock-body"></div>
      </div>
      <div class="tb-clock-text"><div class="tb-clock-day"></div><div class="tb-clock-phase"></div></div>`;
    this.clockSun = clock.querySelector('.tb-clock-body')!;
    this.clockDay = clock.querySelector('.tb-clock-day')!;
    this.clockPhase = clock.querySelector('.tb-clock-phase')!;

    const quest = (this.quest = el('div', 'tb-quest'));
    quest.innerHTML = `
      <div class="tb-quest-eyebrow">${glyph('diamond')}<span>Quest</span></div>
      <div class="tb-quest-title"></div>
      <div class="tb-quest-objective"></div>
      <div class="tb-quest-shards"></div>`;
    this.questTitle = quest.querySelector('.tb-quest-title')!;
    this.questObjective = quest.querySelector('.tb-quest-objective')!;
    this.questShards = quest.querySelector('.tb-quest-shards')!;
    const topRight = el('div', 'tb-topright');
    topRight.append(clock, quest);

    // Crosshair, stamina ring and interaction prompt.
    this.cross = el('div', 'tb-cross', '<i class="dot"></i><i class="ring"></i>');
    const st = el('div', 'tb-stamina');
    st.innerHTML = `<svg viewBox="0 0 40 40"><circle class="track" cx="20" cy="20" r="16" pathLength="100"/><circle class="val" cx="20" cy="20" r="16" pathLength="100"/></svg>${glyph('stamina')}`;
    this.stamina = { root: st, arc: st.querySelector('.val')!, last: -1, hideAt: 0 };
    const br = el('div', 'tb-breath');
    br.innerHTML = `<svg viewBox="0 0 40 40"><circle class="track" cx="20" cy="20" r="16" pathLength="100"/><circle class="val" cx="20" cy="20" r="16" pathLength="100"/></svg>${glyph('bubbles')}`;
    this.breath = { root: br, arc: br.querySelector('.val')!, last: -1 };

    const prompt = (this.prompt = el('div', 'tb-prompt'));
    prompt.innerHTML = `
      <div class="tb-prompt-label"></div>
      <div class="tb-prompt-action"></div>
      <div class="tb-prompt-hint"></div>
      <div class="tb-prompt-bar"><i></i></div>`;
    this.promptLabel = prompt.querySelector('.tb-prompt-label')!;
    this.promptAction = prompt.querySelector('.tb-prompt-action')!;
    this.promptHint = prompt.querySelector('.tb-prompt-hint')!;
    this.promptBar = prompt.querySelector('.tb-prompt-bar')!;
    this.promptBarFill = this.promptBar.querySelector('i')!;

    // Vitals.
    const vitals = el('div', 'tb-vitals');
    const defs: Array<[GaugeKey, string, string]> = [
      ['health', 'heart', 'Health'], ['hunger', 'hunger', 'Hunger'], ['thirst', 'thirst', 'Thirst'],
    ];
    for (const [key, icon, label] of defs) {
      const g = el('div', `tb-gauge ${key}`);
      g.innerHTML = `
        <svg viewBox="0 0 48 48">
          <circle class="ticks" cx="24" cy="24" r="22.5"/>
          <circle class="track" cx="24" cy="24" r="18.5" pathLength="100"/>
          <circle class="val" cx="24" cy="24" r="18.5" pathLength="100"/>
        </svg>${glyph(icon)}<span class="tb-gauge-label">${label}</span>`;
      vitals.append(g);
      this.gauges[key] = { root: g, arc: g.querySelector('.val')!, last: -1 };
    }

    // Hotbar.
    const hotbar = el('div', 'tb-hotbar');
    for (let i = 0; i < 6; i++) {
      const s = el('button', 'tb-slot');
      s.type = 'button';
      s.innerHTML = `<span class="key">${i + 1}</span><span class="icon"></span><span class="count"></span><span class="tb-wear"><i></i></span>`;
      s.addEventListener('click', () => this.ctx.events.emit('ui:selectSlot', { index: i }));
      hotbar.append(s);
      this.slots.push(s);
    }
    this.itemName = el('div', 'tb-itemname');
    const bottom = el('div', 'tb-bottom');
    bottom.append(this.itemName, hotbar);

    this.toasts = el('div', 'tb-toasts');
    this.feed = el('div', 'tb-feed');
    this.lore = el('div', 'tb-lore');
    this.fps = el('div', 'tb-fps');
    this.saved = el('div', 'tb-saved', `${glyph('quill')}<span>Saved</span>`);
    this.momentEl = el('div', 'tb-moment');

    root.append(
      this.fxWater, this.fxLow, this.fxDamage,
      compass, topRight, this.cross, st, br, prompt, vitals, bottom,
      this.toasts, this.feed, this.lore, this.momentEl, this.saved, this.fps,
    );
    this.ctx.uiRoot.appendChild(root);
    this.measure();
    this.refreshHotbar(true);
    this.refreshQuest(false);
  }

  private measure(): void {
    const band = this.root.querySelector<HTMLElement>('.tb-compass')!;
    this.compassW = band.getBoundingClientRect().width || 520;
    band.style.setProperty('--ppd', `${this.compassW / COMPASS_SPAN}px`);
  }

  // ───────────────────────────────────────────────────────── per frame

  update(dt: number): void {
    const { state } = this.ctx;
    const m = getModals(this.ctx);
    // H toggles a clean view for screenshots (the arms hide too).
    if (state.started && !m.isOpen() && this.ctx.input.wasPressed('hud')) {
      this.hidden = !this.hidden;
      this.ctx.events.emit('ui:hud', { visible: !this.hidden });
    }
    const visible = state.started && !this.hidden && !m.isOpen('title') && !m.isOpen('death') && !m.isOpen('win') && !m.isOpen('rescue');
    toggle(this.root, 'show', visible);
    this.updateFps(dt);
    // E (the key that read it) closes the lore card. Interaction skips E while this is set.
    if (state.loreOpen && this.ctx.input.enabled && this.ctx.input.wasPressed('interact')) this.hideLore();
    if (!visible) {
      state.loreOpen = false;
      return;
    }
    if (this.compassW === 0) this.measure();

    const s = state.survival;
    this.setGauge('health', s.health / (s.maxHealth || 100));
    this.setGauge('hunger', s.hunger / 100);
    this.setGauge('thirst', s.thirst / 100);
    this.updateStamina(s.stamina / (s.maxStamina || 100));
    this.updateBreath(s.oxygen / (s.maxOxygen || 100), state.player.underwater);

    const hp = s.health / (s.maxHealth || 100);
    const low = state.player.alive && hp < 0.3;
    toggle(this.fxLow, 'on', low);
    if (low) this.fxLow.style.setProperty('--low', (1 - hp / 0.3).toFixed(2));
    toggle(this.fxWater, 'on', state.player.underwater);

    this.updateCompass();
    this.updatePrompt();
    this.updateClock();

    this.pollT -= dt;
    if (this.pollT <= 0) {
      this.pollT = 0.25;
      this.refreshHotbar(false);
      this.refreshQuest(false);
    }
    if (state.inventory.selected !== this.selected) this.refreshHotbar(true);

    if (this.itemNameTimer > 0) {
      this.itemNameTimer -= dt;
      if (this.itemNameTimer <= 0) this.itemName.classList.remove('show');
    }
    if (this.savedTimer > 0) {
      this.savedTimer -= dt;
      if (this.savedTimer <= 0) this.saved.classList.remove('show');
    }
    if (this.momentTimer > 0) {
      this.momentTimer -= dt;
      if (this.momentTimer <= 0) this.momentEl.classList.remove('show');
    }
    this.updateTorch();
    if (this.loreTimer > 0) {
      this.loreTimer -= dt;
      if (this.loreTimer <= 0) this.lore.classList.remove('show');
    }
    state.loreOpen = this.loreTimer > 0;
    for (const [id, f] of this.feedRows) {
      f.timer -= dt;
      if (f.timer <= 0 && !f.row.classList.contains('out')) {
        f.row.classList.add('out');
        setTimeout(() => f.row.remove(), 400);
        this.feedRows.delete(id);
      }
    }
  }

  private setGauge(key: GaugeKey, v: number): void {
    const g = this.gauges[key];
    const q = Math.round(Math.max(0, Math.min(1, v)) * 200) / 200;
    if (q === g.last) return;
    g.last = q;
    g.arc.style.strokeDasharray = `${(q * ARC).toFixed(2)} 100`;
    toggle(g.root, 'crit', q < 0.25);
    toggle(g.root, 'low', q < 0.5);
  }

  private updateStamina(v: number): void {
    const st = this.stamina;
    const q = Math.round(Math.max(0, Math.min(1, v)) * 200) / 200;
    const now = performance.now();
    if (q < 0.995) st.hideAt = now + 900;
    toggle(st.root, 'show', now < st.hideAt);
    if (q === st.last) return;
    st.last = q;
    st.arc.style.strokeDasharray = `${(q * 100).toFixed(2)} 100`;
    toggle(st.root, 'crit', q < 0.2);
  }

  /** Breath ring (left of the crosshair): shown underwater or while refilling; pulses when low. */
  private updateBreath(v: number, under: boolean): void {
    const b = this.breath;
    const q = Number.isFinite(v) ? Math.round(Math.max(0, Math.min(1, v)) * 200) / 200 : 1;
    toggle(b.root, 'show', under || q < 0.995);
    if (q === b.last) return;
    b.last = q;
    b.arc.style.strokeDasharray = `${(q * 100).toFixed(2)} 100`;
    if (q >= 0.3) toggle(b.root, 'crit', false);
    else toggle(b.root, 'crit', true);
  }

  /** Lit torch: the torch slot glows like an ember. */
  private updateTorch(): void {
    const { player, inventory } = this.ctx.state;
    const sig = player.torchLit ? String(inventory.slots.findIndex((x, i) => i < 6 && x?.item === 'torch')) : '';
    if (sig === this.torchSig) return;
    this.torchSig = sig;
    this.slots.forEach((slot, i) => toggle(slot, 'lit', sig !== '' && String(i) === sig));
  }

  private updateCompass(): void {
    const { state } = this.ctx;
    const ppd = this.compassW / COMPASS_SPAN;
    // Yaw 0 looks toward -z (north); heading grows clockwise (east = +x).
    const heading = ((((-state.player.yaw * 180) / Math.PI) % 360) + 360) % 360;
    this.compassTrack.style.transform = `translateX(${(this.compassW / 2 - (heading + 180) * ppd).toFixed(1)}px)`;

    const w = state.quest.waypoint;
    if (!w) {
      toggle(this.wp, 'show', false);
      return;
    }
    const p = state.player.position;
    const dx = w.x - p.x;
    const dz = w.z - p.z;
    const bearing = (Math.atan2(dx, -dz) * 180) / Math.PI;
    let rel = bearing - heading;
    rel = ((rel + 540) % 360) - 180;
    const half = COMPASS_SPAN / 2 - 4;
    const clamped = Math.max(-half, Math.min(half, rel));
    this.wp.style.transform = `translateX(${(this.compassW / 2 + clamped * ppd).toFixed(1)}px)`;
    toggle(this.wp, 'show', true);
    toggle(this.wp, 'edge', Math.abs(rel) > half);
    const d = Math.hypot(dx, dz);
    setText(this.wpDist, d < 1000 ? `${Math.round(d)} m` : `${(d / 1000).toFixed(1)} km`);
  }

  private updatePrompt(): void {
    const it = this.ctx.state.interaction;
    const has = !!it.label;
    toggle(this.cross, 'target', has);
    toggle(this.prompt, 'show', has);
    if (!has) return;
    const sig = `${it.label}|${it.action}|${it.hint}`;
    if (sig !== this.promptSig) {
      this.promptSig = sig;
      setText(this.promptLabel, it.label ?? '');
      if (it.action) {
        const { key, text } = splitAction(it.action);
        this.promptAction.innerHTML = key ? `<kbd>${esc(key)}</kbd><span>${esc(text)}</span>` : `<span>${esc(text)}</span>`;
      } else this.promptAction.innerHTML = '';
      setText(this.promptHint, it.hint ?? '');
      toggle(this.promptHint, 'show', !!it.hint);
    }
    const hasBar = it.health !== null && it.health !== undefined;
    toggle(this.promptBar, 'show', hasBar);
    if (hasBar) this.promptBarFill.style.transform = `scaleX(${Math.max(0, Math.min(1, it.health!)).toFixed(3)})`;
  }

  private updateClock(): void {
    const t = this.ctx.state.time;
    const h = ((t.hours % 24) + 24) % 24;
    const phase = h < 5 ? 'Night' : h < 7 ? 'Dawn' : h < 11.5 ? 'Morning' : h < 14 ? 'Midday' : h < 17.5 ? 'Afternoon' : h < 19.5 ? 'Dusk' : 'Night';
    const isDay = h >= 6 && h < 18.5;
    // Sun travels 6→18 h across the arc; moon travels 18→6 h.
    const f = isDay ? (h - 6) / 12.5 : (((h - 18.5 + 24) % 24) / 11.5);
    const a = Math.PI * (1 - Math.max(0, Math.min(1, f)));
    const x = 50 + Math.cos(a) * 44;
    const y = 88 - Math.sin(a) * 78;
    this.clockSun.style.left = `${x.toFixed(1)}%`;
    this.clockSun.style.top = `${y.toFixed(1)}%`;
    const sig = `${t.day}|${phase}|${isDay}`;
    if (sig === this.clockSig) return;
    this.clockSig = sig;
    this.clockSun.innerHTML = glyph(isDay ? 'sun' : 'moon');
    toggle(this.clockSun, 'night', !isDay);
    setText(this.clockDay, `Day ${t.day}`);
    setText(this.clockPhase, phase);
  }

  private updateFps(dt: number): void {
    const show = this.ctx.state.settings.showFps;
    toggle(this.fps, 'show', show);
    if (!show) return;
    this.fpsFrames++;
    this.fpsTime += dt;
    if (this.fpsTime >= 0.5) {
      setText(this.fps, `${Math.round(this.fpsFrames / this.fpsTime)} FPS`);
      this.fpsFrames = 0;
      this.fpsTime = 0;
    }
  }

  // ───────────────────────────────────────────────────────── hotbar & quest

  private refreshHotbar(force: boolean): void {
    const inv = this.ctx.state.inventory;
    let sig = '';
    for (let i = 0; i < 6; i++) {
      const s = inv.slots[i];
      sig += s ? `${s.item}:${s.count}:${s.durability ?? ''},` : '-,';
    }
    if (!force && sig === this.slotSig && inv.selected === this.selected) return;
    const changedSel = inv.selected !== this.selected;
    this.slotSig = sig;
    this.selected = inv.selected;
    for (let i = 0; i < 6; i++) {
      const s = inv.slots[i];
      const slot = this.slots[i];
      const icon = slot.querySelector<HTMLElement>('.icon')!;
      const want = s ? s.item : '';
      if (icon.dataset.item !== want) {
        icon.dataset.item = want;
        icon.innerHTML = s ? itemIconImg(s.item) : '';
      }
      setText(slot.querySelector<HTMLElement>('.count')!, s && s.count > 1 ? String(s.count) : '');
      renderWear(slot, s ? wearLeft(s) : null);
      toggle(slot, 'sel', i === inv.selected);
      toggle(slot, 'empty', !s);
    }
    if (changedSel) {
      const s = inv.slots[inv.selected];
      if (s) {
        setText(this.itemName, ITEMS[s.item]?.name ?? s.item);
        this.itemName.classList.add('show');
        this.itemNameTimer = 1.6;
      } else this.itemName.classList.remove('show');
    }
  }

  private refreshQuest(animate: boolean): void {
    const q = this.ctx.state.quest;
    const sig = `${q.id}|${q.title}|${q.objective}|${q.shards}`;
    if (sig === this.questSig && !animate) return;
    const changed = sig !== this.questSig && this.questSig !== '';
    this.questSig = sig;
    setText(this.questTitle, q.title);
    setText(this.questObjective, q.objective);
    if (q.shards > 0 || q.id.includes('shard') || q.id.includes('beacon')) {
      let pips = '';
      for (let i = 0; i < 3; i++) pips += `<i class="${i < q.shards ? 'on' : ''}">${glyph('shard')}</i>`;
      this.questShards.innerHTML = `${pips}<span>${q.shards} / 3 Sun Shards</span>`;
      this.questShards.classList.add('show');
    } else this.questShards.classList.remove('show');
    if (animate || changed) {
      this.quest.classList.remove('updated');
      void this.quest.offsetWidth;
      this.quest.classList.add('updated');
    }
  }

  // ───────────────────────────────────────────────────────── transient messages

  private toast(text: string, kind: 'info' | 'good' | 'warn' | 'bad'): void {
    const t = el('div', `tb-toast ${kind}`, `<i></i><span>${esc(text)}</span>`);
    this.toasts.prepend(t);
    while (this.toasts.children.length > 4) this.toasts.lastElementChild!.remove();
    setTimeout(() => t.classList.add('out'), 3600);
    setTimeout(() => t.remove(), 4100);
  }

  private pickup(item: ItemId, count: number): void {
    const existing = this.feedRows.get(item);
    if (existing) {
      existing.count += count;
      existing.timer = 3.2;
      existing.row.querySelector('.n')!.textContent = `+${existing.count}`;
      existing.row.classList.remove('bump');
      void existing.row.offsetWidth;
      existing.row.classList.add('bump');
      return;
    }
    const row = el('div', 'tb-pickup', `<span class="n">+${count}</span>${itemIconImg(item)}<span class="name">${esc(ITEMS[item]?.name ?? item)}</span>`);
    this.feed.append(row);
    this.feedRows.set(item, { row, count, timer: 3.2 });
    while (this.feed.children.length > 5) this.feed.firstElementChild!.remove();
  }

  private showLore(title: string, text: string): void {
    this.lore.innerHTML = `
      <div class="tb-lore-eyebrow">${glyph('scroll')}<span>Lore discovered</span></div>
      <h3>${esc(title)}</h3>
      <p>${esc(text)}</p>
      <div class="tb-lore-foot">Recorded in your journal <kbd>J</kbd><span class="sep"></span>Close <kbd>E</kbd></div>`;
    this.momentEl.classList.remove('show');
    this.momentTimer = 0;
    this.lore.classList.remove('show');
    void this.lore.offsetWidth;
    this.lore.classList.add('show');
    this.loreTimer = Math.min(14, 6 + text.length / 30);
  }

  private hideLore(): void {
    this.loreTimer = 0;
    this.lore.classList.remove('show');
    this.ctx.state.loreOpen = false;
  }

  private flashSaved(): void {
    this.saved.classList.remove('show');
    void this.saved.offsetWidth;
    this.saved.classList.add('show');
    this.savedTimer = 2.4;
  }

  /** Story beats (shards, beacon, ship): a gilded banner under the compass. */
  private moment(kind: 'shard' | 'beacon' | 'ship', title: string, sub: string, shards = 0): void {
    let pips = '';
    if (kind === 'shard') for (let i = 0; i < 3; i++) pips += `<i class="${i < shards ? 'on' : ''}">${glyph('shard')}</i>`;
    const icon = kind === 'shard' ? 'shard' : kind === 'beacon' ? 'flame' : 'sail';
    this.momentEl.className = `tb-moment ${kind}`;
    this.momentEl.innerHTML = `
      <div class="tb-moment-icon">${glyph(icon)}</div>
      <h3>${esc(title)}</h3>
      <div class="tb-moment-rule"><i></i>${glyph('diamond')}<i></i></div>
      <p>${esc(sub)}</p>
      ${pips ? `<div class="tb-moment-pips">${pips}</div>` : ''}`;
    this.lore.classList.remove('show');
    this.loreTimer = 0;
    void this.momentEl.offsetWidth;
    this.momentEl.classList.add('show');
    this.momentTimer = kind === 'shard' ? 4.5 : 6;
  }

  /** New game or loaded save: drop transient messages and redraw from the fresh state. */
  private onLoaded(): void {
    this.feed.innerHTML = '';
    this.feedRows.clear();
    this.hideLore();
    this.momentEl.classList.remove('show');
    this.momentTimer = 0;
    this.fxDamage.getAnimations().forEach((a) => a.cancel());
    this.torchSig = '-';
    this.refreshHotbar(true);
    this.refreshQuest(false);
  }

  private flashDamage(amount: number): void {
    const strength = Math.min(1, 0.35 + amount / 30);
    this.fxDamage.animate(
      [{ opacity: strength }, { opacity: 0 }],
      { duration: 650 + amount * 12, easing: 'cubic-bezier(.2,.7,.3,1)' },
    );
  }
}
