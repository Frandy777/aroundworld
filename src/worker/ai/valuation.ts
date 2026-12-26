import {
  CHOKEPOINT_TOLLS, STOCK_EXCHANGE_DIVIDEND, HONG_KONG_RATES, JERUSALEM_DISCOUNTS, LAS_VEGAS_PER_PIP,
  MEDIA_ORGANIZATION_NEWS_BONUS, MILITARY_STRIKE_FEE, MILITARY_STRIKE_LOOT_RATE, MILITARY_STRIKE_TARGETS_BY_COUNT, MONOPOLY_RENT_BONUS, NEW_YORK_BONUSES, OIL_COMPANY_PASS_BONUS,
  PRISON_ISLAND_JAIL_BONUS, PYONGYANG_RENT_DISCOUNTS, RIO_BONUSES, SINGAPORE_RENT_BONUSES, START_CASH, START_LAND_BONUS, START_PASS_BONUS,
  TAX_FLAT_CITY_RATE, TAX_FLAT_INVESTMENT_RATE, TAX_PERCENTAGE_CASH_RATE, TAX_PERCENTAGE_DEPOSIT_RATE, TILES,
  TRANSPORT_COMPANY_RENTS, ZURICH_BONUSES, type InvestmentTileKind, type PublicTileKind, citiesInRegion, cityRent, depositInterest, maxLevel, tileAt,
} from '../../shared/data';
import { hasMonopoly, lotValue, maxRounds, propertyRedeemPrice } from '../../shared/state';
import type { GameState } from '../../shared/types';
import { NEWS_META } from '../news';
import { getVisits, type VisitProbabilities } from './visits';

const DISCOUNT = 0.985;
const CASH_CUSHION = Math.round(START_CASH * 0.075);
const bankGainCardCount = NEWS_META.filter((card) => card.k === 'bankGain').length;
const investmentIncentiveCardCount = NEWS_META.filter((card) => card.k === 'investmentIncentive').length;
const boomCards = NEWS_META.filter((card) => card.k === 'boom');
const militaryBaseJailCardCount = NEWS_META.filter((card) => card.k === 'jailOwners' && card.kinds.includes('military-base')).length;
const singapore = tileAt('singapore'), pyongyang = tileAt('pyongyang'), zurich = tileAt('zurich');
const cityRents = TILES.map(cityRent);

interface VisitAggregates {
  visits: VisitProbabilities;
  startPassVisits: number;
  startLandVisits: number;
  startPayoutVisits: number;
  newsVisits: number;
  exchangeVisits: number;
  flatTaxVisits: number;
  percentageTaxVisits: number;
  casinoPayouts: number;
}

let cachedAggregates: VisitAggregates | null = null;

function aggregatesFor(visits: VisitProbabilities): VisitAggregates {
  if (cachedAggregates?.visits === visits) return cachedAggregates;
  const { landProb, passProb } = visits;
  const totalLand = (kind: PublicTileKind) => TILES.reduce((total, tile) => total + (tile.kind === kind ? landProb[tile.i] : 0), 0);
  const startPassVisits = TILES.reduce((total, tile) => total + (tile.kind === 'start' ? passProb[tile.i] : 0), 0);
  const startLandVisits = totalLand('start');
  cachedAggregates = {
    visits,
    startPassVisits,
    startLandVisits,
    startPayoutVisits: (START_PASS_BONUS > 0 ? startPassVisits : 0) + (START_LAND_BONUS > 0 ? startLandVisits : 0),
    newsVisits: totalLand('news-agency'),
    exchangeVisits: totalLand('stock-exchange'),
    flatTaxVisits: TILES.reduce((total, tile) => total + (tile.kind === 'tax-bureau' && tile.taxVariant === 'flat' ? landProb[tile.i] : 0), 0),
    percentageTaxVisits: TILES.reduce((total, tile) => total + (tile.kind === 'tax-bureau' && tile.taxVariant === 'percentage' ? landProb[tile.i] : 0), 0),
    casinoPayouts: TILES.reduce((total, tile) => total + (tile.kind === 'casino'
      ? landProb[tile.i] * (tile.casinoVariant === 'stakes' ? 35 / 36 : 11 / 36) : 0), 0),
  };
  return cachedAggregates;
}

export function remainingRounds(state: GameState): number {
  if (state.over) return 0;
  if (state.settings.mode === 'endless') {
    const aliveCount = state.players.length - state.bankruptOrder.length;
    return aliveCount <= 2 ? 45 : aliveCount === 3 ? 80 : 120;
  }
  return Math.max(0, state.settings.rounds - state.round + (1 - state.turnIndex / Math.max(1, state.turnOrder.length)));
}

// Include the yield a lot would regain on redemption, even while it is mortgaged.
export function lotYieldPerRound(state: GameState, tileIndex: number, level = state.ownedByTile[tileIndex]?.level ?? 0, visits = getVisits()): number {
  const bankPayoutsPerRound = tileIndex === zurich ? valueBoard(state, visits).bankPayoutsPerRound : 0;
  return estimateLotYield(state, tileIndex, level, bankPayoutsPerRound, visits);
}

function estimateLotYield(state: GameState, tileIndex: number, level: number, bankPayoutsPerRound: number, visits: VisitProbabilities): number {
  const { landProb, passProb } = visits;
  const tile = TILES[tileIndex];
  const owned = state.ownedByTile[tileIndex];
  if (!owned || state.players[owned.owner].bankruptRound) return 0;
  const aliveCount = state.players.length - state.bankruptOrder.length;
  const opponents = aliveCount - 1;
  const landChance = landProb[tileIndex];
  if (tile.type === 'city') {
    const monopoly = owned.mortgaged ? citiesInRegion(tile.region).every((index) =>
      index === tileIndex || (state.ownedByTile[index]?.owner === owned.owner && !state.ownedByTile[index].mortgaged))
      : hasMonopoly(state, tile);
    return landChance * opponents * cityRents[tileIndex][level] * (1 + (monopoly ? MONOPOLY_RENT_BONUS : 0));
  }
  switch (tile.id) {
    case 'hong-kong': {
      const opponentCash = state.players.reduce((total, player, playerIndex) =>
        playerIndex === owned.owner || player.bankruptRound ? total : total + Math.max(Math.round(START_CASH * 0.15), player.cash), 0);
      return (landChance + passProb[tileIndex]) * HONG_KONG_RATES[level] * opponentCash;
    }
    case 'zurich': return ZURICH_BONUSES[level] * bankPayoutsPerRound;
    case 'rio': return RIO_BONUSES[level] * aliveCount * 0.20;
    case 'new-york': {
      let upgradeVisits = 0;
      for (const tile of TILES) {
        const city = state.ownedByTile[tile.i];
        if (!city || state.players[city.owner].bankruptRound || city.level >= maxLevel(tile)) continue;
        if (!city.mortgaged || tile.i === tileIndex) upgradeVisits += landProb[tile.i];
      }
      return NEW_YORK_BONUSES[level] * upgradeVisits;
    }
    case 'las-vegas': return LAS_VEGAS_PER_PIP[level] * 7 * landChance * opponents;
    case 'jerusalem': {
      let expectedBuySpend = 0;
      for (const lot of TILES) {
        if (lot.type !== 'public' && !state.ownedByTile[lot.i]) expectedBuySpend += landProb[lot.i] * lot.price;
      }
      return JERUSALEM_DISCOUNTS[level] * expectedBuySpend;
    }
    case 'singapore': case 'pyongyang': {
      const isSingapore = tile.id === 'singapore';
      let affectedRent = 0;
      for (const city of TILES) {
        const lot = state.ownedByTile[city.i];
        if (city.type !== 'city' || !lot || lot.mortgaged || state.players[lot.owner].bankruptRound) continue;
        if ((lot.owner === owned.owner) !== isSingapore) continue;
        // Singapore adds to base rent. Pyongyang discounts the fees its owner would pay.
        const multiplier = isSingapore ? opponents : 1 + (hasMonopoly(state, city) ? MONOPOLY_RENT_BONUS : 0);
        affectedRent += landProb[city.i] * cityRents[city.i][lot.level] * multiplier;
      }
      return (isSingapore ? SINGAPORE_RENT_BONUSES : PYONGYANG_RENT_DISCOUNTS)[level] * affectedRent;
    }
    default: return 0;
  }
}

interface PlayerForecast {
  bookWorth: number;
  economicWorth: number;
  depositExpectedInterest: number;
  depositExpectedTax: number;
  liquiditySafety: number;
  netFlowPerRound: number;
  cities: number;
  investments: number;
  chokepoints: number;
  transportCompanies: number;
  militaryBases: number;
  activeInvestmentKinds: Set<InvestmentTileKind>;
  leveledLots: number;
  ownCityGrowth: number;
  opponentCityGrowth: number;
  activeFactor: number;
  effectiveCash: number;
  outgoingRentHazard: number;
  worstLandingFee: number;
  worstPassToll: number;
  levyRate: number;
}

function forecastDeposit(state: GameState, playerIndex: number, forecast: PlayerForecast, roundsLeft: number, percentageTaxVisits: number) {
  const { cash, deposit } = state.players[playerIndex];
  if (!deposit) return { interest: 0, tax: 0, survival: 0 };
  const { principal, termRounds, placedRound } = deposit;
  const maturityRound = placedRound + termRounds;
  const roundsToMaturity = Math.max(0, maturityRound - state.round);
  const activeRounds = Math.min(roundsToMaturity, roundsLeft);
  const cashBuffer = Math.max(0, cash) + CASH_CUSHION;
  const worstTurnBill = forecast.worstLandingFee + forecast.worstPassToll;
  // A large bill makes the same average rent more likely to force an early withdrawal.
  const shockExposure = worstTurnBill / (cashBuffer + worstTurnBill);
  const survival = Math.exp(-activeRounds * forecast.outgoingRentHazard * (1 + shockExposure) / cashBuffer);
  const depositEffectiveRounds = (1 - DISCOUNT ** activeRounds) / (1 - DISCOUNT);
  const tax = percentageTaxVisits * TAX_PERCENTAGE_DEPOSIT_RATE * principal * depositEffectiveRounds * (0.5 + 0.5 * survival);
  if (maturityRound > maxRounds(state)) return { interest: 0, tax, survival: 0 };
  return { interest: DISCOUNT ** roundsToMaturity * survival * depositInterest(principal, termRounds), tax, survival };
}

export function valueBoard(state: GameState, visits = getVisits()) {
  const { landProb, passProb, jailRate } = visits;
  const { startPassVisits, startLandVisits, startPayoutVisits, newsVisits, exchangeVisits, flatTaxVisits, percentageTaxVisits, casinoPayouts } = aggregatesFor(visits);
  const roundsLeft = remainingRounds(state);
  const effectiveRounds = (1 - DISCOUNT ** roundsLeft) / (1 - DISCOUNT);
  const riskWeight = Math.min(1, roundsLeft / 10);
  // Past the immediate horizon, surplus cash is likely to be spent, deposited, or lost to rent.
  const cashWeight = 12 / (12 + roundsLeft);
  const alive = state.players.flatMap((player, playerIndex) => player.bankruptRound ? [] : [playerIndex]);
  const aliveCash = alive.reduce((total, playerIndex) => total + Math.max(0, state.players[playerIndex].cash), 0);
  const cashAnchor = Math.max(Math.round(START_CASH * 0.3), aliveCash / Math.max(1, alive.length));
  const forecasts = state.players.map((player): PlayerForecast => ({
    bookWorth: player.bankruptRound ? 0 : player.cash + (player.deposit?.principal ?? 0),
    economicWorth: 0, depositExpectedInterest: 0, depositExpectedTax: 0, liquiditySafety: 1, netFlowPerRound: 0,
    cities: 0, investments: 0, chokepoints: 0, transportCompanies: 0, militaryBases: 0, activeInvestmentKinds: new Set(),
    leveledLots: 0, ownCityGrowth: 0, opponentCityGrowth: 0,
    activeFactor: 0.95 * (player.jail ? Math.max(0, 1 - 1 / effectiveRounds) : 1),
    effectiveCash: Math.max(0, player.cash) * cashWeight + cashAnchor * (1 - cashWeight),
    outgoingRentHazard: 0, worstLandingFee: 0, worstPassToll: 0, levyRate: 0,
  }));
  const workingLots: number[] = [], mortgagedLots: number[] = [], builtLots: { owner: number; loot: number }[] = [];
  for (const tile of TILES) {
    const owned = state.ownedByTile[tile.i];
    if (!owned || state.players[owned.owner].bankruptRound) continue;
    const owner = forecasts[owned.owner];
    if (tile.type === 'investment') owner.investments++;
    else owner.cities++;
    if (owned.mortgaged) { mortgagedLots.push(tile.i); continue; }
    owner.bookWorth += lotValue(tile, owned);
    workingLots.push(tile.i);
    if (owned.level > 0) {
      owner.leveledLots++;
      if (MILITARY_STRIKE_LOOT_RATE > 0) builtLots.push({ owner: owned.owner, loot: (owned.earnedCash ?? 0) * MILITARY_STRIKE_LOOT_RATE });
    }
    if (tile.type === 'investment') owner.activeInvestmentKinds.add(tile.kind);
    if (tile.kind === 'chokepoint') owner.chokepoints++;
    if (tile.kind === 'transport-company') owner.transportCompanies++;
    if (tile.kind === 'military-base') owner.militaryBases++;
  }
  if (effectiveRounds === 0) {
    for (const playerIndex of alive) {
      const player = forecasts[playerIndex];
      player.economicWorth = Math.max(1, player.bookWorth);
    }
    return { forecasts, effectiveRounds, bankPayoutsPerRound: 0 };
  }

  const rentModifier = (tile: number, owner: number, rates: readonly number[]) => {
    const owned = state.ownedByTile[tile];
    return owned?.owner === owner && !owned.mortgaged ? rates[owned.level] : 0;
  };
  const discounts = forecasts.map((_, playerIndex) => rentModifier(pyongyang, playerIndex, PYONGYANG_RENT_DISCOUNTS));
  const increases = forecasts.map((_, playerIndex) => rentModifier(singapore, playerIndex, SINGAPORE_RENT_BONUSES));
  const regionMonopolies = new Map<string, boolean>();
  const leveledLots = alive.reduce((total, playerIndex) => total + forecasts[playerIndex].leveledLots, 0);
  const militaryBaseOwners = alive.filter((playerIndex) => forecasts[playerIndex].activeInvestmentKinds.has('military-base')).length;
  const expectedJails = jailRate * alive.length + newsVisits * alive.length * militaryBaseOwners * militaryBaseJailCardCount / NEWS_META.length;
  const expectedDoubles = alive.length * 0.20;
  const passTolls: { tile: number; owner: number; fee: number }[] = [];
  let bankPayoutsPerRound = alive.length * (startPayoutVisits + casinoPayouts);
  let upgradeRate = 0;
  let zurichYield = 0, newYorkYield = 0;
  let zurichOwner = -1, newYorkOwner = -1;

  const transfer = (owner: PlayerForecast, payer: PlayerForecast, landChance: number, fee: number, peakFee = fee) => {
    const flow = landChance * fee * owner.activeFactor;
    owner.netFlowPerRound += flow;
    payer.netFlowPerRound -= flow;
    payer.outgoingRentHazard += flow;
    // Repeated exposure over the horizon warrants a reserve even when the owner is currently jailed.
    if (owner.activeFactor > 0) payer.worstLandingFee = Math.max(payer.worstLandingFee, peakFee);
  };

  for (const tileIndex of workingLots) {
    const tile = TILES[tileIndex], owned = state.ownedByTile[tileIndex];
    const owner = forecasts[owned.owner], cash = state.players[owned.owner].cash;
    const landChance = landProb[tileIndex], passes = passProb[tileIndex];
    const { level } = owned;
    const upgradeable = maxLevel(tile) - level;
    const freeUpgrade = level === 0 && owner.activeInvestmentKinds.has('construction-company');
    const upgradeChance = landChance * (freeUpgrade ? 0.9 : cash >= tile.upgradeCost + CASH_CUSHION ? 0.65 : 0.25);
    const optionRate = upgradeable > 0 && roundsLeft > 6 ? 0.25 * Math.min(upgradeChance, 1 / effectiveRounds) : 0;
    if (upgradeable > 0) upgradeRate += Math.min(upgradeChance, upgradeable / roundsLeft) * Math.min(1, roundsLeft / 4);

    if (tile.type === 'city') {
      const region = tile.region;
      let monopoly = regionMonopolies.get(region);
      if (monopoly === undefined) {
        monopoly = hasMonopoly(state, tile);
        regionMonopolies.set(region, monopoly);
      }
      const rents = cityRents[tileIndex], ownerMultiplier = 1 + (monopoly ? MONOPOLY_RENT_BONUS : 0) + increases[owned.owner];
      const baseStep = upgradeable > 0 ? rents[level + 1] - rents[level] : 0;
      let rentGrowth = 0;
      for (const opponent of alive) {
        if (opponent === owned.owner) continue;
        const multiplier = ownerMultiplier * (1 - discounts[opponent]);
        const rent = Math.round(rents[level] * multiplier);
        transfer(owner, forecasts[opponent], landChance, rent);
        if (upgradeable > 0) {
          rentGrowth += Math.round(rents[level + 1] * multiplier) - rent;
          if (roundsLeft > 6) {
            owner.ownCityGrowth += landChance * baseStep * (1 - discounts[opponent]);
            forecasts[opponent].opponentCityGrowth += landChance * baseStep * ownerMultiplier * owner.activeFactor;
          }
        }
      }
      if (optionRate > 0) {
        // A future landing can unlock one rent step. Average its remaining collection time and cap repeated visits.
        owner.netFlowPerRound += optionRate * (0.5 * effectiveRounds * landChance * rentGrowth * owner.activeFactor
          + (freeUpgrade ? tile.upgradeCost : 0));
      }
      continue;
    }

    if (tile.type === 'special-city' && freeUpgrade && optionRate > 0) owner.netFlowPerRound += optionRate * tile.upgradeCost;
    if (tile.type === 'investment') owner.netFlowPerRound += exchangeVisits * STOCK_EXCHANGE_DIVIDEND;
    switch (tile.id) {
      case 'hong-kong': {
        const rate = HONG_KONG_RATES[level];
        for (const opponent of alive) {
          if (opponent === owned.owner) continue;
          const payer = forecasts[opponent];
          transfer(owner, payer, landChance + passes, payer.effectiveCash * rate, 0);
          // A percentage of cash can compound a flat bill, but cannot force a mortgage by itself.
          if (owner.activeFactor > 0) payer.levyRate = rate;
        }
        break;
      }
      case 'zurich':
        zurichOwner = owned.owner;
        zurichYield = ZURICH_BONUSES[level] * owner.activeFactor;
        break;
      case 'rio':
        owner.netFlowPerRound += expectedDoubles * RIO_BONUSES[level] * owner.activeFactor;
        bankPayoutsPerRound += expectedDoubles * owner.activeFactor;
        break;
      case 'las-vegas': {
        const feePerPip = LAS_VEGAS_PER_PIP[level];
        for (const opponent of alive) {
          if (opponent !== owned.owner) transfer(owner, forecasts[opponent], landChance, 7 * feePerPip, 12 * feePerPip);
        }
        break;
      }
      case 'jerusalem': {
        let expectedBuySpend = 0;
        for (const lot of TILES) {
          if (lot.type !== 'public' && !state.ownedByTile[lot.i]) expectedBuySpend += visits.landProb[lot.i] * lot.price;
        }
        owner.netFlowPerRound += JERUSALEM_DISCOUNTS[level] * expectedBuySpend * owner.activeFactor;
        break;
      }
      case 'new-york':
        newYorkOwner = owned.owner;
        newYorkYield = NEW_YORK_BONUSES[level] * owner.activeFactor;
        break;
      case 'singapore': case 'pyongyang':
        // Their current bonuses are already included in each regular-city transfer.
        break;
      default:
        switch (tile.kind) {
          case 'chokepoint': case 'transport-company': {
            const isChokepoint = tile.kind === 'chokepoint';
            const fee = isChokepoint ? CHOKEPOINT_TOLLS[owner.chokepoints - 1] : TRANSPORT_COMPANY_RENTS[owner.transportCompanies - 1];
            for (const opponent of alive) {
              if (opponent !== owned.owner) transfer(owner, forecasts[opponent], landChance + (isChokepoint ? passes : 0), fee, isChokepoint ? 0 : fee);
            }
            if (isChokepoint && owner.activeFactor > 0) passTolls.push({ tile: tileIndex, owner: owned.owner, fee });
            break;
          }
          case 'oil-company':
            owner.netFlowPerRound += passes * OIL_COMPANY_PASS_BONUS;
            bankPayoutsPerRound += passes;
            break;
          case 'media-organization': {
            const triggers = alive.length * newsVisits * owner.activeFactor;
            owner.netFlowPerRound += MEDIA_ORGANIZATION_NEWS_BONUS * triggers + 0.375 * MEDIA_ORGANIZATION_NEWS_BONUS * newsVisits * owner.activeFactor;
            bankPayoutsPerRound += triggers;
            break;
          }
          case 'prison-island':
            owner.netFlowPerRound += expectedJails * PRISON_ISLAND_JAIL_BONUS * owner.activeFactor;
            bankPayoutsPerRound += expectedJails * owner.activeFactor;
            break;
          case 'military-base': {
            const targets = MILITARY_STRIKE_TARGETS_BY_COUNT[Math.min(owner.militaryBases, MILITARY_STRIKE_TARGETS_BY_COUNT.length) - 1] ?? 1;
            const oppLots = leveledLots - owner.leveledLots;
            if (cash >= MILITARY_STRIKE_FEE && oppLots > 0) {
              const topLoot = MILITARY_STRIKE_LOOT_RATE > 0
                ? builtLots.filter((lot) => lot.owner !== owned.owner).map((lot) => lot.loot).sort((a, b) => b - a).slice(0, targets).reduce((s, v) => s + v, 0)
                : 0;
              const baseValue = Math.min(0.8 * MILITARY_STRIKE_FEE * targets, 0.2 * MILITARY_STRIKE_FEE * oppLots);
              const netStrike = topLoot > 0 ? Math.max(0, 0.7 * topLoot + baseValue - MILITARY_STRIKE_FEE) : baseValue;
              owner.netFlowPerRound += landChance * netStrike;
            }
            break;
          }
        }
    }
  }

  for (const playerIndex of alive) {
    const forecast = forecasts[playerIndex];
    forecast.netFlowPerRound += startPassVisits * START_PASS_BONUS + startLandVisits * START_LAND_BONUS
      - flatTaxVisits * (TAX_FLAT_CITY_RATE * forecast.cities + TAX_FLAT_INVESTMENT_RATE * forecast.investments)
      - percentageTaxVisits * TAX_PERCENTAGE_CASH_RATE * forecast.effectiveCash;
    const growthHorizon = Math.min(1, Math.max(0, (roundsLeft - 6) / 24));
    forecast.netFlowPerRound += growthHorizon * (
      forecast.ownCityGrowth * increases[playerIndex] * forecast.activeFactor
      + forecast.opponentCityGrowth * discounts[playerIndex]
    );
    const expectedBoomGains = boomCards.reduce((total, card) =>
      card.kinds.some((kind) => forecast.activeInvestmentKinds.has(kind)) ? total + card.gainChance : total, 0);
    const positiveNews = bankGainCardCount + investmentIncentiveCardCount * Number(forecast.investments > 0)
      + expectedBoomGains * forecast.activeFactor;
    bankPayoutsPerRound += newsVisits * positiveNews / NEWS_META.length;
    if (forecast.investments) bankPayoutsPerRound += exchangeVisits;
    for (const first of passTolls) {
      if (first.owner === playerIndex) continue;
      let tolls = 0;
      for (const other of passTolls) {
        if (other.owner !== playerIndex && (other.tile - first.tile + TILES.length) % TILES.length < 12) tolls += other.fee;
      }
      forecast.worstPassToll = Math.max(forecast.worstPassToll, tolls);
    }
    const deposit = forecastDeposit(state, playerIndex, forecast, roundsLeft, percentageTaxVisits);
    forecast.depositExpectedInterest = deposit.interest;
    forecast.depositExpectedTax = deposit.tax;
    bankPayoutsPerRound += deposit.survival / Math.max(1, effectiveRounds);
  }
  if (newYorkOwner >= 0) {
    forecasts[newYorkOwner].netFlowPerRound += upgradeRate * newYorkYield;
    bankPayoutsPerRound += upgradeRate * forecasts[newYorkOwner].activeFactor;
  }
  if (zurichOwner >= 0) forecasts[zurichOwner].netFlowPerRound += bankPayoutsPerRound * zurichYield;

  const redemptionOptionValues = state.players.map(() => 0);
  for (const tileIndex of mortgagedLots) {
    const owned = state.ownedByTile[tileIndex], owner = forecasts[owned.owner];
    const discountedYield = estimateLotYield(state, tileIndex, owned.level, bankPayoutsPerRound, visits) * owner.activeFactor * effectiveRounds;
    // The owner may redeem later, so credit only a fraction of the surplus from immediate redemption.
    redemptionOptionValues[owned.owner] += 0.25 * Math.max(0, discountedYield - propertyRedeemPrice(state, TILES[tileIndex], owned, owned.owner));
  }
  for (const playerIndex of alive) {
    const player = state.players[playerIndex], forecast = forecasts[playerIndex];
    const reserve = (forecast.worstLandingFee + forecast.worstPassToll) / (1 - forecast.levyRate);
    const shortage = reserve > 0 ? 1 - Math.min(1, Math.max(0, player.cash) / reserve) : 0;
    const uncovered = Math.max(0, reserve - player.cash - (player.deposit?.principal ?? 0));
    const liquidityPenalty = 0.5 * uncovered * shortage * riskWeight;
    forecast.liquiditySafety = 1 - shortage * riskWeight;
    forecast.economicWorth = Math.max(1, forecast.bookWorth + redemptionOptionValues[playerIndex] + effectiveRounds * forecast.netFlowPerRound
      + forecast.depositExpectedInterest - forecast.depositExpectedTax - liquidityPenalty);
  }
  return { forecasts, effectiveRounds, bankPayoutsPerRound };
}
