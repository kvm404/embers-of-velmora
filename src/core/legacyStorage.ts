/** Keys the game stored under its working title, Tidebound, before it was renamed. */
const LEGACY_KEYS = ['save.v1', 'quality', 'settings', 'igpuHint'];
export const LEGACY_SAVE_KEY = 'tidebound.save.v1';

/**
 * Moves `tidebound.*` localStorage entries to their `velmora.*` names so saves and settings survive the
 * rename. Runs once at boot, before anything reads storage. Never overwrites an existing new key, and
 * never deletes an old entry it couldn't copy (storage full): the save is then read through `readSave`.
 */
export function migrateLegacyStorage(): void {
  for (const k of LEGACY_KEYS) {
    try {
      const old = localStorage.getItem(`tidebound.${k}`);
      if (old === null) continue;
      if (localStorage.getItem(`velmora.${k}`) === null) localStorage.setItem(`velmora.${k}`, old);
      localStorage.removeItem(`tidebound.${k}`);
    } catch { /* storage unavailable or full: leave this key where it is */ }
  }
}

/** The raw save under `key`, falling back to a pre-rename save the migration couldn't move. */
export function readSave(key: string): string | null {
  return localStorage.getItem(key) ?? localStorage.getItem(LEGACY_SAVE_KEY);
}
