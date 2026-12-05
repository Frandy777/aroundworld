import { BASE_CITY_PRICES, DEFAULT_BALANCE, BalanceError, resolveBalance, type BalanceConfig, type BalanceOverride } from '../src/shared/balance.ts';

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

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const legacyBalanceGroups: ReadonlyMap<string, keyof BalanceConfig> = new Map([
  ['invest', 'investment'], ['special', 'specialCity'],
]);

const legacyEconomyFields: ReadonlyMap<string, keyof BalanceConfig['economy']> = new Map([
  ['taxPercentCashRate', 'taxPercentageCashRate'], ['taxPercentDepositRate', 'taxPercentageDepositRate'],
]);

const legacyInvestmentKinds = new Map([
  ['transport', 'transport-company'], ['build', 'construction-company'], ['military', 'military-base'],
  ['choke', 'chokepoint'], ['oil', 'oil-company'], ['oilCompany', 'oil-company'],
  ['bbc', 'media-organization'], ['devil', 'prison-island'],
]);

const legacyInvestmentFields: ReadonlyMap<string, keyof BalanceConfig['investment']> = new Map([
  ['transportRents', 'transportCompanyRents'],
  ['chokeTolls', 'chokepointTolls'],
  ['oilPassBonus', 'oilCompanyPassBonus'],
  ['bbcNewsBonus', 'mediaOrganizationNewsBonus'],
  ['devilsIslandJailBonus', 'prisonIslandJailBonus'],
  ['devilsIslandBailFee', 'prisonIslandBailFee'],
]);

export function normalizeKeys<T>(values: Record<string, T>, aliases: ReadonlyMap<string, string>, label: string): Record<string, T> {
  const entries = new Map<string, T>();
  for (const [key, value] of Object.entries(values)) {
    const canonicalKey = aliases.get(key) ?? key;
    if (entries.has(canonicalKey)) throw new Error(`Duplicate ${label}: ${canonicalKey}`);
    entries.set(canonicalKey, value);
  }
  return Object.fromEntries(entries);
}

export function normalizeInvestmentKeys<T>(values: Record<string, T>): Record<string, T> {
  return normalizeKeys(values, legacyInvestmentKinds, 'investment tile kind');
}

function tileKeys(value: unknown, allowed: object, path: string): unknown {
  if (!isRecord(value)) return value;
  const entries = new Map<string, unknown>();
  for (const [key, amount] of Object.entries(value)) {
    const slug = key.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/ +/g, '-');
    const id = Object.hasOwn(allowed, slug) ? slug : key;
    if (entries.has(id)) throw new Error(`${path}.${id}: duplicate tile key`);
    entries.set(id, amount);
  }
  return Object.fromEntries(entries);
}

export function resolveRunParameters(input: unknown) {
  let value = input;
  // Overlays and saved reports can contain keys from before balance field and tile renames.
  if (isRecord(input)) {
    const groups = normalizeKeys(input, legacyBalanceGroups, 'balance group');
    value = Object.fromEntries(Object.entries(groups).map(([group, fields]) => {
      if (group === 'economy' && isRecord(fields)) {
        const normalized = normalizeKeys(fields, legacyEconomyFields, 'economy balance field');
        const { startBonus, ...economy } = normalized;
        if (Object.hasOwn(normalized, 'startBonus') && !Object.hasOwn(economy, 'startPassBonus') && !Object.hasOwn(economy, 'startLandBonus')) {
          return [group, { ...economy, startPassBonus: startBonus, startLandBonus: startBonus }];
        }
        return [group, economy];
      }
      if (group === 'investment' && isRecord(fields)) {
        const investment = normalizeKeys(fields, legacyInvestmentFields, 'investment balance field');
        if (isRecord(investment.prices)) investment.prices = normalizeInvestmentKeys(investment.prices);
        return [group, investment];
      }
      if (group === 'city' && isRecord(fields) && Object.hasOwn(fields, 'priceOverrides')) {
        return [group, { ...fields, priceOverrides: tileKeys(fields.priceOverrides, BASE_CITY_PRICES, 'city.priceOverrides') }];
      }
      if (group === 'specialCity' && isRecord(fields)) {
        return [group, Object.fromEntries(Object.entries(fields).map(([key, field]) => [
          key, key === 'prices' || key === 'upgradeCosts' ? tileKeys(field, DEFAULT_BALANCE.specialCity[key], `specialCity.${key}`) : field,
        ]))];
      }
      return [group, fields];
    }));
  }
  const overrides = value as BalanceOverride;
  return { overrides, balance: resolveBalance(overrides) };
}
