import * as THREE from 'three';
import type { GameContext } from '../core/Game';
import type { System } from '../core/System';
import type { Quests } from '../gameplay/Quests';
import { mulberry32 } from '../utils/noise';

/**
 * Cave-art murals inside the Jungle Temple, painted on canvas at load (no assets).
 * Read in order they tell the temple's story in pictures: the hunters and the hounds,
 * the red-sailed fleet, the offering, the wave, and the Door. One more figure is
 * painted fresh, in chalk, only after the temple's own Sun Shard is taken.
 */

type C = CanvasRenderingContext2D;
type Rand = () => number;
type P2 = [number, number];

const RED = '#8c2f1d';
const YELLOW = '#b98a2e';
const CHAR = '#1f1b18';
const CHALK = '#e4dcc3';

// ── brush work ───────────────────────────────────────────────────────────────

/** A hand-drawn polyline: jittered, drawn twice for a dry-brush look. */
function stroke(c: C, r: Rand, pts: P2[], w: number, color: string): void {
  c.strokeStyle = color;
  c.lineCap = 'round';
  c.lineJoin = 'round';
  for (let pass = 0; pass < 2; pass++) {
    c.globalAlpha = pass ? 0.55 : 0.95;
    c.lineWidth = pass ? w * 0.6 : w;
    c.beginPath();
    pts.forEach(([x, y], i) => {
      const jx = x + (r() - 0.5) * w * 0.5, jy = y + (r() - 0.5) * w * 0.5;
      if (i) c.lineTo(jx, jy); else c.moveTo(jx, jy);
    });
    c.stroke();
  }
  c.globalAlpha = 1;
}

function dot(c: C, x: number, y: number, rad: number, color: string): void {
  c.fillStyle = color;
  c.beginPath();
  c.arc(x, y, rad, 0, Math.PI * 2);
  c.fill();
}

function ring(c: C, r: Rand, x: number, y: number, rad: number, w: number, color: string): void {
  const pts: P2[] = [];
  for (let a = 0; a <= 13; a++) pts.push([x + Math.cos(a / 12 * Math.PI * 2) * rad, y + Math.sin(a / 12 * Math.PI * 2) * rad]);
  stroke(c, r, pts, w, color);
}

function spiral(c: C, r: Rand, x: number, y: number, rad: number, turns: number, w: number, color: string): void {
  const pts: P2[] = [];
  const n = turns * 18;
  for (let i = 0; i <= n; i++) {
    const t = i / n, a = t * turns * Math.PI * 2;
    pts.push([x + Math.cos(a) * rad * t, y + Math.sin(a) * rad * t]);
  }
  stroke(c, r, pts, w, color);
}

type Arms = 'up' | 'out' | 'down';

/** A stick figure standing at (x, y) = feet, `h` tall. */
function figure(c: C, r: Rand, x: number, y: number, h: number, o: { arms?: Arms; kneel?: boolean; spear?: boolean; torch?: boolean; color?: string; w?: number } = {}): void {
  const col = o.color ?? RED, w = o.w ?? Math.max(3, h * 0.06);
  const hip = y - h * 0.36, shoulder = y - h * 0.72;
  dot(c, x, y - h * 0.9, h * 0.095, col);
  stroke(c, r, [[x, y - h * 0.8], [x, hip]], w, col);
  if (o.kneel) {
    stroke(c, r, [[x, hip], [x + h * 0.2, y - h * 0.12], [x - h * 0.06, y]], w, col);
    stroke(c, r, [[x, hip], [x - h * 0.16, y - h * 0.08]], w, col);
  } else {
    stroke(c, r, [[x - h * 0.17, y], [x, hip], [x + h * 0.17, y]], w, col);
  }
  const a = o.arms ?? 'down';
  const hand: P2 = a === 'up' ? [h * 0.22, -h * 0.96] : a === 'out' ? [h * 0.26, -h * 0.6] : [h * 0.12, -h * 0.45];
  stroke(c, r, [[x - hand[0], y + hand[1]], [x, shoulder], [x + hand[0], y + hand[1]]], w, col);
  if (o.spear) {
    stroke(c, r, [[x + h * 0.15, y - h * 0.45], [x + h * 0.95, y - h * 1.1]], w * 0.8, col);
    stroke(c, r, [[x + h * 0.95, y - h * 1.1], [x + h * 1.08, y - h * 1.2]], w * 1.4, CHAR);
  }
  if (o.torch) {
    stroke(c, r, [[x + hand[0], y + hand[1]], [x + hand[0] + h * 0.05, y - h * 1.12]], w * 0.9, CHAR);
    stroke(c, r, [[x + hand[0] + h * 0.05, y - h * 1.12], [x + hand[0] - h * 0.05, y - h * 1.3], [x + hand[0] + h * 0.1, y - h * 1.34], [x + hand[0] + h * 0.05, y - h * 1.12]], w * 0.9, YELLOW);
  }
}

/** A boar in profile facing `dir` (+1 right). The eye is a spiral: it is not looking at you, it is looking through you. */
function boar(c: C, r: Rand, x: number, y: number, s: number, dir: number, o: { kneel?: boolean; color?: string } = {}): void {
  const col = o.color ?? CHAR, w = Math.max(3, s * 0.07);
  const f = (px: number, py: number): P2 => [x + px * s * dir, y + py * s];
  stroke(c, r, [f(-1, -0.7), f(-0.6, -1.05), f(0, -1.1), f(0.55, -0.95), f(0.95, -0.7), f(1.15, -0.5), f(0.95, -0.4), f(0.5, -0.4), f(0, -0.35), f(-0.7, -0.35), f(-1, -0.5), f(-1, -0.7)], w, col);
  const legY = o.kneel ? -0.12 : 0;
  for (const lx of [-0.8, -0.45, 0.35, 0.7]) stroke(c, r, [f(lx, -0.38), f(lx + 0.02, legY)], w, col);
  stroke(c, r, [f(1.0, -0.42), f(1.12, -0.62), f(1.0, -0.72)], w * 0.8, col); // tusk
  spiral(c, r, x + 0.75 * s * dir, y - 0.8 * s, s * 0.08, 2, Math.max(2, w * 0.5), col);
  stroke(c, r, [f(-1, -0.8), f(-1.2, -0.95)], w * 0.7, col); // tail
}

/** A hound; seated hounds sit upright. */
function hound(c: C, r: Rand, x: number, y: number, s: number, dir: number, seated = false, color = CHAR): void {
  const w = Math.max(3, s * 0.07);
  const f = (px: number, py: number): P2 => [x + px * s * dir, y + py * s];
  if (seated) {
    stroke(c, r, [f(-0.3, 0), f(-0.4, -0.5), f(-0.2, -1.0), f(0.1, -1.25), f(0.45, -1.2), f(0.7, -1.1)], w, color);
    stroke(c, r, [f(0.1, -1.25), f(0.0, -1.55), f(0.25, -1.3)], w, color); // ear
    stroke(c, r, [f(0.0, 0), f(0.15, -0.55)], w, color);
    stroke(c, r, [f(-0.3, 0), f(-0.75, -0.05)], w, color); // tail on the ground
  } else {
    stroke(c, r, [f(-1, -0.7), f(-0.4, -0.75), f(0.2, -0.7), f(0.7, -0.85), f(1.05, -0.85), f(1.3, -0.72)], w, color);
    stroke(c, r, [f(0.7, -0.85), f(0.65, -1.1), f(0.85, -0.9)], w, color);
    for (const lx of [-0.85, -0.5, 0.2, 0.55]) stroke(c, r, [f(lx, -0.7), f(lx + 0.05, 0)], w, color);
    stroke(c, r, [f(-1, -0.7), f(-1.35, -0.95)], w * 0.8, color);
  }
  dot(c, x + (seated ? 0.4 : 1.05) * s * dir, y + (seated ? -1.12 : -0.8) * s, Math.max(2, s * 0.045), YELLOW);
}

/** A ship with a red sail. */
function ship(c: C, r: Rand, x: number, y: number, s: number): void {
  const w = Math.max(3, s * 0.05);
  stroke(c, r, [[x - s * 0.6, y - s * 0.25], [x - s * 0.35, y], [x + s * 0.4, y], [x + s * 0.65, y - s * 0.3]], w, CHAR);
  stroke(c, r, [[x, y], [x, y - s * 1.05]], w, CHAR);
  c.fillStyle = RED;
  c.globalAlpha = 0.85;
  c.beginPath();
  c.moveTo(x + w, y - s * 0.95);
  c.lineTo(x + s * 0.55, y - s * 0.3);
  c.lineTo(x + w, y - s * 0.22);
  c.closePath();
  c.fill();
  c.globalAlpha = 1;
  stroke(c, r, [[x + w, y - s * 0.95], [x + s * 0.55, y - s * 0.3], [x + w, y - s * 0.22]], w * 0.7, RED);
  zigzag(c, r, x - s * 0.8, x + s * 0.8, y + s * 0.18, s * 0.07, 7, w * 0.8, CHAR);
}

function zigzag(c: C, r: Rand, x0: number, x1: number, y: number, amp: number, n: number, w: number, color: string): void {
  const pts: P2[] = [];
  for (let i = 0; i <= n; i++) pts.push([x0 + (x1 - x0) * i / n, y + (i % 2 ? amp : -amp)]);
  stroke(c, r, pts, w, color);
}

function sun(c: C, r: Rand, x: number, y: number, rad: number, color: string): void {
  const w = Math.max(3, rad * 0.08);
  ring(c, r, x, y, rad, w, color);
  spiral(c, r, x, y, rad * 0.7, 2.2, w * 0.8, color);
  for (let i = 0; i < 14; i++) {
    const a = (i / 14) * Math.PI * 2;
    stroke(c, r, [[x + Math.cos(a) * rad * 1.15, y + Math.sin(a) * rad * 1.15], [x + Math.cos(a) * rad * 1.6, y + Math.sin(a) * rad * 1.6]], w, color);
  }
}

/**
 * A hand stencil in blown pigment: spray around a hand, then wipe the hand out.
 * `fingers` can be wrong; a few of the hands in the temple are.
 */
function handprint(c: C, r: Rand, x: number, y: number, s: number, color: string, fingers = 5): void {
  const size = 220;
  const t = document.createElement('canvas');
  t.width = t.height = size;
  const g = t.getContext('2d')!;
  g.fillStyle = color;
  for (let i = 0; i < 1400; i++) {
    const a = r() * Math.PI * 2, d = Math.sqrt(r()) * size * 0.46;
    const px = size / 2 + Math.cos(a) * d * 1.05, py = size / 2 + 12 + Math.sin(a) * d;
    g.globalAlpha = 0.25 + r() * 0.5;
    g.fillRect(px, py, 1.5 + r() * 2, 1.5 + r() * 2);
  }
  g.globalAlpha = 1;
  g.globalCompositeOperation = 'destination-out';
  g.fillStyle = '#000';
  g.beginPath();
  g.ellipse(size / 2, size / 2 + 38, 26, 30, 0, 0, Math.PI * 2);
  g.fill();
  g.lineCap = 'round';
  g.strokeStyle = '#000';
  g.lineWidth = 13;
  for (let i = 0; i < fingers; i++) {
    const a = -Math.PI / 2 + (i - (fingers - 1) / 2) * 0.33;
    const len = i === 0 || i === fingers - 1 ? 38 : 52;
    g.beginPath();
    g.moveTo(size / 2 + Math.cos(a) * 14, size / 2 + 26 + Math.sin(a) * 14);
    g.lineTo(size / 2 + Math.cos(a) * (14 + len), size / 2 + 26 + Math.sin(a) * (14 + len));
    g.stroke();
  }
  c.drawImage(t, x - s / 2, y - s / 2, s, s);
}

function tally(c: C, r: Rand, x: number, y: number, n: number, h: number, color: string): void {
  for (let i = 0; i < n; i++) {
    const gx = x + Math.floor(i / 5) * h * 1.1 + (i % 5) * h * 0.18;
    if (i % 5 === 4) stroke(c, r, [[gx - h * 0.8, y + h * 0.75], [gx, y + h * 0.05]], 3, color);
    else stroke(c, r, [[gx, y], [gx + (r() - 0.5) * 3, y + h]], 3, color);
  }
}

/** Weather the wall: wear patches, flaked speckle and a few cracks cut through the paint. */
function erode(c: C, r: Rand, w: number, h: number, amount = 1): void {
  c.globalCompositeOperation = 'destination-out';
  for (let i = 0; i < (w * h) / 150 * amount; i++) {
    c.globalAlpha = 0.25 + r() * 0.5;
    c.beginPath();
    c.arc(r() * w, r() * h, 0.8 + r() * 3.2, 0, Math.PI * 2);
    c.fill();
  }
  for (let i = 0; i < 9 * amount; i++) {
    c.globalAlpha = 0.18 + r() * 0.2;
    c.beginPath();
    c.arc(r() * w, r() * h, 10 + r() * 28, 0, Math.PI * 2);
    c.fill();
  }
  c.globalAlpha = 0.9;
  c.strokeStyle = '#000';
  c.lineWidth = 2;
  for (let i = 0; i < 5 * amount; i++) {
    let x = r() * w, y = r() * h;
    c.beginPath();
    c.moveTo(x, y);
    for (let k = 0; k < 14; k++) { x += (r() - 0.4) * 24; y += (r() - 0.5) * 24; c.lineTo(x, y); }
    c.stroke();
  }
  c.globalAlpha = 1;
  c.globalCompositeOperation = 'source-over';
}

// ── the panels ───────────────────────────────────────────────────────────────

type Painter = (c: C, r: Rand, w: number, h: number) => void;

/** Corridor, west: the Keepers hunt with spears, then stand in a ring of fire guarded by hounds. */
const paintHunt: Painter = (c, r, w, h) => {
  for (let i = 0; i < 4; i++) figure(c, r, w * (0.07 + i * 0.075), h * (0.8 + (i % 2) * 0.05), h * 0.38, { arms: 'out', spear: true });
  for (let i = 0; i < 3; i++) boar(c, r, w * (0.38 + i * 0.075), h * (0.72 + (i % 2) * 0.1), h * 0.2, 1);
  stroke(c, r, [[w * 0.55, h * 0.12], [w * 0.55, h * 0.9]], 4, YELLOW);
  const cx = w * 0.78, cy = h * 0.78;
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    figure(c, r, cx + Math.cos(a) * w * 0.07, cy + Math.sin(a) * h * 0.08, h * 0.3, { arms: 'up', torch: i % 2 === 0 });
  }
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * Math.PI * 2 + 0.3;
    hound(c, r, cx + Math.cos(a) * w * 0.15, cy + 4 + Math.sin(a) * h * 0.2, h * 0.17, Math.cos(a) > 0 ? 1 : -1, true);
  }
  for (let i = 0; i < 6; i++) handprint(c, r, w * (0.1 + i * 0.16), h * 0.14, h * 0.2, i % 3 === 0 ? CHAR : RED);
};

/** Corridor, east: the fleet sails toward the sun; the people on the shore cannot turn away. */
const paintSails: Painter = (c, r, w, h) => {
  sun(c, r, w * 0.88, h * 0.3, h * 0.17, YELLOW);
  for (let i = 0; i < 5; i++) ship(c, r, w * (0.15 + i * 0.14), h * (0.62 - i * 0.04), h * (0.42 - i * 0.05));
  for (let i = 0; i < 9; i++) figure(c, r, w * (0.05 + i * 0.032), h * 0.92, h * 0.2, { arms: 'up' });
  figure(c, r, w * 0.37, h * 0.93, h * 0.2, { kneel: true, arms: 'down', color: CHAR }); // one who looked away
  zigzag(c, r, w * 0.04, w * 0.98, h * 0.82, h * 0.03, 40, 3, CHAR);
  for (let i = 0; i < 18; i++) dot(c, w * (0.08 + i * 0.05), h * 0.07, 4, i === 9 ? RED : CHAR);
};

/** Chamber, west: the offering. The Sun-Stone on the floor, everything kneeling, nothing looking up. */
const paintGiving: Painter = (c, r, w, h) => {
  const cx = w * 0.5, cy = h * 0.55;
  sun(c, r, cx, cy, h * 0.14, YELLOW);
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + 0.2;
    figure(c, r, cx + Math.cos(a) * w * 0.17, cy + h * 0.18 + Math.sin(a) * h * 0.2, h * 0.3, { kneel: true, arms: 'out' });
  }
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    const x = cx + Math.cos(a) * w * 0.36, y = cy + h * 0.25 + Math.sin(a) * h * 0.3;
    if (i % 2) boar(c, r, x, y, h * 0.12, Math.cos(a) > 0 ? -1 : 1, { kneel: true });
    else hound(c, r, x, y, h * 0.1, Math.cos(a) > 0 ? -1 : 1, true);
  }
  for (let i = 0; i < 9; i++) handprint(c, r, w * (0.08 + i * 0.105), h * 0.1, h * 0.17, RED, i === 4 ? 6 : 5);
};

/** Chamber, east: the wave. The mountain, the stone in three pieces, and the count. */
const paintWave: Painter = (c, r, w, h) => {
  stroke(c, r, [[w * 0.62, h * 0.9], [w * 0.74, h * 0.38], [w * 0.8, h * 0.38], [w * 0.92, h * 0.9]], 5, CHAR);
  stroke(c, r, [[w * 0.75, h * 0.38], [w * 0.77, h * 0.15]], 4, RED);
  const wave: P2[] = [];
  for (let i = 0; i <= 30; i++) wave.push([w * (0.02 + i * 0.022), h * (0.56 - Math.sin(i * 0.3) * 0.08 - i * 0.004)]);
  stroke(c, r, wave, 6, CHAR);
  stroke(c, r, [[w * 0.02, h * 0.7], [w * 0.3, h * 0.6], [w * 0.6, h * 0.66]], 4, CHAR);
  for (let i = 0; i < 12; i++) figure(c, r, w * (0.66 + (i % 6) * 0.045), h * (0.88 + (i > 5 ? 0.05 : 0) - (i % 6) * 0.03), h * 0.13, { arms: 'up' });
  for (let i = 0; i < 3; i++) {
    c.save();
    c.translate(w * (0.18 + i * 0.1), h * (0.28 + (i % 2) * 0.08));
    c.rotate(0.3 + i);
    stroke(c, r, [[0, -h * 0.07], [h * 0.04, h * 0.06], [-h * 0.04, h * 0.06], [0, -h * 0.07]], 4, YELLOW);
    c.restore();
  }
  tally(c, r, w * 0.04, h * 0.84, 40, h * 0.07, RED);
};

/** Chamber, north: the Door. A tall one with no face stands at its mouth. The fleet is already walking in. */
const paintDoor: Painter = (c, r, w, h) => {
  const dx = w * 0.4, dy = h * 0.52;
  stroke(c, r, [[dx - w * 0.14, h * 0.95], [dx - w * 0.14, h * 0.3], [dx - w * 0.08, h * 0.12], [dx, h * 0.07], [dx + w * 0.08, h * 0.12], [dx + w * 0.14, h * 0.3], [dx + w * 0.14, h * 0.95]], 7, CHAR);
  spiral(c, r, dx, dy, h * 0.3, 4, 5, RED);
  for (let i = 0; i < 4; i++) ship(c, r, dx - w * 0.04 + (i - 2) * 6, dy + (i - 1.5) * h * 0.09, h * (0.2 - i * 0.03));
  for (let i = 0; i < 12; i++) figure(c, r, w * (0.04 + i * 0.022), h * (0.94 - i * 0.012), h * 0.17, { arms: 'down', color: i === 11 ? CHAR : RED });
  const tx = w * 0.62, ty = h * 0.96;
  // The tall one: far too long in the arm, a head with nothing in it.
  stroke(c, r, [[tx, ty], [tx - 4, ty - h * 0.52], [tx, ty - h * 0.82]], 9, CHAR);
  stroke(c, r, [[tx - 4, ty - h * 0.76], [tx - w * 0.04, ty - h * 0.28], [tx - w * 0.03, ty - h * 0.02]], 7, CHAR);
  stroke(c, r, [[tx - 4, ty - h * 0.76], [tx + w * 0.04, ty - h * 0.28], [tx + w * 0.035, ty - h * 0.02]], 7, CHAR);
  c.fillStyle = CHAR;
  c.beginPath();
  c.ellipse(tx, ty - h * 0.88, h * 0.055, h * 0.075, 0, 0, Math.PI * 2);
  c.fill();
  for (let i = 0; i < 7; i++) handprint(c, r, w * (0.08 + i * 0.062), h * 0.1, h * 0.16, i === 3 ? CHAR : RED, i === 5 ? 6 : 5);
  for (let i = 0; i < 9; i++) handprint(c, r, w * (0.7 + (i % 3) * 0.1), h * (0.12 + Math.floor(i / 3) * 0.12), h * 0.1, CHAR);
};

/** The figure that was not there before: chalk, sharp-edged, a circle with a needle in its hand. */
const paintWren: Painter = (c, r, w, h) => {
  const x = w * 0.48, y = h * 0.95;
  const col = CHALK;
  dot(c, x, y - h * 0.84, h * 0.07, col);
  stroke(c, r, [[x, y - h * 0.76], [x, y - h * 0.38]], 7, col);
  stroke(c, r, [[x - h * 0.12, y], [x, y - h * 0.38], [x + h * 0.12, y]], 7, col);
  stroke(c, r, [[x - h * 0.2, y - h * 0.4], [x, y - h * 0.68], [x + h * 0.22, y - h * 0.66]], 7, col);
  ring(c, r, x + h * 0.27, y - h * 0.64, h * 0.07, 5, col);
  stroke(c, r, [[x + h * 0.27, y - h * 0.64], [x + h * 0.28, y - h * 0.74]], 3, col);
  // Reaching toward the door; its hand reaches back.
  stroke(c, r, [[x + h * 0.22, y - h * 0.66], [x + h * 0.5, y - h * 0.9]], 5, col);
  spiral(c, r, x, y - h * 0.1, h * 0.04, 2, 3, col);
};

interface PanelDef {
  id: string;
  w: number;
  h: number;
  px: number;
  ph: number;
  pos: [number, number, number];
  rotY: number;
  paint: Painter;
  seed: number;
  erode: number;
  fresh?: boolean;
}

/** Positions are metres from the chamber floor centre (x east, y up, z south), 3 cm proud of the wall. */
const PANELS: PanelDef[] = [
  { id: 'hunt', w: 6.6, h: 2.1, px: 1320, ph: 420, pos: [-1.27, 1.7, 8], rotY: Math.PI / 2, paint: paintHunt, seed: 11, erode: 1 },
  { id: 'sails', w: 6.6, h: 2.1, px: 1320, ph: 420, pos: [1.27, 1.7, 8], rotY: -Math.PI / 2, paint: paintSails, seed: 12, erode: 1 },
  { id: 'giving', w: 5.4, h: 2.4, px: 1200, ph: 533, pos: [-3.97, 1.75, 0], rotY: Math.PI / 2, paint: paintGiving, seed: 13, erode: 1 },
  { id: 'wave', w: 5.4, h: 2.4, px: 1200, ph: 533, pos: [3.97, 1.75, 0], rotY: -Math.PI / 2, paint: paintWave, seed: 14, erode: 1.2 },
  { id: 'door', w: 5.4, h: 2.4, px: 1200, ph: 533, pos: [0, 1.75, -3.97], rotY: 0, paint: paintDoor, seed: 15, erode: 0.8 },
  { id: 'wren', w: 0.95, h: 1.4, px: 320, ph: 470, pos: [2.2, 1.0, -3.95], rotY: 0, paint: paintWren, seed: 16, erode: 0, fresh: true },
];

export class Murals implements System {
  readonly name = 'murals';
  private ctx!: GameContext;
  private group = new THREE.Group();
  private wren: THREE.Mesh | null = null;
  private wrenMat: THREE.MeshStandardMaterial | null = null;
  private wrenT = -1; // <0: hidden; 0..1: drying in
  private origin = new THREE.Vector3();
  /** The player has stood in the chamber / looked at the new figure (saved, so the beats play once). */
  private entered = false;
  private wrenSeen = false;
  private poll = 0;
  private readonly forward = new THREE.Vector3();
  private readonly toWren = new THREE.Vector3();
  private readonly textures: THREE.CanvasTexture[] = [];

  init(ctx: GameContext): void {
    this.ctx = ctx;
    const a = ctx.world.landmarks.shardTemple ?? ctx.world.landmarks.temple;
    if (!a) return;
    this.origin.set(a.x, a.y ?? ctx.world.heightAt(a.x, a.z), a.z);
    this.group.position.copy(this.origin);
    const maxAniso = Math.min(8, ctx.renderer.capabilities.getMaxAnisotropy());
    for (const p of PANELS) {
      const cv = document.createElement('canvas');
      cv.width = p.px;
      cv.height = p.ph;
      const c = cv.getContext('2d')!;
      const r = mulberry32(p.seed);
      p.paint(c, r, p.px, p.ph);
      if (p.erode > 0) erode(c, r, p.px, p.ph, p.erode);
      const tex = new THREE.CanvasTexture(cv);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = maxAniso;
      this.textures.push(tex);
      const mat = new THREE.MeshStandardMaterial({
        map: tex, transparent: true, depthWrite: false,
        roughness: p.fresh ? 0.25 : 1, metalness: 0,
        emissive: new THREE.Color(p.fresh ? 0x9a8c6a : 0x5a3418), emissiveMap: tex, emissiveIntensity: p.fresh ? 0.25 : 0.1,
        polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
      });
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(p.w, p.h), mat);
      mesh.position.set(...p.pos);
      mesh.rotation.y = p.rotY;
      mesh.name = `mural-${p.id}`;
      mesh.receiveShadow = true;
      if (p.id === 'wren') {
        this.wren = mesh;
        this.wrenMat = mat;
        mesh.visible = false;
        mat.opacity = 0;
      }
      this.group.add(mesh);
    }
    ctx.scene.add(this.group);
    // Taken in front of it: the figure dries in. (Reaching the shard means having entered the chamber.)
    ctx.events.on('shard:collected', ({ id }) => { if (id === 'temple') this.showWren(this.entered ? 0 : 1); });
    // A loaded run whose temple shard is already gone shows the figure dry. Quests restores shards
    // silently, so ask it once here (this also covers saves from before the murals existed).
    ctx.events.on('game:loaded', ({ fresh }) => {
      const q = fresh ? undefined : ctx.get<Quests>('quests');
      if (q?.shards.some((s) => s.id === 'temple' && s.collected)) this.showWren(1);
    });
  }

  private showWren(t: number): void {
    if (!this.wren || !this.wrenMat) return;
    this.wren.visible = true;
    this.wrenT = t;
    this.wrenMat.opacity = t;
  }

  private hideWren(): void {
    this.wrenT = -1;
    if (this.wren) this.wren.visible = false;
    if (this.wrenMat) this.wrenMat.opacity = 0;
  }

  update(dt: number): void {
    const { state } = this.ctx;
    if (!this.wren || !state.started || state.paused) return;
    // The new figure dries in over a few seconds once the temple's shard is gone.
    if (this.wrenT >= 0 && this.wrenT < 1) {
      this.wrenT = Math.min(1, this.wrenT + dt / 6);
      this.wrenMat!.opacity = this.wrenT;
    }
    this.poll -= dt;
    if (this.poll > 0) return;
    this.poll = 0.25;
    const f = this.ctx.state.player.feet;
    const near = Math.hypot(f.x - this.origin.x, f.z - this.origin.z) < 6 && Math.abs(f.y - this.origin.y) < 3;
    if (near && !this.entered) {
      this.entered = true;
      this.ctx.events.emit('log:entry', {
        id: 'murals',
        title: 'The painted walls',
        text: 'Hands. Hundreds of hands, pressed in red and black, and the paint has not flaked like old paint should. Hunters and hounds sitting in a ring around a fire. Red sails going into a sun. A tall figure with no face at the mouth of a door. Whoever painted this was not decorating. They were warning someone, or counting.',
      });
    }
    if (near && this.wrenT >= 0.5 && !this.wrenSeen) {
      // Once the player looks at the new figure.
      this.ctx.camera.getWorldDirection(this.forward);
      this.wren.getWorldPosition(this.toWren).sub(this.ctx.camera.position).normalize();
      if (this.forward.dot(this.toWren) > 0.82) {
        this.wrenSeen = true;
        this.ctx.events.emit('toast', { text: 'The paint is still wet.', kind: 'warn' });
        this.ctx.events.emit('log:entry', {
          id: 'wren_mural',
          title: 'The new figure',
          text: 'It was not there when I came in. White, clean-edged, standing at the foot of the Door with a little circle in its hand and its other hand reaching in. It has my build and my stance. Behind it, in the spiral, the Door is reaching back. The paint is wet. Someone has been in here since I took the shard.',
        });
      }
    }
  }

  save(): { entered: boolean; wrenSeen: boolean } {
    return { entered: this.entered, wrenSeen: this.wrenSeen };
  }

  load(data: unknown): void {
    const d = (data ?? {}) as { entered?: unknown; wrenSeen?: unknown };
    this.entered = d.entered === true;
    this.wrenSeen = d.wrenSeen === true;
  }

  /** Back to a fresh run (Save calls this before every new game or load). */
  reset(): void {
    this.entered = false;
    this.wrenSeen = false;
    this.hideWren();
  }

  dispose(): void {
    this.ctx?.scene.remove(this.group);
    for (const m of this.group.children as THREE.Mesh[]) {
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
    }
    for (const t of this.textures) t.dispose();
  }
}
