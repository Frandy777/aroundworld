import type { Tile } from '../src/shared/catalog.ts';
import type { BoardRuntime } from '../src/shared/match.ts';
import type { RatioSample } from './stats.ts';
import type { GameTelemetry } from './types.ts';

export const SKIP_CAUSES = ['jail', 'party', 'stay'] as const;
export const CASINO_VARIANTS = ['lucky', 'stakes'] as const;
export const investmentKind = (tile: Tile) => tile.type === 'investment' ? tile.kind : null;
export const tileGroupIndicesFor = (board: BoardRuntime) => ({
  byTileType: (key: string) => board.tiles.filter((tile) => tile.type === key).map((tile) => tile.i),
  byRegion: (key: string) => board.tiles.filter((tile) => tile.region === key).map((tile) => tile.i),
  byInvestmentKind: (key: string) => board.tiles.filter((tile) => investmentKind(tile) === key).map((tile) => tile.i),
});

export const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);

export function earlyBuyerSample(game: Pick<GameTelemetry, 'outcome' | 'finalRank'>, earlyBuyers: readonly number[]): RatioSample {
  if (game.outcome === 'truncated') return { num: 0, den: 0 };
  return { num: Number(earlyBuyers.includes(game.finalRank[0].player)), den: earlyBuyers.length };
}
