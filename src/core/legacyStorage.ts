/** Keys the game stored under its working title, Tidebound, before it was renamed. */
const LEGACY_KEYS = ['save.v1', 'quality', 'settings', 'igpuHint'];

/**
 * Moves `tidebound.*` localStorage entries to their `velmora.*` names so saves and settings survive the
 * rename. Runs once at boot, before anything reads storage. Never overwrites an existing new key.
 */
export function migrateLegacyStorage(): void {
  for (const k of LEGACY_KEYS) {
    try { moveKey(`tidebound.${k}`, `velmora.${k}`); } catch { /* storage unavailable: leave it */ }
  }
}

function moveKey(from: string, to: string): void {
  const old = localStorage.getItem(from);
  if (old === null) return;
  if (localStorage.getItem(to) === null) {
    try {
      localStorage.setItem(to, old);
    } catch {
      // Storage full: free the old copy first, then write it under the new name (or put it back).
      localStorage.removeItem(from);
      try { localStorage.setItem(to, old); } catch { localStorage.setItem(from, old); return; }
    }
  }
  localStorage.removeItem(from);
}
