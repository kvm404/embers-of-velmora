import type { GameContext } from '../core/Game';
import type { Action } from '../core/Input';

/**
 * Shared modal/pointer-lock coordinator for every UI system.
 *
 * Two kinds of layers:
 *  - `screen` (title, pause, death, win): block hotkeys, may pause the world.
 *  - `panel`  (inventory, journal, map): toggled by an input action, mutually exclusive.
 *
 * While any layer is open the pointer is unlocked, `input.enabled` is false and
 * `ui:modal {open:true}` has been emitted, so gameplay ignores clicks.
 */
export interface Layer {
  id: string;
  kind: 'screen' | 'panel';
  /** Input action that toggles a panel. */
  action?: Action;
  /** Sets `state.paused` while open. */
  pauses?: boolean;
  show(): void;
  hide(): void;
  /** Esc pressed while this is the top layer. Return true if handled internally (e.g. closing a sub-page). */
  back?(): boolean;
  /** When false, Esc does nothing (death screen). Default true. */
  escClosable?: boolean;
}

export class Modals {
  private layers = new Map<string, Layer>();
  private stack: Layer[] = [];
  private ignoreEscUntil = 0;
  private ignoreUnlockUntil = 0;
  private veil: HTMLButtonElement;
  private veilUp = false;
  /** Callback that opens the pause menu (installed by Menus). */
  onPauseRequest: (() => void) | null = null;
  /** Transient cards (e.g. lore) that Esc closes before it pauses. Each returns true if it hid something. */
  private dismissers: Array<() => boolean> = [];

  constructor(private readonly ctx: GameContext) {
    window.addEventListener('keydown', (e) => this.onKey(e));
    document.addEventListener('pointerlockchange', () => this.onLockChange());
    document.addEventListener('pointerlockerror', () => this.onLockError());

    this.veil = document.createElement('button');
    this.veil.className = 'tb-veil';
    this.veil.type = 'button';
    this.veil.innerHTML = '<span>Click to return to the island</span>';
    this.veil.addEventListener('click', () => {
      this.setVeil(false);
      ctx.input.lock();
    });
    ctx.uiRoot.appendChild(this.veil);
  }

  register(layer: Layer): void {
    this.layers.set(layer.id, layer);
  }

  /** Let Esc close a transient on-screen card instead of opening the pause menu. */
  addDismisser(fn: () => boolean): void {
    this.dismissers.push(fn);
  }

  private dismissTransient(): boolean {
    let hid = false;
    for (const fn of this.dismissers) if (fn()) hid = true;
    return hid;
  }

  isOpen(id?: string): boolean {
    return id ? this.stack.some((l) => l.id === id) : this.stack.length > 0;
  }

  top(): Layer | undefined {
    return this.stack[this.stack.length - 1];
  }

  open(id: string): void {
    const layer = this.layers.get(id);
    if (!layer || this.isOpen(id)) return;
    const wasEmpty = this.stack.length === 0;
    // Panels are mutually exclusive; a screen replaces everything below it.
    for (const l of [...this.stack]) {
      if (l.kind === 'panel' || layer.kind === 'screen') this.remove(l);
    }
    this.stack.push(layer);
    layer.show();
    this.syncPause();
    if (wasEmpty) {
      const { input, events } = this.ctx;
      input.enabled = false;
      input.unlock();
      events.emit('ui:modal', { open: true });
    }
    this.setVeil(false);
  }

  /** Close a layer. `relock` re-captures the mouse when returning to gameplay. */
  close(id: string, relock = true): void {
    const layer = this.stack.find((l) => l.id === id);
    if (!layer) return;
    this.remove(layer);
    if (this.stack.length === 0) {
      const { input, events, state } = this.ctx;
      input.enabled = true;
      events.emit('ui:modal', { open: false });
      if (relock && state.started) input.lock();
    }
  }

  closeAll(relock = false): void {
    for (const l of [...this.stack]) this.close(l.id, relock);
  }

  toggle(id: string): void {
    if (this.isOpen(id)) this.close(id);
    else this.open(id);
  }

  private remove(layer: Layer): void {
    this.stack = this.stack.filter((l) => l !== layer);
    layer.hide();
    this.syncPause();
  }

  /**
   * "Click to return" veil, shown when the mouse isn't captured during play. The world
   * waits behind it, so hunger and night stalkers don't keep going while you can't move.
   * Headless tests never get pointer lock, so they never see it.
   */
  private setVeil(on: boolean): void {
    if (on && navigator.webdriver) return;
    this.veilUp = on;
    this.veil.classList.toggle('show', on);
    this.syncPause();
  }

  private syncPause(): void {
    const { state, events } = this.ctx;
    const paused = this.stack.some((l) => l.pauses) || this.veilUp;
    if (paused !== state.paused) {
      state.paused = paused;
      events.emit('game:pause', { paused });
    }
  }

  private actionFor(code: string): Action | null {
    const b = this.ctx.input.bindings;
    for (const a of ['pause', 'inventory', 'journal', 'map'] as Action[]) {
      if (b[a].includes(code)) return a;
    }
    return null;
  }

  private onKey(e: KeyboardEvent): void {
    if (e.repeat) return;
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' && (target as HTMLInputElement).type === 'text')) return;
    const action = this.actionFor(e.code);
    if (!action) return;
    const { state } = this.ctx;
    const top = this.top();

    if (action === 'pause') {
      if (e.code === 'Escape' && performance.now() < this.ignoreEscUntil) return;
      if (top) {
        if (top.escClosable === false) return;
        if (top.back?.()) return;
        if (top.id === 'title') return;
        // Browsers refuse (or grant then revoke) pointer lock requested from an Esc press,
        // which used to read as "lock lost" and open the pause menu. Close without relocking;
        // the next click on the veil recaptures the mouse.
        this.ignoreUnlockUntil = performance.now() + 600;
        this.close(top.id, false);
        if (this.stack.length === 0 && state.started && state.player.alive) this.setVeil(true);
      } else if (e.code === 'Escape' && this.dismissTransient()) {
        // Same pointer-lock dance as closing a panel: the lock is usually gone already.
        this.ignoreUnlockUntil = performance.now() + 600;
        if (!this.ctx.input.locked && state.started && state.player.alive) this.setVeil(true);
      } else if (state.started && state.player.alive) {
        this.onPauseRequest?.();
      }
      e.preventDefault();
      return;
    }

    // Panel hotkeys.
    const panel = [...this.layers.values()].find((l) => l.kind === 'panel' && l.action === action);
    if (!panel) return;
    if (this.isOpen(panel.id)) {
      this.close(panel.id);
    } else if ((!top || top.kind === 'panel') && state.started && state.player.alive) {
      this.open(panel.id);
    }
    e.preventDefault();
  }

  private onLockChange(): void {
    const { input, state } = this.ctx;
    if (input.locked) {
      // A stale grace window from an earlier Esc must not cover the next real unlock.
      this.ignoreUnlockUntil = 0;
      this.setVeil(false);
      return;
    }
    // Pointer lock lost during play (Esc, alt-tab): pause.
    if (state.started && !this.isOpen() && state.player.alive) {
      if (performance.now() < this.ignoreUnlockUntil) {
        this.setVeil(true);
        return;
      }
      // Chrome may also deliver the Esc keydown that broke the lock; don't let it close the pause menu.
      this.ignoreEscUntil = performance.now() + 250;
      // The browser eats the Esc that releases pointer lock, so this is the only signal we get.
      // With a card on screen that Esc was meant for it (an alt-tab also loses focus).
      if (document.hasFocus() && this.dismissTransient()) {
        this.setVeil(true);
        return;
      }
      this.onPauseRequest?.();
    }
  }

  private onLockError(): void {
    const { state } = this.ctx;
    // Re-locking needs a user gesture (e.g. after closing a panel with Esc). Headless tests never lock.
    if (state.started && !this.isOpen() && !navigator.webdriver) this.setVeil(true);
  }
}

let shared: Modals | null = null;

/** One coordinator per game, shared by all UI systems. */
export function getModals(ctx: GameContext): Modals {
  if (!shared) shared = new Modals(ctx);
  return shared;
}
