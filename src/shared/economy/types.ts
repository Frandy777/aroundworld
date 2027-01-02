import type { RegionKey, TileType } from '../catalog.ts';
import type { AccountId, LedgerPosting, LedgerState } from './ledger.ts';

export type EconomyModuleId = 'macro' | 'industry' | 'stock' | 'monetary';
export interface EconomyConfig {
  modules: readonly EconomyModuleId[];
  basePolicyRateBps: number;
  inflationTargetBps: number;
  maxTurnActions: number;
  historyLimit: number;
}

export interface MacroIndicators {
  round: number;
  gdp: number;
  cpi: number;
  inflationRateBps: number;
  policyRateBps: number;
  moneySupply: number;
  totalDebt: number;
  gini: number;
}

export interface EconomyContract {
  id: number;
  kind: 'deposit' | 'loan' | 'bond';
  issuer: AccountId;
  holder: AccountId;
  principal: number;
  rateBps: number;
  issuedRound: number;
  maturityRound: number;
  status: 'active' | 'settled' | 'defaulted';
}

export interface MacroState { cpi: number; inflationRateBps: number; roundGdpFlow: number; demandPressureBps: number }
export interface IndustryState { buildDemandIndex: number; energyOutputIndex: number; buildCostMultiplierBps: number }
export interface MonetaryState { policyRateBps: number; totalCreditIssued: number; defaultCount: number }
export interface StockMarketState { marketIndex: number; dividendYieldBps: number; volumeThisRound: number }

export interface EconomySlices {
  macro?: MacroState;
  industry?: IndustryState;
  monetary?: MonetaryState;
  stock?: StockMarketState;
}
export interface EconomyState extends EconomySlices {
  round: number;
  config: EconomyConfig;
  nextContractId: number;
  ledger: LedgerState;
  contracts: EconomyContract[];
  indicators: MacroIndicators;
  history: MacroIndicators[];
}

export type BoardSignal =
  | { k: 'cashFlow'; posting: LedgerPosting }
  | { k: 'propertyBought'; player: number; tile: number; tileType: TileType; cost: number; round: number }
  | { k: 'propertyUpgraded'; player: number; tile: number; region: RegionKey | null; cost: number; level: number; round: number }
  | { k: 'rentPaid'; payer: number; recipient: number; tile: number; amount: number; round: number }
  | { k: 'taxPaid'; player: number; tile: number; amount: number; round: number }
  | { k: 'playerBankrupt'; player: number; remainingCash: number; round: number };

export interface EconomyQuoteQuery { player?: number; tile?: number; region?: RegionKey | null }
export interface EconomyQuote {
  cityBuildCostMultiplier: number;
  cityRentMultiplier: number;
  taxRateMultiplier: number;
  policyRateBps: number;
}

export interface EconomyRoundContext {
  round: number;
  playerCash: readonly number[];
  playerNetWorth: readonly number[];
  alivePlayers: readonly number[];
}
export type ActionWindowPhase = 'preRoll' | 'liquidation';
export interface EconomyActionContext {
  phase: ActionWindowPhase;
  player: number;
  cash: number;
  round: number;
  shortfall?: number;
}
export interface EconomyAction {
  a: 'econ';
  m: EconomyModuleId;
  op: string;
  amount?: number;
  termRounds?: number;
  contractId?: number;
  symbol?: string;
}

export type EconomyEv =
  | { k: 'ledger'; posting: LedgerPosting }
  | ({ k: 'roundStep'; round: number; indicators: MacroIndicators } & EconomySlices)
  | { k: 'contractUpsert'; contract: EconomyContract }
  | { k: 'contractStatus'; contractId: number; status: EconomyContract['status'] }
  | ({ k: 'modulePatch' } & EconomySlices);

export interface EconomyCashTransfer { player: number; delta: number; counterparty: AccountId; category: string }
export interface EconomyTransition { events: EconomyEv[]; cashTransfers: EconomyCashTransfer[] }
