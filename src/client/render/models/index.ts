import type { Group } from 'three';
import type { Tile } from '../../../shared/catalog';
import { setLoading } from '../../loading';
import type { ModelDef } from '../builder';
import { applyGlbState, getGlb, instantiateGlb, preloadGlbs, reloadGlb } from '../model-loader';
import { ACTOR_GLBS, hydrateActors } from '../actors';
import { SCENERY_GLBS, hydrateScenery } from '../scenery';
import { GLOBE_GLB, hydrateWorld } from '../world';
import { LABEL_GLBS } from '../labels';
import { CITY_GLBS, SIGN_GLB } from './city';
import { MISSILE_GLB } from './missile';
import { TERRAIN_GLBS } from './terrain';
import { prepareTileModels } from './tile-model';

export { building, flag, sign } from './city';
export { buildLotPad, buildTerrain, terrainKeyOf, updateLotPadState, updateTerrainState, type TerrainKey } from './terrain';

const defs = import.meta.glob<{ default: ModelDef }>(['./special/*.ts', './invest/*.ts', './public/*.ts'], { eager: true });
const MODELS: Record<string, ModelDef> = {};
for (const m of Object.values(defs)) MODELS[m.default.key] = m.default;

export const defOf = (t: Tile) => MODELS[t.id] ?? MODELS[t.kind];
export const modelKey = (t: Tile) => defOf(t)?.key;

export function allGlbUrls(): string[] {
  const urls: string[] = [...ACTOR_GLBS, ...SCENERY_GLBS, GLOBE_GLB, ...CITY_GLBS, ...LABEL_GLBS, ...TERRAIN_GLBS, MISSILE_GLB];
  for (const d of Object.values(MODELS)) if (d.glb) urls.push(d.glb);
  return urls;
}

let assetsPromise: Promise<void> | null = null;
let boardReadyPromise: Promise<void> = Promise.resolve();

export const preloadModels = () => (assetsPromise ??= (async () => {
  setLoading(0);
  await preloadGlbs(allGlbUrls(), (fraction) => setLoading(fraction * 0.85));
  hydrateActors();
  hydrateScenery();
  hydrateWorld();
  setLoading(0.88);
})());

export function setBoardReady(promise: Promise<void>) {
  boardReadyPromise = promise;
}

export const modelsReady = () => Promise.all([preloadModels(), boardReadyPromise]).then(() => {});

export function preparePlots() {
  // The sign's shared material precedes the per-lot tints in Three's opaque
  // sort. Its foot and the deck can quantize to the same depth.
  prepareTileModels([SIGN_GLB, ...TERRAIN_GLBS, ...CITY_GLBS]);
}

export const buildProps = (g: Group, t: Tile) => {
  const def = defOf(t);
  if (!def?.glb) return;
  const asset = getGlb(def.glb);
  if (!asset) return;
  const inst = instantiateGlb(asset, { state: { regionColor: t.color } });
  g.add(inst);
  def.augment?.(g, { fx: asset.fx });
};

export const buildLevels = (g: Group, t: Tile, lv: number, mortgaged: boolean, ownerColor?: number | null) => {
  const def = defOf(t);
  if (!def?.glb) return;
  const asset = getGlb(def.glb);
  if (!asset?.levels.length) return;
  for (let k = 1; k <= lv; k++) {
    if (asset.levels[k - 1]) {
      g.add(instantiateGlb(asset, { level: k, state: { regionColor: t.color, ownerColor, mortgaged } }));
    }
  }
};

export const modelOwner = (t: Tile, ownerColor: number | null, mortgaged: boolean, propsRoot?: Group) => {
  const def = defOf(t);
  if (def?.glb && propsRoot) {
    applyGlbState(propsRoot, { regionColor: t.color, ownerColor, mortgaged });
  }
};

let onModelChange: (keys: string[]) => void = () => {};
export function setModelHandler(handler: typeof onModelChange) {
  onModelChange = handler;
  return () => { if (onModelChange === handler) onModelChange = () => {}; };
}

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
      if (LABEL_GLBS.includes(url)) keys.push('__labels__');
      if (TERRAIN_GLBS.includes(url)) keys.push('__terrain__');
      if (keys.length) onModelChange(keys);
    });
  });
}
