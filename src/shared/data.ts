import { depositInterestFor, depositRateFor, luckyCasinoPayoutFor, specialCitySpecFor, stakesCasinoPayoutFor, type InvestmentTileKind } from './balance.ts';
import { DEFAULT_MATCH } from './match.ts';

export { DEFAULT_BALANCE, resolveBalance, type BalanceConfig, type BalanceOverride, type CasinoVariant, type CityTileId, type InvestmentTileKind, type SpecialCityTileId } from './balance.ts';
export { COUNTRY, MAX_PLAYERS, PLAYER_DEFS, PUBLIC_COLORS, REGION_COLORS, REGION_KEYS,
  type InvestmentTileId, type PublicTileId, type PublicTileKind, type RegionKey, type TaxVariant, type Tile, type TileId, type TileType } from './catalog.ts';

export const { balance: BALANCE } = DEFAULT_MATCH;
export const { tiles: TILES, count: TILE_COUNT, tileAt, tilesOfKind, kindAt, citiesInRegion, tileRegion, cityRent, maxLevel } = DEFAULT_MATCH.board;

export const {
  startCash: START_CASH, startPassBonus: START_PASS_BONUS, startLandBonus: START_LAND_BONUS, stockExchangeDividend: STOCK_EXCHANGE_DIVIDEND,
  taxFlatCityRate: TAX_FLAT_CITY_RATE, taxFlatInvestmentRate: TAX_FLAT_INVESTMENT_RATE,
  taxPercentageCashRate: TAX_PERCENTAGE_CASH_RATE, taxPercentageDepositRate: TAX_PERCENTAGE_DEPOSIT_RATE, nightclubFee: NIGHTCLUB_FEE,
  forcedMortgageRate: FORCED_MORTGAGE_RATE, voluntaryMortgageRate: VOLUNTARY_MORTGAGE_RATE,
  mortgagedBuyoutRate: MORTGAGED_BUYOUT_RATE,
} = BALANCE.economy;
export const { step: DEPOSIT_STEP, minRounds: DEPOSIT_MIN_ROUNDS, maxRounds: DEPOSIT_MAX_ROUNDS } = BALANCE.deposit;
export const depositRate = (termRounds: number) => depositRateFor(BALANCE, termRounds);
export const depositInterest = (principal: number, termRounds: number) => depositInterestFor(BALANCE, principal, termRounds);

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

export const SPECIAL_CITY_SPEC = specialCitySpecFor(BALANCE);

export const { betStep: CASINO_BET_STEP, defaultBet: CASINO_DEFAULT_BET, minBet: CASINO_MIN_BET } = BALANCE.casino;
export const luckyCasinoPayout = (bet: number, hits: number) => luckyCasinoPayoutFor(BALANCE, bet, hits);
export const stakesCasinoPayout = (bet: number, diceSum: number) => stakesCasinoPayoutFor(BALANCE, bet, diceSum);
