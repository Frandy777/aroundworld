import { TILES, type InvestKind } from '../src/shared/data.ts';
import type { RatioSample } from './stats.ts';
import type { GameTelemetry } from './types.ts';

export const SKIP_CAUSES = ['jail', 'party', 'stay'] as const;
export const CASINO_VARIANTS = ['lucky', 'stakes'] as const;
export const investKind = (tile: typeof TILES[number]) => tile.type === 'invest' ? tile.kind as InvestKind : null;
export const tileGroupIndices = {
  byTileType: (key: string) => TILES.filter((tile) => tile.type === key).map((tile) => tile.i),
  byRegion: (key: string) => TILES.filter((tile) => tile.region === key).map((tile) => tile.i),
  byInvestKind: (key: string) => TILES.filter((tile) => investKind(tile) === key).map((tile) => tile.i),
};

export const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);

export function earlyBuyerSample(game: Pick<GameTelemetry, 'outcome' | 'finalRank'>, earlyBuyers: readonly number[]): RatioSample {
  if (game.outcome === 'truncated') return { num: 0, den: 0 };
  return { num: Number(earlyBuyers.includes(game.finalRank[0].player)), den: earlyBuyers.length };
}
