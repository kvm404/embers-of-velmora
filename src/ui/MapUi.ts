import type { Building } from '../gameplay/Building';
import type { GameContext } from '../core/Game';
import type { System } from '../core/System';
import { el, esc, toggle } from './dom';
import { glyph } from './icons';
import { getModals } from './Modals';
import { createPanel } from './panel';

const HALF = 430; // metres from centre shown on the map (keeps Lighthouse Rock clear of the burnt margin)
const RES = 512; // canvas resolution (≈1.7 m per pixel)

const smooth = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

const LANDMARKS: Record<string, { name: string; radius: number; note: string; left?: boolean }> = {
  spawn: { name: 'Landing Beach', radius: 60, note: 'Where the sea left you.' },
  shipwreck: { name: 'The Wreck', radius: 60, note: 'What is left of the ship.', left: true },
  volcano: { name: 'Mount Velmora', radius: 150, note: 'The ancient beacon waits on its rim.' },
  lagoon: { name: 'Waterfall Lagoon', radius: 60, note: 'Fresh water below the cliffs.' },
  ruins: { name: 'The Old Stones', radius: 60, note: 'Carvings from before.' },
  temple: { name: 'Jungle Temple', radius: 60, note: 'Something glints inside.' },
  lighthouse: { name: 'Lighthouse Rock', radius: 60, note: 'Out past the reef.' },
};

/** gameplay/Quests: story object positions (crate, tablets, shards, beacon socket). */
interface QuestsApi extends System {
  pointsOfInterest?(): Record<string, { x: number; y: number; z: number }>;
}

const POI_RADIUS = 40; // metres to chart a story point

function poiInfo(id: string): { name: string; icon: string } {
  if (id === 'crate') return { name: 'Supply Crate', icon: 'crate' };
  if (id.startsWith('tablet_')) return { name: 'Carved Tablet', icon: 'scroll' };
  if (id.startsWith('shard_')) return { name: 'Sun Shard', icon: 'shard' };
  if (id === 'beaconSocket') return { name: 'Beacon of Velmora', icon: 'flame' };
  return { name: id, icon: 'diamond' };
}

/** Parchment map (M): baked once from the heightfield, with discovered landmarks and the player. */
export class MapUi implements System {
  readonly name = 'mapUi';
  private ctx!: GameContext;
  private root!: HTMLElement;
  private player!: HTMLElement;
  private wp!: HTMLElement;
  private markers = new Map<string, HTMLElement>();
  private legend!: HTMLElement;
  private discovered = new Set<string>(['spawn']);
  /** Charted story points, with the position they were seen at. */
  private pois = new Map<string, { x: number; z: number }>();
  private collected = new Set<string>();
  private poiLayer!: HTMLElement;
  private fireLayer!: HTMLElement;
  private fireSig = '';
  private pollT = 0;
  private open = false;

  init(ctx: GameContext): void {
    this.ctx = ctx;
    const { root, body } = createPanel(ctx, 'map', 'tb-map');
    this.root = root;
    body.innerHTML = `
      <div class="tb-map-sheet">
        <div class="tb-map-paper"></div>
        <div class="tb-map-layer"></div>
      </div>
      <aside class="tb-map-side">
        <div class="tb-eyebrow">Chart of</div>
        <h2>Velmora</h2>
        <div class="tb-rule"><i></i>${glyph('diamond')}<i></i></div>
        <div class="tb-map-count"></div>
        <ul class="tb-map-legend"></ul>
        <div class="tb-map-key">
          <span><i class="k-you"></i>You</span>
          <span><i class="k-obj"></i>Objective</span>
        </div>
      </aside>`;
    const paper = body.querySelector<HTMLElement>('.tb-map-paper')!;
    const layer = body.querySelector<HTMLElement>('.tb-map-layer')!;
    this.legend = body.querySelector('.tb-map-legend')!;

    const t0 = performance.now();
    paper.appendChild(this.bake());
    if (performance.now() - t0 > 250) console.info(`[mapUi] baked map in ${Math.round(performance.now() - t0)} ms`);

    for (const [id, def] of Object.entries(LANDMARKS)) {
      const lm = ctx.world.landmarks[id];
      if (!lm) continue;
      const m = el('div', 'tb-map-mark', `<i></i><span>${esc(def.name)}</span>`);
      this.place(m, lm.x, lm.z);
      if (def.left || lm.x > HALF * 0.45) m.classList.add('left');
      layer.appendChild(m);
      this.markers.set(id, m);
    }
    this.wp = el('div', 'tb-map-wp', glyph('diamond'));
    this.player = el('div', 'tb-map-player', '<svg viewBox="0 0 24 24"><path d="M12 2 19 21 12 16.5 5 21z"/></svg>');
    this.poiLayer = el('div', 'tb-map-pois');
    this.fireLayer = el('div', 'tb-map-fires');
    layer.prepend(this.fireLayer, this.poiLayer);
    layer.append(this.wp, this.player);

    ctx.events.on('game:loaded', ({ fresh }) => {
      if (!fresh) return;
      this.discovered = new Set(['spawn']);
      this.pois.clear();
      this.collected.clear();
      if (this.open) this.refresh();
    });
    ctx.events.on('shard:collected', ({ id }) => {
      this.collected.add(`shard_${id}`);
      if (this.open) this.refresh();
    });

    getModals(ctx).register({
      id: 'map', kind: 'panel', action: 'map',
      show: () => { this.open = true; this.refresh(); root.classList.add('show'); },
      hide: () => { this.open = false; root.classList.remove('show'); },
    });
  }

  private place(e: HTMLElement, x: number, z: number): void {
    e.style.left = `${(((x + HALF) / (2 * HALF)) * 100).toFixed(2)}%`;
    e.style.top = `${(((z + HALF) / (2 * HALF)) * 100).toFixed(2)}%`;
  }

  update(dt: number): void {
    const { state } = this.ctx;
    this.pollT -= dt;
    if (this.pollT <= 0 && state.started) {
      this.pollT = 0.5;
      const p = state.player.position;
      for (const [id, def] of Object.entries(LANDMARKS)) {
        if (this.discovered.has(id)) continue;
        const lm = this.ctx.world.landmarks[id];
        if (lm && Math.hypot(lm.x - p.x, lm.z - p.z) < def.radius) {
          this.discovered.add(id);
          this.ctx.events.emit('toast', { text: `Discovered: ${def.name}`, kind: 'good' });
          if (this.open) this.refresh();
        }
      }
      this.chartPois(p.x, p.z);
    }
    if (this.open) this.updateLive();
  }

  private chartPois(px: number, pz: number): void {
    let points: Record<string, { x: number; y: number; z: number }> | undefined;
    try { points = this.ctx.get<QuestsApi>('quests')?.pointsOfInterest?.(); } catch { points = undefined; }
    if (!points) return;
    let added = false;
    for (const [id, pt] of Object.entries(points)) {
      if (this.pois.has(id) || !pt) continue;
      if (Math.hypot(pt.x - px, pt.z - pz) < POI_RADIUS) {
        this.pois.set(id, { x: pt.x, z: pt.z });
        added = true;
      }
    }
    if (added && this.open) this.refresh();
  }

  private renderPois(): void {
    this.poiLayer.innerHTML = '';
    for (const [id, pt] of this.pois) {
      const info = poiInfo(id);
      const m = el('div', `tb-map-poi ${this.collected.has(id) ? 'done' : ''}`, glyph(info.icon));
      m.title = this.collected.has(id) ? `${info.name} (recovered)` : info.name;
      this.place(m, pt.x, pt.z);
      this.poiLayer.appendChild(m);
    }
  }

  private renderFires(): void {
    const fires = this.ctx.state.campfires;
    // Other structures you built (shelter, raft, rain catcher) share the layer.
    const built = (this.ctx.get<Building>('building')?.structures ?? [])
      .filter((s) => s.item !== 'campfire');
    const sig = fires.map((f) => `${f.x.toFixed(0)},${f.z.toFixed(0)}`).join(';')
      // Rafts move: key them by identity only and follow them in updateLive().
      + '|' + built.map((s) => (s.item === 'raft' ? 'raft' : `${s.item}${s.group.position.x.toFixed(0)},${s.group.position.z.toFixed(0)}`)).join(';');
    if (sig === this.fireSig) return;
    this.fireSig = sig;
    this.fireLayer.innerHTML = '';
    this.raftMarks.length = 0;
    for (const f of fires) {
      const m = el('div', 'tb-map-fire', glyph('flame'));
      m.title = 'Your campfire';
      this.place(m, f.x, f.z);
      this.fireLayer.appendChild(m);
    }
    for (const s of built) {
      const [icon, name] = s.item === 'shelter' ? ['tent', 'Your shelter'] : s.item === 'raft' ? ['sail', 'Your raft'] : ['thirst', 'Your rain catcher'];
      const m = el('div', `tb-map-fire tb-map-built ${s.item}`, glyph(icon));
      m.title = name;
      this.place(m, s.group.position.x, s.group.position.z);
      this.fireLayer.appendChild(m);
      if (s.item === 'raft') this.raftMarks.push({ el: m, pos: s.group.position });
    }
  }

  private readonly raftMarks: Array<{ el: HTMLElement; pos: { x: number; z: number } }> = [];

  private updateLive(): void {
    this.renderFires();
    for (const r of this.raftMarks) this.place(r.el, r.pos.x, r.pos.z);
    const { state } = this.ctx;
    const p = state.player.position;
    this.place(this.player, p.x, p.z);
    const heading = (-state.player.yaw * 180) / Math.PI;
    this.player.style.transform = `translate(-50%, -50%) rotate(${heading.toFixed(1)}deg)`;
    const w = state.quest.waypoint;
    toggle(this.wp, 'show', !!w);
    if (w) this.place(this.wp, w.x, w.z);
  }

  private refresh(): void {
    for (const [id, m] of this.markers) toggle(m, 'show', this.discovered.has(id));
    this.renderPois();
    const total = Object.keys(LANDMARKS).length;
    this.root.querySelector('.tb-map-count')!.textContent = `${this.discovered.size} of ${total} places charted`;
    this.legend.innerHTML = Object.entries(LANDMARKS).map(([id, def]) => this.discovered.has(id)
      ? `<li class="on"><b>${esc(def.name)}</b><span>${esc(def.note)}</span></li>`
      : '<li><b>Uncharted</b><span>Explore to reveal.</span></li>').join('');
    this.updateLive();
  }

  // ───────────────────────────────────────────── bake

  private bake(): HTMLCanvasElement {
    const { world } = this.ctx;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = RES;
    const g = canvas.getContext('2d')!;
    const img = g.createImageData(RES, RES);
    const d = img.data;
    const step = (2 * HALF) / RES;
    const H = new Float32Array(RES * RES);
    const lagoon = world.landmarks.lagoon;
    for (let j = 0; j < RES; j++) {
      const z = -HALF + (j + 0.5) * step;
      for (let i = 0; i < RES; i++) {
        const x = -HALF + (i + 0.5) * step;
        let h = world.heightAt(x, z);
        // Treat the lagoon as water on the chart.
        if (lagoon && h < lagoon.y && Math.hypot(x - lagoon.x, z - lagoon.z) < 25) h = -3 - (lagoon.y - h) * 0.6;
        H[j * RES + i] = h;
      }
    }
    const at = (i: number, j: number) => H[Math.min(RES - 1, Math.max(0, j)) * RES + Math.min(RES - 1, Math.max(0, i))];
    // Deterministic grain.
    let seed = 1337;
    const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

    for (let j = 0; j < RES; j++) {
      for (let i = 0; i < RES; i++) {
        const h = at(i, j);
        const k = (j * RES + i) * 4;
        // Parchment base.
        let r = 233, gg = 218, b = 178;
        if (h < 0) {
          // Sea: an aged ink-teal wash, pale in the shallows and deep offshore.
          const depth = Math.min(1, Math.sqrt(-h / 28));
          r = 186 + (84 - 186) * depth; gg = 196 + (112 - 196) * depth; b = 168 + (106 - 168) * depth;
          // Engraved swell hatching in open water.
          if (depth > 0.55 && (j + Math.round(Math.sin(i * 0.09) * 2.2)) % 7 === 0) {
            const a = 0.16 * (depth - 0.55) / 0.45;
            r *= 1 - a; gg *= 1 - a; b *= 1 - a;
          }
          // Depth echo lines hugging the coast (classic chart style).
          for (const c of [-1.2, -3.2, -6.5]) {
            if ((at(i + 1, j) - c) * (h - c) < 0 || (at(i, j + 1) - c) * (h - c) < 0) {
              const a = c === -1.2 ? 0.4 : c === -3.2 ? 0.28 : 0.18;
              r = r * (1 - a) + 34 * a; gg = gg * (1 - a) + 64 * a; b = b * (1 - a) + 70 * a;
            }
          }
        } else {
          // Land tint by elevation.
          const t = Math.min(1, h / 90);
          if (h < 2.4) { r = 226; gg = 205; b = 150; }
          else {
            const lo = [176, 168, 112], mid = [160, 142, 96], hi = [128, 104, 80];
            const u = t < 0.45 ? t / 0.45 : (t - 0.45) / 0.55;
            const A = t < 0.45 ? lo : mid, B = t < 0.45 ? mid : hi;
            r = A[0] + (B[0] - A[0]) * u; gg = A[1] + (B[1] - A[1]) * u; b = A[2] + (B[2] - A[2]) * u;
          }
          // Hillshade (light from the north-west).
          const dx = at(i + 1, j) - at(i - 1, j);
          const dz = at(i, j + 1) - at(i, j - 1);
          const nx = -dx, ny = 2 * step * 1.6, nz = -dz;
          const len = Math.hypot(nx, ny, nz);
          const shade = (nx * -0.6 + ny * 0.62 + nz * -0.5) / len;
          const f = 0.72 + shade * 0.42;
          r *= f; gg *= f; b *= f;
          // Contours every 10 m, index contours every 50 m.
          const c0 = Math.floor(h / 10);
          if (c0 !== Math.floor(at(i + 1, j) / 10) || c0 !== Math.floor(at(i, j + 1) / 10)) {
            const major = Math.floor(Math.max(h, at(i + 1, j), at(i, j + 1)) / 10) % 5 === 0;
            const a = major ? 0.42 : 0.2;
            r = r * (1 - a) + 90 * a; gg = gg * (1 - a) + 60 * a; b = b * (1 - a) + 35 * a;
          }
        }
        // Coastline ink (2 px).
        const coast = (x0: number, y0: number) => (at(x0, y0) >= 0) !== (h >= 0);
        if (coast(i + 1, j) || coast(i, j + 1) || coast(i - 1, j) || coast(i, j - 1)) {
          r = 58; gg = 40; b = 24;
        }
        // Paper grain + burnt edges.
        const n = (rand() - 0.5) * 14;
        // Superellipse distance to the sheet edge, roughened so the burn looks torn, not stamped.
        const ex = (i / RES) * 2 - 1, ey = (j / RES) * 2 - 1;
        const wob = Math.sin(i * 0.071 + 1.3) * Math.sin(j * 0.053 + 0.4) * 0.6 + Math.sin(i * 0.023 - j * 0.031) * 0.4;
        const e = Math.pow(ex ** 6 + ey ** 6, 1 / 6) + wob * 0.022;
        const vig = 1 - 0.14 * e * e;
        r *= vig; gg *= vig; b *= vig;
        const tan = smooth(0.9, 0.985, e) * 0.7;      // toasted, tea-stained margin
        r += (128 - r) * tan; gg += (84 - gg) * tan; b += (44 - b) * tan;
        const char = smooth(0.968, 0.997, e);            // charred rim
        r += (34 - r) * char; gg += (20 - gg) * char; b += (10 - b) * char;
        d[k] = Math.max(0, Math.min(255, r + n));
        d[k + 1] = Math.max(0, Math.min(255, gg + n * 0.95));
        d[k + 2] = Math.max(0, Math.min(255, b + n * 0.85));
        d[k + 3] = 255;
      }
    }
    g.putImageData(img, 0, 0);

    // Faint survey grid every 100 m.
    g.strokeStyle = 'rgba(80, 55, 30, 0.12)';
    g.lineWidth = 1;
    for (let m = -HALF + 100; m < HALF; m += 100) {
      const p = ((m + HALF) / (2 * HALF)) * RES + 0.5;
      g.beginPath(); g.moveTo(p, 0); g.lineTo(p, RES); g.stroke();
      g.beginPath(); g.moveTo(0, p); g.lineTo(RES, p); g.stroke();
    }
    // Wait for the display fonts so the rose and scale labels use Cinzel/Inter.
    const draw = () => {
      this.drawRose(g, RES * 0.845, RES * 0.83, RES * 0.07);
      this.drawScale(g, RES * 0.09, RES * 0.9);
    };
    Promise.all([document.fonts.load('700 20px Cinzel'), document.fonts.load('600 10px Inter')]).then(draw, draw);
    return canvas;
  }

  private drawRose(g: CanvasRenderingContext2D, cx: number, cy: number, r: number): void {
    g.save();
    g.translate(cx, cy);
    g.strokeStyle = 'rgba(60, 40, 22, 0.75)';
    g.fillStyle = 'rgba(60, 40, 22, 0.75)';
    g.lineWidth = 1;
    g.beginPath(); g.arc(0, 0, r * 0.62, 0, Math.PI * 2); g.stroke();
    g.beginPath(); g.arc(0, 0, r * 0.7, 0, Math.PI * 2); g.stroke();
    for (let q = 0; q < 8; q++) {
      const a = (q * Math.PI) / 4 - Math.PI / 2;
      const len = q % 2 === 0 ? r : r * 0.55;
      const w = q % 2 === 0 ? r * 0.16 : r * 0.1;
      g.beginPath();
      g.moveTo(Math.cos(a) * len, Math.sin(a) * len);
      g.lineTo(Math.cos(a + Math.PI / 2) * w, Math.sin(a + Math.PI / 2) * w);
      g.lineTo(0, 0);
      g.closePath();
      g.fill();
      g.beginPath();
      g.moveTo(Math.cos(a) * len, Math.sin(a) * len);
      g.lineTo(Math.cos(a - Math.PI / 2) * w, Math.sin(a - Math.PI / 2) * w);
      g.lineTo(0, 0);
      g.closePath();
      g.stroke();
    }
    g.font = `700 ${Math.round(r * 0.42)}px Cinzel, Georgia, serif`;
    g.textAlign = 'center';
    g.textBaseline = 'bottom';
    g.fillText('N', 0, -r * 1.02);
    g.restore();
  }

  private drawScale(g: CanvasRenderingContext2D, x: number, y: number): void {
    const px100 = (100 / (2 * HALF)) * RES;
    g.save();
    g.fillStyle = 'rgba(60, 40, 22, 0.8)';
    g.strokeStyle = 'rgba(60, 40, 22, 0.8)';
    g.lineWidth = 1;
    for (let s = 0; s < 2; s++) {
      g.fillStyle = s % 2 === 0 ? 'rgba(60, 40, 22, 0.8)' : 'rgba(233, 218, 178, 0.9)';
      g.fillRect(x + s * px100, y, px100, 4);
      g.strokeRect(x + s * px100 + 0.5, y + 0.5, px100, 4);
    }
    g.fillStyle = 'rgba(60, 40, 22, 0.85)';
    g.font = '600 10px Inter, system-ui, sans-serif';
    g.textBaseline = 'bottom';
    g.fillText('0', x - 2, y - 2);
    g.fillText('100', x + px100 - 8, y - 2);
    g.fillText('200 m', x + px100 * 2 - 10, y - 2);
    g.restore();
  }

  save(): unknown {
    return {
      discovered: [...this.discovered],
      pois: Object.fromEntries(this.pois),
      collected: [...this.collected],
    };
  }

  load(data: unknown): void {
    const d = data as { discovered?: string[]; pois?: Record<string, { x: number; z: number }>; collected?: string[] } | null;
    this.discovered = new Set(['spawn', ...(Array.isArray(d?.discovered) ? d!.discovered : [])]);
    this.pois.clear();
    if (d?.pois && typeof d.pois === 'object') {
      for (const [id, p] of Object.entries(d.pois)) if (p && Number.isFinite(p.x) && Number.isFinite(p.z)) this.pois.set(id, { x: p.x, z: p.z });
    }
    this.collected = new Set(Array.isArray(d?.collected) ? d!.collected : []);
    if (this.open) this.refresh();
  }
}
