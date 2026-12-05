import { BALANCE, BASE_CITY_PRICES, type CasinoVariant, type InvestmentTileKind, type CityTileId, type SpecialTileId } from './balance.ts';

export { BALANCE, DEFAULT_BALANCE, resolveBalance, type BalanceConfig, type BalanceOverride, type CasinoVariant, type CityTileId, type InvestmentTileKind, type SpecialTileId } from './balance.ts';

export type RegionKey = 'oce' | 'sea' | 'chn' | 'jpk' | 'rus' | 'eeu' | 'weu' | 'nat' | 'usa' | 'cam' | 'sam' | 'afr' | 'mea' | 'cas';
export const REGION_COLORS: Record<RegionKey, number> = {
  oce: 0x41a6f6, sea: 0xa7f070, chn: 0xe43b44,
  jpk: 0xff9ec4, rus: 0x3b5dc9, eeu: 0x2fa8a0,
  weu: 0x9c5fd0, nat: 0xb8c7d6, usa: 0xef7d57,
  cam: 0xf4d35e, sam: 0x38b764, afr: 0xa8683a,
  mea: 0xe0a458, cas: 0xd44fa0,
};

export const REGION_KEYS: readonly RegionKey[] = Object.keys(REGION_COLORS) as RegionKey[];

// One entry per seat: its name and colour (the colour also picks the player's hat and hair).
export const PLAYER_DEFS = [
  { name: 'Ruby', color: 0xff4d5e }, { name: 'Azure', color: 0x4da3ff },
  { name: 'Jade', color: 0x3ddc84 }, { name: 'Amber', color: 0xffc83d },
];
export const MAX_PLAYERS = PLAYER_DEFS.length;
export const {
  startCash: START_CASH, startPassBonus: START_PASS_BONUS, startLandBonus: START_LAND_BONUS, exchangeDividend: EXCHANGE_DIVIDEND,
  taxFlatCityRate: TAX_FLAT_CITY_RATE, taxFlatInvestRate: TAX_FLAT_INVEST_RATE,
  taxPercentCashRate: TAX_PERCENT_CASH_RATE, taxPercentDepositRate: TAX_PERCENT_DEPOSIT_RATE, nightclubFee: NIGHTCLUB_FEE,
  forcedMortgageRate: FORCED_MORTGAGE_RATE, voluntaryMortgageRate: VOLUNTARY_MORTGAGE_RATE,
} = BALANCE.economy;
export const { step: DEPOSIT_STEP, minRounds: DEPOSIT_MIN_ROUNDS, maxRounds: DEPOSIT_MAX_ROUNDS } = BALANCE.deposit;
const depositRateBps = (termRounds: number) => BALANCE.deposit.rateSlopeBps * termRounds + BALANCE.deposit.rateBaseBps;
export const depositRate = (termRounds: number) => depositRateBps(termRounds) / 10000;
export const depositInterest = (principal: number, termRounds: number) => Math.ceil((principal * termRounds * depositRateBps(termRounds)) / 10000);

export const {
  transportCompanyRents: TRANSPORT_COMPANY_RENTS, chokepointTolls: CHOKEPOINT_TOLLS,
  oilCompanyPassBonus: OIL_COMPANY_PASS_BONUS, mediaOrganizationNewsBonus: MEDIA_ORGANIZATION_NEWS_BONUS,
  prisonIslandJailBonus: PRISON_ISLAND_JAIL_BONUS, prisonIslandBailFee: PRISON_ISLAND_BAIL_FEE, militaryStrikeFee: MILITARY_STRIKE_FEE,
} = BALANCE.invest;

export const INVEST_PRICES: Record<InvestmentTileKind, number> = BALANCE.invest.prices;

export const MONOPOLY_RENT_BONUS = BALANCE.city.monopolyRentBonus;
export const {
  hongKongRates: HONG_KONG_RATES, singaporeRentBonuses: SINGAPORE_RENT_BONUSES, pyongyangRentDiscounts: PYONGYANG_RENT_DISCOUNTS,
  zurichBonuses: ZURICH_BONUSES, newYorkBonuses: NEW_YORK_BONUSES, rioBonuses: RIO_BONUSES,
  lasVegasPerPip: LAS_VEGAS_PER_PIP, jerusalemPerPip: JERUSALEM_PER_PIP,
} = BALANCE.special;

export const SPECIAL_SPEC: Record<SpecialTileId, { unit: 'percent' | 'money'; values: readonly [number, number, number] }> = {
  'hong-kong': { unit: 'percent', values: HONG_KONG_RATES },
  pyongyang: { unit: 'percent', values: PYONGYANG_RENT_DISCOUNTS },
  zurich: { unit: 'money', values: ZURICH_BONUSES },
  'new-york': { unit: 'money', values: NEW_YORK_BONUSES },
  'las-vegas': { unit: 'money', values: LAS_VEGAS_PER_PIP },
  rio: { unit: 'money', values: RIO_BONUSES },
  jerusalem: { unit: 'money', values: JERUSALEM_PER_PIP },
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
export type TileId = CityTileId | SpecialTileId | InvestmentTileId | PublicTileId;

export type TileType = 'city' | 'special' | 'invest' | 'public';
export type TaxVariant = 'flat' | 'percentage';
export const { betStep: CASINO_BET_STEP, defaultBet: CASINO_DEFAULT_BET, minBet: CASINO_MIN_BET } = BALANCE.casino;
const { lucky, stakes } = BALANCE.casino;
export const luckyCasinoPayout = (bet: number, hits: number): number =>
  hits === 2 ? bet * lucky.doubleHitMultiplier - lucky.doubleHitFee : hits === 1 ? bet * lucky.singleHitMultiplier - lucky.singleHitFee : 0;
export const stakesCasinoPayout = (bet: number, diceSum: number): number =>
  Math.round(((diceSum - stakes.basePips) / stakes.divisor) * (bet - stakes.fee));

interface TileBase {
  i: number; price: number; upgradeCost: number; variant?: CasinoVariant; taxVariant?: TaxVariant; color: number;
}

export type Tile = TileBase & (
  | { type: 'city'; kind: 'city'; region: RegionKey; id: CityTileId }
  | { type: 'special'; kind: 'special'; region: RegionKey; id: SpecialTileId }
  | { type: 'invest'; kind: InvestmentTileKind; region: null; id: InvestmentTileId }
  | { type: 'public'; kind: PublicTileKind; region: null; id: PublicTileId }
);

const city = (region: RegionKey, id: CityTileId) => {
  const basePrice = BASE_CITY_PRICES[id];
  const price = BALANCE.city.priceOverrides[id] ?? Math.round((basePrice * BALANCE.city.priceScale) / 10) * 10;
  return { type: 'city', kind: 'city', region, id, price, upgradeCost: Math.round(price * BALANCE.city.upgradeCostRatio), color: REGION_COLORS[region] } as const;
};
const special = (region: RegionKey, id: SpecialTileId) =>
  ({ type: 'special', kind: 'special', region, id, price: BALANCE.special.prices[id], upgradeCost: BALANCE.special.upgradeCosts[id], color: REGION_COLORS[region] } as const);
const invest = (kind: InvestmentTileKind, id: InvestmentTileId) =>
  ({ type: 'invest', kind, region: null, id, price: INVEST_PRICES[kind], upgradeCost: 0, color: 0x7d8aa6 } as const);
const pub = (id: PublicTileId, variants?: Pick<TileBase, 'variant' | 'taxVariant'>) => {
  const kind = id === 'hkex' || id === 'lse' || id === 'nasdaq' ? 'stock-exchange' : id;
  return { type: 'public', kind, region: null, id, ...variants, price: 0, upgradeCost: 0, color: PUBLIC_COLORS[kind] } as const;
};

// The loop, clockwise from START (see the map in the rules).
export const TILES: Tile[] = [
  pub('start'), city('oce', 'wellington'), city('oce', 'canberra'), city('oce', 'sydney'),
  city('sea', 'jakarta'), special('sea', 'singapore'), invest('chokepoint', 'strait-of-malacca'),
  city('sea', 'kuala-lumpur'), pub('casino', { variant: 'lucky' }), city('sea', 'bangkok'),
  pub('nightclub'), city('sea', 'hanoi'), pub('hkex'), special('chn', 'hong-kong'),
  city('chn', 'shenzhen'), invest('construction-company', 'cscec'), city('chn', 'taipei'), pub('news-agency'),
  city('chn', 'shanghai'), invest('transport-company', 'china-railway'), city('chn', 'beijing'),
  city('jpk', 'tokyo'), city('jpk', 'osaka'), city('jpk', 'seoul'),
  invest('military-base', 'west-sea-base'), special('jpk', 'pyongyang'), pub('jail'),
  city('rus', 'vladivostok'), city('rus', 'yekaterinburg'), pub('news-agency'), city('rus', 'moscow'),
  city('rus', 'saint-petersburg'), city('eeu', 'warsaw'), city('eeu', 'prague'),
  city('eeu', 'vienna'), city('eeu', 'budapest'), pub('bank'), city('weu', 'berlin'),
  special('weu', 'zurich'), invest('construction-company', 'vinci'), city('weu', 'paris'), pub('tax-bureau', { taxVariant: 'flat' }),
  city('weu', 'madrid'), invest('media-organization', 'bbc'), city('weu', 'london'), pub('lse'),
  invest('transport-company', 'maersk'), city('nat', 'copenhagen'), pub('news-agency'), city('nat', 'oslo'),
  pub('go-to-jail'), invest('chokepoint', 'bering-strait'), city('nat', 'ottawa'), pub('nasdaq'),
  special('usa', 'new-york'), city('usa', 'washington'), invest('transport-company', 'united-airlines'),
  city('usa', 'chicago'), invest('prison-island', 'devils-island'), city('usa', 'san-francisco'),
  pub('casino', { variant: 'stakes' }), special('usa', 'las-vegas'), pub('nightclub'),
  invest('military-base', 'white-sands-base'), pub('area-51'), city('cam', 'mexico-city'), city('cam', 'havana'), pub('news-agency'),
  city('cam', 'san-jose'), invest('chokepoint', 'panama-canal'), city('sam', 'bogota'),
  invest('oil-company', 'pdvsa'), city('sam', 'buenos-aires'), special('sam', 'rio'),
  city('sam', 'brasilia'), city('afr', 'pretoria'), pub('news-agency'), city('afr', 'tunis'),
  city('afr', 'djibouti'), city('afr', 'cairo'), special('mea', 'jerusalem'),
  invest('military-base', 'damascus-base'), city('mea', 'abu-dhabi'), invest('oil-company', 'saudi-aramco'),
  city('mea', 'dubai'), invest('chokepoint', 'strait-of-hormuz'), city('mea', 'tehran'), pub('tax-bureau', { taxVariant: 'percentage' }),
  city('cas', 'islamabad'), pub('news-agency'), city('cas', 'new-delhi'), city('cas', 'mumbai'),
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
export const maxLevel = (t: Tile) => (t.type === 'city' ? 3 : t.type === 'special' ? (t.upgradeCost ? 2 : 0) : 0);
