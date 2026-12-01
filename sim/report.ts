import { INVEST, REGIONS, TILES, type InvestKind, type RegionKey } from '../src/shared/data.ts';
import { emptyDecisions, emptyLedger, emptySubsystems, LEDGER_CATEGORIES, LEDGER_FLOW_KEYS, type AgentSpec, type BalanceReport, type BatchTelemetry, type DecisionBalance, type DecisionTotals, type Fairness, type GameTelemetry, type PromptKind, type RateCounts, type SimConfig, type SubsystemRates, type Subsystems, type TileBalance } from './types.ts';

const CURVE_ROUNDS = [1, 10, 20, 30, 50, 75, 100, 125, 150, 175, 200, 250, 300];
const DRAMA_ROUNDS = [20, 50, 100, 150, 200, 250];
const TILE_TYPES = ['city', 'special', 'invest', 'public'] as const;
const CASINO_VARIANTS = ['lucky', 'stakes'] as const;
const SKIP_CAUSES = ['jail', 'party', 'stay'] as const;
const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);
const ratio = (numerator: number, denominator: number) => denominator ? numerator / denominator : null;
const rate = ({ picks, opportunities }: RateCounts) => ratio(picks, opportunities);

function keyed<Key extends string, Value>(keys: readonly Key[], value: (key: Key) => Value): Record<Key, Value> {
  return Object.fromEntries(keys.map((key) => [key, value(key)])) as Record<Key, Value>;
}

function addNumbers<Key extends string>(target: Record<Key, number>, source: Record<Key, number>, keys: readonly Key[]): void {
  for (const key of keys) target[key] += source[key];
}

function distribution(values: number[]) {
  const sorted = [...values].sort((left, right) => left - right);
  const quantile = (fraction: number) => {
    const position = (sorted.length - 1) * fraction, lower = Math.floor(position);
    return sorted[lower] + (sorted[Math.ceil(position)] - sorted[lower]) * (position - lower);
  };
  return { min: quantile(0), p10: quantile(0.1), p25: quantile(0.25), median: quantile(0.5), mean: sum(values) / values.length,
    p75: quantile(0.75), p90: quantile(0.9), max: quantile(1) };
}

interface FairnessCounts { games: number; completedGames: number; wins: number; rankSum: number; bankruptcies: number; netWorthSum: number }
const fairnessCounts = (): FairnessCounts => ({ games: 0, completedGames: 0, wins: 0, rankSum: 0, bankruptcies: 0, netWorthSum: 0 });

function recordFairness(counts: FairnessCounts, game: GameTelemetry, playerIndex: number, rank: number, worth: number): void {
  counts.games++;
  counts.netWorthSum += worth;
  if (game.bankruptRounds[playerIndex]) counts.bankruptcies++;
  if (game.outcome === 'truncated') return;
  counts.completedGames++;
  counts.rankSum += rank;
  if (rank === 1) counts.wins++;
}

function fairness(counts: FairnessCounts): Fairness {
  return {
    games: counts.games, completedGames: counts.completedGames, wins: counts.wins,
    winRate: ratio(counts.wins, counts.completedGames), meanRank: ratio(counts.rankSum, counts.completedGames),
    bankruptcyRate: counts.bankruptcies / counts.games, meanFinalNetWorth: counts.netWorthSum / counts.games,
  };
}

function decisionBalance(totals: DecisionTotals): DecisionBalance {
  return {
    ...totals,
    noBrainerRate: ratio(totals.noBrainer, totals.probed), closeCallRate: ratio(totals.closeCall, totals.probed),
    disagreementRate: ratio(totals.disagreements, totals.probed),
    meanNormalizedUtilityGap: ratio(totals.normalizedUtilityGap, totals.probed),
    meanPairedDominance: ratio(totals.pairedDominance, totals.probed),
    meanWinRateMargin: ratio(totals.winRateMargin, totals.probed),
    meanHorizonWinRateMargin: ratio(totals.horizonWinRateMargin, totals.probed),
  };
}

function addSubsystems(total: Subsystems, source: Subsystems): void {
  for (const key of ['voluntaryMortgage', 'redeem', 'redraw', 'bail'] as const) {
    addNumbers(total[key], source[key], ['opportunities', 'picks']);
  }
  addNumbers(total, source, ['voluntaryMortgagedLots', 'forcedMortgagedLots', 'redeemedLots']);
  addNumbers(total.deposits, source.deposits, ['opportunities', 'picks', 'totalPrincipal', 'totalTermRounds', 'earlyWithdrawals', 'matured', 'forfeited', 'outstanding']);
  addNumbers(total.military, source.military, ['opportunities', 'picks', 'leaderTargets', 'selfTargets']);
  for (const variant of CASINO_VARIANTS) {
    addNumbers(total.casino[variant], source.casino[variant], ['visits', 'bettingVisits', 'bets', 'totalWagered', 'totalStakes', 'totalPayouts', 'jailResults', 'jailed']);
    addNumbers(total.casino[variant].continue, source.casino[variant].continue, ['opportunities', 'picks']);
  }
}

function subsystemRates(subsystems: Subsystems): SubsystemRates {
  const { deposits, military } = subsystems;
  return {
    voluntaryMortgageRate: rate(subsystems.voluntaryMortgage), depositPlacementRate: rate(deposits),
    meanDepositPrincipal: ratio(deposits.totalPrincipal, deposits.picks), meanDepositTermRounds: ratio(deposits.totalTermRounds, deposits.picks),
    depositEarlyWithdrawalRate: ratio(deposits.earlyWithdrawals, deposits.picks),
    redeemRate: rate(subsystems.redeem), militaryStrikeRate: rate(military),
    militaryLeaderTargetRate: ratio(military.leaderTargets, military.picks), militarySelfTargetRate: ratio(military.selfTargets, military.picks),
    redrawRate: rate(subsystems.redraw), bailRate: rate(subsystems.bail),
    casino: keyed(CASINO_VARIANTS, (variant) => {
      const stats = subsystems.casino[variant];
      return { meanStake: ratio(stats.totalWagered, stats.bets), continueRate: rate(stats.continue),
        jailResultRate: ratio(stats.jailResults, stats.bettingVisits), jailedRate: ratio(stats.jailed, stats.bettingVisits),
        net: stats.totalPayouts - stats.totalStakes };
    }),
  };
}

const TILE_SUM_KEYS = ['passes', 'lands', 'buyOpportunities', 'buys', 'upgradeOpportunities', 'upgrades', 'peakLevel',
  'revenue', 'capitalInvested', 'earlyBuyerObservations', 'earlyBuyerWins'] as const;
type TileSums = Record<typeof TILE_SUM_KEYS[number], number>;

function aggregateTiles(games: GameTelemetry[], playerCount: number) {
  const totals = TILES.map((tile): TileSums => {
    const total = keyed(TILE_SUM_KEYS, () => 0);
    for (const game of games) {
      const { earlyBuyers, ...observed } = game.tiles[tile.i];
      const buyers = game.outcome === 'truncated' ? [] : earlyBuyers;
      addNumbers(total, { ...observed, earlyBuyerObservations: buyers.length, earlyBuyerWins: Number(buyers.includes(game.finalRank[0].player)) }, TILE_SUM_KEYS);
    }
    return total;
  });
  const measure = (indices: number[]): TileBalance => {
    const total = keyed(TILE_SUM_KEYS, () => 0);
    for (const tileIndex of indices) addNumbers(total, totals[tileIndex], TILE_SUM_KEYS);
    return {
      tileCount: indices.length, passesPerGame: total.passes / games.length, landsPerGame: total.lands / games.length,
      buyOpportunities: total.buyOpportunities, buyOpportunitiesPerGame: total.buyOpportunities / games.length,
      buyPickRate: ratio(total.buys, total.buyOpportunities), upgradeOpportunities: total.upgradeOpportunities,
      upgradePickRate: ratio(total.upgrades, total.upgradeOpportunities),
      meanPeakLevel: total.peakLevel / (games.length * indices.length),
      meanRevenuePerGame: total.revenue / games.length, revenue: total.revenue, capitalInvested: total.capitalInvested,
      realizedRoi: ratio(total.revenue, total.capitalInvested), earlyBuyerObservations: total.earlyBuyerObservations,
      earlyBuyerWinRateAdded: total.earlyBuyerObservations ? total.earlyBuyerWins / total.earlyBuyerObservations - 1 / playerCount : null,
    };
  };
  const investKind = (tile: typeof TILES[number]) => tile.type === 'invest' ? tile.kind as InvestKind : null;
  return {
    tiles: TILES.map((tile) => ({ tileIndex: tile.i, name: tile.name, type: tile.type, region: tile.region, investKind: investKind(tile), ...measure([tile.i]) })),
    byTileType: keyed(TILE_TYPES, (type) => measure(TILES.filter((tile) => tile.type === type).map((tile) => tile.i))),
    byRegion: keyed(Object.keys(REGIONS) as RegionKey[], (region) => measure(TILES.filter((tile) => tile.region === region).map((tile) => tile.i))),
    byInvestKind: keyed(Object.keys(INVEST) as InvestKind[], (kind) => measure(TILES.filter((tile) => investKind(tile) === kind).map((tile) => tile.i))),
  };
}

export function buildReport({ workers: _workers, ...config }: SimConfig, games: GameTelemetry[]): BalanceReport {
  const gameCount = games.length, playerCount = config.agents.length;
  const seatCounts = config.agents.map(fairnessCounts), slotCounts = config.agents.map(fairnessCounts);
  const agentCounts = keyed([...new Set(config.agents)], fairnessCounts);
  const outcomes = { lastSurvivor: 0, roundLimit: 0, truncated: 0 };
  const ledger = emptyLedger(), subsystems = emptySubsystems(), decisions = emptyDecisions();
  const byPrompt: Partial<Record<PromptKind, DecisionTotals>> = {};
  const decisionKeys = Object.keys(decisions) as (keyof DecisionTotals)[];
  const firstBankruptcies: number[] = [];

  for (const game of games) {
    outcomes[game.outcome]++;
    if (game.firstBankruptcyRound !== null) firstBankruptcies.push(game.firstBankruptcyRound);
    for (const [index, row] of game.finalRank.entries()) {
      const records = [seatCounts[row.player], slotCounts[game.turnOrder.indexOf(row.player)], agentCounts[game.agentsBySeat[row.player]]];
      for (const record of records) recordFairness(record, game, row.player, index + 1, row.netWorth);
    }
    addNumbers(ledger, game.ledger, [...LEDGER_FLOW_KEYS, 'initialCash', 'finalCash', 'cashEventDelta', 'bankruptcyCashReset', 'residual']);
    ledger.maxPlayerResidual = Math.max(ledger.maxPlayerResidual, game.ledger.maxPlayerResidual);
    for (const category of LEDGER_CATEGORIES) addNumbers(ledger.categories[category], game.ledger.categories[category], LEDGER_FLOW_KEYS);
    addSubsystems(subsystems, game.subsystems);
    for (const kind of Object.keys(game.decisions) as PromptKind[]) {
      const totals = game.decisions[kind]!;
      addNumbers(decisions, totals, decisionKeys);
      addNumbers(byPrompt[kind] ??= emptyDecisions(), totals, decisionKeys);
      if (kind.startsWith('pick:')) addNumbers(byPrompt.pick ??= emptyDecisions(), totals, decisionKeys);
    }
  }

  const completed = games.filter((game) => game.outcome !== 'truncated');
  const experiences = games.flatMap((game) => game.players);
  const summary: BatchTelemetry = {
    games: gameCount, outcomes, completionRate: completed.length / gameCount, truncationRate: outcomes.truncated / gameCount,
    roundDistribution: distribution(games.map((game) => game.finalRound)), firstBankruptcyGames: firstBankruptcies.length,
    firstBankruptcyRound: firstBankruptcies.length ? distribution(firstBankruptcies) : null,
    roundCurves: CURVE_ROUNDS.flatMap((round) => {
      const slices = games.flatMap((game) => game.rounds[round - 1] ?? []);
      if (!slices.length) return [];
      return [{ round, games: slices.length, meanCash: sum(slices.map((slice) => sum(slice.cash))) / (slices.length * playerCount),
        meanNetWorth: sum(slices.map((slice) => sum(slice.netWorth))) / (slices.length * playerCount),
        meanGini: sum(slices.map((slice) => slice.gini)) / slices.length, meanAlive: sum(slices.map((slice) => slice.alive)) / slices.length }];
    }),
    fairness: { bySeat: seatCounts.map(fairness), byTurnOrderSlot: slotCounts.map(fairness), byAgent: keyed(Object.keys(agentCounts) as AgentSpec[], (agent) => fairness(agentCounts[agent])) },
    ledger, ...aggregateTiles(games, playerCount), subsystems, subsystemRates: subsystemRates(subsystems),
    fun: {
      nontrivialDecisionsPerGame: decisions.nontrivial / gameCount, decisions: decisionBalance(decisions),
      byPrompt: keyed((Object.keys(byPrompt) as PromptKind[]).sort(), (kind) => decisionBalance(byPrompt[kind]!)),
      leadChangesPerGame: sum(games.map((game) => game.leadChanges)) / gameCount, bigSwingsPerGame: sum(games.map((game) => game.bigSwings)) / gameCount,
      drama: DRAMA_ROUNDS.map((round) => {
        let gamesReachingRound = 0, leaderWins = 0, bottomWins = 0, bottomObservations = 0;
        for (const game of completed) {
          const slice = game.rounds[round - 1];
          if (!slice) continue;
          gamesReachingRound++;
          const winner = game.finalRank[0].player, bottom = slice.rank.slice(Math.ceil(playerCount / 2));
          if (slice.rank[0] === winner) leaderWins++;
          if (bottom.includes(winner)) bottomWins++;
          bottomObservations += bottom.length;
        }
        return { round, completedGamesReachingRound: gamesReachingRound, leaderHoldRate: ratio(leaderWins, gamesReachingRound),
          comebackWinRate: ratio(bottomWins, bottomObservations), winnersFromBottomHalfRate: ratio(bottomWins, gamesReachingRound) };
      }),
      garbageTimeRatio: ratio(sum(completed.map((game) => game.garbageRounds ?? 0)), sum(completed.map((game) => game.finalRound))),
      skippedTurnsPerPlayerGame: keyed(SKIP_CAUSES, (cause) => sum(experiences.map((player) => player.skips[cause])) / experiences.length),
      passiveTurnRate: ratio(sum(experiences.map((player) => player.passiveTurns)), sum(experiences.map((player) => player.turns))),
      maxConsecutiveHelplessRounds: experiences.reduce((peak, player) => Math.max(peak, player.maxConsecutiveHelplessRounds), 0),
      meanPlayerMaxConsecutiveHelplessRounds: sum(experiences.map((player) => player.maxConsecutiveHelplessRounds)) / experiences.length,
    },
  };
  return { schemaVersion: 1, config, summary, games };
}

type Cell = string | number;
const number = (value: number | null) => value === null ? '—' : Number(value.toFixed(2)).toLocaleString('en-US');
const percent = (value: number | null) => value === null ? '—' : `${(value * 100).toFixed(1)}%`;
const percentagePoints = (value: number | null) => value === null ? '—' : `${(value * 100).toFixed(1)} pp`;
const heading = (key: string) => key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (letter) => letter.toUpperCase());
const ledgerLabel = { startPass: 'START pass', startLand: 'START land', bbcBonus: 'BBC bonus', devilsIslandBonus: "Devil's Island bonus",
  taxFlat: 'Tax 1 (flat)', taxPercentage: 'Tax 2 (percentage)' } as Partial<Record<typeof LEDGER_CATEGORIES[number], string>>;
const row = (cells: Cell[]) => `| ${cells.join(' | ')} |`;
const table = (headers: string[], rows: Cell[][]) => [row(headers), row(headers.map(() => '---')), ...rows.map(row)].join('\n');
const section = (title: string, body: string) => `## ${title}\n\n${body}`;
const fairnessRow = (label: Cell, value: Fairness) => [label, value.games, value.completedGames, percent(value.winRate), number(value.meanRank), percent(value.bankruptcyRate), number(value.meanFinalNetWorth)];
const tileRow = (label: Cell[], tile: TileBalance) => [...label, number(tile.passesPerGame), number(tile.landsPerGame), number(tile.buyOpportunitiesPerGame),
  percent(tile.buyPickRate), tile.upgradeOpportunities, percent(tile.upgradePickRate), number(tile.meanPeakLevel), number(tile.meanRevenuePerGame),
  number(tile.capitalInvested), number(tile.realizedRoi), tile.earlyBuyerObservations, percentagePoints(tile.earlyBuyerWinRateAdded)];

export function markdownReport({ config, summary }: BalanceReport): string {
  const { ledger, subsystems, subsystemRates: rates, fun } = summary;
  const tileHeaders = ['Passes/game', 'Lands/game', 'Buy offers/game', 'Buy pick', 'Upgrade offers', 'Upgrade pick', 'Mean peak level', 'Revenue/game', 'Capital', 'ROI (×)', 'Early buyers', 'Win rate added'];
  const decisionRow = (label: string, decision: DecisionBalance) => [label, decision.nontrivial, decision.probed, percent(decision.noBrainerRate),
    percent(decision.closeCallRate), percent(decision.disagreementRate), percent(decision.meanNormalizedUtilityGap),
    percent(decision.meanPairedDominance), percent(decision.meanWinRateMargin), percent(decision.meanHorizonWinRateMargin)];
  return [
    '# Aroundworld balance and fun',
    [
      `${number(summary.games)} games · seed ${config.seed} · ${config.agents.join(', ')}`,
      config.settings.mode === 'limited' ? `Limited to ${config.settings.rounds} rounds.` : `Endless with a ${config.maxSimRounds}-round observation cap.`,
      `Each probe uses ${config.rolloutsPerAction} samples per candidate over up to ${config.horizonRounds} rounds and ${config.maxRolloutSteps} answers per trajectory.`,
    ].join(' '),
    section('Pacing', [
      `${percent(summary.completionRate)} completed (${summary.outcomes.lastSurvivor} last survivor, ${summary.outcomes.roundLimit} round limit). ${percent(summary.truncationRate)} truncated. ${summary.firstBankruptcyGames} games had a bankruptcy.`,
      table(['Milestone', 'Min', 'P10', 'P25', 'Median', 'Mean', 'P75', 'P90', 'Max'], [
        ['Final round', ...Object.values(summary.roundDistribution).map(number)],
        ['First bankruptcy', ...(summary.firstBankruptcyRound ? Object.values(summary.firstBankruptcyRound).map(number) : Array<string>(8).fill('—'))],
      ]),
      table(['Round', 'Games observed', 'Mean cash/player', 'Mean net worth/player', 'Mean Gini', 'Mean alive'],
        summary.roundCurves.filter((slice) => slice.games > 0).map((slice) => [slice.round, slice.games, number(slice.meanCash), number(slice.meanNetWorth), number(slice.meanGini), number(slice.meanAlive)])),
      'Round slices include the final partial round when a game ends mid-round. Table-wide means and Gini include bankrupt players at zero.',
    ].join('\n\n')),
    section('Seat, turn order and agents', [
      table(['Group', 'Player-games', 'Completed', 'Win rate', 'Mean rank', 'Bankruptcy rate', 'Final net worth'], [
        ...summary.fairness.byTurnOrderSlot.map((value, index) => fairnessRow(`Mover ${index + 1}`, value)),
        ...summary.fairness.bySeat.map((value, index) => fairnessRow(`Seat ${index + 1}`, value)),
        ...Object.entries(summary.fairness.byAgent).map(([agent, value]) => fairnessRow(agent, value)),
      ]),
      'Win and rank use completed games. Final worth and observed bankruptcies include capped games.',
    ].join('\n\n')),
    section('Cash ledger', [
      `Initial cash ${number(ledger.initialCash)} + bank inflows ${number(ledger.bankIn)} − bank outflows ${number(ledger.bankOut)} + estate liquidation ${number(ledger.estateLiquidationIn)} = final cash ${number(ledger.finalCash)}. Total residual ${number(ledger.residual)}. Largest per-player residual ${number(ledger.maxPlayerResidual)}.`,
      table(['Category', 'Bank in', 'Bank out', 'Between players', 'Estate liquidation', 'Net table cash'],
        LEDGER_CATEGORIES.map((key) => {
          const entry = ledger.categories[key];
          return [ledgerLabel[key] ?? heading(key), number(entry.bankIn), number(entry.bankOut), number(entry.playerTransfers), number(entry.estateLiquidationIn), number(entry.bankIn - entry.bankOut + entry.estateLiquidationIn)];
        })),
    ].join('\n\n')),
    section('Subsystems', [
      table(['Action', 'Offers', 'Accepted', 'Pick rate'], ([
        ['Voluntary full-value mortgage', subsystems.voluntaryMortgage], ['Fixed deposit placement', subsystems.deposits], ['Redeem', subsystems.redeem],
        ['Military strike', subsystems.military], ['BBC redraw', subsystems.redraw], ['Bail', subsystems.bail],
      ] as const).map(([label, stats]) => [label, stats.opportunities, stats.picks, percent(rate(stats))])),
      `Mortgaged lots: ${subsystems.voluntaryMortgagedLots} voluntary and ${subsystems.forcedMortgagedLots} forced. Redeemed lots: ${subsystems.redeemedLots}.`,
      subsystems.deposits.picks
        ? `Deposits averaged ${number(rates.meanDepositPrincipal)} over ${number(rates.meanDepositTermRounds)} rounds. ${percent(rates.depositEarlyWithdrawalRate)} broke early (${subsystems.deposits.earlyWithdrawals} of ${subsystems.deposits.picks}). ${subsystems.deposits.matured} matured, ${subsystems.deposits.forfeited} were forfeited, and ${subsystems.deposits.outstanding} were still active at the end.`
        : 'No fixed deposits were placed.',
      subsystems.military.picks
        ? `Military strikes targeted the current net-worth leader ${percent(rates.militaryLeaderTargetRate)} of the time and the striker's own tiles ${percent(rates.militarySelfTargetRate)} of the time.`
        : 'No military strikes were made.',
      table(['Casino', 'Visits', 'Betting visits', 'Bets', 'Stakes paid', 'Mean wager', 'Net payout', 'Continue', 'Jail result', 'Actually jailed'],
        CASINO_VARIANTS.map((variant) => {
          const stats = subsystems.casino[variant], casino = rates.casino[variant];
          return [heading(variant), stats.visits, stats.bettingVisits, stats.bets, number(stats.totalStakes), number(casino.meanStake), number(casino.net),
            percent(casino.continueRate), percent(casino.jailResultRate), percent(casino.jailedRate)];
        })),
    ].join('\n\n')),
    section('Decision tension and persona disagreement', [
      `${number(fun.nontrivialDecisionsPerGame)} nontrivial decisions per game. ${number(fun.decisions.rollouts)} trajectories, with ${number(fun.decisions.stepLimitedRollouts)} stopped by the answer cap.`,
      table(['Prompt', 'Choices', 'Probed', 'No-brainer', 'Close call', 'Disagreement', 'Utility gap', 'Paired win share', 'Win margin', 'Horizon lead margin'],
        [decisionRow('All', fun.decisions), ...Object.entries(fun.byPrompt).map(([label, decision]) => decisionRow(label, decision))]),
      'A nontrivial prompt has multiple distinct legal candidates. Tension and disagreement use rollout-agent probes. Paired win share compares the top two actions on matching random seeds and counts each utility tie as half a win. A share of 85% or more is a no-brainer, below 65% is a close call, and the range from 65% up to 85% is intermediate. The pick row includes all pick subtypes. Win and horizon lead margins compare the top two actions using completed-game wins and first place at evaluation, respectively.',
    ].join('\n\n')),
    section('Drama and agency', [
      `${number(fun.leadChangesPerGame)} lead changes and ${number(fun.bigSwingsPerGame)} player-turn net-worth swings of at least 20% per game.`,
      fun.garbageTimeRatio === null ? 'Garbage time requires a completed game.' : `Garbage time accounted for ${percent(fun.garbageTimeRatio)} of observed rounds in completed games.`,
      table(['Round', 'Completed games observed', 'Leader held', 'Bottom-half entry won', 'Winner came from bottom half'],
        fun.drama.filter((slice) => slice.completedGamesReachingRound > 0).map((slice) => [slice.round, slice.completedGamesReachingRound, percent(slice.leaderHoldRate),
          percent(slice.comebackWinRate), percent(slice.winnersFromBottomHalfRate)])),
      'Garbage time counts the trailing run of round slices in which the eventual winner led with at least 1.6× the runner-up (or at least 50% of table worth with 3+ players alive). Comeback odds use one observation per bottom-half player, excluding the middle rank in odd-sized games.',
      `Skipped turns per player-game were ${number(fun.skippedTurnsPerPlayerGame.jail)} jail, ${number(fun.skippedTurnsPerPlayerGame.party)} party and ${number(fun.skippedTurnsPerPlayerGame.stay)} stay. ${percent(fun.passiveTurnRate)} of mover turns offered zero nontrivial choices to that mover. The longest helpless streak was ${fun.maxConsecutiveHelplessRounds} rounds (mean personal maximum ${number(fun.meanPlayerMaxConsecutiveHelplessRounds)}).`,
    ].join('\n\n')),
    section('Tile groups', table(['Group', 'Tiles', ...tileHeaders], [
      ...Object.entries(summary.byTileType).map(([key, tile]) => tileRow([heading(key), tile.tileCount], tile)),
      ...Object.entries(summary.byRegion).map(([key, tile]) => tileRow([REGIONS[key as RegionKey][0], tile.tileCount], tile)),
      ...Object.entries(summary.byInvestKind).map(([key, tile]) => tileRow([INVEST[key as InvestKind].label, tile.tileCount], tile)),
    ])),
    section('All board tiles', [
      table(['Index', 'Tile', 'Type', ...tileHeaders],
        summary.tiles.map((tile) => tileRow([tile.tileIndex, tile.name, heading(tile.type)], tile))),
      'A pass is a tile traversed forward without a landing. Landings include jumps with a resolved landing effect. Purchase and upgrade rates use affordable deed offers. Mean peak level includes zeroes for properties that never upgraded. Revenue is direct posted property income. ROI divides that income by purchase and upgrade cash paid. Early buyers are unique player–tile pairs in completed games through round 30. Win rate added subtracts the equal-chance baseline and is shown in percentage points.',
    ].join('\n\n')),
  ].join('\n\n') + '\n';
}
