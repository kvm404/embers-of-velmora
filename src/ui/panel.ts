import './styles/panels.css';
import type { GameContext } from '../core/Game';
import { el, keyLabel } from './dom';
import { getModals } from './Modals';

const TABS: Array<{ id: string; label: string; action: 'inventory' | 'journal' | 'map' }> = [
  { id: 'inventory', label: 'Satchel', action: 'inventory' },
  { id: 'journal', label: 'Journal', action: 'journal' },
  { id: 'map', label: 'Map', action: 'map' },
];

/**
 * The shared "field book" frame for the inventory, journal and map panels:
 * a dimmed backdrop, tab strip with key hints, and a body the caller fills.
 */
export function createPanel(ctx: GameContext, id: string, extraClass = ''): { root: HTMLElement; frame: HTMLElement; body: HTMLElement } {
  const root = el('div', `tb-panel ${extraClass}`);
  root.dataset.panel = id;
  const frame = el('div', 'tb-panel-frame');
  const tabs = el('nav', 'tb-tabs');
  const b = ctx.input.bindings;
  tabs.innerHTML =
    TABS.map((t) => `<button type="button" data-go="${t.id}" class="${t.id === id ? 'on' : ''}"><kbd>${keyLabel(b[t.action][0])}</kbd><span>${t.label}</span></button>`).join('') +
    `<span class="tb-tabs-spacer"></span><button type="button" data-go="close" class="close"><kbd>Esc</kbd><span>Close</span></button>`;
  tabs.addEventListener('click', (e) => {
    const go = (e.target as HTMLElement).closest<HTMLElement>('[data-go]')?.dataset.go;
    if (!go) return;
    const modals = getModals(ctx);
    if (go === 'close') modals.close(id);
    else if (go !== id) modals.open(go);
  });
  const body = el('div', 'tb-panel-body');
  frame.append(tabs, body);
  root.append(el('div', 'tb-panel-scrim'), frame);
  root.querySelector('.tb-panel-scrim')!.addEventListener('click', () => getModals(ctx).close(id));
  ctx.uiRoot.appendChild(root);
  return { root, frame, body };
}
