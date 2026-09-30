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

export interface GpuInfo {
  /** Lowercase raw renderer string; empty when the browser masks it. */
  name: string;
  /** Human-readable device name ("NVIDIA GeForce RTX 3060"), or '' when masked. */
  label: string;
  integrated: boolean;
}

let cachedGpu: GpuInfo | null = null;

/**
 * The GPU WebGL will actually use. Queried with the same powerPreference as the
 * game's renderer, because on dual-GPU laptops the answer can differ per context.
 * `name` is lowercase and empty when the browser masks it.
 */
export function gpuInfo(): GpuInfo {
  if (cachedGpu) return cachedGpu;
  let raw = '';
  try {
    const gl = document.createElement('canvas').getContext('webgl2', { powerPreference: 'high-performance' });
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    if (gl && ext) raw = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL));
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
  } catch { /* no WebGL2; the game will report it */ }
  const name = raw.toLowerCase();
  cachedGpu = { name, label: gpuLabel(raw), integrated: isIntegrated(name) };
  return cachedGpu;
}

/**
 * "ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 (0x2503) Direct3D11 vs_5_0 ps_5_0, D3D11)" →
 * "NVIDIA GeForce RTX 3060"; Mesa's "(radeonsi, rembrandt, LLVM …)" details are dropped too.
 */
function gpuLabel(raw: string): string {
  let s = raw.trim();
  const angle = /^ANGLE \((.*)\)$/.exec(s);
  if (angle) {
    const parts = angle[1].split(', ');
    s = parts.length >= 2 ? parts.slice(1, -1).join(', ') || parts[1] : parts[0];
  }
  // ANGLE on Vulkan: "Vulkan 1.3.2 (Intel(R) UHD Graphics (TGL GT2) (0x9A49))".
  const vk = /^(?:Vulkan|OpenGL(?: ES)?) [\d.]+ \((.*)\)$/.exec(s);
  if (vk) s = vk[1];
  s = s.replace(/\((R|TM)\)/gi, '');
  s = s.replace(/\s*\((0x[0-9a-f]+|[^()]*(radeonsi|llvm|mesa|drm)[^()]*)\)/gi, '')
    .replace(/^ANGLE Metal Renderer:\s*/i, '')
    .replace(/\s+(Direct3D|OpenGL|Vulkan|Metal)(\d|\b).*$/i, '')
    .replace(/\/PCIe\/SSE2$/i, '')
    .trim();
  return s;
}

/** Where to switch a browser to the dedicated GPU, for this OS. */
export function dedicatedGpuTip(): string {
  const ua = navigator.userAgent;
  if (/Linux/.test(ua) && !/Android/.test(ua)) {
    return 'Linux: fully quit the browser, then start it with <code>prime-run</code> (NVIDIA) or <code>DRI_PRIME=1</code> (AMD); '
      + 'Chromium browsers may also need <code>--use-angle=vulkan</code>. Check chrome://gpu to confirm.';
  }
  if (/Mac/.test(ua)) return 'macOS: System Settings → Battery → turn off automatic graphics switching.';
  return 'Windows: Settings → System → Display → Graphics → your browser → High performance.';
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
