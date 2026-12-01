import { readFile } from 'node:fs/promises';
import { STUDIES, type BalanceReport, type BatchTelemetry, type Fairness, type LedgerFlow, type TileBalance } from './types.ts';

const DECISION_METRICS = [
  ['No-brainer rate', 'noBrainerRate'],
  ['Close-call rate', 'closeCallRate'],
  ['Persona disagreement rate', 'disagreementRate'],
  ['Mean normalized utility gap', 'meanNormalizedUtilityGap'],
] as const;
const SUBSYSTEM_METRICS = [
  ['Voluntary mortgage', 'voluntaryMortgageRate'],
  ['Deposit placement', 'depositPlacementRate'],
  ['Early deposit break (per deposit placed)', 'depositEarlyWithdrawalRate'],
  ['Redeem', 'redeemRate'],
  ['Military strike', 'militaryStrikeRate'],
  ['BBC redraw', 'redrawRate'],
  ['Bail', 'bailRate'],
] as const;
const CASINO_VARIANTS = ['lucky', 'stakes'] as const;
const TILE_METRICS = [
  ['Passes/game', 'passesPerGame', 'number'],
  ['Lands/game', 'landsPerGame', 'number'],
  ['Buy offers/game', 'buyOpportunitiesPerGame', 'number'],
  ['Buy pick', 'buyPickRate', 'rate'],
  ['Upgrade pick', 'upgradePickRate', 'rate'],
  ['Revenue/game', 'meanRevenuePerGame', 'number'],
  ['Indirect value/game', 'meanIndirectValuePerGame', 'number'],
  ['Attributed ROI', 'attributedRoi', 'roi'],
] as const;
const TOP_MOVERS = 10;

type RoundStats = Pick<BatchTelemetry['roundDistribution'], 'median' | 'mean'>;
type AgentStats = Pick<Fairness, 'completedGames' | 'wins' | 'winRate' | 'meanRank' | 'bankruptcyRate' | 'meanFinalNetWorth'>;
type CashFlow = Pick<LedgerFlow, 'bankIn' | 'bankOut' | 'estateLiquidationIn'>;
type TileStats = Pick<TileBalance, typeof TILE_METRICS[number][1] | 'earlyBuyerWinRateAdded' | 'earlyBuyerObservations' | 'lowSampleEarlyBuyer'>;
type TileRow = TileStats & { tileIndex: number; name: string };
type DiffSummary = Pick<BatchTelemetry, 'games' | 'completionRate' | 'firstBankruptcyGames'> & {
  outcomes: Pick<BatchTelemetry['outcomes'], 'lastSurvivor' | 'roundLimit'>;
  roundDistribution: RoundStats;
  firstBankruptcyRound: Pick<RoundStats, 'median'> | null;
  fun: Pick<BatchTelemetry['fun'], 'leadChangesPerGame' | 'bigSwingsPerGame' | 'garbageTimeRatio' | 'passiveTurnRate'> &
    Partial<Pick<BatchTelemetry['fun'], 'activePassiveTurnRate' | 'skippedTurnRate'>> & {
      decisions: Pick<BatchTelemetry['fun']['decisions'], typeof DECISION_METRICS[number][1]>;
    };
  fairness: { byAgent: Record<string, AgentStats | undefined>; byTurnOrderSlot: Pick<Fairness, 'winRate'>[] };
  ledger: CashFlow & { categories: Record<string, CashFlow | undefined> };
  subsystemRates: Pick<BatchTelemetry['subsystemRates'], typeof SUBSYSTEM_METRICS[number][1]> & {
    casino: Record<typeof CASINO_VARIANTS[number], { meanStake: number | null; continueRate: number | null; net: number }>;
  };
  tiles: TileRow[];
  byTileType: Record<string, TileStats | undefined>;
  byRegion: Record<string, TileStats | undefined>;
  byInvestKind: Record<string, TileStats | undefined>;
};

export interface BalanceDiffInput {
  schemaVersion: 3 | 4;
  config: Pick<BalanceReport['config'], 'study' | 'games' | 'seed' | 'settings' | 'agents' | 'maxSimRounds'>;
  summary: DiffSummary;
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

function isAgentStats(value: unknown): boolean {
  return hasNumbers(value, ['completedGames', 'wins', 'bankruptcyRate', 'meanFinalNetWorth'])
    && Number.isSafeInteger(value.completedGames) && Number.isSafeInteger(value.wins)
    && value.wins >= 0 && value.wins <= value.completedGames
    && hasNullableNumbers(value, ['winRate', 'meanRank']);
}

function isTileStats(value: unknown): value is Record<string, unknown> {
  return hasNumbers(value, ['earlyBuyerObservations', ...TILE_METRICS.filter(([, , unit]) => unit === 'number').map(([, key]) => key)])
    && hasNullableNumbers(value, ['earlyBuyerWinRateAdded', ...TILE_METRICS.filter(([, , unit]) => unit !== 'number').map(([, key]) => key)])
    && typeof value.lowSampleEarlyBuyer === 'boolean';
}

function validateReport(report: unknown): asserts report is BalanceDiffInput {
  if (!isRecord(report)) throw new Error('expected a balance report object');
  if (report.schemaVersion !== 3 && report.schemaVersion !== 4) {
    throw new Error(`unsupported balance report schema version ${report.schemaVersion ?? '(missing)'} (expected 3 or 4)`);
  }
  const { config, summary, games } = report;
  if (!hasNumbers(config, ['games', 'seed', 'maxSimRounds'])
    || !STUDIES.some((study) => study === config.study)
    || !hasNumbers(config.settings, ['rounds']) || (config.settings.mode !== 'limited' && config.settings.mode !== 'endless')
    || !Array.isArray(config.agents) || config.agents.length < 2 || config.agents.length > 4
    || !config.agents.every((agent) => typeof agent === 'string' && agent.length > 0)) {
    throw new Error('invalid simulation config');
  }
  // The diff uses batch summaries so it can compare either version's per-game telemetry.
  if (!hasNumbers(summary, ['games', 'completionRate', 'firstBankruptcyGames'])
    || !Array.isArray(games) || !games.length || summary.games !== games.length || config.games !== summary.games
    || !hasNumbers(summary.outcomes, ['lastSurvivor', 'roundLimit'])
    || !hasNumbers(summary.roundDistribution, ['median', 'mean'])
    || !(summary.firstBankruptcyRound === null || hasNumbers(summary.firstBankruptcyRound, ['median']))) {
    throw new Error('invalid game counts or pacing summary');
  }
  const { fun, fairness, ledger, subsystemRates } = summary;
  if (!hasNumbers(fun, ['leadChangesPerGame', 'bigSwingsPerGame'])
    || !hasNullableNumbers(fun, ['garbageTimeRatio', 'passiveTurnRate'])
    || !['activePassiveTurnRate', 'skippedTurnRate'].every((key) =>
      (report.schemaVersion === 3 && !Object.hasOwn(fun, key)) || isNullableNumber(fun[key]))
    || !isRecord(fun.decisions) || !hasNullableNumbers(fun.decisions, DECISION_METRICS.map(([, key]) => key))) {
    throw new Error('invalid drama or decision summary');
  }
  if (!isRecord(fairness) || !valuesMatch(fairness.byAgent, isAgentStats) || !Array.isArray(fairness.byTurnOrderSlot)
    || fairness.byTurnOrderSlot.length !== config.agents.length
    || !fairness.byTurnOrderSlot.every((slot) => isRecord(slot) && isNullableNumber(slot.winRate))) {
    throw new Error('invalid fairness summary');
  }
  const cashKeys = ['bankIn', 'bankOut', 'estateLiquidationIn'] as const;
  if (!hasNumbers(ledger, cashKeys) || !valuesMatch(ledger.categories, (flow) => hasNumbers(flow, cashKeys))) {
    throw new Error('invalid cash ledger');
  }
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
    && Number.isSafeInteger(tile.tileIndex) && typeof tile.name === 'string')
    || ![summary.byTileType, summary.byRegion, summary.byInvestKind].every((group) => valuesMatch(group, isTileStats))) {
    throw new Error('invalid tile summary');
  }
}

export async function readBalanceReport(path: string): Promise<BalanceDiffInput> {
  try {
    const report: unknown = JSON.parse(await readFile(path, 'utf8'));
    validateReport(report);
    return report;
  } catch (error) {
    throw new Error(`Cannot read balance report ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

type MetricValue = number | null | undefined;
type Unit = 'number' | 'rate' | 'roi';
type MetricRow = [label: string, baseline: MetricValue, candidate: MetricValue, unit?: Unit];
const MISSING = '—';
const quantity = (value: number, decimals = 2) => value.toLocaleString('en-US', { maximumFractionDigits: decimals });
const format = (value: MetricValue, unit: Unit = 'number') => {
  if (value == null) return MISSING;
  if (unit === 'rate') return `${quantity(value * 100, 1)}%`;
  return quantity(value) + (unit === 'roi' ? '×' : '');
};
const difference = (baseline: MetricValue, candidate: MetricValue) => baseline == null || candidate == null ? null : candidate - baseline;
function formatDelta(delta: MetricValue, unit: Unit = 'number'): string {
  if (delta == null) return MISSING;
  const magnitude = quantity(Math.abs(delta) * (unit === 'rate' ? 100 : 1), unit === 'rate' ? 1 : 2);
  const sign = magnitude === '0' ? '' : delta < 0 ? '−' : '+';
  return sign + magnitude + (unit === 'rate' ? ' pp' : unit === 'roi' ? '×' : '');
}

const heading = (key: string) => key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (letter) => letter.toUpperCase());
const tableRow = (cells: (string | number)[]) => `| ${cells.map((cell) => String(cell).replaceAll('|', '\\|').replace(/[\r\n]+/g, ' ')).join(' | ')} |`;
const table = (headers: string[], rows: (string | number)[][]) =>
  [tableRow(headers), tableRow(headers.map(() => '---')), ...rows.map(tableRow)].join('\n');
const section = (title: string, ...parts: string[]) => [`## ${title}`, ...parts].join('\n\n');
const metricTable = (rows: MetricRow[], firstHeader = 'Metric') =>
  table([firstHeader, 'Baseline', 'Candidate', 'Δ'], rows.map(([label, baseline, candidate, unit]) =>
    [label, format(baseline, unit), format(candidate, unit), formatDelta(difference(baseline, candidate), unit)]));
const unionKeys = (left: object, right: object) => [...new Set([...Object.keys(left), ...Object.keys(right)])];
const ownEntry = <Value>(entries: Record<string, Value | undefined>, key: string) => Object.hasOwn(entries, key) ? entries[key] : undefined;

function configurationSection(baseline: BalanceDiffInput, candidate: BalanceDiffInput): string {
  const left = baseline.config, right = candidate.config;
  const lineup = (config: BalanceDiffInput['config']) => config.agents.join(', ');
  const settings = (config: BalanceDiffInput['config']) => config.settings.mode === 'endless' ? config.maxSimRounds : MISSING;
  const mismatches = [
    ['study', left.study, right.study],
    ['mode', left.settings.mode, right.settings.mode],
    ['rounds', left.settings.rounds, right.settings.rounds],
    ['lineup', lineup(left), lineup(right)],
    ['endless observation cap', settings(left), settings(right)],
  ].filter(([, before, after]) => before !== after).map(([label]) => label);
  return section('Run configuration', table(['Setting', 'Baseline', 'Candidate'], [
    ['Schema version', baseline.schemaVersion, candidate.schemaVersion],
    ['Study', left.study, right.study], ['Games', left.games, right.games],
    ['Mode', left.settings.mode, right.settings.mode], ['Round setting', left.settings.rounds, right.settings.rounds],
    ['Endless observation cap', settings(left), settings(right)],
    ['Seed', left.seed, right.seed], ['Lineup', lineup(left), lineup(right)],
  ]), ...(mismatches.length ? [`**Comparability warning** — Settings differ for ${mismatches.join(', ')}.`] : []));
}

function pacingSection(left: DiffSummary, right: DiffSummary): string {
  const before = left.fun, after = right.fun;
  return section('Pacing and drama', metricTable([
    ['Completion rate', left.completionRate, right.completionRate, 'rate'],
    ['Last-survivor share', left.outcomes.lastSurvivor / left.games, right.outcomes.lastSurvivor / right.games, 'rate'],
    ['Round-limit share', left.outcomes.roundLimit / left.games, right.outcomes.roundLimit / right.games, 'rate'],
    ['Final round median', left.roundDistribution.median, right.roundDistribution.median],
    ['Final round mean', left.roundDistribution.mean, right.roundDistribution.mean],
    ['First bankruptcy rate', left.firstBankruptcyGames / left.games, right.firstBankruptcyGames / right.games, 'rate'],
    ['First bankruptcy median round', left.firstBankruptcyRound?.median, right.firstBankruptcyRound?.median],
    ['Lead changes/game', before.leadChangesPerGame, after.leadChangesPerGame],
    ['Big swings/game', before.bigSwingsPerGame, after.bigSwingsPerGame],
    ['Garbage time ratio', before.garbageTimeRatio, after.garbageTimeRatio, 'rate'],
    ['Passive turn rate', before.passiveTurnRate, after.passiveTurnRate, 'rate'],
    ['Active-passive turn rate', before.activePassiveTurnRate, after.activePassiveTurnRate, 'rate'],
    ['Skipped turn rate', before.skippedTurnRate, after.skippedTurnRate, 'rate'],
    ...DECISION_METRICS.map(([label, key]): MetricRow => [label, before.decisions[key], after.decisions[key], 'rate']),
  ]));
}

function winRatePValue(left: AgentStats | undefined, right: AgentStats | undefined): string {
  if (!left || !right || left.completedGames < 10 || right.completedGames < 10) return MISSING;
  const pooledRate = (left.wins + right.wins) / (left.completedGames + right.completedGames);
  const error = Math.sqrt(pooledRate * (1 - pooledRate) * (1 / left.completedGames + 1 / right.completedGames));
  const change = Math.abs(right.wins / right.completedGames - left.wins / left.completedGames);
  if (change === 0) return '1.0000';
  const x = change / (error * Math.SQRT2);
  // Abramowitz and Stegun 7.1.26 gives erfc(|z| / √2), the two-sided normal tail.
  const t = 1 / (1 + 0.3275911 * x);
  const p = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429)))) * Math.exp(-x * x);
  return p < 0.0001 ? '<0.0001' : p.toFixed(4);
}

function fairnessSection(left: DiffSummary['fairness'], right: DiffSummary['fairness']): string {
  return section('Agent and position fairness', table(
    ['Agent', 'Baseline win rate', 'Candidate win rate', 'Win rate Δ', 'p-value', 'Mean rank Δ', 'Bankruptcy rate Δ', 'Final net worth Δ'],
    unionKeys(left.byAgent, right.byAgent).map((agent) => {
      const before = ownEntry(left.byAgent, agent), after = ownEntry(right.byAgent, agent);
      return [agent, format(before?.winRate, 'rate'), format(after?.winRate, 'rate'),
        formatDelta(difference(before?.winRate, after?.winRate), 'rate'), winRatePValue(before, after),
        formatDelta(difference(before?.meanRank, after?.meanRank)),
        formatDelta(difference(before?.bankruptcyRate, after?.bankruptcyRate), 'rate'),
        formatDelta(difference(before?.meanFinalNetWorth, after?.meanFinalNetWorth))];
    }),
  ), 'P-values use a two-sided pooled two-proportion z-test with at least 10 completed player-games per agent in each report. The test assumes independent samples. Entries from the same game can be correlated.',
  metricTable(Array.from({ length: Math.max(left.byTurnOrderSlot.length, right.byTurnOrderSlot.length) }, (_, slot) =>
    [`Mover ${slot + 1}`, left.byTurnOrderSlot[slot]?.winRate, right.byTurnOrderSlot[slot]?.winRate, 'rate']), 'Turn order'));
}

const netTableCash = (flow: CashFlow) => flow.bankIn - flow.bankOut + flow.estateLiquidationIn;

function largestChanges<Row extends { shift: number }>(rows: Row[]): Row[] {
  return rows.filter(({ shift }) => shift !== 0).sort((a, b) => Math.abs(b.shift) - Math.abs(a.shift)).slice(0, TOP_MOVERS);
}

function cashSection(left: DiffSummary, right: DiffSummary): string {
  const before = left.ledger, after = right.ledger;
  const categoryRows = unionKeys(before.categories, after.categories).flatMap((category) => {
    const leftFlow = ownEntry(before.categories, category), rightFlow = ownEntry(after.categories, category);
    if (!leftFlow || !rightFlow) return [];
    const baseline = netTableCash(leftFlow) / left.games, candidate = netTableCash(rightFlow) / right.games;
    return [{ category, baseline, candidate, shift: candidate - baseline }];
  });
  const movers = largestChanges(categoryRows);
  return section('Cash ledger per game', metricTable([
    ['Bank in/game', before.bankIn / left.games, after.bankIn / right.games],
    ['Bank out/game', before.bankOut / left.games, after.bankOut / right.games],
    ['Net table cash/game', netTableCash(before) / left.games, netTableCash(after) / right.games],
  ]), 'Net table cash includes estate liquidation.', '### Largest category net cash shifts per game',
  movers.length ? metricTable(movers.map(({ category, baseline, candidate }) => [heading(category), baseline, candidate]), 'Category')
    : 'No comparable category net cash shifts.');
}

function subsystemSection(left: DiffSummary, right: DiffSummary): string {
  const before = left.subsystemRates, after = right.subsystemRates;
  return section('Subsystems', metricTable(SUBSYSTEM_METRICS.map(([label, key]) => [label, before[key], after[key], 'rate']), 'Action pick rate'),
    metricTable(CASINO_VARIANTS.flatMap((variant): MetricRow[] => {
      const leftCasino = before.casino[variant], rightCasino = after.casino[variant];
      const name = heading(variant);
      return [
        [`${name} mean wager`, leftCasino.meanStake, rightCasino.meanStake],
        [`${name} continue rate`, leftCasino.continueRate, rightCasino.continueRate, 'rate'],
        [`${name} net/game`, leftCasino.net / left.games, rightCasino.net / right.games],
      ];
    }), 'Casino metric'));
}

const lowSampleMark = (tile: TileStats | undefined) => tile?.lowSampleEarlyBuyer ? '\\*' : '';
const buyerObservations = (tile: TileStats | undefined) => tile ? quantity(tile.earlyBuyerObservations) + lowSampleMark(tile) : MISSING;
const buyerRate = (rate: MetricValue, tile: TileStats) => rate == null ? MISSING : `${quantity(rate * 100, 1)} pp${lowSampleMark(tile)}`;
const buyerDelta = (delta: MetricValue, baseline: TileStats | undefined, candidate: TileStats | undefined) =>
  formatDelta(delta, 'rate') + (delta == null ? '' : lowSampleMark(baseline) || lowSampleMark(candidate));

function tileGroupTable(label: string, left: Record<string, TileStats | undefined>, right: Record<string, TileStats | undefined>): string {
  return table([label, ...TILE_METRICS.map(([name]) => `${name} Δ`), 'Early-buyer win rate added Δ', 'Baseline → candidate early buyers'],
    unionKeys(left, right).map((key) => {
      const before = ownEntry(left, key), after = ownEntry(right, key);
      return [key, ...TILE_METRICS.map(([, field, unit]) => formatDelta(difference(before?.[field], after?.[field]), unit)),
        buyerDelta(difference(before?.earlyBuyerWinRateAdded, after?.earlyBuyerWinRateAdded), before, after),
        `${buyerObservations(before)} → ${buyerObservations(after)}`];
    }));
}

function tileMoverTable(left: TileRow[], right: TileRow[], field: 'attributedRoi' | 'earlyBuyerWinRateAdded'): string {
  const baselineByTile = new Map(left.map((tile) => [tile.tileIndex, tile]));
  const movers = largestChanges(right.flatMap((candidate) => {
    const baseline = baselineByTile.get(candidate.tileIndex);
    const shift = difference(baseline?.[field], candidate[field]);
    return baseline && shift !== null ? [{ baseline, candidate, shift }] : [];
  }));
  if (!movers.length) return 'No comparable tile shifts.';
  const earlyBuyer = field === 'earlyBuyerWinRateAdded';
  return table(['Tile', 'Baseline', 'Candidate', 'Δ', ...(earlyBuyer ? ['Baseline → candidate early buyers'] : [])],
    movers.map(({ baseline, candidate, shift }) => {
      const label = `${candidate.tileIndex} · ${candidate.name}`;
      return earlyBuyer
        ? [label, buyerRate(baseline[field], baseline), buyerRate(candidate[field], candidate),
          buyerDelta(shift, baseline, candidate), `${buyerObservations(baseline)} → ${buyerObservations(candidate)}`]
        : [label, format(baseline[field], 'roi'), format(candidate[field], 'roi'), formatDelta(shift, 'roi')];
    }));
}

export function markdownDiff(baseline: BalanceDiffInput, candidate: BalanceDiffInput): string {
  const left = baseline.summary, right = candidate.summary;
  return [
    '# Balance report A/B diff',
    'Deltas are candidate minus baseline. A dash indicates unavailable data.',
    configurationSection(baseline, candidate), pacingSection(left, right), fairnessSection(left.fairness, right.fairness),
    cashSection(left, right), subsystemSection(left, right),
    section('Tile groups',
      tileGroupTable('Tile type', left.byTileType, right.byTileType),
      tileGroupTable('Region', left.byRegion, right.byRegion),
      tileGroupTable('Investment kind', left.byInvestKind, right.byInvestKind)),
    section('Largest individual tile shifts',
      '### Attributed ROI', tileMoverTable(left.tiles, right.tiles, 'attributedRoi'),
      '### Early-buyer win rate added', tileMoverTable(left.tiles, right.tiles, 'earlyBuyerWinRateAdded'),
      'An asterisk marks low-sample early-buyer figures (fewer than 20 observations).'),
  ].join('\n\n') + '\n';
}

export function diffSummary(baseline: BalanceDiffInput, candidate: BalanceDiffInput): string {
  const left = baseline.summary, right = candidate.summary;
  const cashShift = netTableCash(right.ledger) / right.games - netTableCash(left.ledger) / left.games;
  return `Completion ${formatDelta(right.completionRate - left.completionRate, 'rate')} · final round median ${formatDelta(right.roundDistribution.median - left.roundDistribution.median)} · net table cash/game ${formatDelta(cashShift)}`;
}
