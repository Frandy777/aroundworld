import { BASE_CITY_PRICES, type BalanceConfig, type CasinoVariant, type InvestmentTileKind, type CityTileId, type SpecialCityTileId } from './balance.ts';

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

export type PublicTileKind = 'start' | 'jail' | 'go-to-jail' | 'stock-exchange' | 'tax-bureau' | 'casino' | 'nightclub' | 'bank' | 'news-agency' | 'luck' | 'area-51';
export const PUBLIC_COLORS: Record<PublicTileKind, number> = {
  start: 0x38b764, jail: 0x8a8fa3, 'go-to-jail': 0xd9423e, 'stock-exchange': 0x2d7d6f, 'tax-bureau': 0x7a5c3e,
  casino: 0xb02a6b, nightclub: 0x6a3fb5, bank: 0x3b7bd9, 'news-agency': 0xe8b53a, luck: 0xe8b53a, 'area-51': 0x2bb5c8,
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

export const TILE_CODES: Record<TileId, string> = {
  'start': 'GO', 'casino': 'CAS', 'nightclub': 'CLB', 'hkex': 'HKX', 'news-agency': 'NWS', luck: 'LCK', 'jail': 'JAL', 'tax-bureau': 'TAX', 'bank': 'BNK', 'lse': 'LSE', 'go-to-jail': 'GTJ', 'nasdaq': 'NAS',
  'wellington': 'WLG', 'canberra': 'CBR', 'sydney': 'SYD', 'jakarta': 'JKT', 'singapore': 'SIN', 'strait-of-malacca': 'MAL', 'kuala-lumpur': 'KUL', 'bangkok': 'BKK', 'hanoi': 'HAN',
  'hong-kong': 'HKG', 'shenzhen': 'SZX', 'cscec': 'CSC', 'taipei': 'TPE', 'shanghai': 'SHA', 'china-railway': 'CRH', 'beijing': 'BJS', 'tokyo': 'TYO', 'osaka': 'OSA', 'seoul': 'SEL',
  'west-sea-base': 'WSB', 'pyongyang': 'FNJ', 'vladivostok': 'VVO', 'yekaterinburg': 'SVX', 'moscow': 'MOW', 'saint-petersburg': 'LED', 'warsaw': 'WAW', 'prague': 'PRG', 'vienna': 'VIE',
  'budapest': 'BUD', 'berlin': 'BER', 'zurich': 'ZRH', 'vinci': 'VIN', 'paris': 'PAR', 'madrid': 'MAD', 'bbc': 'BBC', 'london': 'LON', 'maersk': 'MSK', 'copenhagen': 'CPH', 'oslo': 'OSL',
  'bering-strait': 'BRG', 'ottawa': 'YOW', 'new-york': 'NYC', 'washington': 'WAS', 'united-airlines': 'UAL', 'chicago': 'CHI', 'devils-island': 'DEV', 'san-francisco': 'SFO',
  'las-vegas': 'LAS', 'white-sands-base': 'WHS', 'area-51': 'UFO', 'mexico-city': 'MEX', 'havana': 'HAV', 'san-jose': 'SJO', 'panama-canal': 'PAN', 'bogota': 'BOG', pdvsa: 'PDV',
  'buenos-aires': 'BUE', 'rio': 'RIO', 'brasilia': 'BSB', 'pretoria': 'PRY', 'tunis': 'TUN', 'djibouti': 'JIB', 'cairo': 'CAI', 'jerusalem': 'JRS', 'damascus-base': 'DAM', 'abu-dhabi': 'AUH',
  'saudi-aramco': 'ARA', 'dubai': 'DXB', 'strait-of-hormuz': 'HRZ', 'tehran': 'THR', 'islamabad': 'ISB', 'new-delhi': 'DEL', 'mumbai': 'BOM',
};

interface TileBase {
  i: number; price: number; upgradeCost: number; casinoVariant?: CasinoVariant; taxVariant?: TaxVariant; color: number;
}

export type TileSlotEntry =
  | { type: 'city'; kind: 'city'; region: RegionKey; id: CityTileId }
  | { type: 'special-city'; kind: 'special-city'; region: RegionKey; id: SpecialCityTileId }
  | { type: 'investment'; kind: InvestmentTileKind; region: null; id: InvestmentTileId }
  | { type: 'public'; kind: PublicTileKind; region: null; id: PublicTileId; casinoVariant?: CasinoVariant; taxVariant?: TaxVariant };

export type Tile = TileBase & TileSlotEntry;

export const city = (region: RegionKey, id: CityTileId): TileSlotEntry => ({ type: 'city', kind: 'city', region, id });
export const specialCity = (region: RegionKey, id: SpecialCityTileId): TileSlotEntry => ({ type: 'special-city', kind: 'special-city', region, id });
export const investment = (kind: InvestmentTileKind, id: InvestmentTileId): TileSlotEntry => ({ type: 'investment', kind, region: null, id });
export const pub = (id: PublicTileId, variants?: Pick<TileBase, 'casinoVariant' | 'taxVariant'>): TileSlotEntry => {
  const kind = id === 'hkex' || id === 'lse' || id === 'nasdaq' ? 'stock-exchange' : id;
  return { type: 'public', kind, region: null, id, ...variants };
};

export function compileTile(entry: TileSlotEntry, i: number, balance: BalanceConfig): Tile {
  switch (entry.type) {
    case 'city': {
      const basePrice = BASE_CITY_PRICES[entry.id];
      const price = balance.city.priceOverrides[entry.id] ?? Math.round((basePrice * balance.city.priceScale) / 10) * 10;
      return { ...entry, price, upgradeCost: Math.round(price * balance.city.upgradeCostRatio), color: REGION_COLORS[entry.region], i };
    }
    case 'special-city':
      return { ...entry, price: balance.specialCity.prices[entry.id], upgradeCost: balance.specialCity.upgradeCosts[entry.id], color: REGION_COLORS[entry.region], i };
    case 'investment':
      return { ...entry, price: balance.investment.prices[entry.kind], upgradeCost: 0, color: 0x7d8aa6, i };
    case 'public':
      return { ...entry, price: 0, upgradeCost: 0, color: PUBLIC_COLORS[entry.kind], i };
  }
}
