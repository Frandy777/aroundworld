// Standard performance benchmark scenarios for `scripts/perf.mjs`.
// Both fixed-pose (frozen) and live-animated scenarios are represented because
// freezing time hides incremental shadow cache restores and voxel re-rasterization.

export const PROFILES = {
  quick: ['hk-day-live', 'hk-night-live', 'lv-night-live', 'overview-night', 'dusk-to-night'],
  full: [
    'hk-day-live',
    'hk-day-frozen',
    'hk-night-live',
    'lv-night-live',
    'overview-night',
    'overview-orbit',
    'dusk-to-night',
    'pan-zoom',
    'upgrade-lift',
    'hud-game',
  ],
};

const overview = { zoom: 'fit', elev: 52, az: 0, focus: false };
const dusk = { tile: 'hong-kong', lv: 2, focus: true, frozen: false, script: 'dusk-to-night' };

export const SCENARIOS = {
  'hk-day-live': {
    label: 'Hong Kong Lv2 Day (live)',
    focusArea: 'geometry, AO, reflection',
    tile: 'hong-kong',
    lv: 2,
    hour: 12,
    focus: true,
    frozen: false,
  },
  'hk-day-frozen': {
    label: 'Hong Kong Lv2 Day (frozen)',
    focusArea: 'fixed-pose baseline vs live',
    tile: 'hong-kong',
    lv: 2,
    hour: 12,
    focus: true,
    frozen: true,
  },
  'hk-night-live': {
    label: 'Hong Kong Lv2 Night (live)',
    focusArea: 'dense emitters, bloom, local volume',
    tile: 'hong-kong',
    lv: 2,
    hour: 0,
    focus: true,
    frozen: false,
  },
  'lv-night-live': {
    label: 'Las Vegas Lv2 Night (live)',
    focusArea: 'neon strips, local lights',
    tile: 'las-vegas',
    lv: 2,
    hour: 0,
    focus: true,
    frozen: false,
  },
  'overview-night': {
    ...overview,
    label: 'Board Overview Night (live)',
    focusArea: 'draw calls, CPU submit, full board',
    hour: 0,
    frozen: false,
  },
  'overview-night-frozen': {
    ...overview,
    label: 'Board Overview Night (frozen)',
    focusArea: 'fixed-pose batch throughput, full board',
    hour: 0,
    frozen: true,
  },
  'overview-orbit': {
    ...overview,
    label: 'Board Auto-Orbit Dusk',
    focusArea: 'culling, shadow tile sliding',
    hour: 18,
    rotate: true,
    frozen: false,
  },
  'dusk-to-night': {
    ...dusk,
    label: 'Dusk -> Night Transition',
    focusArea: 'shader compile, local-volume prewarm',
    // Start in daylight, before the 21° prewarm window and 18° lamp threshold.
    hour: 16,
    endHour: 19.2,
    warmup: 10,
    frames: 90,
  },
  'dusk-prewarm': {
    ...dusk,
    label: 'First Prewarm and Lamp Activation',
    focusArea: 'cold volume cache, first light uploads',
    // Ten seconds around the two thresholds at the normal 600 s/day rate.
    hour: 16.16,
    endHour: 16.56,
    frames: 600,
  },
  'dusk-prewarm-start': {
    ...dusk,
    label: 'First Prewarm Before Lamp Activation',
    focusArea: 'cold light collection and voxel rasterization',
    // Keep the same pace but stop before first light can hide the prewarm peak.
    hour: 16.16,
    endHour: 16.24,
    frames: 120,
  },
  'pan-zoom': {
    label: 'Camera Pan & Zoom Sweep',
    focusArea: 'shadow cache invalidation, LOD, HBAO',
    tile: 'hong-kong',
    lv: 2,
    hour: 0,
    focus: true,
    frozen: false,
    warmup: 15,
    frames: 90,
    script: 'pan-zoom',
  },
  'upgrade-lift': {
    label: 'Lot Upgrade & Tile Lift',
    focusArea: 'bake rebuild, static shadow batch, shore',
    tile: 'hong-kong',
    lv: 0,
    hour: 0,
    focus: true,
    frozen: false,
    warmup: 15,
    frames: 90,
    script: 'upgrade-lift',
  },
  'hud-game': {
    label: 'Live Game with HUD',
    focusArea: 'WebGL + React HUD combined cost',
    tile: 'wellington',
    hour: 0,
    focus: true,
    frozen: false,
    hudScene: 'buy',
  },
};

export const SWEEPABLE_TOGGLES = [
  'tileBatches',
  'reflection',
  'occlusion',
  'indirect',
  'localOcclusion',
  'bloom',
  'shadowCache',
];
