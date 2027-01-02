import type { Tile } from './catalog.ts';
import { applyEconomyEvent, quoteEconomy } from './economy/index.ts';
import { DEFAULT_MATCH, roundLimit, type MatchRuntime } from './match.ts';
import { lotValue, statsFor } from './valuation.ts';
export { lotValue } from './valuation.ts';
import type { Cmd, Ev, GameState, Owned, PickRule, RankRow } from './types.ts';

const LOG_MAX = 80;

// The reducer: the server runs every event through it to keep the real state, each client runs the same events (as it plays them) to mirror it.
export function apply(s: GameState, e: Ev) {
  switch (e.t) {
    case 'order': s.turnOrder = e.order; break;
    case 'turn': s.turnIndex = e.turnIndex; s.round = e.round; s.step = null; break;
    case 'step': s.step = e.step; break;
    case 'move': s.players[e.player].tile = e.to; break;
    case 'economy': if (s.economy) applyEconomyEvent(s.economy, e.ev); break;
    case 'cash': s.players[e.player].cash += e.delta; break;
    case 'deposit': s.players[e.player].deposit = e.deposit; break;
    case 'own': if (e.owned) s.ownedByTile[e.tile] = e.owned; else delete s.ownedByTile[e.tile]; break;
    case 'earn': { const o = s.ownedByTile[e.tile]; if (o) s.ownedByTile[e.tile] = { ...o, earnedCash: (o.earnedCash ?? 0) + e.amount }; break; } // a copy: `o` may still sit in the `own` event that put it here
    case 'flag': s.players[e.player][e.flag] = e.active; break;
    case 'bankrupt': { const p = s.players[e.player]; p.bankruptRound = s.round; p.cash = 0; s.bankruptOrder.push(e.player); break; }
    case 'log': s.log.unshift({ id: (s.log[0]?.id ?? 0) + 1, round: s.round, entry: e.entry }); if (s.log.length > LOG_MAX) s.log.length = LOG_MAX; break; // trimming drops the oldest, so the head always holds the highest id
    case 'over': s.over = true; break;
  }
}

export const canMortgage = (t: Tile) => t.type === 'city' || t.type === 'special-city';
export function mortgagedBuyoutPrice(tile: Tile, owned: Owned, match: MatchRuntime = DEFAULT_MATCH) {
  const rate = match.balance.economy.mortgagedBuyoutRate;
  return rate > 0 ? Math.round(lotValue(tile, owned) * rate) : 0;
}

export function stats(state: GameState, player: number, match: MatchRuntime = DEFAULT_MATCH) {
  return statsFor(state, player, match.board);
}

export function ranking(state: GameState, match: MatchRuntime = DEFAULT_MATCH): RankRow[] {
  return match.victory.rank(state, match);
}

// Legacy callers pass only the state, including for endless games and custom round limits.
export const maxRounds = (state: GameState, match?: MatchRuntime) => match ? match.victory.maxRounds() : roundLimit(state.settings);

export function canPick(rule: PickRule, count: number, sum: number): boolean {
  return rule.k === 'one' ? count === 1 : rule.k === 'upTo' ? count > 0 && count <= rule.max : rule.k === 'any' ? count > 0 : rule.k === 'redeem' ? count > 0 && sum <= rule.cash : rule.cash + sum >= rule.need;
}

export function hasMonopoly(S: GameState, tile: Tile, match: MatchRuntime = DEFAULT_MATCH): boolean {
  const o = S.ownedByTile[tile.i];
  if (!o) return false;
  const cities = match.board.citiesInRegion(tile.region);
  if (!cities.length) return false;
  for (const index of cities) {
    const city = S.ownedByTile[index];
    if (city?.owner !== o.owner || city.mortgaged) return false;
  }
  return true;
}

function specialCityRate(state: GameState, tileIndex: number, player: number, rates: readonly number[]): number {
  if (tileIndex < 0) return 0;
  const owned = state.ownedByTile[tileIndex];
  return owned?.owner === player && !owned.mortgaged ? rates[owned.level] : 0;
}

export function jerusalemDiscount(state: GameState, player: number, match: MatchRuntime = DEFAULT_MATCH): number {
  return specialCityRate(state, match.board.tileAt('jerusalem'), player, match.balance.specialCity.jerusalemDiscounts);
}

export function propertyBuyPrice(state: GameState, tile: Tile, player: number, match: MatchRuntime = DEFAULT_MATCH): number {
  const discounted = tile.price * (1 - jerusalemDiscount(state, player, match));
  if (!state.economy || tile.type === 'investment') return Math.round(discounted);
  return Math.round(discounted * quoteEconomy(state.economy, { player, tile: tile.i, region: tile.region }).cityBuildCostMultiplier);
}

export function propertyBuyoutPrice(state: GameState, tile: Tile, owned: Owned, player: number, match: MatchRuntime = DEFAULT_MATCH): number {
  const base = mortgagedBuyoutPrice(tile, owned, match);
  return base > 0 ? Math.round(base * (1 - jerusalemDiscount(state, player, match))) : 0;
}

export function propertyRedeemPrice(state: GameState, tile: Tile, owned: Owned, player: number, match: MatchRuntime = DEFAULT_MATCH): number {
  return Math.round(lotValue(tile, owned) * (1 - jerusalemDiscount(state, player, match)));
}

export function cityRentQuote(state: GameState, tile: Tile, payer: number, match: MatchRuntime = DEFAULT_MATCH) {
  const owned = state.ownedByTile[tile.i];
  if (tile.type !== 'city' || !owned || owned.owner === payer) return null;

  const { board, balance } = match;
  const boost = specialCityRate(state, board.tileAt('singapore'), owned.owner, balance.specialCity.singaporeRentBonuses);
  const discount = specialCityRate(state, board.tileAt('pyongyang'), payer, balance.specialCity.pyongyangRentDiscounts);
  let base = board.cityRent(tile)[owned.level];
  if (state.economy) base *= quoteEconomy(state.economy, { player: payer, tile: tile.i, region: tile.region }).cityRentMultiplier;
  const monopolyBoost = hasMonopoly(state, tile, match) ? balance.city.monopolyRentBonus : 0;
  const increasedRent = base * (1 + (monopolyBoost + boost));
  const fullRent = Math.round(increasedRent * (1 - discount));
  return {
    fullRent,
    singaporeBonus: fullRent - Math.round(base * (1 + monopolyBoost) * (1 - discount)),
    pyongyangSavings: Math.max(0, Math.round(increasedRent) - fullRent),
  };
}

// A command of the dev panel, if it fits this game (who it names is in, its numbers are whole): a clean copy, so nothing else of what a client sent is kept.
// The panel asks it of its own buttons too: one that gets nothing back is grey.
export function command(S: GameState, v: unknown, match: MatchRuntime = DEFAULT_MATCH): Cmd | undefined {
  const r = v as { c?: unknown; player?: unknown; draws?: unknown; tile?: unknown; resolveLanding?: unknown; cash?: unknown; owned?: { owner?: unknown; level?: unknown; mortgaged?: unknown } | null } | null;
  if (!r || typeof r !== 'object') return undefined;
  const int = (x: unknown, lo: number, hi = Infinity): x is number => Number.isInteger(x) && (x as number) >= lo && (x as number) <= hi;
  const who = (x: unknown): x is number => int(x, 0, S.players.length - 1) && !S.players[x].bankruptRound;
  switch (r.c) {
    case 'draw': return Array.isArray(r.draws) && r.draws.length <= 20 && r.draws.every((x) => int(x, 1)) ? { c: 'draw', draws: r.draws } : undefined;
    case 'cash': return who(r.player) && int(r.cash, 0) ? { c: 'cash', player: r.player, cash: r.cash } : undefined;
    case 'goto': return who(r.player) && int(r.tile, 0, match.board.count - 1) ? { c: 'goto', player: r.player, tile: r.tile, resolveLanding: !!r.resolveLanding } : undefined;
    case 'own': {
      if (!int(r.tile, 0, match.board.count - 1) || match.board.tiles[r.tile].type === 'public') return undefined;
      const o = r.owned;
      if (!o) return { c: 'own', tile: r.tile, owned: null };
      return who(o.owner) && int(o.level, 0) ? { c: 'own', tile: r.tile, owned: { owner: o.owner, level: Math.min(o.level, match.board.maxLevel(match.board.tiles[r.tile])), mortgaged: !!o.mortgaged } } : undefined;
    }
  }
}
