import * as THREE from 'three';
import { mulberry32 } from '../../utils/noise';

/**
 * Procedural leaf atlas (1024², four 512² cells), drawn once with Canvas2D.
 * Leaves are painted in light greys; the hue comes from vertex and instance
 * colours so one texture serves every species and tint.
 *
 * UV convention: u = x / size, v = y / size (row 0 at v = 0). For the
 * frond-type cells the stem base is at the cell's top edge (v0) and the tip
 * at the bottom (v1), with the midrib at the horizontal centre.
 */
export type AtlasCell = 'palm' | 'broadleaf' | 'fern' | 'bush';
const SIZE = 1024;
const HALF = SIZE / 2;
const CELLS: Record<AtlasCell, [number, number]> = {
  palm: [0, 0], broadleaf: [1, 0], fern: [0, 1], bush: [1, 1],
};

/** [u0, v0, u1, v1] of a cell, inset by a texel margin. */
export function atlasRect(cell: AtlasCell): [number, number, number, number] {
  const [cx, cy] = CELLS[cell];
  const m = 3 / SIZE;
  return [cx * 0.5 + m, cy * 0.5 + m, cx * 0.5 + 0.5 - m, cy * 0.5 + 0.5 - m];
}

let cached: THREE.DataTexture | null = null;

function grey(v: number, a = 1): string {
  const c = Math.round(Math.max(0, Math.min(255, v)));
  return `rgba(${c},${c},${Math.round(c * 0.96)},${a})`;
}

function drawPalm(g: CanvasRenderingContext2D, rand: () => number): void {
  // Pinnate palm frond: long narrow leaflets angled toward the tip, gaps between them.
  const cx = HALF / 2;
  const len = HALF - 8;
  for (let side = -1; side <= 1; side += 2) {
    for (let t = 0.04; t < 0.985; t += 0.017 + rand() * 0.006) {
      const y = 4 + t * len;
      const reach = (HALF / 2 - 6) * Math.pow(Math.sin(Math.PI * Math.min(1, t * 1.05)), 0.55) * (0.85 + rand() * 0.15);
      if (reach < 6) continue;
      const ang = 0.5 + t * 0.35 + (rand() - 0.5) * 0.12; // angle from horizontal, toward the tip (down in canvas)
      const ex = cx + side * reach * Math.cos(ang);
      const ey = y + reach * Math.sin(ang) * 0.9;
      const w = 3.2 + rand() * 1.6;
      const shade = 205 + rand() * 45;
      g.fillStyle = grey(shade);
      g.beginPath();
      g.moveTo(cx, y - w * 0.6);
      g.quadraticCurveTo((cx + ex) / 2 + side * 2, (y + ey) / 2 - w * 1.2, ex, ey);
      g.quadraticCurveTo((cx + ex) / 2, (y + ey) / 2 + w * 1.4, cx, y + w * 0.9);
      g.closePath();
      g.fill();
      // leaflet midvein
      g.strokeStyle = grey(shade + 18, 0.8);
      g.lineWidth = 0.8;
      g.beginPath();
      g.moveTo(cx, y);
      g.lineTo(ex, ey);
      g.stroke();
    }
  }
  // rachis
  g.strokeStyle = grey(235);
  g.lineCap = 'round';
  for (let i = 0; i < 20; i++) {
    const t0 = i / 20, t1 = (i + 1) / 20;
    g.lineWidth = 9 * (1 - t0) + 2;
    g.beginPath();
    g.moveTo(cx, 2 + t0 * len);
    g.lineTo(cx, 2 + t1 * len);
    g.stroke();
  }
}

function leafShape(g: CanvasRenderingContext2D, x: number, y: number, ang: number, len: number, wid: number, shade: number, veins: boolean): void {
  g.save();
  g.translate(x, y);
  g.rotate(ang);
  g.fillStyle = grey(shade);
  g.beginPath();
  g.moveTo(0, 0);
  g.bezierCurveTo(wid * 0.9, len * 0.15, wid * 1.05, len * 0.6, 0, len);
  g.bezierCurveTo(-wid * 1.05, len * 0.6, -wid * 0.9, len * 0.15, 0, 0);
  g.fill();
  if (veins) {
    g.strokeStyle = grey(shade + 25, 0.9);
    g.lineWidth = Math.max(1, wid * 0.08);
    g.beginPath();
    g.moveTo(0, 0);
    g.lineTo(0, len * 0.97);
    g.stroke();
    g.lineWidth = Math.max(0.6, wid * 0.035);
    g.strokeStyle = grey(shade - 22, 0.7);
    for (let k = 1; k < 7; k++) {
      const t = k / 7.5;
      const ww = wid * Math.sin(Math.PI * Math.min(1, t * 1.1)) * 0.85;
      g.beginPath();
      g.moveTo(0, len * t);
      g.quadraticCurveTo(ww * 0.5, len * (t + 0.03), ww, len * (t + 0.09));
      g.moveTo(0, len * t);
      g.quadraticCurveTo(-ww * 0.5, len * (t + 0.03), -ww, len * (t + 0.09));
      g.stroke();
    }
  }
  g.restore();
}

function drawBroadleaf(g: CanvasRenderingContext2D, rand: () => number): void {
  // A spray of large glossy tropical leaves, filling the cell like a canopy clump.
  const n = 16;
  for (let i = 0; i < n; i++) {
    const a = rand() * Math.PI * 2;
    const r = Math.sqrt(rand()) * HALF * 0.26;
    const x = HALF / 2 + Math.cos(a) * r;
    const y = HALF / 2 + Math.sin(a) * r;
    const len = HALF * (0.26 + rand() * 0.12);
    leafShape(g, x, y, a - Math.PI / 2 + (rand() - 0.5) * 0.8, len, len * (0.3 + rand() * 0.08), 190 + rand() * 55, true);
  }
}

function drawFern(g: CanvasRenderingContext2D, rand: () => number): void {
  const cx = HALF / 2;
  const len = HALF - 10;
  for (let side = -1; side <= 1; side += 2) {
    for (let t = 0.05; t < 0.97; t += 0.034) {
      const y = 6 + t * len;
      const reach = (HALF / 2 - 20) * Math.pow(Math.sin(Math.PI * Math.min(1, 0.15 + t * 0.95)), 0.8);
      if (reach < 5) continue;
      const ang = 0.25 + t * 0.3;
      // each pinna is a row of rounded lobes
      const lobes = Math.max(2, Math.round(reach / 11));
      for (let k = 0; k < lobes; k++) {
        const s = (k + 0.5) / lobes;
        const px = cx + side * (6 + s * reach) * Math.cos(ang);
        const py = y + s * reach * Math.sin(ang);
        const r = (1 - s * 0.55) * 7.5;
        g.fillStyle = grey(200 + rand() * 45);
        g.beginPath();
        g.ellipse(px, py, r * 1.1, r * 0.8, ang * side, 0, Math.PI * 2);
        g.fill();
      }
      g.strokeStyle = grey(225);
      g.lineWidth = 2;
      g.beginPath();
      g.moveTo(cx, y);
      g.lineTo(cx + side * (reach + 6) * Math.cos(ang), y + reach * Math.sin(ang));
      g.stroke();
    }
  }
  g.strokeStyle = grey(230);
  g.lineWidth = 5;
  g.beginPath();
  g.moveTo(cx, 2);
  g.lineTo(cx, len);
  g.stroke();
}

function drawBush(g: CanvasRenderingContext2D, rand: () => number): void {
  // Dense round clump of small leaves with a ragged outline.
  for (let i = 0; i < 420; i++) {
    const a = rand() * Math.PI * 2;
    const r = Math.pow(rand(), 0.6) * HALF * 0.44;
    const x = HALF / 2 + Math.cos(a) * r;
    const y = HALF / 2 + Math.sin(a) * r;
    const len = 26 + rand() * 20;
    leafShape(g, x, y, rand() * Math.PI * 2, len, len * 0.42, 175 + rand() * 75, rand() < 0.4);
  }
}

export function leafAtlas(): THREE.DataTexture {
  if (cached) return cached;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SIZE;
  const g = canvas.getContext('2d', { willReadFrequently: true })!;
  const rand = mulberry32(0x1eaf);
  const draw: Record<AtlasCell, (g: CanvasRenderingContext2D, r: () => number) => void> = {
    palm: drawPalm, broadleaf: drawBroadleaf, fern: drawFern, bush: drawBush,
  };
  for (const [cell, [cx, cy]] of Object.entries(CELLS) as Array<[AtlasCell, [number, number]]>) {
    g.save();
    g.translate(cx * HALF, cy * HALF);
    g.beginPath();
    g.rect(0, 0, HALF, HALF);
    g.clip();
    draw[cell](g, rand);
    g.restore();
  }
  const img = g.getImageData(0, 0, SIZE, SIZE);
  const d = img.data;
  // Transparent texels take a neutral leaf grey so mip filtering doesn't darken edges.
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 8) { d[i] = 200; d[i + 1] = 200; d[i + 2] = 192; d[i + 3] = 0; }
  }
  const tex = new THREE.DataTexture(new Uint8Array(d.buffer), SIZE, SIZE, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  cached = tex;
  return tex;
}
