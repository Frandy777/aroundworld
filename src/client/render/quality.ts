import type * as THREE from 'three';

export type QualityPreset = 'low' | 'medium' | 'high';
export type QualityTier = QualityPreset | 'custom';
export type FpsLimit = 0 | 60 | 30;
export type ResolutionScale = 0.5 | 0.75 | 1;
export type ShadowQuality = 'off' | 'low' | 'medium' | 'high';
export type EffectLevel = 'off' | 'low' | 'high';

export interface QualitySettings {
  fpsLimit: FpsLimit;
  resolution: ResolutionScale;
  shadows: ShadowQuality;
  reflection: boolean;
  occlusion: EffectLevel;
  indirect: EffectLevel;
  bloom: EffectLevel;
}

export const QUALITY_PRESET_ORDER: readonly QualityPreset[] = ['low', 'medium', 'high'];

export const QUALITY_PRESETS: Record<QualityPreset, QualitySettings> = {
  low: {
    fpsLimit: 30,
    resolution: 0.5,
    shadows: 'low',
    reflection: false,
    occlusion: 'off',
    indirect: 'off',
    bloom: 'off',
  },
  medium: {
    fpsLimit: 60,
    resolution: 1,
    shadows: 'medium',
    reflection: false,
    occlusion: 'low',
    indirect: 'low',
    bloom: 'low',
  },
  high: {
    fpsLimit: 0,
    resolution: 1,
    shadows: 'high',
    reflection: true,
    occlusion: 'high',
    indirect: 'high',
    bloom: 'high',
  },
};

export function matchQualityPreset(s: QualitySettings): QualityTier {
  for (const preset of QUALITY_PRESET_ORDER) {
    const p = QUALITY_PRESETS[preset];
    if (
      p.fpsLimit === s.fpsLimit
      && p.resolution === s.resolution
      && p.shadows === s.shadows
      && p.reflection === s.reflection
      && p.occlusion === s.occlusion
      && p.indirect === s.indirect
      && p.bloom === s.bloom
    ) return preset;
  }
  return 'custom';
}

const VALID_FPS = new Set<number>([0, 60, 30]);
const VALID_RES = new Set<number>([0.5, 0.75, 1]);
const VALID_SHADOWS = new Set<string>(['off', 'low', 'medium', 'high']);
const VALID_LEVELS = new Set<string>(['off', 'low', 'high']);

export function sanitizeQualitySettings(raw: unknown, fallback: QualitySettings = QUALITY_PRESETS.high): QualitySettings {
  if (!raw || typeof raw !== 'object') return { ...fallback };
  const r = raw as Record<string, unknown>;
  return {
    fpsLimit: typeof r.fpsLimit === 'number' && VALID_FPS.has(r.fpsLimit) ? (r.fpsLimit as FpsLimit) : fallback.fpsLimit,
    resolution: typeof r.resolution === 'number' && VALID_RES.has(r.resolution) ? (r.resolution as ResolutionScale) : fallback.resolution,
    shadows: typeof r.shadows === 'string' && VALID_SHADOWS.has(r.shadows) ? (r.shadows as ShadowQuality) : fallback.shadows,
    reflection: typeof r.reflection === 'boolean' ? r.reflection : fallback.reflection,
    occlusion: typeof r.occlusion === 'string' && VALID_LEVELS.has(r.occlusion) ? (r.occlusion as EffectLevel) : fallback.occlusion,
    indirect: typeof r.indirect === 'string' && VALID_LEVELS.has(r.indirect) ? (r.indirect as EffectLevel) : fallback.indirect,
    bloom: typeof r.bloom === 'string' && VALID_LEVELS.has(r.bloom) ? (r.bloom as EffectLevel) : fallback.bloom,
  };
}

export interface StoredQualityState {
  version: number;
  manual: boolean;
  calibrated: boolean;
  settings: QualitySettings;
  custom: QualitySettings | null;
}

const STORAGE_KEY = 'graphicsQuality';
const STORAGE_VERSION = 1;

export function readStoredQuality(): StoredQualityState | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || parsed.version !== STORAGE_VERSION) return null;
    const settings = sanitizeQualitySettings(parsed.settings);
    const custom = parsed.custom ? sanitizeQualitySettings(parsed.custom, settings) : null;
    return {
      version: STORAGE_VERSION,
      manual: parsed.manual === true,
      calibrated: parsed.calibrated === true,
      settings,
      custom,
    };
  } catch {
    return null;
  }
}

export function writeStoredQuality(state: StoredQualityState) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore private-mode or quota storage errors.
  }
}

export function parseQualityPreset(value: string | null): QualityPreset | null {
  if (value === 'low' || value === 'medium' || value === 'high') return value;
  return null;
}

const SOFTWARE_GPU_RE = /swiftshader|llvmpipe|software|basic render|mesa offscreen|lavapipe/i;
const LOW_GPU_RE = /intel.*(hd graphics [2345]\d\d\d?|gma|bay trail|cherry trail|braswell|apollo lake)|mali-4\d\d|adreno.*(3\d\d|4\d\d)|powervr/i;
const MEDIUM_GPU_RE = /intel.*(hd graphics|uhd graphics [456]\d\d|iris graphics [56]\d\d|gemini lake|jasper lake)|mali-[gt][567]\d|adreno.*(5\d\d|61\d)|radeon.*vega [368]|geforce (gt |mx\d|8\d\dm|9\d\dm)/i;

// Fast static guard before frame 1 so software or very weak GPUs do not stall on dual 4K shadow maps.
// Masked renderers (e.g. Safari "Apple GPU") stay on high and rely on silent runtime calibration below.
export function detectInitialPreset(renderer: THREE.WebGLRenderer): QualityPreset {
  const gl = renderer.getContext();
  const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
  const gpu = String(debugInfo ? gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER) ?? '');

  if (SOFTWARE_GPU_RE.test(gpu) || LOW_GPU_RE.test(gpu)) return 'low';
  if (!renderer.extensions.has('EXT_color_buffer_float')) return 'medium';
  if (renderer.capabilities.maxTextureSize < 4096) return 'medium';
  if (MEDIUM_GPU_RE.test(gpu)) return 'medium';
  if (typeof navigator.hardwareConcurrency === 'number' && navigator.hardwareConcurrency > 0 && navigator.hardwareConcurrency <= 2) {
    return 'medium';
  }
  return 'high';
}

const WARMUP_FRAMES = 30;
const RETEST_WARMUP_FRAMES = 24;
const SAMPLE_TARGET_FRAMES = 90;
const SAMPLE_MIN_FRAMES = 30;
const SAMPLE_WINDOW_MS = 2500;
const MAX_VALID_FRAME_MS = 250;
const STALL_LIMIT_FRAMES = 4;
// Step down if sustained median frame time clearly misses comfortable playability.
// 28ms (~35.7 fps) catches 60Hz+ machines struggling at High; 36ms (~27.8 fps) avoids
// false downgrades on 30Hz low-power displays while catching Medium devices that truly stall.
const HIGH_TO_MEDIUM_MS = 28;
const MEDIUM_TO_LOW_MS = 36;

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

export class QualityCalibrator {
  private warmupRemaining = WARMUP_FRAMES;
  private stalledFrames = 0;
  private samples: number[] = [];
  private windowMs = 0;
  private done = false;

  get finished() { return this.done; }

  stop() {
    this.done = true;
    this.samples.length = 0;
  }

  private stepDown(currentPreset: 'high' | 'medium') {
    this.stalledFrames = 0;
    this.samples.length = 0;
    this.windowMs = 0;
    if (currentPreset === 'high') {
      this.warmupRemaining = RETEST_WARMUP_FRAMES;
      return 'medium';
    }
    this.done = true;
    return 'low';
  }

  // Returns a stepped-down preset when needed, `'done'` once settled, or `null` while still sampling.
  record(frameIntervalMs: number, currentPreset: QualityPreset): QualityPreset | 'done' | null {
    if (this.done) return null;
    if (currentPreset === 'low') {
      this.done = true;
      return 'done';
    }
    // A persistent stall would otherwise prevent even the warmup from finishing.
    if (frameIntervalMs > MAX_VALID_FRAME_MS) {
      return ++this.stalledFrames >= STALL_LIMIT_FRAMES ? this.stepDown(currentPreset) : null;
    }
    this.stalledFrames = 0;
    if (frameIntervalMs <= 0) return null;
    if (this.warmupRemaining > 0) {
      this.warmupRemaining--;
      return null;
    }
    this.samples.push(frameIntervalMs);
    this.windowMs += frameIntervalMs;
    if (this.samples.length < SAMPLE_TARGET_FRAMES && !(this.windowMs >= SAMPLE_WINDOW_MS && this.samples.length >= SAMPLE_MIN_FRAMES)) {
      return null;
    }

    const thresholdMs = currentPreset === 'high' ? HIGH_TO_MEDIUM_MS : MEDIUM_TO_LOW_MS;
    if (median(this.samples) > thresholdMs) return this.stepDown(currentPreset);
    this.stop();
    return 'done';
  }
}
