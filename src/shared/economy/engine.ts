import { cloneLedger, createLedger, playerAccount, postLedger } from './ledger.ts';
import { ECONOMY_MODULE_ORDER, modules } from './module.ts';
import type {
  BoardSignal, EconomyAction, EconomyActionContext, EconomyConfig, EconomyEv, EconomyQuote, EconomyQuoteQuery,
  EconomyRoundContext, EconomySlices, EconomyState, EconomyTransition,
} from './types.ts';

export const DEFAULT_ECONOMY_CONFIG: EconomyConfig = {
  modules: [], basePolicyRateBps: 50, inflationTargetBps: 20, maxTurnActions: 16, historyLimit: 60,
};

export function resolveEconomyConfig(...overrides: (Partial<EconomyConfig> | undefined)[]): EconomyConfig | undefined {
  const enabled = new Set(overrides.flatMap((override) => override?.modules ?? []));
  if (!enabled.size) return undefined;
  for (const id of enabled) {
    if (!ECONOMY_MODULE_ORDER.includes(id)) throw new Error(`Unknown economy module: ${id}`);
  }
  const config = { ...DEFAULT_ECONOMY_CONFIG };
  for (const override of overrides) {
    if (override) Object.assign(config, Object.fromEntries(Object.entries(override).filter(([, value]) => value !== undefined)));
  }
  config.modules = ECONOMY_MODULE_ORDER.filter((id) => enabled.has(id));
  for (const limit of [config.maxTurnActions, config.historyLimit]) {
    if (!Number.isSafeInteger(limit) || limit < 0) throw new RangeError('Invalid economy limit');
  }
  return config;
}

function gini(values: readonly number[]): number {
  const sorted = values.map((value) => Math.max(0, value)).sort((a, b) => a - b);
  let total = 0, difference = 0;
  sorted.forEach((value, index) => {
    total += value;
    difference += (2 * index + 1 - sorted.length) * value;
  });
  return total ? difference / (sorted.length * total) : 0;
}

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);

export function createEconomy(config: EconomyConfig | undefined, initialPlayerCash: readonly number[]): EconomyState | null {
  const resolved = config && resolveEconomyConfig(config);
  if (!resolved) return null;
  const state: EconomyState = {
    round: 0, config: resolved, nextContractId: 1,
    ledger: createLedger(initialPlayerCash), contracts: [], history: [],
    indicators: {
      round: 0, gdp: 0, cpi: 100, inflationRateBps: 0, policyRateBps: resolved.basePolicyRateBps,
      moneySupply: sum(initialPlayerCash), totalDebt: 0, gini: gini(initialPlayerCash),
    },
  };
  for (const id of resolved.modules) Object.assign(state, modules[id].init(resolved));
  return state;
}

// Checkpoints, bot forks and previously emitted events must never share writable slices.
function copySlices({ macro, industry, monetary, stock }: EconomySlices): EconomySlices {
  return {
    ...(macro && { macro: { ...macro } }), ...(industry && { industry: { ...industry } }),
    ...(monetary && { monetary: { ...monetary } }), ...(stock && { stock: { ...stock } }),
  };
}

export function cloneEconomy(state: EconomyState): EconomyState {
  return {
    ...state, ...copySlices(state), config: { ...state.config, modules: [...state.config.modules] },
    ledger: cloneLedger(state.ledger), contracts: state.contracts.map((contract) => ({ ...contract })),
    indicators: { ...state.indicators }, history: state.history.map((indicators) => ({ ...indicators })),
  };
}

export function applyEconomyEvent(state: EconomyState, ev: EconomyEv): void {
  switch (ev.k) {
    case 'ledger': postLedger(state.ledger, ev.posting); break;
    case 'modulePatch': Object.assign(state, copySlices(ev)); break;
    case 'roundStep':
      Object.assign(state, copySlices(ev));
      state.round = ev.round;
      state.indicators = { ...ev.indicators };
      state.history.push({ ...ev.indicators });
      if (state.history.length > state.config.historyLimit) state.history.splice(0, state.history.length - state.config.historyLimit);
      break;
    case 'contractUpsert': {
      const index = state.contracts.findIndex(({ id }) => id === ev.contract.id);
      if (index === -1) state.contracts.push({ ...ev.contract });
      else state.contracts[index] = { ...ev.contract };
      state.nextContractId = Math.max(state.nextContractId, ev.contract.id + 1);
      break;
    }
    case 'contractStatus': {
      const contract = state.contracts.find(({ id }) => id === ev.contractId);
      if (contract) contract.status = ev.status;
      break;
    }
  }
}

export function recordBoardSignal(state: EconomyState, signal: BoardSignal): EconomyTransition {
  const events: EconomyEv[] = [];
  if (signal.k === 'cashFlow') events.push({ k: 'ledger', posting: signal.posting });
  if (signal.k === 'playerBankrupt' && signal.remainingCash) {
    // The board's bankruptcy event clears the balance even when no payment was due.
    events.push({ k: 'ledger', posting: {
      from: playerAccount(signal.player), to: 'bank', amount: signal.remainingCash, category: 'bankruptcyCashReset', round: signal.round,
    } });
  }
  const patch: EconomySlices = {};
  for (const id of state.config.modules) Object.assign(patch, modules[id].onSignal?.(state, signal));
  if (Object.keys(patch).length) events.push({ k: 'modulePatch', ...patch });
  return { events, cashTransfers: [] };
}

export function stepEconomyRound(state: EconomyState, context: EconomyRoundContext, rng: () => number): EconomyTransition {
  const { round, playerCash, playerNetWorth, alivePlayers } = context;
  if (round <= state.round) return { events: [], cashTransfers: [] };
  // Later slots see earlier slots' results without advancing the live state before the event.
  const next = { ...state };
  const transition: EconomyTransition = { events: [], cashTransfers: [] };
  for (const id of state.config.modules) {
    const result = modules[id].stepRound?.(next, context, rng);
    if (!result) continue;
    const { events, cashTransfers, ...slices } = result;
    Object.assign(next, slices);
    if (events) transition.events.push(...events);
    if (cashTransfers) transition.cashTransfers.push(...cashTransfers);
  }
  const indicators = {
    round, gdp: state.macro?.roundGdpFlow ?? 0, cpi: next.macro?.cpi ?? 100,
    inflationRateBps: next.macro?.inflationRateBps ?? 0, policyRateBps: next.monetary?.policyRateBps ?? state.config.basePolicyRateBps,
    moneySupply: sum(playerCash), gini: gini(alivePlayers.map((player) => playerNetWorth[player])),
    totalDebt: state.contracts.reduce((total, contract) =>
      contract.status === 'active' && contract.kind !== 'deposit' ? total + contract.principal : total, 0),
  };
  transition.events.unshift({ k: 'roundStep', round, indicators, ...copySlices(next) });
  return withTransferPostings(transition, round);
}

export function quoteEconomy(state: EconomyState | undefined, query: EconomyQuoteQuery = {}): EconomyQuote {
  const quote = {
    cityBuildCostMultiplier: 1, cityRentMultiplier: 1, taxRateMultiplier: 1,
    policyRateBps: (state?.config ?? DEFAULT_ECONOMY_CONFIG).basePolicyRateBps,
  };
  if (state) for (const id of state.config.modules) Object.assign(quote, modules[id].quote?.(state, query));
  return quote;
}

export function legalEconomyActions(state: EconomyState | undefined, context: EconomyActionContext): EconomyAction[] {
  if (!state) return [];
  return state.config.modules.flatMap((id) => modules[id].legalActions?.(state, context) ?? []);
}

const actionFields = ['a', 'm', 'op', 'amount', 'termRounds', 'contractId', 'symbol'];
function isAction(raw: unknown): raw is EconomyAction {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).some((key) => !actionFields.includes(key))) return false;
  const action = raw as Partial<EconomyAction>;
  if (action.a !== 'econ' || !action.m || !ECONOMY_MODULE_ORDER.includes(action.m)) return false;
  if (typeof action.op !== 'string' || !/^[a-zA-Z][\w-]{0,19}$/.test(action.op)) return false;
  if ('symbol' in action && (typeof action.symbol !== 'string' || !/^[A-Za-z0-9.-]{1,12}$/.test(action.symbol))) return false;
  for (const key of ['amount', 'termRounds', 'contractId'] as const) {
    if (!(key in action)) continue;
    const value = action[key];
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) return false;
  }
  return true;
}

export function validateEconomyAction(state: EconomyState | undefined, context: EconomyActionContext, raw: unknown): EconomyAction | undefined {
  if (!state || !isAction(raw) || !state.config.modules.includes(raw.m)) return;
  const module = modules[raw.m];
  if (module.executeAction && module.validateAction?.(state, context, raw)) return { ...raw };
}

export function executeEconomyAction(state: EconomyState, context: EconomyActionContext, action: EconomyAction, rng: () => number): EconomyTransition {
  const valid = validateEconomyAction(state, context, action);
  if (!valid) throw new Error('Invalid economy action');
  const transition = modules[valid.m].executeAction!(state, context, valid, rng);
  return withTransferPostings(transition, context.round);
}

function withTransferPostings(transition: EconomyTransition, round: number): EconomyTransition {
  // A module requests a transfer once. A player counterparty also needs a cash event, but shares the posting.
  const events = [...transition.events], cashTransfers = [...transition.cashTransfers];
  for (const { player, delta, counterparty, category } of transition.cashTransfers) {
    const account = playerAccount(player);
    const [from, to] = delta > 0 ? [counterparty, account] : [account, counterparty];
    events.push({ k: 'ledger', posting: { from, to, category, amount: Math.abs(delta), round } });
    if (counterparty.startsWith('player:')) {
      cashTransfers.push({ player: Number(counterparty.slice(7)), delta: -delta, counterparty: account, category });
    }
  }
  return { events, cashTransfers };
}

export function playerEconomyNetWorth(state: EconomyState | undefined, player: number): number {
  if (!state) return 0;
  const account = playerAccount(player);
  let worth = 0;
  for (const contract of state.contracts) {
    if (contract.status !== 'active') continue;
    if (contract.holder === account) worth += contract.principal;
    if (contract.issuer === account) worth -= contract.principal;
  }
  for (const id of state.config.modules) worth += modules[id].playerNetWorth?.(state, player) ?? 0;
  return worth;
}
