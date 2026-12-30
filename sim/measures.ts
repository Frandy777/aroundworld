import type { CasinoVariant } from '../src/shared/balance.ts';
import type { Tile, TileId } from '../src/shared/catalog.ts';
import { boardLapRounds, REFERENCE_BOARD_TILES, type BoardRuntime, type MatchRuntime } from '../src/shared/match.ts';
import { canMortgage } from '../src/shared/state.ts';
import type { RatioSample } from './stats.ts';
import type { GameTelemetry, LedgerCategory, TilePhase } from './types.ts';

export const SKIP_CAUSES = ['jail', 'party', 'stay'] as const;
export const CASINO_VARIANTS = ['lucky', 'stakes'] as const;
const REFERENCE_CURVE_ROUNDS = [10, 20, 30, 50, 75, 100, 125, 150, 175, 200, 250, 300] as const;
const REFERENCE_DRAMA_ROUNDS = [20, 50, 100, 150, 200, 250] as const;

export interface BoardPacing {
  lapRounds: number;
  earlyEndRound: number;
  midEndRound: number;
  postExpansionRound: number;
  limitedBankruptcyMinRounds: number;
  defaultLimitedRounds: number;
  lastSurvivorMilestones: readonly [number, number];
  curveRounds: readonly number[];
  dramaRounds: readonly number[];
}

export function boardPacing(board: BoardRuntime): BoardPacing {
  const scale = board.count / REFERENCE_BOARD_TILES;
  const snap5 = (referenceRounds: number) =>
    board.count === REFERENCE_BOARD_TILES ? referenceRounds : Math.max(5, Math.round((referenceRounds * scale) / 5) * 5);
  const earlyEndRound = snap5(30);
  const midEndRound = Math.max(earlyEndRound + 5, snap5(80));
  const postExpansionRound = snap5(50);
  const limitedBankruptcyMinRounds = snap5(100);
  const firstLastSurvivor = snap5(150);
  const secondLastSurvivor = Math.max(firstLastSurvivor + 5, snap5(200));
  const scaledCurves = REFERENCE_CURVE_ROUNDS.map(snap5);
  const tailCurves = [200, 250, 300].filter((round) => round > scaledCurves.at(-1)!);
  const curveRounds = [...new Set([1, ...scaledCurves, ...tailCurves])].sort((a, b) => a - b);
  const dramaRounds = [...new Set(REFERENCE_DRAMA_ROUNDS.map(snap5))].sort((a, b) => a - b);
  return {
    lapRounds: boardLapRounds(board.count),
    earlyEndRound,
    midEndRound,
    postExpansionRound,
    limitedBankruptcyMinRounds,
    defaultLimitedRounds: secondLastSurvivor,
    lastSurvivorMilestones: [firstLastSurvivor, secondLastSurvivor],
    curveRounds,
    dramaRounds,
  };
}

export function tilePhaseFor(round: number, pacing: Pick<BoardPacing, 'earlyEndRound' | 'midEndRound'>): TilePhase {
  return round <= pacing.earlyEndRound ? 'early' : round <= pacing.midEndRound ? 'mid' : 'late';
}

export interface BoardCapabilities {
  bank: boolean;
  mortgageable: boolean;
  mortgagedBuyout: boolean;
  militaryStrike: boolean;
  mediaRedraw: boolean;
  bail: boolean;
  news: boolean;
  luck: boolean;
  specialOrPassivePayouts: boolean;
  casinoVariants: readonly CasinoVariant[];
  ledgerCategories: ReadonlySet<LedgerCategory>;
}

export function boardCapabilities(match: MatchRuntime): BoardCapabilities {
  const { board, balance } = match;
  const hasTile = (id: TileId) => board.tileAt(id) >= 0;
  const hasKind = (kind: Tile['kind']) => board.tilesOfKind(kind).length > 0;
  const bank = hasKind('bank');
  const mortgageable = board.tiles.some(canMortgage);
  const mortgagedBuyout = mortgageable && balance.economy.mortgagedBuyoutRate > 0;
  const militaryStrike = hasKind('military-base');
  const news = hasKind('news-agency');
  const luck = hasKind('luck');
  const mediaRedraw = hasTile('bbc') && news;
  const bail = hasTile('devils-island') && hasKind('jail');
  const casinoVariants = CASINO_VARIANTS.filter((variant) =>
    board.tiles.some((tile) => tile.kind === 'casino' && (tile.casinoVariant ?? 'lucky') === variant));
  const hasTax = (variant: 'flat' | 'percentage') =>
    board.tiles.some((tile) => tile.kind === 'tax-bureau' && (tile.taxVariant ?? 'flat') === variant);
  const hasBuyable = board.tiles.some((tile) => tile.type !== 'public');
  const hasUpgradable = board.tiles.some((tile) => board.maxLevel(tile) > 0);
  const specialOrPassivePayouts = hasKind('oil-company') || hasTile('zurich') || hasTile('rio') || hasTile('new-york') || mediaRedraw || bail;
  const ledgerCategories = new Set<LedgerCategory>();
  const include = (condition: boolean, ...categories: LedgerCategory[]) => {
    if (condition) for (const category of categories) ledgerCategories.add(category);
  };
  include(hasKind('start'), 'startPass', 'startLand');
  include(hasKind('oil-company'), 'oilCompanyPass');
  include(hasKind('stock-exchange'), 'stockExchangeDividend');
  include(hasTile('zurich'), 'zurichBonus');
  include(hasTile('rio'), 'rioBonus');
  include(hasTile('new-york'), 'newYorkBonus');
  include(mediaRedraw, 'mediaOrganizationBonus');
  include(bail, 'prisonIslandBonus');
  include(bank, 'depositInterest', 'depositPlacement', 'depositMaturityPrincipal', 'depositEarlyPrincipal', 'voluntaryMortgage');
  include(casinoVariants.length > 0, 'casino');
  include(news || luck, 'newsGain', 'newsLoss', 'newsTransfer');
  include(hasBuyable, 'propertyBuy');
  include(mortgagedBuyout, 'propertyBuyout');
  include(hasUpgradable, 'propertyUpgrade');
  include(hasTax('flat'), 'taxFlat');
  include(hasTax('percentage'), 'taxPercentage');
  include(hasKind('nightclub'), 'nightclub');
  include(militaryStrike, 'militaryStrikeFee', 'militaryStrikeLoot');
  include(hasKind('city'), 'cityRent');
  include(hasKind('chokepoint'), 'chokepointToll');
  include(hasTile('hong-kong'), 'hongKongLevy');
  include(hasTile('las-vegas'), 'lasVegas');
  include(hasKind('transport-company'), 'transportCompanyRent');
  include(mortgageable, 'forcedMortgage', 'redeem');
  ledgerCategories.add('bankruptcyCashReset');
  return {
    bank, mortgageable, mortgagedBuyout, militaryStrike, mediaRedraw, bail, news, luck,
    specialOrPassivePayouts, casinoVariants, ledgerCategories,
  };
}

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
