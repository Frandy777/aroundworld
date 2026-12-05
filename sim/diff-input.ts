import { readFile } from 'node:fs/promises';
import { TILE_COUNT, type RegionKey, type TileType } from '../src/shared/data.ts';
import { balanceErrorMessage, normalizeInvestmentKeys, normalizeKeys, resolveRunParameters } from './balance-params.ts';
import { CASINO_VARIANTS, SKIP_CAUSES } from './measures.ts';
import { STUDIES, type BalanceReport, type BatchTelemetry, type CasinoTotals, type DecisionTotals, type Fairness, type GameTelemetry, type LedgerCategory, type LedgerFlow, type PlayerExperience, type PromptKind, type RateCounts, type ReportMeta, type TileTotals, type TileBalance } from './types.ts';

export const DECISION_METRICS = [
  ['No-brainer rate', 'noBrainerRate', 'noBrainer'],
  ['Close-call rate', 'closeCallRate', 'closeCall'],
  ['Persona disagreement rate', 'disagreementRate', 'disagreements'],
  ['Mean normalized utility gap', 'meanNormalizedUtilityGap', 'normalizedUtilityGap'],
] as const;
export const SUBSYSTEM_METRICS = [
  ['Voluntary mortgage', 'voluntaryMortgageRate', 'voluntaryMortgage'],
  ['Deposit placement', 'depositPlacementRate', 'deposits'],
  ['Early deposit break (per deposit placed)', 'depositEarlyWithdrawalRate', 'deposits'],
  ['Redeem', 'redeemRate', 'redeem'],
  ['Military strike', 'militaryStrikeRate', 'militaryStrike'],
  ['BBC redraw', 'redrawRate', 'redraw'],
  ['Bail', 'bailRate', 'bail'],
] as const;
export const TILE_METRICS = [
  ['Passes/game', 'passesPerGame', 'number'],
  ['Lands/game', 'landsPerGame', 'number'],
  ['Buy offers/game', 'buyOpportunitiesPerGame', 'number'],
  ['Buy pick', 'buyPickRate', 'rate'],
  ['Upgrade pick', 'upgradePickRate', 'rate'],
  ['Revenue/game', 'meanRevenuePerGame', 'number'],
  ['Indirect value/game', 'meanIndirectValuePerGame', 'number'],
  ['Attributed ROI', 'attributedRoi', 'roi'],
] as const;

type RoundStats = Pick<BatchTelemetry['roundDistribution'], 'median' | 'mean'>;
type AgentStats = Pick<Fairness, 'completedGames' | 'wins' | 'winRate' | 'meanRank' | 'bankruptcyRate' | 'meanFinalNetWorth'>;
export type CashFlow = Pick<LedgerFlow, 'bankIn' | 'bankOut' | 'estateLiquidationIn'>;
export type TileStats = Pick<TileBalance, typeof TILE_METRICS[number][1] | 'earlyBuyerWinRateAdded' | 'earlyBuyerObservations' | 'lowSampleEarlyBuyer'>
  & Partial<Pick<TileBalance, 'meanPeakLevel'>>;
type TileRow = TileStats & { tileIndex: number; name: string };
type DiffSummary = Pick<BatchTelemetry, 'games' | 'completionRate' | 'firstBankruptcyGames'> &
  Partial<Pick<BatchTelemetry, 'bankruptcyMilestones' | 'lastSurvivorByRound' | 'meanBankruptciesPerGame' | 'roundCurves' | 'ledgerMacro'>> & {
  outcomes: Pick<BatchTelemetry['outcomes'], 'lastSurvivor' | 'roundLimit'>;
  roundDistribution: RoundStats;
  firstBankruptcyRound: Pick<RoundStats, 'median'> | null;
  fun: Pick<BatchTelemetry['fun'], 'leadChangesPerGame' | 'bigSwingsPerGame' | 'garbageTimeRatio' | 'passiveTurnRate'> &
    Partial<Pick<BatchTelemetry['fun'], 'activePassiveTurnRate' | 'skippedTurnRate' | 'nontrivialDecisionsPerGame' | 'byPrompt'>> & {
      decisions: Pick<BatchTelemetry['fun']['decisions'], typeof DECISION_METRICS[number][1]>;
    };
  fairness: { byAgent: Record<string, AgentStats | undefined>; byTurnOrderSlot: Pick<Fairness, 'winRate'>[] };
  ledger: CashFlow & { categories: Record<string, CashFlow | undefined>; residual?: number };
  subsystemRates: Pick<BatchTelemetry['subsystemRates'], typeof SUBSYSTEM_METRICS[number][1]> & {
    casino: Record<typeof CASINO_VARIANTS[number], { meanStake: number | null; continueRate: number | null; net: number }>;
  };
  tiles: TileRow[];
  byTileType: Record<string, TileStats | undefined>;
  byRegion: Record<string, TileStats | undefined>;
  byInvestKind: Record<string, TileStats | undefined>;
};

const CASH_FIELDS = ['bankIn', 'bankOut', 'estateLiquidationIn'] as const;
const TILE_FIELDS = ['revenue', 'indirectValue', 'capitalInvested'] as const;
const DECISION_FIELDS = ['nontrivial', 'probed', ...DECISION_METRICS.map(([, , field]) => field)] as const;
const ACTIONS = [...new Set(SUBSYSTEM_METRICS.map(([, , action]) => action))];
const legacyActions = new Map([['military', 'militaryStrike']]);
const legacyPromptKinds: ReadonlyMap<string, PromptKind> = new Map([['dep', 'deposit']]);
const CASINO_FIELDS = ['totalWagered', 'bets', 'totalPayouts', 'totalStakes'] as const;

export type DiffGame = Pick<GameTelemetry, 'gameIndex' | 'seed' | 'agentsBySeat' | 'turnOrder' | 'outcome'
  | 'finalRound' | 'firstBankruptcyRound' | 'bankruptRounds' | 'finalRank' | 'leadChanges' | 'bigSwings' | 'garbageRounds'> & {
  ledger: CashFlow & { categories: Record<string, CashFlow | undefined> };
  tiles: Pick<TileTotals, typeof TILE_FIELDS[number] | 'earlyBuyers'>[];
  subsystems: Record<typeof ACTIONS[number], RateCounts> & {
    deposits: RateCounts & { earlyWithdrawals: number };
    casino: Record<typeof CASINO_VARIANTS[number], Pick<CasinoTotals, typeof CASINO_FIELDS[number] | 'continue'>>;
  };
  decisions: Record<string, Pick<DecisionTotals, typeof DECISION_FIELDS[number]>>;
  players: (Pick<PlayerExperience, 'turns' | 'passiveTurns' | 'skips'> & Partial<Pick<PlayerExperience, 'activeTurns' | 'activePassiveTurns'>>)[];
};

export interface BalanceDiffInput {
  schemaVersion: 3 | 4 | 5 | 6;
  config: Pick<BalanceReport['config'], 'study' | 'games' | 'seed' | 'settings' | 'agents' | 'maxSimRounds'>;
  meta?: Partial<ReportMeta>;
  summary: DiffSummary;
  games?: readonly DiffGame[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isNullableNumber = (value: unknown) => value === null || isNumber(value);
const hasNumbers = <Key extends string>(value: unknown, keys: readonly Key[]): value is Record<string, unknown> & Record<Key, number> =>
  isRecord(value) && keys.every((key) => isNumber(value[key]));
const hasNullableNumbers = (value: Record<string, unknown>, keys: readonly string[]) =>
  keys.every((key) => isNullableNumber(value[key]));
const valuesMatch = (value: unknown, check: (entry: unknown) => boolean) =>
  isRecord(value) && Object.values(value).every(check);
const optionalRowsMatch = (value: unknown, check: (entry: unknown) => boolean) =>
  value === undefined || (Array.isArray(value) && value.every(check));

function isAgentStats(value: unknown): boolean {
  return hasNumbers(value, ['completedGames', 'wins', 'bankruptcyRate', 'meanFinalNetWorth'])
    && Number.isSafeInteger(value.completedGames) && Number.isSafeInteger(value.wins)
    && value.wins >= 0 && value.wins <= value.completedGames
    && hasNullableNumbers(value, ['winRate', 'meanRank']);
}

function isTileStats(value: unknown): value is Record<string, unknown> {
  return hasNumbers(value, ['earlyBuyerObservations', ...TILE_METRICS.filter(([, , unit]) => unit === 'number').map(([, key]) => key)])
    && hasNullableNumbers(value, ['earlyBuyerWinRateAdded', ...TILE_METRICS.filter(([, , unit]) => unit !== 'number').map(([, key]) => key)])
    && (!Object.hasOwn(value, 'meanPeakLevel') || isNumber(value.meanPeakLevel))
    && typeof value.lowSampleEarlyBuyer === 'boolean';
}

function validGame(value: unknown, playerCount: number, schemaVersion: BalanceDiffInput['schemaVersion']): boolean {
  const isPlayer = (player: unknown) => typeof player === 'number' && Number.isInteger(player) && player >= 0 && player < playerCount;
  const isPlayerOrder = (players: unknown[]) => players.length === playerCount && players.every(isPlayer) && new Set(players).size === playerCount;
  const isRateCounts = (counts: unknown) => hasNumbers(counts, ['picks', 'opportunities']);
  const isCasino = (variants: unknown) => isRecord(variants) && CASINO_VARIANTS.every((variant) => {
    const casino = variants[variant];
    return hasNumbers(casino, CASINO_FIELDS) && isRateCounts(casino.continue);
  });
  if (!hasNumbers(value, ['gameIndex', 'seed', 'finalRound', 'leadChanges', 'bigSwings'])
    || !Number.isSafeInteger(value.gameIndex) || value.gameIndex < 0 || !Number.isSafeInteger(value.seed)
    || !['lastSurvivor', 'roundLimit', 'truncated'].some((outcome) => outcome === value.outcome)
    || !hasNullableNumbers(value, ['firstBankruptcyRound', 'garbageRounds'])) return false;
  const { agentsBySeat, turnOrder, finalRank, bankruptRounds, ledger, players, decisions, subsystems, tiles } = value;
  return Array.isArray(agentsBySeat) && agentsBySeat.length === playerCount
    && agentsBySeat.every((agent) => typeof agent === 'string' && agent.length > 0)
    && Array.isArray(turnOrder) && isPlayerOrder(turnOrder)
    && Array.isArray(finalRank) && finalRank.every((row) => hasNumbers(row, ['netWorth', 'player']))
    && isPlayerOrder(finalRank.map((row) => row.player))
    && Array.isArray(bankruptRounds) && bankruptRounds.length === playerCount && bankruptRounds.every(isNumber)
    && hasNumbers(ledger, CASH_FIELDS) && valuesMatch(ledger.categories, (flow) => hasNumbers(flow, CASH_FIELDS))
    && Array.isArray(players) && players.length === playerCount && players.every((player) =>
      hasNumbers(player, ['turns', 'passiveTurns']) && hasNumbers(player.skips, SKIP_CAUSES)
      && ['activeTurns', 'activePassiveTurns'].every((key) =>
        isNumber(player[key]) || (schemaVersion === 3 && !Object.hasOwn(player, key))))
    && valuesMatch(decisions, (totals) => hasNumbers(totals, DECISION_FIELDS))
    && isRecord(subsystems) && ACTIONS.every((action) => isRateCounts(subsystems[action]))
    && hasNumbers(subsystems.deposits, ['earlyWithdrawals'])
    && isCasino(subsystems.casino)
    && Array.isArray(tiles) && tiles.length === TILE_COUNT && tiles.every((tile) =>
      hasNumbers(tile, TILE_FIELDS) && Array.isArray(tile.earlyBuyers) && tile.earlyBuyers.every(isPlayer));
}

type SavedBalanceDiffInput = BalanceDiffInput & { games: readonly DiffGame[] };

function hasBalanceFields(value: unknown, resolved: unknown): boolean {
  return !isRecord(resolved) || (isRecord(value) && Object.entries(resolved).every(([key, field]) =>
    Object.hasOwn(value, key) && hasBalanceFields(value[key], field)));
}

function validateMeta(meta: unknown): void {
  if (!isRecord(meta)) throw new Error('invalid report meta');
  for (const key of ['label', 'gitSha', 'paramsPath']) {
    if (Object.hasOwn(meta, key) && meta[key] !== null && typeof meta[key] !== 'string') {
      throw new Error(`invalid report meta.${key}`);
    }
  }
  if (Object.hasOwn(meta, 'createdAt') && (typeof meta.createdAt !== 'string' || !Number.isFinite(Date.parse(meta.createdAt)))) {
    throw new Error('invalid report meta.createdAt');
  }
  if (Object.hasOwn(meta, 'gitDirty') && meta.gitDirty !== null && typeof meta.gitDirty !== 'boolean') {
    throw new Error('invalid report meta.gitDirty');
  }
  for (const key of ['balance', 'paramsOverrides']) {
    if (!Object.hasOwn(meta, key) || (key === 'paramsOverrides' && meta[key] === null)) continue;
    try {
      const { overrides, balance } = resolveRunParameters(meta[key]);
      if (key === 'balance' && !hasBalanceFields(overrides, balance)) throw new Error('incomplete balance snapshot');
      meta[key] = key === 'balance' ? balance : overrides;
    } catch (error) {
      throw new Error(`invalid report meta.${key}: ${balanceErrorMessage(error)}`);
    }
  }
}

function validateReport(report: unknown): asserts report is SavedBalanceDiffInput {
  if (!isRecord(report)) throw new Error('expected a balance report object');
  if (report.schemaVersion !== 3 && report.schemaVersion !== 4 && report.schemaVersion !== 5 && report.schemaVersion !== 6) {
    throw new Error(`unsupported balance report schema version ${report.schemaVersion ?? '(missing)'} (expected 3, 4, 5, or 6)`);
  }
  if (Object.hasOwn(report, 'meta')) validateMeta(report.meta);
  const { config, summary, games } = report;
  if (!hasNumbers(config, ['games', 'seed', 'maxSimRounds'])
    || !STUDIES.some((study) => study === config.study)
    || !hasNumbers(config.settings, ['rounds']) || (config.settings.mode !== 'limited' && config.settings.mode !== 'endless')
    || !Array.isArray(config.agents) || config.agents.length < 2 || config.agents.length > 4
    || !config.agents.every((agent) => typeof agent === 'string' && agent.length > 0)) {
    throw new Error('invalid simulation config');
  }
  if (!hasNumbers(summary, ['games', 'completionRate', 'firstBankruptcyGames'])
    || !Array.isArray(games) || !games.length || summary.games !== games.length || config.games !== summary.games
    || !hasNumbers(summary.outcomes, ['lastSurvivor', 'roundLimit'])
    || !hasNumbers(summary.roundDistribution, ['median', 'mean'])
    || !(summary.firstBankruptcyRound === null || hasNumbers(summary.firstBankruptcyRound, ['median']))) {
    throw new Error('invalid game counts or pacing summary');
  }
  const { bankruptcyMilestones, lastSurvivorByRound, meanBankruptciesPerGame, roundCurves, ledgerMacro } = summary;
  if (!optionalRowsMatch(bankruptcyMilestones, (milestone) =>
    hasNumbers(milestone, ['order', 'games']) && (milestone.round === null
      || hasNumbers(milestone.round, ['min', 'p10', 'p25', 'median', 'mean', 'p75', 'p90', 'max'])))
    || !optionalRowsMatch(lastSurvivorByRound, (milestone) => hasNumbers(milestone, ['maxRounds', 'games', 'rate']))
    || (meanBankruptciesPerGame !== undefined && !isNumber(meanBankruptciesPerGame))
    || !optionalRowsMatch(roundCurves, (slice) => hasNumbers(slice, ['round', 'games', 'meanCash', 'meanNetWorth', 'meanGini', 'meanAlive']))) {
    throw new Error('invalid pacing milestones or round curves');
  }
  const schemaVersion = report.schemaVersion;
  const playerCount = config.agents.length;
  const invalidGame = games.findIndex((game) => {
    if (isRecord(game) && isRecord(game.subsystems) && Object.hasOwn(game.subsystems, 'military')) {
      game.subsystems = normalizeKeys(game.subsystems, legacyActions, 'subsystem action');
    }
    return !validGame(game, playerCount, schemaVersion);
  });
  if (invalidGame >= 0) throw new Error(`invalid game telemetry at games[${invalidGame}]`);
  const { fun, fairness, ledger, subsystemRates } = summary;
  if (!hasNumbers(fun, ['leadChangesPerGame', 'bigSwingsPerGame'])
    || !hasNullableNumbers(fun, ['garbageTimeRatio', 'passiveTurnRate'])
    || !['activePassiveTurnRate', 'skippedTurnRate'].every((key) =>
      (report.schemaVersion === 3 && !Object.hasOwn(fun, key)) || isNullableNumber(fun[key]))
    || (Object.hasOwn(fun, 'nontrivialDecisionsPerGame') && !isNumber(fun.nontrivialDecisionsPerGame))
    || (fun.byPrompt !== undefined && !isRecord(fun.byPrompt))
    || !isRecord(fun.decisions) || !hasNullableNumbers(fun.decisions, DECISION_METRICS.map(([, key]) => key))) {
    throw new Error('invalid drama or decision summary');
  }
  if (!isRecord(fairness) || !valuesMatch(fairness.byAgent, isAgentStats) || !Array.isArray(fairness.byTurnOrderSlot)
    || fairness.byTurnOrderSlot.length !== config.agents.length
    || !fairness.byTurnOrderSlot.every((slot) => isRecord(slot) && isNullableNumber(slot.winRate))) {
    throw new Error('invalid fairness summary');
  }
  if (!hasNumbers(ledger, CASH_FIELDS) || (Object.hasOwn(ledger, 'residual') && !isNumber(ledger.residual))
    || !valuesMatch(ledger.categories, (flow) => hasNumbers(flow, CASH_FIELDS))) {
    throw new Error('invalid cash ledger');
  }
  if (ledgerMacro !== undefined && (!hasNumbers(ledgerMacro, ['recurringSinkPerGame', 'capexPerGame', 'financingNetPerGame', 'netNonCapexPerGame'])
    || !hasNumbers(ledgerMacro.bankPrintPerGame, ['total', 'start', 'exchange', 'specialAndInvest', 'other'])
    || !isNullableNumber(ledgerMacro.postExpansionCashDriftPerRound))) throw new Error('invalid macro cash ledger');
  if (!isRecord(subsystemRates) || !hasNullableNumbers(subsystemRates, SUBSYSTEM_METRICS.map(([, key]) => key))
    || !isRecord(subsystemRates.casino)) {
    throw new Error('invalid subsystem rates');
  }
  const { casino } = subsystemRates;
  if (!CASINO_VARIANTS.every((variant) => {
    const stats = casino[variant];
    return hasNumbers(stats, ['net']) && hasNullableNumbers(stats, ['meanStake', 'continueRate']);
  })) throw new Error('invalid casino rates');
  if (!Array.isArray(summary.tiles) || !summary.tiles.every((tile) => isTileStats(tile)
    && isNumber(tile.tileIndex) && Number.isSafeInteger(tile.tileIndex) && tile.tileIndex >= 0 && tile.tileIndex < TILE_COUNT
    && typeof tile.name === 'string')
    || ![summary.byTileType, summary.byRegion, summary.byInvestKind].every((group) => valuesMatch(group, isTileStats))) {
    throw new Error('invalid tile summary');
  }
}

const legacyRegions: ReadonlyMap<string, RegionKey> = new Map([
  ['oce', 'oceania'], ['sea', 'southeast-asia'], ['chn', 'china'], ['jpk', 'japan-korea'],
  ['rus', 'russia'], ['eeu', 'eastern-europe'], ['weu', 'western-europe'], ['nat', 'north-atlantic'],
  ['usa', 'united-states'], ['cam', 'central-america'], ['sam', 'south-america'], ['afr', 'africa'],
  ['mea', 'middle-east'], ['cas', 'south-asia'],
]);
const legacyTileTypes: ReadonlyMap<string, TileType> = new Map([
  ['special', 'special-city'], ['invest', 'investment'],
]);
const legacyLedgerCategories = { bbcBonus: 'mediaOrganizationBonus', devilsIslandBonus: 'prisonIslandBonus' } as const satisfies Record<string, LedgerCategory>;

function normalizeLedgerCategories(categories: DiffSummary['ledger']['categories']): void {
  for (const [legacy, category] of Object.entries(legacyLedgerCategories)) {
    if (!Object.hasOwn(categories, legacy)) continue;
    if (Object.hasOwn(categories, category)) throw new Error(`Duplicate ledger category: ${category}`);
    categories[category] = categories[legacy];
    delete categories[legacy];
  }
}

export async function readBalanceReport(path: string): Promise<SavedBalanceDiffInput> {
  try {
    const report: unknown = JSON.parse(await readFile(path, 'utf8'));
    validateReport(report);
    report.summary.byRegion = normalizeKeys(report.summary.byRegion, legacyRegions, 'region');
    report.summary.byTileType = normalizeKeys(report.summary.byTileType, legacyTileTypes, 'tile type');
    report.summary.byInvestKind = normalizeInvestmentKeys(report.summary.byInvestKind);
    normalizeLedgerCategories(report.summary.ledger.categories);
    const { fun } = report.summary;
    if (fun.byPrompt) fun.byPrompt = normalizeKeys(fun.byPrompt, legacyPromptKinds, 'summary.fun.byPrompt key');
    for (const [index, game] of report.games.entries()) {
      normalizeLedgerCategories(game.ledger.categories);
      game.decisions = normalizeKeys(game.decisions, legacyPromptKinds, `games[${index}].decisions key`);
    }
    return report;
  } catch (error) {
    throw new Error(`Cannot read balance report ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

