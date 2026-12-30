import type { InvestmentTileKind } from '../src/shared/balance.ts';
import type { RegionKey, TileId } from '../src/shared/catalog.ts';
import { DEFAULT_SETTINGS, normalizeSettings, resolveMatch, type MatchRuntime } from '../src/shared/match.ts';
import { addSubsystems, emptyDecisions, emptyLedger, emptySubsystems, isRolloutAgent, LEDGER_CATEGORIES, LEDGER_FLOW_KEYS, TILE_PHASES, type AgentSpec, type BalanceReport, type BatchTelemetry, type ConfidenceInterval, type DecisionBalance, type DecisionTotals, type Fairness, type GameTelemetry, type Ledger, type LedgerCategory, type PromptKind, type RateCounts, type ReportMeta, type SimConfig, type Study, type SubsystemRates, type Subsystems, type TileBalance, type TilePhase, type TilePhaseBalance } from './types.ts';
import { boardCapabilities, boardPacing, CASINO_VARIANTS, earlyBuyerSample, investmentKind, SKIP_CAUSES, sum, tileGroupIndicesFor, type BoardCapabilities, type BoardPacing } from './measures.ts';
import { formatPValue, ratioCi95, sortedQuantile, uniformityChiSquare, type RatioSample } from './stats.ts';
import { evaluateScorecard, markdownScorecard, markdownTable as table } from './targets.ts';

const tileNames: Record<TileId, string> = {
  start: 'START', wellington: 'Wellington', canberra: 'Canberra', sydney: 'Sydney',
  jakarta: 'Jakarta', singapore: 'Singapore', 'strait-of-malacca': 'Strait of Malacca', 'kuala-lumpur': 'Kuala Lumpur',
  casino: 'Casino', bangkok: 'Bangkok', nightclub: 'Nightclub', hanoi: 'Hanoi',
  hkex: 'HKEX', 'hong-kong': 'Hong Kong', shenzhen: 'Shenzhen', cscec: 'CSCEC',
  luck: 'Luck', taipei: 'Taipei', 'news-agency': 'News Agency', shanghai: 'Shanghai', 'china-railway': 'China Railway',
  beijing: 'Beijing', tokyo: 'Tokyo', osaka: 'Osaka', seoul: 'Seoul',
  'west-sea-base': 'West Sea Base', pyongyang: 'Pyongyang', jail: 'Jail', vladivostok: 'Vladivostok',
  yekaterinburg: 'Yekaterinburg', moscow: 'Moscow', 'saint-petersburg': 'Saint Petersburg', warsaw: 'Warsaw',
  prague: 'Prague', vienna: 'Vienna', budapest: 'Budapest', bank: 'Bank',
  berlin: 'Berlin', zurich: 'Zurich', vinci: 'VINCI', paris: 'Paris',
  'tax-bureau': 'Tax Bureau', madrid: 'Madrid', bbc: 'BBC', london: 'London',
  lse: 'LSE', maersk: 'Maersk', copenhagen: 'Copenhagen', oslo: 'Oslo',
  'go-to-jail': 'Go To Jail', 'bering-strait': 'Bering Strait', ottawa: 'Ottawa', nasdaq: 'NASDAQ',
  'new-york': 'New York', washington: 'Washington', 'united-airlines': 'United Airlines', chicago: 'Chicago',
  'devils-island': "Devil's Island", 'san-francisco': 'San Francisco', 'las-vegas': 'Las Vegas', 'white-sands-base': 'White Sands Base',
  'area-51': 'Area 51', 'mexico-city': 'Mexico City', havana: 'Havana', 'san-jose': 'San José',
  'panama-canal': 'Panama Canal', bogota: 'Bogotá', pdvsa: 'PDVSA', 'buenos-aires': 'Buenos Aires',
  rio: 'Rio', brasilia: 'Brasília', pretoria: 'Pretoria', tunis: 'Tunis',
  djibouti: 'Djibouti', cairo: 'Cairo', jerusalem: 'Jerusalem', 'damascus-base': 'Damascus Base',
  'abu-dhabi': 'Abu Dhabi', 'saudi-aramco': 'Saudi Aramco', dubai: 'Dubai', 'strait-of-hormuz': 'Strait of Hormuz',
  tehran: 'Tehran', islamabad: 'Islamabad', 'new-delhi': 'New Delhi', mumbai: 'Mumbai',
};

const regionNames: Record<RegionKey, string> = {
  oceania: 'Oceania', 'southeast-asia': 'Southeast Asia', china: 'China',
  'japan-korea': 'Japan & Korea', russia: 'Russia', 'eastern-europe': 'Eastern Europe',
  'western-europe': 'Western Europe', 'north-atlantic': 'North Atlantic', 'united-states': 'United States',
  'central-america': 'Central America', 'south-america': 'South America', africa: 'Africa',
  'middle-east': 'Middle East', 'south-asia': 'South Asia',
};
const investmentNames: Record<InvestmentTileKind, string> = {
  'transport-company': 'Transport Co.',
  'construction-company': 'Construction Co.',
  'military-base': 'Military Base',
  chokepoint: 'Chokepoint',
  'oil-company': 'Oil Co.',
  'media-organization': 'Media Organization',
  'prison-island': 'Prison Island',
};

const TILE_TYPES = ['city', 'special-city', 'investment', 'public'] as const;
const MIN_EARLY_BUYER_OBSERVATIONS = 20;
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
  const quantile = (fraction: number) => sortedQuantile(sorted, fraction);
  return { min: quantile(0), p10: quantile(0.1), p25: quantile(0.25), median: quantile(0.5), mean: sum(values) / values.length,
    p75: quantile(0.75), p90: quantile(0.9), max: quantile(1) };
}

interface FairnessCounts {
  games: number;
  completedGames: number;
  wins: number;
  rankSum: number;
  bankruptcies: number;
  netWorthSum: number;
  winSamples: RatioSample[];
}
const fairnessCounts = (): FairnessCounts => ({
  games: 0, completedGames: 0, wins: 0, rankSum: 0, bankruptcies: 0, netWorthSum: 0, winSamples: [],
});

function recordFairness(counts: FairnessCounts, game: GameTelemetry, playerIndex: number, rank: number, worth: number): void {
  counts.games++;
  counts.netWorthSum += worth;
  if (game.bankruptRounds[playerIndex]) counts.bankruptcies++;
  if (game.outcome === 'truncated') return;
  counts.completedGames++;
  counts.rankSum += rank;
  const sample = counts.winSamples.at(-1)!;
  sample.den++;
  if (rank === 1) {
    counts.wins++;
    sample.num++;
  }
}

function fairness(counts: FairnessCounts): Fairness {
  return {
    games: counts.games, completedGames: counts.completedGames, wins: counts.wins,
    winRate: ratio(counts.wins, counts.completedGames), winRateCi95: ratioCi95(counts.winSamples, { bounds: [0, 1] }),
    meanRank: ratio(counts.rankSum, counts.completedGames),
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

function subsystemRates(subsystems: Subsystems): SubsystemRates {
  const { deposits, militaryStrike } = subsystems;
  return {
    voluntaryMortgageRate: rate(subsystems.voluntaryMortgage), depositPlacementRate: rate(deposits),
    meanDepositPrincipal: ratio(deposits.totalPrincipal, deposits.picks), meanDepositTermRounds: ratio(deposits.totalTermRounds, deposits.picks),
    depositEarlyWithdrawalRate: ratio(deposits.earlyWithdrawals, deposits.picks),
    redeemRate: rate(subsystems.redeem), mortgagedBuyoutRate: rate(subsystems.mortgagedBuyout), militaryStrikeRate: rate(militaryStrike),
    militaryStrikeLeaderTargetRate: ratio(militaryStrike.leaderTargets, militaryStrike.picks), militaryStrikeSelfTargetRate: ratio(militaryStrike.selfTargets, militaryStrike.picks),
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
  'revenue', 'indirectValue', 'endingAssetValue', 'capitalInvested', 'earlyBuyerObservations', 'earlyBuyerWins'] as const;

const PHASE_SUM_KEYS = ['buyOpportunities', 'buys', 'revenue', 'indirectValue', 'buyerObservations', 'buyerWins'] as const;

function aggregateTiles(games: GameTelemetry[], playerCount: number, match: MatchRuntime) {
  const tileGroupIndices = tileGroupIndicesFor(match.board);
  const equalChance = 1 / playerCount;
  const tiles = match.board.tiles.map((tile) => {
    const total = keyed(TILE_SUM_KEYS, () => 0);
    const firstBuyRounds: number[] = [];
    const phaseTotals = keyed(TILE_PHASES, () => keyed(PHASE_SUM_KEYS, () => 0));
    const buyerSamples = games.map((game) => {
      const { earlyBuyers, firstBuyRound, phase, ...observed } = game.tiles[tile.i];
      if (firstBuyRound !== null) firstBuyRounds.push(firstBuyRound);
      for (const phaseKey of TILE_PHASES) {
        const entry = phase[phaseKey];
        const phaseSample = earlyBuyerSample(game, entry.buyers);
        addNumbers(phaseTotals[phaseKey], {
          buyOpportunities: entry.buyOpportunities, buys: entry.buys, revenue: entry.revenue, indirectValue: entry.indirectValue,
          buyerObservations: phaseSample.den, buyerWins: phaseSample.num,
        }, PHASE_SUM_KEYS);
      }
      const sample = earlyBuyerSample(game, earlyBuyers);
      addNumbers(total, { ...observed, earlyBuyerObservations: sample.den, earlyBuyerWins: sample.num }, TILE_SUM_KEYS);
      return sample;
    });
    return { total, buyerSamples, firstBuyRounds, phaseTotals };
  });
  const measure = (indices: number[]): TileBalance => {
    const total = keyed(TILE_SUM_KEYS, () => 0);
    const firstBuyRounds: number[] = [];
    const phaseTotals = keyed(TILE_PHASES, () => keyed(PHASE_SUM_KEYS, () => 0));
    const buyerSamples = games.map(() => ({ num: 0, den: 0 }));
    for (const tileIndex of indices) {
      const tile = tiles[tileIndex];
      addNumbers(total, tile.total, TILE_SUM_KEYS);
      firstBuyRounds.push(...tile.firstBuyRounds);
      for (const phaseKey of TILE_PHASES) addNumbers(phaseTotals[phaseKey], tile.phaseTotals[phaseKey], PHASE_SUM_KEYS);
      tile.buyerSamples.forEach(({ num, den }, gameIndex) => {
        buyerSamples[gameIndex].num += num;
        buyerSamples[gameIndex].den += den;
      });
    }
    const { revenue, indirectValue, endingAssetValue, capitalInvested, earlyBuyerObservations, earlyBuyerWins } = total;
    const totalValue = revenue + indirectValue;
    const earlyBuyerWinRate = ratio(earlyBuyerWins, earlyBuyerObservations);
    firstBuyRounds.sort((left, right) => left - right);
    const byPhase = keyed(TILE_PHASES, (phaseKey): TilePhaseBalance => {
      const entry = phaseTotals[phaseKey];
      const phaseValue = entry.revenue + entry.indirectValue;
      const winRate = ratio(entry.buyerWins, entry.buyerObservations);
      return {
        buyOpportunities: entry.buyOpportunities,
        buyPickRate: ratio(entry.buys, entry.buyOpportunities),
        valuePerGame: phaseValue / games.length,
        valueShare: totalValue > 0 ? phaseValue / totalValue : null,
        buyerObservations: entry.buyerObservations,
        buyerWinRateAdded: winRate === null ? null : winRate - equalChance,
        lowSampleBuyer: entry.buyerObservations < MIN_EARLY_BUYER_OBSERVATIONS,
      };
    });
    return {
      tileCount: indices.length, passesPerGame: total.passes / games.length, landsPerGame: total.lands / games.length,
      buyOpportunities: total.buyOpportunities, buyOpportunitiesPerGame: total.buyOpportunities / games.length,
      buyPickRate: ratio(total.buys, total.buyOpportunities), upgradeOpportunities: total.upgradeOpportunities,
      upgradePickRate: ratio(total.upgrades, total.upgradeOpportunities),
      meanPeakLevel: total.peakLevel / (games.length * indices.length),
      meanRevenuePerGame: revenue / games.length, meanIndirectValuePerGame: indirectValue / games.length,
      revenue, indirectValue, endingAssetValue, capitalInvested,
      realizedRoi: ratio(revenue, capitalInvested), attributedRoi: ratio(totalValue, capitalInvested),
      totalReturnRoi: ratio(totalValue + endingAssetValue, capitalInvested),
      earlyBuyerObservations, earlyBuyerWinRateAdded: earlyBuyerWinRate === null ? null : earlyBuyerWinRate - equalChance,
      earlyBuyerWinRateAddedCi95: ratioCi95(buyerSamples, { bounds: [0, 1], offset: equalChance }),
      lowSampleEarlyBuyer: earlyBuyerObservations < MIN_EARLY_BUYER_OBSERVATIONS,
      firstBuyRoundMedian: firstBuyRounds.length ? sortedQuantile(firstBuyRounds, 0.5) : null,
      byPhase,
    };
  };
  const groups = <Key extends string>(keys: readonly Key[], indicesFor: (key: Key) => number[]) =>
    Object.fromEntries(keys.flatMap((key) => {
      const indices = indicesFor(key);
      return indices.length ? [[key, measure(indices)]] : [];
    })) as Partial<Record<Key, TileBalance>>;
  const investmentKinds = Object.keys(match.balance.investment.prices) as InvestmentTileKind[];
  return {
    tiles: match.board.tiles.map((tile) => ({ tileIndex: tile.i, name: tileNames[tile.id], type: tile.type, region: tile.region, investmentKind: investmentKind(tile), ...measure([tile.i]) })),
    byTileType: groups(TILE_TYPES, tileGroupIndices.byTileType),
    byRegion: groups(match.board.regions, tileGroupIndices.byRegion),
    byInvestmentKind: groups(investmentKinds, tileGroupIndices.byInvestmentKind),
  };
}

function summarizeLedger(ledger: Ledger, games: GameTelemetry[], pacing: BoardPacing): BatchTelemetry['ledgerMacro'] {
  const bankIn = (...categories: LedgerCategory[]) => sum(categories.map((category) => ledger.categories[category].bankIn));
  const bankOut = (...categories: LedgerCategory[]) => sum(categories.map((category) => ledger.categories[category].bankOut));
  const start = bankIn('startPass', 'startLand');
  const stockExchange = bankIn('stockExchangeDividend');
  const specialCityAndInvestment = bankIn('oilCompanyPass', 'zurichBonus', 'rioBonus', 'newYorkBonus', 'mediaOrganizationBonus', 'prisonIslandBonus');
  const other = bankIn('depositInterest', 'newsGain', 'casino');
  const bankPrint = start + stockExchange + specialCityAndInvestment + other;
  const recurringSink = bankOut('taxFlat', 'taxPercentage', 'nightclub', 'militaryStrikeFee', 'newsLoss', 'casino', 'bankruptcyCashReset');
  const capex = bankOut('propertyBuy', 'propertyBuyout', 'propertyUpgrade');
  const financingNet = bankIn('voluntaryMortgage', 'forcedMortgage', 'depositMaturityPrincipal', 'depositEarlyPrincipal')
    - bankOut('redeem', 'depositPlacement');
  // Reconcile the totals before division can introduce floating-point rounding.
  const residual = ledger.finalCash - ledger.initialCash - (bankPrint - recurringSink - capex + financingNet + ledger.estateLiquidationIn);
  if (residual !== 0) throw new Error(`Macro cash ledger does not conserve: residual ${residual}`);

  const { postExpansionRound } = pacing;
  const cashDrifts = games.flatMap(({ finalRound, rounds }) => {
    const anchor = rounds[postExpansionRound - 1];
    if (finalRound <= postExpansionRound || !anchor) return [];
    return [(sum(rounds.at(-1)!.cash) - sum(anchor.cash)) / (finalRound - postExpansionRound)];
  });
  const gameCount = games.length;
  const bankPrintPerGame = { total: bankPrint / gameCount, start: start / gameCount, stockExchange: stockExchange / gameCount,
    specialCityAndInvestment: specialCityAndInvestment / gameCount, other: other / gameCount };
  const recurringSinkPerGame = recurringSink / gameCount;
  return {
    bankPrintPerGame, recurringSinkPerGame, capexPerGame: capex / gameCount, financingNetPerGame: financingNet / gameCount,
    netNonCapexPerGame: bankPrintPerGame.total - recurringSinkPerGame,
    postExpansionCashDriftPerRound: ratio(sum(cashDrifts), cashDrifts.length),
  };
}

export function buildReport({ workers: _workers, balanceOverride, ...config }: SimConfig, games: GameTelemetry[], meta: ReportMeta): BalanceReport {
  const gameCount = games.length, playerCount = config.agents.length;
  const uniqueAgents = [...new Set(config.agents)];
  const seatCounts = config.agents.map(fairnessCounts), slotCounts = config.agents.map(fairnessCounts);
  const agentCounts = keyed(uniqueAgents, fairnessCounts);
  const outcomes = { lastSurvivor: 0, roundLimit: 0, truncated: 0 };
  const ledger = emptyLedger(), subsystems = emptySubsystems(), decisions = emptyDecisions();
  const subsystemsByAgent = keyed(uniqueAgents, emptySubsystems);
  const byPrompt: Partial<Record<PromptKind, DecisionTotals>> = {};
  const decisionKeys = Object.keys(decisions) as (keyof DecisionTotals)[];
  const bankruptciesByOrder = Array.from({ length: playerCount }, (): number[] => []);

  const fairnessRecords = [...seatCounts, ...slotCounts, ...Object.values(agentCounts)];
  for (const game of games) {
    for (const record of fairnessRecords) record.winSamples.push({ num: 0, den: 0 });
    outcomes[game.outcome]++;
    game.bankruptRounds.filter((round) => round > 0).sort((left, right) => left - right)
      .forEach((round, index) => bankruptciesByOrder[index].push(round));
    for (const [index, row] of game.finalRank.entries()) {
      const records = [seatCounts[row.player], slotCounts[game.turnOrder.indexOf(row.player)], agentCounts[game.agentsBySeat[row.player]]];
      for (const record of records) recordFairness(record, game, row.player, index + 1, row.netWorth);
    }
    addNumbers(ledger, game.ledger, [...LEDGER_FLOW_KEYS, 'initialCash', 'finalCash', 'cashEventDelta', 'bankruptcyCashReset', 'residual']);
    ledger.maxPlayerResidual = Math.max(ledger.maxPlayerResidual, game.ledger.maxPlayerResidual);
    for (const category of LEDGER_CATEGORIES) addNumbers(ledger.categories[category], game.ledger.categories[category], LEDGER_FLOW_KEYS);
    addSubsystems(subsystems, game.subsystems);
    for (const [playerIndex, agent] of game.agentsBySeat.entries()) {
      addSubsystems(subsystemsByAgent[agent], game.subsystemsByPlayer[playerIndex]);
    }
    for (const kind of Object.keys(game.decisions) as PromptKind[]) {
      const totals = game.decisions[kind]!;
      addNumbers(decisions, totals, decisionKeys);
      addNumbers(byPrompt[kind] ??= emptyDecisions(), totals, decisionKeys);
      if (kind.startsWith('pick:')) addNumbers(byPrompt.pick ??= emptyDecisions(), totals, decisionKeys);
      if (kind.startsWith('deed:')) addNumbers(byPrompt.deed ??= emptyDecisions(), totals, decisionKeys);
    }
  }

  const match = resolveMatch(config.settings, balanceOverride);
  const pacing = boardPacing(match.board);
  const completed = games.filter((game) => game.outcome !== 'truncated');
  const experiences = games.flatMap((game) => game.players);
  const turns = sum(experiences.map((player) => player.turns));
  const skippedTurns = keyed(SKIP_CAUSES, (cause) => sum(experiences.map((player) => player.skips[cause])));
  const bankruptcyMilestones = bankruptciesByOrder.slice(0, -1).map((rounds, index) => ({
    order: index + 1, games: rounds.length, round: rounds.length ? distribution(rounds) : null,
  }));
  const lastSurvivorByRound = pacing.lastSurvivorMilestones.map((maxRounds) => {
    const finishes = completed.filter((game) => game.outcome === 'lastSurvivor' && game.finalRound <= maxRounds).length;
    return { maxRounds, games: finishes, rate: finishes / gameCount };
  });
  const summary: BatchTelemetry = {
    games: gameCount, outcomes, completionRate: completed.length / gameCount, truncationRate: outcomes.truncated / gameCount,
    roundDistribution: distribution(games.map((game) => game.finalRound)),
    completedRoundDistribution: distribution(games.map((game) => game.completedRounds)),
    firstBankruptcyGames: bankruptcyMilestones[0].games, firstBankruptcyRound: bankruptcyMilestones[0].round,
    bankruptcyMilestones, lastSurvivorByRound, meanBankruptciesPerGame: sum(bankruptciesByOrder.map((rounds) => rounds.length)) / gameCount,
    roundCurves: pacing.curveRounds.flatMap((round) => {
      const slices = games.flatMap((game) => game.rounds[round - 1] ?? []);
      if (!slices.length) return [];
      return [{ round, games: slices.length, meanCash: sum(slices.map((slice) => sum(slice.cash))) / (slices.length * playerCount),
        meanNetWorth: sum(slices.map((slice) => sum(slice.netWorth))) / (slices.length * playerCount),
        meanGini: sum(slices.map((slice) => slice.gini)) / slices.length, meanAlive: sum(slices.map((slice) => slice.alive)) / slices.length }];
    }),
    fairness: { bySeat: seatCounts.map(fairness), byTurnOrderSlot: slotCounts.map(fairness), byAgent: keyed(uniqueAgents, (agent) => fairness(agentCounts[agent])) },
    ledger, ledgerMacro: summarizeLedger(ledger, games, pacing), ...aggregateTiles(games, playerCount, match), subsystems, subsystemRates: subsystemRates(subsystems),
    subsystemsByAgent, subsystemRatesByAgent: keyed(uniqueAgents, (agent) => subsystemRates(subsystemsByAgent[agent])),
    fun: {
      nontrivialDecisionsPerGame: decisions.nontrivial / gameCount, decisions: decisionBalance(decisions),
      byPrompt: keyed((Object.keys(byPrompt) as PromptKind[]).sort(), (kind) => decisionBalance(byPrompt[kind]!)),
      leadChangesPerGame: sum(games.map((game) => game.leadChanges)) / gameCount, bigSwingsPerGame: sum(games.map((game) => game.bigSwings)) / gameCount,
      drama: pacing.dramaRounds.map((round) => {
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
      skippedTurnsPerPlayerGame: keyed(SKIP_CAUSES, (cause) => skippedTurns[cause] / experiences.length),
      passiveTurnRate: ratio(sum(experiences.map((player) => player.passiveTurns)), turns),
      activePassiveTurnRate: ratio(sum(experiences.map((player) => player.activePassiveTurns)), sum(experiences.map((player) => player.activeTurns))),
      skippedTurnRate: ratio(sum(Object.values(skippedTurns)), turns),
      maxConsecutiveHelplessRounds: experiences.reduce((peak, player) => Math.max(peak, player.maxConsecutiveHelplessRounds), 0),
      meanPlayerMaxConsecutiveHelplessRounds: sum(experiences.map((player) => player.maxConsecutiveHelplessRounds)) / experiences.length,
    },
  };
  return { schemaVersion: 6, config, meta, summary, games };
}

type Cell = string | number;
const number = (value: number | null) => value === null ? '—' : Number(value.toFixed(2)).toLocaleString('en-US');
const percent = (value: number | null) => value === null ? '—' : `${(value * 100).toFixed(1)}%`;
const percentagePoints = (value: number | null) => value === null ? '—' : `${(value * 100).toFixed(1)} pp`;
const interval = (value: ConfidenceInterval | null, format: (bound: number) => string) =>
  value ? `${format(value.low)} to ${format(value.high)}` : '—';
const heading = (key: string) => key.replace(/-/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (letter) => letter.toUpperCase());
const ledgerLabel = { startPass: 'START pass', startLand: 'START land',
  mediaOrganizationBonus: 'Media organization bonus', prisonIslandBonus: 'Prison island bonus',
  taxFlat: 'Tax 1 (flat)', taxPercentage: 'Tax 2 (percentage)' } as Partial<Record<typeof LEDGER_CATEGORIES[number], string>>;
const section = (title: string, body: string) => `## ${title}\n\n${body}`;
const fairnessRow = (label: Cell, value: Fairness) => [label, value.games, value.completedGames, percent(value.winRate),
  interval(value.winRateCi95, percent), number(value.meanRank), percent(value.bankruptcyRate), number(value.meanFinalNetWorth)];
const tileRow = (label: Cell[], tile: TileBalance) => [...label, number(tile.passesPerGame), number(tile.landsPerGame), number(tile.buyOpportunitiesPerGame),
  percent(tile.buyPickRate), tile.upgradeOpportunities, percent(tile.upgradePickRate), number(tile.meanPeakLevel), number(tile.meanRevenuePerGame),
  number(tile.meanIndirectValuePerGame), number(tile.endingAssetValue), number(tile.capitalInvested), number(tile.realizedRoi),
  number(tile.attributedRoi), number(tile.totalReturnRoi), `${tile.earlyBuyerObservations}${tile.lowSampleEarlyBuyer ? '\\*' : ''}`,
  percentagePoints(tile.earlyBuyerWinRateAdded), interval(tile.earlyBuyerWinRateAddedCi95, percentagePoints)];

const STUDY_META: Record<Study, { title: string; focus: string }> = {
  balance: {
    title: 'Aroundworld balance study',
    focus: 'Focus: symmetric game balance, economy, tile value, pacing, drama and decision tension.',
  },
  meta: {
    title: 'Aroundworld playstyle meta study',
    focus: 'Focus: equal-depth playstyle competitiveness, decision divergence and subsystem preferences.',
  },
  ladder: {
    title: 'Aroundworld AI strength ladder',
    focus: 'Focus: agent strength separation, skill expression and per-agent subsystem behavior.',
  },
};
const FAIRNESS_HEADERS = ['Group', 'Player-games', 'Completed', 'Win rate', 'Win rate 95% CI', 'Mean rank', 'Bankruptcy rate', 'Final net worth'];
const TILE_HEADERS = ['Passes/game', 'Lands/game', 'Buy offers/game', 'Buy pick', 'Upgrade offers', 'Upgrade pick', 'Mean peak level',
  'Revenue/game', 'Indirect value/game', 'Ending assets (total)', 'Capital', 'Cash ROI (×)', 'Attributed ROI (×)', 'Total return (×)',
  'Early buyers', 'Win rate added', '95% CI (pp)'];

function orderedAgents(byAgent: Partial<Record<AgentSpec, Fairness>>): [AgentSpec, Fairness][] {
  return (Object.entries(byAgent) as [AgentSpec, Fairness][]).sort(([, left], [, right]) =>
    (right.winRate ?? -1) - (left.winRate ?? -1)
    || (left.meanRank ?? Infinity) - (right.meanRank ?? Infinity)
    || right.meanFinalNetWorth - left.meanFinalNetWorth);
}

function pacingSection(summary: BatchTelemetry): string {
  const [firstMilestone, secondMilestone] = summary.lastSurvivorByRound;
  return section('Pacing', [
    `${percent(summary.completionRate)} completed (${summary.outcomes.lastSurvivor} last survivor, ${summary.outcomes.roundLimit} round limit). ${percent(summary.truncationRate)} truncated. ${summary.firstBankruptcyGames} games had a bankruptcy. The batch averaged ${number(summary.meanBankruptciesPerGame)} bankruptcies per game.`,
    `Last-survivor finishes across all games were ${percent(firstMilestone.rate)} at ≤${firstMilestone.maxRounds}r, ${percent((secondMilestone.games - firstMilestone.games) / summary.games)} after ${firstMilestone.maxRounds}r through ${secondMilestone.maxRounds}r, and ${percent(secondMilestone.rate)} at ≤${secondMilestone.maxRounds}r.`,
    table(['Milestone', 'Min', 'P10', 'P25', 'Median', 'Mean', 'P75', 'P90', 'Max'], [
      ['Final round', ...Object.values(summary.roundDistribution).map(number)],
      ['Completed rounds', ...Object.values(summary.completedRoundDistribution).map(number)],
      ...summary.bankruptcyMilestones.map(({ order, games, round }) => [
        `${['1st', '2nd', '3rd'][order - 1]} bankruptcy (${games}/${summary.games})`,
        ...(round ? Object.values(round).map(number) : Array<string>(8).fill('—')),
      ]),
    ]),
    table(['Round', 'Games observed', 'Mean cash/player', 'Mean net worth/player', 'Mean Gini', 'Mean alive'],
      summary.roundCurves.filter((slice) => slice.games > 0).map((slice) => [slice.round, slice.games, number(slice.meanCash), number(slice.meanNetWorth), number(slice.meanGini), number(slice.meanAlive)])),
    'Final round and round slices include the last partial round when a game ends mid-round. Completed rounds count full rounds only. Table-wide means and Gini include bankrupt players at zero.',
  ].join('\n\n'));
}

function winUniformity(label: string, groups: readonly Fairness[]): string | null {
  const test = uniformityChiSquare(groups.map(({ wins, completedGames }) => ({ count: wins, weight: completedGames })));
  return test ? `${label} win uniformity had χ²(${test.df}) = ${number(test.statistic)} and p = ${formatPValue(test.pValue)}.` : null;
}

function positionFairnessSection(summary: BatchTelemetry, title: string, note: string): string {
  return section(title, [
    table(FAIRNESS_HEADERS, [
      ...summary.fairness.byTurnOrderSlot.map((value, index) => fairnessRow(`Mover ${index + 1}`, value)),
      ...summary.fairness.bySeat.map((value, index) => fairnessRow(`Seat ${index + 1}`, value)),
    ]),
    note,
    winUniformity('Turn-order', summary.fairness.byTurnOrderSlot) ?? 'Turn-order win uniformity requires at least five expected wins per slot.',
  ].join('\n\n'));
}

function agentStandingsSection(agents: [AgentSpec, Fairness][], summary: BatchTelemetry, title: string): string {
  const parts: string[] = [];
  if (agents.length >= 2) {
    const [topAgent, top] = agents[0], [bottomAgent, bottom] = agents[agents.length - 1];
    const spread = top.winRate !== null && bottom.winRate !== null ? ` (${percentagePoints(top.winRate - bottom.winRate)} spread)` : '';
    const rankGap = top.meanRank !== null && bottom.meanRank !== null ? `, mean rank ${number(top.meanRank)} vs ${number(bottom.meanRank)}` : '';
    parts.push(`${percent(summary.completionRate)} completed (${summary.outcomes.lastSurvivor} last survivor, ${summary.outcomes.roundLimit} round limit). Top agent ${topAgent} at ${percent(top.winRate)} vs ${bottomAgent} at ${percent(bottom.winRate)}${spread}${rankGap}.`);
  }
  parts.push(table(FAIRNESS_HEADERS, agents.map(([agent, value]) => fairnessRow(agent, value))));
  parts.push('Win and rank use completed games. Final worth and observed bankruptcies include capped games.');
  const uniformity = winUniformity('Agent', agents.map(([, value]) => value));
  if (uniformity) parts.push(uniformity);
  return section(title, parts.join('\n\n'));
}

function ledgerSection(summary: BatchTelemetry, capabilities: BoardCapabilities, pacing: BoardPacing): string {
  const { ledger, ledgerMacro } = summary;
  const { bankPrintPerGame } = ledgerMacro;
  const luckOnly = capabilities.luck && !capabilities.news;
  const categoryLabel = (key: LedgerCategory) => {
    if (luckOnly && key === 'newsGain') return 'Luck gain';
    if (luckOnly && key === 'newsLoss') return 'Luck loss';
    if (luckOnly && key === 'newsTransfer') return 'Luck transfer';
    return ledgerLabel[key] ?? heading(key);
  };
  const hasFlow = (key: LedgerCategory) => {
    const entry = ledger.categories[key];
    return entry.bankIn !== 0 || entry.bankOut !== 0 || entry.playerTransfers !== 0 || entry.estateLiquidationIn !== 0;
  };
  const macroRows: Cell[][] = [
    ['Bank printing', number(bankPrintPerGame.total)],
    ['↳ START', number(bankPrintPerGame.start)],
    ['↳ Exchange dividends', number(bankPrintPerGame.stockExchange)],
    ...(capabilities.specialOrPassivePayouts || bankPrintPerGame.specialCityAndInvestment !== 0
      ? [['↳ Special and investment payouts', number(bankPrintPerGame.specialCityAndInvestment)]] : []),
    ['↳ Other printing', number(bankPrintPerGame.other)],
    ['Recurring bank sinks', number(ledgerMacro.recurringSinkPerGame)],
    ['Net non-CapEx flow', number(ledgerMacro.netNonCapexPerGame)],
    ['Board CapEx', number(ledgerMacro.capexPerGame)],
    ['Financing churn (net)', number(ledgerMacro.financingNetPerGame)],
    ['Estate liquidation', number(ledger.estateLiquidationIn / summary.games)],
    [`Post-R${pacing.postExpansionRound} table cash drift/round`, number(ledgerMacro.postExpansionCashDriftPerRound)],
  ];
  return section('Cash ledger', [
    `Initial cash ${number(ledger.initialCash)} + bank inflows ${number(ledger.bankIn)} − bank outflows ${number(ledger.bankOut)} + estate liquidation ${number(ledger.estateLiquidationIn)} = final cash ${number(ledger.finalCash)}. Total residual ${number(ledger.residual)}. Largest per-player residual ${number(ledger.maxPlayerResidual)}.`,
    '### Macro cash flow (per game)',
    table(['Cash flow', 'Amount'], macroRows),
    table(['Category', 'Bank in', 'Bank out', 'Between players', 'Estate liquidation', 'Net table cash'],
      LEDGER_CATEGORIES.filter((key) => capabilities.ledgerCategories.has(key) || hasFlow(key)).map((key) => {
        const entry = ledger.categories[key];
        return [categoryLabel(key), number(entry.bankIn), number(entry.bankOut), number(entry.playerTransfers), number(entry.estateLiquidationIn), number(entry.bankIn - entry.bankOut + entry.estateLiquidationIn)];
      })),
  ].join('\n\n'));
}

function tableSubsystemsSection(summary: BatchTelemetry, capabilities: BoardCapabilities): string {
  const { subsystems, subsystemRates: rates } = summary;
  const actionRows = ([
    ['Voluntary full-value mortgage', subsystems.voluntaryMortgage, capabilities.bank],
    ['Fixed deposit placement', subsystems.deposits, capabilities.bank],
    ['Redeem', subsystems.redeem, capabilities.mortgageable],
    ['Mortgaged buyout', subsystems.mortgagedBuyout, capabilities.mortgagedBuyout],
    ['Military strike', subsystems.militaryStrike, capabilities.militaryStrike],
    ['Media redraw', subsystems.redraw, capabilities.mediaRedraw],
    ['Bail', subsystems.bail, capabilities.bail],
  ] as const).filter(([, stats, active]) => active || stats.opportunities > 0);
  const casinoVariants = CASINO_VARIANTS.filter((variant) =>
    capabilities.casinoVariants.includes(variant) || subsystems.casino[variant].visits > 0);
  const parts: string[] = [];
  if (actionRows.length) {
    parts.push(table(['Action', 'Offers', 'Accepted', 'Pick rate'],
      actionRows.map(([label, stats]) => [label, stats.opportunities, stats.picks, percent(rate(stats))])));
  }
  if (capabilities.bank || subsystems.voluntaryMortgagedLots > 0) {
    parts.push(`Mortgaged lots: ${subsystems.voluntaryMortgagedLots} voluntary and ${subsystems.forcedMortgagedLots} forced. Redeemed lots: ${subsystems.redeemedLots}.`);
  } else if (capabilities.mortgageable || subsystems.forcedMortgagedLots > 0 || subsystems.redeemedLots > 0) {
    parts.push(`Forced mortgaged lots: ${subsystems.forcedMortgagedLots}. Redeemed lots: ${subsystems.redeemedLots}.`);
  }
  if (capabilities.bank || subsystems.deposits.picks > 0) {
    parts.push(subsystems.deposits.picks
      ? `Deposits averaged ${number(rates.meanDepositPrincipal)} over ${number(rates.meanDepositTermRounds)} rounds. ${percent(rates.depositEarlyWithdrawalRate)} broke early (${subsystems.deposits.earlyWithdrawals} of ${subsystems.deposits.picks}). ${subsystems.deposits.matured} matured, ${subsystems.deposits.forfeited} were forfeited, and ${subsystems.deposits.outstanding} were still active at the end.`
      : 'No fixed deposits were placed.');
  }
  if (capabilities.militaryStrike || subsystems.militaryStrike.picks > 0) {
    parts.push(subsystems.militaryStrike.picks
      ? `Military strikes targeted the leading opponent by net worth ${percent(rates.militaryStrikeLeaderTargetRate)} of the time and the striker's own tiles ${percent(rates.militaryStrikeSelfTargetRate)} of the time.`
      : 'No military strikes were made.');
  }
  if (casinoVariants.length) {
    parts.push(table(['Casino', 'Visits', 'Betting visits', 'Bets', 'Stakes paid', 'Mean wager', 'Net payout', 'Continue', 'Jail result', 'Actually jailed'],
      casinoVariants.map((variant) => {
        const stats = subsystems.casino[variant], casino = rates.casino[variant];
        return [heading(variant), stats.visits, stats.bettingVisits, stats.bets, number(stats.totalStakes), number(casino.meanStake), number(casino.net),
          percent(casino.continueRate), percent(casino.jailResultRate), percent(casino.jailedRate)];
      })));
  }
  return section('Subsystems', parts.join('\n\n'));
}

function agentSubsystemsSection(agents: AgentSpec[], summary: BatchTelemetry, title: string, capabilities: BoardCapabilities): string {
  const { subsystems } = summary;
  const hasBank = capabilities.bank || subsystems.voluntaryMortgage.opportunities > 0 || subsystems.deposits.opportunities > 0;
  const hasMortgageable = capabilities.mortgageable || subsystems.redeem.opportunities > 0 || subsystems.forcedMortgagedLots > 0;
  const hasBuyout = capabilities.mortgagedBuyout || subsystems.mortgagedBuyout.opportunities > 0;
  const hasMilitary = capabilities.militaryStrike || subsystems.militaryStrike.opportunities > 0;
  const hasMedia = capabilities.mediaRedraw || subsystems.redraw.opportunities > 0;
  const hasBail = capabilities.bail || subsystems.bail.opportunities > 0;
  const casinoVariants = CASINO_VARIANTS.filter((variant) =>
    capabilities.casinoVariants.includes(variant) || subsystems.casino[variant].visits > 0);
  const pickColumns: { header: string; value: (rates: SubsystemRates) => Cell }[] = [
    ...(hasBank ? [
      { header: 'Vol. mortgage', value: (rates: SubsystemRates) => percent(rates.voluntaryMortgageRate) },
      { header: 'Deposit', value: (rates: SubsystemRates) => percent(rates.depositPlacementRate) },
      { header: 'Avg term', value: (rates: SubsystemRates) => number(rates.meanDepositTermRounds) },
      { header: 'Early break', value: (rates: SubsystemRates) => percent(rates.depositEarlyWithdrawalRate) },
    ] : []),
    ...(hasMortgageable ? [{ header: 'Redeem', value: (rates: SubsystemRates) => percent(rates.redeemRate) }] : []),
    ...(hasBuyout ? [{ header: 'Buyout', value: (rates: SubsystemRates) => percent(rates.mortgagedBuyoutRate) }] : []),
    ...(hasMilitary ? [
      { header: 'Military', value: (rates: SubsystemRates) => percent(rates.militaryStrikeRate) },
      { header: 'Leader target', value: (rates: SubsystemRates) => percent(rates.militaryStrikeLeaderTargetRate) },
      { header: 'Self target', value: (rates: SubsystemRates) => percent(rates.militaryStrikeSelfTargetRate) },
    ] : []),
    ...(hasMedia ? [{ header: 'Media redraw', value: (rates: SubsystemRates) => percent(rates.redrawRate) }] : []),
    ...(hasBail ? [{ header: 'Bail', value: (rates: SubsystemRates) => percent(rates.bailRate) }] : []),
  ];
  const parts: string[] = [];
  if (pickColumns.length) {
    parts.push(table(['Agent', ...pickColumns.map((column) => column.header)], agents.map((agent) => {
      const rates = summary.subsystemRatesByAgent[agent]!;
      return [agent, ...pickColumns.map((column) => column.value(rates))];
    })));
  }
  if (hasBank) {
    parts.push(table(['Agent', 'Vol. lots', 'Forced lots', 'Redeemed', 'Deposits', 'Avg principal', 'Matured', 'Early', 'Forfeited', 'Active'],
      agents.map((agent) => {
        const stats = summary.subsystemsByAgent[agent]!, rates = summary.subsystemRatesByAgent[agent]!;
        return [agent, stats.voluntaryMortgagedLots, stats.forcedMortgagedLots, stats.redeemedLots, stats.deposits.picks,
          number(rates.meanDepositPrincipal), stats.deposits.matured, stats.deposits.earlyWithdrawals, stats.deposits.forfeited, stats.deposits.outstanding];
      })));
  } else if (hasMortgageable) {
    parts.push(table(['Agent', 'Forced lots', 'Redeemed'], agents.map((agent) => {
      const stats = summary.subsystemsByAgent[agent]!;
      return [agent, stats.forcedMortgagedLots, stats.redeemedLots];
    })));
  }
  if (casinoVariants.length) {
    parts.push(table(['Agent', 'Casino', 'Visits', 'Betting visits', 'Bets', 'Mean wager', 'Net payout', 'Continue', 'Jail result', 'Actually jailed'],
      agents.flatMap((agent) => casinoVariants.map((variant) => {
        const stats = summary.subsystemsByAgent[agent]!.casino[variant], casino = summary.subsystemRatesByAgent[agent]!.casino[variant];
        return [agent, heading(variant), stats.visits, stats.bettingVisits, stats.bets, number(casino.meanStake), number(casino.net),
          percent(casino.continueRate), percent(casino.jailResultRate), percent(casino.jailedRate)];
      }))));
  }
  return section(title, parts.join('\n\n'));
}

function decisionsSection(summary: BatchTelemetry, probeRollouts: number): string {
  const { fun } = summary;
  if (!fun.decisions.probed) {
    return section('Decision tension and persona disagreement',
      `${number(fun.nontrivialDecisionsPerGame)} nontrivial decisions per game. No rollout agents were seated, so decision tension and persona disagreement were not probed.`);
  }
  const decisionRow = (label: string, decision: DecisionBalance) => [label, decision.nontrivial, decision.probed, percent(decision.noBrainerRate),
    percent(decision.closeCallRate), percent(decision.disagreementRate), percent(decision.meanNormalizedUtilityGap),
    percent(decision.meanPairedDominance), percent(decision.meanWinRateMargin), percent(decision.meanHorizonWinRateMargin)];
  const probeNote = probeRollouts > 0
    ? 'The selected action, runner-up, and any distinct persona selection winners are compared out of sample on fresh shared seeds. For every nontrivial prompt probed, persona disagreement uses each persona’s winner on those fresh samples.'
    : 'The selected action and runner-up are compared on their final selection samples, so estimates can reflect selection bias. Persona disagreement uses the winners determined during selection.';
  return section('Decision tension and persona disagreement', [
    `${number(fun.nontrivialDecisionsPerGame)} nontrivial decisions per game. ${number(fun.decisions.rollouts)} trajectories, with ${number(fun.decisions.stepLimitedRollouts)} stopped by the answer cap.`,
    table(['Prompt', 'Choices', 'Probed', 'No-brainer', 'Close call', 'Disagreement', 'Utility gap', 'Paired win share', 'Win margin', 'Horizon lead margin'],
      [decisionRow('All', fun.decisions), ...Object.entries(fun.byPrompt).map(([label, decision]) => decisionRow(label, decision))]),
    `A nontrivial prompt has multiple distinct legal candidates. ${probeNote} Casino comparisons weight each immediate two-dice outcome class by its exact probability and reuse the cash-out continuation for every class on the same seed. The rational persona scores wealth share and standings across prompts. At the casino, it smooths changes in rank and first place, gives exact standings more weight near the end, and gives immediate cash losses more weight than equal gains.`,
    'Paired win share counts each utility tie as half a win. A share of 85% or more is a no-brainer, below 65% is a close call, and the range from 65% up to 85% is intermediate. The signed utility gap compares mean utilities. Win and horizon lead margins compare completed-game wins and first place at evaluation, respectively.',
  ].join('\n\n'));
}

function dramaSection(summary: BatchTelemetry, startCash: number): string {
  const { fun } = summary;
  return section('Drama and agency', [
    `${number(fun.leadChangesPerGame)} lead changes and ${number(fun.bigSwingsPerGame)} player-turn net-worth swings of at least 20% and $${number(Math.round(startCash * 0.1))} per game.`,
    fun.garbageTimeRatio === null ? 'Garbage time requires a completed game.' : `Garbage time accounted for ${percent(fun.garbageTimeRatio)} of observed rounds in completed games.`,
    table(['Round', 'Completed games observed', 'Leader held', 'Bottom-half entry won', 'Winner came from bottom half'],
      fun.drama.filter((slice) => slice.completedGamesReachingRound > 0).map((slice) => [slice.round, slice.completedGamesReachingRound, percent(slice.leaderHoldRate),
        percent(slice.comebackWinRate), percent(slice.winnersFromBottomHalfRate)])),
    'Garbage time counts the trailing run of round slices in which the eventual winner led with at least 1.6× the runner-up (or at least 50% of table worth with 3+ players alive). Comeback odds use one observation per bottom-half player, excluding the middle rank in odd-sized games.',
    `Players skipped ${percent(fun.skippedTurnRate)} of mover turns, averaging ${number(fun.skippedTurnsPerPlayerGame.jail)} skips for jail, ${number(fun.skippedTurnsPerPlayerGame.party)} for party and ${number(fun.skippedTurnsPerPlayerGame.stay)} for stay per player-game. ${percent(fun.passiveTurnRate)} of all mover turns and ${percent(fun.activePassiveTurnRate)} of active turns offered the mover zero nontrivial choices. The longest helpless streak was ${fun.maxConsecutiveHelplessRounds} rounds (mean personal maximum ${number(fun.meanPlayerMaxConsecutiveHelplessRounds)}).`,
  ].join('\n\n'));
}

function phaseTriple(byPhase: Record<TilePhase, TilePhaseBalance>, format: (phase: TilePhaseBalance) => string): string {
  return TILE_PHASES.map((phaseKey) => format(byPhase[phaseKey])).join(' / ');
}

function timingRow(label: string, tile: TileBalance): Cell[] {
  const { byPhase } = tile;
  return [
    label,
    number(tile.firstBuyRoundMedian),
    phaseTriple(byPhase, (phase) => percent(phase.buyPickRate)),
    phaseTriple(byPhase, (phase) => percent(phase.valueShare)),
    phaseTriple(byPhase, (phase) => phase.buyerWinRateAdded === null
      ? '—'
      : `${percentagePoints(phase.buyerWinRateAdded)} (${phase.buyerObservations}${phase.lowSampleBuyer ? '\\*' : ''})`),
    number(tile.attributedRoi),
  ];
}

function tileSections(summary: BatchTelemetry, pacing: BoardPacing): string[] {
  const { earlyEndRound, midEndRound } = pacing;
  const timingGroup = (label: string, tile?: TileBalance) => tile ? [timingRow(label, tile)] : [];
  const specialTiles = summary.tiles.filter((tile) => tile.type === 'special-city');
  return [
    section('Tile groups', [
      table(['Group', 'Tiles', ...TILE_HEADERS], [
        ...Object.entries(summary.byTileType).map(([key, tile]) => tileRow([heading(key), tile.tileCount], tile)),
        ...Object.entries(summary.byRegion).map(([key, tile]) => tileRow([regionNames[key as RegionKey], tile.tileCount], tile)),
        ...Object.entries(summary.byInvestmentKind).map(([key, tile]) => tileRow([investmentNames[key as InvestmentTileKind], tile.tileCount], tile)),
      ]),
      `In both tile tables, \\* marks fewer than ${MIN_EARLY_BUYER_OBSERVATIONS} early-buyer observations. Early buyers are unique player–tile pairs per completed game through round ${earlyEndRound}. For expensive tiles, early buyers’ win rates may partly reflect the cash and momentum that let those players buy early. Win rate added and its interval subtract the equal-chance baseline and are shown in percentage points. Rows with at most one buyer observation per game use Wilson score intervals. Rows and tile groups with multiple observations in any game use game-clustered ratio intervals.`,
    ].join('\n\n')),
    section(`Tile timing by phase (Early R1–${earlyEndRound} / Mid R${earlyEndRound + 1}–${midEndRound} / Late R${midEndRound + 1}+)`, [
      table(['Tile / Group', 'First-buy med', 'Buy pick (E / M / L)', 'Value share (E / M / L)', 'Buyer win lift (E / M / L)', 'Attributed ROI (×)'], [
        ...timingGroup('All cities', summary.byTileType.city),
        ...timingGroup('All special cities', summary.byTileType['special-city']),
        ...specialTiles.map((tile) => timingRow(tile.name, tile)),
        ...timingGroup('All investments', summary.byTileType.investment),
        ...Object.entries(summary.byInvestmentKind).map(([key, tile]) => timingRow(investmentNames[key as InvestmentTileKind], tile)),
      ]),
      `Phases partition rounds into Early (1–${earlyEndRound}), Mid (${earlyEndRound + 1}–${midEndRound}), and Late (${midEndRound + 1}+). Value share splits total direct revenue plus indirect value by the round it occurred. Buyer win lift counts unique buyers who acquired an unowned tile during that phase, with buyer count in parentheses (\\* marks fewer than 20 observations).`,
    ].join('\n\n')),
    section('All board tiles', [
      table(['Index', 'Tile', 'Type', ...TILE_HEADERS],
        summary.tiles.map((tile) => tileRow([tile.tileIndex, tile.name, heading(tile.type)], tile))),
      'A pass is a tile traversed forward without a landing. Landings include jumps with a resolved landing effect. Purchase and upgrade rates use affordable deed offers. Mean peak level includes zeroes for properties that never upgraded.',
      'Capital is purchase and upgrade cash paid. Cash ROI divides direct posted property revenue by capital. Attributed ROI also counts investment exchange dividends, Construction Co. savings from free Lv0-to-Lv1 upgrades, Singapore city rent bonuses, Pyongyang city rent savings, and Jerusalem buy/buyout/redeem savings. Military Base strikes contribute destroyed lot value and realized revenue prevented while the target stays lowered, minus strike fees. Media redraws contribute the estimated change in card value. Devil’s Island bail contributes protected off-turn collections and the rescued turn’s net-worth change. Total return also counts the ending lot value of unmortgaged properties held by surviving players.',
    ].join('\n\n')),
  ];
}

export function markdownReport(report: BalanceReport): string {
  const { config, meta, summary } = report;
  const { title, focus } = STUDY_META[config.study];
  const symmetric = new Set(config.agents).size === 1;
  const lineup = symmetric ? `${config.agents[0]} × ${config.agents.length}` : config.agents.join(', ');
  const metadata = [
    `${number(summary.games)} games · seed ${config.seed} · study ${config.study} · ${lineup}.`,
    config.settings.mode === 'limited' ? `Limited to ${config.settings.rounds} rounds.` : `Endless with a ${config.maxSimRounds}-round observation cap.`,
  ];
  const { mapId, dlcs } = normalizeSettings(config.settings);
  if (mapId !== DEFAULT_SETTINGS.mapId || dlcs.join() !== DEFAULT_SETTINGS.dlcs.join()) {
    metadata.push(`Map ${mapId} · DLCs ${dlcs.join(', ') || 'none'}.`);
  }
  if (meta.label) metadata.push(`Label ${meta.label}.`);
  if (meta.gitSha) metadata.push(`Git SHA ${meta.gitSha}${meta.gitDirty ? ' (dirty)' : ''}.`);
  if (meta.paramsPath) metadata.push(`Parameters ${meta.paramsPath}.`);
  if (config.agents.some(isRolloutAgent)) {
    if (config.finalistRollouts > 0) {
      metadata.push(`Screening uses ${config.rolloutsPerAction} shared continuation seeds per candidate.`);
      metadata.push(`Up to three finalists are ranked using the screening samples plus ${config.finalistRollouts} additional shared seeds each.`);
    } else {
      metadata.push(`Selection uses ${config.rolloutsPerAction} shared continuation seeds per candidate.`);
    }
    metadata.push(config.probeRollouts > 0
      ? `Decision probes use ${config.probeRollouts} fresh shared seeds for the selected action, runner-up, and any distinct persona selection winners.`
      : 'Decision probes reuse the selection samples.');
    metadata.push(`Casino rolls use exact immediate outcome probabilities. Trajectories run for up to ${config.horizonRounds} rounds and ${config.maxRolloutSteps} answers.`);
  }
  if (!symmetric && summary.games % config.agents.length !== 0) {
    metadata.push(`Seat and turn-order rotations balance evenly when --games is a multiple of ${config.agents.length}.`);
  }

  const match = resolveMatch(config.settings, meta.paramsOverrides ?? undefined);
  const pacing = boardPacing(match.board);
  const capabilities = boardCapabilities(match);
  const positionControlNote = `Seats and turn-order slots both rotate evenly across agents in blocks of ${config.agents.length} games. Win and rank use completed games.`;
  const sections = [`# ${title}`, `${focus}\n\n${metadata.join(' ')}`, markdownScorecard(evaluateScorecard(report))];
  if (config.study === 'balance') {
    sections.push(
      pacingSection(summary),
      positionFairnessSection(summary, 'Seat and turn order fairness', 'Win and rank use completed games. Final worth and observed bankruptcies include capped games.'),
      ledgerSection(summary, capabilities, pacing),
      tableSubsystemsSection(summary, capabilities),
      decisionsSection(summary, config.probeRollouts),
      dramaSection(summary, meta.balance.economy.startCash),
      ...tileSections(summary, pacing),
    );
  } else if (config.study === 'meta') {
    const standings = orderedAgents(summary.fairness.byAgent);
    const agentOrder = standings.map(([agent]) => agent);
    sections.push(
      agentStandingsSection(standings, summary, 'Playstyle standings'),
      positionFairnessSection(summary, 'Seat and turn order control', positionControlNote),
      decisionsSection(summary, config.probeRollouts),
      agentSubsystemsSection(agentOrder, summary, 'Subsystems by playstyle', capabilities),
      pacingSection(summary),
      dramaSection(summary, meta.balance.economy.startCash),
      ledgerSection(summary, capabilities, pacing),
      section('Study scope', 'Per-tile balance and early-buyer win-rate added are omitted from the meta report because unequal persona win rates bias early-buyer attribution. Run `--study balance` for symmetric board and tile metrics. Full raw metrics remain in `balance.json`.'),
    );
  } else {
    const standings = orderedAgents(summary.fairness.byAgent);
    const agentOrder = standings.map(([agent]) => agent);
    sections.push(
      agentStandingsSection(standings, summary, 'Agent strength ladder'),
      positionFairnessSection(summary, 'Seat and turn order control', positionControlNote),
      agentSubsystemsSection(agentOrder, summary, 'Subsystems by agent', capabilities),
      ledgerSection(summary, capabilities, pacing),
      section('Study scope', 'Table pacing/Gini, drama/garbage time, single-seat decision probes and tile balance are omitted from the ladder report because heterogeneous agent strength confounds them. Run `--study balance` for symmetric game balance or `--study meta` for equal-depth playstyle diversity; full raw metrics remain in `balance.json`.'),
    );
  }
  return sections.join('\n\n') + '\n';
}
