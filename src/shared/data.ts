import { BALANCE, BASE_CITY_PRICES, type CasinoVariant, type InvestmentTileKind, type CityTileId, type SpecialCityTileId } from './balance.ts';

export { BALANCE, DEFAULT_BALANCE, resolveBalance, type BalanceConfig, type BalanceOverride, type CasinoVariant, type CityTileId, type InvestmentTileKind, type SpecialCityTileId } from './balance.ts';

export const REGION_COLORS = {
  oceania: 0x41a6f6, 'southeast-asia': 0xa7f070, china: 0xe43b44,
  'japan-korea': 0xff9ec4, russia: 0x3b5dc9, 'eastern-europe': 0x2fa8a0,
  'western-europe': 0x9c5fd0, 'north-atlantic': 0xb8c7d6, 'united-states': 0xef7d57,
  'central-america': 0xf4d35e, 'south-america': 0x38b764, africa: 0xa8683a,
  'middle-east': 0xe0a458, 'south-asia': 0xd44fa0,
};

export type RegionKey = keyof typeof REGION_COLORS;
export const REGION_KEYS: readonly RegionKey[] = Object.keys(REGION_COLORS) as RegionKey[];

// One entry per seat: its name and colour (the colour also picks the player's hat and hair).
export const PLAYER_DEFS = [
  { name: 'Ruby', color: 0xff4d5e }, { name: 'Azure', color: 0x4da3ff },
  { name: 'Jade', color: 0x3ddc84 }, { name: 'Amber', color: 0xffc83d },
];
export const MAX_PLAYERS = PLAYER_DEFS.length;
export const {
  startCash: START_CASH, startPassBonus: START_PASS_BONUS, startLandBonus: START_LAND_BONUS, stockExchangeDividend: STOCK_EXCHANGE_DIVIDEND,
  taxFlatCityRate: TAX_FLAT_CITY_RATE, taxFlatInvestmentRate: TAX_FLAT_INVESTMENT_RATE,
  taxPercentageCashRate: TAX_PERCENTAGE_CASH_RATE, taxPercentageDepositRate: TAX_PERCENTAGE_DEPOSIT_RATE, nightclubFee: NIGHTCLUB_FEE,
  forcedMortgageRate: FORCED_MORTGAGE_RATE, voluntaryMortgageRate: VOLUNTARY_MORTGAGE_RATE,
  mortgagedBuyoutRate: MORTGAGED_BUYOUT_RATE,
} = BALANCE.economy;
export const { step: DEPOSIT_STEP, minRounds: DEPOSIT_MIN_ROUNDS, maxRounds: DEPOSIT_MAX_ROUNDS } = BALANCE.deposit;
const depositRateBps = (termRounds: number) => BALANCE.deposit.rateSlopeBps * termRounds + BALANCE.deposit.rateBaseBps;
export const depositRate = (termRounds: number) => depositRateBps(termRounds) / 10000;
export const depositInterest = (principal: number, termRounds: number) => Math.ceil((principal * termRounds * depositRateBps(termRounds)) / 10000);

export const {
  transportCompanyRents: TRANSPORT_COMPANY_RENTS, chokepointTolls: CHOKEPOINT_TOLLS,
  oilCompanyPassBonus: OIL_COMPANY_PASS_BONUS, mediaOrganizationNewsBonus: MEDIA_ORGANIZATION_NEWS_BONUS,
  prisonIslandJailBonus: PRISON_ISLAND_JAIL_BONUS, militaryStrikeFee: MILITARY_STRIKE_FEE,
  militaryStrikeLootRate: MILITARY_STRIKE_LOOT_RATE, militaryStrikeTargetsByCount: MILITARY_STRIKE_TARGETS_BY_COUNT,
} = BALANCE.investment;

export const INVESTMENT_PRICES: Record<InvestmentTileKind, number> = BALANCE.investment.prices;

export const MONOPOLY_RENT_BONUS = BALANCE.city.monopolyRentBonus;
export const {
  hongKongRates: HONG_KONG_RATES, singaporeRentBonuses: SINGAPORE_RENT_BONUSES, pyongyangRentDiscounts: PYONGYANG_RENT_DISCOUNTS,
  zurichBonuses: ZURICH_BONUSES, newYorkBonuses: NEW_YORK_BONUSES, rioBonuses: RIO_BONUSES,
  lasVegasPerPip: LAS_VEGAS_PER_PIP, jerusalemDiscounts: JERUSALEM_DISCOUNTS,
} = BALANCE.specialCity;

export const SPECIAL_CITY_SPEC: Record<SpecialCityTileId, { unit: 'percent' | 'money'; values: readonly [number, number, number] }> = {
  'hong-kong': { unit: 'percent', values: HONG_KONG_RATES },
  pyongyang: { unit: 'percent', values: PYONGYANG_RENT_DISCOUNTS },
  zurich: { unit: 'money', values: ZURICH_BONUSES },
  'new-york': { unit: 'money', values: NEW_YORK_BONUSES },
  'las-vegas': { unit: 'money', values: LAS_VEGAS_PER_PIP },
  rio: { unit: 'money', values: RIO_BONUSES },
  jerusalem: { unit: 'percent', values: JERUSALEM_DISCOUNTS },
  singapore: { unit: 'percent', values: SINGAPORE_RENT_BONUSES },
};

// City -> country code, which picks its flag.
export const COUNTRY: Partial<Record<TileId, string>> = {
  wellington: 'nz', canberra: 'au', sydney: 'au', jakarta: 'id', singapore: 'sg', 'kuala-lumpur': 'my', bangkok: 'th', hanoi: 'vn',
  'hong-kong': 'hk', shenzhen: 'cn', taipei: 'tw', shanghai: 'cn', beijing: 'cn', tokyo: 'jp', osaka: 'jp', seoul: 'kr', pyongyang: 'kp',
  vladivostok: 'ru', yekaterinburg: 'ru', moscow: 'ru', 'saint-petersburg': 'ru', warsaw: 'pl', prague: 'cz', vienna: 'at', budapest: 'hu',
  berlin: 'de', zurich: 'ch', paris: 'fr', madrid: 'es', london: 'gb', copenhagen: 'dk', oslo: 'no', ottawa: 'ca',
  'new-york': 'us', washington: 'us', chicago: 'us', 'san-francisco': 'us', 'las-vegas': 'us', 'mexico-city': 'mx', havana: 'cu', 'san-jose': 'cr',
  bogota: 'co', 'buenos-aires': 'ar', rio: 'br', brasilia: 'br', pretoria: 'za', tunis: 'tn', djibouti: 'dj', cairo: 'eg',
  jerusalem: 'il', 'abu-dhabi': 'ae', dubai: 'ae', tehran: 'ir', islamabad: 'pk', 'new-delhi': 'in', mumbai: 'in',
};

export type PublicTileKind = 'start' | 'jail' | 'go-to-jail' | 'stock-exchange' | 'tax-bureau' | 'casino' | 'nightclub' | 'bank' | 'news-agency' | 'area-51';
export const PUBLIC_COLORS: Record<PublicTileKind, number> = {
  start: 0x38b764, jail: 0x8a8fa3, 'go-to-jail': 0xd9423e, 'stock-exchange': 0x2d7d6f, 'tax-bureau': 0x7a5c3e,
  casino: 0xb02a6b, nightclub: 0x6a3fb5, bank: 0x3b7bd9, 'news-agency': 0xe8b53a, 'area-51': 0x2bb5c8,
};

export type InvestmentTileId =
  | 'strait-of-malacca' | 'cscec' | 'china-railway' | 'west-sea-base' | 'vinci'
  | 'bbc' | 'maersk' | 'bering-strait' | 'united-airlines' | 'devils-island'
  | 'white-sands-base' | 'panama-canal' | 'pdvsa' | 'damascus-base' | 'saudi-aramco'
  | 'strait-of-hormuz';
export type PublicTileId = Exclude<PublicTileKind, 'stock-exchange'> | 'hkex' | 'lse' | 'nasdaq';
export type TileId = CityTileId | SpecialCityTileId | InvestmentTileId | PublicTileId;

export type TileType = 'city' | 'special-city' | 'investment' | 'public';
export type TaxVariant = 'flat' | 'percentage';
export const { betStep: CASINO_BET_STEP, defaultBet: CASINO_DEFAULT_BET, minBet: CASINO_MIN_BET } = BALANCE.casino;
const { lucky, stakes } = BALANCE.casino;
export const luckyCasinoPayout = (bet: number, hits: number): number =>
  hits === 2 ? bet * lucky.doubleHitMultiplier - lucky.doubleHitFee : hits === 1 ? bet * lucky.singleHitMultiplier - lucky.singleHitFee : 0;
export const stakesCasinoPayout = (bet: number, diceSum: number): number =>
  Math.round(((diceSum - stakes.basePips) / stakes.divisor) * (bet - stakes.fee));

interface TileBase {
  i: number; price: number; upgradeCost: number; casinoVariant?: CasinoVariant; taxVariant?: TaxVariant; color: number;
}

export type Tile = TileBase & (
  | { type: 'city'; kind: 'city'; region: RegionKey; id: CityTileId }
  | { type: 'special-city'; kind: 'special-city'; region: RegionKey; id: SpecialCityTileId }
  | { type: 'investment'; kind: InvestmentTileKind; region: null; id: InvestmentTileId }
  | { type: 'public'; kind: PublicTileKind; region: null; id: PublicTileId }
);

const city = (region: RegionKey, id: CityTileId) => {
  const basePrice = BASE_CITY_PRICES[id];
  const price = BALANCE.city.priceOverrides[id] ?? Math.round((basePrice * BALANCE.city.priceScale) / 10) * 10;
  return { type: 'city', kind: 'city', region, id, price, upgradeCost: Math.round(price * BALANCE.city.upgradeCostRatio), color: REGION_COLORS[region] } as const;
};
const specialCity = (region: RegionKey, id: SpecialCityTileId) =>
  ({ type: 'special-city', kind: 'special-city', region, id, price: BALANCE.specialCity.prices[id], upgradeCost: BALANCE.specialCity.upgradeCosts[id], color: REGION_COLORS[region] } as const);
const investment = (kind: InvestmentTileKind, id: InvestmentTileId) =>
  ({ type: 'investment', kind, region: null, id, price: INVESTMENT_PRICES[kind], upgradeCost: 0, color: 0x7d8aa6 } as const);
const pub = (id: PublicTileId, variants?: Pick<TileBase, 'casinoVariant' | 'taxVariant'>) => {
  const kind = id === 'hkex' || id === 'lse' || id === 'nasdaq' ? 'stock-exchange' : id;
  return { type: 'public', kind, region: null, id, ...variants, price: 0, upgradeCost: 0, color: PUBLIC_COLORS[kind] } as const;
};

// The loop, clockwise from START (see the map in the rules).
export const TILES: Tile[] = [
  pub('start'), city('oceania', 'wellington'), city('oceania', 'canberra'), city('oceania', 'sydney'),
  city('southeast-asia', 'jakarta'), specialCity('southeast-asia', 'singapore'), investment('chokepoint', 'strait-of-malacca'),
  city('southeast-asia', 'kuala-lumpur'), pub('casino', { casinoVariant: 'lucky' }), city('southeast-asia', 'bangkok'),
  pub('nightclub'), city('southeast-asia', 'hanoi'), pub('hkex'), specialCity('china', 'hong-kong'),
  city('china', 'shenzhen'), investment('construction-company', 'cscec'), city('china', 'taipei'), pub('news-agency'),
  city('china', 'shanghai'), investment('transport-company', 'china-railway'), city('china', 'beijing'),
  city('japan-korea', 'tokyo'), city('japan-korea', 'osaka'), city('japan-korea', 'seoul'),
  investment('military-base', 'west-sea-base'), specialCity('japan-korea', 'pyongyang'), pub('jail'),
  city('russia', 'vladivostok'), city('russia', 'yekaterinburg'), pub('news-agency'), city('russia', 'moscow'),
  city('russia', 'saint-petersburg'), city('eastern-europe', 'warsaw'), city('eastern-europe', 'prague'),
  city('eastern-europe', 'vienna'), city('eastern-europe', 'budapest'), pub('bank'), city('western-europe', 'berlin'),
  specialCity('western-europe', 'zurich'), investment('construction-company', 'vinci'), city('western-europe', 'paris'), pub('tax-bureau', { taxVariant: 'flat' }),
  city('western-europe', 'madrid'), investment('media-organization', 'bbc'), city('western-europe', 'london'), pub('lse'),
  investment('transport-company', 'maersk'), city('north-atlantic', 'copenhagen'), pub('news-agency'), city('north-atlantic', 'oslo'),
  pub('go-to-jail'), investment('chokepoint', 'bering-strait'), city('north-atlantic', 'ottawa'), pub('nasdaq'),
  specialCity('united-states', 'new-york'), city('united-states', 'washington'), investment('transport-company', 'united-airlines'),
  city('united-states', 'chicago'), investment('prison-island', 'devils-island'), city('united-states', 'san-francisco'),
  pub('casino', { casinoVariant: 'stakes' }), specialCity('united-states', 'las-vegas'), pub('nightclub'),
  investment('military-base', 'white-sands-base'), pub('area-51'), city('central-america', 'mexico-city'), city('central-america', 'havana'), pub('news-agency'),
  city('central-america', 'san-jose'), investment('chokepoint', 'panama-canal'), city('south-america', 'bogota'),
  investment('oil-company', 'pdvsa'), city('south-america', 'buenos-aires'), specialCity('south-america', 'rio'),
  city('south-america', 'brasilia'), city('africa', 'pretoria'), pub('news-agency'), city('africa', 'tunis'),
  city('africa', 'djibouti'), city('africa', 'cairo'), specialCity('middle-east', 'jerusalem'),
  investment('military-base', 'damascus-base'), city('middle-east', 'abu-dhabi'), investment('oil-company', 'saudi-aramco'),
  city('middle-east', 'dubai'), investment('chokepoint', 'strait-of-hormuz'), city('middle-east', 'tehran'), pub('tax-bureau', { taxVariant: 'percentage' }),
  city('south-asia', 'islamabad'), pub('news-agency'), city('south-asia', 'new-delhi'), city('south-asia', 'mumbai'),
].map((t, i) => ({ ...t, i }));

export const TILE_COUNT = TILES.length;
// News includes public and investment tiles in the previous region, wrapping around START.
const regionByTile = TILES.map((_, tileIndex) => {
  for (let offset = 0; offset < TILE_COUNT; offset++) {
    const region = TILES[(tileIndex - offset + TILE_COUNT) % TILE_COUNT].region;
    if (region) return region;
  }
  return null;
});
export const tileRegion = (tileIndex: number): RegionKey | null => regionByTile[tileIndex] ?? null;

const tileIndexById = new Map<TileId, number>();
const tileIndicesByKind = new Map<Tile['kind'], number[]>();
const cityIndicesByRegion = new Map<RegionKey, number[]>();
const emptyTileIndices: readonly number[] = [];
for (const tile of TILES) {
  // Repeated public tiles share an ID. Lookups return the first spot on the loop.
  if (!tileIndexById.has(tile.id)) tileIndexById.set(tile.id, tile.i);
  const kindIndices = tileIndicesByKind.get(tile.kind);
  if (kindIndices) kindIndices.push(tile.i);
  else tileIndicesByKind.set(tile.kind, [tile.i]);
  if (tile.type === 'city' && tile.region) {
    const cityIndices = cityIndicesByRegion.get(tile.region);
    if (cityIndices) cityIndices.push(tile.i);
    else cityIndicesByRegion.set(tile.region, [tile.i]);
  }
}

export const tileAt = (id: TileId): number => tileIndexById.get(id) ?? -1;
export const tilesOfKind = (kind: Tile['kind']): readonly number[] => tileIndicesByKind.get(kind) ?? emptyTileIndices;
export const kindAt = (kind: Tile['kind']) => tilesOfKind(kind)[0] ?? -1;
export const citiesInRegion = (region: RegionKey | null): readonly number[] => (region && cityIndicesByRegion.get(region)) || emptyTileIndices;

// Regular-city numbers follow one formula in the rules table.
export const cityRent = (t: Tile) => BALANCE.city.rentRatios.map((ratio) => Math.round(t.price * ratio));
export const maxLevel = (t: Tile) => (t.type === 'city' ? 3 : t.type === 'special-city' ? (t.upgradeCost ? 2 : 0) : 0);
