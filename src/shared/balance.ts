export const BASE_CITY_PRICES = {
  Wellington: 1600, Canberra: 1800, Sydney: 2600,
  Jakarta: 1000, 'Kuala Lumpur': 1400, Bangkok: 1200, Hanoi: 800,
  Shenzhen: 3200, Taipei: 2600, Shanghai: 3000, Beijing: 2800,
  Tokyo: 3500, Osaka: 2200, Seoul: 2400,
  Vladivostok: 800, Yekaterinburg: 1000, Moscow: 2000, 'Saint Petersburg': 1600,
  Warsaw: 1200, Prague: 1400, Vienna: 2200, Budapest: 1000,
  Berlin: 2400, Paris: 3000, Madrid: 2000, London: 3800,
  Copenhagen: 2200, Oslo: 2600, Ottawa: 2000,
  Washington: 2800, Chicago: 2200, 'San Francisco': 4000,
  'Mexico City': 1200, Havana: 600, 'San José': 1600,
  Bogotá: 800, 'Buenos Aires': 1000, Brasília: 1200,
  Pretoria: 800, Tunis: 600, Djibouti: 400, Cairo: 1000,
  'Abu Dhabi': 2200, Dubai: 2800, Tehran: 1000,
  Islamabad: 600, 'New Delhi': 1000, Mumbai: 1400,
} as const;

type ThreeLevels = readonly [number, number, number];
type FourLevels = readonly [number, number, number, number];

export const DEFAULT_BALANCE = {
  economy: {
    startCash: 20000, startBonus: 3000, exchangeDividend: 500, taxFlatCityRate: 30, taxFlatInvestRate: 50,
    taxPercentCashRate: 0.03, taxPercentDepositRate: 0.05, nightclubFee: 100, forcedMortgageRate: 0.5, voluntaryMortgageRate: 1,
  },
  deposit: { step: 1000, minRounds: 5, maxRounds: 15, rateSlopeBps: 2, rateBaseBps: 20 },
  city: {
    upgradeCostRatio: 0.25, rentRatios: [0.15, 0.4, 0.8, 1.5] as FourLevels, monopolyRentBonus: 0.5,
    priceScale: 1, priceOverrides: {} as Record<string, number>,
  },
  invest: {
    prices: { transport: 2000, build: 4000, military: 3000, choke: 2000, oil: 2000, bbc: 3000, devil: 3000 },
    transportRents: [500, 1000, 2000] as ThreeLevels, chokeTolls: [100, 150, 200, 250] as FourLevels,
    oilPassBonus: 400, bbcNewsBonus: 200, devilsIslandJailBonus: 700, devilsIslandBailFee: 700, militaryStrikeFee: 500,
  },
  special: {
    prices: { Singapore: 5000, 'Hong Kong': 5000, Pyongyang: 4000, Zurich: 4000, 'New York': 5000, 'Las Vegas': 3000, Rio: 4000, Jerusalem: 3000 },
    upgradeCosts: { Singapore: 4000, 'Hong Kong': 3000, Pyongyang: 2000, Zurich: 3000, 'New York': 4000, 'Las Vegas': 2000, Rio: 3000, Jerusalem: 2000 },
    hongKongRates: [0.03, 0.05, 0.07] as ThreeLevels, singaporeRentBonuses: [0.1, 0.15, 0.2] as ThreeLevels,
    pyongyangRentDiscounts: [0.1, 0.15, 0.2] as ThreeLevels, zurichBonuses: [50, 100, 150] as ThreeLevels,
    newYorkBonuses: [200, 300, 500] as ThreeLevels, rioBonuses: [150, 300, 450] as ThreeLevels,
    lasVegasPerPip: [300, 500, 700] as ThreeLevels, jerusalemPerPip: [100, 200, 300] as ThreeLevels,
  },
  casino: {
    betStep: 100, defaultBet: 500, minBet: { lucky: 100, stakes: 200 },
    lucky: { singleHitMultiplier: 2, singleHitFee: 10, doubleHitMultiplier: 5, doubleHitFee: 100 },
    stakes: { fee: 100, basePips: 2, divisor: 5 },
  },
};

export type BalanceConfig = typeof DEFAULT_BALANCE;
export type SpecialCityName = keyof BalanceConfig['special']['prices'];
export type InvestKind = keyof BalanceConfig['invest']['prices'];
export type CasinoVariant = keyof BalanceConfig['casino']['minBet'];

type DeepPartial<T> = T extends readonly number[] ? T : T extends object ? { [K in keyof T]?: DeepPartial<T[K]> } : T;
export type BalanceOverride = DeepPartial<BalanceConfig>;

const rates = new Set([
  'economy.taxPercentCashRate', 'economy.taxPercentDepositRate', 'economy.forcedMortgageRate', 'economy.voluntaryMortgageRate',
  'special.hongKongRates', 'special.pyongyangRentDiscounts',
]);
const multipliers = new Set(['city.upgradeCostRatio', 'city.rentRatios', 'city.monopolyRentBonus', 'special.singaporeRentBonuses']);
const positiveIntegers = new Set([
  'economy.startCash', 'deposit.step', 'deposit.minRounds', 'deposit.maxRounds',
  'casino.betStep', 'casino.defaultBet', 'casino.lucky.singleHitMultiplier', 'casino.lucky.doubleHitMultiplier',
]);
const positiveIntegerMaps = new Set(['city.priceOverrides', 'invest.prices', 'special.prices', 'casino.minBet']);

function invalid(path: string, message: string): never {
  throw new Error(`${path || 'balance'}: ${message}`);
}

function numberValue(value: unknown, path: string, field = path): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) invalid(path, 'expected a finite number');
  if (rates.has(field)) {
    if (value < 0 || value > 1) invalid(path, 'expected a rate between 0 and 1');
  } else if (multipliers.has(field)) {
    if (value < 0) invalid(path, 'expected a non-negative multiplier');
  } else if (field === 'city.priceScale' || field === 'casino.stakes.divisor') {
    if (value <= 0) invalid(path, 'expected a positive number');
  } else {
    const positive = positiveIntegers.has(field) || positiveIntegerMaps.has(path.slice(0, path.lastIndexOf('.')));
    if (!Number.isSafeInteger(value) || value < (positive ? 1 : 0)) {
      invalid(path, positive ? 'expected a positive safe integer' : 'expected a non-negative safe integer');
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
    if (!Array.isArray(value) || value.length !== defaults.length) invalid(path, `expected a tuple of length ${defaults.length}`);
    for (const key of Reflect.ownKeys(value)) {
      if (key !== 'length' && !Object.hasOwn(defaults, key)) invalid(`${path}.${String(key)}`, 'unknown key');
    }
    return defaults.map((_, index) => {
      const itemPath = `${path}.${index}`;
      if (!Object.hasOwn(value, index)) invalid(itemPath, 'missing tuple value');
      return numberValue(value[index], itemPath, path);
    });
  }
  if (!isRecord(defaults) || !isRecord(value)) invalid(path, 'expected an object');
  const allowedKeys = path === 'city.priceOverrides' ? BASE_CITY_PRICES : defaults;
  for (const key of Reflect.ownKeys(value)) {
    if (!Object.hasOwn(allowedKeys, key)) invalid(path ? `${path}.${String(key)}` : String(key), 'unknown key');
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
  if (deposit.minRounds > deposit.maxRounds) invalid('deposit.minRounds', 'must not exceed deposit.maxRounds');
  if (deposit.rateSlopeBps * deposit.maxRounds + deposit.rateBaseBps > 10000) {
    invalid('deposit.rateSlopeBps', 'rate at deposit.maxRounds including deposit.rateBaseBps must not exceed 10000 bps');
  }
  for (const [name, basePrice] of Object.entries(BASE_CITY_PRICES)) {
    if (Object.hasOwn(city.priceOverrides, name)) continue;
    const price = Math.round((basePrice * city.priceScale) / 10) * 10;
    if (!Number.isSafeInteger(price) || price <= 0) invalid('city.priceScale', `must produce a positive safe integer price for ${name}`);
  }
  for (const variant of ['lucky', 'stakes'] as const) {
    if (casino.minBet[variant] % casino.betStep !== 0) invalid(`casino.minBet.${variant}`, 'must be a multiple of casino.betStep');
    if (casino.defaultBet < casino.minBet[variant]) invalid('casino.defaultBet', `must be at least casino.minBet.${variant}`);
  }
  if (casino.defaultBet % casino.betStep !== 0) invalid('casino.defaultBet', 'must be a multiple of casino.betStep');
  if (casino.lucky.singleHitFee > casino.minBet.lucky * casino.lucky.singleHitMultiplier) {
    invalid('casino.lucky.singleHitFee', 'must not exceed the single-hit payout at casino.minBet.lucky');
  }
  if (casino.lucky.doubleHitFee > casino.minBet.lucky * casino.lucky.doubleHitMultiplier) {
    invalid('casino.lucky.doubleHitFee', 'must not exceed the double-hit payout at casino.minBet.lucky');
  }
  if (casino.stakes.fee > casino.minBet.stakes) invalid('casino.stakes.fee', 'must not exceed casino.minBet.stakes');
  if (casino.stakes.basePips > 2) invalid('casino.stakes.basePips', 'must not exceed the lowest dice total (2)');
  return balance;
}

export const BALANCE_OVERRIDE: BalanceOverride | undefined = undefined;
export const BALANCE: BalanceConfig = resolveBalance(BALANCE_OVERRIDE);
