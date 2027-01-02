export type AccountId = `player:${number}` | 'bank' | 'treasury' | 'central-bank' | 'market';
export const playerAccount = (player: number): AccountId => `player:${player}`;

export interface LedgerPosting {
  from: AccountId;
  to: AccountId;
  amount: number;
  category: string;
  round: number;
  tile?: number;
}

export interface LedgerState {
  balances: Record<string, number>;
  flowsByCategory: Record<string, number>;
  totalTransfers: number;
  entryCount: number;
}

export function createLedger(initialPlayerCash: readonly number[]): LedgerState {
  const ledger: LedgerState = {
    balances: { bank: 0, treasury: 0, 'central-bank': 0, market: 0 },
    flowsByCategory: {}, totalTransfers: 0, entryCount: 0,
  };
  initialPlayerCash.forEach((amount, player) => {
    const to = playerAccount(player);
    ledger.balances[to] = 0;
    postLedger(ledger, { from: 'central-bank', to, amount, category: 'initialCash', round: 0 });
  });
  return ledger;
}

export function cloneLedger(ledger: LedgerState): LedgerState {
  return { ...ledger, balances: { ...ledger.balances }, flowsByCategory: { ...ledger.flowsByCategory } };
}

export function postLedger(ledger: LedgerState, { from, to, amount, category }: LedgerPosting): void {
  if (!Number.isSafeInteger(amount) || amount < 0) throw new RangeError('Invalid ledger amount');
  if (!amount) return;
  const { balances, flowsByCategory } = ledger;
  balances[from] = (balances[from] ?? 0) - amount;
  balances[to] = (balances[to] ?? 0) + amount;
  flowsByCategory[category] = (flowsByCategory[category] ?? 0) + amount;
  ledger.entryCount++;
  if (from.startsWith('player:') && to.startsWith('player:')) ledger.totalTransfers++;
}

export function ledgerResidual(ledger: LedgerState, playerCash: readonly number[]) {
  const totalResidual = Object.values(ledger.balances).reduce((sum, value) => sum + value, 0);
  const maxPlayerResidual = playerCash.reduce((max, cash, player) =>
    Math.max(max, Math.abs((ledger.balances[playerAccount(player)] ?? 0) - cash)), 0);
  return { totalResidual, maxPlayerResidual };
}

function cashCounterparty(source: string): AccountId {
  switch (source) {
    case 'taxFlat': case 'taxPercentage': return 'treasury';
    case 'propertyBuy': case 'propertyUpgrade': case 'propertyBuyout': case 'mortgage': case 'redeem':
    case 'casinoStake': case 'casinoPayout': case 'nightclub': case 'militaryStrikeFee':
    case 'depositPlacement': case 'depositEarlyPrincipal': case 'depositMaturityPrincipal':
    case 'bankruptcyCashReset': return 'bank';
    default: return 'central-bank';
  }
}

export function accountsForCashSource(source: string, player: number, delta: number): [AccountId, AccountId] {
  const account = playerAccount(player), counterparty = cashCounterparty(source);
  return delta > 0 ? [counterparty, account] : [account, counterparty];
}
