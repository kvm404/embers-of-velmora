#!/usr/bin/env node
/**
 * Screenshot every UI screen with sample data (`?uidemo`).
 *
 *   node scripts/ui-shots.mjs [--url http://localhost:5173] [--out shots/ui] [--width 1280 --height 720]
 *
 * Saves loader, title, intro, hud, hud-events, lore, lowhp, underwater, inventory, journal,
 * journal-lore, map, pause, settings, controls, death, win and a 1440p HUD shot, plus the
 * gameplay moments (shard banner, breath ring, autosave indicator).
 * A save is seeded in localStorage so Continue and the overwrite prompt are exercised.
 * Fails (exit 1) on page errors or console errors, like smoke.mjs.
 */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};
const outDir = opt('out', 'shots/ui');
const width = Number(opt('width', '1280'));
const height = Number(opt('height', '720'));
mkdirSync(outDir, { recursive: true });

let server;
let url = opt('url');
if (!url) {
  const port = 5190 + Math.floor(Math.random() * 500);
  server = spawn('npx', ['vite', '--port', String(port), '--strictPort'], { stdio: 'pipe' });
  url = `http://localhost:${port}`;
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('vite did not start')), 60000);
    server.stdout.on('data', (d) => { if (String(d).includes('Local')) { clearTimeout(t); resolve(); } });
    server.stderr.on('data', (d) => process.stderr.write(d));
  });
}

const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome-stable',
  args: ['--use-angle=vulkan', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required'],
});
const page = await browser.newPage({ viewport: { width, height } });
const errors = [];
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}\n${e.stack ?? ''}`));
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(`console.error: ${m.text()}`);
  if (process.env.VERBOSE) console.log(`[page:${m.type()}] ${m.text()}`);
});

const shot = async (name) => {
  await page.screenshot({ path: path.join(outDir, `${name}.png`) });
  console.log(`shot ${name}`);
};
const emit = (type, payload = {}) => page.evaluate(([t, p]) => window.__game.events.emit(t, p), [type, payload]);
const state = (fn, arg) => page.evaluate(`(${fn})(window.__game.ctx.state, ${JSON.stringify(arg ?? null)})`);
const wait = (ms) => page.waitForTimeout(ms);

// Seed a save (gameplay/Save format) so Continue is live and New Game asks before overwriting.
await page.addInitScript(() => {
  if (sessionStorage.getItem('uishots.seeded')) return;
  sessionStorage.setItem('uishots.seeded', '1');
  localStorage.setItem('tidebound.save.v1', JSON.stringify({
    version: 1, savedAt: Date.now() - 2 * 3600e3, data: { save: { time: { hours: 16, day: 3 } } },
  }));
});
const pin = (p) => page.evaluate((v) => Object.assign(window.__uidemo.pin, v), p);

const sep = url.includes('?') ? '&' : '?';
await page.goto(`${url}/${sep}uidemo`.replace(/([^:])\/\//, '$1/'), { waitUntil: 'domcontentloaded' });
await wait(700);
await shot('loader');
await page.waitForFunction(() => window.__game && window.__game.ctx.world, null, { timeout: 120000 });
await page.waitForFunction(() => !document.querySelector('.boot-loader'), null, { timeout: 120000 });
await wait(3200);
await shot('title');

// New game → confirm (demo has a fake save) → intro cards.
await page.click('.tb-title [data-act="new"]');
await wait(400);
await shot('title-confirm');
await page.click('.tb-title [data-act="confirm-new"]');
await wait(3600);
await shot('intro');
await wait(5200);
await shot('hud');

// Transient HUD events.
await emit('item:pickup', { item: 'wood', count: 3 });
await emit('item:pickup', { item: 'fiber', count: 2 });
await emit('toast', { text: 'Discovered: The Old Stones', kind: 'good' });
await state((s) => { s.quest.objective = 'Climb to the temple steps and look for a way inside.'; });
await emit('quest:updated', { id: 'three_shards', title: 'Three Sun Shards', objective: 'Climb to the temple steps and look for a way inside.' });
await wait(500);
await shot('hud-events');
await emit('lore:found', { id: 'tablet_1', title: 'The First Tablet', text: 'We lit the fire on the mountain so the sun would know its way home. When the fire sleeps, the sea forgets us.' });
await wait(1200);
await shot('lore');

await pin({ interaction: { label: null, action: null, hint: null, health: null } });
await state((s) => { s.survival.health = 14; s.survival.stamina = 12; });
await emit('player:damaged', { amount: 18, source: 'boar' });
await wait(120);
await shot('lowhp');
// PlayerController and Survival rewrite these every frame; UiDemo pins hold them for the shot.
await state((s) => { s.survival.health = 64; s.survival.stamina = 55; });
await pin({ underwater: true, oxygen: 22, interaction: { label: 'Palm Tree', action: '[LMB] Chop', hint: null, health: 0.62 } });
await emit('player:oxygen', { low: true });
await wait(600);
await shot('underwater');
await pin({ underwater: false, oxygen: 100, torchLit: true });
await emit('player:oxygen', { low: false });
await emit('shard:collected', { id: 'temple', total: 2, position: { x: 0, y: 0, z: 0 } });
await emit('game:saved', {});
await wait(1300);
await shot('moment');
await pin({ torchLit: false });

// Panels via their real hotkeys.
await emit('quest:completed', { id: 'washed_ashore', title: 'Washed Ashore' });
await emit('quest:completed', { id: 'first_night', title: 'First Night' });
await wait(4200); // let the lore card and toasts clear
await page.keyboard.press('Tab');
await wait(500);
await page.hover('.tb-islot[data-index="4"]');
await wait(300);
await shot('inventory');
await page.keyboard.press('KeyJ');
await wait(500);
await shot('journal');
await page.click('.tb-jnav [data-tab="lore"]');
await wait(300);
await shot('journal-lore');
await page.keyboard.press('KeyM');
await wait(800);
await shot('map');
await page.keyboard.press('Escape');
await wait(300);

// Pause, settings, controls.
await page.keyboard.press('Escape');
await wait(900);
await shot('pause');
await page.click('.tb-pause [data-act="settings"]');
await wait(700);
await shot('settings');
await page.click('.tb-pause [data-act="controls"]');
await wait(700);
await shot('controls');
await page.keyboard.press('Escape');
await page.keyboard.press('Escape');
await wait(600);

// Death & win.
// Real death: Survival kills, fades, and respawns on its own after ~3.2 s.
await emit('player:hurt', { amount: 999, source: 'starvation' });
await wait(2500);
await shot('death');
await page.waitForFunction(() => !document.querySelector('.tb-death.show'), null, { timeout: 15000 });
await wait(1500);
await emit('game:win', {});
await wait(4800);
await shot('win');
await page.click('.tb-win [data-act="title"]');
await wait(2500);

// Larger viewport HUD check.
await page.click('.tb-title [data-act="continue"]');
await page.setViewportSize({ width: 2560, height: 1440 });
await wait(3000);
await shot('hud-1440p');

await browser.close();
server?.kill();

if (errors.length) {
  console.error(`\n${errors.length} error(s):`);
  for (const e of errors.slice(0, 20)) console.error(' -', e);
  process.exit(1);
}
console.log('UI SHOTS OK');
