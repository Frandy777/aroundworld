// Static game data, transcribed from the rules (English UI copy). Shared by the server engine and the client.
import { BALANCE, BASE_CITY_PRICES, type CasinoVariant, type InvestKind, type SpecialCityName } from './balance.ts';

export { BALANCE, DEFAULT_BALANCE, resolveBalance, type BalanceConfig, type BalanceOverride, type CasinoVariant, type InvestKind } from './balance.ts';

export type RegionKey = 'oce' | 'sea' | 'chn' | 'jpk' | 'rus' | 'eeu' | 'weu' | 'nat' | 'usa' | 'cam' | 'sam' | 'afr' | 'mea' | 'cas';
export const REGIONS: Record<RegionKey, [name: string, color: number]> = {
  oce: ['Oceania', 0x41a6f6], sea: ['Southeast Asia', 0xa7f070], chn: ['China', 0xe43b44],
  jpk: ['Japan & Korea', 0xff9ec4], rus: ['Russia', 0x3b5dc9], eeu: ['Eastern Europe', 0x2fa8a0],
  weu: ['Western Europe', 0x9c5fd0], nat: ['North Atlantic', 0xb8c7d6], usa: ['United States', 0xef7d57],
  cam: ['Central America', 0xf4d35e], sam: ['South America', 0x38b764], afr: ['Africa', 0xa8683a],
  mea: ['Middle East', 0xe0a458], cas: ['Central Asia', 0xd44fa0],
};

// One entry per seat: its name and colour (the colour also picks the player's hat and hair).
export const PLAYER_DEFS = [
  { name: 'Ruby', color: 0xff4d5e }, { name: 'Azure', color: 0x4da3ff },
  { name: 'Jade', color: 0x3ddc84 }, { name: 'Amber', color: 0xffc83d },
];
export const MAX_PLAYERS = PLAYER_DEFS.length;
export const {
  startCash: START_CASH, startBonus: START_BONUS, exchangeDividend: EXCHANGE_DIVIDEND,
  taxFlatCityRate: TAX_FLAT_CITY_RATE, taxFlatInvestRate: TAX_FLAT_INVEST_RATE,
  taxPercentCashRate: TAX_PERCENT_CASH_RATE, taxPercentDepositRate: TAX_PERCENT_DEPOSIT_RATE, nightclubFee: NIGHTCLUB_FEE,
  forcedMortgageRate: FORCED_MORTGAGE_RATE, voluntaryMortgageRate: VOLUNTARY_MORTGAGE_RATE,
} = BALANCE.economy;
export const { step: DEPOSIT_STEP, minRounds: DEPOSIT_MIN_ROUNDS, maxRounds: DEPOSIT_MAX_ROUNDS } = BALANCE.deposit;
const depositRateBps = (termRounds: number) => BALANCE.deposit.rateSlopeBps * termRounds + BALANCE.deposit.rateBaseBps;
export const depositRate = (termRounds: number) => depositRateBps(termRounds) / 10000;
export const depositInterest = (principal: number, termRounds: number) => Math.ceil((principal * termRounds * depositRateBps(termRounds)) / 10000);

export const {
  transportRents: TRANSPORT_RENTS, chokeTolls: CHOKE_TOLLS, oilPassBonus: OIL_PASS_BONUS, bbcNewsBonus: BBC_NEWS_BONUS,
  devilsIslandJailBonus: DEVILS_ISLAND_JAIL_BONUS, devilsIslandBailFee: DEVILS_ISLAND_BAIL_FEE, militaryStrikeFee: MILITARY_STRIKE_FEE,
} = BALANCE.invest;

export const percent = (rate: number) => `${Number((rate * 100).toFixed(2))}%`;
const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format;
const investPrices = BALANCE.invest.prices;
export const INVEST: Record<InvestKind, { label: string; price: number; effect: string }> = {
  transport: { label: 'Transport Co.', price: investPrices.transport, effect: `Players landing here pay ${TRANSPORT_RENTS.map(dollars).join(' / ')} when the owner holds 1 / 2 / 3 transport companies.` },
  build: { label: 'Construction Co.', price: investPrices.build, effect: 'Owner may upgrade any city from empty land to Lv1 for free.' },
  military: { label: 'Military Base', price: investPrices.military, effect: `When the owner lands here, pay ${dollars(MILITARY_STRIKE_FEE)} to lower any city by 1 building level.` },
  choke: { label: 'Chokepoint', price: investPrices.choke, effect: `Players passing or stopping here pay ${CHOKE_TOLLS.map(dollars).join(' / ')} when the owner holds 1 / 2 / 3 / 4 chokepoints.` },
  oil: { label: 'Oil Co.', price: investPrices.oil, effect: `Owner earns ${dollars(OIL_PASS_BONUS)} whenever they pass this tile.` },
  bbc: { label: 'Media', price: investPrices.bbc, effect: `Whenever anyone triggers News, owner earns ${dollars(BBC_NEWS_BONUS)}. When the owner triggers News, they may discard it and draw again.` },
  devil: { label: 'Prison Island', price: investPrices.devil, effect: `Whenever anyone goes to jail, owner earns ${dollars(DEVILS_ISLAND_JAIL_BONUS)}. If the owner is jailed, they may pay ${dollars(DEVILS_ISLAND_BAIL_FEE)} bail and skip the stay.` },
};

export const MONOPOLY_RENT_BONUS = BALANCE.city.monopolyRentBonus;
export const {
  hongKongRates: HONG_KONG_RATES, singaporeRentBonuses: SINGAPORE_RENT_BONUSES, pyongyangRentDiscounts: PYONGYANG_RENT_DISCOUNTS,
  zurichBonuses: ZURICH_BONUSES, newYorkBonuses: NEW_YORK_BONUSES, rioBonuses: RIO_BONUSES,
  lasVegasPerPip: LAS_VEGAS_PER_PIP, jerusalemPerPip: JERUSALEM_PER_PIP,
} = BALANCE.special;

const levelLabels = (values: readonly [number, number, number], format: (value: number) => string): [string, string, string] =>
  [format(values[0]), format(values[1]), format(values[2])];

export const SPECIAL: Record<string, { effect: string; levels: [string, string, string] }> = {
  'Hong Kong': { effect: 'Charges players passing or stopping here X of their cash.', levels: levelLabels(HONG_KONG_RATES, percent) },
  Pyongyang: { effect: 'Owner pays X less rent on regular cities.', levels: levelLabels(PYONGYANG_RENT_DISCOUNTS, percent) },
  Zurich: { effect: 'Whenever anyone gets money from the bank, owner earns X.', levels: levelLabels(ZURICH_BONUSES, dollars) },
  'New York': { effect: 'Whenever anyone upgrades a city, owner earns X.', levels: levelLabels(NEW_YORK_BONUSES, dollars) },
  'Las Vegas': { effect: 'Players stopping here roll the dice and pay the owner the total × X.', levels: levelLabels(LAS_VEGAS_PER_PIP, dollars) },
  Rio: { effect: 'Whenever anyone rolls doubles, owner earns X.', levels: levelLabels(RIO_BONUSES, dollars) },
  Jerusalem: { effect: 'When the owner stops here, they roll the dice: every other player pays the total × X.', levels: levelLabels(JERUSALEM_PER_PIP, dollars) },
  Singapore: { effect: "Owner's rent income from regular cities +X.", levels: levelLabels(SINGAPORE_RENT_BONUSES, percent) },
};

// City -> country code, which picks its flag.
export const COUNTRY: Record<string, string> = {
  Wellington: 'nz', Canberra: 'au', Sydney: 'au', Jakarta: 'id', Singapore: 'sg', 'Kuala Lumpur': 'my', Bangkok: 'th', Hanoi: 'vn',
  'Hong Kong': 'hk', Shenzhen: 'cn', Taipei: 'tw', Shanghai: 'cn', Beijing: 'cn', Tokyo: 'jp', Osaka: 'jp', Seoul: 'kr', Pyongyang: 'kp',
  Vladivostok: 'ru', Yekaterinburg: 'ru', Moscow: 'ru', 'Saint Petersburg': 'ru', Warsaw: 'pl', Prague: 'cz', Vienna: 'at', Budapest: 'hu',
  Berlin: 'de', Zurich: 'ch', Paris: 'fr', Madrid: 'es', London: 'gb', Copenhagen: 'dk', Oslo: 'no', Ottawa: 'ca',
  'New York': 'us', Washington: 'us', Chicago: 'us', 'San Francisco': 'us', 'Las Vegas': 'us', 'Mexico City': 'mx', Havana: 'cu', 'San José': 'cr',
  Bogotá: 'co', 'Buenos Aires': 'ar', Rio: 'br', Brasília: 'br', Pretoria: 'za', Tunis: 'tn', Djibouti: 'dj', Cairo: 'eg',
  Jerusalem: 'il', 'Abu Dhabi': 'ae', Dubai: 'ae', Tehran: 'ir', Islamabad: 'pk', 'New Delhi': 'in', Mumbai: 'in',
};

export type PublicKind = 'start' | 'jail' | 'gojail' | 'exchange' | 'tax' | 'casino' | 'club' | 'bank' | 'news' | 'area51';
// Public tiles: colour + effect text.
export const PUBLIC: Record<PublicKind, { color: number; effect: string }> = {
  start: { color: 0x38b764, effect: `Collect ${dollars(START_BONUS)} when you pass or stop here.` },
  jail: { color: 0x8a8fa3, effect: 'Jailed players are sent here and skip their next turn. Stopping here does not jail you. Jailed players collect no fees.' },
  gojail: { color: 0xd9423e, effect: 'Stop here and you are sent to Jail.' },
  exchange: { color: 0x2d7d6f, effect: `Stop here to collect (investments owned) × ${dollars(EXCHANGE_DIVIDEND)} from the bank.` },
  tax: { color: 0x7a5c3e, effect: `Pay the bank a tax. The first bureau charges (properties owned × ${dollars(TAX_FLAT_CITY_RATE)}) + (investments owned × ${dollars(TAX_FLAT_INVEST_RATE)}); the second takes ${percent(TAX_PERCENT_CASH_RATE)} of cash + ${percent(TAX_PERCENT_DEPOSIT_RATE)} of any fixed deposit.` },
  casino: { color: 0xb02a6b, effect: 'Try your luck with the dice. Beware of jail!' },
  club: { color: 0x6a3fb5, effect: `Pay ${dollars(NIGHTCLUB_FEE)} and stay here for one turn (effect does not repeat).` },
  bank: { color: 0x3b7bd9, effect: `Stop here to mortgage properties for ${VOLUNTARY_MORTGAGE_RATE === 1 ? 'their full lot value' : `${percent(VOLUNTARY_MORTGAGE_RATE)} of their lot value`}, or to place a fixed deposit.` },
  news: { color: 0xe8b53a, effect: 'Stop here to trigger a random news event.' },
  area51: { color: 0x2bb5c8, effect: 'Stop here and you are teleported to a random other tile, whose effect then applies. An event move: nothing on the way is passed.' },
};
const PUBLIC_NAMES: Partial<Record<PublicKind, string>> = { start: 'START', jail: 'Jail', gojail: 'Go To Jail', tax: 'Tax Bureau', casino: 'Casino', club: 'Nightclub', bank: 'Bank', news: 'News Agency', area51: 'Area 51' };

export type TileType = 'city' | 'special' | 'invest' | 'public';
export const { betStep: CASINO_BET_STEP, defaultBet: CASINO_DEFAULT_BET, minBet: CASINO_MIN_BET } = BALANCE.casino;
const { lucky, stakes } = BALANCE.casino;
export const luckyCasinoPayout = (bet: number, hits: number): number =>
  hits === 2 ? bet * lucky.doubleHitMultiplier - lucky.doubleHitFee : hits === 1 ? bet * lucky.singleHitMultiplier - lucky.singleHitFee : 0;
export const stakesCasinoPayout = (bet: number, diceSum: number): number =>
  Math.round(((diceSum - stakes.basePips) / stakes.divisor) * (bet - stakes.fee));

export const CASINO_EFFECTS: Record<CasinoVariant, string> = {
  lucky: `Pick a number 1–6 and stake at least ${dollars(CASINO_MIN_BET.lucky)} on it: one die on the number pays bet × ${lucky.singleHitMultiplier} − ${dollars(lucky.singleHitFee)}, both pay bet × ${lucky.doubleHitMultiplier} − ${dollars(lucky.doubleHitFee)}. Up to 2 plays, each with a fresh bet. Two jackpots send you to jail.`,
  stakes: `Bet at least ${dollars(CASINO_MIN_BET.stakes)} in multiples of ${dollars(CASINO_BET_STEP)}. Each roll costs its bet and pays (total − ${stakes.basePips}) ÷ ${stakes.divisor} × (bet − ${dollars(stakes.fee)}), rounded to the nearest dollar. Up to 2 rolls. If both rolls show the same pair with a total above 7, you go to jail.`,
};

export interface Tile {
  i: number; type: TileType; kind: string; region: RegionKey | null; name: string;
  price: number; upgradeCost: number; variant?: CasinoVariant; color: number;
}

type Row = Omit<Tile, 'i'>;
const row = (type: TileType, kind: string, name: string, price: number, upgradeCost: number, color: number, region: RegionKey | null = null, variant?: CasinoVariant): Row =>
  ({ type, kind, region, name, price, upgradeCost, variant, color });
const city = (r: RegionKey, name: keyof typeof BASE_CITY_PRICES) => {
  const basePrice = BASE_CITY_PRICES[name];
  const price = BALANCE.city.priceOverrides[name] ?? Math.round((basePrice * BALANCE.city.priceScale) / 10) * 10;
  return row('city', r, name, price, Math.round(price * BALANCE.city.upgradeCostRatio), REGIONS[r][1], r);
};
const special = (r: RegionKey, name: SpecialCityName) =>
  row('special', r, name, BALANCE.special.prices[name], BALANCE.special.upgradeCosts[name], REGIONS[r][1], r);
const invest = (k: InvestKind, name: string) => row('invest', k, name, INVEST[k].price, 0, 0x7d8aa6);
const pub = (k: PublicKind, name = PUBLIC_NAMES[k] ?? '', variant?: CasinoVariant) => row('public', k, name, 0, 0, PUBLIC[k].color, null, variant);

// The loop, clockwise from START (see the map in the rules).
export const TILES: Tile[] = [
  pub('start'), city('oce', 'Wellington'), city('oce', 'Canberra'), city('oce', 'Sydney'),
  city('sea', 'Jakarta'), special('sea', 'Singapore'), invest('choke', 'Strait of Malacca'),
  city('sea', 'Kuala Lumpur'), pub('casino', undefined, 'lucky'), city('sea', 'Bangkok'),
  pub('club'), city('sea', 'Hanoi'), pub('exchange', 'HKEX'), special('chn', 'Hong Kong'),
  city('chn', 'Shenzhen'), invest('build', 'CSCEC'), city('chn', 'Taipei'), pub('news'),
  city('chn', 'Shanghai'), invest('transport', 'China Railway'), city('chn', 'Beijing'),
  city('jpk', 'Tokyo'), city('jpk', 'Osaka'), city('jpk', 'Seoul'),
  invest('military', 'West Sea Base'), special('jpk', 'Pyongyang'), pub('jail'),
  city('rus', 'Vladivostok'), city('rus', 'Yekaterinburg'), pub('news'), city('rus', 'Moscow'),
  city('rus', 'Saint Petersburg'), city('eeu', 'Warsaw'), city('eeu', 'Prague'),
  city('eeu', 'Vienna'), city('eeu', 'Budapest'), pub('bank'), city('weu', 'Berlin'),
  special('weu', 'Zurich'), invest('build', 'VINCI'), city('weu', 'Paris'), pub('tax'),
  city('weu', 'Madrid'), invest('bbc', 'BBC'), city('weu', 'London'), pub('exchange', 'LSE'),
  invest('transport', 'Maersk'), city('nat', 'Copenhagen'), pub('news'), city('nat', 'Oslo'),
  pub('gojail'), invest('choke', 'Bering Strait'), city('nat', 'Ottawa'), pub('exchange', 'NASDAQ'),
  special('usa', 'New York'), city('usa', 'Washington'), invest('transport', 'United Airlines'),
  city('usa', 'Chicago'), invest('devil', "Devil's Island"), city('usa', 'San Francisco'),
  pub('casino', undefined, 'stakes'), special('usa', 'Las Vegas'), pub('club'),
  invest('military', 'White Sands Base'), pub('area51'), city('cam', 'Mexico City'), city('cam', 'Havana'), pub('news'),
  city('cam', 'San José'), invest('choke', 'Panama Canal'), city('sam', 'Bogotá'),
  invest('oil', 'Venezuela Oil'), city('sam', 'Buenos Aires'), special('sam', 'Rio'),
  city('sam', 'Brasília'), city('afr', 'Pretoria'), pub('news'), city('afr', 'Tunis'),
  city('afr', 'Djibouti'), city('afr', 'Cairo'), special('mea', 'Jerusalem'),
  invest('military', 'Damascus Base'), city('mea', 'Abu Dhabi'), invest('oil', 'Saudi Aramco'),
  city('mea', 'Dubai'), invest('choke', 'Strait of Hormuz'), city('mea', 'Tehran'), pub('tax'),
  city('cas', 'Islamabad'), pub('news'), city('cas', 'New Delhi'), city('cas', 'Mumbai'),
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

const tileIndexByName = new Map<string, number>();
const tileIndicesByKind = new Map<string, number[]>();
const cityIndicesByRegion = new Map<RegionKey, number[]>();
const emptyTileIndices: readonly number[] = [];
for (const tile of TILES) {
  if (!tileIndexByName.has(tile.name)) tileIndexByName.set(tile.name, tile.i);
  const kindIndices = tileIndicesByKind.get(tile.kind);
  if (kindIndices) kindIndices.push(tile.i);
  else tileIndicesByKind.set(tile.kind, [tile.i]);
  if (tile.type === 'city' && tile.region) {
    const cityIndices = cityIndicesByRegion.get(tile.region);
    if (cityIndices) cityIndices.push(tile.i);
    else cityIndicesByRegion.set(tile.region, [tile.i]);
  }
}

export const tileAt = (name: string) => tileIndexByName.get(name) ?? -1;
export const tilesOfKind = (kind: string): readonly number[] => tileIndicesByKind.get(kind) ?? emptyTileIndices;
export const kindAt = (kind: string) => tilesOfKind(kind)[0] ?? -1;
export const citiesInRegion = (region: RegionKey | null): readonly number[] => (region && cityIndicesByRegion.get(region)) || emptyTileIndices;

// Regular-city numbers follow one formula in the rules table.
export const cityRent = (t: Tile) => BALANCE.city.rentRatios.map((ratio) => Math.round(t.price * ratio));
export const maxLevel = (t: Tile) => (t.type === 'city' ? 3 : t.type === 'special' ? (t.upgradeCost ? 2 : 0) : 0);
export const LEVEL_NAMES = ['Empty', 'Lv 1', 'Lv 2', 'Lv 3'];
