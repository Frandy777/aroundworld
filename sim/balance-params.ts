import { BalanceError, resolveBalance, type BalanceOverride } from '../src/shared/balance.ts';

const messages = {
  finiteNumber: 'expected a finite number',
  unitRate: 'expected a rate between 0 and 1',
  nonNegativeMultiplier: 'expected a non-negative multiplier',
  positiveNumber: 'expected a positive number',
  positiveInteger: 'expected a positive safe integer',
  nonNegativeInteger: 'expected a non-negative safe integer',
  unknownKey: 'unknown key',
  missingTupleValue: 'missing tuple value',
  object: 'expected an object',
  depositTermOrder: 'must not exceed deposit.maxRounds',
  depositRateLimit: 'rate at deposit.maxRounds including deposit.rateBaseBps must not exceed 10000 bps',
  betStep: 'must be a multiple of casino.betStep',
  singleHitFee: 'must not exceed the single-hit payout at casino.minBet.lucky',
  doubleHitFee: 'must not exceed the double-hit payout at casino.minBet.lucky',
  stakesFee: 'must not exceed casino.minBet.stakes',
  stakesBasePips: 'must not exceed the lowest dice total (2)',
};

export function balanceErrorMessage(error: unknown): string {
  if (!(error instanceof BalanceError)) return error instanceof Error ? error.message : String(error);
  const [code, value] = error.issue;
  const text = code === 'tupleLength' ? `expected a tuple of length ${value}`
    : code === 'cityPrice' ? `must produce a positive safe integer price for ${value}`
    : code === 'defaultBet' ? `must be at least casino.minBet.${value}`
    : messages[code];
  return `${error.path}: ${text}`;
}

export function resolveRunParameters(input: unknown) {
  const overrides = input as BalanceOverride;
  return { overrides, balance: resolveBalance(overrides) };
}
