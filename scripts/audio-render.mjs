#!/usr/bin/env node
/**
 * Offline audio checks.
 *
 *   node scripts/audio-render.mjs [--url http://localhost:5173] [--out audio-renders] [--only name,name]
 *                                 [--skip-live]
 *
 * 1. Loads the audio modules through Vite in headless Chrome and renders key
 *    sounds (sfx, ambience beds, music moods, stingers, finale) with an
 *    OfflineAudioContext. Each render is sent back to Node as float32 PCM,
 *    written as a 32-bit float WAV, and checked here: not silent, peak < 1.0,
 *    no NaN/Inf. A combined "scene" render is timed to estimate CPU cost.
 * 2. Loads the actual game, emits every event in GameEvents (parsed from
 *    src/core/Events.ts) through page.evaluate, exercises campfires, torch,
 *    rain, night, underwater, danger and the finale, and meters the live
 *    post-limiter output for NaN and clipping. Fails on any console error.
 *
 * Exit code 1 if any check fails.
 */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};
const flag = (name) => args.includes(`--${name}`);
const outDir = path.resolve(opt('out', 'audio-renders'));
const only = opt('only', '') ? opt('only').split(',') : null;
const SR = 44100;
mkdirSync(outDir, { recursive: true });

// ── dev server ───────────────────────────────────────────────────────────────
let server;
let url = opt('url');
if (!url) {
  const port = 5190 + Math.floor(Math.random() * 500);
  server = spawn('npx', ['vite', '--port', String(port), '--strictPort'], { stdio: 'pipe', cwd: root });
  url = `http://localhost:${port}`;
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('vite did not start')), 60000);
    server.stdout.on('data', (d) => { if (String(d).includes('Local')) { clearTimeout(t); resolve(); } });
    server.stderr.on('data', (d) => process.stderr.write(d));
  });
}

const launch = () => chromium.launch({
  headless: true,
  executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome-stable',
  args: ['--use-angle=vulkan', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required'],
});
let browser = await launch();
const errors = [];
async function openPage() {
  const p = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  p.on('pageerror', (e) => errors.push(`pageerror: ${e.message}\n${e.stack ?? ''}`));
  p.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console.error: ${m.text()}`);
    if (process.env.VERBOSE) console.log(`[page:${m.type()}] ${m.text()}`);
  });
  return p;
}
let page = await openPage();

let failed = false;
const fail = (msg) => { failed = true; console.error(`FAIL ${msg}`); };

// ── WAV + analysis (Node side) ───────────────────────────────────────────────
function writeWavFloat(file, channels, sr) {
  const n = channels[0].length;
  const nc = channels.length;
  const data = Buffer.alloc(n * nc * 4);
  for (let i = 0; i < n; i++) for (let c = 0; c < nc; c++) data.writeFloatLE(channels[c][i], (i * nc + c) * 4);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(3, 20); h.writeUInt16LE(nc, 22);
  h.writeUInt32LE(sr, 24); h.writeUInt32LE(sr * nc * 4, 28); h.writeUInt16LE(nc * 4, 32); h.writeUInt16LE(32, 34);
  h.write('data', 36); h.writeUInt32LE(data.length, 40);
  writeFileSync(file, Buffer.concat([h, data]));
}

function analyse(channels, sr) {
  let peak = 0, sum = 0, bad = 0, n = 0, dc = 0;
  const len = channels[0].length;
  const tail = Math.max(0, len - Math.floor(sr * 0.05));
  let tailPeak = 0;
  for (const ch of channels) {
    for (let i = 0; i < len; i++) {
      const x = ch[i];
      if (!Number.isFinite(x)) { bad++; continue; }
      const a = Math.abs(x);
      if (a > peak) peak = a;
      if (i >= tail && a > tailPeak) tailPeak = a;
      sum += x * x;
      dc += x;
      n++;
    }
  }
  const rms = Math.sqrt(sum / Math.max(1, n));
  return { peak, rms, bad, tailPeak, dc: dc / Math.max(1, n) };
}
const db = (x) => (x > 0 ? (20 * Math.log10(x)).toFixed(1) : '-inf').padStart(6);

// ── offline renders (page side) ──────────────────────────────────────────────
// Each job is evaluated in the page with the audio modules loaded as `A`.
// `render(seconds, build)` creates an OfflineAudioContext and calls build(ac, out).
const JOBS = {
  // sfx
  'footsteps': [4.2, `for (const [i, s] of ['sand','wetsand','grass','dirt','rock','wood','water'].entries()) {
      for (let k = 0; k < 2; k++) S.footstep(vox(0.1 + i * 0.58 + k * 0.29), s, k === 1); }`],
  'jump-land': [2.2, `S.jump(vox(0.05)); S.land(vox(0.7), 'grass', 6); S.land(vox(1.4), 'rock', 12);`],
  'water': [6, `S.splashIn(vox(0.05), 1); S.submerge(vox(0.9)); S.swimStroke(vox(1.6), true);
      S.bubbles(vox(2.2), 2.2, 9, 0.7, 250, 900, 0.07); S.surfaceGasp(vox(3.3)); S.swimStroke(vox(4.0), false); S.splashOut(vox(4.8));`],
  'swing-harvest': [5, `S.swing(vox(0.05), 'stone_axe'); S.harvestHit(vox(0.3), 'wood', 'palm');
      S.swing(vox(1.0), 'spear'); S.harvestHit(vox(1.25), 'stone', 'rock');
      S.swing(vox(2.0), null); S.harvestHit(vox(2.2), 'plant', 'bush'); S.harvestHit(vox(3.0), 'flesh', 'boar'); S.plantDone(vox(3.8));`],
  'tree-fall': [7, `S.treeFall(vox(0.05), false);`],
  'rock-crumble': [3, `S.rockCrumble(vox(0.05));`],
  'items-ui': [7, `S.pickup(vox(0.05), 1); S.pickup(vox(0.5), 3); S.crafted(vox(1.0)); S.placed(vox(1.8)); S.equip(vox(2.6));
      S.uiClick(vox(3.0)); S.uiHover(vox(3.2)); S.uiPanel(vox(3.4), true); S.uiPanel(vox(3.8), false);
      S.toastTick(vox(4.2), 'info'); S.toastTick(vox(4.5), 'good'); S.toastTick(vox(4.8), 'warn'); S.toastTick(vox(5.1), 'bad');`],
  'survival': [9, `S.eat(vox(0.05), 'coconut'); S.eat(vox(1.3), 'cooked_meat'); S.drink(vox(2.6), 30);
      S.hurt(vox(4.0), 20, 'boar'); S.hurt(vox(4.8), 5, 'hunger'); S.died(vox(5.6));`],
  'quest-lore': [10, `S.questUpdated(vox(0.05)); S.questCompleted(vox(2.0)); S.loreReveal(vox(4.5)); S.shardPickup(vox(7.0));`],
  'creatures': [9, `let t = 0.05; for (const k of ['boar','stalker','crab','bird']) { S.creatureAlert(vox(t), k); S.creatureAttack(vox(t + 0.9), k); S.creatureDied(vox(t + 1.5), k); t += 2.2; }`],
  'ship-horn': [8, `S.shipHorn(vox(0.05));`],
  'creature-vocals': [22, `const cues = [['boar','snort'],['boar','squeal'],['stalker','growl'],['stalker','snarl'],['stalker','yelp'],['stalker','whine'],
      ['gull','caw'],['jungle_bird','chirp'],['bat','screech'],['crab','dig'],['crab','crunch'],['boar','death'],['stalker','death']];
      cues.forEach(([k, s], i) => S.creatureVocal(vox(0.05 + i * 1.6), k, s)); S.knockback(vox(21), 1);`],
  'survival-loop': [12, `S.metalHit(vox(0.05)); S.hitMaterial(vox(0.7), 'none', 'air'); S.torchIgnite(vox(1.2)); S.torchSnuff(vox(2.6));
      S.raftBoard(vox(3.4)); S.raftLap(vox(4.4)); S.raftCreak(vox(5.0)); S.raftLap(vox(5.8)); S.raftDisembark(vox(6.6));
      S.itemDrop(vox(7.6), 'stone'); S.itemDrop(vox(8.1), 'palm_leaf'); S.itemDrop(vox(8.6), 'coconut');
      for (let t = 9.2; t < 11.5; t += 0.78) S.heartbeat(vox(t));`],
  'beacon': [16, `S.beaconIgnite(vox(0.05)); const c = composer(); c.stinger('beacon', 0.1);`],
  'shard-stingers': [24, `const c = composer(); c.stinger('shard', 0.1, 1); c.stinger('shard', 7.5, 2); c.stinger('shard', 15, 3);`],
  // ambience
  'amb-beach': [22, `const s = new B.SurfBed(ac, out, null); s.set(0.8, 0.05, 0); for (let t = 0.2; t < 20; t += 6.5) s.wave(t, 0.9);
      const w = new B.WindBed(ac, out); w.strength = 0.8; w.foliage = 0.4; w.set(0.35, 0.05, 0); for (let t = 0.1; t < 21; t += 2.4) w.gust(t, Math.random());
      for (let t = 2; t < 20; t += 5) N.gullCall(vox(t, 0.8));`],
  'amb-jungle-day': [20, `const i = new B.InsectBed(ac, out); i.set(0.08, 0.05, 0);
      const c = new B.CicadaBed(ac, out); c.set(0.14, 0.05, 0); c.swell(3, 9, 1);
      const sp = ['chirper','trill','warbler','whistler','dove'].map((k) => N.makeSpecies(k));
      for (let t = 0.3; t < 18; t += 1.3) N.birdSong(vox(t, 0.8), sp[Math.floor(Math.random() * sp.length)], 0.2);
      N.parrotSquawk(vox(9));`],
  'amb-night': [20, `const c = new B.CricketBed(ac, out); c.set(0.3, 0.05, 0);
      for (let t = 0.5; t < 18; t += 1.1) N.frog(vox(t, 0.8));
      N.owl(vox(4)); N.howl(vox(11));`],
  'amb-storm': [20, `const r = new B.RainBed(ac, out); r.set(0.9, 0.05, 0); r.setIntensity(0.9, 0);
      const w = new B.WindBed(ac, out); w.strength = 1.4; w.set(0.5, 0.05, 0); for (let t = 0.1; t < 19; t += 2) w.gust(t, Math.random());
      N.thunder(vox(2), 400, 0.6, 1); N.thunder(vox(11), 2500, 0.45, 0.6);`],
  'thunder-near-far': [30, `N.thunder(vox(0.1), 400, 0.6, 1); N.thunder(vox(9), 1100, 0.5, 0.8); N.thunder(vox(18), 3000, 0.4, 0.5);`],
  'amb-waterfall-lava-fire': [18, `const wf = new B.WaterfallBed(ac, out, null); wf.set(0.9, 0.3, 0); wf.set(0, 1, 5.5);
      const lv = new B.LavaBed(ac, out, null); lv.set(0.8, 0.3, 6); lv.set(0, 1, 11.5); for (let t = 6.5; t < 12; t += 1.3) N.lavaBlorp(vox(t, 0.8));
      const f = new B.FireBed(ac, out, null); f.set(1, 0.3, 12); for (let t = 12.5; t < 17; t += 1.1) S.firePop(vox(t));`],
  'amb-underwater': [8, `const u = new B.UnderwaterBed(ac, out); u.set(0.5, 0.1, 0); S.bubbles(vox(2), 2, 10, 0.8, 250, 900, 0.07);`],
  // music
  'music-title': [45, `score('title', 44);`],
  'music-day': [60, `score('day', 59);`],
  'music-night': [60, `score('night', 59);`],
  'music-danger': [30, `const c = composer(); c.setMood('day', true); c.setDanger(1); c.start(0.1); c.schedule(29);`],
  'stingers': [22, `const c = composer(); c.stinger('discovery', 0.1); c.stinger('shard', 7.5); c.stinger('death', 14);`],
  'music-finale': [82, `const c = composer(); c.setMood('finale', true); c.start(0.1); c.schedule(81);`],
};

async function renderJob(name, seconds, body) {
  return page.evaluate(async ({ seconds, body, SR }) => {
    const [D, S, B, N, C] = await Promise.all([
      import('/src/audio/dsp.ts'), import('/src/audio/sounds.ts'), import('/src/audio/beds.ts'),
      import('/src/audio/nature.ts'), import('/src/audio/Composer.ts'),
    ]);
    const ac = new OfflineAudioContext(2, Math.floor(SR * seconds), SR);
    const out = ac.createGain();
    out.connect(ac.destination);
    const vox = (t, g = 1) => new D.Vox(ac, out, t, g);
    const composer = () => {
      const rev = D.makeSpace(ac, 'high');
      const rg = ac.createGain(); rg.gain.value = 0.9;
      rev.output.connect(rg).connect(out);
      const send = ac.createGain(); send.gain.value = 1.3;
      send.connect(rev.input);
      return new C.Composer(ac, out, send);
    };
    const score = (mood, until) => {
      const c = composer();
      c.setMood(mood, true);
      c.start(0.1);
      c.schedule(until);
      return c;
    };
    // eslint-disable-next-line no-new-func
    new Function('ac', 'out', 'vox', 'S', 'B', 'N', 'D', 'composer', 'score', body)(ac, out, vox, S, B, N, D, composer, score);
    const t0 = performance.now();
    const buf = await ac.startRendering();
    const ms = performance.now() - t0;
    const toB64 = (f32) => {
      const u8 = new Uint8Array(f32.buffer, f32.byteOffset, f32.byteLength);
      let s = '';
      for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
      return btoa(s);
    };
    return { ms, ch: [toB64(buf.getChannelData(0)), toB64(buf.getChannelData(1))] };
  }, { seconds, body, SR });
}

const t0 = Date.now();
await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 180000 });

console.log('\n── offline renders ─────────────────────────────────────────────');
console.log(`${'name'.padEnd(26)} ${'dur'.padStart(5)}  ${'peak dB'.padStart(7)} ${'rms dB'.padStart(7)} ${'tail dB'.padStart(7)}  nan  render-x  result`);
for (const [name, [seconds, body]] of Object.entries(JOBS)) {
  if (only && !only.includes(name)) continue;
  let res;
  try {
    res = await renderJob(name, seconds, body);
  } catch (err) {
    fail(`${name}: render threw ${err.message}`);
    continue;
  }
  const channels = res.ch.map((b) => {
    const buf = Buffer.from(b, 'base64');
    return new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
  });
  writeWavFloat(path.join(outDir, `${name}.wav`), channels, SR);
  const a = analyse(channels, SR);
  const problems = [];
  if (a.bad) problems.push(`${a.bad} NaN/Inf`);
  if (a.peak >= 1) problems.push(`peak ${a.peak.toFixed(3)} >= 1.0`);
  if (a.peak < 1e-3 || a.rms < 1e-4) problems.push('silent');
  if (Math.abs(a.dc) > 0.01) problems.push(`DC ${a.dc.toFixed(4)}`);
  const speed = (seconds * 1000) / res.ms;
  console.log(`${name.padEnd(26)} ${seconds.toFixed(0).padStart(4)}s  ${db(a.peak)}  ${db(a.rms)}  ${db(a.tailPeak)}  ${String(a.bad).padStart(3)}  ${speed.toFixed(0).padStart(6)}x  ${problems.length ? 'FAIL ' + problems.join(', ') : 'ok'}`);
  if (problems.length) fail(`${name}: ${problems.join(', ')}`);
}

// ── CPU estimate ─────────────────────────────────────────────────────────────
// A busy scene rendered offline the way the live engine runs it: the same bus
// graph (glue comp, limiter, the shared convolution reverb), voices created
// just in time in 100 ms chunks (OfflineAudioContext.suspend) and disconnected
// when finished, the composer driven by its lookahead scheduler. Rain, wind,
// surf, cicadas, a waterfall, two HRTF campfires, spatial birdsong, footsteps,
// day music and 10 s of the danger layer all at once: a worst case.
async function cpuScene(secs, quality, omit = []) {
  return page.evaluate(async ({ secs, SR, quality, omit }) => {
    const has = (k) => !omit.includes(k);
    const [D, S, B, N, C] = await Promise.all([
      import('/src/audio/dsp.ts'), import('/src/audio/sounds.ts'), import('/src/audio/beds.ts'),
      import('/src/audio/nature.ts'), import('/src/audio/Composer.ts'),
    ]);
    const hq = quality !== 'low';
    const ac = new OfflineAudioContext(2, Math.floor(SR * secs), SR);
    const g = (v = 1) => { const n = ac.createGain(); n.gain.value = v; return n; };
    const master = g(0.8);
    const glue = ac.createDynamicsCompressor();
    const lim = ac.createDynamicsCompressor();
    if (has('dyn')) master.connect(glue).connect(lim).connect(ac.destination); else master.connect(ac.destination);
    const world = g(1);
    const muffle = ac.createBiquadFilter();
    muffle.frequency.value = 20000;
    world.connect(muffle).connect(master);
    const space = D.makeSpace(ac, quality);
    const worldRev = g(1);
    const hallRev = g(1.3);
    if (has('rev')) { space.output.connect(g(0.9)).connect(master); worldRev.connect(space.input); hallRev.connect(space.input); }
    const sfx = g(0.7); sfx.connect(world); sfx.connect(g(0.12)).connect(worldRev);
    const amb = g(0.6); amb.connect(world); amb.connect(g(0.08)).connect(worldRev);
    const music = g(0.2); music.connect(master);

    const live = [];
    const vox = (bus, t, pos) => {
      let dest = bus;
      const nodes = [];
      if (pos) {
        const p = ac.createPanner();
        p.panningModel = hq ? 'HRTF' : 'equalpower';
        p.positionX.value = pos[0]; p.positionY.value = pos[1]; p.positionZ.value = pos[2];
        const air = ac.createBiquadFilter();
        air.frequency.value = 6000;
        air.connect(p); p.connect(bus);
        dest = air; nodes.push(air, p);
      }
      const v = new D.Vox(ac, dest, t, 1);
      if (pos) v.send(worldRev, 0.2);
      live.push({ v, nodes });
      return v;
    };

    const surf = new B.SurfBed(ac, amb, 'equalpower'); surf.setPosition(10, 0, 30); surf.set(0.5, 0.05, 0);
    const wind = new B.WindBed(ac, amb); wind.strength = 1; wind.foliage = 0.6; wind.set(0.4, 0.05, 0);
    const rain = new B.RainBed(ac, amb); rain.set(0.7, 0.05, 0); rain.setIntensity(0.7, 0);
    const ins = new B.InsectBed(ac, amb); ins.set(0.06, 0.05, 0);
    const cic = new B.CicadaBed(ac, amb); cic.set(0.12, 0.05, 0);
    const wf = new B.WaterfallBed(ac, amb, 'equalpower'); wf.setPosition(40, 5, -10); wf.set(0.3, 0.05, 0);
    const fires = [0, 1].map((k) => { const f = new B.FireBed(ac, sfx, hq ? 'HRTF' : 'equalpower'); f.setPosition(3 + k * 4, 0, 4); f.set(1, 0.05, 0); return f; });
    const beds = [surf, wind, rain, ins, cic, wf, ...fires];
    if (!has('beds')) for (const b of [surf, wind, rain, ins, cic, wf]) b.set(0, 0.01, 0);
    if (!has('rain')) rain.set(0, 0.01, 0);
    if (!has('cicada')) cic.set(0, 0.01, 0);
    if (!has('waterfall')) wf.set(0, 0.01, 0);
    if (!has('fires')) for (const b of fires) b.set(0, 0.01, 0);
    const comp = new C.Composer(ac, music, hallRev, !hq);
    comp.setMood('day', true);
    comp.start(0.1);
    const species = ['chirper', 'warbler', 'whistler', 'trill'].map((k) => N.makeSpecies(k));

    const timers = { wave: 0.2, gust: 0.1, bird: 0.3, step: 0.1, cic: 2 };
    let jsMs = 0;
    const tick = (t) => {
      const j0 = performance.now();
      const L = t + 0.35;
      if (timers.wave < L) { surf.wave(timers.wave, 0.9); timers.wave += 6.5; }
      if (timers.gust < L) { wind.gust(timers.gust, Math.random()); timers.gust += 2.4; }
      if (timers.cic < L) { cic.swell(timers.cic, 8, 1); timers.cic += 20; }
      while (has('birds') && timers.bird < L) {
        const a = Math.random() * 6.28;
        N.birdSong(vox(amb, timers.bird, [Math.cos(a) * 30, 12, Math.sin(a) * 30]), species[Math.floor(Math.random() * 4)], 0.2);
        timers.bird += 1.2;
      }
      while (has('steps') && timers.step < L) { S.footstep(vox(sfx, timers.step), 'grass', false); timers.step += 0.42; }
      if (has('danger') && t >= 10 && t < 10.1) comp.setDanger(1);
      if (has('danger') && t >= 20 && t < 20.1) comp.setDanger(0);
      if (has('music')) comp.schedule(L);
      comp.prune(t);
      for (let i = live.length - 1; i >= 0; i--) {
        if (live[i].v.end + 0.25 < t) {
          live[i].v.out.disconnect();
          for (const n of live[i].nodes) n.disconnect();
          live.splice(i, 1);
        }
      }
      for (const b of beds) b.tick(t);
      jsMs += performance.now() - j0;
    };
    tick(0);
    for (let t = 0.1; t < secs - 0.05; t += 0.1) {
      const tt = t;
      ac.suspend(tt).then(() => { tick(ac.currentTime); ac.resume(); });
    }
    const t0 = performance.now();
    const buf = await ac.startRendering();
    const ms = performance.now() - t0;
    let peak = 0, bad = 0;
    for (let c = 0; c < 2; c++) for (const x of buf.getChannelData(c)) { if (!Number.isFinite(x)) bad++; else if (Math.abs(x) > peak) peak = Math.abs(x); }
    return { ms, jsMs, peak, bad };
  }, { secs, SR, quality, omit });
}

const ablate = opt('ablate');
if (ablate) {
  for (const o of ['', ...ablate.split(',')]) {
    let best = Infinity;
    for (let k = 0; k < 3; k++) {
      const r = await cpuScene(20, 'high', o ? o.split('+') : []);
      best = Math.min(best, r.ms - r.jsMs);
    }
    console.log(`without ${(o || 'nothing').padEnd(34)} ${((best / 20000) * 100).toFixed(1)}%`);
  }
}
if (!only || only.includes('cpu')) {
  const secs = 30;
  const scenes = [
    ['typical', 'high', ['rain', 'cicada', 'waterfall', 'fires', 'danger']],
    ['worst case', 'high', []],
    ['worst case', 'low', []],
  ];
  for (const [label, q, omit] of scenes) {
    let best = null;
    for (let k = 0; k < 2; k++) {
      const r = await cpuScene(secs, q, omit);
      if (!best || r.ms < best.ms) best = r;
      if (r.bad) fail(`cpu scene (${label}, ${q}) produced NaN`);
    }
    const cpu = ((best.ms - best.jsMs) / (secs * 1000)) * 100;
    const js = (best.jsMs / (secs * 1000)) * 100;
    console.log(`cpu ${label.padEnd(10)} (${q.padEnd(4)}): audio render ${cpu.toFixed(1).padStart(4)}% of one core, scheduling JS ${js.toFixed(2)}%, peak ${db(best.peak)} dB`);
  }
  console.log('  typical = surf, wind, insects, birds, footsteps, day music. worst case adds rain, cicadas,');
  console.log('  waterfall, two HRTF campfires and the danger layer. Offline rendering runs the convolver');
  console.log('  tail on the render thread; live Chrome moves it to a background thread.');
}

// ── live game: emit every event ──────────────────────────────────────────────
if (!flag('skip-live')) {
  console.log('\n── live game events ────────────────────────────────────────────');
  // Fresh browser: the offline renders above leave the renderer and GPU
  // processes bloated, and the full game on top of that can crash a small box.
  await browser.close();
  browser = await launch();
  page = await openPage();
  const src = readFileSync(path.join(root, 'src/core/Events.ts'), 'utf8');
  const body = src.slice(src.indexOf('export interface GameEvents'), src.indexOf('export type DayPhase'));
  const keys = [...body.matchAll(/^\s*'([^']+)':/gm)].map((m) => m[1]);

  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 180000 });
  await page.waitForFunction(() => window.__game && window.__game.ctx.world, null, { timeout: 120000 });
  await page.waitForFunction(() => !document.querySelector('.boot-loader'), null, { timeout: 120000 }).catch(() => {});
  console.log(`game loaded in ${Date.now() - t0} ms (incl. renders)`);

  const live = await page.evaluate(async (keys) => {
    const g = window.__game;
    const { ctx, events } = g;
    const st = ctx.state;
    const engine = ctx.get('audio');
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const p = st.player.position;
    const near = (dx = 4, dz = 3) => ({ x: p.x + dx, y: p.y, z: p.z + dz });

    // Title first (context unlocks on game:start, like a click on Play).
    events.emit('game:start', {});
    st.paused = false;
    st.started = true;
    document.querySelectorAll('[data-title-screen]').forEach((el) => el.remove());
    await wait(500);
    const ac = engine.ac;
    if (!ac) return { error: 'AudioContext was not created on game:start' };
    const an = ac.createAnalyser();
    an.fftSize = 2048;
    engine.output.connect(an);
    const buf = new Float32Array(an.fftSize);
    const meter = { peak: 0, bad: 0, frames: 0, maxVoices: 0, maxMusic: 0 };
    const iv = setInterval(() => {
      an.getFloatTimeDomainData(buf);
      for (const x of buf) {
        if (!Number.isFinite(x)) meter.bad++;
        else if (Math.abs(x) > meter.peak) meter.peak = Math.abs(x);
      }
      meter.frames++;
      meter.maxVoices = Math.max(meter.maxVoices, engine.voiceCount);
      meter.maxMusic = Math.max(meter.maxMusic, ctx.get('music')?.composer?.activeVoices ?? 0);
    }, 40);

    const payloads = {
      'player:footstep': () => ({ surface: 'sand', sprint: false, position: near(0, 0) }),
      'player:jump': () => ({ position: near(0, 0) }),
      'player:land': () => ({ surface: 'rock', velocity: 9, position: near(0, 0) }),
      'player:enterWater': () => ({ position: near(0, 0) }),
      'player:exitWater': () => ({ position: near(0, 0) }),
      'player:underwater': () => ({ value: true }),
      'player:damaged': () => ({ amount: 12, source: 'boar' }),
      'player:died': () => ({ cause: 'test' }),
      'player:respawn': () => ({ position: { x: p.x, y: p.y, z: p.z } }),
      'player:swing': () => ({ item: 'stone_axe' }),
      'player:eat': () => ({ item: 'berries' }),
      'player:drink': () => ({ amount: 20 }),
      'item:pickup': () => ({ item: 'wood', count: 2 }),
      'item:crafted': () => ({ item: 'stone_axe' }),
      'item:equipped': () => ({ item: 'torch' }),
      'harvest:hit': () => ({ kind: 'palm', position: near(), material: 'wood' }),
      'harvest:done': () => ({ kind: 'palm', position: near() }),
      'build:placed': () => ({ item: 'campfire', position: near() }),
      'quest:updated': () => ({ id: 'first_night', title: 'First Night', objective: 'Build a campfire' }),
      'quest:completed': () => ({ id: 'washed_ashore', title: 'Washed Ashore' }),
      'lore:found': () => ({ id: 'tablet', title: 'Carved Tablet', text: '...' }),
      'toast': () => ({ text: 'hello', kind: 'good' }),
      'time:phase': () => ({ phase: 'night', day: 1 }),
      'weather:changed': () => ({ raining: true, intensity: 0.8 }),
      'weather:lightning': () => ({ distance: 600, intensity: 0.9 }),
      'creature:alert': () => ({ kind: 'boar', position: near(12, 5) }),
      'creature:attack': () => ({ kind: 'stalker', position: near(3, 2) }),
      'creature:died': () => ({ kind: 'boar', position: near(5, 3) }),
      'inventory:add': () => ({ item: 'stone', count: 1 }),
      'player:hurt': () => ({ amount: 1, source: 'test' }),
      'ui:craft': () => ({ result: 'torch' }),
      'ui:selectSlot': () => ({ index: 1 }),
      'ui:moveSlot': () => ({ from: 0, to: 1 }),
      'ui:useSlot': () => ({ index: 0 }),
      'ui:dropSlot': () => ({ index: 0 }),
      'inventory:changed': () => ({}),
      'settings:changed': () => ({}),
      'player:sleep': () => ({ hours: 1 }),
      'game:start': () => ({}),
      'game:pause': () => ({ paused: false }),
      'game:win': () => ({}),
      'game:saved': () => ({}),
      'ui:modal': () => ({ open: false }),
      'player:hit': () => ({ kind: 'rock', material: 'stone', damage: 10, position: near() }),
      'respawn:set': () => ({ position: near(), source: 'campfire' }),
      'player:oxygen': () => ({ low: false }),
      'torch:toggled': () => ({ lit: true }),
      'raft:board': () => ({ position: near(0, 0) }),
      'raft:disembark': () => ({ position: near(0, 0) }),
      'item:dropped': () => ({ item: 'stone', count: 1, position: near(1, 1) }),
      'shard:collected': () => ({ id: 'temple', total: 1, position: near() }),
      'beacon:lit': () => ({ position: near(40, 60) }),
      'rescue:ship': () => ({ position: near(0, 250) }),
      'screen:fade': () => ({ to: 0, seconds: 0.5 }),
      'game:loaded': () => ({ fresh: false }),
      'creature:vocal': () => ({ kind: 'boar', sound: 'snort', position: near(6, 4) }),
      'player:knockback': () => ({ x: 5, y: 2, z: 3 }),
    };
    const missing = keys.filter((k) => !payloads[k]);
    const emitted = [];
    const late = ['game:win', 'player:died', 'player:respawn', 'beacon:lit', 'rescue:ship', 'raft:board', 'raft:disembark', 'player:oxygen'];
    const order = keys.filter((k) => payloads[k] && !late.includes(k));
    for (const k of order) {
      console.log(`emit ${k}`);
      events.emit(k, payloads[k]());
      emitted.push(k);
      await wait(120);
    }
    // Every surface and material.
    for (const s of ['sand', 'wetsand', 'grass', 'dirt', 'rock', 'wood', 'water']) {
      events.emit('player:footstep', { surface: s, sprint: s === 'rock', position: near(0, 0) });
      await wait(90);
    }
    for (const m of ['wood', 'stone', 'plant', 'flesh', 'metal', 'none']) {
      events.emit('player:hit', { kind: m, material: m, damage: 10, position: near() });
      await wait(200);
    }
    for (const m of ['wood', 'stone', 'plant', 'flesh']) {
      events.emit('harvest:hit', { kind: m === 'stone' ? 'rock' : m, position: near(), material: m });
      events.emit('harvest:done', { kind: m === 'stone' ? 'rock' : m === 'wood' ? 'jungle_tree' : m, position: near() });
      await wait(250);
    }
    events.emit('item:pickup', { item: 'sun_shard', count: 1 });
    for (const [k, snd] of [['boar', 'squeal'], ['stalker', 'growl'], ['stalker', 'snarl'], ['stalker', 'yelp'], ['stalker', 'whine'],
      ['gull', 'caw'], ['jungle_bird', 'chirp'], ['bat', 'screech'], ['crab', 'dig'], ['crab', 'crunch'], ['boar', 'death']]) {
      events.emit('creature:vocal', { kind: k, sound: snd, position: near(8, 5) });
      await wait(300);
    }
    // Alert with a vocal in the same frame (should play once), then a bare alert (fallback call).
    events.emit('creature:alert', { kind: 'boar', position: near(10, 4) });
    events.emit('creature:vocal', { kind: 'boar', sound: 'snort', position: near(10, 4) });
    await wait(600);
    events.emit('creature:alert', { kind: 'stalker', position: near(12, -4) });
    await wait(600);

    // World states: campfires + torch, night + rain, underwater.
    st.campfires.push({ x: p.x + 3, y: p.y - 1.5, z: p.z + 2 }, { x: p.x - 6, y: p.y - 1.5, z: p.z + 8 });
    st.player.torchLit = true;
    st.player.underwater = false;
    st.weather.rain = 0.9;
    st.time.hours = 23; st.time.daylight = 0; st.time.phase = 'night';
    await wait(2500);
    const fires = ctx.get('sfx')?.fireCount ?? -1;
    st.player.underwater = true;
    events.emit('player:oxygen', { low: true }); emitted.push('player:oxygen');
    await wait(2000);
    events.emit('player:oxygen', { low: false });
    events.emit('raft:board', { position: near(0, 0) }); emitted.push('raft:board');
    await wait(3000);
    events.emit('raft:disembark', { position: near(0, 0) }); emitted.push('raft:disembark');
    st.player.underwater = false;
    events.emit('player:underwater', { value: false });
    // Voice-limiter stress: 120 footsteps in one frame.
    for (let i = 0; i < 120; i++) events.emit('player:footstep', { surface: 'grass', sprint: true, position: near(0, 0) });
    const afterBurst = engine.voiceCount;
    // A save loaded with the beacon already lit restarts the summit loop silently.
    const questId = st.quest.id;
    st.quest.id = 'rescued';
    events.emit('game:loaded', { fresh: false });
    await wait(200);
    const beaconAfterLoad = ctx.get('sfx')?.beaconBurning ?? false;
    st.quest.id = questId;
    events.emit('game:loaded', { fresh: false });
    const beaconAfterReset = ctx.get('sfx')?.beaconBurning ?? true;
    // Death, respawn, win.
    events.emit('player:died', { cause: 'test' }); emitted.push('player:died');
    await wait(800);
    events.emit('player:respawn', { position: { x: p.x, y: p.y, z: p.z } }); emitted.push('player:respawn');
    await wait(500);
    events.emit('beacon:lit', { position: near(40, 60) }); emitted.push('beacon:lit');
    await wait(3000);
    events.emit('rescue:ship', { position: near(0, 250) }); emitted.push('rescue:ship');
    await wait(4500);
    const moodAfterBeacon = ctx.get('music')?.composer?.mood;
    events.emit('game:win', {}); emitted.push('game:win');
    await wait(4000);
    // Tear down world loops and let voices drain.
    st.campfires.length = 0;
    st.player.torchLit = false;
    await wait(6000);
    clearInterval(iv);
    // Trees felled in quick succession (overlapping creak curves must not throw).
    events.emit('harvest:done', { kind: 'jungle', position: near() });
    await wait(40);
    events.emit('harvest:done', { kind: 'palm', position: near(-3, 2) });
    await wait(300);
    // Malformed payloads: audio handlers must not throw. Other systems are
    // out of scope here, so only errors raised from src/audio count.
    const malformed = [];
    const origError = console.error;
    console.error = (...a) => {
      const text = a.map((x) => (x && x.stack) || String(x)).join(' ');
      if (text.includes('/src/audio/')) malformed.push(text.split('\n')[0]);
    };
    for (const k of order) {
      if (k === 'game:loaded' || k === 'game:start' || k === 'screen:fade') continue;
      events.emit(k, {});
      events.emit(k, undefined);
    }
    await wait(300);
    console.error = origError;
    return {
      state: ac.state, sampleRate: ac.sampleRate, missing, emitted: emitted.length,
      fires, afterBurst, voicesEnd: engine.voiceCount, firesEnd: ctx.get('sfx')?.fireCount ?? -1,
      musicMood: ctx.get('music')?.composer?.mood, moodAfterBeacon, beaconAfterLoad, beaconAfterReset, malformed, ...meter,
    };
  }, keys);

  if (live.error) fail(live.error);
  else {
    console.log(`events in GameEvents: ${keys.length}; emitted: ${live.emitted}; missing payloads: ${live.missing.length ? live.missing.join(', ') : 'none'}`);
    console.log(`context: ${live.state} @ ${live.sampleRate} Hz; meter frames: ${live.frames}`);
    console.log(`live output peak: ${db(live.peak)} dBFS; NaN/Inf samples: ${live.bad}`);
    console.log(`engine voices: max ${live.maxVoices}, after 120-step burst ${live.afterBurst}, at end ${live.voicesEnd}`);
    console.log(`music voices max: ${live.maxMusic}; mood 7.5 s after beacon: ${live.moodAfterBeacon}; after win: ${live.musicMood}`);
    if (live.moodAfterBeacon !== 'finale') fail(`finale did not start after beacon:lit (mood ${live.moodAfterBeacon})`);
    console.log(`beacon loop after loading a lit save: ${live.beaconAfterLoad}; after loading an unlit one: ${live.beaconAfterReset}`);
    console.log(`malformed payloads: ${live.malformed.length ? live.malformed.join('; ') : 'all tolerated by audio handlers'}`);
    if (live.malformed.length) fail(`audio handlers threw on malformed payloads: ${live.malformed.length}`);
    if (!live.beaconAfterLoad) fail('beacon loop did not restart after loading a save with the beacon lit');
    if (live.beaconAfterReset) fail('beacon loop still set after loading a save without the beacon');
    console.log(`campfire loops: ${live.fires} with 2 fires, ${live.firesEnd} after removal`);
    if (live.missing.length) fail(`no test payload for: ${live.missing.join(', ')}`);
    if (live.state !== 'running') fail(`AudioContext state ${live.state}`);
    if (live.bad) fail(`${live.bad} NaN/Inf samples in live output`);
    if (live.peak >= 1) fail(`live output clipped (peak ${live.peak.toFixed(3)})`);
    if (live.peak < 1e-3) fail('live output silent');
    if (live.fires !== 2) fail(`expected 2 campfire loops, got ${live.fires}`);
    if (live.firesEnd !== 0) fail(`campfire loops not released (${live.firesEnd})`);
    if (live.afterBurst > 40) fail(`voice limiter let ${live.afterBurst} voices through`);
  }
}

await browser.close();
server?.kill();

if (errors.length) {
  failed = true;
  console.error(`\n${errors.length} page error(s):`);
  for (const e of errors.slice(0, 20)) console.error(' -', e);
}
console.log(`\nwav files: ${outDir}`);
console.log(failed ? 'AUDIO CHECK FAILED' : 'AUDIO CHECK OK');
process.exit(failed ? 1 : 0);
