// Single source of truth for physical material IDs, cel-shading ramps, PBR export parameters,
// texel-density policy, and the glTF `extras.awMaterial` schema shared by the compiler and client.

export const TEXEL_DENSITY = 16;
export const TEXEL_DENSITY_BOUNDS = {
  target: TEXEL_DENSITY,
  min: TEXEL_DENSITY / 2,
  max: TEXEL_DENSITY * 2,
  maxStretchRatio: 1.35,
} as const;

export const RAMPS = {
  // Architectural matte surfaces: crisp 5-step blocks with clean light/shadow separation.
  plaster: [76, 114, 156, 204, 255],
  concrete: [64, 102, 146, 198, 255],
  stone: [66, 94, 126, 162, 206, 255],
  marble: [76, 114, 158, 206, 255],
  brick: [68, 104, 148, 198, 255],
  asphalt: [58, 96, 148, 220],
  // Organic and soft materials: warmer or lifted shadow bands so canopies and cloth stay vivid.
  wood: [76, 114, 156, 204, 255],
  foliage: [96, 142, 194, 255],
  fabric: [82, 120, 162, 206, 255],
  // Coated, metallic, and refractive materials: stronger contrast bands paired with stepped specular/Fresnel.
  paint: [68, 96, 130, 168, 212, 255],
  steel: [48, 96, 170, 255],
  chrome: [54, 114, 190, 255],
  gold: [56, 114, 188, 255],
  copper: [62, 106, 158, 212, 255],
  glass: [54, 106, 176, 255],
  water: [76, 126, 188, 255],
  lamp: [92, 168, 255],
} as const;

export type RampId = keyof typeof RAMPS;

export interface SpecularSpec {
  intensity: number;
  power: number;
  steps: number;
}

export interface FresnelSpec {
  intensity: number;
  power: number;
  skyTint: number;
}

export interface MaterialSpec {
  id: MaterialId;
  metallic: number;
  roughness: number;
  doubleSided: boolean;
  ramp: RampId;
  shadowTint: readonly [number, number, number];
  highlightTint: readonly [number, number, number];
  specular: SpecularSpec;
  fresnel: FresnelSpec;
  diffuseWrap: number;
  ambientScale: number;
}

export const MATERIAL_IDS = [
  'plaster',
  'concrete',
  'stone',
  'marble',
  'brick',
  'asphalt',
  'wood',
  'foliage',
  'fabric',
  'paint',
  'steel',
  'chrome',
  'gold',
  'copper',
  'glass',
  'water',
  'lamp',
] as const;

export type MaterialId = (typeof MATERIAL_IDS)[number];

const NONE_SPEC: SpecularSpec = { intensity: 0, power: 16, steps: 2 };
const NONE_FRESNEL: FresnelSpec = { intensity: 0, power: 3, skyTint: 0 };

export const MATERIALS: Record<MaterialId, MaterialSpec> = {
  plaster: {
    id: 'plaster',
    metallic: 0,
    roughness: 0.88,
    doubleSided: false,
    ramp: 'plaster',
    shadowTint: [0.90, 0.93, 1.04],
    highlightTint: [1.03, 1.01, 0.98],
    specular: NONE_SPEC,
    fresnel: NONE_FRESNEL,
    diffuseWrap: 0.08,
    ambientScale: 1.0,
  },
  concrete: {
    id: 'concrete',
    metallic: 0,
    roughness: 0.92,
    doubleSided: false,
    ramp: 'concrete',
    shadowTint: [0.86, 0.91, 1.06],
    highlightTint: [1.01, 1.01, 1.0],
    specular: NONE_SPEC,
    fresnel: NONE_FRESNEL,
    diffuseWrap: 0,
    ambientScale: 0.96,
  },
  stone: {
    id: 'stone',
    metallic: 0,
    roughness: 0.82,
    doubleSided: false,
    ramp: 'stone',
    shadowTint: [0.87, 0.91, 1.06],
    highlightTint: [1.03, 1.02, 0.99],
    specular: { intensity: 0.08, power: 18, steps: 2 },
    fresnel: NONE_FRESNEL,
    diffuseWrap: 0,
    ambientScale: 0.98,
  },
  marble: {
    id: 'marble',
    metallic: 0,
    roughness: 0.22,
    doubleSided: false,
    ramp: 'marble',
    shadowTint: [0.88, 0.92, 1.06],
    highlightTint: [1.05, 1.04, 1.02],
    specular: { intensity: 0.56, power: 58, steps: 2 },
    fresnel: { intensity: 0.28, power: 2.8, skyTint: 0.72 },
    diffuseWrap: 0.06,
    ambientScale: 1.02,
  },
  brick: {
    id: 'brick',
    metallic: 0,
    roughness: 0.86,
    doubleSided: false,
    ramp: 'brick',
    shadowTint: [1.03, 0.91, 0.88],
    highlightTint: [1.04, 1.0, 0.95],
    specular: { intensity: 0.06, power: 16, steps: 2 },
    fresnel: NONE_FRESNEL,
    diffuseWrap: 0.04,
    ambientScale: 0.98,
  },
  asphalt: {
    id: 'asphalt',
    metallic: 0,
    roughness: 0.96,
    doubleSided: false,
    ramp: 'asphalt',
    shadowTint: [0.85, 0.89, 1.05],
    highlightTint: [1.0, 1.0, 1.0],
    specular: NONE_SPEC,
    fresnel: NONE_FRESNEL,
    diffuseWrap: 0,
    ambientScale: 0.92,
  },
  wood: {
    id: 'wood',
    metallic: 0,
    roughness: 0.76,
    doubleSided: false,
    ramp: 'wood',
    shadowTint: [1.05, 0.92, 0.84],
    highlightTint: [1.04, 1.01, 0.94],
    specular: { intensity: 0.14, power: 20, steps: 2 },
    fresnel: NONE_FRESNEL,
    diffuseWrap: 0.06,
    ambientScale: 1.0,
  },
  foliage: {
    id: 'foliage',
    metallic: 0,
    roughness: 0.84,
    doubleSided: false,
    ramp: 'foliage',
    shadowTint: [0.82, 0.98, 0.94],
    highlightTint: [1.07, 1.04, 0.88],
    specular: NONE_SPEC,
    fresnel: { intensity: 0.08, power: 3.2, skyTint: 0.4 },
    diffuseWrap: 0.34,
    ambientScale: 1.08,
  },
  fabric: {
    id: 'fabric',
    metallic: 0,
    roughness: 0.9,
    doubleSided: true,
    ramp: 'fabric',
    shadowTint: [0.91, 0.92, 1.04],
    highlightTint: [1.03, 1.02, 0.99],
    specular: NONE_SPEC,
    fresnel: { intensity: 0.15, power: 2.8, skyTint: 0.35 },
    diffuseWrap: 0.14,
    ambientScale: 1.02,
  },
  paint: {
    id: 'paint',
    metallic: 0.06,
    roughness: 0.4,
    doubleSided: false,
    ramp: 'paint',
    shadowTint: [0.89, 0.92, 1.05],
    highlightTint: [1.03, 1.02, 1.0],
    specular: { intensity: 0.28, power: 34, steps: 2 },
    fresnel: { intensity: 0.12, power: 3.4, skyTint: 0.6 },
    diffuseWrap: 0,
    ambientScale: 0.98,
  },
  steel: {
    id: 'steel',
    metallic: 0.85,
    roughness: 0.34,
    doubleSided: false,
    ramp: 'steel',
    shadowTint: [0.80, 0.88, 1.10],
    highlightTint: [1.04, 1.05, 1.08],
    specular: { intensity: 0.72, power: 44, steps: 3 },
    fresnel: { intensity: 0.32, power: 2.6, skyTint: 0.82 },
    diffuseWrap: 0,
    ambientScale: 0.86,
  },
  chrome: {
    id: 'chrome',
    metallic: 0.94,
    roughness: 0.16,
    doubleSided: false,
    ramp: 'chrome',
    shadowTint: [0.78, 0.87, 1.12],
    highlightTint: [1.06, 1.08, 1.12],
    specular: { intensity: 0.88, power: 68, steps: 3 },
    fresnel: { intensity: 0.46, power: 2.2, skyTint: 0.88 },
    diffuseWrap: 0,
    ambientScale: 0.90,
  },
  gold: {
    id: 'gold',
    metallic: 0.92,
    roughness: 0.24,
    doubleSided: false,
    ramp: 'gold',
    shadowTint: [1.10, 0.86, 0.70],
    highlightTint: [1.08, 1.03, 0.90],
    specular: { intensity: 0.88, power: 54, steps: 3 },
    fresnel: { intensity: 0.38, power: 2.4, skyTint: 0.45 },
    diffuseWrap: 0,
    ambientScale: 0.90,
  },
  copper: {
    id: 'copper',
    metallic: 0.72,
    roughness: 0.42,
    doubleSided: false,
    ramp: 'copper',
    shadowTint: [0.80, 0.95, 1.06],
    highlightTint: [1.02, 1.05, 1.02],
    specular: { intensity: 0.50, power: 36, steps: 3 },
    fresnel: { intensity: 0.26, power: 2.8, skyTint: 0.7 },
    diffuseWrap: 0,
    ambientScale: 0.92,
  },
  glass: {
    id: 'glass',
    metallic: 0.16,
    roughness: 0.1,
    doubleSided: false,
    ramp: 'glass',
    shadowTint: [0.78, 0.88, 1.12],
    highlightTint: [1.04, 1.06, 1.10],
    specular: { intensity: 0.82, power: 72, steps: 2 },
    fresnel: { intensity: 0.50, power: 2.4, skyTint: 0.92 },
    diffuseWrap: 0,
    ambientScale: 0.84,
  },
  water: {
    id: 'water',
    metallic: 0.05,
    roughness: 0.08,
    doubleSided: false,
    ramp: 'water',
    shadowTint: [0.82, 0.91, 1.10],
    highlightTint: [1.04, 1.06, 1.08],
    specular: { intensity: 0.70, power: 64, steps: 2 },
    fresnel: { intensity: 0.44, power: 2.2, skyTint: 0.90 },
    diffuseWrap: 0,
    ambientScale: 0.94,
  },
  lamp: {
    id: 'lamp',
    metallic: 0,
    roughness: 0.2,
    doubleSided: false,
    ramp: 'lamp',
    shadowTint: [0.95, 0.95, 1.0],
    highlightTint: [1.04, 1.04, 1.02],
    specular: { intensity: 0.22, power: 32, steps: 2 },
    fresnel: NONE_FRESNEL,
    diffuseWrap: 0.1,
    ambientScale: 1.0,
  },
};

export type TintChannel = 'region' | 'owner' | 'player' | 'accent';
export type TintTone = 'main' | 'dark' | 'light' | 'wall' | 'roof' | 'beacon' | 'slab' | 'ground' | 'pad';
export type EmissionMode = 'night' | 'always';
export type EmissionGate = 'owner';
export type AlphaMode = 'opaque' | 'mask' | 'blend';

export interface TintSpec {
  channel: TintChannel;
  tone?: TintTone;
}

export interface EmissionSpec {
  mode: EmissionMode;
  gate?: EmissionGate;
  strength?: number;
  floor?: number;
}

// Structured metadata stored in glTF `material.extras.awMaterial` and used directly at runtime.
export interface AwMaterialMeta {
  version: 1;
  id: MaterialId;
  tint?: TintSpec;
  emission?: EmissionSpec;
  flat?: number;
  backlit?: number;
  sharedTexture?: string;
}

const MATERIAL_ID_SET = new Set<string>(MATERIAL_IDS);
const TINT_CHANNEL_SET = new Set<string>(['region', 'owner', 'player', 'accent']);
const TINT_TONE_SET = new Set<string>(['main', 'dark', 'light', 'wall', 'roof', 'beacon', 'slab', 'ground', 'pad']);
const EMISSION_MODE_SET = new Set<string>(['night', 'always']);

export const isMaterialId = (value: unknown): value is MaterialId =>
  typeof value === 'string' && MATERIAL_ID_SET.has(value);

export function parseAwMaterialMeta(raw: unknown, label = 'material'): AwMaterialMeta {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`Missing structured awMaterial metadata on "${label}"`);
  }
  const obj = raw as Record<string, unknown>;
  if (!isMaterialId(obj.id)) {
    throw new Error(`Invalid awMaterial.id "${String(obj.id)}" on "${label}"`);
  }
  const meta: AwMaterialMeta = { version: 1, id: obj.id };
  if (obj.tint !== undefined) {
    if (!obj.tint || typeof obj.tint !== 'object') throw new Error(`Invalid awMaterial.tint on "${label}"`);
    const t = obj.tint as Record<string, unknown>;
    if (typeof t.channel !== 'string' || !TINT_CHANNEL_SET.has(t.channel)) {
      throw new Error(`Invalid awMaterial.tint.channel "${String(t.channel)}" on "${label}"`);
    }
    const tint: TintSpec = { channel: t.channel as TintChannel };
    if (t.tone !== undefined) {
      if (typeof t.tone !== 'string' || !TINT_TONE_SET.has(t.tone)) {
        throw new Error(`Invalid awMaterial.tint.tone "${String(t.tone)}" on "${label}"`);
      }
      tint.tone = t.tone as TintTone;
    }
    meta.tint = tint;
  }
  if (obj.emission !== undefined) {
    if (!obj.emission || typeof obj.emission !== 'object') throw new Error(`Invalid awMaterial.emission on "${label}"`);
    const e = obj.emission as Record<string, unknown>;
    if (typeof e.mode !== 'string' || !EMISSION_MODE_SET.has(e.mode)) {
      throw new Error(`Invalid awMaterial.emission.mode "${String(e.mode)}" on "${label}"`);
    }
    const emission: EmissionSpec = { mode: e.mode as EmissionMode };
    if (e.gate !== undefined) {
      if (e.gate !== 'owner') throw new Error(`Invalid awMaterial.emission.gate "${String(e.gate)}" on "${label}"`);
      emission.gate = 'owner';
    }
    if (typeof e.strength === 'number' && Number.isFinite(e.strength) && e.strength > 0) {
      emission.strength = e.strength;
    }
    if (typeof e.floor === 'number' && Number.isFinite(e.floor) && e.floor >= 0) {
      emission.floor = e.floor;
    }
    meta.emission = emission;
  }
  if (typeof obj.flat === 'number' && Number.isFinite(obj.flat) && obj.flat >= 0) {
    meta.flat = obj.flat;
  }
  if (typeof obj.backlit === 'number' && Number.isFinite(obj.backlit) && obj.backlit >= 0) {
    meta.backlit = obj.backlit;
  }
  if (typeof obj.sharedTexture === 'string' && obj.sharedTexture.length > 0) {
    meta.sharedTexture = obj.sharedTexture;
  }
  return meta;
}
