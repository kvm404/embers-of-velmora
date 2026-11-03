import './styles/menus.css';
import * as THREE from 'three';
import type { GameContext } from '../core/Game';
import type { System } from '../core/System';
import type { Action } from '../core/Input';
import { QUALITY_PRESETS, dedicatedGpuTip, gpuInfo, saveQuality, type QualityLevel } from '../core/Quality';
import { el, esc, keyLabel, toggle } from './dom';
import { readSave } from '../core/legacyStorage';
import { brandIcon, glyph, sunOrnament } from './icons';
import { getModals, type Modals } from './Modals';
import { commitSettings, loadSettings } from './settings';
import { AUTHOR, AUTHOR_URL, AUTHOR_X, SUPPORT_URL } from '../credits';

/** Optional API implemented by gameplay's save system. Every call is guarded. */
interface SaveApi extends System {
  hasSave?(): boolean;
  /** Timestamp (ms) of the stored save. */
  savedAt?(): number | null;
  /** Loads the save; false when it is missing or corrupt (gameplay then resets to a fresh run). */
  continueGame?(): boolean | void | Promise<boolean | void>;
  newGame?(): void | Promise<void>;
  saveNow?(): boolean | void;
  /** Older name for saveNow (kept so either implementation works). */
  saveGame?(): void | Promise<void>;
  /** Optional: day stored in the save. Falls back to reading the save file. */
  savedDay?(): number | undefined;
}

const SAVE_KEY = 'velmora.save.v1';

const extLink = (href: string, label: string, inner: string) =>
  `<a class="tb-link" href="${href}" target="_blank" rel="noopener noreferrer" aria-label="${label}">${inner}</a>`;

/** Author link (X profile), shared by the title footer and the win credits. */
function authorLinks(): string {
  return extLink(AUTHOR_URL, `${AUTHOR} on X`, `${brandIcon('x')}@${AUTHOR_X}`);
}

/** Ko-fi tip jar link, shared by the title footer and the win credits. */
function supportLink(): string {
  return extLink(SUPPORT_URL, `Support ${AUTHOR} on Ko-fi`, `${brandIcon('kofi')}Support on Ko-fi`);
}

/** Day recorded in the save file, read defensively (format owned by gameplay/Save). */
function readSavedDay(): number | undefined {
  try {
    const raw = readSave(SAVE_KEY);
    const day = raw ? (JSON.parse(raw) as { data?: { save?: { time?: { day?: unknown } } } })?.data?.save?.time?.day : undefined;
    return typeof day === 'number' && Number.isFinite(day) ? Math.max(1, Math.floor(day)) : undefined;
  } catch {
    return undefined;
  }
}

function timeAgo(ms: number): string {
  const m = Math.max(0, Math.round((Date.now() - ms) / 60000));
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return d === 1 ? 'yesterday' : `${d} days ago`;
}

/** Optional API on gameplay's survival system for the death screen button. */
interface SurvivalApi extends System {
  respawn?(): void;
}

interface RunStats {
  gathered: number;
  crafted: number;
  creatures: number;
  lore: number;
  deaths: number;
  distance: number;
}

const freshStats = (): RunStats => ({ gathered: 0, crafted: 0, creatures: 0, lore: 0, deaths: 0, distance: 0 });

type Sheet = 'settings' | 'controls' | null;

const DEATH_LINES: Record<string, string> = {
  starvation: 'Hunger hollowed you out.',
  hunger: 'Hunger hollowed you out.',
  dehydration: 'The heat drank you dry.',
  thirst: 'The heat drank you dry.',
  drown: 'The sea kept what it took.',
  exhaustion: 'The current was stronger than you were.',
  food: 'Something you ate disagreed with you.',
  fall: 'The rocks were further down than they looked.',
  boar: 'A boar defended its ground.',
  stalker: 'Something with bright eyes found you in the dark.',
};

/**
 * Owns the start flow and every full-screen menu: title (with a cinematic
 * flyover), intro cards, pause, settings, controls, death and win screens.
 * main.ts skips its click-to-play fallback because this system is named 'menus'.
 */
export class Menus implements System {
  readonly name = 'menus';
  private ctx!: GameContext;
  private modals!: Modals;
  private stats: RunStats = freshStats();
  private lastPos = new THREE.Vector3();
  private hasLastPos = false;

  private title!: HTMLElement;
  private continueBtn!: HTMLButtonElement;
  private pause!: HTMLElement;
  private pauseEyebrow!: HTMLElement;
  private pauseQuest!: HTMLElement;
  private sheetEl!: HTMLElement;
  private sheet: Sheet = null;
  private settingsBody!: HTMLElement;
  private controlsBody!: HTMLElement;
  private reloadNote!: HTMLElement;
  private death!: HTMLElement;
  private win!: HTMLElement;
  private choice!: HTMLElement;
  private intro!: HTMLElement;
  private confirm!: HTMLElement;

  // flyover
  private flyT = Math.random() * 100;
  private readonly camTarget = new THREE.Vector3();
  private readonly camPos = new THREE.Vector3();
  private readonly lookAt = new THREE.Vector3(0, 32, -60);

  init(ctx: GameContext): void {
    this.ctx = ctx;
    this.modals = getModals(ctx);
    loadSettings(ctx);
    this.buildTitle();
    this.buildPause();
    this.buildSheet();
    this.buildDeath();
    this.buildWin();
    this.buildChoice();
    this.intro = el('div', 'tb-intro');
    ctx.uiRoot.appendChild(this.intro);

    this.modals.register({
      id: 'title', kind: 'screen', pauses: true, escClosable: true,
      show: () => this.showTitle(), hide: () => this.hideTitle(), back: () => this.closeSheet(),
    });
    this.modals.register({
      id: 'pause', kind: 'screen', pauses: true,
      show: () => this.showPause(), hide: () => this.hidePause(), back: () => this.closeSheet(),
    });
    this.modals.register({
      id: 'death', kind: 'screen', escClosable: false,
      show: () => this.showDeath(), hide: () => this.death.classList.remove('show'),
    });
    this.modals.register({
      id: 'win', kind: 'screen', pauses: true, escClosable: false,
      show: () => this.showWin(), hide: () => this.win.classList.remove('show'),
    });
    this.modals.register({
      id: 'rescue', kind: 'screen', pauses: true, escClosable: false,
      show: () => { this.choice.classList.add('show'); this.focusFirst(this.choice); },
      hide: () => this.choice.classList.remove('show'),
    });
    this.modals.onPauseRequest = () => this.modals.open('pause');

    const ev = ctx.events;
    ev.on('game:start', () => {
      // The smoke test starts the game directly; drop the title without re-locking.
      if (this.modals.isOpen('title')) this.modals.close('title', false);
    });
    ev.on('player:died', ({ cause }) => {
      this.stats.deaths++;
      this.deathCause = cause;
      this.modals.open('death');
    });
    ev.on('player:respawn', () => {
      if (this.modals.isOpen('death')) this.modals.close('death');
    });
    ev.on('rescue:offer', () => this.modals.open('rescue'));
    ev.on('game:win', () => this.modals.open('win'));
    ev.on('ui:modal', ({ open }) => { if (open) this.stopIntro(); });
    ev.on('item:pickup', ({ count }) => { this.stats.gathered += count; });
    ev.on('item:crafted', () => { this.stats.crafted++; });
    ev.on('creature:died', () => { this.stats.creatures++; });
    ev.on('lore:found', () => { this.stats.lore++; });

    this.modals.open('title');
  }

  private deathCause = '';

  private get saveApi(): SaveApi | undefined {
    return this.ctx.get<SaveApi>('save');
  }

  // ─────────────────────────────────────────────────────────── title

  private buildTitle(): void {
    const t = (this.title = el('div', 'tb-screen tb-title'));
    t.setAttribute('data-title-screen', '');
    t.innerHTML = `
      <div class="tb-title-scrim"></div>
      <div class="tb-title-col">
        <div class="tb-logo">
          ${sunOrnament('tb-ornament tb-logo-sun')}
          <h1 class="tb-logo-word" aria-label="Embers of Velmora"><small>Embers of</small><span>VELMORA</span></h1>
          <div class="tb-rule"><i></i>${glyph('diamond')}<i></i></div>
          <p class="tb-tagline">The sea took everything.<br>The island will decide what's left.</p>
        </div>
        <nav class="tb-menu" aria-label="Main menu">
          <button type="button" data-act="continue"><span class="lbl">Continue</span><small class="sub"></small></button>
          <button type="button" data-act="new"><span class="lbl">New Game</span></button>
          <button type="button" data-act="settings"><span class="lbl">Settings</span></button>
          <button type="button" data-act="controls"><span class="lbl">Controls</span></button>
        </nav>
      </div>
      <div class="tb-foot">
        <span class="tb-foot-left tb-author"><span>Made by ${AUTHOR}</span>${authorLinks()}${supportLink()}<span class="tb-ver">v0.1</span></span>
        <span class="tb-hints"><kbd>↑</kbd><kbd>↓</kbd> Select <kbd>Enter</kbd> Confirm <kbd>Esc</kbd> Back</span>
      </div>
      <div class="tb-confirm" role="dialog" aria-label="Start a new game">
        <div class="tb-confirm-card">
          <h3>Begin a new voyage?</h3>
          <p>Your saved island will be overwritten.</p>
          <div class="tb-confirm-row">
            <button type="button" class="tb-btn ghost" data-act="cancel-new">Keep my save</button>
            <button type="button" class="tb-btn" data-act="confirm-new">Start over</button>
          </div>
        </div>
      </div>`;
    this.continueBtn = t.querySelector('[data-act="continue"]')!;
    this.confirm = t.querySelector('.tb-confirm')!;
    t.addEventListener('click', (e) => {
      const act = (e.target as HTMLElement).closest<HTMLElement>('[data-act]')?.dataset.act;
      if (!act) return;
      if (act === 'continue') this.continueGame();
      else if (act === 'new') {
        if (this.saveApi?.hasSave?.()) {
          this.confirm.classList.add('show');
          this.confirm.querySelector<HTMLButtonElement>('[data-act="cancel-new"]')?.focus();
        }
        else this.newGame();
      } else if (act === 'confirm-new') {
        this.confirm.classList.remove('show');
        this.newGame();
      } else if (act === 'cancel-new') {
        this.confirm.classList.remove('show');
        t.querySelector<HTMLButtonElement>('[data-act="new"]')?.focus(); // keep keyboard focus on the menu
      }
      else if (act === 'settings' || act === 'controls') this.openSheet(act, t);
    });
    this.menuKeys(t, true);
  }

  private showTitle(): void {
    const { state, events } = this.ctx;
    state.started = false;
    // Quitting while submerged: the title flyover isn't underwater (tint, muffling, heartbeat).
    // Physics recomputes this as soon as a run resumes.
    if (state.player.underwater) {
      state.player.underwater = false;
      events.emit('player:underwater', { value: false });
    }
    if (!this.title.isConnected) this.ctx.uiRoot.appendChild(this.title);
    this.syncContinue();
    this.confirm.classList.remove('show');
    requestAnimationFrame(() => this.title.classList.add('show'));
    this.focusFirst(this.title);
  }

  /** Continue is only live with a save. Re-checked while the title is open: the save system may load late. */
  private syncContinue(): void {
    let hasSave = false;
    let day: number | undefined;
    let at: number | null | undefined;
    try {
      const api = this.saveApi;
      hasSave = !!api?.hasSave?.();
      if (hasSave) {
        day = api?.savedDay?.() ?? readSavedDay();
        at = api?.savedAt?.();
      }
    } catch (err) { console.warn('[menus] save query failed', err); }
    const parts = [day ? `Day ${day}` : '', at ? timeAgo(at) : ''].filter(Boolean);
    const sub = hasSave ? (parts.length ? parts.join(' · ') : 'Resume your voyage') : 'No voyage saved';
    if (this.continueBtn.disabled === !hasSave && this.continueBtn.dataset.sub === sub) return;
    const wasDisabled = this.continueBtn.disabled;
    this.continueBtn.disabled = !hasSave;
    this.continueBtn.dataset.sub = sub;
    // A save that appears after the title opened should become the default choice.
    const active = document.activeElement;
    if (wasDisabled && hasSave && !this.sheet && (active === document.body || this.title.contains(active))) this.continueBtn.focus({ preventScroll: true });
    this.continueBtn.querySelector('.sub')!.textContent = sub;
  }

  private hideTitle(): void {
    this.closeSheet();
    this.title.classList.remove('show');
  }

  private async newGame(): Promise<void> {
    const { input } = this.ctx;
    input.lock(); // must run inside the click gesture
    try { await this.saveApi?.newGame?.(); } catch (err) { console.error('[menus] newGame failed', err); }
    this.stats = freshStats();
    this.begin(true);
  }

  private async continueGame(): Promise<void> {
    if (this.continueBtn.disabled) return;
    this.ctx.input.lock();
    let ok: boolean | void = true;
    try { ok = await this.saveApi?.continueGame?.(); } catch (err) { console.error('[menus] continueGame failed', err); ok = false; }
    if (ok === false) {
      // Gameplay resets to a fresh run when the save can't be read; start it properly.
      this.stats = freshStats();
      this.begin(true);
      this.ctx.events.emit('toast', { text: 'That voyage could not be recovered. A new one begins.', kind: 'warn' });
      return;
    }
    this.begin(false);
  }

  private begin(intro: boolean): void {
    const { state, events, input } = this.ctx;
    state.started = true;
    this.hasLastPos = false;
    this.modals.close('title', false);
    state.paused = false;
    input.lock();
    events.emit('game:start', {});
    this.playIntro(intro);
  }

  private playIntro(full: boolean): void {
    const day = this.ctx.state.time.day;
    this.intro.innerHTML = full
      ? `<div class="tb-intro-card">
           <div class="tb-intro-day">Day ${day}</div>
           <p class="l1">The storm is gone.</p>
           <p class="l2">So is the ship.</p>
           <p class="l3">Mother\u2019s compass is still pointing at the mountain.</p>
         </div>`
      : `<div class="tb-intro-card short"><div class="tb-intro-day">Day ${day}</div></div>`;
    this.intro.className = `tb-intro ${full ? 'full' : 'short'}`;
    void this.intro.offsetWidth;
    this.intro.classList.add('play');
    const total = full ? 10400 : 2600;
    window.clearTimeout(this.introTimer);
    this.introTimer = window.setTimeout(() => this.stopIntro(), total);
  }

  private introTimer = 0;

  /** Drop the intro card (it finished, or a panel/pause opened on top of it). */
  private stopIntro(): void {
    window.clearTimeout(this.introTimer);
    this.intro.className = 'tb-intro';
    this.intro.innerHTML = '';
  }

  // ─────────────────────────────────────────────────────────── pause

  private buildPause(): void {
    const p = (this.pause = el('div', 'tb-screen tb-pause'));
    p.innerHTML = `
      <div class="tb-pause-scrim"></div>
      <div class="tb-pause-col">
        <div class="tb-eyebrow"></div>
        <h2 class="tb-pause-title">Paused</h2>
        <div class="tb-pause-quest"></div>
        <nav class="tb-menu" aria-label="Pause menu">
          <button type="button" data-act="resume"><span class="lbl">Resume</span><kbd>Esc</kbd></button>
          <button type="button" data-act="settings"><span class="lbl">Settings</span></button>
          <button type="button" data-act="controls"><span class="lbl">Controls</span></button>
          <button type="button" data-act="quit"><span class="lbl">Save &amp; Quit to Title</span></button>
        </nav>
      </div>
      <div class="tb-foot">
        <span class="tb-foot-left"></span>
        <span class="tb-hints"><kbd>Tab</kbd> Inventory <kbd>J</kbd> Journal <kbd>M</kbd> Map</span>
      </div>`;
    this.pauseEyebrow = p.querySelector('.tb-eyebrow')!;
    this.pauseQuest = p.querySelector('.tb-pause-quest')!;
    p.addEventListener('click', (e) => {
      const act = (e.target as HTMLElement).closest<HTMLElement>('[data-act]')?.dataset.act;
      if (act === 'resume') this.modals.close('pause');
      else if (act === 'settings' || act === 'controls') this.openSheet(act, p);
      else if (act === 'quit') this.saveAndQuit();
    });
    this.menuKeys(p);
    this.ctx.uiRoot.appendChild(p);
  }

  private showPause(): void {
    const { state } = this.ctx;
    const h = state.time.hours;
    const phase = h < 5 || h >= 19.5 ? 'Night' : h < 7 ? 'Dawn' : h < 12 ? 'Morning' : h < 17.5 ? 'Afternoon' : 'Dusk';
    this.pauseEyebrow.textContent = `Day ${state.time.day} · ${phase}`;
    this.pauseQuest.innerHTML = `<span>${glyph('diamond')}${esc(state.quest.title)}</span><p>${esc(state.quest.objective)}</p>`;
    this.pause.classList.add('show');
    this.focusFirst(this.pause);
  }

  private hidePause(): void {
    this.closeSheet();
    this.pause.classList.remove('show');
  }

  private quitConfirmUntil = 0;

  private async saveAndQuit(): Promise<void> {
    const api = this.saveApi;
    let ok: boolean | void = true;
    try {
      if (api?.saveNow) ok = api.saveNow();
      else await api?.saveGame?.();
    } catch (err) { console.error('[menus] save failed', err); ok = false; }
    // saveNow() also returns false while dead, where there is nothing new to keep.
    if (ok === false && this.ctx.state.player.alive && performance.now() > this.quitConfirmUntil) {
      // Toasts sit under the pause screen, so say it on the button itself.
      this.quitConfirmUntil = performance.now() + 6000;
      const lbl = this.pause.querySelector<HTMLElement>('[data-act="quit"] .lbl');
      if (lbl) {
        lbl.textContent = 'Couldn\'t save (storage full or blocked). Click again to quit anyway';
        setTimeout(() => { lbl.textContent = 'Save & Quit to Title'; }, 6000);
      }
      return;
    }
    this.quitConfirmUntil = 0;
    this.modals.open('title');
  }

  // ─────────────────────────────────────────────────────────── settings & controls sheet

  private buildSheet(): void {
    const s = (this.sheetEl = el('div', 'tb-sheet'));
    s.innerHTML = `
      <header><h3></h3><button type="button" class="tb-x" data-act="close-sheet" aria-label="Close">${glyph('close')}</button></header>
      <div class="tb-sheet-body settings"></div>
      <div class="tb-sheet-body controls"></div>`;
    this.settingsBody = s.querySelector('.settings')!;
    this.controlsBody = s.querySelector('.controls')!;
    s.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('[data-act="close-sheet"]')) this.closeSheet();
    });
    this.buildSettings();
    this.buildControls();
  }

  private openSheet(which: 'settings' | 'controls', host: HTMLElement): void {
    if (this.sheet === which && this.sheetEl.parentElement === host) {
      this.closeSheet();
      return;
    }
    this.sheet = which;
    host.appendChild(this.sheetEl);
    this.sheetEl.querySelector('h3')!.textContent = which === 'settings' ? 'Settings' : 'Controls';
    toggle(this.settingsBody, 'show', which === 'settings');
    toggle(this.controlsBody, 'show', which === 'controls');
    if (which === 'settings') this.syncSettingsUi();
    host.classList.add('sheet-open');
    host.querySelectorAll<HTMLElement>('.tb-menu [data-act]').forEach((b) => toggle(b, 'active', b.dataset.act === which));
    requestAnimationFrame(() => this.sheetEl.classList.add('show'));
  }

  /** Returns true if a sheet was open (so Esc just closes the sheet). */
  private closeSheet(): boolean {
    if (!this.sheet) return false;
    this.sheet = null;
    this.sheetEl.classList.remove('show');
    const host = this.sheetEl.parentElement;
    host?.classList.remove('sheet-open');
    host?.querySelectorAll('.tb-menu .active').forEach((b) => b.classList.remove('active'));
    return true;
  }

  private buildSettings(): void {
    const b = this.settingsBody;
    const q = this.ctx.quality.level;
    const gpu = gpuInfo();
    const kind = !gpu.label ? '' : gpu.integrated ? 'Integrated' : 'Dedicated';
    b.innerHTML = `
      <section>
        <h4>Graphics</h4>
        <div class="tb-field tb-gpu">
          <label>Graphics card in use</label>
          <div class="tb-gpu-name">${gpu.label ? esc(gpu.label) : 'Hidden by your browser'}${kind ? ` <span class="tb-gpu-kind ${gpu.integrated ? 'igpu' : 'dgpu'}">${kind}</span>` : ''}</div>
          ${gpu.integrated && !/apple/.test(gpu.name) ? `<p class="tb-gpu-tip">Have a dedicated GPU? ${dedicatedGpuTip()}</p>` : ''}
        </div>
        <div class="tb-field">
          <label>Quality preset</label>
          <div class="tb-seg" role="radiogroup" aria-label="Graphics quality">
            ${(['low', 'medium', 'high', 'ultra'] as QualityLevel[]).map((l) => `<button type="button" role="radio" data-q="${l}" class="${l === q ? 'on' : ''}">${l[0].toUpperCase() + l.slice(1)}</button>`).join('')}
          </div>
        </div>
        <div class="tb-note" hidden>
          <span>Resolution changes now. Shadows, grass and effects change after a reload.</span>
          <button type="button" class="tb-btn small" data-act="reload">Reload now</button>
        </div>
        ${this.slider('fov', 'Field of view', 55, 100, 1)}
        <div class="tb-field row">
          <label for="tb-fps">Show frame rate</label>
          <button type="button" id="tb-fps" class="tb-switch" role="switch" data-set="showFps"><i></i></button>
        </div>
      </section>
      <section>
        <h4>Mouse</h4>
        ${this.slider('sensitivity', 'Look sensitivity', 0.2, 3, 0.05)}
        <div class="tb-field row">
          <label for="tb-inv">Invert vertical look</label>
          <button type="button" id="tb-inv" class="tb-switch" role="switch" data-set="invertY"><i></i></button>
        </div>
      </section>
      <section>
        <h4>Audio</h4>
        ${this.slider('master', 'Master volume', 0, 1, 0.01)}
        ${this.slider('music', 'Music', 0, 1, 0.01)}
        ${this.slider('sfx', 'Effects', 0, 1, 0.01)}
        ${this.slider('ambience', 'Ambience', 0, 1, 0.01)}
      </section>`;
    this.reloadNote = b.querySelector('.tb-note')!;

    b.addEventListener('input', (e) => {
      const input = e.target as HTMLInputElement;
      const key = input.dataset.set as 'sensitivity' | 'fov' | 'master' | 'music' | 'sfx' | 'ambience' | undefined;
      if (!key) return;
      this.ctx.state.settings[key] = Number(input.value);
      this.syncSettingsUi();
      commitSettings(this.ctx);
    });
    b.addEventListener('click', (e) => {
      const t = e.target as HTMLElement;
      const qBtn = t.closest<HTMLElement>('[data-q]');
      if (qBtn) this.setQuality(qBtn.dataset.q as QualityLevel);
      const sw = t.closest<HTMLElement>('.tb-switch');
      if (sw) {
        const key = sw.dataset.set as 'showFps' | 'invertY';
        this.ctx.state.settings[key] = !this.ctx.state.settings[key];
        this.syncSettingsUi();
        commitSettings(this.ctx);
      }
      if (t.closest('[data-act="reload"]')) location.reload();
    });
  }

  private slider(key: string, label: string, min: number, max: number, step: number): string {
    return `<div class="tb-field">
      <label for="tb-${key}">${label}<output data-out="${key}"></output></label>
      <input type="range" id="tb-${key}" data-set="${key}" min="${min}" max="${max}" step="${step}">
    </div>`;
  }

  private syncSettingsUi(): void {
    const s = this.ctx.state.settings;
    const b = this.settingsBody;
    for (const key of ['sensitivity', 'fov', 'master', 'music', 'sfx', 'ambience'] as const) {
      const input = b.querySelector<HTMLInputElement>(`input[data-set="${key}"]`)!;
      if (document.activeElement !== input) input.value = String(s[key]);
      const min = Number(input.min), max = Number(input.max);
      input.style.setProperty('--fill', `${((s[key] - min) / (max - min)) * 100}%`);
      b.querySelector(`[data-out="${key}"]`)!.textContent = key === 'sensitivity' ? `${s[key].toFixed(2)}×` : key === 'fov' ? `${Math.round(s[key])}°` : `${Math.round(s[key] * 100)}%`;
    }
    b.querySelectorAll<HTMLElement>('.tb-switch').forEach((sw) => {
      const on = !!s[sw.dataset.set as 'showFps' | 'invertY'];
      toggle(sw, 'on', on);
      sw.setAttribute('aria-checked', String(on));
    });
    b.querySelectorAll<HTMLElement>('[data-q]').forEach((q) => {
      toggle(q, 'on', q.dataset.q === this.ctx.quality.level);
      q.setAttribute('aria-checked', String(q.dataset.q === this.ctx.quality.level));
    });
  }

  private initialQuality: QualityLevel | null = null;

  private setQuality(level: QualityLevel): void {
    const { ctx } = this;
    this.initialQuality ??= ctx.quality.level;
    saveQuality(level);
    // Live: pixel ratio (and anything that reads ctx.quality per frame). The rest needs a reload.
    Object.assign(ctx.quality, QUALITY_PRESETS[level]);
    ctx.engine.setQuality(ctx.quality);
    this.reloadNote.hidden = level === this.initialQuality;
    this.syncSettingsUi();
    ctx.events.emit('settings:changed', {});
  }

  private buildControls(): void {
    const b = this.ctx.input.bindings;
    const keys = (a: Action, max = 2) => [...new Set(b[a].slice(0, max).map(keyLabel))].map((k) => `<kbd>${k}</kbd>`).join('<span class="or">/</span>');
    const rows: Array<[string, string]> = [
      ['Move', `${keys('forward', 1)}${keys('left', 1)}${keys('back', 1)}${keys('right', 1)}`],
      ['Look', '<kbd>Mouse</kbd>'],
      ['Sprint', keys('sprint', 1)],
      ['Jump · swim up', keys('jump')],
      ['Crouch · swim down', keys('crouch')],
      ['Interact · pick up', keys('interact')],
      ['Use tool · attack', keys('primary')],
      ['Block · rotate structure', keys('secondary')],
      ['Select hotbar slot', '<kbd>1</kbd><span class="or">–</span><kbd>6</kbd>'],
      ['Inventory & crafting', keys('inventory')],
      ['Journal', keys('journal')],
      ['Map', keys('map')],
      ['Torch', keys('torch')],
      ['Hide HUD (photo mode)', keys('hud')],
      ['Pause', keys('pause')],
    ];
    this.controlsBody.innerHTML = `
      <dl class="tb-keys">${rows.map(([a, k]) => `<div><dt>${a}</dt><dd>${k}</dd></div>`).join('')}</dl>
      <p class="tb-sheet-tip">In the inventory: drag to move, right-click to eat or equip, drag outside the bag to drop.</p>`;
  }

  // ─────────────────────────────────────────────────────────── death & win

  private buildDeath(): void {
    const d = (this.death = el('div', 'tb-screen tb-death'));
    d.innerHTML = `
      <div class="tb-death-inner">
        <div class="tb-eyebrow"></div>
        <h2>The island claims you…</h2>
        <p class="tb-death-fornow">for now.</p>
        <p class="tb-death-cause"></p>
        <div class="tb-death-wake"><i></i></div>
        <button type="button" class="tb-btn" data-act="respawn">Rise again</button>
      </div>`;
    d.querySelector('[data-act="respawn"]')!.addEventListener('click', () => this.respawn());
    this.ctx.uiRoot.appendChild(d);
  }

  private showDeath(): void {
    const { state } = this.ctx;
    const cause = this.deathCause.toLowerCase();
    const line = Object.entries(DEATH_LINES).find(([k]) => cause.includes(k))?.[1] ?? (cause ? `Cause: ${this.deathCause}` : '');
    this.death.querySelector('.tb-eyebrow')!.textContent = `Day ${state.time.day}`;
    this.death.querySelector('.tb-death-cause')!.textContent = line;
    // Gameplay's Survival respawns on its own (with its own fade), so we only narrate and wait for
    // 'player:respawn'. The button exists only as a dev fallback when no survival system is registered.
    const auto = !!this.ctx.get<SurvivalApi>('survival');
    this.death.querySelector<HTMLElement>('[data-act="respawn"]')!.hidden = auto;
    this.death.querySelector<HTMLElement>('.tb-death-wake')!.hidden = !auto;
    this.death.classList.add('show');
  }

  private respawn(): void {
    if (this.ctx.get<SurvivalApi>('survival')) return; // Survival handles it.
    // Dev fallback (no gameplay branch merged): revive at the spawn beach.
    const { state, events, world } = this.ctx;
    state.player.alive = true;
    state.survival.health = state.survival.maxHealth;
    const sp = world.landmarks.spawn;
    events.emit('player:respawn', { position: { x: sp.x, y: sp.y, z: sp.z } });
  }

  private buildWin(): void {
    const w = (this.win = el('div', 'tb-screen tb-win'));
    w.innerHTML = `
      <div class="tb-bars"><i></i><i></i></div>
      <div class="tb-win-card">
        ${sunOrnament('tb-ornament tb-win-sun')}
        <div class="tb-eyebrow">Rescued</div>
        <h2>The Beacon Burns</h2>
        <p class="tb-win-lede"></p>
        <dl class="tb-stats"></dl>
        <div class="tb-credits">
          <p class="tb-credits-title">Embers of Velmora</p>
          <dl class="tb-credit-rows">
            <dt>Created by</dt><dd>${AUTHOR}</dd>
            <dt>Follow</dt><dd class="tb-credit-links">${authorLinks()}</dd>
            <dt>Support</dt><dd class="tb-credit-links">${supportLink()}</dd>
            <dt>Built with</dt><dd>Three.js</dd>
          </dl>
          <p class="tb-thanks"><span>Thanks for playing</span></p>
        </div>
        <div class="tb-win-actions">
          <button type="button" class="tb-btn" data-act="again">Play again</button>
          <button type="button" class="tb-btn ghost" data-act="title">Return to title</button>
        </div>
      </div>`;
    w.addEventListener('click', (e) => {
      const act = (e.target as HTMLElement).closest<HTMLElement>('[data-act]')?.dataset.act;
      if (act === 'again') this.playAgain();
      else if (act === 'title') this.modals.open('title');
    });
    this.menuKeys(w, true);
    this.ctx.uiRoot.appendChild(w);
  }

  /** Board-or-stay choice once the rescue ship has come in. Quests acts on the answer. */
  private buildChoice(): void {
    const c = (this.choice = el('div', 'tb-screen tb-win tb-choice'));
    c.innerHTML = `
      <div class="tb-bars"><i></i><i></i></div>
      <div class="tb-win-card">
        ${sunOrnament('tb-ornament tb-win-sun')}
        <div class="tb-eyebrow">The Beacon answered</div>
        <h2>A Ship Waits Offshore</h2>
        <p class="tb-win-lede">A longboat is rowing in for you. Board, and Velmora falls behind you for good.
          Stay, and the ship sails on. It will never come back.</p>
        <div class="tb-win-actions">
          <button type="button" class="tb-btn" data-act="board">Board the ship</button>
          <button type="button" class="tb-btn ghost" data-act="stay">Stay on Velmora</button>
        </div>
      </div>`;
    c.addEventListener('click', (e) => {
      const act = (e.target as HTMLElement).closest<HTMLElement>('[data-act]')?.dataset.act;
      if (act !== 'board' && act !== 'stay') return;
      const board = act === 'board';
      // Boarding goes straight to the win screen; staying hands the island back.
      this.modals.close('rescue', !board);
      this.ctx.events.emit('rescue:choose', { board });
    });
    this.menuKeys(c, true);
    this.ctx.uiRoot.appendChild(c);
  }

  private showWin(): void {
    const { state } = this.ctx;
    const days = state.time.day;
    this.win.querySelector('.tb-win-lede')!.textContent =
      `On day ${days}, a ship answered the light. The island let you go.`;
    const s = this.stats;
    const km = s.distance >= 1000 ? `${(s.distance / 1000).toFixed(1)}<small>km</small>` : `${Math.round(s.distance)}<small>m</small>`;
    const cells: Array<[string, string]> = [
      ['Days survived', String(days)],
      ['Distance walked', km],
      ['Resources gathered', String(s.gathered)],
      ['Items crafted', String(s.crafted)],
      ['Creatures felled', String(s.creatures)],
      ['Lore recovered', String(s.lore)],
      ['Times fallen', String(s.deaths)],
    ];
    this.win.querySelector('.tb-stats')!.innerHTML = cells.map(([k, v]) => `<div><dd>${v}</dd><dt>${k}</dt></div>`).join('');
    this.win.classList.add('show');
    this.focusFirst(this.win);
  }

  private async playAgain(): Promise<void> {
    if (!this.saveApi?.newGame) {
      location.reload();
      return;
    }
    this.modals.close('win', false);
    this.ctx.input.lock();
    try { await this.saveApi.newGame(); } catch (err) { console.error('[menus] newGame failed', err); }
    this.stats = freshStats();
    this.begin(true);
  }

  // ─────────────────────────────────────────────────────────── keyboard nav helpers

  /**
   * Arrow keys move through the menu buttons. With `tabFocus`, Tab / Shift+Tab also cycle through every
   * control and link on the screen: Input cancels Tab globally (it's the inventory key), so the browser
   * never moves focus itself. Not for the pause menu, where Tab opens the inventory.
   */
  private menuKeys(root: HTMLElement, tabFocus = false): void {
    root.addEventListener('keydown', (e) => {
      // An open confirm dialog keeps focus inside it.
      const dialog = root.querySelector<HTMLElement>('.tb-confirm.show');
      if (tabFocus && e.key === 'Tab') {
        // Closed sheets and dialogs are skipped.
        const items = [...(dialog ?? root).querySelectorAll<HTMLElement>(
          'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled)',
        )].filter((n) => n.checkVisibility({ opacityProperty: true, visibilityProperty: true }));
        if (!items.length) return;
        const i = items.indexOf(document.activeElement as HTMLElement);
        const n = items.length;
        items[i < 0 ? 0 : (i + (e.shiftKey ? -1 : 1) + n) % n].focus();
        e.preventDefault();
        return;
      }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      // Sliders and selects use the arrows themselves; the menu behind a dialog stays out of reach.
      if (dialog || (e.target as HTMLElement).closest('input, select')) return;
      const items = [...root.querySelectorAll<HTMLButtonElement>('.tb-menu button:not(:disabled)')];
      if (!items.length) return;
      const i = items.indexOf(document.activeElement as HTMLButtonElement);
      const next = e.key === 'ArrowDown' ? (i + 1) % items.length : (i - 1 + items.length) % items.length;
      items[i < 0 ? 0 : next].focus();
      e.preventDefault();
    });
  }

  private focusFirst(root: HTMLElement): void {
    requestAnimationFrame(() => root.querySelector<HTMLButtonElement>('.tb-menu button:not(:disabled), .tb-btn')?.focus({ preventScroll: true }));
  }

  // ─────────────────────────────────────────────────────────── per frame

  update(dt: number): void {
    const { state } = this.ctx;
    if (state.started && !state.paused && state.player.alive) {
      const p = state.player.feet;
      if (this.hasLastPos) {
        const d = Math.hypot(p.x - this.lastPos.x, p.z - this.lastPos.z);
        if (d < 20) this.stats.distance += d; // ignore teleports/respawns
      }
      this.lastPos.copy(p);
      this.hasLastPos = true;
    }
    this.flyT += dt;
    this.continuePoll -= dt;
    if (this.continuePoll <= 0 && this.modals.isOpen('title')) {
      this.continuePoll = 0.5;
      this.syncContinue();
    }
  }

  private continuePoll = 0;

  /** Runs after CameraRig: cinematic orbit around Velmora on the title and win screens. */
  lateUpdate(): void {
    const onTitle = this.modals.isOpen('title');
    const onWin = this.modals.isOpen('win') || this.modals.isOpen('rescue');
    if (!onTitle && !onWin) return;
    const { camera, world } = this.ctx;
    const t = this.flyT * (onWin ? 0.02 : 0.03);
    const r = 340 + Math.sin(t * 0.7) * 50;
    const cx = 0, cz = -50;
    const x = cx + Math.cos(t) * r;
    const z = cz + Math.sin(t) * r;
    const ground = Math.max(world.heightAt(x, z), 0);
    const y = Math.max(ground + 34, (onWin ? 120 : 70) + Math.sin(t * 1.3) * 18);
    this.camPos.set(x, y, z);
    // Aim at the volcano, leading slightly along the path for a drifting feel.
    this.camTarget.set(cx + Math.cos(t + 0.5) * 40, 28 + Math.sin(t * 0.9) * 6, cz + Math.sin(t + 0.5) * 40);
    this.lookAt.lerp(this.camTarget, 0.05);
    camera.position.copy(this.camPos);
    camera.lookAt(this.lookAt);
  }

  save(): unknown {
    return { stats: this.stats };
  }

  load(data: unknown): void {
    const d = data as { stats?: Partial<RunStats> } | null;
    if (d?.stats) this.stats = { ...freshStats(), ...d.stats };
  }
}
