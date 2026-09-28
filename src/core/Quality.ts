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
  return { ...QUALITY_PRESETS.high };
}

export function saveQuality(level: QualityLevel): void {
  try { localStorage.setItem(KEY, level); } catch { /* ignore */ }
}
