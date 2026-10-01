/** Keys the game stored under its working title, Tidebound, before it was renamed. */
const LEGACY_KEYS = ['save.v1', 'quality', 'settings', 'igpuHint'];

/**
 * Moves `tidebound.*` localStorage entries to their `velmora.*` names so saves and settings survive the
 * rename. Runs once at boot, before anything reads storage. Never overwrites an existing new key.
 */
export function migrateLegacyStorage(): void {
  try {
    for (const k of LEGACY_KEYS) {
      const old = localStorage.getItem(`tidebound.${k}`);
      if (old === null) continue;
      if (localStorage.getItem(`velmora.${k}`) === null) localStorage.setItem(`velmora.${k}`, old);
      localStorage.removeItem(`tidebound.${k}`);
    }
  } catch { /* storage unavailable: nothing to migrate */ }
}
