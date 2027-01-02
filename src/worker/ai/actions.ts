import type { BalanceConfig } from '../../shared/balance';
import { legalEconomyActions } from '../../shared/economy';
import { DEFAULT_MATCH, REFERENCE_BOARD_TILES, type MatchRuntime } from '../../shared/match';
import { ranking } from '../../shared/state';
import type { Answer, Ev, GameState, PickItem, Prompt } from '../../shared/types';
import { defaultAnswer, preRollContext, validateAnswer } from '../game';
import { lotYieldPerRound, matchForState, remainingRounds } from './valuation';

export type OpenAsk = Extract<Ev, { t: 'ask' }>;
export type PromptKind = Prompt['k'] | 'deed:buyout' | `pick:${Extract<Prompt, { k: 'pick' }>['rule']['k']}`;
export type Random = () => number;
export type Dice = readonly [number, number];
// Dice weights count ordered pairs and are normalized over the outcome classes for each seed.
export interface Outcome { dice?: Dice; weight: number }

export const reserveCashFor = (balance: BalanceConfig) => Math.round(balance.economy.startCash * 0.15);
export const RESERVE_CASH = reserveCashFor(DEFAULT_MATCH.balance);
export const actionKind = (prompt: Prompt): PromptKind =>
  prompt.k === 'pick' ? `pick:${prompt.rule.k}` : prompt.k === 'deed' && prompt.mode === 'buyout' ? 'deed:buyout' : prompt.k;

const pickAmount = (item: PickItem) => item.amount ?? 0;

function shuffleItems<T>(items: readonly T[], random: Random): T[] {
  const shuffled = [...items];
  for (let index = shuffled.length - 1; index > 0; index--) {
    const otherIndex = Math.floor(random() * (index + 1));
    [shuffled[index], shuffled[otherIndex]] = [shuffled[otherIndex], shuffled[index]];
  }
  return shuffled;
}

function takeWithin(items: PickItem[], budget: number): number[] {
  const selection: number[] = [];
  for (const item of items) {
    if (pickAmount(item) > budget) continue;
    selection.push(item.index);
    budget -= pickAmount(item);
  }
  return selection;
}

function minimalRaise(items: PickItem[], need: number): number[] {
  const selection: PickItem[] = [];
  let raised = 0;
  for (const item of items) {
    if (raised >= need) break;
    selection.push(item);
    raised += pickAmount(item);
  }
  // A later, larger mortgage can make one of the earlier lots redundant.
  for (let index = selection.length - 1; index >= 0; index--) {
    const amount = pickAmount(selection[index]);
    if (raised - amount < need) continue;
    raised -= amount;
    selection.splice(index, 1);
  }
  return selection.map((item) => item.index);
}

function mortgageSacrificeRatio(state: GameState, item: PickItem, match: MatchRuntime): number {
  return lotYieldPerRound(state, item.index, undefined, undefined, match) / Math.max(1, pickAmount(item));
}

export function downgradeValue(state: GameState, tileIndex: number, match: MatchRuntime = matchForState(state)): number {
  const tile = match.board.tiles[tileIndex], owned = state.ownedByTile[tileIndex];
  if (!owned?.level) return 0;
  const incomeLoss = owned.mortgaged ? 0 : lotYieldPerRound(state, tileIndex, undefined, undefined, match) - lotYieldPerRound(state, tileIndex, owned.level - 1, undefined, match);
  const maxRentRounds = Math.max(2, Math.round((20 * match.board.count) / REFERENCE_BOARD_TILES));
  const rentRounds = Math.min(maxRentRounds, Math.max(2, remainingRounds(state, match)));
  return tile.upgradeCost + rentRounds * incomeLoss;
}

export function strikeTargetValue(state: GameState, tileIndex: number, playerIndex: number, lootRate?: number, match: MatchRuntime = matchForState(state)): number {
  const owned = state.ownedByTile[tileIndex];
  if (!owned?.level) return 0;
  const downgrade = downgradeValue(state, tileIndex, match);
  if (owned.owner === playerIndex) return -downgrade;
  lootRate ??= match.balance.investment.militaryStrikeLootRate;
  const loot = lootRate > 0 ? Math.round((owned.earnedCash ?? 0) * lootRate) : 0;
  // Direct loot transfers cash from opponent to striker (double net-worth swing vs pure downgrade).
  return downgrade + 2 * loot;
}

export function orderByDowngradeValue(state: GameState, items: PickItem[], match: MatchRuntime = matchForState(state)) {
  return items.map((item) => ({ item, value: downgradeValue(state, item.index, match) })).sort((left, right) => right.value - left.value);
}

function orderByMortgageSacrifice(state: GameState, items: PickItem[], match: MatchRuntime): PickItem[] {
  return items.map((item) => ({ item, ratio: mortgageSacrificeRatio(state, item, match) }))
    .sort((left, right) => left.ratio - right.ratio).map(({ item }) => item);
}

export function redeemSelections(state: GameState, items: PickItem[], cash: number, match: MatchRuntime = matchForState(state)): number[][] {
  const sorted = items.filter((item) => pickAmount(item) <= cash).sort((left, right) => pickAmount(left) - pickAmount(right));
  const byYieldPerDollar = orderByMortgageSacrifice(state, sorted, match).reverse();
  return [
    sorted.slice(0, 1).map((item) => item.index),
    sorted.slice(-1).map((item) => item.index),
    takeWithin(sorted, cash),
    takeWithin([...sorted].reverse(), cash),
    takeWithin(sorted, cash - reserveCashFor(match.balance)),
    takeWithin(byYieldPerDollar, cash),
    takeWithin(byYieldPerDollar, cash - reserveCashFor(match.balance)),
  ];
}

const descendingAmount = (left: PickItem, right: PickItem) => pickAmount(right) - pickAmount(left);

export function playoutRaise(prompt: Extract<Prompt, { k: 'pick' }>, state: GameState, need: number, match: MatchRuntime = matchForState(state)): number[] {
  return minimalRaise(orderByMortgageSacrifice(state, prompt.items, match), need);
}

function pickCandidates(
  prompt: Extract<Prompt, { k: 'pick' }>, state: GameState, playerIndex: number, random: Random,
  match: MatchRuntime,
): Answer[] {
  const { items, rule } = prompt;
  switch (rule.k) {
    case 'one': {
      if (prompt.of === 'player') return items.slice(0, 4).map((item) => [item.index]);
      const sorted = orderByDowngradeValue(state, items, match).map(({ item }) => item);
      if (!prompt.optional) return [...sorted.slice(-2), ...sorted.slice(0, 1)].map((item) => [item.index]);
      const isOpponent = (item: PickItem) => state.ownedByTile[item.index]?.owner !== playerIndex;
      const opponentItems = sorted.filter(isOpponent);
      const leader = ranking(state, match).find((row) => row.player !== playerIndex)?.player;
      const leaderTop = leader === undefined ? undefined : opponentItems.find((item) => state.ownedByTile[item.index]?.owner === leader);
      const self = sorted.findLast((item) => !isOpponent(item));
      return [...opponentItems.slice(0, 3), ...(leaderTop ? [leaderTop] : []), ...(self ? [self] : [])].map((item) => [item.index]);
    }
    case 'upTo': {
      const lootRate = prompt.context.reason === 'militaryStrike' ? prompt.context.lootRate : match.balance.investment.militaryStrikeLootRate;
      const isOpponent = (item: PickItem) => state.ownedByTile[item.index]?.owner !== playerIndex;
      const opponentItems = items.filter(isOpponent);
      if (!opponentItems.length) return [];
      const byTotal = [...opponentItems].sort((left, right) =>
        strikeTargetValue(state, right.index, playerIndex, lootRate, match) - strikeTargetValue(state, left.index, playerIndex, lootRate, match));
      const byLoot = [...opponentItems].sort((left, right) => (right.amount ?? 0) - (left.amount ?? 0));
      const byDowngrade = orderByDowngradeValue(state, opponentItems, match).map(({ item }) => item);
      const leader = ranking(state, match).find((row) => row.player !== playerIndex)?.player;
      const leaderFirst = leader === undefined ? byTotal : [
        ...byTotal.filter((item) => state.ownedByTile[item.index]?.owner === leader),
        ...byTotal.filter((item) => state.ownedByTile[item.index]?.owner !== leader),
      ];
      const max = Math.min(rule.max, opponentItems.length);
      if (max === 1) {
        const leaderTop = leader === undefined ? undefined : byTotal.find((item) => state.ownedByTile[item.index]?.owner === leader);
        return [...byTotal.slice(0, 3), byLoot[0], byDowngrade[0], ...(leaderTop ? [leaderTop] : [])].map((item) => [item.index]);
      }
      return [
        byTotal.slice(0, max),
        leaderFirst.slice(0, max),
        byLoot.slice(0, max),
        byDowngrade.slice(0, max),
        byTotal.slice(0, 1),
      ].map((selection) => selection.map((item) => item.index));
    }
    case 'any': {
      const sorted = [...items].sort((left, right) => pickAmount(left) - pickAmount(right));
      const byLowestYield = orderByMortgageSacrifice(state, items, match);
      return [
        sorted.slice(0, 1), sorted.slice(-1), sorted.slice(0, 3),
        byLowestYield.slice(0, 1), byLowestYield.slice(0, 2), byLowestYield.slice(0, 3),
      ].map((selection) => selection.map((item) => item.index));
    }
    case 'redeem': return redeemSelections(state, items, rule.cash, match);
    case 'raise': {
      const need = rule.need - rule.cash;
      const sorted = [...items].sort(descendingAmount);
      const byLowestYield = orderByMortgageSacrifice(state, items, match);
      return [byLowestYield, sorted, [...sorted].reverse(), shuffleItems(items, random)].map((order) => minimalRaise(order, need));
    }
  }
}

export function depositCandidates(prompt: Extract<Prompt, { k: 'deposit' }>, state: GameState, cash: number, match: MatchRuntime = matchForState(state)) {
  const maxTerm = Math.min(match.balance.deposit.maxRounds, match.victory.maxRounds() - state.round);
  if (maxTerm < match.balance.deposit.minRounds) return [];
  const maxUnits = Math.floor(prompt.maxPrincipal / match.balance.deposit.step);
  const reservedUnits = Math.floor((cash - reserveCashFor(match.balance)) / match.balance.deposit.step);
  const middleTerm = Math.floor((match.balance.deposit.minRounds + match.balance.deposit.maxRounds) / 2);
  return [
    [1, match.balance.deposit.minRounds], [Math.ceil(maxUnits / 2), Math.min(middleTerm, maxTerm)],
    [Math.max(1, reservedUnits), match.balance.deposit.minRounds], [Math.max(1, reservedUnits), maxTerm], [maxUnits, maxTerm],
  ].map(([units, termRounds]) => ({ principal: units * match.balance.deposit.step, termRounds }));
}

function candidates(ask: OpenAsk, state: GameState, random: Random, match: MatchRuntime): Answer[] {
  const { prompt, player: playerIndex } = ask;
  switch (prompt.k) {
    case 'roll': return [];
    case 'deed': case 'confirm': case 'news': return [true];
    case 'pick': return pickCandidates(prompt, state, playerIndex, random, match);
    case 'deposit': return depositCandidates(prompt, state, state.players[playerIndex].cash, match);
    case 'casino': {
      const { variant, maxBet } = prompt.view;
      const minimumBet = match.balance.casino.minBet[variant];
      const modestBet = Math.min(maxBet, match.balance.casino.defaultBet), oneThirdBet = Math.floor(maxBet / (3 * match.balance.casino.betStep)) * match.balance.casino.betStep;
      const intermediateBet = Math.max(modestBet, Math.round(Math.sqrt(modestBet * oneThirdBet) / match.balance.casino.betStep) * match.balance.casino.betStep);
      // Keep the symmetric Lucky number fixed across stakes so comparisons share the same hits.
      return [minimumBet, modestBet, intermediateBet, oneThirdBet, maxBet]
        .map((bet) => ({ act: 'roll', bet, ...(variant === 'lucky' ? { pickedNumber: 6 } : {}) }));
    }
  }
}

export function legalActions(ask: OpenAsk, state: GameState, random: Random, match: MatchRuntime = matchForState(state)): Answer[] {
  const { prompt } = ask;
  const fallback = validateAnswer(prompt, defaultAnswer(prompt), match.balance);
  if (fallback === undefined) throw new Error(`invalid-fallback:${actionKind(prompt)}:${ask.id}`);
  if (prompt.k === 'roll') {
    if (!state.economy || (prompt.economyActionsUsed ?? 0) >= state.economy.config.maxTurnActions) return [fallback];
    return [fallback, ...legalEconomyActions(state.economy, preRollContext(state, ask.player))];
  }
  const key = (answer: Answer) => JSON.stringify(Array.isArray(answer) ? [...answer].sort((left, right) => left - right) : answer);
  const byChoice = new Map([[key(fallback), fallback]]);
  for (const candidate of candidates(ask, state, random, match)) {
    const answer = validateAnswer(prompt, candidate, match.balance);
    if (answer === undefined) continue;
    const choice = key(answer);
    if (!byChoice.has(choice)) byChoice.set(choice, answer);
  }
  return [...byChoice.values()];
}

export function immediateOutcomes({ prompt }: OpenAsk, answer: Answer): Outcome[] {
  if (prompt.k !== 'casino' || !answer || typeof answer !== 'object' || !('act' in answer) || answer.act !== 'roll') {
    return [{ weight: 1 }];
  }
  const { variant, stage, rolls } = prompt.view;
  if (variant === 'lucky') {
    const pickedNumber = answer.pickedNumber ?? 6;
    const miss = pickedNumber === 1 ? 2 : 1;
    return [
      { dice: [miss, pickedNumber <= 2 ? 3 : 2], weight: 25 },
      { dice: [pickedNumber, miss], weight: 10 },
      { dice: [pickedNumber, pickedNumber], weight: 1 },
    ];
  }

  const previous = stage === 'again' ? rolls.at(-1) : undefined;
  const outcomesByResult = new Map<number | 'jail', Outcome>();
  for (let dieA = 1; dieA <= 6; dieA++) {
    for (let dieB = 1; dieB <= 6; dieB++) {
      const sum = dieA + dieB;
      const jailed = previous && sum > 7
        && ((dieA === previous[0] && dieB === previous[1]) || (dieA === previous[1] && dieB === previous[0]));
      const key = jailed ? 'jail' : sum;
      const outcome = outcomesByResult.get(key);
      if (outcome) outcome.weight++;
      else outcomesByResult.set(key, { dice: [dieA, dieB], weight: 1 });
    }
  }
  return [...outcomesByResult.values()];
}
