import { DEPOSIT_MAX_ROUNDS, DEPOSIT_MIN_ROUNDS, DEPOSIT_STEP, TILES, cityRent } from '../src/shared/data.ts';
import { hasMonopoly, maxRounds, ranking } from '../src/shared/state.ts';
import type { Answer, GameState, PickItem, Prompt } from '../src/shared/types.ts';
import { engineFallback, validateAnswer } from './engine.ts';
import { shuffle, type Random } from './rng.ts';
import type { OpenAsk, PromptKind } from './types.ts';

export const RESERVE_CASH = 3_000;
export const actionKind = (prompt: Prompt): PromptKind => prompt.k === 'pick' ? `pick:${prompt.rule.k}` : prompt.k;

const pickAmount = (item: PickItem) => item.amount ?? 0;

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

function workingRegularCityRentSum(state: GameState, predicate: (owner: number) => boolean): number {
  let total = 0;
  for (const [key, owned] of Object.entries(state.ownedByTile)) {
    if (owned.mortgaged || !predicate(owned.owner)) continue;
    const tile = TILES[Number(key)];
    if (tile.type === 'city') total += cityRent(tile)[owned.level];
  }
  return total;
}

function specialIncomeScale(state: GameState, tileIndex: number, level: number, ownerIndex: number): number {
  const tile = TILES[tileIndex];
  const alive = state.players.filter((player) => !player.bankruptRound);
  const aliveCount = Math.max(2, alive.length);
  const opponents = aliveCount - 1;
  switch (tile.name) {
    case 'Hong Kong': {
      const opponentCash = state.players.reduce((sum, player, index) =>
        index === ownerIndex || player.bankruptRound ? sum : sum + Math.max(3_000, player.cash), 0);
      return [0.05, 0.10, 0.15][level] * 0.75 * opponentCash;
    }
    case 'Zurich': return [100, 200, 300][level] * aliveCount * 3;
    case 'Rio': return [200, 500, 1000][level] * aliveCount * 2;
    case 'New York': return [200, 300, 500][level] * aliveCount * 0.8;
    case 'Las Vegas': return [300, 500, 700][level] * 7;
    case 'Jerusalem': return [100, 200, 300][level] * 7;
    case 'Singapore': return [0.10, 0.15, 0.20][level] * workingRegularCityRentSum(state, (owner) => owner === ownerIndex);
    case 'Pyongyang': return [0.10, 0.15, 0.20][level] * workingRegularCityRentSum(state, (owner) => owner !== ownerIndex) / opponents;
    default: return 0;
  }
}

function mortgageSacrificeRatio(state: GameState, item: PickItem): number {
  const tile = TILES[item.index], owned = state.ownedByTile[item.index];
  if (!owned) return 0;
  const keepValue = tile.type === 'city'
    ? cityRent(tile)[owned.level] * (hasMonopoly(state, tile) ? 2 : 1)
    : specialIncomeScale(state, item.index, owned.level, owned.owner);
  return keepValue / Math.max(1, pickAmount(item));
}

export function downgradeValue(state: GameState, tileIndex: number): number {
  const tile = TILES[tileIndex], owned = state.ownedByTile[tileIndex];
  if (!owned?.level) return 0;
  let incomeLoss = 0;
  if (!owned.mortgaged) {
    if (tile.type === 'city') {
      const rent = cityRent(tile);
      incomeLoss = (rent[owned.level] - rent[owned.level - 1]) * (hasMonopoly(state, tile) ? 1.5 : 1);
    } else if (tile.type === 'special') {
      incomeLoss = specialIncomeScale(state, tileIndex, owned.level, owned.owner)
        - specialIncomeScale(state, tileIndex, owned.level - 1, owned.owner);
    }
  }
  return tile.upgradeCost + 2 * incomeLoss;
}

export function orderByDowngradeValue(state: GameState, items: PickItem[]) {
  return items.map((item) => ({ item, value: downgradeValue(state, item.index) })).sort((left, right) => right.value - left.value);
}

function orderByMortgageSacrifice(state: GameState, items: PickItem[]): PickItem[] {
  return items.map((item) => ({ item, ratio: mortgageSacrificeRatio(state, item) }))
    .sort((left, right) => left.ratio - right.ratio).map(({ item }) => item);
}

export function redeemSelections(items: PickItem[], cash: number): number[][] {
  const sorted = items.filter((item) => pickAmount(item) <= cash).sort((left, right) => pickAmount(left) - pickAmount(right));
  return [
    sorted.slice(0, 1).map((item) => item.index),
    sorted.slice(-1).map((item) => item.index),
    takeWithin(sorted, cash),
    takeWithin([...sorted].reverse(), cash),
    takeWithin(sorted, cash - RESERVE_CASH),
  ];
}

const descendingAmount = (left: PickItem, right: PickItem) => pickAmount(right) - pickAmount(left);

export function playoutRaise(prompt: Extract<Prompt, { k: 'pick' }>, state: GameState, need: number, random: Random): Answer {
  const { items } = prompt;
  const fallback = engineFallback(prompt) as number[];
  const differs = (order: PickItem[]) => {
    const selection = minimalRaise(order, need);
    return selection.length !== fallback.length || selection.some((tile) => !fallback.includes(tile));
  };
  // The largest-first candidate is the fallback. The shuffle must run even if another candidate differs.
  if (differs(shuffle(items, random)) || differs(orderByMortgageSacrifice(state, items)) || differs([...items].sort(descendingAmount).reverse())) random();
  return fallback;
}

function pickCandidates(
  prompt: Extract<Prompt, { k: 'pick' }>, state: GameState, playerIndex: number, random: Random,
): Answer[] {
  const { items, rule } = prompt;
  switch (rule.k) {
    case 'one': {
      if (prompt.of === 'player') return items.slice(0, 4).map((item) => [item.index]);
      const sorted = orderByDowngradeValue(state, items).map(({ item }) => item);
      if (!prompt.skip) return [...sorted.slice(-2), ...sorted.slice(0, 1)].map((item) => [item.index]);
      const isOpponent = (item: PickItem) => state.ownedByTile[item.index]?.owner !== playerIndex;
      const opponentItems = sorted.filter(isOpponent);
      const leader = ranking(state).find((row) => row.player !== playerIndex)?.player;
      const leaderTop = leader === undefined ? undefined : opponentItems.find((item) => state.ownedByTile[item.index]?.owner === leader);
      const self = sorted.findLast((item) => !isOpponent(item));
      return [...opponentItems.slice(0, 3), ...(leaderTop ? [leaderTop] : []), ...(self ? [self] : [])].map((item) => [item.index]);
    }
    case 'any': {
      const sorted = [...items].sort((left, right) => pickAmount(left) - pickAmount(right));
      const byLowestYield = orderByMortgageSacrifice(state, items);
      return [sorted.slice(0, 1), sorted.slice(-1), sorted.slice(0, 3), byLowestYield.slice(0, 1)]
        .map((selection) => selection.map((item) => item.index));
    }
    case 'redeem': return redeemSelections(items, rule.cash);
    case 'raise': {
      const need = rule.need - rule.cash;
      const sorted = [...items].sort(descendingAmount);
      const byLowestYield = orderByMortgageSacrifice(state, items);
      return [byLowestYield, sorted, [...sorted].reverse(), shuffle(items, random)].map((order) => minimalRaise(order, need));
    }
  }
}

export function depositCandidates(prompt: Extract<Prompt, { k: 'dep' }>, state: GameState, cash: number) {
  const maxTerm = Math.min(DEPOSIT_MAX_ROUNDS, maxRounds(state) - state.round);
  if (maxTerm < DEPOSIT_MIN_ROUNDS) return [];
  const maxUnits = Math.floor(prompt.maxPrincipal / DEPOSIT_STEP);
  const reservedUnits = Math.floor((cash - RESERVE_CASH) / DEPOSIT_STEP);
  const middleTerm = Math.floor((DEPOSIT_MIN_ROUNDS + DEPOSIT_MAX_ROUNDS) / 2);
  return [
    [1, DEPOSIT_MIN_ROUNDS], [Math.ceil(maxUnits / 2), Math.min(middleTerm, maxTerm)],
    [Math.max(1, reservedUnits), DEPOSIT_MIN_ROUNDS], [Math.max(1, reservedUnits), maxTerm], [maxUnits, maxTerm],
  ].map(([units, termRounds]) => ({ principal: units * DEPOSIT_STEP, termRounds }));
}

function candidates(ask: OpenAsk, state: GameState, random: Random): Answer[] {
  const { prompt, player: playerIndex } = ask;
  switch (prompt.k) {
    case 'roll': return [];
    case 'deed': case 'confirm': case 'news': return [true];
    case 'pick': return pickCandidates(prompt, state, playerIndex, random);
    case 'dep': return depositCandidates(prompt, state, state.players[playerIndex].cash);
    case 'casino': {
      const { variant, maxBet } = prompt.view;
      const minimumBet = variant === 'lucky' ? 100 : 200;
      // Keep the symmetric Lucky number fixed across stakes so comparisons share the same hits.
      return [minimumBet, Math.min(maxBet, 500), Math.floor(maxBet / 300) * 100, maxBet]
        .map((bet) => ({ act: 'roll', bet, ...(variant === 'lucky' ? { pickedNumber: 6 } : {}) }));
    }
  }
}

export function legalActions(ask: OpenAsk, state: GameState, random: Random): Answer[] {
  const { prompt } = ask;
  const fallback = validateAnswer(prompt, engineFallback(prompt));
  if (fallback === undefined) throw new Error(`Engine fallback is invalid for ${actionKind(prompt)} (ask ${ask.id})`);
  if (prompt.k === 'roll') return [fallback];
  const key = (answer: Answer) => JSON.stringify(Array.isArray(answer) ? [...answer].sort((left, right) => left - right) : answer);
  const byChoice = new Map([[key(fallback), fallback]]);
  for (const candidate of candidates(ask, state, random)) {
    const answer = validateAnswer(prompt, candidate);
    if (answer === undefined) continue;
    const choice = key(answer);
    if (!byChoice.has(choice)) byChoice.set(choice, answer);
  }
  return [...byChoice.values()];
}
