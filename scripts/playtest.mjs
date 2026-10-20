#!/usr/bin/env node
/**
 * Scripted playthrough of the survival loop in headless Chrome.
 *
 *   node scripts/playtest.mjs [--url http://localhost:5173] [--out shots]
 *
 * Drives the real systems through page.evaluate plus real key/mouse input:
 * opens the crate, crafts an axe, places a campfire, checks survival drain,
 * dies and respawns, reads the tablet, collects the shards, paddles a raft,
 * saves/loads, wears an axe down until it breaks, lights the beacon, first stays
 * behind when the ship comes (it must leave for good), then boards on a fresh
 * beacon and waits for the win. Saves screenshots of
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
await page.evaluate(() => { try { localStorage.removeItem('velmora.save.v1'); } catch { /* */ } });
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

// ── 5b. Out of stamina: gasping pause (no sprint, no recovery for 3 s), tired swings ──
await page.evaluate(() => {
  const ctx = window.__game.ctx;
  window.__st = { winded: [], tired: 0, swung: 0 };
  ctx.events.on('player:winded', (p) => window.__st.winded.push(p.seconds));
  ctx.events.on('player:tired', () => window.__st.tired++);
  ctx.events.on('player:swing', () => window.__st.swung++);
  ctx.state.survival.stamina = 0;
});
await wait(1500);
const w1 = await S(() => ({ st: window.__game.ctx.state.survival.stamina, sprint: window.__game.ctx.get('player').canSprint, winded: window.__st.winded.slice() }));
check('running out of stamina starts a 3 s winded pause', w1.winded.length === 1 && w1.winded[0] === 3 && !w1.sprint, JSON.stringify(w1));
check('stamina does not recover during the pause', w1.st < 1, JSON.stringify(w1));
await wait(3200);
const w2 = await S(() => window.__game.ctx.state.survival.stamina);
check('stamina recovers once the pause is over', w2 > 5, `stamina ${w2.toFixed(1)}`);
const tired = await S(() => {
  const ctx = window.__game.ctx;
  const ia = ctx.get('interaction');
  ctx.state.survival.stamina = 0;
  const before = window.__st.swung;
  ia.cooldown = 0;
  ia.swing();
  return { tired: window.__st.tired, swungDelta: window.__st.swung - before };
});
check('swinging with no stamina plays the tired animation instead of a strike', tired.tired === 1 && tired.swungDelta === 0, JSON.stringify(tired));
await shot('tired');
await S(() => { window.__game.ctx.state.survival.stamina = 100; });
await wait(300);
// Emptying stamina again (once some came back) winds the player again.
const windedBefore = await S(() => window.__st.winded.length);
await S(() => { window.__game.ctx.state.survival.stamina = 0; });
await wait(300);
const windedAgain = await S(() => window.__st.winded.length);
check('emptying stamina again starts another winded pause', windedAgain === windedBefore + 1, `${windedBefore} -> ${windedAgain}`);
// A tired swing still shows while the previous swing is recovering (hit-pause can stretch it past the cooldown).
const layered = await S(() => {
  const ctx = window.__game.ctx;
  const vm = ctx.get('viewmodel');
  vm.swing = { style: 'chop', t: 0.5 };
  vm.tired = null;
  ctx.events.emit('player:tired', { item: ctx.state.player.equipped });
  return !!vm.tired;
});
check('tired animation plays even while a swing is recovering', layered);
await S(() => { window.__game.ctx.state.survival.stamina = 100; });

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
await shot('lore-card');
const card = () => S(() => ({ shown: !!document.querySelector('.tb-lore.show'), reads: window.__t.events('lore:found').length, paused: window.__game.ctx.state.paused }));
const loreBefore = await card();
check('lore card shows with an E close hint', loreBefore.shown && await S(() => /Close\s*E/.test(document.querySelector('.tb-lore-foot')?.textContent ?? '')));
await page.keyboard.press('e');
await wait(300);
const closed = await card();
check('E closes the lore card without re-reading the tablet', !closed.shown && closed.reads === loreBefore.reads && !closed.paused, JSON.stringify({ loreBefore, closed }));
await page.keyboard.press('e');
await wait(300);
const again = await card();
check('E on the tablet reads it again', again.shown && again.reads === loreBefore.reads + 1, JSON.stringify(again));
await page.keyboard.press('e');
await wait(300);
// A card left up when the player dies must not survive the respawn (and swallow E).
await S(() => window.__game.ctx.events.emit('lore:found', { id: 'test', title: 'Test', text: 'Dies with you.' }));
await wait(100);
await S(() => window.__game.ctx.events.emit('player:hurt', { amount: 999, source: 'test' }));
await wait(4500);
const reborn = await S(() => ({ alive: window.__game.ctx.state.player.alive, card: !!document.querySelector('.tb-lore.show'), claim: window.__game.ctx.state.loreOpen }));
check('a lore card does not survive death and respawn', reborn.alive && !reborn.card && !reborn.claim, JSON.stringify(reborn));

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
  // Each shard shows a memory card; E would close it instead of taking the next shard.
  if (await S(() => window.__game.ctx.state.loreOpen)) { await page.keyboard.press('e'); await wait(300); }
}
const shards = await S(() => ({ n: window.__t.count('sun_shard'), q: window.__game.ctx.state.quest.shards, id: window.__game.ctx.state.quest.id }));
check('all three Sun Shards collected', shards.n === 3 && shards.q === 3 && shards.id === 'light_beacon', JSON.stringify(shards));

// ── 7b. Rain catcher: craft, fill in the rain, drink and fill a flask ──────────
const rc = await S(async () => {
  const ctx = window.__game.ctx;
  ctx.events.emit('inventory:add', { item: 'wood', count: 4 });
  ctx.events.emit('inventory:add', { item: 'palm_leaf', count: 4 });
  ctx.events.emit('inventory:add', { item: 'fiber', count: 3 });
  const crafted = ctx.get('crafting').craft('rain_catcher');
  const b = ctx.get('building');
  const sp = ctx.world.landmarks.spawn;
  const s = b.place('rain_catcher', sp.x + 3, ctx.world.heightAt(sp.x + 3, sp.z), sp.z, 0);
  ctx.get('weather').force(1);
  await new Promise((r) => setTimeout(r, 3000));
  const filled = s.water;
  ctx.get('weather').force(0);
  s.water = 1;
  ctx.state.survival.thirst = 80;
  const inv = ctx.get('inventory');
  const flaskIdx = inv.indexOf('water_flask_full');
  if (flaskIdx >= 0) inv.replace(flaskIdx, 'water_flask');
  else if (inv.indexOf('water_flask') < 0) inv.add('water_flask', 1);
  b.useCatcher(s);
  const out = { crafted, filled, thirst: ctx.state.survival.thirst, left: s.water, full: ctx.get('inventory').count('water_flask_full'),
    saved: b.save().structures.find((x) => x.item === 'rain_catcher')?.water };
  b.remove(s);
  return out;
});
check('rain catcher crafts and fills while it rains', rc.crafted && rc.filled > 0.005, JSON.stringify(rc));
check('rain catcher quenches thirst and fills a flask', rc.thirst > 90 && rc.full >= 1 && rc.left < 0.5, JSON.stringify(rc));
check('rain catcher water level is saved', typeof rc.saved === 'number');

// ── 8. Raft: place on open water, board, paddle, disembark ──────────────────
// Board with a real E press from the shore: the same press must not also count as "Step ashore".
const shoreRaft = await S(() => {
  const ctx = window.__game.ctx;
  const sp = ctx.world.landmarks.spawn;
  let wz = sp.z;
  for (let d = 0; d < 200; d += 0.5) { wz = sp.z + d; if (ctx.world.heightAt(sp.x, wz) < -0.9) break; }
  const s = ctx.get('building').place('raft', sp.x, ctx.world.waterHeightAt(sp.x, wz), wz, 0);
  window.__shoreRaft = s;
  return { x: sp.x, y: ctx.world.waterHeightAt(sp.x, wz), z: wz };
});
await S((p) => window.__t.standAndAim(p, 2.3, -Math.PI / 2, 0.1), shoreRaft);
await wait(500);
const raftPrompt = await S(() => ({ ...window.__game.ctx.state.interaction }));
await page.keyboard.press('e');
await wait(600);
check('E boards the raft and stays aboard', await S(() => window.__game.ctx.get('building').aboard === window.__shoreRaft), `prompt ${raftPrompt.label} / ${raftPrompt.action}`);
await page.keyboard.press('e');
await wait(400);
check('E again steps ashore', await S(() => !window.__game.ctx.get('building').aboard));
await S(() => window.__game.ctx.get('building').remove(window.__shoreRaft));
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

// ── 8b. Tool requirements and harvesting (restored by New Game below) ───────
const tools = await S(() => {
  const ctx = window.__game.ctx;
  const props = ctx.get('props'), veg = ctx.get('vegetation');
  const boulder = props.boulders[0], tree = veg.trees[0];
  const hp0 = { boulder: boulder.hp, tree: tree.hp };
  boulder.target.hit(0, 'spear', boulder.target.position);
  tree.target.hit(0, 'spear', tree.target.position);
  const spear = { boulder: boulder.hp, tree: tree.hp };
  boulder.target.hit(0, 'stone_axe', boulder.target.position);
  tree.target.hit(0, 'stone_axe', tree.target.position);
  return { hp0, spear, axe: { boulder: boulder.hp, tree: tree.hp } };
});
check('spear does not mine boulders or fell trees', tools.spear.boulder === tools.hp0.boulder && tools.spear.tree === tools.hp0.tree, JSON.stringify(tools));
check('stone axe mines boulders and chops trees', tools.axe.boulder < tools.hp0.boulder && tools.axe.tree < tools.hp0.tree, JSON.stringify(tools));
const harvested = await S(() => {
  const ctx = window.__game.ctx;
  const props = ctx.get('props'), veg = ctx.get('vegetation');
  const boulder = props.boulders[0], tree = veg.trees[0];
  for (let i = 0; i < 20 && boulder.hp > 0; i++) boulder.target.hit(0, 'stone_axe', boulder.target.position);
  for (let i = 0; i < 20 && tree.hp > 0; i++) tree.target.hit(0, 'stone_axe', tree.target.position);
  veg.sticks.collect(0, true);
  props.stones.collect(0, true);
  veg.clumps[0].target.interact();
  const bush = veg.bushes.find((b) => b.berry >= 0);
  bush.target.interact(); // berries
  bush.target.interact(); // fiber: strips it
  window.__berryBush = veg.bushes.indexOf(bush);
  return { boulder: boulder.hp <= 0 && !boulder.collider, tree: tree.hp <= 0 && !tree.collider, stick: !veg.sticks.colliders[0],
    stone: !props.stones.colliders[0], clump: veg.clumps[0].stripped, bush: bush.stripped };
});
check('harvested a boulder, tree, stick, stone, grass and bush', Object.values(harvested).every(Boolean), JSON.stringify(harvested));

// ── 8c. A Night Stalker leaving at dawn despawns cleanly (no frozen statue) ─
const leave = await S(async () => {
  const ctx = window.__game.ctx;
  const cr = ctx.get('creatures');
  const sp = cr.species.get('stalker');
  const { id } = cr.spawnInFront('stalker', 15);
  const s = sp.beasts[id];
  await new Promise((r) => setTimeout(r, 300));
  // Dawn: it slinks off and despawns from inside its own think().
  s.state = 'leave';
  s.timer = 0;
  await new Promise((r) => setTimeout(r, 800));
  const m = ctx.camera.matrix.clone();
  sp.batches.body.mesh.getMatrixAt(s.pose.slots.body, m);
  return { active: s.active, visible: s.pose.visible, scale: m.getMaxScaleOnAxis() };
});
check('stalker leaving at dawn is hidden, not left frozen', !leave.active && !leave.visible && leave.scale === 0, JSON.stringify(leave));

// ── 9. Save / new game / continue ───────────────────────────────────────────
const saved = await S(() => {
  const ctx = window.__game.ctx;
  const save = ctx.get('save');
  const ok = save.saveNow();
  return { ok, has: save.hasSave(), inv: JSON.stringify(ctx.state.inventory.slots) };
});
check('saveNow writes velmora.save.v1', saved.ok && saved.has);
await S(() => window.__game.ctx.get('save').newGame());
const fresh = await S(() => ({ q: window.__game.ctx.state.quest.id, fires: window.__game.ctx.state.campfires.length, items: window.__game.ctx.state.inventory.slots.filter(Boolean).length, has: window.__game.ctx.get('save').hasSave() }));
check('newGame resets quests, structures and inventory', fresh.q === 'washed_ashore' && fresh.fires === 0 && fresh.items === 0 && !fresh.has, JSON.stringify(fresh));
const world = await S(() => {
  const ctx = window.__game.ctx;
  const props = ctx.get('props'), veg = ctx.get('vegetation');
  const boulder = props.boulders[0], tree = veg.trees[0], bush = veg.bushes[window.__berryBush];
  return {
    boulder: boulder.hp === 4 && !!boulder.collider && boulder.layer.alive[boulder.i] === 1,
    tree: tree.hp > 0 && !!tree.collider && veg.species[tree.sp].layer.alive[tree.i] === 1,
    stick: !!veg.sticks.colliders[0] && veg.sticks.collected.size === 0,
    stone: !!props.stones.colliders[0] && props.stones.collected.size === 0,
    clump: !veg.clumps[0].stripped && !!veg.clumps[0].collider,
    bush: !bush.stripped && veg.berries.alive[bush.berry] === 1 && bush.target.label === 'Berry Bush',
    saveSlices: Object.values(ctx.get('vegetation').save()).every((l) => l.length === 0) && Object.values(props.save()).every((l) => l.length === 0),
  };
});
check('newGame regrows trees, plants and pickups and restores boulders', Object.values(world).every(Boolean), JSON.stringify(world));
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

// ── 9b. Continue starts clean; respawn stays on dry land; corrupt saves ─────
const clean = await S(() => {
  const ctx = window.__game.ctx;
  const veg = ctx.get('vegetation');
  const tree = veg.trees[1];
  for (let i = 0; i < 20 && tree.hp > 0; i++) tree.target.hit(0, 'stone_axe', tree.target.position);
  const felled = tree.hp <= 0;
  // A save without the vegetation slice must not keep the tree felled in memory.
  const raw = JSON.parse(localStorage.getItem('velmora.save.v1'));
  delete raw.data.vegetation;
  window.__goodSave = localStorage.getItem('velmora.save.v1');
  localStorage.setItem('velmora.save.v1', JSON.stringify(raw));
  const ok = ctx.get('save').continueGame();
  localStorage.setItem('velmora.save.v1', window.__goodSave);
  return { felled, ok, back: tree.hp > 0 && !!tree.collider };
});
check('continueGame resets state that the save does not cover', clean.felled && clean.ok && clean.back, JSON.stringify(clean));

const dry = await S(() => {
  const ctx = window.__game.ctx;
  const w = ctx.world;
  const b = ctx.get('building'), sv = ctx.get('survival');
  const sp = w.landmarks.spawn;
  // A campfire right on the waterline, with the player standing out in the sea.
  let fx = sp.x, fz = sp.z;
  for (let dz = 0; dz < 80; dz += 0.25) { fz = sp.z + dz; if (w.heightAt(fx, fz) < 0.35) break; }
  ctx.get('player').teleport(fx, 0, fz + 12);
  b.setRespawnNear(fx, w.heightAt(fx, fz), fz, 'campfire');
  const r = sv.getRespawnPoint();
  const ok = (p) => w.surfaceAt(p.x, p.z) !== 'water' && w.heightAt(p.x, p.z) > w.seaLevel + 0.5;
  const shoreline = { ...r, dry: ok(r), toFire: Math.hypot(r.x - fx, r.z - fz) };
  // A stored point out at sea (old save) falls back to the spawn beach.
  ctx.events.emit('respawn:set', { position: { x: sp.x, y: 0, z: sp.z + 150 }, source: 'campfire' });
  const sea = sv.getRespawnPoint();
  return { shoreline, seaFallback: sea.x === sp.x && sea.z === sp.z };
});
check('campfire respawn point on the waterline is on dry land', dry.shoreline.dry && dry.shoreline.toFire < 6, JSON.stringify(dry.shoreline));
check('respawn point in the sea falls back to the spawn beach', dry.seaFallback);

const corrupt = await S(async () => {
  const ctx = window.__game.ctx;
  const save = ctx.get('save');
  const good = JSON.parse(window.__goodSave);
  good.data.survival.oxygen = 42;
  localStorage.setItem('velmora.save.v1', JSON.stringify(good));
  save.continueGame();
  const oxygen = ctx.state.survival.oxygen;
  const bad = {
    version: 1, savedAt: Date.now(),
    data: {
      save: { player: { x: 'NaN', y: null, z: {}, yaw: 'left', pitch: [] }, time: { hours: 'noon', day: -3 } },
      sky: { hours: 'x', day: null },
      weather: { rain: 'lots', cloudiness: null, wetness: {}, shower: { timer: 'soon', target: {} } },
      survival: { health: 'full', hunger: null, thirst: [], stamina: {}, oxygen: 'x', respawn: { x: 'a', y: 1, z: 2 } },
      inventory: {
        slots: [{ item: '__proto__', count: 5 }, { item: 'wood', count: 1e9 }, { item: 'stone', count: -3 }, { item: 'flint', count: 2.7 },
          { item: 'toString', count: 1 }, { item: 'berries', count: 'many' }, null, 7],
        selected: 99, drops: [{ item: 'wood', count: 1, x: null, y: 0, z: 0 }, { item: 'nope', count: 1, x: 0, y: 0, z: 0 }],
      },
      building: { structures: [{ item: 'campfire', x: 'a', y: 0, z: 0 }, null], aboard: 'yes' },
      props: { boulders: 'x', stones: null },
      vegetation: { felled: 5, sticks: {} },
      quests: { stage: 'x', tablets: 3, shards: 'temple' },
    },
  };
  localStorage.setItem('velmora.save.v1', JSON.stringify(bad));
  const ok = save.continueGame();
  await new Promise((r) => setTimeout(r, 600));
  const s = ctx.state;
  const nums = [...s.player.position.toArray(), ...s.player.feet.toArray(), s.player.yaw, s.player.pitch, s.time.hours, s.time.day,
    s.weather.rain, s.weather.cloudiness, s.weather.wetness, ...Object.values(s.survival)];
  const slots = s.inventory.slots.filter(Boolean).map((x) => `${x.item}:${x.count}`);
  const res = { ok, oxygen, finite: nums.every(Number.isFinite), slots: slots.join(), selected: s.inventory.selected,
    fires: s.campfires.length, respawn: ctx.get('survival').getRespawnPoint(), pos: s.player.position.toArray().map((v) => +v.toFixed(2)) };
  localStorage.setItem('velmora.save.v1', window.__goodSave);
  save.continueGame();
  return res;
});
check('saved oxygen is restored on load', corrupt.oxygen === 42, String(corrupt.oxygen));
check('corrupt save loads without NaN in player, clock, weather or survival', corrupt.ok && corrupt.finite, JSON.stringify(corrupt.pos));
check('corrupt inventory keeps only valid, clamped stacks', corrupt.slots === 'wood:50,flint:2' && corrupt.selected === 5 && corrupt.fires === 0, `${corrupt.slots} sel ${corrupt.selected}`);
check('corrupt respawn point falls back to spawn', Number.isFinite(corrupt.respawn.x) && Number.isFinite(corrupt.respawn.z), JSON.stringify(corrupt.respawn));

// ── 9c. Tool wear: 16 free strikes, then wear by surface hardness, then it breaks ──
const wear = await S(() => {
  const ctx = window.__game.ctx;
  const inv = ctx.get('inventory');
  inv.reset();
  inv.add('stone_axe', 1, { silent: true });
  const slot = () => ctx.state.inventory.slots[inv.indexOf('stone_axe')];
  const hit = (hardness) => ctx.events.emit('tool:strike', { item: 'stone_axe', hardness });
  for (let i = 0; i < 16; i++) hit(2.8);
  const afterGrace = slot()?.durability;
  hit(0.35);
  const soft = 100 - slot().durability;
  const before = slot().durability;
  hit(2.8);
  const hard = before - slot().durability;
  let n = 0;
  while (inv.indexOf('stone_axe') >= 0 && n < 500) { hit(2.8); n++; }
  return { afterGrace, soft, hard, broke: inv.indexOf('stone_axe') < 0, n };
});
check('axe takes no wear for 16 strikes', wear.afterGrace === undefined, JSON.stringify(wear));
check('rock wears the axe faster than soft ground', wear.hard > wear.soft * 5, JSON.stringify(wear));
check('worn-out axe breaks', wear.broke && wear.n > 10, JSON.stringify(wear));
const spare = await S(() => {
  const ctx = window.__game.ctx;
  const inv = ctx.get('inventory');
  const slots = ctx.state.inventory.slots;
  inv.reset();
  slots[0] = { item: 'stone_axe', count: 1, strikes: 40, durability: 20 };
  slots[10] = { item: 'stone_axe', count: 1 };
  inv.select(1); inv.select(0);
  // Wear goes to the stack that swung, even if another axe is selected by the time it lands.
  ctx.events.emit('tool:strike', { item: 'stone_axe', hardness: 1, stack: slots[10] });
  const swungStrikes = slots[10].strikes, selectedStrikes = slots[0].strikes;
  inv.use(10); // right-click the spare in the backpack: equip it in the selected slot
  return { swungStrikes, selectedStrikes, hand: slots[0].durability ?? 100, pack: slots[10]?.durability };
});
check('wear lands on the axe that swung', spare.swungStrikes === 1 && spare.selectedStrikes === 40, JSON.stringify(spare));
check('a fresh spare axe swaps in for a worn one', spare.hand === 100 && spare.pack === 20, JSON.stringify(spare));

// ── 9d. Temple murals: the new figure comes with the temple shard; its beats survive a reload ──
const murals = await S(() => {
  const ctx = window.__game.ctx;
  const m = ctx.get('murals');
  m.reset();
  ctx.events.emit('shard:collected', { id: 'cave', total: 1, position: { x: 0, y: 0, z: 0 } });
  const early = m.wren.visible;
  m.entered = true;
  ctx.events.emit('shard:collected', { id: 'temple', total: 2, position: { x: 0, y: 0, z: 0 } });
  const shown = m.wren.visible && m.wrenT === 0;
  ctx.state.paused = true;
  m.update(1);
  const frozen = m.wrenT === 0;
  ctx.state.paused = false;
  m.wrenSeen = true;
  const data = JSON.parse(JSON.stringify(m.save()));
  m.reset();
  m.load(data);
  return { early, shown, frozen, restored: m.entered && m.wrenSeen };
});
check('the chalk figure appears only with the temple shard', !murals.early && murals.shown, JSON.stringify(murals));
check('murals stay still while paused', murals.frozen, JSON.stringify(murals));
check('mural discoveries survive save/load', murals.restored, JSON.stringify(murals));

// ── 10. Light the Beacon → rescue ship → stay (ship leaves) / board (win) ──
await page.evaluate(() => {
  const g = window.__game;
  const ctx = g.ctx;
  window.__log = [];
  for (const t of ['beacon:lit', 'rescue:ship', 'rescue:offer', 'game:win', 'quest:completed']) ctx.events.on(t, (p) => window.__log.push({ type: t, p }));
  const q = ctx.get('quests');
  for (const s of q.shards) q.collectShard(s);
  // The wear test above reset the pack, which dropped the shards the player was carrying.
  ctx.get('inventory').add('sun_shard', 3 - ctx.get('inventory').count('sun_shard'), { silent: true });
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
// A leftover lore card would swallow this E press (it closes the card instead).
if (await S(() => window.__game.ctx.state.loreOpen)) { await page.keyboard.press('e'); await wait(300); }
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
await page.waitForFunction(() => window.__log.some((e) => e.type === 'rescue:offer'), null, { timeout: 30000 }).catch(() => {});
check('rescue ship then board-or-stay choice', await S(() => window.__log.some((e) => e.type === 'rescue:ship') && !!document.querySelector('.tb-choice.show')));
await wait(2500); // let the buttons rise in
await shot('rescue-choice');
const choiceView = await S(() => ({ arms: window.__game.ctx.get('viewmodel').rig.visible, hud: document.querySelector('#ui .tb-hud')?.classList.contains('show') ?? null }));
check('the rescue choice hides the arms and HUD', !choiceView.arms && choiceView.hud !== true, JSON.stringify(choiceView));
await page.click('.tb-choice [data-act="stay"]');
await wait(500);
const stayed = await S(() => ({ q: window.__game.ctx.state.quest.id, win: window.__log.some((e) => e.type === 'game:win'), open: !!document.querySelector('.tb-choice.show') }));
check('staying keeps the run going on "another route"', stayed.q === 'another_route' && !stayed.win && !stayed.open, JSON.stringify(stayed));
const restored = await S(() => {
  const g = window.__game;
  const q = g.ctx.get('quests');
  q.load(q.save());
  return { q: g.ctx.state.quest.id, saved: q.save().declined };
});
check('staying behind survives save/load', restored.q === 'another_route' && restored.saved === true, JSON.stringify(restored));

// Fresh beacon run, this time boarding.
await page.evaluate(() => {
  const ctx = window.__game.ctx;
  const q = ctx.get('quests');
  q.load({ stage: 4, crateOpened: true, axe: true, campfire: true, tablets: ['ruins'], shards: ['temple', 'cave', 'lighthouse'], beaconLit: true, won: false, seen: [] });
  window.__log = [];
  for (const t of ['rescue:offer', 'game:win']) ctx.events.on(t, (p) => window.__log.push({ type: t, p }));
});
await page.waitForFunction(() => !!document.querySelector('.tb-choice.show'), null, { timeout: 30000 }).catch(() => {});
await wait(2500); // let the buttons rise in
await page.click('.tb-choice [data-act="board"]');
await page.waitForFunction(() => window.__log.some((e) => e.type === 'game:win'), null, { timeout: 10000 }).catch(() => {});
const end = await S(() => ({ win: window.__log.some((e) => e.type === 'game:win'), q: window.__game.ctx.state.quest.id, screen: !!document.querySelector('.tb-win.show:not(.tb-choice)') }));
check('boarding ends the game on the win screen', end.win && end.q === 'rescued' && end.screen, JSON.stringify(end));
// Continuing a boarded run goes back to the ending, not onto the island.
await S(() => window.__game.ctx.get('save').saveNow());
await page.click('.tb-win:not(.tb-choice) [data-act="title"]');
await wait(800);
await page.evaluate(() => { window.__log = []; });
await page.click('[data-act="continue"]');
await page.waitForFunction(() => window.__log.some((e) => e.type === 'game:win'), null, { timeout: 10000 }).catch(() => {});
const resumed = await S(() => ({ win: window.__log.some((e) => e.type === 'game:win'), screen: !!document.querySelector('.tb-win.show:not(.tb-choice)') }));
check('continuing a boarded run shows the ending again', resumed.win && resumed.screen, JSON.stringify(resumed));

await browser.close();
server?.kill();

if (errors.length) {
  console.error(`\n${errors.length} page error(s):`);
  for (const e of errors.slice(0, 20)) console.error(' -', e);
  failed += errors.length;
}
console.log(failed ? `\nPLAYTEST FAILED (${failed})` : '\nPLAYTEST OK');
process.exit(failed ? 1 : 0);
