import type {
  BoardSignal, EconomyAction, EconomyActionContext, EconomyConfig, EconomyModuleId, EconomyQuote,
  EconomyQuoteQuery, EconomyRoundContext, EconomySlices, EconomyState, EconomyTransition,
} from './types.ts';

export const ECONOMY_MODULE_ORDER: readonly EconomyModuleId[] = ['macro', 'industry', 'monetary', 'stock'];

export interface EconomyModule {
  id: EconomyModuleId;
  init(config: EconomyConfig): EconomySlices;
  onSignal?(state: EconomyState, signal: BoardSignal): EconomySlices | undefined;
  stepRound?(state: EconomyState, context: EconomyRoundContext, rng: () => number): EconomySlices & Partial<EconomyTransition>;
  quote?(state: EconomyState, query: EconomyQuoteQuery): Partial<EconomyQuote>;
  legalActions?(state: EconomyState, context: EconomyActionContext): EconomyAction[];
  validateAction?(state: EconomyState, context: EconomyActionContext, action: EconomyAction): boolean;
  executeAction?(state: EconomyState, context: EconomyActionContext, action: EconomyAction, rng: () => number): EconomyTransition;
  playerNetWorth?(state: EconomyState, player: number): number;
}

export const modules: Record<EconomyModuleId, EconomyModule> = {
  macro: {
    id: 'macro',
    init: () => ({ macro: { cpi: 100, inflationRateBps: 0, roundGdpFlow: 0, demandPressureBps: 0 } }),
    onSignal({ macro }, signal) {
      if (!macro) return;
      // Only the activity signal counts toward GDP. The matching cash flow already books both accounts.
      const flow = signal.k === 'propertyBought' || signal.k === 'propertyUpgraded' ? signal.cost
        : signal.k === 'rentPaid' ? signal.amount : 0;
      if (flow) return { macro: { ...macro, roundGdpFlow: macro.roundGdpFlow + flow } };
    },
    stepRound({ macro, indicators }) {
      if (!macro) return {};
      const demandPressureBps = indicators.moneySupply ? Math.round(10_000 * macro.roundGdpFlow / indicators.moneySupply) : 0;
      return { macro: { ...macro, demandPressureBps, roundGdpFlow: 0 } };
    },
  },
  industry: {
    id: 'industry',
    init: () => ({ industry: { buildDemandIndex: 0, energyOutputIndex: 100, buildCostMultiplierBps: 10_000 } }),
    onSignal({ industry }, signal) {
      if (industry && (signal.k === 'propertyUpgraded' || signal.k === 'propertyBought' || signal.k === 'rentPaid')) {
        return { industry: { ...industry, buildDemandIndex: industry.buildDemandIndex + 1 } };
      }
    },
    stepRound: ({ industry }) => industry ? { industry: { ...industry, buildDemandIndex: 0 } } : {},
    quote: ({ industry }) => ({ cityBuildCostMultiplier: (industry?.buildCostMultiplierBps ?? 10_000) / 10_000 }),
  },
  monetary: {
    id: 'monetary',
    init: ({ basePolicyRateBps }) => ({ monetary: { policyRateBps: basePolicyRateBps, totalCreditIssued: 0, defaultCount: 0 } }),
    quote: ({ monetary, config }) => ({ policyRateBps: monetary?.policyRateBps ?? config.basePolicyRateBps }),
  },
  stock: {
    id: 'stock',
    init: () => ({ stock: { marketIndex: 100, dividendYieldBps: 0, volumeThisRound: 0 } }),
    stepRound: ({ stock }) => stock ? { stock: { ...stock, volumeThisRound: 0 } } : {},
  },
};
