import { TILES, cityRent, depositInterest, maxLevel, tileAt } from '../src/shared/data.ts';
import { hasMonopoly, lotValue, maxRounds } from '../src/shared/state.ts';
import type { GameState } from '../src/shared/types.ts';
import { NEWS } from '../src/worker/news.ts';
import { jailRate, landProb, passProb } from './visits.ts';

const DISCOUNT = 0.985;
const ENDLESS_ROUNDS = 120;
const RENT_MODIFIERS = [0.10, 0.15, 0.20];
const CHOKE_TOLLS = [200, 300, 400, 500];
const TRANSPORT_RENTS = [500, 1000, 2000];
const HONG_KONG_RATES = [0.05, 0.10, 0.15];
const totalLand = (kind: string) => TILES.reduce((total, tile) => total + (tile.kind === kind ? landProb[tile.i] : 0), 0);
const startVisits = TILES.reduce((total, tile) => total + (tile.kind === 'start' ? passProb[tile.i] + landProb[tile.i] : 0), 0);
const newsVisits = totalLand('news');
const exchangeVisits = totalLand('exchange');
const taxVisits = TILES.filter((tile) => tile.kind === 'tax').map((tile) => landProb[tile.i]);
const casinoPayouts = TILES.reduce((total, tile) => total + (tile.kind === 'casino'
  ? landProb[tile.i] * (tile.variant === 'stakes' ? 35 / 36 : 11 / 36) : 0), 0);
const singapore = tileAt('Singapore'), pyongyang = tileAt('Pyongyang');
const cityRents = TILES.map(cityRent);

export function remainingRounds(state: GameState): number {
  if (state.over) return 0;
  if (state.settings.mode === 'endless') return ENDLESS_ROUNDS;
  return Math.max(0, state.settings.rounds - state.round + (1 - state.turnIndex / Math.max(1, state.turnOrder.length)));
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
  chokes: number;
  transports: number;
  hasConstruction: boolean;
  hasOil: boolean;
  hasMilitary: boolean;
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

function forecastDeposit(state: GameState, playerIndex: number, forecast: PlayerForecast, roundsLeft: number) {
  const { cash, deposit } = state.players[playerIndex];
  if (!deposit) return { interest: 0, tax: 0, survival: 0 };
  const { principal, termRounds, placedRound } = deposit;
  const maturityRound = placedRound + termRounds;
  const roundsToMaturity = Math.max(0, maturityRound - state.round);
  const activeRounds = Math.min(roundsToMaturity, roundsLeft);
  const cashBuffer = Math.max(0, cash) + 1_500;
  const worstTurnBill = forecast.worstLandingFee + forecast.worstPassToll;
  // A large bill makes the same average rent more likely to force an early withdrawal.
  const shockExposure = worstTurnBill / (cashBuffer + worstTurnBill);
  const survival = Math.exp(-activeRounds * forecast.outgoingRentHazard * (1 + shockExposure) / cashBuffer);
  const depositEffectiveRounds = (1 - DISCOUNT ** activeRounds) / (1 - DISCOUNT);
  const tax = (taxVisits[1] ?? 0) * 0.05 * principal * depositEffectiveRounds * (0.5 + 0.5 * survival);
  if (maturityRound > maxRounds(state)) return { interest: 0, tax, survival: 0 };
  return { interest: DISCOUNT ** roundsToMaturity * survival * depositInterest(principal, termRounds), tax, survival };
}

export function valueBoard(state: GameState) {
  const roundsLeft = remainingRounds(state);
  const effectiveRounds = (1 - DISCOUNT ** roundsLeft) / (1 - DISCOUNT);
  const riskWeight = Math.min(1, roundsLeft / 10);
  // Past the immediate horizon, surplus cash is likely to be spent, deposited, or lost to rent.
  const cashWeight = 12 / (12 + roundsLeft);
  const alive = state.players.flatMap((player, playerIndex) => player.bankruptRound ? [] : [playerIndex]);
  const aliveCash = alive.reduce((total, playerIndex) => total + Math.max(0, state.players[playerIndex].cash), 0);
  const cashAnchor = Math.max(6_000, aliveCash / Math.max(1, alive.length));
  const forecasts = state.players.map((player): PlayerForecast => ({
    bookWorth: player.bankruptRound ? 0 : player.cash + (player.deposit?.principal ?? 0),
    economicWorth: 0, depositExpectedInterest: 0, depositExpectedTax: 0, liquiditySafety: 1, netFlowPerRound: 0,
    cities: 0, investments: 0, chokes: 0, transports: 0, hasConstruction: false,
    hasOil: false, hasMilitary: false, leveledLots: 0, ownCityGrowth: 0, opponentCityGrowth: 0,
    activeFactor: 0.95 * (player.jail ? Math.max(0, 1 - 1 / effectiveRounds) : 1),
    effectiveCash: Math.max(0, player.cash) * cashWeight + cashAnchor * (1 - cashWeight),
    outgoingRentHazard: 0, worstLandingFee: 0, worstPassToll: 0, levyRate: 0,
  }));
  const workingLots: number[] = [];
  for (const tile of TILES) {
    const owned = state.ownedByTile[tile.i];
    if (!owned || state.players[owned.owner].bankruptRound) continue;
    const owner = forecasts[owned.owner];
    if (tile.type === 'invest') owner.investments++;
    else owner.cities++;
    if (owned.mortgaged) continue;
    owner.bookWorth += lotValue(tile, owned);
    workingLots.push(tile.i);
    if (owned.level > 0) owner.leveledLots++;
    switch (tile.kind) {
      case 'choke': owner.chokes++; break;
      case 'transport': owner.transports++; break;
      case 'build': owner.hasConstruction = true; break;
      case 'oil': owner.hasOil = true; break;
      case 'military': owner.hasMilitary = true; break;
    }
  }
  if (effectiveRounds === 0) {
    for (const playerIndex of alive) {
      const player = forecasts[playerIndex];
      player.economicWorth = Math.max(1, player.bookWorth);
    }
    return { forecasts, effectiveRounds };
  }

  const rentModifier = (tile: number, owner: number) => {
    const owned = state.ownedByTile[tile];
    return owned?.owner === owner && !owned.mortgaged ? RENT_MODIFIERS[owned.level] : 0;
  };
  const discounts = forecasts.map((_, playerIndex) => rentModifier(pyongyang, playerIndex));
  const increases = forecasts.map((_, playerIndex) => rentModifier(singapore, playerIndex));
  const regionMonopolies = new Map<string, boolean>();
  const leveledLots = alive.reduce((total, playerIndex) => total + forecasts[playerIndex].leveledLots, 0);
  const militaryOwners = alive.filter((playerIndex) => forecasts[playerIndex].hasMilitary).length;
  const expectedJails = jailRate * alive.length + newsVisits * alive.length * militaryOwners / NEWS.length;
  const expectedDoubles = alive.length * 0.20;
  const passTolls: { tile: number; owner: number; fee: number }[] = [];
  let bankPayouts = alive.length * (startVisits + casinoPayouts);
  let upgradeRate = 0;
  let zurichYield = 0, newYorkYield = 0;
  let zurichOwner = -1, newYorkOwner = -1;

  const transfer = (owner: PlayerForecast, payer: PlayerForecast, visits: number, fee: number, peakFee = fee) => {
    const flow = visits * fee * owner.activeFactor;
    owner.netFlowPerRound += flow;
    payer.netFlowPerRound -= flow;
    payer.outgoingRentHazard += flow;
    // Repeated exposure over the horizon warrants a reserve even when the owner is currently jailed.
    if (owner.activeFactor > 0) payer.worstLandingFee = Math.max(payer.worstLandingFee, peakFee);
  };

  for (const tileIndex of workingLots) {
    const tile = TILES[tileIndex], owned = state.ownedByTile[tileIndex];
    const owner = forecasts[owned.owner], cash = state.players[owned.owner].cash;
    const visits = landProb[tileIndex], passes = passProb[tileIndex];
    const { level } = owned;
    const upgradeable = maxLevel(tile) - level;
    const freeUpgrade = level === 0 && owner.hasConstruction;
    const upgradeChance = visits * (freeUpgrade ? 0.9 : cash >= tile.upgradeCost + 1500 ? 0.65 : 0.25);
    const optionRate = upgradeable > 0 && roundsLeft > 6 ? 0.25 * Math.min(upgradeChance, 1 / effectiveRounds) : 0;
    if (upgradeable > 0) upgradeRate += Math.min(upgradeChance, upgradeable / roundsLeft) * Math.min(1, roundsLeft / 4);

    if (tile.type === 'city') {
      const region = tile.kind;
      let monopoly = regionMonopolies.get(region);
      if (monopoly === undefined) {
        monopoly = hasMonopoly(state, tile);
        regionMonopolies.set(region, monopoly);
      }
      const rents = cityRents[tileIndex], ownerMultiplier = 1 + (monopoly ? 0.5 : 0) + increases[owned.owner];
      const baseStep = upgradeable > 0 ? rents[level + 1] - rents[level] : 0;
      let rentGrowth = 0;
      for (const opponent of alive) {
        if (opponent === owned.owner) continue;
        const multiplier = ownerMultiplier * (1 - discounts[opponent]);
        const rent = Math.round(rents[level] * multiplier);
        transfer(owner, forecasts[opponent], visits, rent);
        if (upgradeable > 0) {
          rentGrowth += Math.round(rents[level + 1] * multiplier) - rent;
          if (roundsLeft > 6) {
            owner.ownCityGrowth += visits * baseStep * (1 - discounts[opponent]);
            forecasts[opponent].opponentCityGrowth += visits * baseStep * ownerMultiplier * owner.activeFactor;
          }
        }
      }
      if (optionRate > 0) {
        // A future landing can unlock one rent step. Average its remaining collection time and cap repeated visits.
        owner.netFlowPerRound += optionRate * (0.5 * effectiveRounds * visits * rentGrowth * owner.activeFactor
          + (freeUpgrade ? tile.upgradeCost : 0));
      }
      continue;
    }

    if (tile.type === 'special' && freeUpgrade && optionRate > 0) owner.netFlowPerRound += optionRate * tile.upgradeCost;
    if (tile.type === 'invest') owner.netFlowPerRound += exchangeVisits * 500;
    switch (tile.name) {
      case 'Hong Kong': {
        const rate = HONG_KONG_RATES[level];
        for (const opponent of alive) {
          if (opponent === owned.owner) continue;
          const payer = forecasts[opponent];
          transfer(owner, payer, visits + passes, payer.effectiveCash * rate, 0);
          // A percentage of cash can compound a flat bill, but cannot force a mortgage by itself.
          if (owner.activeFactor > 0) payer.levyRate = rate;
        }
        break;
      }
      case 'Zurich':
        zurichOwner = owned.owner;
        zurichYield = [100, 200, 300][level] * owner.activeFactor;
        break;
      case 'Rio':
        owner.netFlowPerRound += expectedDoubles * [200, 500, 1000][level] * owner.activeFactor;
        bankPayouts += expectedDoubles * owner.activeFactor;
        break;
      case 'Las Vegas': case 'Jerusalem': {
        const feePerPip = tile.name === 'Las Vegas' ? [300, 500, 700][level] : [100, 200, 300][level];
        for (const opponent of alive) {
          if (opponent !== owned.owner) transfer(owner, forecasts[opponent], visits, 7 * feePerPip, 12 * feePerPip);
        }
        break;
      }
      case 'New York':
        newYorkOwner = owned.owner;
        newYorkYield = [200, 300, 500][level] * owner.activeFactor;
        break;
      case 'Singapore': case 'Pyongyang':
        // Their current bonuses are already included in each regular-city transfer.
        break;
      default:
        switch (tile.kind) {
          case 'choke': case 'transport': {
            const isChoke = tile.kind === 'choke';
            const fee = isChoke ? CHOKE_TOLLS[owner.chokes - 1] : TRANSPORT_RENTS[owner.transports - 1];
            for (const opponent of alive) {
              if (opponent !== owned.owner) transfer(owner, forecasts[opponent], visits + (isChoke ? passes : 0), fee, isChoke ? 0 : fee);
            }
            if (isChoke && owner.activeFactor > 0) passTolls.push({ tile: tileIndex, owner: owned.owner, fee });
            break;
          }
          case 'oil':
            owner.netFlowPerRound += passes * 400;
            bankPayouts += passes;
            break;
          case 'bbc': {
            const triggers = alive.length * newsVisits * owner.activeFactor;
            owner.netFlowPerRound += 200 * triggers + 75 * newsVisits * owner.activeFactor;
            bankPayouts += triggers;
            break;
          }
          case 'devil':
            owner.netFlowPerRound += expectedJails * 700 * owner.activeFactor;
            bankPayouts += expectedJails * owner.activeFactor;
            break;
          case 'military':
            if (cash >= 500) owner.netFlowPerRound += visits * Math.min(400, 100 * (leveledLots - owner.leveledLots));
            break;
        }
    }
  }

  for (const playerIndex of alive) {
    const forecast = forecasts[playerIndex];
    forecast.netFlowPerRound += startVisits * 3000
      - (taxVisits[0] ?? 0) * (30 * forecast.cities + 50 * forecast.investments)
      - (taxVisits[1] ?? 0) * 0.03 * forecast.effectiveCash;
    const growthHorizon = Math.min(1, Math.max(0, (roundsLeft - 6) / 24));
    forecast.netFlowPerRound += growthHorizon * (
      forecast.ownCityGrowth * increases[playerIndex] * forecast.activeFactor
      + forecast.opponentCityGrowth * discounts[playerIndex]
    );
    const positiveNews = 3 + Number(forecast.investments > 0) +
      0.5 * (Number(forecast.hasOil) + Number(forecast.transports > 0) + Number(forecast.chokes > 0)
        + Number(forecast.hasConstruction) + Number(forecast.hasMilitary)) * forecast.activeFactor;
    bankPayouts += newsVisits * positiveNews / NEWS.length;
    if (forecast.investments) bankPayouts += exchangeVisits;
    for (const first of passTolls) {
      if (first.owner === playerIndex) continue;
      let tolls = 0;
      for (const other of passTolls) {
        if (other.owner !== playerIndex && (other.tile - first.tile + TILES.length) % TILES.length < 12) tolls += other.fee;
      }
      forecast.worstPassToll = Math.max(forecast.worstPassToll, tolls);
    }
    const deposit = forecastDeposit(state, playerIndex, forecast, roundsLeft);
    forecast.depositExpectedInterest = deposit.interest;
    forecast.depositExpectedTax = deposit.tax;
    bankPayouts += deposit.survival / Math.max(1, effectiveRounds);
  }
  if (newYorkOwner >= 0) {
    forecasts[newYorkOwner].netFlowPerRound += upgradeRate * newYorkYield;
    bankPayouts += upgradeRate * forecasts[newYorkOwner].activeFactor;
  }
  if (zurichOwner >= 0) forecasts[zurichOwner].netFlowPerRound += bankPayouts * zurichYield;

  for (const playerIndex of alive) {
    const player = state.players[playerIndex], forecast = forecasts[playerIndex];
    const reserve = (forecast.worstLandingFee + forecast.worstPassToll) / (1 - forecast.levyRate);
    const shortage = reserve > 0 ? 1 - Math.min(1, Math.max(0, player.cash) / reserve) : 0;
    const uncovered = Math.max(0, reserve - player.cash - (player.deposit?.principal ?? 0));
    const liquidityPenalty = (0.5 * uncovered + forecast.depositExpectedInterest) * shortage * riskWeight;
    forecast.liquiditySafety = 1 - shortage * riskWeight;
    forecast.economicWorth = Math.max(1, forecast.bookWorth + effectiveRounds * forecast.netFlowPerRound
      + forecast.depositExpectedInterest - forecast.depositExpectedTax - liquidityPenalty);
  }
  return { forecasts, effectiveRounds };
}

