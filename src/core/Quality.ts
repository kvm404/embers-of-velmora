export type QualityLevel = 'low' | 'medium' | 'high' | 'ultra';

export interface QualitySettings {
  level: QualityLevel;
  pixelRatio: number;
  shadowMapSize: number;
  shadowDistance: number;
  grassDensity: number; // 0..1
  treeDrawDistance: number;
  ao: boolean;
  bloom: boolean;
  waterReflections: boolean;
  antialias: boolean;
}

export const QUALITY_PRESETS: Record<QualityLevel, QualitySettings> = {
  low: {
    level: 'low', pixelRatio: 0.75, shadowMapSize: 1024, shadowDistance: 60,
    grassDensity: 0.25, treeDrawDistance: 250, ao: false, bloom: false,
    waterReflections: false, antialias: false,
  },
  medium: {
    level: 'medium', pixelRatio: 1, shadowMapSize: 2048, shadowDistance: 90,
    grassDensity: 0.5, treeDrawDistance: 400, ao: false, bloom: true,
    waterReflections: false, antialias: true,
  },
  high: {
    level: 'high', pixelRatio: 1, shadowMapSize: 2048, shadowDistance: 120,
    grassDensity: 0.8, treeDrawDistance: 600, ao: true, bloom: true,
    waterReflections: true, antialias: true,
  },
  ultra: {
    level: 'ultra', pixelRatio: Math.min(window.devicePixelRatio, 2), shadowMapSize: 4096,
    shadowDistance: 160, grassDensity: 1, treeDrawDistance: 900, ao: true, bloom: true,
    waterReflections: true, antialias: true,
  },
};

const KEY = 'tidebound.quality';

export function loadQuality(): QualitySettings {
  try {
    const stored = localStorage.getItem(KEY) as QualityLevel | null;
    if (stored && stored in QUALITY_PRESETS) return { ...QUALITY_PRESETS[stored] };
  } catch { /* storage unavailable */ }
  return { ...QUALITY_PRESETS[detectDefaultLevel()] };
}

/**
 * First-run preset from the GPU name. Integrated GPUs get Low, known discrete
 * GPUs get High, and anything unknown or masked (Brave, Firefox RFP) gets Medium.
 * Adaptive resolution (fx/AdaptiveResolution) fine-tunes from there.
 */
function detectDefaultLevel(): QualityLevel {
  const { name } = gpuInfo();
  if (/swiftshader|llvmpipe|software/.test(name)) return 'low';
  if (/nvidia|geforce|rtx|radeon rx|radeon pro|apple m[2-9]|apple m1 (pro|max|ultra)/.test(name)) return 'high';
  if (isIntegrated(name)) return 'low';
  return 'medium';
}

let cachedGpu: { name: string; integrated: boolean } | null = null;

/**
 * The GPU WebGL will actually use. Queried with the same powerPreference as the
 * game's renderer, because on dual-GPU laptops the answer can differ per context.
 * `name` is lowercase and empty when the browser masks it.
 */
export function gpuInfo(): { name: string; integrated: boolean } {
  if (cachedGpu) return cachedGpu;
  let name = '';
  try {
    const gl = document.createElement('canvas').getContext('webgl2', { powerPreference: 'high-performance' });
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    if (gl && ext) name = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)).toLowerCase();
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
  } catch { /* no WebGL2; the game will report it */ }
  cachedGpu = { name, integrated: isIntegrated(name) };
  return cachedGpu;
}

function isIntegrated(name: string): boolean {
  return /intel|uhd|iris|mali|adreno|powervr|vega|radeon\(tm\) graphics|apple/.test(name)
    && !/arc a\d|nvidia|geforce|radeon rx/.test(name);
}

/** One step cheaper than `level`, or null when already at the bottom. */
export function lowerLevel(level: QualityLevel): QualityLevel | null {
  const order: QualityLevel[] = ['ultra', 'high', 'medium', 'low'];
  return order[order.indexOf(level) + 1] ?? null;
}

export function saveQuality(level: QualityLevel): void {
  try { localStorage.setItem(KEY, level); } catch { /* ignore */ }
}
