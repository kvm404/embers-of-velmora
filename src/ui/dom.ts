/** Tiny DOM helpers for the HTML overlay. */

type Child = Node | string | null | undefined | false;

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls?: string,
  html?: string,
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html !== undefined) e.innerHTML = html;
  return e;
}

export function append(parent: Element, ...children: Child[]): void {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    parent.append(c);
  }
}

/** Escape user/game-provided strings before putting them in innerHTML. */
export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/** Set textContent only when it changed (avoids layout churn in per-frame HUD code). */
export function setText(e: HTMLElement, text: string): void {
  if (e.textContent !== text) e.textContent = text;
}

export function toggle(e: Element, cls: string, on: boolean): void {
  if (e.classList.contains(cls) !== on) e.classList.toggle(cls, on);
}

/**
 * Durability bar under a slot's icon (`.tb-wear > i`). `left` is 0..1, or null to hide it
 * (fresh tools and items that never wear).
 */
export function renderWear(slot: HTMLElement, left: number | null): void {
  const bar = slot.querySelector<HTMLElement>('.tb-wear');
  if (!bar) return;
  toggle(bar, 'show', left !== null);
  if (left === null) return;
  const w = `${Math.round(left * 100)}%`;
  const fill = bar.firstElementChild as HTMLElement;
  if (fill.style.width !== w) fill.style.width = w;
  toggle(bar, 'low', left <= 0.25);
}

/** Pretty key label for a KeyboardEvent.code / Mouse binding. */
export function keyLabel(code: string): string {
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  const map: Record<string, string> = {
    Space: 'Space', ShiftLeft: 'Shift', ShiftRight: 'Shift', ControlLeft: 'Ctrl', ControlRight: 'Ctrl',
    Escape: 'Esc', Tab: 'Tab', Mouse0: 'LMB', Mouse1: 'MMB', Mouse2: 'RMB', Enter: 'Enter',
    ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
  };
  return map[code] ?? code;
}

/** "[E] Pick up" → { key: 'E', text: 'Pick up' }. */
export function splitAction(action: string): { key: string | null; text: string } {
  const m = /^\s*\[([^\]]+)\]\s*(.*)$/.exec(action);
  return m ? { key: m[1], text: m[2] } : { key: null, text: action };
}

export function prefersReducedMotion(): boolean {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}
