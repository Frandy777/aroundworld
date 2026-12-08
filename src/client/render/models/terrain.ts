import type * as THREE from 'three';
import type { PublicTileKind, Tile } from '../../../shared/data';
import { applyGlbState, getGlb, instantiateGlb } from '../model-loader';
import type { SurfaceTintState } from '../tinting';

const PUBLIC_TERRAIN: Record<PublicTileKind, string> = {
  start: '/models/terrain/public-start.glb',
  bank: '/models/terrain/public-finance.glb',
  'stock-exchange': '/models/terrain/public-finance.glb',
  'tax-bureau': '/models/terrain/public-tax-bureau.glb',
  'news-agency': '/models/terrain/public-news-agency.glb',
  casino: '/models/terrain/public-nightlife.glb',
  nightclub: '/models/terrain/public-nightlife.glb',
  jail: '/models/terrain/public-jail.glb',
  'go-to-jail': '/models/terrain/public-jail.glb',
  'area-51': '/models/terrain/public-area-51.glb',
};

const CITY_TERRAIN = '/models/terrain/city.glb';
const SPECIAL_CITY_TERRAIN = '/models/terrain/special-city.glb';
const INVESTMENT_TERRAIN = '/models/terrain/investment.glb';
export const LOT_PAD_GLB = '/models/terrain/lot-pad.glb';

export const TERRAIN_GLBS = [
  CITY_TERRAIN,
  SPECIAL_CITY_TERRAIN,
  INVESTMENT_TERRAIN,
  ...Object.values(PUBLIC_TERRAIN),
  LOT_PAD_GLB,
];

export type TerrainKey = 'city' | 'special-city' | 'investment' | PublicTileKind;

export function terrainKeyOf(t: Tile): TerrainKey {
  return t.type === 'public' ? t.kind : t.type;
}

function terrainGlbOf(t: Tile): string {
  if (t.type === 'city') return CITY_TERRAIN;
  if (t.type === 'special-city') return SPECIAL_CITY_TERRAIN;
  if (t.type === 'investment') return INVESTMENT_TERRAIN;
  return PUBLIC_TERRAIN[t.kind];
}

export interface TerrainVisualState {
  selected?: boolean;
  mortgaged?: boolean;
}

function terrainSurfaceState(t: Tile, state: TerrainVisualState): SurfaceTintState {
  return {
    regionColor: t.color,
    selected: !!state.selected,
    mortgaged: !!state.mortgaged,
  };
}

export function buildTerrain(root: THREE.Group, t: Tile, state: TerrainVisualState = {}): boolean {
  const asset = getGlb(terrainGlbOf(t));
  if (!asset) return false;
  root.add(instantiateGlb(asset, { state: terrainSurfaceState(t, state) }));
  return true;
}

export function updateTerrainState(root: THREE.Group, t: Tile, state: TerrainVisualState) {
  applyGlbState(root, terrainSurfaceState(t, state));
}

export function buildLotPad(root: THREE.Group, ownerColor: number | null, mortgaged = false): boolean {
  const asset = getGlb(LOT_PAD_GLB);
  if (!asset) return false;
  root.add(instantiateGlb(asset, { state: { ownerColor, mortgaged } }));
  return true;
}

export function updateLotPadState(root: THREE.Group, ownerColor: number | null, mortgaged = false) {
  applyGlbState(root, { ownerColor, mortgaged });
}
