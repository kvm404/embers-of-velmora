#!/usr/bin/env node
/**
 * Headless check that walking animals stay out of the water and the torch
 * won't burn while swimming.
 *
 *   node scripts/shore-test.mjs [--url http://localhost:5173] [--out shots]
 *
 * At night, swims the player just off the spawn beach with Night Stalkers on
 * the sand and samples every stalker for a while: none may stand in the sea.
 * A stalker dropped into the shallows must wade back out. Then checks that
 * the torch douses on entering the water, won't relight while swimming, and
 * lights again on land. Saves `shore-stalkers.png`. Exits 1 on any failed check
 * or page/console error.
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
const outDir = opt('out', 'shots');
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
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}\n${e.stack ?? ''}`));
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(`console.error: ${m.text()}`);
  if (process.env.VERBOSE) console.log(`[page:${m.type()}] ${m.text()}`);
});

let failed = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  if (!ok) failed++;
};
const wait = (ms) => page.waitForTimeout(ms);
const S = (fn, arg) => page.evaluate(fn, arg);

await page.goto(url, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__game && window.__game.ctx.world, null, { timeout: 120000 });
await page.waitForFunction(() => !document.querySelector('.boot-loader'), null, { timeout: 120000 }).catch(() => {});
await S(() => {
  const g = window.__game;
  g.ctx.state.paused = false;
  g.ctx.state.started = true;
  g.events.emit('game:start', {});
  document.querySelectorAll('[data-title-screen]').forEach((el) => el.remove());
});
await wait(1500);

// Walk out from the spawn point to find the waterline, a swim spot past it and dry sand behind it.
const site = await S(() => {
  const { world } = window.__game.ctx;
  const sp = world.landmarks.spawn;
  for (let a = 0; a < 32; a++) {
    const dx = Math.cos(a / 32 * Math.PI * 2), dz = Math.sin(a / 32 * Math.PI * 2);
    let shore = -1;
    for (let r = 0; r < 120; r += 0.5) {
      if (world.heightAt(sp.x + dx * r, sp.z + dz * r) < world.seaLevel) { shore = r; break; }
    }
    if (shore < 0) continue;
    // Swim spot: well out of wading depth, reached within 30 m of the waterline.
    let swim = -1;
    for (let r = shore; r < shore + 30; r += 0.5) {
      if (world.heightAt(sp.x + dx * r, sp.z + dz * r) < world.seaLevel - 3) { swim = r + 3; break; }
    }
    if (swim < 0) continue;
    const land = shore - 12;
    if (world.heightAt(sp.x + dx * land, sp.z + dz * land) < world.seaLevel + 1.2) continue;
    return {
      dx, dz,
      swim: { x: sp.x + dx * swim, z: sp.z + dz * swim },
      land: { x: sp.x + dx * land, z: sp.z + dz * land },
      shallow: { x: sp.x + dx * (shore + 2), z: sp.z + dz * (shore + 2) },
    };
  }
  return null;
});
check('found a beach with swimmable water', !!site);
if (!site) process.exit(1);

// ── Stalkers vs. a swimming player ─────────────────────────────────────────
await S((s) => {
  const ctx = window.__game.ctx;
  ctx.get('dev').setTime(22);
  const cr = ctx.get('creatures');
  cr.clear('stalker');
  ctx.get('player').teleport(s.swim.x, ctx.world.seaLevel - 1, s.swim.z);
  // Look back at the beach.
  ctx.state.player.yaw = Math.atan2(s.dx, s.dz);
  ctx.state.player.pitch = -0.15;
  // Three hunters on the sand, spread along the beach.
  const px = -s.dz, pz = s.dx;
  window.__ids = [-8, 0, 8].map((o) => cr.spawnAt('stalker', s.land.x + px * o, s.land.z + pz * o).id);
}, site);
await wait(1500);
const swimState = await S(() => {
  const { state, world } = window.__game.ctx;
  const f = state.player.feet;
  return { inWater: state.player.inWater, feet: f.y.toFixed(2), ground: world.heightAt(f.x, f.z).toFixed(2), water: world.waterHeightAt(f.x, f.z).toFixed(2) };
});
check('player is swimming', swimState.inWater, JSON.stringify(swimState));

const samples = [];
for (let i = 0; i < 48; i++) {
  await wait(250);
  samples.push(await S((ids) => {
    const { world, state } = window.__game.ctx;
    const cr = window.__game.ctx.get('creatures');
    const pl = state.player.feet;
    return ids.map((id) => {
      const s = cr.info('stalker', id);
      if (!s || !s.active) return null;
      return { h: world.heightAt(s.x, s.z) - world.seaLevel, d: Math.hypot(s.x - pl.x, s.z - pl.z), state: s.state };
    });
  }, await S(() => window.__ids)));
}
const all = samples.flat().filter(Boolean);
const lowest = Math.min(...all.map((s) => s.h));
const end = samples[samples.length - 1].filter(Boolean);
check('stalkers never step into the sea', all.length > 0 && lowest > 0.15, `lowest ground ${lowest.toFixed(2)} m above sea, ${all.length} samples`);
check('stalkers come down to the waterline and wait there', end.some((s) => s.h < 1.5 && s.state === 'stalk'),
  end.map((s) => `${s.state} ${s.h.toFixed(2)} m`).join(', '));
await page.screenshot({ path: path.join(outDir, 'shore-stalkers.png') });

// A stalker dropped in the shallows wades back out.
const wet = await S((s) => {
  const ctx = window.__game.ctx;
  const id = ctx.get('creatures').spawnAt('stalker', s.shallow.x, s.shallow.z).id;
  return { id, h: ctx.world.heightAt(s.shallow.x, s.shallow.z) - ctx.world.seaLevel };
}, site);
await wait(5000);
const out = await S((id) => {
  const ctx = window.__game.ctx;
  const s = ctx.get('creatures').info('stalker', id);
  return s && s.active ? ctx.world.heightAt(s.x, s.z) - ctx.world.seaLevel : null;
}, wet.id);
check('stalker dropped in the water wades out', out === null || out > 0.15, `from ${wet.h.toFixed(2)} to ${out === null ? 'despawned' : out.toFixed(2)} m`);

// ── Torch and water ────────────────────────────────────────────────────────
const sel = (item) => S((it) => {
  const ctx = window.__game.ctx;
  if (!ctx.get('inventory').count(it)) ctx.events.emit('inventory:add', { item: it, count: 1 });
  const i = ctx.state.inventory.slots.findIndex((s) => s && s.item === it);
  if (i >= 6) ctx.events.emit('ui:moveSlot', { from: i, to: 0 });
  ctx.events.emit('ui:selectSlot', { index: i >= 6 ? 0 : i });
}, item);
const lit = () => S(() => window.__game.ctx.state.player.torchLit);
await S(() => window.__game.ctx.get('creatures').clear('stalker'));
await sel('torch');
await wait(600);
check('equipping the torch while swimming leaves it unlit', (await lit()) === false);
await page.keyboard.press('f');
await wait(200);
check('F will not light the torch while swimming', (await lit()) === false);

await S((s) => { const ctx = window.__game.ctx; ctx.get('player').teleport(s.land.x, ctx.world.heightAt(s.land.x, s.land.z) + 0.05, s.land.z); }, site);
await wait(800);
await page.keyboard.press('f');
await wait(200);
check('F lights the torch on land', (await lit()) === true);

await S((s) => window.__game.ctx.get('player').teleport(s.swim.x, window.__game.ctx.world.seaLevel - 1, s.swim.z), site);
await wait(800);
check('entering the water douses the torch', (await lit()) === false);

await browser.close();
server?.kill();
if (errors.length) {
  console.error(`\n${errors.length} error(s):`);
  for (const e of errors.slice(0, 20)) console.error(' -', e);
  process.exit(1);
}
if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
console.log('SHORE OK');
