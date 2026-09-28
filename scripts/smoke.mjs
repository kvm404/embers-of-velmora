#!/usr/bin/env node
/**
 * Headless smoke test + screenshot tool.
 *
 *   node scripts/smoke.mjs [--url http://localhost:5173] [--out shots] [--wait 4000]
 *                          [--quality low|medium|high|ultra] [--strict-shaders]
 *                          [--shot name:x,y,z,yaw,pitch[,hours[,rain]]] ...
 *
 * `rain` (0..1) forces a rain shower through the Weather system for that shot
 * (omit it to let the weather run naturally). `--strict-shaders` also fails on
 * WebGL shader compile warnings.
 *
 * Starts a Vite dev server if --url is not given, loads the game, starts play,
 * optionally teleports the player for each --shot and saves PNGs. Fails (exit 1)
 * on uncaught page errors or console errors.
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
const shots = [];
args.forEach((a, i) => { if (a === '--shot') shots.push(args[i + 1]); });
const outDir = opt('out', 'shots');
const waitMs = Number(opt('wait', '4000'));
const width = Number(opt('width', '1280'));
const height = Number(opt('height', '720'));
const quality = opt('quality');
const strictShaders = args.includes('--strict-shaders');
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
if (quality) await page.addInitScript((q) => localStorage.setItem('tidebound.quality', q), quality);
const errors = [];
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}\n${e.stack ?? ''}`));
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(`console.error: ${m.text()}`);
  if (strictShaders && m.type() === 'warning' && /WebGLProgram|shader|Shader/.test(m.text())) errors.push(`shader warning: ${m.text()}`);
  if (process.env.VERBOSE) console.log(`[page:${m.type()}] ${m.text()}`);
});

const t0 = Date.now();
await page.goto(url, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__game && window.__game.ctx.world, null, { timeout: 120000 });
// Wait until the loader is removed (init finished).
await page.waitForFunction(() => !document.querySelector('.boot-loader'), null, { timeout: 120000 }).catch(() => {});
console.log(`loaded in ${Date.now() - t0} ms`);

// Start the game without pointer lock (headless).
await page.evaluate(() => {
  const g = window.__game;
  g.ctx.state.paused = false;
  g.ctx.state.started = true;
  g.events.emit('game:start', {});
  document.querySelectorAll('[data-title-screen]').forEach((el) => el.remove());
});
await page.waitForTimeout(waitMs);

const fps = await page.evaluate(() => new Promise((res) => {
  let n = 0; const s = performance.now();
  const f = () => { n++; if (performance.now() - s < 2000) requestAnimationFrame(f); else res(n / 2); };
  requestAnimationFrame(f);
}));
console.log(`fps (headless, not representative): ${fps}`);

await page.screenshot({ path: path.join(outDir, 'spawn.png') });
for (const spec of shots) {
  const [name, rest] = spec.split(':');
  const [x, y, z, yaw = 0, pitch = 0, hours, rain] = rest.split(',').map((v) => (v === '' ? NaN : Number(v)));
  await page.evaluate(({ x, y, z, yaw, pitch, hours, rain }) => {
    const g = window.__game;
    const player = g.ctx.get('player');
    const ground = g.ctx.world.heightAt(x, z);
    player.teleport(x, Number.isFinite(y) ? y : ground, z);
    player.noclip = !Number.isFinite(y) ? false : y > ground + 3;
    g.ctx.state.player.yaw = yaw;
    g.ctx.state.player.pitch = pitch;
    if (Number.isFinite(hours)) g.ctx.state.time.hours = hours;
    g.ctx.get('weather')?.force?.(Number.isFinite(rain) ? rain : null);
  }, { x, y, z, yaw, pitch, hours, rain });
  await page.waitForTimeout(2500);
  await page.screenshot({ path: path.join(outDir, `${name}.png`) });
  console.log(`shot ${name}`);
}

await browser.close();
server?.kill();

if (errors.length) {
  console.error(`\n${errors.length} error(s):`);
  for (const e of errors.slice(0, 20)) console.error(' -', e);
  process.exit(1);
}
console.log('SMOKE OK');
