#!/usr/bin/env node
/**
 * Scripted playthrough of the survival loop in headless Chrome.
 *
 *   node scripts/playtest.mjs [--url http://localhost:5173] [--out shots]
 *
 * Drives the real systems through page.evaluate plus real key/mouse input:
 * opens the crate, crafts an axe, places a campfire, checks survival drain,
 * dies and respawns, reads the tablet, collects the shards, paddles a raft,
 * saves/loads, lights the beacon and waits for the win. Saves screenshots of
 * the view model, a campfire at night, a shard and the beacon. Exits 1 on any
 * failed check or page/console error.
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
const shot = async (name) => page.screenshot({ path: path.join(outDir, `${name}.png`) });

await page.goto(`${url}/?dev`, { waitUntil: 'domcontentloaded' });
await page.evaluate(() => { try { localStorage.removeItem('tidebound.save.v1'); } catch { /* */ } });
await page.waitForFunction(() => window.__game && window.__game.ctx.world, null, { timeout: 120000 });
await page.waitForFunction(() => !document.querySelector('.boot-loader'), null, { timeout: 120000 }).catch(() => {});

// Helpers installed in the page.
await page.evaluate(() => {
  const g = window.__game;
  const ctx = g.ctx;
  window.__log = [];
  const log = (type) => ctx.events.on(type, (p) => window.__log.push({ type, p }));
  for (const t of ['item:pickup', 'item:crafted', 'build:placed', 'player:died', 'player:respawn', 'quest:updated',
    'quest:completed', 'lore:found', 'shard:collected', 'beacon:lit', 'rescue:ship', 'game:win', 'game:saved',
    'raft:board', 'raft:disembark', 'player:swing', 'player:drink', 'toast']) log(t);
  window.__t = {
    count: (item) => ctx.get('inventory').count(item),
    events: (type) => window.__log.filter((e) => e.type === type),
    /** Stand `dist` m from `p` (horizontal), on the ground, looking at `aimY` above p.y. */
    standAndAim(p, dist = 2, angle = 0.6, aimY = 0.3) {
      const x = p.x + Math.cos(angle) * dist;
      const z = p.z + Math.sin(angle) * dist;
      const pc = ctx.get('player');
      pc.noclip = false;
      pc.teleport(x, ctx.world.heightAt(x, z) + 0.05, z);
      const s = ctx.state.player;
      const dx = p.x - s.position.x, dz = p.z - s.position.z, dy = p.y + aimY - s.position.y;
      s.yaw = Math.atan2(-dx, -dz);
      s.pitch = Math.atan2(dy, Math.hypot(dx, dz));
    },
    selectItem(item) {
      const i = ctx.state.inventory.slots.findIndex((s) => s && s.item === item);
      if (i < 0) return false;
      if (i >= 6) ctx.events.emit('ui:moveSlot', { from: i, to: 0 });
      ctx.events.emit('ui:selectSlot', { index: i >= 6 ? 0 : i });
      return true;
    },
  };
  ctx.state.paused = false;
  ctx.state.started = true;
  ctx.events.emit('game:start', {});
});
await wait(1500);

const S = (fn, arg) => page.evaluate(fn, arg);

// ── 1. Washed Ashore: open the crate ────────────────────────────────────────
let q = await S(() => ({ ...window.__game.ctx.state.quest }));
check('starts on Washed Ashore with a waypoint', q.id === 'washed_ashore' && !!q.waypoint, q.id);
await S(() => {
  const p = window.__game.ctx.get('quests').pointsOfInterest().crate;
  window.__t.standAndAim(p, 1.8, 0.9, 0.3);
});
await wait(400);
const prompt = await S(() => ({ ...window.__game.ctx.state.interaction }));
check('crosshair prompt on crate', prompt.label === 'Supply Crate' && /\[E\] Open/.test(prompt.action ?? ''), `${prompt.label} / ${prompt.action}`);
await page.keyboard.press('e');
await wait(400);
const crate = await S(() => ['fiber', 'flint', 'water_flask', 'berries'].map((i) => window.__t.count(i)));
check('crate gives 2 fiber, 1 flint, flask, 2 berries', crate.join() === '2,1,1,2', crate.join());
q = await S(() => ({ ...window.__game.ctx.state.quest }));
check('quest advances to Make Camp', q.id === 'make_camp', q.id);

// ── 2. Survival drain ────────────────────────────────────────────────────────
const s0 = await S(() => ({ ...window.__game.ctx.state.survival }));
await wait(3000);
const s1 = await S(() => ({ ...window.__game.ctx.state.survival }));
check('hunger and thirst drain over time', s1.hunger < s0.hunger && s1.thirst < s0.thirst, `hunger ${s0.hunger.toFixed(2)}→${s1.hunger.toFixed(2)}, thirst ${s0.thirst.toFixed(2)}→${s1.thirst.toFixed(2)}`);

// Eat berries with LMB.
await S(() => { window.__game.ctx.state.survival.hunger = 50; window.__t.selectItem('berries'); });
await wait(500);
await page.mouse.click(640, 360);
await wait(400);
const ate = await S(() => ({ hunger: window.__game.ctx.state.survival.hunger, berries: window.__t.count('berries') }));
check('LMB eats selected food', ate.berries === 1 && ate.hunger > 55, `berries ${ate.berries}, hunger ${ate.hunger.toFixed(1)}`);

// ── 3. Craft a stone axe ────────────────────────────────────────────────────
await S(() => {
  const ev = window.__game.ctx.events;
  ev.emit('inventory:add', { item: 'wood', count: 2 });
  ev.emit('inventory:add', { item: 'stone', count: 2 });
});
const can = await S(() => window.__game.ctx.get('crafting').canCraft('stone_axe'));
check('canCraft(stone_axe) with materials', can === true);
await S(() => window.__game.ctx.events.emit('ui:craft', { result: 'stone_axe' }));
const axe = await S(() => ({ axe: window.__t.count('stone_axe'), wood: window.__t.count('wood'), fiber: window.__t.count('fiber') }));
check('crafted a stone axe, ingredients consumed', axe.axe === 1 && axe.wood === 0 && axe.fiber === 0, JSON.stringify(axe));
const cantFire = await S(() => window.__game.ctx.get('crafting').canCraft('cooked_fish'));
check('needsFire recipe blocked away from fire', cantFire === false);

// Swing the axe (LMB) and screenshot the view model mid-swing.
await S(() => window.__t.selectItem('stone_axe'));
await wait(700);
await S(() => { const s = window.__game.ctx.state.player; s.pitch = -0.1; });
await shot('viewmodel-axe');
await page.mouse.click(640, 360);
await wait(130);
await shot('viewmodel-axe-swing');
await wait(700);
check('LMB swing emits player:swing', (await S(() => window.__t.events('player:swing').length)) > 0);

// ── 4. Build a campfire ─────────────────────────────────────────────────────
await S(() => {
  const ev = window.__game.ctx.events;
  ev.emit('inventory:add', { item: 'wood', count: 5 });
  ev.emit('inventory:add', { item: 'stone', count: 4 });
  ev.emit('ui:craft', { result: 'campfire' });
  // Walk inland onto flat grass near spawn.
  const ctx = window.__game.ctx;
  const sp = ctx.world.landmarks.spawn;
  let best = null;
  for (let r = 6; r < 60 && !best; r += 3) {
    for (let a = 0; a < 16 && !best; a++) {
      const x = sp.x + Math.cos(a / 16 * Math.PI * 2) * r, z = sp.z + Math.sin(a / 16 * Math.PI * 2) * r;
      const h = ctx.world.heightAt(x, z);
      if (h > 2 && ctx.world.normalAt(x, z)[1] > 0.97) best = { x, z };
    }
  }
  const pc = ctx.get('player');
  pc.teleport(best.x, ctx.world.heightAt(best.x, best.z) + 0.05, best.z);
  ctx.state.player.pitch = -0.55;
  window.__t.selectItem('campfire');
});
await wait(900);
const ghost = await S(() => ({ ...window.__game.ctx.state.interaction }));
check('placement ghost prompt', /Place Campfire/.test(ghost.label ?? ''), `${ghost.label} / ${ghost.action} / ${ghost.hint}`);
await page.mouse.click(640, 360);
await wait(500);
const fire = await S(() => ({ n: window.__game.ctx.state.campfires.length, left: window.__t.count('campfire') }));
check('campfire placed and added to state.campfires', fire.n === 1 && fire.left === 0, JSON.stringify(fire));
q = await S(() => ({ ...window.__game.ctx.state.quest }));
check('Make Camp complete → The Old Stones', q.id === 'old_stones', q.id);
check('campfire can cook now', await S(() => { window.__game.ctx.events.emit('inventory:add', { item: 'raw_fish', count: 1 }); return window.__game.ctx.get('crafting').canCraft('cooked_fish'); }));

// Night shot at the campfire (no Sky system yet, so darken the placeholder lights by hand).
await S(() => {
  const ctx = window.__game.ctx;
  const f = ctx.state.campfires[0];
  ctx.events.emit('ui:selectSlot', { index: 5 }); // empty slot: bare hands
  window.__t.standAndAim(f, 3.2, 2.2, 0.2);
  ctx.state.time.hours = 21;
  ctx.state.time.daylight = 0;
  ctx.scene.traverse((o) => {
    if (o.isHemisphereLight) { o.userData.i = o.intensity; o.intensity = 0.08; }
    if (o.isDirectionalLight) { o.userData.i = o.intensity; o.intensity = 0.05; }
  });
  window.__bg = ctx.scene.background?.clone?.() ?? null;
  ctx.scene.background?.set?.('#0a1020');
  ctx.scene.fog.color.set('#0a1020');
});
await wait(2500);
await shot('campfire-night');
await S(() => {
  const ctx = window.__game.ctx;
  ctx.events.emit('inventory:add', { item: 'torch', count: 1 });
  window.__t.selectItem('torch');
  const s = ctx.state.player;
  s.yaw += 2.4; // look away from the fire into the dark
  s.pitch = -0.2;
});
await wait(1500);
const lit = await S(() => window.__game.ctx.state.player.torchLit);
check('equipping the torch lights it (torchLit)', lit === true);
await shot('torch-night');
await page.keyboard.press('f');
await wait(200);
check('F douses the torch', (await S(() => window.__game.ctx.state.player.torchLit)) === false);
await page.keyboard.press('f');
await S(() => window.__game.ctx.events.emit('ui:selectSlot', { index: 5 }));
await S(() => {
  const ctx = window.__game.ctx;
  ctx.scene.traverse((o) => { if ((o.isHemisphereLight || o.isDirectionalLight) && o.userData.i !== undefined) o.intensity = o.userData.i; });
  if (window.__bg) ctx.scene.background?.copy?.(window.__bg);
  if (window.__bg) ctx.scene.fog?.color?.copy?.(window.__bg);
  ctx.state.time.hours = 10;
  ctx.state.time.daylight = 1;
});

// ── 5. Damage, death and respawn at the campfire ────────────────────────────
await S(() => window.__game.ctx.events.emit('player:hurt', { amount: 20, source: 'test' }));
const hp = await S(() => window.__game.ctx.state.survival.health);
check('player:hurt applies damage', hp <= 80.5, hp.toFixed(1));
await S(() => {
  const ctx = window.__game.ctx;
  const sp = ctx.world.landmarks.spawn;
  ctx.get('player').teleport(sp.x + 20, sp.y, sp.z);
  ctx.events.emit('player:hurt', { amount: 999, source: 'test' });
});
const dead = await S(() => ({ alive: window.__game.ctx.state.player.alive, died: window.__t.events('player:died').length }));
check('lethal damage kills and emits player:died', !dead.alive && dead.died === 1);
await wait(4500);
const resp = await S(() => {
  const ctx = window.__game.ctx;
  const f = ctx.state.campfires[0], p = ctx.state.player.feet;
  return { alive: ctx.state.player.alive, d: Math.hypot(f.x - p.x, f.z - p.z), stone: window.__t.count('stone_axe') };
});
check('respawned by the campfire with inventory kept', resp.alive && resp.d < 4 && resp.stone === 1, `dist ${resp.d.toFixed(1)} m`);

// ── 6. The Old Stones: read the ruins tablet ────────────────────────────────
await S(() => window.__t.standAndAim(window.__game.ctx.get('quests').pointsOfInterest().tablet_ruins, 2, Math.PI * 0.5, 0.9));
await wait(400);
const tprompt = await S(() => window.__game.ctx.state.interaction.action);
await page.keyboard.press('e');
await wait(300);
const lore = await S(() => window.__t.events('lore:found').map((e) => e.p.id));
check('reading the ruins tablet emits lore:found', lore.includes('ruins'), `${tprompt} → ${lore.join()}`);
q = await S(() => ({ ...window.__game.ctx.state.quest }));
check('quest advances to Three Sun Shards', q.id === 'sun_shards', q.id);

// ── 7. Collect the three shards ─────────────────────────────────────────────
for (const id of ['temple', 'cave', 'lighthouse']) {
  await S((id) => window.__t.standAndAim(window.__game.ctx.get('quests').pointsOfInterest()[`shard_${id}`], 2.2, 1.2, 0), id);
  await wait(id === 'temple' ? 2200 : 500);
  if (id === 'temple') await shot('shard');
  const sp = await S(() => ({ ...window.__game.ctx.state.interaction, feet: window.__game.ctx.state.player.feet.toArray().map((v) => +v.toFixed(1)) }));
  await page.keyboard.press('e');
  await wait(300);
  const got = await S(() => window.__t.events('shard:collected').length);
  check(`shard ${id} collected`, got === ['temple', 'cave', 'lighthouse'].indexOf(id) + 1, `${sp.label} / ${sp.action} @ ${sp.feet}`);
}
const shards = await S(() => ({ n: window.__t.count('sun_shard'), q: window.__game.ctx.state.quest.shards, id: window.__game.ctx.state.quest.id }));
check('all three Sun Shards collected', shards.n === 3 && shards.q === 3 && shards.id === 'light_beacon', JSON.stringify(shards));

// ── 8. Raft: place on open water, board, paddle, disembark ──────────────────
const raft = await S(async () => {
  const ctx = window.__game.ctx;
  const b = ctx.get('building');
  const sp = ctx.world.landmarks.spawn;
  // Find sea ~6 m deep south of spawn.
  let wx = sp.x, wz = sp.z;
  for (let d = 0; d < 200; d += 1) { wz = sp.z + d; if (ctx.world.heightAt(wx, wz) < -2.5) break; }
  const s = b.place('raft', wx, ctx.world.waterHeightAt(wx, wz), wz, 0);
  b.board(s);
  const start = { x: s.group.position.x, z: s.group.position.z };
  return { start, aboard: !!b.aboard };
});
check('boarded the raft', raft.aboard);
await S(() => { window.__game.ctx.state.player.yaw = Math.PI; }); // face +z (out to sea)
await page.keyboard.down('w');
await wait(2500);
await page.keyboard.up('w');
const moved = await S((start) => {
  const b = window.__game.ctx.get('building');
  const s = b.aboard;
  return { d: Math.hypot(s.group.position.x - start.x, s.group.position.z - start.z), frozen: window.__game.ctx.get('player').frozen };
}, raft.start);
check('raft paddles with WASD while the player rides it', moved.d > 2 && moved.frozen, `moved ${moved.d.toFixed(1)} m`);
await shot('raft');
await S(() => { window.__game.ctx.state.player.yaw = 0; });
await page.keyboard.down('w');
await wait(3000);
await page.keyboard.up('w');
await wait(300);
await page.keyboard.press('e');
await wait(200);
const off = await S(() => ({ aboard: !!window.__game.ctx.get('building').aboard, prompt: window.__game.ctx.state.interaction.action }));
if (off.aboard) { await page.keyboard.press('e'); await wait(200); }
const off2 = await S(() => !!window.__game.ctx.get('building').aboard);
check('E disembarks', !off2, off.prompt ?? '');

// ── 9. Save / new game / continue ───────────────────────────────────────────
const saved = await S(() => {
  const ctx = window.__game.ctx;
  const save = ctx.get('save');
  const ok = save.saveNow();
  return { ok, has: save.hasSave(), inv: JSON.stringify(ctx.state.inventory.slots) };
});
check('saveNow writes tidebound.save.v1', saved.ok && saved.has);
await S(() => window.__game.ctx.get('save').newGame());
const fresh = await S(() => ({ q: window.__game.ctx.state.quest.id, fires: window.__game.ctx.state.campfires.length, items: window.__game.ctx.state.inventory.slots.filter(Boolean).length, has: window.__game.ctx.get('save').hasSave() }));
check('newGame resets quests, structures and inventory', fresh.q === 'washed_ashore' && fresh.fires === 0 && fresh.items === 0 && !fresh.has, JSON.stringify(fresh));
check('continueGame without a save returns false', (await S(() => window.__game.ctx.get('save').continueGame())) === false);

// Re-run a shortened progression, save, reload the page and continue.
await S(() => {
  const ctx = window.__game.ctx;
  const ev = ctx.events;
  ctx.get('quests').openCrate();
  ev.emit('inventory:add', { item: 'stone_axe', count: 1 });
  const b = ctx.get('building');
  const sp = ctx.world.landmarks.spawn;
  // A campfire 8 m inland.
  const x = sp.x, z = sp.z - 8;
  b.place('campfire', x, ctx.world.heightAt(x, z), z, 0);
  const q = ctx.get('quests');
  q.readTablet('ruins');
  q.collectShard(q.shards[0]);
  ctx.state.time.hours = 15.25;
  ctx.get('save').saveNow();
});
const before = await S(() => ({ q: window.__game.ctx.state.quest.id, shards: window.__t.count('sun_shard'), fires: window.__game.ctx.state.campfires.length, hours: window.__game.ctx.state.time.hours, inv: window.__game.ctx.state.inventory.slots.filter(Boolean).length }));
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__game && window.__game.ctx.world, null, { timeout: 120000 });
await page.waitForFunction(() => !document.querySelector('.boot-loader'), null, { timeout: 120000 }).catch(() => {});
const cont = await S(() => {
  const ctx = window.__game.ctx;
  const save = ctx.get('save');
  const has = save.hasSave();
  const ok = save.continueGame();
  ctx.state.paused = false;
  ctx.state.started = true;
  ctx.events.emit('game:start', {});
  return { has, ok, q: ctx.state.quest.id, shards: ctx.get('inventory').count('sun_shard'), fires: ctx.state.campfires.length, hours: ctx.state.time.hours, inv: ctx.state.inventory.slots.filter(Boolean).length };
});
check('continueGame after reload restores the run', cont.has && cont.ok && cont.q === before.q && cont.shards === before.shards && cont.fires === before.fires && cont.inv === before.inv && Math.abs(cont.hours - before.hours) < 0.01,
  `before ${JSON.stringify(before)} after ${JSON.stringify(cont)}`);

// ── 10. Light the Beacon → rescue ship → win ────────────────────────────────
await page.evaluate(() => {
  const g = window.__game;
  const ctx = g.ctx;
  window.__log = [];
  for (const t of ['beacon:lit', 'rescue:ship', 'game:win', 'quest:completed']) ctx.events.on(t, (p) => window.__log.push({ type: t, p }));
  const q = ctx.get('quests');
  for (const s of q.shards) q.collectShard(s);
});
await wait(300);
await page.evaluate(() => {
  const ctx = window.__game.ctx;
  const p = ctx.get('quests').pointsOfInterest().beaconSocket;
  const x = p.x + 3, z = p.z + 3;
  ctx.get('player').teleport(x, ctx.world.heightAt(x, z) + 0.05, z);
  const s = ctx.state.player;
  const dx = p.x - s.position.x, dz = p.z - s.position.z, dy = p.y + 0.5 - s.position.y;
  s.yaw = Math.atan2(-dx, -dz);
  s.pitch = Math.atan2(dy, Math.hypot(dx, dz));
});
await wait(500);
const bprompt = await S(() => ({ ...window.__game.ctx.state.interaction }));
check('beacon prompt', /Place Sun Shards/.test(bprompt.action ?? ''), `${bprompt.label} / ${bprompt.action}`);
await page.keyboard.press('e');
await wait(1000);
check('beacon:lit fired', (await S(() => window.__log.filter((e) => e.type === 'beacon:lit').length)) === 1);
await page.evaluate(() => {
  const ctx = window.__game.ctx;
  const p = ctx.get('quests').pointsOfInterest().beaconSocket;
  const x = p.x + 40, z = p.z + 55;
  const s = ctx.state.player;
  ctx.get('player').teleport(x, ctx.world.heightAt(x, z) + 0.05, z);
  s.yaw = Math.atan2(-(p.x - x), -(p.z - z));
  s.pitch = 0.35;
});
await wait(3500);
await shot('beacon');
await page.waitForFunction(() => window.__log.some((e) => e.type === 'game:win'), null, { timeout: 30000 }).catch(() => {});
const end = await S(() => ({ ship: window.__log.some((e) => e.type === 'rescue:ship'), win: window.__log.some((e) => e.type === 'game:win'), q: window.__game.ctx.state.quest.id }));
check('rescue ship then game:win', end.ship && end.win && end.q === 'rescued', JSON.stringify(end));

await browser.close();
server?.kill();

if (errors.length) {
  console.error(`\n${errors.length} page error(s):`);
  for (const e of errors.slice(0, 20)) console.error(' -', e);
  failed += errors.length;
}
console.log(failed ? `\nPLAYTEST FAILED (${failed})` : '\nPLAYTEST OK');
process.exit(failed ? 1 : 0);
