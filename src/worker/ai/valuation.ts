import { depositInterestFor, type InvestmentTileKind } from '../../shared/balance';
import type { PublicTileKind } from '../../shared/catalog';
import { playerEconomyNetWorth } from '../../shared/economy';
import { REFERENCE_BOARD_TILES, resolveMatch, type MatchRuntime } from '../../shared/match';
import { hasMonopoly, lotValue, propertyRedeemPrice } from '../../shared/state';
import type { GameState } from '../../shared/types';
import { buildLuckDeck, buildNewsDeck, getNewsMeta, type NewsMeta } from '../news';
import { getVisits, type VisitProbabilities } from './visits';

const REFERENCE_DISCOUNT = 0.985;
// Keep the per-lap discount invariant across board lengths so present values scale with lap time.
const roundDiscountFor = (tileCount: number) =>
  tileCount === REFERENCE_BOARD_TILES ? REFERENCE_DISCOUNT : REFERENCE_DISCOUNT ** (REFERENCE_BOARD_TILES / tileCount);

// Sim callers still supply only the state. Settings stay fixed for the life of a game.
const matchesBySettings = new WeakMap<GameState['settings'], MatchRuntime>();
export function matchForState(state: GameState): MatchRuntime {
  const cached = matchesBySettings.get(state.settings);
  if (cached) return cached;
  const match = resolveMatch(state.settings);
  matchesBySettings.set(state.settings, match);
  return match;
}

interface VisitAggregates {
  cityRents: number[][];
  newsCardCount: number;
  bankGainCardCount: number;
  investmentIncentiveCardCount: number;
  boomCards: Extract<NewsMeta, { k: 'boom' }>[];
  militaryBaseJailCardCount: number;
  startPassVisits: number;
  startLandVisits: number;
  startPayoutVisits: number;
  newsVisits: number;
  luckBankPayouts: number;
  exchangeVisits: number;
  flatTaxVisits: number;
  percentageTaxVisits: number;
  casinoPayouts: number;
}

const aggregatesByVisits = new WeakMap<VisitProbabilities, Map<string, VisitAggregates>>();

function aggregatesFor(visits: VisitProbabilities, match: MatchRuntime): VisitAggregates {
  let byMatch = aggregatesByVisits.get(visits);
  if (!byMatch) aggregatesByVisits.set(visits, byMatch = new Map());
  const cached = byMatch.get(match.cacheKey);
  if (cached) return cached;
  const { board, balance } = match;
  const newsMeta = getNewsMeta(buildNewsDeck(board));
  const { landProb, passProb } = visits;
  const totalLand = (kind: PublicTileKind) => board.tiles.reduce((total, tile) => total + (tile.kind === kind ? landProb[tile.i] : 0), 0);
  const startPassVisits = board.tiles.reduce((total, tile) => total + (tile.kind === 'start' ? passProb[tile.i] : 0), 0);
  const startLandVisits = totalLand('start');
  const luckVisits = totalLand('luck');
  const luckDeck = luckVisits > 0 ? buildLuckDeck(board) : [];
  const aggregates = {
    cityRents: board.tiles.map(board.cityRent),
    newsCardCount: newsMeta.length,
    bankGainCardCount: newsMeta.filter((card) => card.k === 'bankGain').length,
    investmentIncentiveCardCount: newsMeta.filter((card) => card.k === 'investmentIncentive').length,
    boomCards: newsMeta.filter((card) => card.k === 'boom'),
    militaryBaseJailCardCount: newsMeta.filter((card) => card.k === 'jailOwners' && card.kinds.includes('military-base')).length,
    startPassVisits,
    startLandVisits,
    startPayoutVisits: (balance.economy.startPassBonus > 0 ? startPassVisits : 0) + (balance.economy.startLandBonus > 0 ? startLandVisits : 0),
    newsVisits: totalLand('news-agency'),
    luckBankPayouts: luckDeck.length ? luckVisits * luckDeck.filter((draw) => draw.meta?.k === 'bankGain').length / luckDeck.length : 0,
    exchangeVisits: totalLand('stock-exchange'),
    flatTaxVisits: board.tiles.reduce((total, tile) => total + (tile.kind === 'tax-bureau' && tile.taxVariant === 'flat' ? landProb[tile.i] : 0), 0),
    percentageTaxVisits: board.tiles.reduce((total, tile) => total + (tile.kind === 'tax-bureau' && tile.taxVariant === 'percentage' ? landProb[tile.i] : 0), 0),
    casinoPayouts: board.tiles.reduce((total, tile) => total + (tile.kind === 'casino'
      ? landProb[tile.i] * (tile.casinoVariant === 'stakes' ? 35 / 36 : 11 / 36) : 0), 0),
  };
  byMatch.set(match.cacheKey, aggregates);
  return aggregates;
}

export function remainingRounds(state: GameState, match: MatchRuntime = matchForState(state)): number {
  return match.victory.remainingRounds(state);
}

// Include the yield a lot would regain on redemption, even while it is mortgaged.
export function lotYieldPerRound(state: GameState, tileIndex: number, level = state.ownedByTile[tileIndex]?.level ?? 0, visits?: VisitProbabilities, match: MatchRuntime = matchForState(state)): number {
  visits ??= getVisits(match.board);
  const zurich = match.board.tileAt('zurich');
  const bankPayoutsPerRound = zurich >= 0 && tileIndex === zurich ? valueBoard(state, visits, match).bankPayoutsPerRound : 0;
  return estimateLotYield(state, tileIndex, level, bankPayoutsPerRound, visits, match);
}

function estimateLotYield(state: GameState, tileIndex: number, level: number, bankPayoutsPerRound: number, visits: VisitProbabilities, match: MatchRuntime): number {
  const { board, balance } = match;
  const { cityRents } = aggregatesFor(visits, match);
  const { landProb, passProb } = visits;
  const tile = board.tiles[tileIndex];
  const owned = state.ownedByTile[tileIndex];
  if (!owned || state.players[owned.owner].bankruptRound) return 0;
  const aliveCount = state.players.length - state.bankruptOrder.length;
  const opponents = aliveCount - 1;
  const landChance = landProb[tileIndex];
  if (tile.type === 'city') {
    const monopoly = owned.mortgaged ? board.citiesInRegion(tile.region).every((index) =>
      index === tileIndex || (state.ownedByTile[index]?.owner === owned.owner && !state.ownedByTile[index].mortgaged))
      : hasMonopoly(state, tile, match);
    return landChance * opponents * cityRents[tileIndex][level] * (1 + (monopoly ? balance.city.monopolyRentBonus : 0));
  }
  switch (tile.id) {
    case 'hong-kong': {
      const opponentCash = state.players.reduce((total, player, playerIndex) =>
        playerIndex === owned.owner || player.bankruptRound ? total : total + Math.max(Math.round(balance.economy.startCash * 0.15), player.cash), 0);
      return (landChance + passProb[tileIndex]) * balance.specialCity.hongKongRates[level] * opponentCash;
    }
    case 'zurich': return balance.specialCity.zurichBonuses[level] * bankPayoutsPerRound;
    case 'rio': return balance.specialCity.rioBonuses[level] * aliveCount * 0.20;
    case 'new-york': {
      let upgradeVisits = 0;
      for (const tile of board.tiles) {
        const city = state.ownedByTile[tile.i];
        if (!city || state.players[city.owner].bankruptRound || city.level >= board.maxLevel(tile)) continue;
        if (!city.mortgaged || tile.i === tileIndex) upgradeVisits += landProb[tile.i];
      }
      return balance.specialCity.newYorkBonuses[level] * upgradeVisits;
    }
    case 'las-vegas': return balance.specialCity.lasVegasPerPip[level] * 7 * landChance * opponents;
    case 'jerusalem': {
      let expectedBuySpend = 0;
      for (const lot of board.tiles) {
        if (lot.type !== 'public' && !state.ownedByTile[lot.i]) expectedBuySpend += landProb[lot.i] * lot.price;
      }
      return balance.specialCity.jerusalemDiscounts[level] * expectedBuySpend;
    }
    case 'singapore': case 'pyongyang': {
      const isSingapore = tile.id === 'singapore';
      let affectedRent = 0;
      for (const city of board.tiles) {
        const lot = state.ownedByTile[city.i];
        if (city.type !== 'city' || !lot || lot.mortgaged || state.players[lot.owner].bankruptRound) continue;
        if ((lot.owner === owned.owner) !== isSingapore) continue;
        // Singapore adds to base rent. Pyongyang discounts the fees its owner would pay.
        const multiplier = isSingapore ? opponents : 1 + (hasMonopoly(state, city, match) ? balance.city.monopolyRentBonus : 0);
        affectedRent += landProb[city.i] * cityRents[city.i][lot.level] * multiplier;
      }
      return (isSingapore ? balance.specialCity.singaporeRentBonuses : balance.specialCity.pyongyangRentDiscounts)[level] * affectedRent;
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

function forecastDeposit(state: GameState, playerIndex: number, forecast: PlayerForecast, roundsLeft: number, percentageTaxVisits: number, discount: number, match: MatchRuntime) {
  const { balance } = match;
  const { cash, deposit } = state.players[playerIndex];
  if (!deposit) return { interest: 0, tax: 0, survival: 0 };
  const { principal, termRounds, placedRound } = deposit;
  const maturityRound = placedRound + termRounds;
  const roundsToMaturity = Math.max(0, maturityRound - state.round);
  const activeRounds = Math.min(roundsToMaturity, roundsLeft);
  const cashBuffer = Math.max(0, cash) + Math.round(balance.economy.startCash * 0.075);
  const worstTurnBill = forecast.worstLandingFee + forecast.worstPassToll;
  // A large bill makes the same average rent more likely to force an early withdrawal.
  const shockExposure = worstTurnBill / (cashBuffer + worstTurnBill);
  const survival = Math.exp(-activeRounds * forecast.outgoingRentHazard * (1 + shockExposure) / cashBuffer);
  const depositEffectiveRounds = (1 - discount ** activeRounds) / (1 - discount);
  const tax = percentageTaxVisits * balance.economy.taxPercentageDepositRate * principal * depositEffectiveRounds * (0.5 + 0.5 * survival);
  if (maturityRound > match.victory.maxRounds()) return { interest: 0, tax, survival: 0 };
  return { interest: discount ** roundsToMaturity * survival * depositInterestFor(balance, principal, termRounds), tax, survival };
}

export function valueBoard(state: GameState, visits?: VisitProbabilities, match: MatchRuntime = matchForState(state)) {
  const { board, balance } = match;
  visits ??= getVisits(board);
  const { landProb, passProb, jailRate } = visits;
  const {
    cityRents, newsCardCount, bankGainCardCount, investmentIncentiveCardCount, boomCards, militaryBaseJailCardCount,
    startPassVisits, startLandVisits, startPayoutVisits, newsVisits, luckBankPayouts, exchangeVisits, flatTaxVisits, percentageTaxVisits, casinoPayouts,
  } = aggregatesFor(visits, match);
  const boardScale = board.count / REFERENCE_BOARD_TILES;
  const discount = roundDiscountFor(board.count);
  const roundsLeft = remainingRounds(state, match);
  const effectiveRounds = (1 - discount ** roundsLeft) / (1 - discount);
  const riskWeight = Math.min(1, roundsLeft / (10 * boardScale));
  // Past the immediate horizon, surplus cash is likely to be spent, deposited, or lost to rent.
  const cashHalfLifeRounds = 12 * boardScale;
  const cashWeight = cashHalfLifeRounds / (cashHalfLifeRounds + roundsLeft);
  const optionMinRounds = 6 * boardScale;
  const alive = state.players.flatMap((player, playerIndex) => player.bankruptRound ? [] : [playerIndex]);
  const aliveCash = alive.reduce((total, playerIndex) => total + Math.max(0, state.players[playerIndex].cash), 0);
  const cashAnchor = Math.max(Math.round(balance.economy.startCash * 0.3), aliveCash / Math.max(1, alive.length));
  const forecasts = state.players.map((player, playerIndex): PlayerForecast => ({
    bookWorth: player.bankruptRound ? 0 : player.cash + (player.deposit?.principal ?? 0) + playerEconomyNetWorth(state.economy, playerIndex),
    economicWorth: 0, depositExpectedInterest: 0, depositExpectedTax: 0, liquiditySafety: 1, netFlowPerRound: 0,
    cities: 0, investments: 0, chokepoints: 0, transportCompanies: 0, militaryBases: 0, activeInvestmentKinds: new Set(),
    leveledLots: 0, ownCityGrowth: 0, opponentCityGrowth: 0,
    activeFactor: 0.95 * (player.jail ? Math.max(0, 1 - 1 / effectiveRounds) : 1),
    effectiveCash: Math.max(0, player.cash) * cashWeight + cashAnchor * (1 - cashWeight),
    outgoingRentHazard: 0, worstLandingFee: 0, worstPassToll: 0, levyRate: 0,
  }));
  const workingLots: number[] = [], mortgagedLots: number[] = [], builtLots: { owner: number; loot: number }[] = [];
  for (const tile of board.tiles) {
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
      if (balance.investment.militaryStrikeLootRate > 0) builtLots.push({ owner: owned.owner, loot: (owned.earnedCash ?? 0) * balance.investment.militaryStrikeLootRate });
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

  const singapore = board.tileAt('singapore'), pyongyang = board.tileAt('pyongyang');
  const rentModifier = (tile: number, owner: number, rates: readonly number[]) => {
    if (tile < 0) return 0;
    const owned = state.ownedByTile[tile];
    return owned?.owner === owner && !owned.mortgaged ? rates[owned.level] : 0;
  };
  const discounts = forecasts.map((_, playerIndex) => rentModifier(pyongyang, playerIndex, balance.specialCity.pyongyangRentDiscounts));
  const increases = forecasts.map((_, playerIndex) => rentModifier(singapore, playerIndex, balance.specialCity.singaporeRentBonuses));
  const regionMonopolies = new Map<string, boolean>();
  const leveledLots = alive.reduce((total, playerIndex) => total + forecasts[playerIndex].leveledLots, 0);
  const militaryBaseOwners = alive.filter((playerIndex) => forecasts[playerIndex].activeInvestmentKinds.has('military-base')).length;
  const expectedJails = jailRate * alive.length + (newsCardCount ? newsVisits * alive.length * militaryBaseOwners * militaryBaseJailCardCount / newsCardCount : 0);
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
    const tile = board.tiles[tileIndex], owned = state.ownedByTile[tileIndex];
    const owner = forecasts[owned.owner], cash = state.players[owned.owner].cash;
    const landChance = landProb[tileIndex], passes = passProb[tileIndex];
    const { level } = owned;
    const upgradeable = board.maxLevel(tile) - level;
    const freeUpgrade = level === 0 && owner.activeInvestmentKinds.has('construction-company');
    const upgradeChance = landChance * (freeUpgrade ? 0.9 : cash >= tile.upgradeCost + Math.round(balance.economy.startCash * 0.075) ? 0.65 : 0.25);
    const optionRate = upgradeable > 0 && roundsLeft > optionMinRounds ? 0.25 * Math.min(upgradeChance, 1 / effectiveRounds) : 0;
    if (upgradeable > 0) upgradeRate += Math.min(upgradeChance, upgradeable / roundsLeft) * Math.min(1, roundsLeft / (4 * boardScale));

    if (tile.type === 'city') {
      const region = tile.region;
      let monopoly = regionMonopolies.get(region);
      if (monopoly === undefined) {
        monopoly = hasMonopoly(state, tile, match);
        regionMonopolies.set(region, monopoly);
      }
      const rents = cityRents[tileIndex], ownerMultiplier = 1 + (monopoly ? balance.city.monopolyRentBonus : 0) + increases[owned.owner];
      const baseStep = upgradeable > 0 ? rents[level + 1] - rents[level] : 0;
      let rentGrowth = 0;
      for (const opponent of alive) {
        if (opponent === owned.owner) continue;
        const multiplier = ownerMultiplier * (1 - discounts[opponent]);
        const rent = Math.round(rents[level] * multiplier);
        transfer(owner, forecasts[opponent], landChance, rent);
        if (upgradeable > 0) {
          rentGrowth += Math.round(rents[level + 1] * multiplier) - rent;
          if (roundsLeft > optionMinRounds) {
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
    if (tile.type === 'investment') owner.netFlowPerRound += exchangeVisits * balance.economy.stockExchangeDividend;
    switch (tile.id) {
      case 'hong-kong': {
        const rate = balance.specialCity.hongKongRates[level];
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
        zurichYield = balance.specialCity.zurichBonuses[level] * owner.activeFactor;
        break;
      case 'rio':
        owner.netFlowPerRound += expectedDoubles * balance.specialCity.rioBonuses[level] * owner.activeFactor;
        bankPayoutsPerRound += expectedDoubles * owner.activeFactor;
        break;
      case 'las-vegas': {
        const feePerPip = balance.specialCity.lasVegasPerPip[level];
        for (const opponent of alive) {
          if (opponent !== owned.owner) transfer(owner, forecasts[opponent], landChance, 7 * feePerPip, 12 * feePerPip);
        }
        break;
      }
      case 'jerusalem': {
        let expectedBuySpend = 0;
        for (const lot of board.tiles) {
          if (lot.type !== 'public' && !state.ownedByTile[lot.i]) expectedBuySpend += visits.landProb[lot.i] * lot.price;
        }
        owner.netFlowPerRound += balance.specialCity.jerusalemDiscounts[level] * expectedBuySpend * owner.activeFactor;
        break;
      }
      case 'new-york':
        newYorkOwner = owned.owner;
        newYorkYield = balance.specialCity.newYorkBonuses[level] * owner.activeFactor;
        break;
      case 'singapore': case 'pyongyang':
        // Their current bonuses are already included in each regular-city transfer.
        break;
      default:
        switch (tile.kind) {
          case 'chokepoint': case 'transport-company': {
            const isChokepoint = tile.kind === 'chokepoint';
            const fee = isChokepoint ? balance.investment.chokepointTolls[owner.chokepoints - 1] : balance.investment.transportCompanyRents[owner.transportCompanies - 1];
            for (const opponent of alive) {
              if (opponent !== owned.owner) transfer(owner, forecasts[opponent], landChance + (isChokepoint ? passes : 0), fee, isChokepoint ? 0 : fee);
            }
            if (isChokepoint && owner.activeFactor > 0) passTolls.push({ tile: tileIndex, owner: owned.owner, fee });
            break;
          }
          case 'oil-company':
            owner.netFlowPerRound += passes * balance.investment.oilCompanyPassBonus;
            bankPayoutsPerRound += passes;
            break;
          case 'media-organization': {
            const triggers = alive.length * newsVisits * owner.activeFactor;
            owner.netFlowPerRound += balance.investment.mediaOrganizationNewsBonus * triggers + 0.375 * balance.investment.mediaOrganizationNewsBonus * newsVisits * owner.activeFactor;
            bankPayoutsPerRound += triggers;
            break;
          }
          case 'prison-island':
            owner.netFlowPerRound += expectedJails * balance.investment.prisonIslandJailBonus * owner.activeFactor;
            bankPayoutsPerRound += expectedJails * owner.activeFactor;
            break;
          case 'military-base': {
            const targets = balance.investment.militaryStrikeTargetsByCount[Math.min(owner.militaryBases, balance.investment.militaryStrikeTargetsByCount.length) - 1] ?? 1;
            const oppLots = leveledLots - owner.leveledLots;
            if (cash >= balance.investment.militaryStrikeFee && oppLots > 0) {
              const topLoot = balance.investment.militaryStrikeLootRate > 0
                ? builtLots.filter((lot) => lot.owner !== owned.owner).map((lot) => lot.loot).sort((a, b) => b - a).slice(0, targets).reduce((s, v) => s + v, 0)
                : 0;
              const baseValue = Math.min(0.8 * balance.investment.militaryStrikeFee * targets, 0.2 * balance.investment.militaryStrikeFee * oppLots);
              const netStrike = topLoot > 0 ? Math.max(0, 0.7 * topLoot + baseValue - balance.investment.militaryStrikeFee) : baseValue;
              owner.netFlowPerRound += landChance * netStrike;
            }
            break;
          }
        }
    }
  }

  for (const playerIndex of alive) {
    const forecast = forecasts[playerIndex];
    forecast.netFlowPerRound += startPassVisits * balance.economy.startPassBonus + startLandVisits * balance.economy.startLandBonus
      - flatTaxVisits * (balance.economy.taxFlatCityRate * forecast.cities + balance.economy.taxFlatInvestmentRate * forecast.investments)
      - percentageTaxVisits * balance.economy.taxPercentageCashRate * forecast.effectiveCash;
    const growthHorizon = Math.min(1, Math.max(0, (roundsLeft - optionMinRounds) / (24 * boardScale)));
    forecast.netFlowPerRound += growthHorizon * (
      forecast.ownCityGrowth * increases[playerIndex] * forecast.activeFactor
      + forecast.opponentCityGrowth * discounts[playerIndex]
    );
    const expectedBoomGains = boomCards.reduce((total, card) =>
      card.kinds.some((kind) => forecast.activeInvestmentKinds.has(kind)) ? total + card.gainChance : total, 0);
    const positiveNews = bankGainCardCount + investmentIncentiveCardCount * Number(forecast.investments > 0)
      + expectedBoomGains * forecast.activeFactor;
    if (newsCardCount) bankPayoutsPerRound += newsVisits * positiveNews / newsCardCount;
    if (luckBankPayouts) bankPayoutsPerRound += luckBankPayouts;
    if (forecast.investments) bankPayoutsPerRound += exchangeVisits;
    for (const first of passTolls) {
      if (first.owner === playerIndex) continue;
      let tolls = 0;
      for (const other of passTolls) {
        if (other.owner !== playerIndex && (other.tile - first.tile + board.count) % board.count < 12) tolls += other.fee;
      }
      forecast.worstPassToll = Math.max(forecast.worstPassToll, tolls);
    }
    const deposit = forecastDeposit(state, playerIndex, forecast, roundsLeft, percentageTaxVisits, discount, match);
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
    const discountedYield = estimateLotYield(state, tileIndex, owned.level, bankPayoutsPerRound, visits, match) * owner.activeFactor * effectiveRounds;
    // The owner may redeem later, so credit only a fraction of the surplus from immediate redemption.
    redemptionOptionValues[owned.owner] += 0.25 * Math.max(0, discountedYield - propertyRedeemPrice(state, board.tiles[tileIndex], owned, owned.owner, match));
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
