import { useLocale } from '../i18n';
import {
  QUALITY_PRESET_ORDER,
  matchQualityPreset,
  type EffectLevel,
  type FpsLimit,
  type ResolutionScale,
  type ShadowQuality,
} from '../render/quality';
import { graphicsQuality, savedCustomQuality, selectCustomQuality, setQualityPreset, updateQualitySetting, useCell } from '../store';

function OptSeg<T extends string | number | boolean>({ label, value, options, onChange }: {
  label: string;
  value: T;
  options: readonly (readonly [T, string])[];
  onChange(value: T): void;
}) {
  return (
    <div className="row opt gfx-opt">
      <span>{label}</span>
      <div className="seg sm" role="group" aria-label={label}>
        {options.map(([opt, text]) => (
          <button key={String(opt)} className={value === opt ? 'on' : ''} aria-pressed={value === opt} onClick={() => onChange(opt)}>
            {text}
          </button>
        ))}
      </div>
    </div>
  );
}

const FPS_OPTIONS: readonly FpsLimit[] = [30, 60, 0];
const RES_OPTIONS: readonly ResolutionScale[] = [0.5, 0.75, 1];
const SHADOW_OPTIONS: readonly ShadowQuality[] = ['off', 'low', 'medium', 'high'];
const EFFECT_OPTIONS: readonly EffectLevel[] = ['off', 'low', 'high'];

export function GraphicsSettings() {
  const { ui: copy } = useLocale();
  const q = useCell(graphicsQuality);
  const hasCustom = useCell(savedCustomQuality) !== null;
  const tier = matchQualityPreset(q);

  return (
    <div className="gfx-settings">
      <div className="field">
        <label>{copy.graphicsQuality}</label>
        <div className="seg" role="group" aria-label={copy.graphicsQuality}>
          {QUALITY_PRESET_ORDER.map((preset) => (
            <button key={preset} className={tier === preset ? 'on' : ''} aria-pressed={tier === preset} onClick={() => setQualityPreset(preset)}>
              {copy.qualityTiers[preset]}
            </button>
          ))}
          <button
            className={tier === 'custom' ? 'on' : ''}
            aria-pressed={tier === 'custom'}
            disabled={tier !== 'custom' && !hasCustom}
            onClick={selectCustomQuality}
          >
            {copy.qualityTiers.custom}
          </button>
        </div>
      </div>
      <div className="rows gfx-rows">
        <OptSeg
          label={copy.fpsLimit}
          value={q.fpsLimit}
          options={FPS_OPTIONS.map((v) => [v, v === 0 ? copy.fpsUnlimited : String(v)] as const)}
          onChange={(v) => updateQualitySetting('fpsLimit', v)}
        />
        <OptSeg
          label={copy.resolution}
          value={q.resolution}
          options={RES_OPTIONS.map((v) => [v, `${Math.round(v * 100)}%`] as const)}
          onChange={(v) => updateQualitySetting('resolution', v)}
        />
        <OptSeg
          label={copy.shadows}
          value={q.shadows}
          options={SHADOW_OPTIONS.map((v) => [v, copy.qualityLevels[v]] as const)}
          onChange={(v) => updateQualitySetting('shadows', v)}
        />
        <OptSeg
          label={copy.waterReflection}
          value={q.reflection}
          options={[[false, copy.optionOff], [true, copy.optionOn]] as const}
          onChange={(v) => updateQualitySetting('reflection', v)}
        />
        <OptSeg
          label={copy.ambientOcclusion}
          value={q.occlusion}
          options={EFFECT_OPTIONS.map((v) => [v, copy.qualityLevels[v]] as const)}
          onChange={(v) => updateQualitySetting('occlusion', v)}
        />
        <OptSeg
          label={copy.nightLighting}
          value={q.indirect}
          options={EFFECT_OPTIONS.map((v) => [v, copy.qualityLevels[v]] as const)}
          onChange={(v) => updateQualitySetting('indirect', v)}
        />
        <OptSeg
          label={copy.bloom}
          value={q.bloom}
          options={EFFECT_OPTIONS.map((v) => [v, copy.qualityLevels[v]] as const)}
          onChange={(v) => updateQualitySetting('bloom', v)}
        />
      </div>
    </div>
  );
}
