import type { Tile } from './catalog.ts';

export const BASE_CITY_PRICES = {
  wellington: 1600, canberra: 1800, sydney: 2600,
  jakarta: 1000, 'kuala-lumpur': 1400, bangkok: 1200, hanoi: 800,
  shenzhen: 3200, taipei: 2600, shanghai: 3000, beijing: 2800,
  tokyo: 3500, osaka: 2200, seoul: 2400,
  vladivostok: 800, yekaterinburg: 1000, moscow: 2000, 'saint-petersburg': 1600,
  warsaw: 1200, prague: 1400, vienna: 2200, budapest: 1000,
  berlin: 2400, paris: 3000, madrid: 2000, london: 3800,
  copenhagen: 2200, oslo: 2600, ottawa: 2000,
  washington: 2800, chicago: 2200, 'san-francisco': 4000,
  'mexico-city': 1200, havana: 600, 'san-jose': 1600,
  bogota: 800, 'buenos-aires': 1000, brasilia: 1200,
  pretoria: 800, tunis: 600, djibouti: 400, cairo: 1000,
  'abu-dhabi': 2200, dubai: 2800, tehran: 1000,
  islamabad: 600, 'new-delhi': 1000, mumbai: 1400,
} as const;

export type CityTileId = keyof typeof BASE_CITY_PRICES;

type ThreeLevels = readonly [number, number, number];
type FourLevels = readonly [number, number, number, number];

export const DEFAULT_BALANCE = {
  economy: {
    startCash: 25000, startPassBonus: 2000, startLandBonus: 3000, stockExchangeDividend: 150, taxFlatCityRate: 50, taxFlatInvestmentRate: 80,
    taxPercentageCashRate: 0.05, taxPercentageDepositRate: 0.08, nightclubFee: 100, forcedMortgageRate: 0.5, voluntaryMortgageRate: 1,
    mortgagedBuyoutRate: 1.5,
  },
  deposit: { step: 1000, minRounds: 5, maxRounds: 15, rateSlopeBps: 2, rateBaseBps: 20 },
  city: {
    upgradeCostRatio: 0.25, rentRatios: [0.2, 0.5, 1, 2] as FourLevels, monopolyRentBonus: 0.5,
    priceScale: 1, priceOverrides: {} as Partial<Record<CityTileId, number>>,
  },
  investment: {
    prices: { 'transport-company': 2000, 'construction-company': 4000, 'military-base': 3000, chokepoint: 2000, 'oil-company': 2000, 'media-organization': 3000, 'prison-island': 3000 },
    transportCompanyRents: [500, 1000, 2000] as ThreeLevels, chokepointTolls: [100, 150, 200, 250] as FourLevels,
    oilCompanyPassBonus: 400, mediaOrganizationNewsBonus: 200,
    prisonIslandJailBonus: 700, militaryStrikeFee: 500,
    militaryStrikeLootRate: 0.1, militaryStrikeTargetsByCount: [1, 2, 3] as ThreeLevels,
  },
  specialCity: {
    prices: { singapore: 4000, 'hong-kong': 5000, pyongyang: 3000, zurich: 4000, 'new-york': 5000, 'las-vegas': 3000, rio: 4000, jerusalem: 3000 },
    upgradeCosts: { singapore: 2000, 'hong-kong': 3000, pyongyang: 2000, zurich: 3000, 'new-york': 4000, 'las-vegas': 2000, rio: 3000, jerusalem: 2000 },
    hongKongRates: [0.03, 0.05, 0.07] as ThreeLevels, singaporeRentBonuses: [0.15, 0.25, 0.35] as ThreeLevels,
    pyongyangRentDiscounts: [0.1, 0.2, 0.3] as ThreeLevels, zurichBonuses: [50, 100, 150] as ThreeLevels,
    newYorkBonuses: [200, 300, 500] as ThreeLevels, rioBonuses: [100, 200, 300] as ThreeLevels,
    lasVegasPerPip: [300, 500, 700] as ThreeLevels, jerusalemDiscounts: [0.15, 0.25, 0.35] as ThreeLevels,
  },
  casino: {
    betStep: 100, defaultBet: 500, minBet: { lucky: 100, stakes: 200 },
    lucky: { singleHitMultiplier: 2, singleHitFee: 10, doubleHitMultiplier: 5, doubleHitFee: 100 },
    stakes: { fee: 100, basePips: 2, divisor: 5 },
  },
};

export type BalanceConfig = typeof DEFAULT_BALANCE;
export type SpecialCityTileId = keyof BalanceConfig['specialCity']['prices'];
export type InvestmentTileKind = keyof BalanceConfig['investment']['prices'];
export type CasinoVariant = keyof BalanceConfig['casino']['minBet'];

type DeepPartial<T> = T extends readonly number[] ? T : T extends object ? { [K in keyof T]?: DeepPartial<T[K]> } : T;
export type BalanceOverride = DeepPartial<BalanceConfig>;

const rates = new Set([
  'economy.taxPercentageCashRate', 'economy.taxPercentageDepositRate', 'economy.forcedMortgageRate', 'economy.voluntaryMortgageRate',
  'investment.militaryStrikeLootRate',
  'specialCity.hongKongRates', 'specialCity.pyongyangRentDiscounts', 'specialCity.jerusalemDiscounts',
]);
const multipliers = new Set(['economy.mortgagedBuyoutRate', 'city.upgradeCostRatio', 'city.rentRatios', 'city.monopolyRentBonus', 'specialCity.singaporeRentBonuses']);
const positiveIntegers = new Set([
  'economy.startCash', 'deposit.step', 'deposit.minRounds', 'deposit.maxRounds',
  'investment.militaryStrikeTargetsByCount',
  'casino.betStep', 'casino.defaultBet', 'casino.lucky.singleHitMultiplier', 'casino.lucky.doubleHitMultiplier',
]);
const positiveIntegerMaps = new Set(['city.priceOverrides', 'investment.prices', 'specialCity.prices', 'casino.minBet']);

type BalanceIssue =
  | [code: 'finiteNumber' | 'unitRate' | 'nonNegativeMultiplier' | 'positiveNumber' | 'positiveInteger' | 'nonNegativeInteger']
  | [code: 'unknownKey' | 'missingTupleValue' | 'object' | 'depositTermOrder' | 'depositRateLimit' | 'betStep']
  | [code: 'singleHitFee' | 'doubleHitFee' | 'stakesFee' | 'stakesBasePips']
  | [code: 'tupleLength', length: number]
  | [code: 'cityPrice', id: string]
  | [code: 'defaultBet', variant: CasinoVariant];

export class BalanceError extends Error {
  readonly path: string;
  readonly issue: BalanceIssue;

  constructor(path: string, issue: BalanceIssue) {
    super(`${path}: ${issue.join(':')}`);
    this.path = path;
    this.issue = issue;
  }
}

function invalid(path: string, ...issue: BalanceIssue): never {
  throw new BalanceError(path || 'balance', issue);
}

function numberValue(value: unknown, path: string, field = path): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) invalid(path, 'finiteNumber');
  if (rates.has(field)) {
    if (value < 0 || value > 1) invalid(path, 'unitRate');
  } else if (multipliers.has(field)) {
    if (value < 0) invalid(path, 'nonNegativeMultiplier');
  } else if (field === 'city.priceScale' || field === 'casino.stakes.divisor') {
    if (value <= 0) invalid(path, 'positiveNumber');
  } else {
    const positive = positiveIntegers.has(field) || positiveIntegerMaps.has(path.slice(0, path.lastIndexOf('.')));
    if (!Number.isSafeInteger(value) || value < (positive ? 1 : 0)) {
      invalid(path, positive ? 'positiveInteger' : 'nonNegativeInteger');
    }
  }
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function merge(defaults: unknown, value: unknown, path = ''): unknown {
  if (typeof defaults === 'number') return numberValue(value, path);
  if (Array.isArray(defaults)) {
    if (!Array.isArray(value) || value.length !== defaults.length) invalid(path, 'tupleLength', defaults.length);
    for (const key of Reflect.ownKeys(value)) {
      if (key !== 'length' && !Object.hasOwn(defaults, key)) invalid(`${path}.${String(key)}`, 'unknownKey');
    }
    return defaults.map((_, index) => {
      const itemPath = `${path}.${index}`;
      if (!Object.hasOwn(value, index)) invalid(itemPath, 'missingTupleValue');
      return numberValue(value[index], itemPath, path);
    });
  }
  if (!isRecord(defaults) || !isRecord(value)) invalid(path, 'object');
  const allowedKeys = path === 'city.priceOverrides' ? BASE_CITY_PRICES : defaults;
  for (const key of Reflect.ownKeys(value)) {
    if (!Object.hasOwn(allowedKeys, key)) invalid(path ? `${path}.${String(key)}` : String(key), 'unknownKey');
  }
  if (path === 'city.priceOverrides') {
    return Object.fromEntries(Object.getOwnPropertyNames(value).map((key) => [key, numberValue(value[key], `${path}.${key}`)]));
  }
  return Object.fromEntries(Object.entries(defaults).map(([key, fallback]) => {
    const childPath = path ? `${path}.${key}` : key;
    return [key, merge(fallback, Object.hasOwn(value, key) ? value[key] : fallback, childPath)];
  }));
}

export function resolveBalance(override?: BalanceOverride): BalanceConfig {
  const balance = merge(DEFAULT_BALANCE, override === undefined ? {} : override) as BalanceConfig;
  const { deposit, city, casino } = balance;
  if (deposit.minRounds > deposit.maxRounds) invalid('deposit.minRounds', 'depositTermOrder');
  if (deposit.rateSlopeBps * deposit.maxRounds + deposit.rateBaseBps > 10000) {
    invalid('deposit.rateSlopeBps', 'depositRateLimit');
  }
  for (const [id, basePrice] of Object.entries(BASE_CITY_PRICES)) {
    if (Object.hasOwn(city.priceOverrides, id)) continue;
    const price = Math.round((basePrice * city.priceScale) / 10) * 10;
    if (!Number.isSafeInteger(price) || price <= 0) invalid('city.priceScale', 'cityPrice', id);
  }
  for (const variant of ['lucky', 'stakes'] as const) {
    if (casino.minBet[variant] % casino.betStep !== 0) invalid(`casino.minBet.${variant}`, 'betStep');
    if (casino.defaultBet < casino.minBet[variant]) invalid('casino.defaultBet', 'defaultBet', variant);
  }
  if (casino.defaultBet % casino.betStep !== 0) invalid('casino.defaultBet', 'betStep');
  if (casino.lucky.singleHitFee > casino.minBet.lucky * casino.lucky.singleHitMultiplier) {
    invalid('casino.lucky.singleHitFee', 'singleHitFee');
  }
  if (casino.lucky.doubleHitFee > casino.minBet.lucky * casino.lucky.doubleHitMultiplier) {
    invalid('casino.lucky.doubleHitFee', 'doubleHitFee');
  }
  if (casino.stakes.fee > casino.minBet.stakes) invalid('casino.stakes.fee', 'stakesFee');
  if (casino.stakes.basePips > 2) invalid('casino.stakes.basePips', 'stakesBasePips');
  return balance;
}

export const BALANCE: BalanceConfig = resolveBalance();

function mergeLayer(previous: unknown, next: unknown): unknown {
  if (Array.isArray(next)) return next.slice();
  if (!isRecord(next)) return next;
  const base = isRecord(previous) ? previous : {};
  return { ...base, ...Object.fromEntries(Reflect.ownKeys(next).map((key) =>
    [key, mergeLayer(Reflect.get(base, key), Reflect.get(next, key))])) };
}

export function mergeBalanceOverrides(...overrides: (BalanceOverride | undefined)[]): BalanceOverride {
  let result: BalanceOverride = {};
  for (const override of overrides) {
    if (override !== undefined) result = mergeLayer(result, override) as BalanceOverride;
  }
  return result;
}

const depositRateBps = (balance: BalanceConfig, termRounds: number) => balance.deposit.rateSlopeBps * termRounds + balance.deposit.rateBaseBps;
export const depositRateFor = (balance: BalanceConfig, termRounds: number) => depositRateBps(balance, termRounds) / 10000;
export const depositInterestFor = (balance: BalanceConfig, principal: number, termRounds: number) =>
  Math.ceil((principal * termRounds * depositRateBps(balance, termRounds)) / 10000);

export function luckyCasinoPayoutFor(balance: BalanceConfig, bet: number, hits: number): number {
  const { lucky } = balance.casino;
  return hits === 2 ? bet * lucky.doubleHitMultiplier - lucky.doubleHitFee : hits === 1 ? bet * lucky.singleHitMultiplier - lucky.singleHitFee : 0;
}

export function stakesCasinoPayoutFor(balance: BalanceConfig, bet: number, diceSum: number): number {
  const { stakes } = balance.casino;
  return Math.round(((diceSum - stakes.basePips) / stakes.divisor) * (bet - stakes.fee));
}

export const cityRentFor = (balance: BalanceConfig, tile: Tile) => balance.city.rentRatios.map((ratio) => Math.round(tile.price * ratio));

export function specialCitySpecFor(balance: BalanceConfig): Record<SpecialCityTileId, { unit: 'percent' | 'money'; values: readonly [number, number, number] }> {
  const { specialCity } = balance;
  return {
    'hong-kong': { unit: 'percent', values: specialCity.hongKongRates },
    pyongyang: { unit: 'percent', values: specialCity.pyongyangRentDiscounts },
    zurich: { unit: 'money', values: specialCity.zurichBonuses },
    'new-york': { unit: 'money', values: specialCity.newYorkBonuses },
    'las-vegas': { unit: 'money', values: specialCity.lasVegasPerPip },
    rio: { unit: 'money', values: specialCity.rioBonuses },
    jerusalem: { unit: 'percent', values: specialCity.jerusalemDiscounts },
    singapore: { unit: 'percent', values: specialCity.singaporeRentBonuses },
  };
}
