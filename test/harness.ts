// Shared setup for the rules tests in this directory — a helper, not a test (see AGENTS.md > Testing).
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

// src/worker/game.ts uses constructor parameter properties, which Node's strip-only TypeScript mode rejects:
// the engine and the shared modules are bundled once with esbuild and imported as a data URL.
const dir = path.dirname(fileURLToPath(import.meta.url));
const out = await build({
  stdin: {
    contents: [
      `export { Game, fresh } from '../src/worker/game.ts';`,
      `export * from '../src/worker/news.ts';`,
      `export { compileBoard, resolveMatch, validateMatchConfig } from '../src/shared/match.ts';`,
      `export { investment } from '../src/shared/catalog.ts';`,
      `export * from '../src/shared/data.ts';`,
      `export * from '../src/shared/state.ts';`,
    ].join('\n'),
    resolveDir: dir,
    loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', write: false,
});
const W = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].contents).toString('base64')}`);

export const { Game, fresh, NEWS, LUCK, buildLuckDeck, compileBoard, resolveMatch, validateMatchConfig, investment, TILES, TILE_COUNT, PLAYER_DEFS, MAX_PLAYERS, START_CASH,
  BALANCE, START_PASS_BONUS, START_LAND_BONUS, STOCK_EXCHANGE_DIVIDEND, TAX_FLAT_CITY_RATE, TAX_FLAT_INVESTMENT_RATE, TAX_PERCENTAGE_CASH_RATE,
  TAX_PERCENTAGE_DEPOSIT_RATE, NIGHTCLUB_FEE, FORCED_MORTGAGE_RATE, VOLUNTARY_MORTGAGE_RATE, TRANSPORT_COMPANY_RENTS,
  CHOKEPOINT_TOLLS, OIL_COMPANY_PASS_BONUS, MEDIA_ORGANIZATION_NEWS_BONUS, PRISON_ISLAND_JAIL_BONUS,
  MILITARY_STRIKE_FEE,
  MILITARY_STRIKE_LOOT_RATE,
  MONOPOLY_RENT_BONUS, HONG_KONG_RATES, SINGAPORE_RENT_BONUSES, PYONGYANG_RENT_DISCOUNTS, ZURICH_BONUSES,
  NEW_YORK_BONUSES, RIO_BONUSES, LAS_VEGAS_PER_PIP, JERUSALEM_DISCOUNTS, CASINO_MIN_BET, CASINO_BET_STEP,
  luckyCasinoPayout, stakesCasinoPayout,
  DEPOSIT_STEP, DEPOSIT_MIN_ROUNDS, DEPOSIT_MAX_ROUNDS, depositRate, depositInterest,
  cityRent, maxLevel, tileAt, kindAt,
  apply, lotValue, canMortgage, stats, ranking, canPick, hasMonopoly } = W;

export const sleep = (ms = 0) => new Promise((r) => setTimeout(r, ms));
export const settle = () => sleep(0); // let the engine's promise chain reach its next ask or pause

// A Host that records every event and tracks which question is currently open.
export function host({ dev = true } = {}) {
  const evs = [];
  const h = {
    evs, dev, pending: null,
    emit(ev) {
      evs.push(ev);
      if (ev.t === 'ask') h.pending = ev;
      else if (ev.t === 'close' && h.pending?.id === ev.id) h.pending = null;
    },
    online: () => true,
    bot: () => false,
    anyOnline: () => true,
    save() {},
  };
  return h;
}

export const players = (n) => PLAYER_DEFS.slice(0, n).map((p) => ({ name: p.name, color: p.color }));
// Rigged order rolls: player i draws (i+1, i+1), so the turn order comes out as seat order.
export const orderRig = (n) => Array.from({ length: n }, (_, i) => [i + 1, i + 1]).flat();

// Start a game (a dev room by default: its roll question also takes panel commands); returns once the first question is up.
export async function start(n = 2, { dev = true, settings = { mode: 'endless', rounds: 30 }, rig, match } = {}) {
  const h = host({ dev });
  const g = new Game(h, { ...fresh(players(n), settings), riggedDraws: rig ?? orderRig(n) }, { match });
  g.done = g.run();
  void g.done.catch(() => {});
  await settle();
  return { g, h };
}

// ---- State setup: the same events the dev commands emit, just without a question ----
export const give = (g, tile, owner, level = 0, mortgaged = false) =>
  g.emit({ t: 'own', tile, owned: { owner, level, mortgaged } });
export const seize = (g, tile) => g.emit({ t: 'own', tile, owned: null });
export const setCash = (g, player, cash) => g.emit({ t: 'cash', player, delta: cash - g.S.players[player].cash });
export const putAt = (g, player, tile) => g.emit({ t: 'move', player, to: tile, how: 'jump' });
export const setDep = (g, player, principal, termRounds, placedRound = 1) => g.emit({ t: 'deposit', player, deposit: { principal, termRounds, placedRound } });
export const setFlag = (g, player, flag, active = true) => g.emit({ t: 'flag', player, flag, active });
export const cash = (g, player) => g.S.players[player].cash;
export const cur = (g) => g.S.turnOrder[g.S.turnIndex];

// ---- Prompts ----
export function asked(h, k) {
  const a = h.pending;
  assert(a, 'no question is open');
  if (k !== undefined) assert.equal(a.prompt.k, k, `expected a ${k} question, got ${a.prompt.k}`);
  return a;
}

// Answer whatever is open, whoever it is for.
export async function answer(g, h, v) {
  const a = asked(h);
  g.answer(a.player, a.id, v);
  await settle();
}

// ---- Turn driving: the roll question of a dev room takes panel commands ----
// (a command runs and the roll question is asked again, so `draw`/`goto` chain freely)
export async function cmd(g, h, c) {
  const a = asked(h, 'roll');
  g.answer(a.player, a.id, c);
  await settle();
}
export const draw = (g, h, draws) => cmd(g, h, { c: 'draw', draws }); // rig the next random draws (dice, card picks, coins)
export const goto = (g, h, player, tile) => cmd(g, h, { c: 'goto', player, tile, resolveLanding: true }); // jump to a tile and resolve it — the whole turn

// Rig the dice, then roll for real: the player walks (pass effects apply) and lands.
export async function roll(g, h, dice) {
  await draw(g, h, dice);
  const a = asked(h, 'roll');
  g.answer(a.player, a.id, true);
  await settle();
}

// Burn the asked player's turn with no side effects: a visit to the Jail tile.
export const idle = (g, h) => goto(g, h, h.pending.player, kindAt('jail'));

// ---- Auto-answering ----
// The default answers of a player who declines everything (mirrors the timeout fallback).
export function benign(p) {
  switch (p.k) {
    case 'roll': return true;
    case 'deed': case 'confirm': case 'news': return false;
    case 'deposit': return null;
    case 'pick': {
      if (p.optional) return null;
      if (p.rule.k === 'raise') {
        let need = p.rule.need - p.rule.cash;
        const sel = [];
        for (const x of [...p.items].sort((a, b) => (b.amount ?? 0) - (a.amount ?? 0))) { if (need <= 0) break; sel.push(x.index); need -= x.amount ?? 0; }
        return sel;
      }
      return p.items.slice(0, 1).map((x) => x.index);
    }
    case 'casino': return p.view.stage === 'bet' ? { act: 'roll', bet: p.view.bet, pickedNumber: 6 } : { act: 'cash' };
    default: return false;
  }
}
// Every roll question answers itself with a jump to the Jail tile: deterministic turns with no side effects.
export const idler = (p, to) => (p.k === 'roll' ? { c: 'goto', player: to, tile: kindAt('jail'), resolveLanding: true } : benign(p));

// Auto-answer until pred() holds (or the cap hits, which fails the test).
export async function playUntil(g, h, pred, answerer = benign, limit = 400) {
  for (let k = 0; k < limit && !pred(); k++) {
    const a = h.pending;
    if (a) g.answer(a.player, a.id, answerer(a.prompt, a.player));
    await settle();
  }
  assert(pred(), 'playUntil: condition not reached');
}
