import { START_CASH, TILES, depositInterest } from '../src/shared/data.ts';
import { lotValue } from '../src/shared/state.ts';
import type { Answer, GameState } from '../src/shared/types.ts';
import { RESERVE_CASH, downgradeValue } from './actions.ts';
import type { Random } from './rng.ts';
import type { Baseline, OpenAsk, Persona } from './types.ts';

function preferredAction(ask: OpenAsk, state: GameState, actions: Answer[], reserveCash: number): Answer {
  const { prompt, player: playerIndex } = ask;
  const cash = state.players[playerIndex].cash;
  switch (prompt.k) {
    case 'roll': return true;
    case 'deed': return prompt.price === 0 || cash - prompt.price >= reserveCash;
    case 'confirm': return reserveCash > 0 && cash >= reserveCash + 700;
    case 'news': return reserveCash > 0 && (prompt.card.amount ?? 0) < 0;
    case 'dep': {
      let best: Extract<Answer, { principal: number }> | null = null;
      if (reserveCash > 0) for (const answer of actions) {
        if (answer && typeof answer === 'object' && 'principal' in answer && cash - answer.principal >= reserveCash
          && (!best || depositInterest(answer.principal, answer.termRounds) > depositInterest(best.principal, best.termRounds))) best = answer;
      }
      return best;
    }
    case 'casino': {
      if (prompt.view.stage === 'again') return actions[0];
      return actions.find((answer) => answer && typeof answer === 'object' && 'bet' in answer
        && answer.bet === (prompt.view.variant === 'lucky' ? 100 : 200)) ?? actions[0];
    }
    case 'pick': {
      if (prompt.rule.k === 'redeem') {
        let best = actions[0], bestCount = 0, bestCost = Infinity;
        for (const answer of actions) {
          if (!Array.isArray(answer) || answer.length < bestCount) continue;
          const cost = answer.reduce((total, tileIndex) => total + lotValue(TILES[tileIndex], state.ownedByTile[tileIndex]), 0);
          if (cash - cost < reserveCash || (answer.length === bestCount && cost >= bestCost)) continue;
          best = answer;
          bestCount = answer.length;
          bestCost = cost;
        }
        return best;
      }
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

export function playoutAction(ask: OpenAsk, state: GameState, actions: Answer[], random: Random): Answer {
  if (actions.length === 1) return actions[0];
  const reserveCash = 1_000 + Math.floor(random() * 2_001);
  // Keep some variety in optional decisions while preserving competitive property demand.
  if (ask.prompt.k === 'deed' && ask.prompt.price > 0 && random() < 0.08) return false;
  if (ask.prompt.k === 'casino' && random() < 0.15) return actions[Math.floor(random() * actions.length)];
  return preferredAction(ask, state, actions, reserveCash);
}

export interface Evaluation {
  utility: Record<Persona, number>;
  firstPlace: boolean;
  win: boolean;
}

export function evaluate(state: GameState, playerIndex: number, startRound: number): Evaluation {
  const actual = state.players.map((player) => player.bankruptRound ? 0 : player.cash + (player.deposit?.principal ?? 0));
  const adjusted = [...actual];
  for (const [index, owned] of Object.entries(state.ownedByTile)) {
    if (owned.mortgaged || state.players[owned.owner].bankruptRound) continue;
    const tile = TILES[Number(index)], value = lotValue(tile, owned);
    actual[owned.owner] += value;
    adjusted[owned.owner] += Math.max(value, tile.price + owned.level * tile.upgradeCost);
  }
  for (const [index, player] of state.players.entries()) {
    if (!player.deposit || player.bankruptRound) continue;
    const { principal, termRounds, placedRound } = player.deposit;
    const elapsedRounds = Math.min(termRounds, Math.max(0, state.round - placedRound));
    adjusted[index] += depositInterest(principal, termRounds) * elapsedRounds / termRounds;
  }
  const player = state.players[playerIndex];
  if (player.bankruptRound) {
    const failure = 1 / (1 + Math.max(0, player.bankruptRound - startRound));
    return { utility: { rational: -1 - failure, averse: -3 - failure, gambler: -1 - failure, shark: -3 - failure }, firstPlace: false, win: false };
  }
  const worth = Math.max(0, adjusted[playerIndex]);
  const share = worth / Math.max(1, adjusted.reduce((sum, value) => sum + Math.max(0, value), 0));
  const maxOpponentWorth = Math.max(0, ...adjusted.filter((_, index) => index !== playerIndex));
  const firstPlace = actual.every((value, index) => index === playerIndex || !!state.players[index].bankruptRound
    || actual[playerIndex] > value || (actual[playerIndex] === value && playerIndex < index));
  const win = state.over && firstPlace;
  const terminal = state.over ? (win ? 1 : -0.25) : 0;
  return {
    firstPlace,
    win,
    utility: {
      rational: share + 0.15 + terminal,
      averse: Math.log1p(worth / START_CASH) + 0.05 * Math.min(1, player.cash / RESERVE_CASH) + terminal * 0.5,
      gambler: (worth / START_CASH) ** 1.6 + (firstPlace ? 0.25 : 0) + Math.max(0, terminal),
      shark: (worth - 0.6 * maxOpponentWorth) / START_CASH + 0.5 + terminal,
    },
  };
}
