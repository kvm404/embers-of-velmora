#!/usr/bin/env node
/**
 * First-person arm / held-item contact sheet.
 *
 *   node scripts/armshots.mjs [--url http://localhost:5173] [--out shots/arms] [--only name,name]
 *
 * Loads the game with `?dev`, equips every holdable item in turn (plus a few
 * animation poses frozen mid-way: axe swing, drinking, eating, raft paddling),
 * saves one PNG per pose, an empty-hands close-up and `grid.png` (a montage made
 * with ImageMagick, if installed). Exits 1 on page/console errors.
 */
import { chromium } from 'playwright';
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};
const outDir = opt('out', 'shots/arms');
const only = opt('only')?.split(',');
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
  args: ['--use-angle=vulkan', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error') errors.push(`console.error: ${m.text()}`); });

await page.goto(`${url}/?dev`, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__game && window.__game.ctx.world && window.__dev, null, { timeout: 120000 });
await page.waitForFunction(() => !document.querySelector('.boot-loader'), null, { timeout: 120000 }).catch(() => {});
await page.evaluate(() => {
  const g = window.__game;
  g.ctx.state.paused = false;
  g.ctx.state.started = true;
  g.events.emit('game:start', {});
  document.querySelectorAll('[data-title-screen]').forEach((el) => el.remove());
  window.__dev.god(true);
  window.__dev.setTime(10.5);
  // Hide the HUD so the hands are unobstructed.
  const ui = document.querySelector('#ui');
  if (ui) ui.style.visibility = 'hidden';
  // Mark the screen centre (where the crosshair sits) so aim alignment shows in the shots.
  const dot = document.createElement('div');
  dot.style.cssText = 'position:fixed;left:50%;top:50%;width:6px;height:6px;margin:-3px 0 0 -3px;border-radius:50%;background:#f33;box-shadow:0 0 0 1px #000;z-index:99;pointer-events:none';
  document.body.appendChild(dot);
});
await page.waitForTimeout(3000);

/** Equip `item` (or empty hands), wait for the raise, then optionally freeze an animation. */
async function pose(name, item, anim) {
  if (only && !only.includes(name)) return;
  await page.evaluate(({ item }) => {
    const g = window.__game, ctx = g.ctx;
    ctx.state.paused = false;
    const pl = ctx.state.player;
    pl.yaw = 0.6; pl.pitch = -0.05;
    const inv = ctx.state.inventory;
    if (item) {
      let idx = inv.slots.findIndex((s, i) => i < 6 && s?.item === item);
      if (idx < 0) {
        // Clear the hotbar so the new item lands in it.
        for (let i = 0; i < 6; i++) inv.slots[i] = null;
        window.__dev.give(item, 1);
        idx = inv.slots.findIndex((s, i) => i < 6 && s?.item === item);
      }
      ctx.events.emit('ui:selectSlot', { index: idx });
    } else {
      for (let i = 0; i < 6; i++) inv.slots[i] = null;
      ctx.events.emit('ui:selectSlot', { index: 5 });
      ctx.events.emit('ui:selectSlot', { index: 0 });
    }
  }, { item });
  await page.waitForTimeout(900);
  // Freeze in the same tick the animation time is set, so the shot shows exactly that time.
  await page.evaluate(`${anim ?? ''};window.__game.ctx.state.paused = true;`);
  await page.waitForTimeout(250);
  await page.screenshot({ path: path.join(outDir, `${name}.png`) });
  await page.evaluate(() => {
    const vm = window.__game.ctx.get('viewmodel');
    vm.swing = null; vm.use = null; vm.blockT = 0;
    window.__game.ctx.state.paused = false;
  });
  console.log(`shot ${name}`);
}

const swingAt = (t) => `(() => { const vm = window.__game.ctx.get('viewmodel'); vm.swing = { style: 'chop', t: ${t} }; })()`;
const useAt = (kind, t) => `(() => { const vm = window.__game.ctx.get('viewmodel'); vm.use = { kind: '${kind}', t: ${t} }; })()`;

await pose('empty', null);
await pose('axe', 'stone_axe');
await pose('axe_windup', 'stone_axe', swingAt(0.13));
await pose('axe_mid', 'stone_axe', swingAt(0.17));
await pose('axe_strike', 'stone_axe', swingAt(0.3));
await pose('spear', 'spear');
await pose('axe_impact', 'stone_axe', swingAt(0.19));
await pose('torch_swipe', 'torch', `(() => { const vm = window.__game.ctx.get('viewmodel'); vm.swing = { style: 'swipe', t: 0.19 }; })()`);
await pose('spear_thrust', 'spear', `(() => { const vm = window.__game.ctx.get('viewmodel'); vm.swing = { style: 'thrust', t: 0.19 }; })()`);
await pose('torch', 'torch');
const blockOn = `(() => { const vm = window.__game.ctx.get('viewmodel'); vm.blockT = 1; })()`;
await pose('axe_block', 'stone_axe', blockOn);
await pose('spear_block', 'spear', blockOn);
await pose('torch_block', 'torch', blockOn);
await pose('berries', 'berries');
await pose('berries_eat', 'berries', useAt('eat', 0.5));
await pose('cooked_fish', 'cooked_fish');
await pose('coconut', 'coconut');
await pose('wood', 'wood');
await pose('flask', 'water_flask_full');
await pose('flask_drink', 'water_flask_full', useAt('drink', 0.5));
await pose('campfire', 'campfire');
await pose('punch', null, `(() => { const vm = window.__game.ctx.get('viewmodel'); vm.swing = { style: 'punch', t: 0.12 }; })()`);

// Raft paddling: place a raft on open water and board it.
if (!only || only.includes('raft')) {
  await page.evaluate(() => {
    const ctx = window.__game.ctx;
    ctx.state.paused = false;
    const inv = ctx.state.inventory;
    for (let i = 0; i < 6; i++) inv.slots[i] = null;
    ctx.events.emit('ui:selectSlot', { index: 1 });
    const b = ctx.get('building');
    const sp = ctx.world.landmarks.spawn;
    let wx = sp.x, wz = sp.z;
    for (let d = 0; d < 200; d += 1) { wz = sp.z + d; if (ctx.world.heightAt(wx, wz) < -2.5) break; }
    const s = b.place('raft', wx, ctx.world.waterHeightAt(wx, wz), wz, 0);
    b.board(s);
    ctx.state.player.yaw = Math.PI;
    ctx.state.player.pitch = -0.1;
  });
  await page.keyboard.down('w');
  await page.waitForTimeout(1800);
  for (const [n, pt] of [['raft_a', 0.1], ['raft_b', 0.8]]) {
    await page.evaluate((pt) => {
      const vm = window.__game.ctx.get('viewmodel');
      vm.paddleT = pt;
      window.__game.ctx.state.paused = true;
    }, pt);
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(outDir, `${n}.png`) });
    await page.evaluate(() => { window.__game.ctx.state.paused = false; });
    console.log(`shot ${n}`);
  }
  await page.keyboard.up('w');
}

await browser.close();
server?.kill();

// Empty-hands close-up (bottom of frame, 2x) and the contact sheet.
try {
  if (!only || only.includes('empty')) {
    execFileSync('magick', [path.join(outDir, 'empty.png'), '-crop', '1280x400+0+320', '-resize', '200%', path.join(outDir, 'empty_closeup.png')]);
  }
  if (!only) {
    const names = ['empty', 'punch', 'axe', 'axe_windup', 'axe_strike', 'spear', 'spear_thrust', 'torch', 'berries', 'berries_eat',
      'cooked_fish', 'coconut', 'wood', 'flask', 'flask_drink', 'campfire', 'raft_a', 'raft_b'];
    execFileSync('montage', ['-label', '%t', '-pointsize', '22', ...names.map((n) => path.join(outDir, `${n}.png`)),
      '-geometry', '640x360+4+4', '-tile', '3x', '-background', '#222', '-fill', 'white', path.join(outDir, 'grid.png')]);
    console.log(`grid: ${path.join(outDir, 'grid.png')}`);
  }
} catch (e) {
  console.warn('montage failed:', e.message);
}

if (errors.length) {
  console.error(`\n${errors.length} error(s):`);
  for (const e of errors.slice(0, 20)) console.error(' -', e);
  process.exit(1);
}
console.log('ARMSHOTS OK');
