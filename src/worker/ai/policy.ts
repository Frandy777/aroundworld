import { depositInterestFor, type InvestmentTileKind } from '../../shared/balance';
import { REFERENCE_BOARD_TILES, type MatchRuntime } from '../../shared/match';
import type { BotStrategy } from '../../shared/protocol';
import { lotValue, propertyRedeemPrice } from '../../shared/state';
import type { Answer, GameState, NewsCard, PickItem, Prompt } from '../../shared/types';
import { reserveCashFor, depositCandidates, downgradeValue, orderByDowngradeValue, playoutRaise, redeemSelections, strikeTargetValue, type OpenAsk, type Random } from './actions';
import { lotYieldPerRound, matchForState, remainingRounds, valueBoard } from './valuation';

export type Baseline = 'passive' | 'random' | 'greedy' | 'cautious';

export function shouldRedrawNews(card: NewsCard, state: GameState, playerIndex: number, match: MatchRuntime = matchForState(state)): boolean {
  const player = state.players[playerIndex];
  if (player.bankruptRound) return false;
  const { effect } = card;
  if (!effect) return (card.amount ?? 0) < 0;
  const ownsActive = (kinds: readonly InvestmentTileKind[]) => kinds.some((kind) => match.board.tilesOfKind(kind).some((tile) => {
    const owned = state.ownedByTile[tile];
    return owned?.owner === playerIndex && !owned.mortgaged;
  }));
  switch (effect.k) {
    case 'cash': return effect.amount < 0;
    case 'assetCash': return effect.amount < 0 && ownsActive(effect.kinds);
    case 'payAll': case 'backward': return true;
    case 'passedPlayers': return effect.amount < 0 && effect.count > 0;
    case 'payNearestBehind': return effect.hasTarget;
    case 'jailOwners': case 'homecoming': case 'stayOwners': return ownsActive(effect.kinds);
    case 'shoddyConstruction': return ownsActive(effect.kinds) && match.board.tiles.some((tile) => {
      const owned = state.ownedByTile[tile.i];
      return tile.type === 'city' && owned?.owner === playerIndex && owned.level > 0;
    });
    case 'tileFee':
      return player.tile === effect.tile && (!effect.toOwner || state.ownedByTile[effect.tile]?.owner !== playerIndex);
    case 'regionFee': return match.board.tileRegion(player.tile) === effect.region;
    case 'weather': {
      const region = match.board.tileRegion(player.tile);
      return region !== null && effect.regions.includes(region);
    }
    case 'collectAll': case 'extraTurn': case 'jumpPlace': case 'extraStepsOwners': case 'shiftOwners':
    case 'bodySwap': case 'waitForMe': case 'blindDate': case 'runningMan': return false;
  }
}

function preferredBoolean(prompt: Extract<Prompt, { k: 'deed' | 'confirm' | 'news' }>, state: GameState, playerIndex: number, reserveCash: number, match: MatchRuntime) {
  const { cash } = state.players[playerIndex];
  switch (prompt.k) {
    case 'deed': {
      if (prompt.price === 0) return true;
      const boardScale = match.board.count / REFERENCE_BOARD_TILES;
      const roundsLeft = remainingRounds(state, match);
      if (roundsLeft < Math.max(2, Math.round(4 * boardScale)) || cash - prompt.price < reserveCash) return false;
      if (prompt.mode !== 'buyout') return true;
      const value = lotValue(match.board.tiles[prompt.tile], state.ownedByTile[prompt.tile]);
      const buyoutHorizonRounds = Math.max(4, Math.round(25 * boardScale));
      return value + lotYieldPerRound(state, prompt.tile, undefined, undefined, match) * Math.min(buyoutHorizonRounds, roundsLeft) >= prompt.price;
    }
    case 'confirm': return cash >= reserveCash;
    case 'news': return shouldRedrawNews(prompt.card, state, playerIndex, match);
  }
}

function preferredDeposit(state: GameState, cash: number, actions: Answer[], reserveCash: number, match: MatchRuntime): Answer {
  let best: Extract<Answer, { principal: number }> | null = null;
  for (const answer of actions) {
    if (answer && typeof answer === 'object' && 'principal' in answer && cash - answer.principal >= reserveCash
      && state.round + answer.termRounds <= match.victory.maxRounds()
      && (!best || depositInterestFor(match.balance, answer.principal, answer.termRounds) > depositInterestFor(match.balance, best.principal, best.termRounds))) best = answer;
  }
  return best;
}

function preferredRedemption(state: GameState, playerIndex: number, cash: number, actions: Answer[], reserveCash: number, match: MatchRuntime): Answer {
  let best: number[] | null = null, bestYield = 0, bestCost = Infinity;
  for (const answer of actions) {
    if (!Array.isArray(answer) || !answer.length) continue;
    const cost = answer.reduce((total, tileIndex) => total + propertyRedeemPrice(state, match.board.tiles[tileIndex], state.ownedByTile[tileIndex], playerIndex, match), 0);
    if (cash - cost < reserveCash) continue;
    const yieldPerRound = answer.reduce((total, tileIndex) => total + lotYieldPerRound(state, tileIndex, undefined, undefined, match), 0);
    const bestCount = best?.length ?? 0;
    if (yieldPerRound < bestYield || (yieldPerRound === bestYield
      && (answer.length < bestCount || (answer.length === bestCount && cost >= bestCost)))) continue;
    best = answer;
    bestYield = yieldPerRound;
    bestCost = cost;
  }
  return best;
}

function preferredRaise(state: GameState, items: PickItem[], actions: Answer[], match: MatchRuntime): Answer {
  if (actions.length === 1) return actions[0];
  const lots = new Map(items.map((item) => [item.index, { amount: item.amount ?? 0, yieldPerRound: lotYieldPerRound(state, item.index, undefined, undefined, match) }]));
  let best = actions[0], bestLoss = Infinity, bestRaised = Infinity;
  for (const answer of actions) {
    if (!Array.isArray(answer)) continue;
    let incomeLoss = 0, raised = 0;
    for (const tileIndex of answer) {
      const lot = lots.get(tileIndex)!;
      incomeLoss += lot.yieldPerRound;
      raised += lot.amount;
    }
    if (incomeLoss > bestLoss || (incomeLoss === bestLoss && raised >= bestRaised)) continue;
    best = answer;
    bestLoss = incomeLoss;
    bestRaised = raised;
  }
  return best;
}

function preferredAction(ask: OpenAsk, state: GameState, actions: Answer[], reserveCash: number, match: MatchRuntime): Answer {
  const { prompt, player: playerIndex } = ask;
  const cash = state.players[playerIndex].cash;
  switch (prompt.k) {
    case 'roll': return true;
    case 'deed': case 'confirm': case 'news': return preferredBoolean(prompt, state, playerIndex, reserveCash, match);
    case 'deposit': return preferredDeposit(state, cash, actions, reserveCash, match);
    case 'casino': {
      if (prompt.view.stage === 'again') return actions[0];
      return actions.find((answer) => answer && typeof answer === 'object' && 'bet' in answer
        && answer.bet === match.balance.casino.minBet[prompt.view.variant]) ?? actions[0];
    }
    case 'pick': {
      if (prompt.rule.k === 'any') return null;
      if (prompt.rule.k === 'redeem') return preferredRedemption(state, playerIndex, cash, actions, reserveCash, match);
      if (prompt.rule.k === 'raise') return preferredRaise(state, prompt.items, actions, match);
      if (prompt.rule.k === 'one' && prompt.of === 'tile') {
        let best = actions[0], bestValue = prompt.optional ? match.balance.investment.militaryStrikeFee : -Infinity;
        if (prompt.optional && cash < reserveCash + match.balance.investment.militaryStrikeFee) return best;
        for (const answer of actions) {
          if (!Array.isArray(answer)) continue;
          const [tileIndex] = answer;
          if (prompt.optional && state.ownedByTile[tileIndex]?.owner === playerIndex) continue;
          const value = downgradeValue(state, tileIndex, match) * (prompt.optional ? 1 : -1);
          if (value > bestValue) { best = answer; bestValue = value; }
        }
        return best;
      }
      if (prompt.rule.k === 'upTo' && prompt.of === 'tile') {
        const fee = prompt.context.reason === 'militaryStrike' ? prompt.context.fee : 0;
        const lootRate = prompt.context.reason === 'militaryStrike' ? prompt.context.lootRate : match.balance.investment.militaryStrikeLootRate;
        if (fee > 0 && cash < reserveCash + fee) return null;
        let best: Answer = null, bestNet = 0;
        for (const answer of actions) {
          if (!Array.isArray(answer) || !answer.length) continue;
          let value = 0;
          for (const tileIndex of answer) value += strikeTargetValue(state, tileIndex, playerIndex, lootRate, match);
          const net = value - fee;
          if (net > bestNet) { best = answer; bestNet = net; }
        }
        return best;
      }
      return actions[0];
    }
  }
}

export function baselineAction(agent: Baseline, ask: OpenAsk, state: GameState, actions: Answer[], random: Random, match: MatchRuntime = matchForState(state)): Answer {
  switch (agent) {
    case 'passive': return actions[0];
    case 'random': return actions[Math.floor(random() * actions.length)];
    case 'greedy': return preferredAction(ask, state, actions, 0, match);
    case 'cautious': return preferredAction(ask, state, actions, reserveCashFor(match.balance), match);
  }
}

function playoutReserve(random: Random, match: MatchRuntime) {
  const minPlayoutReserve = Math.round(match.balance.economy.startCash * 0.05);
  return minPlayoutReserve + Math.floor(random() * (reserveCashFor(match.balance) - minPlayoutReserve + 1));
}

export function playoutAction(ask: OpenAsk, state: GameState, random: Random, match: MatchRuntime = matchForState(state)): Answer {
  const { prompt, player: playerIndex } = ask;
  switch (prompt.k) {
    case 'roll': return true;
    case 'deed': case 'confirm': case 'news': {
      const reserveCash = prompt.k === 'news' ? 0 : playoutReserve(random, match);
      if (prompt.k === 'deed' && prompt.price > 0 && random() < 0.08) return false;
      return preferredBoolean(prompt, state, playerIndex, reserveCash, match);
    }
    case 'casino': {
      const { stage, variant } = prompt.view;
      if (stage === 'again') return { act: 'cash' };
      const minimumBet = match.balance.casino.minBet[variant];
      return variant === 'lucky' ? { act: 'roll', bet: minimumBet, pickedNumber: 6 } : { act: 'roll', bet: minimumBet };
    }
    case 'pick': {
      if (prompt.rule.k === 'any') return null;
      if (prompt.rule.k === 'upTo') {
        const { items, rule } = prompt;
        const fee = prompt.context.reason === 'militaryStrike' ? prompt.context.fee : 0;
        const lootRate = prompt.context.reason === 'militaryStrike' ? prompt.context.lootRate : match.balance.investment.militaryStrikeLootRate;
        const reserve = playoutReserve(random, match);
        if (!items.length || (fee > 0 && state.players[playerIndex].cash < reserve + fee) || prompt.of === 'player') return null;
        const ranked = items
          .filter(({ index }) => state.ownedByTile[index]?.owner !== playerIndex)
          .map(({ index }) => ({ index, value: strikeTargetValue(state, index, playerIndex, lootRate, match) }))
          .filter((entry) => entry.value > 0)
          .sort((left, right) => right.value - left.value);
        if (!ranked.length) return null;
        const picked = ranked.slice(0, rule.max);
        const totalValue = picked.reduce((sum, entry) => sum + entry.value, 0);
        return totalValue > fee ? picked.map((entry) => entry.index) : null;
      }
      if (prompt.rule.k === 'one') {
        const { items, optional } = prompt;
        if (optional) {
          if (!items.length || state.players[playerIndex].cash < playoutReserve(random, match) + match.balance.investment.militaryStrikeFee || prompt.of === 'player') return null;
          let best: number | undefined, bestValue: number = match.balance.investment.militaryStrikeFee;
          for (const { index } of items) {
            if (state.ownedByTile[index]?.owner === playerIndex) continue;
            const value = downgradeValue(state, index, match);
            if (value > bestValue) { best = index; bestValue = value; }
          }
          return best === undefined ? null : [best];
        }
        const first = items[0].index;
        if (items.length === 1) return [first];
        if (prompt.of === 'player') return [first];
        const ordered = orderByDowngradeValue(state, items, match);
        const cheapest = ordered[ordered.length - 1], runnerUp = ordered[ordered.length - 2];
        if (downgradeValue(state, first, match) <= cheapest.value) return [first];
        // The old candidate order takes the last two from the stable descending sort.
        return [runnerUp.value === cheapest.value ? runnerUp.item.index : cheapest.item.index];
      }
      if (prompt.rule.k === 'redeem') {
        const cash = state.players[playerIndex].cash;
        return preferredRedemption(state, playerIndex, cash, redeemSelections(state, prompt.items, prompt.rule.cash, match), reserveCashFor(match.balance), match);
      }
      return playoutRaise(prompt, state, prompt.rule.need - prompt.rule.cash, match);
    }
    case 'deposit': {
      const cash = state.players[playerIndex].cash;
      const deposits = depositCandidates(prompt, state, cash, match);
      return deposits.length ? preferredDeposit(state, cash, deposits, playoutReserve(random, match), match) : null;
    }
  }
}

export interface Evaluation {
  utility: Record<BotStrategy, number>;
  firstPlace: boolean;
  win: boolean;
  bookWorth: number;
  economicWorth: number;
  depositExpectedInterest: number;
}

export function evaluate(
  state: GameState, playerIndex: number, startRound: number, casinoLiquidity?: { cashBeforeWager: number; cashAfterWager: number },
  match: MatchRuntime = matchForState(state),
): Evaluation {
  const player = state.players[playerIndex];
  if (player.bankruptRound) {
    const earlyFailure = 1 / (1 + Math.max(0, player.bankruptRound - startRound));
    return {
      utility: {
        rational: -1.0 - 0.5 * earlyFailure,
        averse: -2.0 - 0.5 * earlyFailure,
        gambler: -0.8 - 0.4 * earlyFailure,
        shark: -1.2 - 0.5 * earlyFailure,
      },
      firstPlace: false, win: false, bookWorth: 0, economicWorth: 0, depositExpectedInterest: 0,
    };
  }
  const { forecasts, effectiveRounds } = valueBoard(state, undefined, match);
  const { bookWorth, economicWorth, depositExpectedInterest, liquiditySafety } = forecasts[playerIndex];
  const worthField = state.over ? 'bookWorth' : 'economicWorth';
  const rankWorth = forecasts[playerIndex][worthField];
  let totalWorth = economicWorth, maxOpponentWorth = 0, rankIndex = 0, smoothedRankIndex = 0;
  for (const [opponent, forecast] of forecasts.entries()) {
    if (opponent === playerIndex || state.players[opponent].bankruptRound) continue;
    totalWorth += forecast.economicWorth;
    maxOpponentWorth = Math.max(maxOpponentWorth, forecast.economicWorth);
    // ranking() sorts the seat-ordered player array, so tied values keep their seat order.
    if (forecast[worthField] > rankWorth || (forecast[worthField] === rankWorth && opponent < playerIndex)) rankIndex++;
    if (casinoLiquidity) smoothedRankIndex += forecast.economicWorth / (economicWorth + forecast.economicWorth);
  }
  const firstPlace = rankIndex === 0, isFirst = Number(firstPlace);
  const share = economicWorth / totalWorth;
  const rankSlots = Math.max(1, state.players.length - 1);
  const rankScore = (state.players.length - 1 - rankIndex) / rankSlots;
  const leadScore = 0.5 * (1 + (economicWorth - maxOpponentWorth) / (economicWorth + maxOpponentWorth + 1));
  const endgameHorizonRounds = 60 * (match.board.count / REFERENCE_BOARD_TILES);
  const endgameWeight = 1 - Math.min(1, effectiveRounds / endgameHorizonRounds);
  let rationalRank = rankScore, rationalFirst = isFirst, liquidityAdjustment = 0;
  if (casinoLiquidity) {
    // A single roll can flip the standings. Keep most of the rank credit proportional to wealth gaps.
    const rankSharpness = 0.10 * endgameWeight ** 2;
    rationalRank += (1 - rankSharpness) * (rankIndex - smoothedRankIndex) / rankSlots;
    rationalFirst += (1 - rankSharpness) * (leadScore - isFirst);
    const { cashBeforeWager, cashAfterWager } = casinoLiquidity;
    const cashChange = cashAfterWager - cashBeforeWager;
    // Cash losses consume the reserve for mandatory bills, so they cost more than equal gains add.
    liquidityAdjustment = 0.10 * (cashChange / (cashAfterWager + cashBeforeWager + reserveCashFor(match.balance))
      + Math.min(0, cashChange) / (cashBeforeWager + reserveCashFor(match.balance)));
  }
  const rationalUtility = 0.10 + (0.75 - 0.35 * endgameWeight) * share
    + (0.25 + 0.35 * endgameWeight) * rationalRank + 0.25 * endgameWeight * rationalFirst + liquidityAdjustment;
  return {
    firstPlace,
    win: state.over && firstPlace,
    bookWorth,
    economicWorth,
    depositExpectedInterest,
    utility: {
      rational: Math.max(0, rationalUtility),
      averse: 0.20 + Math.sqrt(share) + 0.20 * rankScore + 0.10 * liquiditySafety,
      gambler: 0.05 + share * share + 0.40 * isFirst + 0.20 * rankScore,
      shark: 0.10 + 0.65 * leadScore + 0.30 * rankScore + 0.20 * endgameWeight * isFirst,
    },
  };
}
