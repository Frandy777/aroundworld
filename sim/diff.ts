import { DEFAULT_MATCH, resolveMatch, type BoardRuntime } from '../src/shared/match.ts';
import { DECISION_METRICS, SUBSYSTEM_METRICS, TILE_METRICS, type BalanceDiffInput, type CashFlow, type DiffGame, type TileStats } from './diff-input.ts';
import { boardCapabilities, boardPacing, CASINO_VARIANTS, earlyBuyerSample, SKIP_CAUSES, sum, tileGroupIndicesFor, type BoardCapabilities } from './measures.ts';
import type { LedgerCategory } from './types.ts';
import { benjaminiHochberg, compareMedians, compareRatios, formatPValue, MIN_TEST_GAMES, uniformityChiSquare, type ComparisonResult, type RatioSample } from './stats.ts';
import { evaluateScorecard, markdownScorecardDiff, markdownTable as table } from './targets.ts';

export { readBalanceReport, type BalanceDiffInput } from './diff-input.ts';

type MetricValue = number | null | undefined;
type Unit = 'number' | 'rate' | 'roi';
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
const section = (title: string, ...parts: string[]) => [`## ${title}`, ...parts].join('\n\n');
const unionKeys = (left: object, right: object) => [...new Set([...Object.keys(left), ...Object.keys(right)])];
const ownEntry = <Value>(entries: Record<string, Value | undefined>, key: string) => Object.hasOwn(entries, key) ? entries[key] : undefined;

function configurationSection(baseline: BalanceDiffInput, candidate: BalanceDiffInput, paired: boolean): string {
  const left = baseline.config, right = candidate.config;
  const lineup = (config: BalanceDiffInput['config']) => config.agents.join(', ');
  const settings = (config: BalanceDiffInput['config']) => config.settings.mode === 'endless' ? config.maxSimRounds : MISSING;
  const boardRows = [
    ['Map', left.settings.mapId, right.settings.mapId],
    ['DLCs', left.settings.dlcs.join(', ') || 'none', right.settings.dlcs.join(', ') || 'none'],
  ];
  const mismatches = [
    ...boardRows,
    ['study', left.study, right.study],
    ['mode', left.settings.mode, right.settings.mode],
    ['rounds', left.settings.rounds, right.settings.rounds],
    ['lineup', lineup(left), lineup(right)],
    ['endless observation cap', settings(left), settings(right)],
  ].filter(([, before, after]) => before !== after).map(([label]) => label);
  return section('Run configuration', table(['Setting', 'Baseline', 'Candidate'], [
    ['Schema version', baseline.schemaVersion, candidate.schemaVersion],
    ...(['label', 'gitSha'] as const).flatMap((key) => {
      const before = baseline.meta?.[key], after = candidate.meta?.[key];
      return before || after ? [[key === 'label' ? 'Label' : 'Git SHA', before ?? MISSING, after ?? MISSING]] : [];
    }),
    ['Study', left.study, right.study], ['Games', left.games, right.games],
    ...boardRows,
    ['Mode', left.settings.mode, right.settings.mode], ['Round setting', left.settings.rounds, right.settings.rounds],
    ['Endless observation cap', settings(left), settings(right)],
    ['Seed', left.seed, right.seed], ['Lineup', lineup(left), lineup(right)],
  ]), paired ? `Statistical mode: Paired by game seed (CRN, n = ${left.games})`
    : `Statistical mode: Unpaired (independent games, ${left.games} vs ${right.games})`, ...(mismatches.length ? [`**Comparability warning** — Settings differ for ${mismatches.join(', ')}.`] : []));
}

function flattenParameters(value: object, prefix = ''): Record<string, number> {
  return Object.fromEntries(Object.entries(value).flatMap(([key, field]: [string, number | object]) => {
    const path = prefix + key;
    return typeof field === 'number' ? [[path, field]] : Object.entries(flattenParameters(field, path + '.'));
  }));
}

export function balanceParameterChanges(baseline: BalanceDiffInput, candidate: BalanceDiffInput) {
  if (!baseline.meta?.balance || !candidate.meta?.balance) return null;
  const left = flattenParameters(baseline.meta.balance), right = flattenParameters(candidate.meta.balance);
  return unionKeys(left, right).sort().flatMap((parameter) => {
    const before = ownEntry(left, parameter), after = ownEntry(right, parameter);
    return before === after ? [] : [{ parameter, before, after }];
  });
}

function parameterSection(baseline: BalanceDiffInput, candidate: BalanceDiffInput): string {
  const changes = balanceParameterChanges(baseline, candidate);
  if (!changes) return section('Balance parameter diff', 'A balance snapshot is missing from one or both reports.');
  if (!changes.length) return section('Balance parameter diff', 'No balance parameter changes.');
  return section('Balance parameter diff', table(['Parameter', 'Baseline', 'Candidate', 'Δ'],
    changes.map(({ parameter, before, after }) => {
      const delta = difference(before, after);
      const change = delta === null ? MISSING : `${delta > 0 ? '+' : ''}${Number(delta.toPrecision(15))}`;
      return [parameter, before ?? MISSING, after ?? MISSING, change];
    })));
}

const lowSampleMark = (tile: TileStats | undefined) => tile?.lowSampleEarlyBuyer ? '\\*' : '';
const buyerObservations = (tile: TileStats | undefined) => tile ? quantity(tile.earlyBuyerObservations) + lowSampleMark(tile) : MISSING;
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

const TOP_MOVERS = 10;
const CORE_P = 0.05;
const FAMILY_Q = 0.10;
const isSignificant = (pValue: number | null, threshold: number) => pValue !== null && pValue < threshold;
const formatP = formatPValue;
const perGame = (num: number): RatioSample => ({ num, den: 1 });
const noObservation: RatioSample = { num: 0, den: 0 };
const pickRate = ({ picks, opportunities }: { picks: number; opportunities: number }): RatioSample => ({ num: picks, den: opportunities });
const netTableCash = (flow: CashFlow) => flow.bankIn - flow.bankOut + flow.estateLiquidationIn;
export function headlineHeaders(board: BoardRuntime = DEFAULT_MATCH.board): string[] {
  const pacing = boardPacing(board);
  return ['Completion', `Last survivor <=${pacing.lastSurvivorMilestones[1]}r`, 'Final round median', 'First bankruptcy rate',
    'Active-passive', `R${pacing.earlyEndRound} / R${pacing.postExpansionRound} cash`, 'City peak Lv', 'Garbage time', 'Lead changes/game', 'Net table cash/game'];
}
export const HEADLINE_METRICS = headlineHeaders(DEFAULT_MATCH.board);
export function headlineMetrics({ config, summary, games }: BalanceDiffInput): string[] {
  const pacing = boardPacing(resolveMatch(config.settings).board);
  const targetMilestone = pacing.lastSurvivorMilestones[1];
  const lastSurvivorRate = summary.lastSurvivorByRound?.find(({ maxRounds }) => maxRounds === targetMilestone)?.rate
    ?? summary.lastSurvivorByRound?.at(-1)?.rate
    ?? (games?.length ? games.filter((game) => game.outcome === 'lastSurvivor' && game.finalRound <= targetMilestone).length / games.length : null);
  const cashAtRound = (round: number) => summary.roundCurves?.find((slice) => slice.round === round)?.meanCash;
  const earlyCash = cashAtRound(pacing.earlyEndRound), midCash = cashAtRound(pacing.postExpansionRound);
  return [
    format(summary.completionRate, 'rate'), format(lastSurvivorRate, 'rate'), format(summary.roundDistribution.median),
    format(summary.firstBankruptcyGames / summary.games, 'rate'), format(summary.fun.activePassiveTurnRate, 'rate'),
    earlyCash == null && midCash == null ? MISSING : `${format(earlyCash)} / ${format(midCash)}`,
    format(ownEntry(summary.byTileType, 'city')?.meanPeakLevel), format(summary.fun.garbageTimeRatio, 'rate'),
    format(summary.fun.leadChangesPerGame), format(netTableCash(summary.ledger) / summary.games),
  ];
}
const sameList = (left: readonly string[], right: readonly string[]) =>
  left.length === right.length && left.every((value, index) => value === right[index]);

const sameBoard = (left: BalanceDiffInput, right: BalanceDiffInput) =>
  left.config.settings.mapId === right.config.settings.mapId && sameList(left.config.settings.dlcs, right.config.settings.dlcs);

export function detectPairing(baseline: BalanceDiffInput, candidate: BalanceDiffInput): boolean {
  const left = baseline.config, right = candidate.config;
  const baselineGames = baseline.games, candidateGames = candidate.games;
  return baselineGames !== undefined && candidateGames !== undefined && baselineGames.length === candidateGames.length
    && sameBoard(baseline, candidate) && left.study === right.study && left.settings.mode === right.settings.mode && left.settings.rounds === right.settings.rounds
    && left.seed === right.seed && sameList(left.agents, right.agents)
    && baselineGames.every((game, index) => {
      const other = candidateGames[index];
      return game.gameIndex === other.gameIndex && game.seed === other.seed && sameList(game.agentsBySeat, other.agentsBySeat);
    });
}

type Metric = { label: string; unit: Unit; result: ComparisonResult; qValue?: number | null; earlyBuyers?: string };
type SummaryValue = (report: BalanceDiffInput) => MetricValue;
type GameSample = (game: DiffGame, report: BalanceDiffInput) => RatioSample;
type GameValue = (game: DiffGame) => number | null;

function comparisons(baseline: BalanceDiffInput, candidate: BalanceDiffInput, paired: boolean) {
  const withSummaryFallback = (result: ComparisonResult, summaryValue: SummaryValue): ComparisonResult => {
    if (baseline.games && candidate.games) return result;
    const before = baseline.games ? result.baseline : summaryValue(baseline) ?? null;
    const after = candidate.games ? result.candidate : summaryValue(candidate) ?? null;
    return { ...result, baseline: before, candidate: after, delta: difference(before, after) };
  };
  return {
    ratio(label: string, unit: Unit, summaryValue: SummaryValue, sample: GameSample, offset?: number): Metric {
      const result = compareRatios(
        baseline.games?.map((game) => sample(game, baseline)) ?? [],
        candidate.games?.map((game) => sample(game, candidate)) ?? [], paired, { offset });
      return { label, unit, result: withSummaryFallback(result, summaryValue) };
    },
    median(label: string, summaryValue: SummaryValue, value: GameValue): Metric {
      const result = compareMedians(baseline.games?.map(value) ?? [], candidate.games?.map(value) ?? [], paired);
      return { label, unit: 'number', result: withSummaryFallback(result, summaryValue) };
    },
  };
}

type Comparisons = ReturnType<typeof comparisons>;

function interval(metric: Metric): string {
  const ci = metric.result.ci95;
  return ci === null ? MISSING : `${formatDelta(ci.low, metric.unit)} to ${formatDelta(ci.high, metric.unit)}`;
}

function metricTable(metrics: readonly Metric[], firstHeader = 'Metric', options?: { fdr?: boolean; earlyBuyers?: boolean; addedRate?: boolean }): string {
  return table([firstHeader, 'Baseline', 'Candidate', 'Δ', '95% CI', 'p-value',
    ...(options?.fdr ? ['q (FDR)'] : []), ...(options?.earlyBuyers ? ['Baseline → candidate early buyers'] : [])],
  metrics.map((metric) => {
    const { label, unit, result, qValue, earlyBuyers } = metric;
    const point = (value: number | null) => options?.addedRate && value !== null ? `${quantity(value * 100, 1)} pp` : format(value, unit);
    return [label, point(result.baseline), point(result.candidate), formatDelta(result.delta, unit), interval(metric), formatP(result.pValue),
      ...(options?.fdr ? [formatP(qValue ?? null)] : []), ...(options?.earlyBuyers ? [earlyBuyers ?? MISSING] : [])];
  }));
}

function pacingMetrics(compare: Comparisons): Metric[] {
  const turns = (game: DiffGame) => sum(game.players.map((player) => player.turns));
  const decisions = (game: DiffGame, key: keyof DiffGame['decisions'][string]) =>
    sum(Object.values(game.decisions).map((totals) => totals[key]));
  return [
    compare.ratio('Completion rate', 'rate', ({ summary }) => summary.completionRate, (game) => perGame(Number(game.outcome !== 'truncated'))),
    compare.ratio('Last-survivor share', 'rate', ({ summary }) => summary.outcomes.lastSurvivor / summary.games,
      (game) => perGame(Number(game.outcome === 'lastSurvivor'))),
    compare.ratio('Round-limit share', 'rate', ({ summary }) => summary.outcomes.roundLimit / summary.games,
      (game) => perGame(Number(game.outcome === 'roundLimit'))),
    compare.median('Final round median', ({ summary }) => summary.roundDistribution.median, (game) => game.finalRound),
    compare.ratio('Final round mean', 'number', ({ summary }) => summary.roundDistribution.mean, (game) => perGame(game.finalRound)),
    compare.ratio('First bankruptcy rate', 'rate', ({ summary }) => summary.firstBankruptcyGames / summary.games,
      (game) => perGame(Number(game.firstBankruptcyRound !== null))),
    compare.median('First bankruptcy median round', ({ summary }) => summary.firstBankruptcyRound?.median, (game) => game.firstBankruptcyRound),
    compare.ratio('Lead changes/game', 'number', ({ summary }) => summary.fun.leadChangesPerGame, (game) => perGame(game.leadChanges)),
    compare.ratio('Big swings/game', 'number', ({ summary }) => summary.fun.bigSwingsPerGame, (game) => perGame(game.bigSwings)),
    compare.ratio('Garbage time ratio', 'rate', ({ summary }) => summary.fun.garbageTimeRatio,
      (game) => game.outcome === 'truncated' ? noObservation : { num: game.garbageRounds ?? 0, den: game.finalRound }),
    compare.ratio('Passive turn rate', 'rate', ({ summary }) => summary.fun.passiveTurnRate,
      (game) => ({ num: sum(game.players.map((player) => player.passiveTurns)), den: turns(game) })),
    compare.ratio('Active-passive turn rate', 'rate', ({ summary }) => summary.fun.activePassiveTurnRate,
      (game) => game.players.some((player) => player.activeTurns === undefined || player.activePassiveTurns === undefined)
        ? noObservation : { num: sum(game.players.map((player) => player.activePassiveTurns!)),
          den: sum(game.players.map((player) => player.activeTurns!)) }),
    compare.ratio('Skipped turn rate', 'rate', ({ summary }) => summary.fun.skippedTurnRate,
      (game) => ({ num: sum(game.players.map((player) => sum(SKIP_CAUSES.map((cause) => player.skips[cause])))), den: turns(game) })),
    compare.ratio('Nontrivial decisions/game', 'number', ({ summary }) => summary.fun.nontrivialDecisionsPerGame,
      (game) => perGame(decisions(game, 'nontrivial'))),
    ...DECISION_METRICS.map(([label, field, numerator]) => compare.ratio(label, 'rate', ({ summary }) => summary.fun.decisions[field],
      (game) => ({ num: decisions(game, numerator), den: decisions(game, 'probed') }))),
  ];
}

function agentSample(game: DiffGame, agent: string, field: 'winRate' | 'meanRank' | 'bankruptcyRate' | 'meanFinalNetWorth'): RatioSample {
  let num = 0, den = 0;
  for (const [index, { player, netWorth }] of game.finalRank.entries()) {
    if (game.agentsBySeat[player] !== agent) continue;
    if ((field === 'winRate' || field === 'meanRank') && game.outcome === 'truncated') continue;
    den++;
    switch (field) {
      case 'winRate': num += Number(index === 0); break;
      case 'meanRank': num += index + 1; break;
      case 'bankruptcyRate': num += Number(Boolean(game.bankruptRounds[player])); break;
      case 'meanFinalNetWorth': num += netWorth; break;
    }
  }
  return { num, den };
}

function slotSample(game: DiffGame, slot: number): RatioSample {
  if (game.outcome === 'truncated' || slot >= game.turnOrder.length) return noObservation;
  return perGame(Number(game.turnOrder[slot] === game.finalRank[0].player));
}

function turnOrderUniformity(report: BalanceDiffInput): string {
  const games = report.games;
  if (!games) return MISSING;
  const test = uniformityChiSquare(report.config.agents.map((_, slot) => {
    const samples = games.map((game) => slotSample(game, slot));
    return { count: sum(samples.map(({ num }) => num)), weight: sum(samples.map(({ den }) => den)) };
  }));
  return test ? `χ²(${test.df}) = ${quantity(test.statistic)}, p = ${formatP(test.pValue)}` : 'fewer than five expected wins per slot';
}

function fairnessMetrics(compare: Comparisons, baseline: BalanceDiffInput, candidate: BalanceDiffInput) {
  const agentFields = [
    ['Win rate', 'winRate', 'rate'], ['Mean rank', 'meanRank', 'number'],
    ['Bankruptcy rate', 'bankruptcyRate', 'rate'], ['Final net worth', 'meanFinalNetWorth', 'number'],
  ] as const;
  const agentMetrics = unionKeys(baseline.summary.fairness.byAgent, candidate.summary.fairness.byAgent).flatMap((agent) =>
    agentFields.map(([label, field, unit]) => compare.ratio(`${agent} · ${label}`, unit,
      ({ summary }) => ownEntry(summary.fairness.byAgent, agent)?.[field], (game) => agentSample(game, agent, field))));
  const slots = Math.max(baseline.config.agents.length, candidate.config.agents.length);
  const slotMetrics = Array.from({ length: slots }, (_, slot) => compare.ratio(`Mover ${slot + 1}`, 'rate',
    ({ summary }) => summary.fairness.byTurnOrderSlot[slot]?.winRate, (game) => slotSample(game, slot)));
  return { agentMetrics, slotMetrics };
}

const hasCashFlow = (flow: CashFlow) => flow.bankIn !== 0 || flow.bankOut !== 0 || flow.estateLiquidationIn !== 0;

function cashMetrics(
  compare: Comparisons, baseline: BalanceDiffInput, candidate: BalanceDiffInput,
  leftCaps: BoardCapabilities, rightCaps: BoardCapabilities,
) {
  const overall = [
    ['Bank in/game', (flow: CashFlow) => flow.bankIn],
    ['Bank out/game', (flow: CashFlow) => flow.bankOut],
    ['Net table cash/game', netTableCash],
  ] as const;
  const totals = overall.map(([label, value]) => compare.ratio(label, 'number',
    ({ summary }) => value(summary.ledger) / summary.games, (game) => perGame(value(game.ledger))));
  const categories = unionKeys(baseline.summary.ledger.categories, candidate.summary.ledger.categories).flatMap((category) => {
    const flow = ({ summary }: BalanceDiffInput) => ownEntry(summary.ledger.categories, category);
    const leftFlow = flow(baseline), rightFlow = flow(candidate);
    if (!leftFlow || !rightFlow) return [];
    const active = leftCaps.ledgerCategories.has(category as LedgerCategory) || rightCaps.ledgerCategories.has(category as LedgerCategory);
    if (!active && !hasCashFlow(leftFlow) && !hasCashFlow(rightFlow)) return [];
    return [compare.ratio(heading(category), 'number', (report) => netTableCash(flow(report)!) / report.summary.games,
      (game) => {
        const entry = ownEntry(game.ledger.categories, category);
        return perGame(entry ? netTableCash(entry) : 0);
      })];
  });
  return { totals, categories: adjustFamily(categories) };
}

function subsystemActive(capabilities: BoardCapabilities, action: typeof SUBSYSTEM_METRICS[number][2]): boolean {
  switch (action) {
    case 'voluntaryMortgage': case 'deposits': return capabilities.bank;
    case 'redeem': return capabilities.mortgageable;
    case 'mortgagedBuyout': return capabilities.mortgagedBuyout;
    case 'militaryStrike': return capabilities.militaryStrike;
    case 'redraw': return capabilities.mediaRedraw;
    case 'bail': return capabilities.bail;
  }
}

function subsystemMetrics(
  compare: Comparisons, baseline: BalanceDiffInput, candidate: BalanceDiffInput,
  leftCaps: BoardCapabilities, rightCaps: BoardCapabilities,
) {
  const actions = SUBSYSTEM_METRICS.filter(([, field, action]) =>
    subsystemActive(leftCaps, action) || subsystemActive(rightCaps, action)
    || baseline.summary.subsystemRates[field] !== null || candidate.summary.subsystemRates[field] !== null,
  ).map(([label, field, action]) => compare.ratio(label, 'rate',
    ({ summary }) => summary.subsystemRates[field], (game) => {
      const { deposits } = game.subsystems;
      return field === 'depositEarlyWithdrawalRate'
        ? { num: deposits.earlyWithdrawals, den: deposits.picks } : pickRate(game.subsystems[action]);
    }));
  const casino = CASINO_VARIANTS.filter((variant) =>
    leftCaps.casinoVariants.includes(variant) || rightCaps.casinoVariants.includes(variant)
    || baseline.summary.subsystemRates.casino[variant].meanStake !== null || candidate.summary.subsystemRates.casino[variant].meanStake !== null,
  ).flatMap((variant) => {
    const name = heading(variant);
    return [
      compare.ratio(`${name} mean wager`, 'number', ({ summary }) => summary.subsystemRates.casino[variant].meanStake,
        ({ subsystems }) => ({ num: subsystems.casino[variant].totalWagered, den: subsystems.casino[variant].bets })),
      compare.ratio(`${name} continue rate`, 'rate', ({ summary }) => summary.subsystemRates.casino[variant].continueRate,
        ({ subsystems }) => pickRate(subsystems.casino[variant].continue)),
      compare.ratio(`${name} net/game`, 'number', ({ summary }) => summary.subsystemRates.casino[variant].net / summary.games,
        ({ subsystems }) => perGame(subsystems.casino[variant].totalPayouts - subsystems.casino[variant].totalStakes)),
    ];
  });
  return { actions, casino };
}

const ATTRIBUTION_METRICS = [
  ['Revenue/game', 'meanRevenuePerGame', 'number'],
  ['Attributed ROI', 'attributedRoi', 'roi'],
  ['Early-buyer win rate added', 'earlyBuyerWinRateAdded', 'rate'],
] as const;
type AttributionMetric = typeof ATTRIBUTION_METRICS[number];

function attributionSample(game: DiffGame, indices: readonly number[], field: AttributionMetric[1]): RatioSample {
  let num = 0, den = 0;
  for (const index of indices) {
    const tile = game.tiles[index];
    switch (field) {
      case 'meanRevenuePerGame': num += tile.revenue; break;
      case 'attributedRoi': num += tile.revenue + tile.indirectValue; den += tile.capitalInvested; break;
      case 'earlyBuyerWinRateAdded': {
        const sample = earlyBuyerSample(game, tile.earlyBuyers);
        num += sample.num;
        den += sample.den;
        break;
      }
    }
  }
  return { num, den: field === 'meanRevenuePerGame' ? 1 : den };
}

function attributionMetric(compare: Comparisons, [name, field, unit]: AttributionMetric, label: string,
  tile: (report: BalanceDiffInput) => TileStats | undefined, indices: (report: BalanceDiffInput) => readonly number[], offset?: number): Metric {
  return compare.ratio(label, unit, (report) => tile(report)?.[field], (game, report) => {
    const sample = attributionSample(game, indices(report), field);
    // Runs with different player counts have different equal-chance baselines.
    return name === 'Early-buyer win rate added' && offset === undefined
      ? { num: sample.num - sample.den / report.config.agents.length, den: sample.den } : sample;
  }, name === 'Early-buyer win rate added' ? offset : undefined);
}

const GROUPS = [['Tile type', 'byTileType'], ['Region', 'byRegion'], ['Investment kind', 'byInvestmentKind']] as const;

function attributionFamilies(compare: Comparisons, baseline: BalanceDiffInput, candidate: BalanceDiffInput) {
  const offset = baseline.config.agents.length === candidate.config.agents.length ? 1 / baseline.config.agents.length : undefined;
  const beforeGroups = tileGroupIndicesFor(resolveMatch(baseline.config.settings).board);
  const afterGroups = tileGroupIndicesFor(resolveMatch(candidate.config.settings).board);
  const groups = ATTRIBUTION_METRICS.map((definition) => adjustFamily(GROUPS.flatMap(([label, group]) =>
    unionKeys(baseline.summary[group], candidate.summary[group]).flatMap((key) => {
      const lookup = ({ summary }: BalanceDiffInput) => ownEntry(summary[group], key);
      if (!lookup(baseline) || !lookup(candidate)) return [];
      const before = beforeGroups[group](key), after = afterGroups[group](key);
      return before.length && after.length
        ? [attributionMetric(compare, definition, `${label} · ${key}`, lookup, (report) => report === baseline ? before : after, offset)] : [];
    }))));
  if (!sameBoard(baseline, candidate)) return { groups, tiles: null };
  const baselineTiles = new Map(baseline.summary.tiles.map((tile) => [tile.tileIndex, tile]));
  const tiles = ATTRIBUTION_METRICS.slice(1).map((definition) => adjustFamily(candidate.summary.tiles.flatMap((after) => {
    const before = baselineTiles.get(after.tileIndex);
    if (!before) return [];
    const metric = attributionMetric(compare, definition, `${after.tileIndex} · ${after.name}`,
      (report) => report === baseline ? before : after, () => [after.tileIndex], offset);
    return [{ ...metric, earlyBuyers: `${buyerObservations(before)} → ${buyerObservations(after)}` }];
  })));
  return { groups, tiles };
}

function adjustFamily(metrics: readonly Metric[]): Metric[] {
  const adjusted = benjaminiHochberg(metrics.map(({ result }) => result.pValue));
  return metrics.map((metric, index) => ({ ...metric, qValue: adjusted[index] }));
}

function significantFamily(metrics: readonly Metric[]): Metric[] {
  return metrics.filter(({ qValue }) => isSignificant(qValue ?? null, FAMILY_Q))
    .sort((left, right) => left.qValue! - right.qValue! || left.result.pValue! - right.result.pValue!);
}

function largestShifts(metrics: readonly Metric[]): Metric[] {
  return metrics.filter(({ result }) => result.delta !== null && result.delta !== 0)
    .sort((left, right) => Math.abs(right.result.delta!) - Math.abs(left.result.delta!)).slice(0, TOP_MOVERS);
}

function familySummary(metrics: readonly Metric[], label: 'tiles' | 'categories'): string {
  const rawCount = metrics.filter(({ result }) => isSignificant(result.pValue, CORE_P)).length;
  const activeCount = metrics.filter(({ result }) =>
    result.effectiveBaselineGames >= MIN_TEST_GAMES && result.effectiveCandidateGames >= MIN_TEST_GAMES).length;
  const active = label === 'tiles' ? `, ${activeCount} had >= ${MIN_TEST_GAMES} active games in both runs` : '';
  return `Across ${metrics.length} ${label}: ${significantFamily(metrics).length} passed FDR q < 0.10, ${rawCount} had raw p < 0.05${active}.`;
}

function tileMoverSection(metrics: readonly Metric[], earlyBuyers: boolean): string {
  const significant = significantFamily(metrics);
  const largest = largestShifts(metrics);
  const options = { fdr: true, earlyBuyers, addedRate: earlyBuyers };
  return [
    familySummary(metrics, 'tiles'),
    ...(significant.length ? ['#### Statistically significant shifts (FDR q < 0.10)', metricTable(significant, 'Tile', options)] : []),
    '#### Top 10 largest shifts by |Δ|', largest.length ? metricTable(largest, 'Tile', options) : 'No nonzero tile shifts.',
  ].join('\n\n');
}

function significantShifts(core: [string, Metric[]][], families: [string, Metric[]][]): string {
  const shifted = (group: string, metric: Metric) => [
    group, metric.label, formatDelta(metric.result.delta, metric.unit), interval(metric), formatP(metric.result.pValue), formatP(metric.qValue ?? null),
  ];
  const rows = [
    ...core.flatMap(([group, metrics]) => metrics.filter(({ result }) => isSignificant(result.pValue, CORE_P)).map((metric) => shifted(group, metric))),
    ...families.flatMap(([group, metrics]) => significantFamily(metrics).map((metric) => shifted(group, metric))),
  ];
  return section('Significant shifts at a glance', rows.length
    ? table(['Section', 'Metric', 'Δ', '95% CI', 'p-value', 'q (FDR)'], rows)
    : 'No statistically significant shifts detected (core metrics p < 0.05; multi-test families FDR q < 0.10).');
}

export function markdownDiff(baseline: BalanceDiffInput, candidate: BalanceDiffInput): string {
  const paired = detectPairing(baseline, candidate);
  const compare = comparisons(baseline, candidate, paired);
  const pacing = pacingMetrics(compare);
  const { agentMetrics, slotMetrics } = fairnessMetrics(compare, baseline, candidate);
  const leftCaps = boardCapabilities(resolveMatch(baseline.config.settings, baseline.meta?.paramsOverrides ?? undefined));
  const rightCaps = boardCapabilities(resolveMatch(candidate.config.settings, candidate.meta?.paramsOverrides ?? undefined));
  const { totals, categories } = cashMetrics(compare, baseline, candidate, leftCaps, rightCaps);
  const { actions, casino } = subsystemMetrics(compare, baseline, candidate, leftCaps, rightCaps);
  const { groups, tiles } = attributionFamilies(compare, baseline, candidate);
  const significantCategories = significantFamily(categories);
  const largestCategories = largestShifts(categories);
  return [
    '# Balance report A/B diff',
    'Deltas are candidate minus baseline. A dash indicates unavailable data.',
    configurationSection(baseline, candidate, paired),
    parameterSection(baseline, candidate),
    markdownScorecardDiff(evaluateScorecard(baseline), evaluateScorecard(candidate)),
    significantShifts([
      ['Pacing and drama', pacing], ['Agent fairness', agentMetrics], ['Turn order', slotMetrics],
      ['Cash ledger', totals], ['Subsystems', actions], ['Casino', casino],
    ], [
      ['Cash categories', categories],
      ...ATTRIBUTION_METRICS.map(([name], index): [string, Metric[]] => [`Tile groups · ${name}`, groups[index]]),
      ...(tiles ?? []).map((metrics, index): [string, Metric[]] => [`Tiles · ${ATTRIBUTION_METRICS[index + 1][0]}`, metrics]),
    ]),
    section('Pacing and drama', metricTable(pacing)),
    section('Agent and position fairness', metricTable(agentMetrics, 'Agent · Metric'), metricTable(slotMetrics, 'Turn order'),
      `Turn-order win uniformity (Pearson χ²). Baseline — ${turnOrderUniformity(baseline)}. Candidate — ${turnOrderUniformity(candidate)}.`),
    section('Cash ledger per game', metricTable(totals), 'Net table cash includes estate liquidation.',
      familySummary(categories, 'categories'),
      ...(significantCategories.length
        ? ['### Significant category shifts (FDR q < 0.10)', metricTable(significantCategories, 'Category', { fdr: true })] : []),
      '### Largest category net cash shifts per game', largestCategories.length ? metricTable(largestCategories, 'Category', { fdr: true }) : 'No nonzero category net cash shifts.'),
    section('Subsystems',
      ...(actions.length ? [metricTable(actions, 'Action pick rate')] : []),
      ...(casino.length ? [metricTable(casino, 'Casino metric')] : [])),
    section('Tile groups',
      ...GROUPS.map(([label, key]) => tileGroupTable(label, baseline.summary[key], candidate.summary[key])),
      '### Tile group attribution significance',
      ...ATTRIBUTION_METRICS.map(([name, field], index) => `#### ${name}\n\n${metricTable(groups[index], 'Group',
        { fdr: true, addedRate: field === 'earlyBuyerWinRateAdded' })}`)),
    tiles ? section('Largest individual tile shifts',
      '### Attributed ROI', tileMoverSection(tiles[0], false),
      '### Early-buyer win rate added', tileMoverSection(tiles[1], true),
      'An asterisk marks fewer than 20 early-buyer observations.')
      : section('Largest individual tile shifts', 'Skipped because tile indices can refer to different tiles across maps or DLCs.'),
    section('Statistical methodology',
      `Ratio estimates pool the numerator and denominator across games. Intervals and two-sided t-tests use game-level ratio influences. Pairing requires matching study, map, DLCs, mode, round setting, run seed, lineup, and game-by-game indices, seeds, and seating. Independent runs use Welch degrees of freedom. Each run needs at least ${MIN_TEST_GAMES} games with a positive denominator (or an observed value for medians).`,
      'Median differences use percentile intervals from 2,000 fixed-seed game-level bootstrap replicates. Rank-test p-values use the normal approximation with tie adjustment. Fully observed pairs use the Wilcoxon signed-rank test. Independent or conditionally observed values use the Mann–Whitney U test.',
      'Win uniformity compares wins with expected counts proportional to completed seats and requires at least five expected wins per slot. Early-buyer win rate added subtracts each run’s equal-chance win rate.',
      'Core metrics use raw p-values. Benjamini–Hochberg adjusts tested p-values separately for cash categories, for each attribution metric across all tile groups, and for each attribution metric across all individual tiles. Intervals are pointwise.'),
  ].join('\n\n') + '\n';
}
export function diffSummary(baseline: BalanceDiffInput, candidate: BalanceDiffInput): string {
  const left = baseline.summary, right = candidate.summary;
  const cashShift = netTableCash(right.ledger) / right.games - netTableCash(left.ledger) / left.games;
  return `Completion ${formatDelta(right.completionRate - left.completionRate, 'rate')} · final round median ${formatDelta(right.roundDistribution.median - left.roundDistribution.median)} · net table cash/game ${formatDelta(cashShift)}`;
}
