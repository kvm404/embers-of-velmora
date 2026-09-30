import type { GameContext, Settings } from '../core/Game';

const KEY = 'tidebound.settings';
const BASE_SENSITIVITY = 0.0022;

/** Merge persisted settings into state.settings (called once at boot). */
export function loadSettings(ctx: GameContext): void {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const data = JSON.parse(raw) as Partial<Settings>;
      const s = ctx.state.settings;
      for (const k of Object.keys(s) as (keyof Settings)[]) {
        if (data[k] !== undefined && typeof data[k] === typeof s[k]) (s as unknown as Record<string, unknown>)[k] = data[k];
      }
    }
  } catch { /* corrupted or unavailable storage: keep defaults */ }
  applyInput(ctx);
}

/** Persist, apply to input and notify listeners (audio reads volumes on 'settings:changed'). */
export function commitSettings(ctx: GameContext): void {
  try { localStorage.setItem(KEY, JSON.stringify(ctx.state.settings)); } catch { /* ignore */ }
  applyInput(ctx);
  ctx.events.emit('settings:changed', {});
}

function applyInput(ctx: GameContext): void {
  const s = ctx.state.settings;
  ctx.input.sensitivity = BASE_SENSITIVITY * s.sensitivity;
  ctx.input.invertY = s.invertY;
  ctx.engine.baseFov = Math.min(100, Math.max(55, s.fov));
}
