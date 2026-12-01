import { TILES, depositInterest } from '../src/shared/data.ts';
import { lotValue, maxRounds } from '../src/shared/state.ts';
import type { Answer, GameState, Prompt } from '../src/shared/types.ts';
import { RESERVE_CASH, depositCandidates, downgradeValue, legalActions, orderByDowngradeValue, playoutRaise, redeemSelections } from './actions.ts';
import type { Random } from './rng.ts';
import type { Baseline, OpenAsk, Persona } from './types.ts';
import { remainingRounds, valueBoard } from './valuation.ts';

function preferredBoolean(prompt: Extract<Prompt, { k: 'deed' | 'confirm' | 'news' }>, state: GameState, cash: number, reserveCash: number) {
  switch (prompt.k) {
    case 'deed': return prompt.price === 0 || (remainingRounds(state) >= 4 && cash - prompt.price >= reserveCash);
    case 'confirm': return reserveCash > 0 && cash >= reserveCash + 700;
    case 'news': return reserveCash > 0 && (prompt.card.amount ?? 0) < 0;
  }
}

function preferredDeposit(state: GameState, cash: number, actions: Answer[], reserveCash: number): Answer {
  let best: Extract<Answer, { principal: number }> | null = null;
  if (reserveCash > 0) for (const answer of actions) {
    if (answer && typeof answer === 'object' && 'principal' in answer && cash - answer.principal >= reserveCash
      && state.round + answer.termRounds <= maxRounds(state)
      && (!best || depositInterest(answer.principal, answer.termRounds) > depositInterest(best.principal, best.termRounds))) best = answer;
  }
  return best;
}

function preferredRedemption(state: GameState, cash: number, actions: Answer[], reserveCash: number): Answer {
  let best: number[] | null = null, bestCount = 0, bestCost = Infinity;
  for (const answer of actions) {
    if (!Array.isArray(answer) || !answer.length || answer.length < bestCount) continue;
    const cost = answer.reduce((total, tileIndex) => total + lotValue(TILES[tileIndex], state.ownedByTile[tileIndex]), 0);
    if (cash - cost < reserveCash || (answer.length === bestCount && cost >= bestCost)) continue;
    best = answer;
    bestCount = answer.length;
    bestCost = cost;
  }
  return best;
}

function preferredAction(ask: OpenAsk, state: GameState, actions: Answer[], reserveCash: number): Answer {
  const { prompt, player: playerIndex } = ask;
  const cash = state.players[playerIndex].cash;
  switch (prompt.k) {
    case 'roll': return true;
    case 'deed': case 'confirm': case 'news': return preferredBoolean(prompt, state, cash, reserveCash);
    case 'dep': return preferredDeposit(state, cash, actions, reserveCash);
    case 'casino': {
      if (prompt.view.stage === 'again') return actions[0];
      return actions.find((answer) => answer && typeof answer === 'object' && 'bet' in answer
        && answer.bet === (prompt.view.variant === 'lucky' ? 100 : 200)) ?? actions[0];
    }
    case 'pick': {
      if (prompt.rule.k === 'any') return null;
      if (prompt.rule.k === 'redeem') return preferredRedemption(state, cash, actions, reserveCash);
      if (prompt.rule.k === 'one' && prompt.of === 'tile') {
        let best = actions[0], bestValue = prompt.skip ? 500 : -Infinity;
        if (prompt.skip && (!reserveCash || cash < reserveCash + 500)) return best;
        for (const answer of actions) {
          if (!Array.isArray(answer)) continue;
          const [tileIndex] = answer;
          if (prompt.skip && state.ownedByTile[tileIndex]?.owner === playerIndex) continue;
          const value = downgradeValue(state, tileIndex) * (prompt.skip ? 1 : -1);
          if (value > bestValue) { best = answer; bestValue = value; }
        }
        return best;
      }
      return actions[0];
    }
  }
}

export function baselineAction(agent: Baseline, ask: OpenAsk, state: GameState, actions: Answer[], random: Random): Answer {
  switch (agent) {
    case 'passive': return actions[0];
    case 'random': return actions[Math.floor(random() * actions.length)];
    case 'greedy': return preferredAction(ask, state, actions, 0);
    case 'cautious': return preferredAction(ask, state, actions, RESERVE_CASH);
  }
}

const playoutReserve = (random: Random) => 1_000 + Math.floor(random() * 2_001);

export function playoutAction(ask: OpenAsk, state: GameState, random: Random): Answer {
  const { prompt, player: playerIndex } = ask;
  switch (prompt.k) {
    case 'roll': return true;
    case 'deed': case 'confirm': case 'news': {
      const reserveCash = playoutReserve(random);
      if (prompt.k === 'deed' && prompt.price > 0 && random() < 0.08) return false;
      return preferredBoolean(prompt, state, state.players[playerIndex].cash, reserveCash);
    }
    case 'casino': {
      const { stage, variant, maxBet } = prompt.view;
      const minimumBet = variant === 'lucky' ? 100 : 200;
      if (stage === 'again' || maxBet > minimumBet) {
        playoutReserve(random);
        // The exploratory branch needs the full, deduplicated list in its original order.
        if (random() < 0.15) {
          const actions = legalActions(ask, state, random);
          return actions[Math.floor(random() * actions.length)];
        }
      }
      if (stage === 'again') return { act: 'cash' };
      return variant === 'lucky' ? { act: 'roll', bet: minimumBet, pickedNumber: 6 } : { act: 'roll', bet: minimumBet };
    }
    case 'pick': {
      if (prompt.rule.k === 'any') return null;
      if (prompt.rule.k === 'one') {
        const { items, skip } = prompt;
        if (skip) {
          if (!items.length || state.players[playerIndex].cash < playoutReserve(random) + 500 || prompt.of === 'player') return null;
          let best: number | undefined, bestValue = 500;
          for (const { index } of items) {
            if (state.ownedByTile[index]?.owner === playerIndex) continue;
            const value = downgradeValue(state, index);
            if (value > bestValue) { best = index; bestValue = value; }
          }
          return best === undefined ? null : [best];
        }
        const first = items[0].index;
        if (items.length === 1) return [first];
        playoutReserve(random);
        if (prompt.of === 'player') return [first];
        const ordered = orderByDowngradeValue(state, items);
        const cheapest = ordered[ordered.length - 1], runnerUp = ordered[ordered.length - 2];
        if (downgradeValue(state, first) <= cheapest.value) return [first];
        // The old candidate order takes the last two from the stable descending sort.
        return [runnerUp.value === cheapest.value ? runnerUp.item.index : cheapest.item.index];
      }
      if (prompt.rule.k === 'redeem') {
        const cash = state.players[playerIndex].cash;
        return preferredRedemption(state, cash, redeemSelections(prompt.items, prompt.rule.cash), RESERVE_CASH);
      }
      return playoutRaise(prompt, state, prompt.rule.need - prompt.rule.cash, random);
    }
    case 'dep': {
      const cash = state.players[playerIndex].cash;
      const deposits = depositCandidates(prompt, state, cash);
      return deposits.length ? preferredDeposit(state, cash, deposits, playoutReserve(random)) : null;
    }
  }
}

export interface Evaluation {
  utility: Record<Persona, number>;
  firstPlace: boolean;
  win: boolean;
  bookWorth: number;
  economicWorth: number;
  depositExpectedInterest: number;
}

export function evaluate(state: GameState, playerIndex: number, startRound: number): Evaluation {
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
  const { forecasts, effectiveRounds } = valueBoard(state);
  const { bookWorth, economicWorth, depositExpectedInterest, liquiditySafety } = forecasts[playerIndex];
  const worthField = state.over ? 'bookWorth' : 'economicWorth';
  const rankWorth = forecasts[playerIndex][worthField];
  let totalWorth = economicWorth, maxOpponentWorth = 0, rankIndex = 0;
  for (const [opponent, forecast] of forecasts.entries()) {
    if (opponent === playerIndex || state.players[opponent].bankruptRound) continue;
    totalWorth += forecast.economicWorth;
    maxOpponentWorth = Math.max(maxOpponentWorth, forecast.economicWorth);
    // ranking() sorts the seat-ordered player array, so tied values keep their seat order.
    if (forecast[worthField] > rankWorth || (forecast[worthField] === rankWorth && opponent < playerIndex)) rankIndex++;
  }
  const firstPlace = rankIndex === 0, isFirst = Number(firstPlace);
  const share = economicWorth / totalWorth;
  const rankScore = (state.players.length - 1 - rankIndex) / Math.max(1, state.players.length - 1);
  const leadScore = 0.5 * (1 + (economicWorth - maxOpponentWorth) / (economicWorth + maxOpponentWorth + 1));
  const endgameWeight = 1 - Math.min(1, effectiveRounds / 60);
  return {
    firstPlace,
    win: state.over && firstPlace,
    bookWorth,
    economicWorth,
    depositExpectedInterest,
    utility: {
      rational: 0.10 + (0.75 - 0.35 * endgameWeight) * share + (0.25 + 0.35 * endgameWeight) * rankScore + 0.25 * endgameWeight * isFirst,
      averse: 0.20 + Math.sqrt(share) + 0.20 * rankScore + 0.10 * liquiditySafety,
      gambler: 0.05 + share * share + 0.40 * isFirst + 0.20 * rankScore,
      shark: 0.10 + 0.65 * leadScore + 0.30 * rankScore + 0.20 * endgameWeight * isFirst,
    },
  };
}
