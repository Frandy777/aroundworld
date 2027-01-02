import { cityRentFor, mergeBalanceOverrides, resolveBalance, type BalanceConfig, type BalanceOverride } from './balance.ts';
import { compileTile, REGION_KEYS, type RegionKey, type Tile, type TileId, type TileSlotEntry } from './catalog.ts';
import { resolveEconomyConfig, type EconomyConfig } from './economy/index.ts';
import { CORE_44_MAP } from './maps/core-44.ts';
import { WORLD_92_MAP } from './maps/world-92.ts';
import type { GameState, Mode, RankRow, ResolvedSettings, Settings } from './types.ts';
import { statsFor } from './valuation.ts';

export type MapId = 'world-92' | 'core-44';
export type MapTag = 'world-92' | 'core';
export type DlcId = 'legacy-world';

export interface TileSlotSpec {
  base: TileSlotEntry;
  overlays?: Partial<Record<DlcId, TileSlotEntry>>;
}

type SceneryPlacement = readonly [x: number, z: number, radius: number];
export interface BoardScenerySpec {
  islets: readonly SceneryPlacement[];
  dais?: SceneryPlacement | null;
  shoreHalfExtent: number;
  fitSpan: number;
  panBounds: { x: number; z: number };
}
export interface BoardLayoutSpec { moves: string; scenery?: BoardScenerySpec }
export interface MapDemoSpec {
  lots: Record<number, [owner: number, level: number, mortgaged?: number]>;
  tokenTiles: readonly number[];
}
export interface MapDef {
  id: MapId;
  tags: readonly MapTag[];
  requiredDlcs?: readonly DlcId[];
  allowedModes: readonly Mode[];
  layout: BoardLayoutSpec;
  slots: readonly TileSlotSpec[];
  demo?: MapDemoSpec;
  balance?: BalanceOverride;
  economy?: Partial<EconomyConfig>;
}
export interface DlcDef {
  id: DlcId;
  requiresMapTags?: readonly MapTag[];
  minTiles?: number;
  requiresDlcs?: readonly DlcId[];
  conflictsDlcs?: readonly DlcId[];
  balance?: BalanceOverride;
  economy?: Partial<EconomyConfig>;
}
export interface MatchPreset { id: string; settings: ResolvedSettings }

export const MAPS: Record<MapId, MapDef> = { 'world-92': WORLD_92_MAP, 'core-44': CORE_44_MAP };
export const DLCS: Record<DlcId, DlcDef> = {
  'legacy-world': { id: 'legacy-world', requiresMapTags: ['world-92'] },
};

export const DEFAULT_MAP_ID: MapId = 'world-92';
export const DEFAULT_DLCS: readonly DlcId[] = ['legacy-world'];
export const DEFAULT_SETTINGS: ResolvedSettings = { mode: 'limited', rounds: 100, mapId: DEFAULT_MAP_ID, dlcs: DEFAULT_DLCS };
export const MATCH_PRESETS: readonly MatchPreset[] = [
  { id: 'core-44', settings: { mapId: 'core-44', mode: 'endless', rounds: 30, dlcs: [] } },
  { id: 'world-92', settings: DEFAULT_SETTINGS },
];
export const ROUNDS_MIN = 5;
export const ROUNDS_MAX = 300;

export function normalizeSettings(raw: Partial<Settings> = {}): ResolvedSettings {
  const { mode = DEFAULT_SETTINGS.mode, rounds = DEFAULT_SETTINGS.rounds, mapId = DEFAULT_MAP_ID } = raw ?? {};
  const { dlcs = MAPS[mapId]?.requiredDlcs ?? [] } = raw ?? {};
  return { mode, rounds, mapId, dlcs: Object.values(DLCS).map(({ id }) => id).filter((id) => Array.isArray(dlcs) && dlcs.includes(id)) };
}

export function dlcAvailability(mapId: MapId, activeDlcs: readonly DlcId[], dlcId: DlcId): { allowed: boolean; required: boolean; reason?: string } {
  const map = MAPS[mapId], dlc = DLCS[dlcId];
  const required = map.requiredDlcs?.includes(dlcId) ?? false;
  if (dlc.requiresMapTags?.some((tag) => !map.tags.includes(tag))) return { allowed: false, required, reason: 'missingMapTag' };
  if (dlc.minTiles !== undefined && map.slots.length < dlc.minTiles) return { allowed: false, required, reason: 'tooFewTiles' };
  if (dlc.requiresDlcs?.some((dependency) => !activeDlcs.includes(dependency))) return { allowed: false, required, reason: 'missingDlc' };
  if (dlc.conflictsDlcs?.some((conflict) => activeDlcs.includes(conflict))) return { allowed: false, required, reason: 'conflictingDlcs' };
  return { allowed: true, required };
}

type MatchValidation = { ok: true; settings: ResolvedSettings } | { ok: false; reason: string };
export function validateMatchConfig(raw: Settings, bounds = { minRounds: ROUNDS_MIN, maxRounds: ROUNDS_MAX }): MatchValidation {
  const { mapId = DEFAULT_MAP_ID, mode, rounds } = raw;
  if (typeof mapId !== 'string' || !Object.hasOwn(MAPS, mapId)) return { ok: false, reason: 'unknownMap' };
  const map = MAPS[mapId];
  if (!map.allowedModes.includes(mode)) return { ok: false, reason: 'unsupportedMode' };
  if (!Number.isInteger(rounds) || rounds < bounds.minRounds || rounds > bounds.maxRounds) return { ok: false, reason: 'invalidRounds' };
  const { dlcs = map.requiredDlcs ?? [] } = raw;
  if (!Array.isArray(dlcs)) return { ok: false, reason: 'invalidDlcs' };
  for (const id of dlcs) {
    if (typeof id !== 'string' || !Object.hasOwn(DLCS, id)) return { ok: false, reason: 'unknownDlc' };
  }
  const settings = normalizeSettings(raw);
  if (map.requiredDlcs?.some((id) => !settings.dlcs.includes(id))) return { ok: false, reason: 'missingRequiredDlc' };
  for (const id of settings.dlcs) {
    const { reason } = dlcAvailability(mapId, settings.dlcs, id);
    if (reason) return { ok: false, reason };
  }
  return { ok: true, settings };
}

export interface BoardRuntime {
  readonly key: string;
  readonly signature: string;
  id: MapId;
  tiles: Tile[];
  count: number;
  layout: BoardLayoutSpec;
  regions: readonly RegionKey[];
  demo?: MapDemoSpec;
  tileAt(id: TileId): number;
  tilesOfKind(kind: Tile['kind']): readonly number[];
  kindAt(kind: Tile['kind']): number;
  citiesInRegion(region: RegionKey | null): readonly number[];
  tileRegion(tileIndex: number): RegionKey | null;
  cityRent(tile: Tile): number[];
  maxLevel(tile: Tile): 0 | 2 | 3;
}

export function compileBoard(map: MapDef, dlcs: readonly DlcId[], balance: BalanceConfig): BoardRuntime {
  const tiles = map.slots.map(({ base, overlays }, i) => {
    let entry = base;
    for (const id of dlcs) entry = overlays?.[id] ?? entry;
    return compileTile(entry, i, balance);
  });
  const count = tiles.length;
  const regions = REGION_KEYS.filter((region) => tiles.some((tile) => tile.region === region));

  // News includes public and investment tiles in the previous region, wrapping around START.
  const regionByTile = tiles.map((_, tileIndex) => {
    for (let offset = 0; offset < count; offset++) {
      const region = tiles[(tileIndex - offset + count) % count].region;
      if (region) return region;
    }
    return null;
  });
  const tileRegion = (tileIndex: number): RegionKey | null => regionByTile[tileIndex] ?? null;

  const tileIndexById = new Map<TileId, number>();
  const tileIndicesByKind = new Map<Tile['kind'], number[]>();
  const cityIndicesByRegion = new Map<RegionKey, number[]>();
  const emptyTileIndices: readonly number[] = [];
  for (const tile of tiles) {
    // Repeated public tiles share an ID. Lookups return the first spot on the loop.
    if (!tileIndexById.has(tile.id)) tileIndexById.set(tile.id, tile.i);
    const kindIndices = tileIndicesByKind.get(tile.kind);
    if (kindIndices) kindIndices.push(tile.i);
    else tileIndicesByKind.set(tile.kind, [tile.i]);
    if (tile.type === 'city' && tile.region) {
      const cityIndices = cityIndicesByRegion.get(tile.region);
      if (cityIndices) cityIndices.push(tile.i);
      else cityIndicesByRegion.set(tile.region, [tile.i]);
    }
  }

  const tileAt = (id: TileId): number => tileIndexById.get(id) ?? -1;
  const tilesOfKind = (kind: Tile['kind']): readonly number[] => tileIndicesByKind.get(kind) ?? emptyTileIndices;
  const kindAt = (kind: Tile['kind']) => tilesOfKind(kind)[0] ?? -1;
  const citiesInRegion = (region: RegionKey | null): readonly number[] => (region && cityIndicesByRegion.get(region)) || emptyTileIndices;

  // Fingerprint tile slots and path so restored rooms dissolve instead of applying saved tile indices to a reordered map.
  let hash = 0x811c9dc5;
  const feed = (text: string) => { for (let k = 0; k < text.length; k++) hash = Math.imul(hash ^ text.charCodeAt(k), 0x01000193); };
  feed(`${map.id}|${map.layout.moves}|`);
  for (const tile of tiles) feed(`${tile.id}:${tile.type}:${tile.kind}:${tile.taxVariant ?? ''}:${tile.casinoVariant ?? ''};`);
  const signature = (hash >>> 0).toString(16).padStart(8, '0');

  return {
    key: `${map.id}:${dlcs.join(',')}`, signature, id: map.id, tiles, count, layout: map.layout, regions, demo: map.demo,
    tileAt, tilesOfKind, kindAt, citiesInRegion, tileRegion,
    cityRent: (tile) => cityRentFor(balance, tile),
    maxLevel: (tile) => tile.type === 'city' ? 3 : tile.type === 'special-city' && tile.upgradeCost ? 2 : 0,
  };
}

export interface VictoryRule {
  mode: Mode;
  rounds: number;
  maxRounds(): number;
  isOver(state: GameState): boolean;
  isRoundLimitReached(round: number): boolean;
  rank(state: GameState, match: MatchRuntime): RankRow[];
  remainingRounds(state: GameState): number;
}

export interface MatchRuntime {
  settings: ResolvedSettings;
  map: MapDef;
  dlcs: readonly DlcId[];
  cacheKey: string;
  balance: BalanceConfig;
  economy?: EconomyConfig;
  board: BoardRuntime;
  victory: VictoryRule;
  hasDlc(id: DlcId): boolean;
}

export const REFERENCE_BOARD_TILES = 92;
export const boardLapRounds = (tileCount: number) => Math.max(1, Math.round(tileCount / 7));
export const roundLimit = ({ mode, rounds }: Settings) => mode === 'limited' ? rounds : Infinity;

function victoryRule(settings: ResolvedSettings, tileCount: number): VictoryRule {
  const { mode, rounds } = settings;
  const limit = roundLimit(settings);
  return {
    mode, rounds,
    maxRounds: () => limit,
    isOver: (state) => state.bankruptOrder.length >= state.players.length - 1,
    isRoundLimitReached: (round) => round > limit,
    rank(state, match) {
      const alive = state.players.map((_, player) => ({ player, netWorth: statsFor(state, player, match.board).netWorth }))
        .filter(({ player }) => !state.players[player].bankruptRound).sort((a, b) => b.netWorth - a.netWorth);
      return [...alive, ...[...state.bankruptOrder].reverse().map((player) => ({ player, netWorth: 0 }))];
    },
    remainingRounds(state) {
      if (state.over) return 0;
      if (mode === 'endless') {
        const aliveCount = state.players.length - state.bankruptOrder.length;
        const referenceRounds = aliveCount <= 2 ? 45 : aliveCount === 3 ? 80 : 120;
        return Math.max(1, Math.round((referenceRounds * tileCount) / REFERENCE_BOARD_TILES));
      }
      return Math.max(0, rounds - state.round + (1 - state.turnIndex / Math.max(1, state.turnOrder.length)));
    },
  };
}

export function resolveMatch(raw?: Partial<Settings>, extraBalanceOverride?: BalanceOverride): MatchRuntime {
  const settings = normalizeSettings(raw);
  const { mapId, dlcs } = settings;
  const map = MAPS[mapId];
  const balance = resolveBalance(mergeBalanceOverrides(map.balance, ...dlcs.map((id) => DLCS[id].balance), extraBalanceOverride));
  const economy = resolveEconomyConfig(map.economy, ...dlcs.map((id) => DLCS[id].economy));
  const board = compileBoard(map, dlcs, balance);
  return {
    settings, map, dlcs, cacheKey: JSON.stringify(economy ? [settings, balance, economy] : [settings, balance]), balance, economy,
    board, victory: victoryRule(settings, board.count),
    hasDlc: (id) => dlcs.includes(id),
  };
}

export const DEFAULT_MATCH = resolveMatch(DEFAULT_SETTINGS);
