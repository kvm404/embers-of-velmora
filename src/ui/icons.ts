import { ITEMS, type ItemId } from '../gameplay/Items';

/** Painted item icons live in public/icons/items/<icon>.png (128 px, transparent). */
export function itemIconUrl(id: ItemId): string {
  const def = ITEMS[id];
  return `${import.meta.env.BASE_URL}icons/items/${def?.icon ?? id}.png`;
}

export function itemIconImg(id: ItemId, cls = 'tb-item-icon'): string {
  return `<img class="${cls}" src="${itemIconUrl(id)}" alt="" draggable="false" decoding="async">`;
}

/** Warm the browser cache so icons don't pop in the first time the hotbar changes. */
export function preloadItemIcons(): void {
  for (const id of Object.keys(ITEMS) as ItemId[]) {
    const img = new Image();
    img.decoding = 'async';
    img.src = itemIconUrl(id);
  }
}

/** Line glyphs for HUD & menus (24×24, stroke = currentColor). */
const G: Record<string, string> = {
  heart: '<path d="M12 20.2s-7.5-4.6-7.5-10.4A4.3 4.3 0 0 1 12 7.1a4.3 4.3 0 0 1 7.5 2.7c0 5.8-7.5 10.4-7.5 10.4z"/>',
  hunger: '<path d="M14.8 3.6c3 .4 5.6 3 5.6 6.1 0 3.6-3.4 5.2-6 5.2l-3.9 3.9"/><path d="M14.8 3.6c-3.1-.3-5.8 1.9-6 5 0 1.3.2 2.4 1 3.4l-3.6 3.6"/><path d="M6.2 15.6 4.5 14a1.7 1.7 0 1 0-1 2.9 1.7 1.7 0 1 0 2.9-1"/><path d="M10.5 18.8 9 20.4a1.7 1.7 0 1 1-2.9-1 1.7 1.7 0 1 1 1-2.9"/>',
  thirst: '<path d="M12 3.2s6.3 6.6 6.3 11.2a6.3 6.3 0 0 1-12.6 0C5.7 9.8 12 3.2 12 3.2z"/><path d="M9 14.6a3 3 0 0 0 3 3" opacity=".7"/>',
  stamina: '<path d="M13.4 2.8 5.6 13.6h5.6l-.9 7.6 7.9-10.9h-5.7z"/>',
  sun: '<circle cx="12" cy="12" r="4.2"/><path d="M12 2.5v2.6M12 18.9v2.6M2.5 12h2.6M18.9 12h2.6M5.3 5.3l1.8 1.8M16.9 16.9l1.8 1.8M5.3 18.7l1.8-1.8M16.9 7.1l1.8-1.8"/>',
  moon: '<path d="M19.5 14.8A8 8 0 1 1 9.2 4.5a6.4 6.4 0 0 0 10.3 10.3z"/>',
  flame: '<path d="M12 21a6 6 0 0 1-6-6c0-3.4 2.4-5.3 3.4-7.9.5 1.9 1.6 3 2.6 3.2C12 7.6 13 5 15.4 3c-.4 3 3.6 5.7 3.6 10.4A7 7 0 0 1 12 21z"/><path d="M12 21a2.6 2.6 0 0 1-2.6-2.6c0-1.8 1.6-2.6 2.1-4.3 1.9 1.4 3.1 2.6 3.1 4.3A2.6 2.6 0 0 1 12 21z" opacity=".7"/>',
  compass: '<circle cx="12" cy="12" r="9"/><path d="m15.5 8.5-2.2 4.8-4.8 2.2 2.2-4.8z"/>',
  scroll: '<path d="M6 4h11a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H8"/><path d="M6 4a2 2 0 0 0-2 2v1h4V6a2 2 0 0 0-2-2zM8 7v11a2 2 0 1 1-4 0v-1h4"/><path d="M11 9h5M11 12h5M11 15h3"/>',
  diamond: '<path d="m12 3 6 9-6 9-6-9z"/>',
  shard: '<path d="m12 2.5 4.5 7.5L12 21.5 7.5 10z"/><path d="M7.5 10h9M12 2.5V21.5" opacity=".55"/>',
  hand: '<path d="M8 12V5.5a1.5 1.5 0 0 1 3 0V11m0-6.5a1.5 1.5 0 0 1 3 0V11m0-5a1.5 1.5 0 0 1 3 0v7c0 4-2.5 7-6.5 7-2.6 0-4-1.2-5.5-3.3L3.4 14a1.6 1.6 0 0 1 2.4-2l2.2 1.9"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  lock: '<rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  bubbles: '<circle cx="9" cy="15" r="4.2"/><circle cx="16.5" cy="8.5" r="2.8"/><circle cx="17" cy="17" r="1.8"/><path d="M7.2 13.6a2 2 0 0 1 1.7-1" opacity=".7"/>',
  quill: '<path d="M20 3.5C13 4 8 9 6.5 16.5L5 20.5"/><path d="M20 3.5c-1 5-4.5 9.5-11 11.5"/><path d="M9.5 11.5h4.5M11.5 8.5h4"/>',
  tent: '<path d="M3 19.5 12 5l9 14.5z"/><path d="M12 5v14.5M9 19.5l3-5 3 5" opacity=".7"/>',
  sail: '<path d="M12 3v14"/><path d="M12 4.5c3.8 2.4 6 6.2 6.2 10.5H12"/><path d="M11 6.5C8.5 9 7.2 12 7 15h4"/><path d="M3.5 18h17l-2.2 2.8H5.7z"/>',
  crate: '<path d="M4 8.5 12 4l8 4.5v7L12 20l-8-4.5z"/><path d="M4 8.5 12 13l8-4.5M12 13v7"/>',
  skull: '<path d="M12 3a7.5 7.5 0 0 0-7.5 7.5c0 2.6 1.3 4.4 3 5.4V19a1 1 0 0 0 1 1h7a1 1 0 0 0 1-1v-3.1c1.7-1 3-2.8 3-5.4A7.5 7.5 0 0 0 12 3z"/><circle cx="9" cy="11" r="1.6"/><circle cx="15" cy="11" r="1.6"/><path d="M10.5 20v-2.5M13.5 20v-2.5"/>',
};

export function glyph(name: keyof typeof G | string, cls = 'tb-glyph'): string {
  return `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${G[name] ?? ''}</svg>`;
}

/** Filled brand marks (24×24, fill = currentColor) for the author links. */
const BRANDS: Record<'x' | 'github', string> = {
  x: '<path d="M18.9 1.15h3.68l-8.04 9.19L24 22.85h-7.4l-5.8-7.58-6.64 7.58H.47l8.6-9.83L0 1.15h7.6l5.24 6.93zm-1.29 19.5h2.04L6.49 3.24H4.3z"/>',
  github: '<path d="M12 .3a12 12 0 0 0-3.8 23.38c.6.12.83-.26.83-.57l-.02-2.04c-3.34.72-4.04-1.61-4.04-1.61-.55-1.39-1.33-1.76-1.33-1.76-1.09-.74.08-.73.08-.73 1.2.09 1.84 1.24 1.84 1.24 1.07 1.83 2.8 1.3 3.49 1 .1-.78.42-1.31.76-1.61-2.66-.3-5.47-1.33-5.47-5.93 0-1.31.47-2.38 1.24-3.22-.14-.3-.54-1.52.1-3.18 0 0 1-.32 3.3 1.23a11.5 11.5 0 0 1 6 0c2.28-1.55 3.29-1.23 3.29-1.23.64 1.66.24 2.88.12 3.18a4.65 4.65 0 0 1 1.23 3.22c0 4.61-2.8 5.62-5.48 5.92.43.37.82 1.1.82 2.22l-.01 3.29c0 .32.21.7.82.58A12 12 0 0 0 12 .3"/>',
};

export function brandIcon(name: keyof typeof BRANDS, cls = 'tb-brand'): string {
  return `<svg class="${cls}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">${BRANDS[name]}</svg>`;
}

/** Engraved sun-over-wave ornament used by the logo, dividers and the loader. */
export function sunOrnament(cls = 'tb-ornament'): string {
  const rays: string[] = [];
  for (let i = 0; i <= 12; i++) {
    const a = Math.PI + (i / 12) * Math.PI;
    const long = i % 2 === 0;
    const r0 = 15, r1 = long ? 27 : 22;
    rays.push(`<line x1="${(60 + Math.cos(a) * r0).toFixed(1)}" y1="${(34 + Math.sin(a) * r0).toFixed(1)}" x2="${(60 + Math.cos(a) * r1).toFixed(1)}" y2="${(34 + Math.sin(a) * r1).toFixed(1)}"/>`);
  }
  return `<svg class="${cls}" viewBox="0 0 120 44" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true">
    <path d="M48 34a12 12 0 0 1 24 0" />
    ${rays.join('')}
    <path d="M4 38c8 0 8-4 16-4s8 4 16 4 8-4 16-4 8 4 16 4 8-4 16-4 8 4 16 4 8-4 16-4" opacity=".8"/>
    <path d="M22 43c6 0 6-3 12-3s6 3 12 3 6-3 12-3 6 3 12 3 6-3 12-3 6 3 12 3" opacity=".45"/>
  </svg>`;
}
