import type { Group } from 'three';
import type { Tile } from '../../../shared/data';
import { drawProps, PK, type ModelDef } from '../builder';
import { applyGlbState, getGlb, instantiateGlb, preloadGlbs, reloadGlb } from '../model-loader';
import { ACTOR_GLBS, hydrateActors } from '../actors';
import { SCENERY_GLBS, hydrateScenery } from '../scenery';
import { GLOBE_GLB, hydrateWorld } from '../world';
import { CITY_GLBS, level } from './city';
import { MISSILE_GLB } from './missile';

export { building, flag, sign } from './city';

const defs = import.meta.glob<{ default: ModelDef }>(['./special/*.ts', './invest/*.ts', './public/*.ts'], { eager: true });
const MODELS: Record<string, ModelDef> = {};
for (const m of Object.values(defs)) MODELS[m.default.key] = m.default;

export const defOf = (t: Tile) => MODELS[t.name] ?? MODELS[t.kind];
export const modelKey = (t: Tile) => defOf(t)?.key;

export function allGlbUrls(): string[] {
  const urls: string[] = [...ACTOR_GLBS, ...SCENERY_GLBS, GLOBE_GLB, ...CITY_GLBS, MISSILE_GLB];
  for (const d of Object.values(MODELS)) if (d.glb) urls.push(d.glb);
  return urls;
}

let readyPromise: Promise<void> | null = null;
export const preloadModels = () => (readyPromise ??= preloadGlbs(allGlbUrls()).then(() => {
  hydrateActors();
  hydrateScenery();
  hydrateWorld();
}));
export const modelsReady = () => preloadModels();

export const buildProps = (g: Group, t: Tile) => {
  const def = defOf(t);
  if (def?.glb) {
    const asset = getGlb(def.glb);
    if (asset) {
      const inst = instantiateGlb(asset);
      g.add(inst);
      def.augment?.(g, { fx: asset.fx });
    }
    return;
  }
  drawProps(g, def?.props ?? [], def?.scale ?? PK);
};

export const buildLevels = (g: Group, t: Tile, lv: number, m: boolean, ownerColor?: number | null) => {
  const def = defOf(t);
  if (def?.glb) {
    const asset = getGlb(def.glb);
    if (asset?.levels.length) {
      for (let k = 1; k <= lv; k++) {
        if (asset.levels[k - 1]) g.add(instantiateGlb(asset, { level: k, state: { mortgaged: m, ownerColor: m ? null : ownerColor } }));
      }
      return;
    }
  }
  if (def?.levels) drawProps(g, def.levels.slice(0, lv).flat(), def.scale ?? PK);
  else level(g, lv, m);
};

export const modelOwner = (t: Tile, color: number | null, propsRoot?: Group) => {
  const def = defOf(t);
  def?.owner?.(color);
  if (def?.glb && propsRoot) applyGlbState(propsRoot, { ownerColor: color });
};

let onModelChange: (keys: string[]) => void = () => {};
export const setModelHandler = (f: typeof onModelChange) => (onModelChange = f);

if (import.meta.hot) {
  import.meta.hot.accept(Object.keys(defs), (mods) => {
    const keys: string[] = [];
    const glbs: string[] = [];
    mods?.forEach((m) => {
      const d = (m as { default?: ModelDef } | undefined)?.default;
      if (d) {
        MODELS[d.key] = d;
        keys.push(d.key);
        if (d.glb) glbs.push(d.glb);
      }
    });
    if (glbs.length) {
      void preloadGlbs(glbs).then(() => onModelChange(keys));
    } else if (keys.length) {
      onModelChange(keys);
    }
  });

  import.meta.hot.on('aw:model-reload', ({ url }: { url: string }) => {
    void reloadGlb(url).then(() => {
      if (ACTOR_GLBS.includes(url)) { hydrateActors(); return; }
      if (SCENERY_GLBS.includes(url)) { hydrateScenery(); return; }
      if (url === GLOBE_GLB) { hydrateWorld(); return; }
      const keys = Object.values(MODELS).filter((d) => d.glb === url).map((d) => d.key);
      if (CITY_GLBS.includes(url)) keys.push('__city__');
      if (keys.length) onModelChange(keys);
    });
  });
}
