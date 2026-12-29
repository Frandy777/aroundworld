import type { BalanceConfig, BalanceOverride, CasinoVariant, InvestmentTileKind } from '../src/shared/balance.ts';
import type { RegionKey, TileType } from '../src/shared/catalog.ts';
import type { Ev, Flag, Prompt, RankRow, ResolvedSettings } from '../src/shared/types.ts';
import type { VisitProbabilities } from './visits.ts';

export const PERSONAS = ['rational', 'averse', 'gambler', 'shark'] as const;
export type Persona = typeof PERSONAS[number];
export const BASELINES = ['passive', 'random', 'greedy', 'cautious'] as const;
export type Baseline = typeof BASELINES[number];
export type AgentSpec = Baseline | `rollout:${Persona}`;
export const STUDIES = ['balance', 'meta', 'ladder'] as const;
export type Study = typeof STUDIES[number];
export type OpenAsk = Extract<Ev, { t: 'ask' }>;
export type PromptKind = Prompt['k'] | 'deed:buyout' | `pick:${Extract<Prompt, { k: 'pick' }>['rule']['k']}`;

export interface RolloutConfig {
  rolloutsPerAction: number;
  finalistRollouts: number;
  probeRollouts: number;
  horizonRounds: number;
  maxRolloutSteps: number;
}

export interface SimConfig extends RolloutConfig {
  study: Study;
  games: number;
  seed: number;
  workers: number;
  settings: ResolvedSettings;
  maxSimRounds: number;
  agents: AgentSpec[];
  balanceOverride?: BalanceOverride;
}

export interface DecisionProbe {
  personaWinners: Record<Persona, number>;
  normalizedUtilityGap: number;
  pairedDominance: number;
  winRateMargin: number;
  horizonWinRateMargin: number;
  tension: 'noBrainer' | 'closeCall' | 'intermediate';
  rollouts: number;
  stepLimitedRollouts: number;
}

export interface DecisionTotals extends Record<DecisionProbe['tension'], number> {
  nontrivial: number;
  probed: number;
  disagreements: number;
  normalizedUtilityGap: number;
  pairedDominance: number;
  winRateMargin: number;
  horizonWinRateMargin: number;
  rollouts: number;
  stepLimitedRollouts: number;
}

export const LEDGER_CATEGORIES = [
  'startPass', 'startLand', 'oilCompanyPass', 'stockExchangeDividend', 'zurichBonus', 'rioBonus',
  'newYorkBonus', 'mediaOrganizationBonus', 'prisonIslandBonus', 'depositInterest', 'depositPlacement',
  'depositMaturityPrincipal', 'depositEarlyPrincipal', 'casino', 'newsGain', 'newsLoss',
  'propertyBuy', 'propertyBuyout', 'propertyUpgrade', 'taxFlat', 'taxPercentage', 'nightclub', 'militaryStrikeFee',
  'cityRent', 'chokepointToll', 'hongKongLevy', 'lasVegas', 'transportCompanyRent', 'militaryStrikeLoot',
  'newsTransfer', 'voluntaryMortgage', 'forcedMortgage', 'redeem', 'bankruptcyCashReset',
] as const;
export type LedgerCategory = typeof LEDGER_CATEGORIES[number];

export interface LedgerFlow {
  bankIn: number;
  bankOut: number;
  playerTransfers: number;
  estateLiquidationIn: number;
}

export interface Ledger extends LedgerFlow {
  categories: Record<LedgerCategory, LedgerFlow>;
  initialCash: number;
  finalCash: number;
  cashEventDelta: number;
  bankruptcyCashReset: number;
  residual: number;
  maxPlayerResidual: number;
}

export const TILE_PHASES = ['early', 'mid', 'late'] as const;
export type TilePhase = (typeof TILE_PHASES)[number];
export const tilePhase = (round: number): TilePhase => (round <= 30 ? 'early' : round <= 80 ? 'mid' : 'late');

export interface TilePhaseTotals {
  buyOpportunities: number;
  buys: number;
  revenue: number;
  indirectValue: number;
  buyers: number[];
}

export interface TileTotals {
  passes: number;
  lands: number;
  buyOpportunities: number;
  buys: number;
  upgradeOpportunities: number;
  upgrades: number;
  peakLevel: number;
  revenue: number;
  indirectValue: number;
  endingAssetValue: number;
  capitalInvested: number;
  earlyBuyers: number[];
  firstBuyRound: number | null;
  phase: Record<TilePhase, TilePhaseTotals>;
}

export interface RoundSlice {
  round: number;
  completed: boolean;
  cash: number[];
  netWorth: number[];
  alive: number;
  gini: number;
  rank: number[];
}

export interface RateCounts { opportunities: number; picks: number }
export interface CasinoTotals {
  visits: number;
  bettingVisits: number;
  bets: number;
  totalWagered: number;
  totalStakes: number;
  totalPayouts: number;
  continue: RateCounts;
  jailResults: number;
  jailed: number;
}
export interface Subsystems {
  voluntaryMortgage: RateCounts;
  voluntaryMortgagedLots: number;
  forcedMortgagedLots: number;
  deposits: RateCounts & { totalPrincipal: number; totalTermRounds: number; earlyWithdrawals: number; matured: number; forfeited: number; outstanding: number };
  redeem: RateCounts;
  redeemedLots: number;
  mortgagedBuyout: RateCounts;
  militaryStrike: RateCounts & { leaderTargets: number; selfTargets: number };
  redraw: RateCounts;
  bail: RateCounts;
  casino: Record<CasinoVariant, CasinoTotals>;
}

export interface PlayerExperience {
  turns: number;
  passiveTurns: number;
  activeTurns: number;
  activePassiveTurns: number;
  skips: Record<Flag, number>;
  maxConsecutiveHelplessRounds: number;
}

export interface GameTelemetry {
  gameIndex: number;
  seed: number;
  agentsBySeat: AgentSpec[];
  turnOrder: number[];
  outcome: 'lastSurvivor' | 'roundLimit' | 'truncated';
  completedRounds: number;
  finalRound: number;
  firstBankruptcyRound: number | null;
  bankruptRounds: number[];
  finalRank: RankRow[];
  ledger: Ledger;
  tiles: TileTotals[];
  subsystems: Subsystems;
  subsystemsByPlayer: Subsystems[];
  rounds: RoundSlice[];
  decisions: Partial<Record<PromptKind, DecisionTotals>>;
  leadChanges: number;
  bigSwings: number;
  garbageRounds: number | null;
  players: PlayerExperience[];
}

export interface Distribution {
  min: number;
  p10: number;
  p25: number;
  median: number;
  mean: number;
  p75: number;
  p90: number;
  max: number;
}

export interface ConfidenceInterval { low: number; high: number }

export interface Fairness {
  games: number;
  completedGames: number;
  wins: number;
  winRate: number | null;
  winRateCi95: ConfidenceInterval | null;
  meanRank: number | null;
  bankruptcyRate: number;
  meanFinalNetWorth: number;
}

export interface TilePhaseBalance {
  buyOpportunities: number;
  buyPickRate: number | null;
  valuePerGame: number;
  valueShare: number | null;
  buyerObservations: number;
  buyerWinRateAdded: number | null;
  lowSampleBuyer: boolean;
}

export interface TileBalance {
  tileCount: number;
  passesPerGame: number;
  landsPerGame: number;
  buyOpportunities: number;
  buyOpportunitiesPerGame: number;
  buyPickRate: number | null;
  upgradeOpportunities: number;
  upgradePickRate: number | null;
  meanPeakLevel: number;
  meanRevenuePerGame: number;
  meanIndirectValuePerGame: number;
  revenue: number;
  indirectValue: number;
  endingAssetValue: number;
  capitalInvested: number;
  realizedRoi: number | null;
  attributedRoi: number | null;
  totalReturnRoi: number | null;
  earlyBuyerObservations: number;
  earlyBuyerWinRateAdded: number | null;
  earlyBuyerWinRateAddedCi95: ConfidenceInterval | null;
  lowSampleEarlyBuyer: boolean;
  firstBuyRoundMedian: number | null;
  byPhase: Record<TilePhase, TilePhaseBalance>;
}

export interface DecisionBalance extends DecisionTotals {
  noBrainerRate: number | null;
  closeCallRate: number | null;
  disagreementRate: number | null;
  meanNormalizedUtilityGap: number | null;
  meanPairedDominance: number | null;
  meanWinRateMargin: number | null;
  meanHorizonWinRateMargin: number | null;
}

export interface SubsystemRates {
  voluntaryMortgageRate: number | null;
  depositPlacementRate: number | null;
  meanDepositPrincipal: number | null;
  meanDepositTermRounds: number | null;
  depositEarlyWithdrawalRate: number | null;
  redeemRate: number | null;
  mortgagedBuyoutRate: number | null;
  militaryStrikeRate: number | null;
  militaryStrikeLeaderTargetRate: number | null;
  militaryStrikeSelfTargetRate: number | null;
  redrawRate: number | null;
  bailRate: number | null;
  casino: Record<CasinoVariant, {
    meanStake: number | null;
    continueRate: number | null;
    jailResultRate: number | null;
    jailedRate: number | null;
    net: number;
  }>;
}

export interface BatchTelemetry {
  games: number;
  outcomes: Record<GameTelemetry['outcome'], number>;
  completionRate: number;
  truncationRate: number;
  roundDistribution: Distribution;
  completedRoundDistribution: Distribution;
  firstBankruptcyGames: number;
  firstBankruptcyRound: Distribution | null;
  bankruptcyMilestones: { order: number; games: number; round: Distribution | null }[];
  lastSurvivorByRound: { maxRounds: number; games: number; rate: number }[];
  meanBankruptciesPerGame: number;
  roundCurves: { round: number; games: number; meanCash: number; meanNetWorth: number; meanGini: number; meanAlive: number }[];
  fairness: {
    byTurnOrderSlot: Fairness[];
    bySeat: Fairness[];
    byAgent: Partial<Record<AgentSpec, Fairness>>;
  };
  ledger: Ledger;
  ledgerMacro: {
    bankPrintPerGame: { total: number; start: number; stockExchange: number; specialCityAndInvestment: number; other: number };
    recurringSinkPerGame: number;
    capexPerGame: number;
    financingNetPerGame: number;
    netNonCapexPerGame: number;
    postExpansionCashDriftPerRound: number | null;
  };
  tiles: (TileBalance & { tileIndex: number; name: string; type: TileType; region: RegionKey | null; investmentKind: InvestmentTileKind | null })[];
  byTileType: Partial<Record<TileType, TileBalance>>;
  byRegion: Partial<Record<RegionKey, TileBalance>>;
  byInvestmentKind: Partial<Record<InvestmentTileKind, TileBalance>>;
  subsystems: Subsystems;
  subsystemRates: SubsystemRates;
  subsystemsByAgent: Partial<Record<AgentSpec, Subsystems>>;
  subsystemRatesByAgent: Partial<Record<AgentSpec, SubsystemRates>>;
  fun: {
    nontrivialDecisionsPerGame: number;
    decisions: DecisionBalance;
    byPrompt: Partial<Record<PromptKind, DecisionBalance>>;
    leadChangesPerGame: number;
    bigSwingsPerGame: number;
    drama: { round: number; completedGamesReachingRound: number; leaderHoldRate: number | null; comebackWinRate: number | null; winnersFromBottomHalfRate: number | null }[];
    garbageTimeRatio: number | null;
    skippedTurnsPerPlayerGame: Record<Flag, number>;
    passiveTurnRate: number | null;
    activePassiveTurnRate: number | null;
    skippedTurnRate: number | null;
    maxConsecutiveHelplessRounds: number;
    meanPlayerMaxConsecutiveHelplessRounds: number;
  };
}

export interface ReportMeta {
  createdAt: string;
  label: string | null;
  gitSha: string | null;
  gitDirty: boolean | null;
  paramsPath: string | null;
  paramsOverrides: BalanceOverride | null;
  balance: BalanceConfig;
}

export interface BalanceReport {
  schemaVersion: 6;
  config: Omit<SimConfig, 'workers' | 'balanceOverride'>;
  meta: ReportMeta;
  summary: BatchTelemetry;
  games: GameTelemetry[];
}

export interface WorkerJob { config: SimConfig; visits: VisitProbabilities }
export type WorkerCommand = { gameIndex: number } | { done: true };
export type WorkerMessage = { game: GameTelemetry } | { error: string };

const table = <Key extends string, Value>(keys: readonly Key[], create: () => Value) =>
  Object.fromEntries(keys.map((key) => [key, create()])) as Record<Key, Value>;
const flow = (): LedgerFlow => ({ bankIn: 0, bankOut: 0, playerTransfers: 0, estateLiquidationIn: 0 });
const counts = (): RateCounts => ({ opportunities: 0, picks: 0 });
const casino = (): CasinoTotals => ({ visits: 0, bettingVisits: 0, bets: 0, totalWagered: 0, totalStakes: 0, totalPayouts: 0, continue: counts(), jailResults: 0, jailed: 0 });
export const LEDGER_FLOW_KEYS = ['bankIn', 'bankOut', 'playerTransfers', 'estateLiquidationIn'] as const;
export const emptyLedger = (): Ledger => ({
  ...flow(), categories: table(LEDGER_CATEGORIES, flow), initialCash: 0, finalCash: 0, cashEventDelta: 0,
  bankruptcyCashReset: 0, residual: 0, maxPlayerResidual: 0,
});
export const emptySubsystems = (): Subsystems => ({
  voluntaryMortgage: counts(), voluntaryMortgagedLots: 0, forcedMortgagedLots: 0,
  deposits: { ...counts(), totalPrincipal: 0, totalTermRounds: 0, earlyWithdrawals: 0, matured: 0, forfeited: 0, outstanding: 0 },
  redeem: counts(), redeemedLots: 0, mortgagedBuyout: counts(), militaryStrike: { ...counts(), leaderTargets: 0, selfTargets: 0 },
  redraw: counts(), bail: counts(), casino: { lucky: casino(), stakes: casino() },
});
export const addSubsystems = (target: Subsystems, source: Subsystems): void => {
  for (const key of ['voluntaryMortgage', 'redeem', 'mortgagedBuyout', 'redraw', 'bail'] as const) {
    target[key].opportunities += source[key].opportunities;
    target[key].picks += source[key].picks;
  }
  target.voluntaryMortgagedLots += source.voluntaryMortgagedLots;
  target.forcedMortgagedLots += source.forcedMortgagedLots;
  target.redeemedLots += source.redeemedLots;
  for (const key of ['opportunities', 'picks', 'totalPrincipal', 'totalTermRounds', 'earlyWithdrawals', 'matured', 'forfeited', 'outstanding'] as const) {
    target.deposits[key] += source.deposits[key];
  }
  for (const key of ['opportunities', 'picks', 'leaderTargets', 'selfTargets'] as const) {
    target.militaryStrike[key] += source.militaryStrike[key];
  }
  for (const variant of ['lucky', 'stakes'] as const) {
    const targetCasino = target.casino[variant], sourceCasino = source.casino[variant];
    for (const key of ['visits', 'bettingVisits', 'bets', 'totalWagered', 'totalStakes', 'totalPayouts', 'jailResults', 'jailed'] as const) {
      targetCasino[key] += sourceCasino[key];
    }
    targetCasino.continue.opportunities += sourceCasino.continue.opportunities;
    targetCasino.continue.picks += sourceCasino.continue.picks;
  }
};
export const isRolloutAgent = (agent: AgentSpec): agent is `rollout:${Persona}` => agent.startsWith('rollout:');
export const emptyDecisions = (): DecisionTotals => ({
  nontrivial: 0, probed: 0, disagreements: 0, noBrainer: 0, closeCall: 0, intermediate: 0,
  normalizedUtilityGap: 0, pairedDominance: 0, winRateMargin: 0, horizonWinRateMargin: 0, rollouts: 0, stepLimitedRollouts: 0,
});

