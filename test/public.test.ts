// Public tile effects on landing (only START also pays on the way past).
//   START      — collect the pass bonus when passing and the land bonus when stopping here.
//   Jail       — jailed players are sent here and skip their next turn; stopping is just a visit.
//   Go To Jail — sends you to jail.
//   Exchange   — collect a dividend per investment owned.
//   Tax Bureau — the first charges per property and investment owned;
//                the second takes a share of cash and of any fixed deposit, rounded to $10.
//   Casino     — lucky: pick a number; one die on it pays the single-hit return and both pay the jackpot.
//                Two jackpots jail you. Stakes pays a share of the bet after fees based on the dice total;
//                the same pair twice above 7 jails you.
//   Nightclub  — pay a fee and stay here one turn.
//   Bank       — mortgage properties at the voluntary rate; fixed deposits are in set increments.
//                Interest is principal × term × rate for that term, paid at turn start when the term
//                ends; a forced early withdrawal pays the principal only.
//   News       — trigger a random news event.
//   Area 51    — teleport to a random other tile and resolve its effect; nothing on the way is passed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BALANCE, CASINO_MIN_BET, DEPOSIT_MAX_ROUNDS, DEPOSIT_MIN_ROUNDS, DEPOSIT_STEP, STOCK_EXCHANGE_DIVIDEND, NIGHTCLUB_FEE,
  START_CASH, START_LAND_BONUS, START_PASS_BONUS, TAX_FLAT_CITY_RATE, TAX_FLAT_INVESTMENT_RATE, TAX_PERCENTAGE_CASH_RATE, TAX_PERCENTAGE_DEPOSIT_RATE, TILES, TILE_COUNT,
  VOLUNTARY_MORTGAGE_RATE, answer, asked, cash, draw, give, goto, idle, idler, kindAt, playUntil, putAt, roll, seize, setCash,
  setDep, start, tileAt,
} from './harness.ts';

const START = kindAt('start'), JAIL = kindAt('jail'), GOJAIL = kindAt('go-to-jail'), BANK = kindAt('bank'),
  CLUB = kindAt('nightclub'), AREA51 = kindAt('area-51'), EXCH = kindAt('stock-exchange'), NEWS_T = kindAt('news-agency');
const FLAT_TAX = TILES.findIndex((t) => t.kind === 'tax-bureau' && t.taxVariant === 'flat');
const PERCENTAGE_TAX = TILES.findIndex((t) => t.kind === 'tax-bureau' && t.taxVariant === 'percentage');
const LUCKY = TILES.findIndex((t) => t.kind === 'casino' && t.casinoVariant === 'lucky');
const STAKES = TILES.findIndex((t) => t.kind === 'casino' && t.casinoVariant === 'stakes');
const WEL = tileAt('wellington'), CAN = tileAt('canberra'), SYD = tileAt('sydney'), CR = tileAt('china-railway'), BBC = tileAt('bbc');

test('START pays its pass bonus on pass and its land bonus on stop', async () => {
  const { g, h } = await start(2);
  const [A] = g.S.turnOrder;
  putAt(g, A, TILE_COUNT - 2); // New Delhi — two steps before START
  await roll(g, h, [1, 2]); // passes START, lands on Wellington
  assert.equal(cash(g, A), START_CASH + START_PASS_BONUS);
  await answer(g, h, false); // Wellington deed

  await idle(g, h);
  await goto(g, h, A, START); // stopping collects the land bonus
  assert.equal(cash(g, A), START_CASH + START_PASS_BONUS + START_LAND_BONUS);
});

test('Jail: stopping is just a visit; Go To Jail jails you and costs the next turn', async () => {
  const { g, h } = await start(2);
  const [A, B] = g.S.turnOrder;
  await goto(g, h, A, JAIL);
  assert.equal(g.S.players[A].jail, false, 'just visiting');
  assert.equal(cash(g, A), START_CASH);

  await idle(g, h);
  await goto(g, h, A, GOJAIL);
  assert.equal(g.S.players[A].jail, true);
  assert.equal(g.S.players[A].tile, JAIL);

  await idle(g, h); // B's turn, then A's turn comes around and is skipped
  assert(h.evs.some((e) => e.t === 'skip' && e.player === A), 'the jailed turn is skipped');
  assert.equal(g.S.players[A].jail, false, 'the flag clears after skipping');
  assert.equal(h.pending.player, B, 'the turn passed back');
});

test('Exchange pays a dividend per investment — nothing without any', async () => {
  const { g, h } = await start(2);
  const [A] = g.S.turnOrder;
  give(g, CR, A); give(g, BBC, A);
  await goto(g, h, A, EXCH);
  assert.equal(cash(g, A), START_CASH + 2 * STOCK_EXCHANGE_DIVIDEND);

  await idle(g, h);
  seize(g, CR); seize(g, BBC);
  await goto(g, h, A, EXCH);
  assert.equal(cash(g, A), START_CASH + 2 * STOCK_EXCHANGE_DIVIDEND, 'no investments, no dividend');
});

test('Tax Bureau: the first charges holdings, the second taxes wealth', async () => {
  const { g, h } = await start(2);
  const [A] = g.S.turnOrder;
  give(g, WEL, A, 0); give(g, CAN, A, 0); give(g, CR, A); // 2 cities + 1 investment
  await goto(g, h, A, FLAT_TAX);
  assert.equal(cash(g, A), START_CASH - (2 * TAX_FLAT_CITY_RATE + TAX_FLAT_INVESTMENT_RATE));

  await idle(g, h);
  const principal = 4 * DEPOSIT_STEP;
  setCash(g, A, START_CASH);
  setDep(g, A, principal, DEPOSIT_MAX_ROUNDS);
  await goto(g, h, A, PERCENTAGE_TAX);
  const tax = Math.round((START_CASH * TAX_PERCENTAGE_CASH_RATE + principal * TAX_PERCENTAGE_DEPOSIT_RATE) / 10) * 10;
  assert.equal(cash(g, A), START_CASH - tax);
});

test('Nightclub charges a fee and holds the player for a turn', async () => {
  const { g, h } = await start(2);
  const [A, B] = g.S.turnOrder;
  await goto(g, h, A, CLUB);
  assert.equal(cash(g, A), START_CASH - NIGHTCLUB_FEE);
  assert.equal(g.S.players[A].party, true);

  await idle(g, h);
  assert(h.evs.some((e) => e.t === 'skip' && e.player === A), 'the partying turn is skipped');
  assert.equal(g.S.players[A].party, false);
});

test('Bank: mortgages pay the voluntary share of lot value', async () => {
  const { g, h } = await start(2);
  const [A] = g.S.turnOrder;
  const { price, upgradeCost } = TILES[WEL];
  const amount = Math.floor((price + upgradeCost) * VOLUNTARY_MORTGAGE_RATE);
  give(g, WEL, A, 1);
  await goto(g, h, A, BANK);
  const a = asked(h, 'pick');
  assert.deepEqual(a.prompt.items, [{ index: WEL, level: 1, amount }]);
  await answer(g, h, [WEL]);
  assert.equal(g.S.ownedByTile[WEL].mortgaged, true);
  assert.equal(g.S.ownedByTile[WEL].owner, A, 'still owned — only flagged');
  assert.equal(cash(g, A), START_CASH + amount);
  await answer(g, h, null); // declines the deposit offer that follows
});

test('Bank: with nothing to mortgage it offers a fixed deposit', async () => {
  const { g, h } = await start(2);
  const [A] = g.S.turnOrder;
  const maxPrincipal = 20 * DEPOSIT_STEP, availableCash = maxPrincipal + Math.floor(DEPOSIT_STEP / 2);
  const principal = 5 * DEPOSIT_STEP, termRounds = Math.floor((DEPOSIT_MIN_ROUNDS + DEPOSIT_MAX_ROUNDS) / 2);
  setCash(g, A, availableCash);
  await goto(g, h, A, BANK);
  const a = asked(h, 'deposit');
  assert.equal(a.prompt.maxPrincipal, maxPrincipal, 'cash rounded down to a whole deposit increment');
  await answer(g, h, { principal, termRounds });
  assert.deepEqual(g.S.players[A].deposit, { principal, termRounds, placedRound: 1 });
  assert.equal(cash(g, A), availableCash - principal);
});

test('a deposit pays out principal + interest at turn start once matured', async () => {
  const { g, h } = await start(2);
  const [A] = g.S.turnOrder;
  const principal = 3 * DEPOSIT_STEP, termRounds = DEPOSIT_MIN_ROUNDS;
  setDep(g, A, principal, termRounds, 1);
  await playUntil(g, h, () => g.S.players[A].deposit === null, idler, 60);
  const { rateSlopeBps, rateBaseBps } = BALANCE.deposit;
  const interest = Math.ceil(principal * termRounds * (rateSlopeBps * termRounds + rateBaseBps) / 10000);
  assert.equal(cash(g, A), START_CASH + principal + interest);
});

test('a shortfall withdraws the deposit early: principal only, no interest', async () => {
  const { g, h } = await start(2);
  const [A, B] = g.S.turnOrder;
  const rent = Math.round(TILES[SYD].price * BALANCE.city.rentRatios[3]);
  const availableCash = Math.min(500, Math.max(0, rent - 1));
  const principal = Math.ceil((rent - availableCash) / DEPOSIT_STEP) * DEPOSIT_STEP;
  setCash(g, A, availableCash);
  setDep(g, A, principal, Math.floor((DEPOSIT_MIN_ROUNDS + DEPOSIT_MAX_ROUNDS) / 2), 1);
  give(g, SYD, B, 3);
  await goto(g, h, A, SYD); // can't pay → the deposit is broken, then rent is paid
  assert.equal(g.S.players[A].deposit, null);
  assert.equal(cash(g, A), availableCash + principal - rent);
  assert.equal(cash(g, B), START_CASH + rent);
});

test('News draws a card and applies its effect', async () => {
  const { g, h } = await start(2);
  const [A] = g.S.turnOrder;
  await draw(g, h, [1, 1]); // first NEWS card, first amount
  await goto(g, h, A, NEWS_T);
  const ev = h.evs.findLast((e) => e.t === 'news');
  assert.equal(ev.card.amount, 20);
  assert.equal(cash(g, A), START_CASH + 20);
});

test('Area 51 teleports to a random tile and resolves its effect', async () => {
  const { g, h } = await start(2);
  const [A] = g.S.turnOrder;
  await draw(g, h, [1]); // first tile of the draw order: START
  await goto(g, h, A, AREA51);
  assert.equal(g.S.players[A].tile, START);
  assert.equal(cash(g, A), START_CASH + START_LAND_BONUS, 'the destination effect applies — once');
});

test('Casino (lucky): a hit on the picked number pays out', async () => {
  const { g, h } = await start(2);
  const [A] = g.S.turnOrder;
  await draw(g, h, [3, 5]); // one die on the picked number
  await goto(g, h, A, LUCKY);
  const a = asked(h, 'casino');
  assert.equal(a.prompt.view.stage, 'bet');
  const bet = CASINO_MIN_BET.lucky;
  const { singleHitMultiplier, singleHitFee } = BALANCE.casino.lucky;
  await answer(g, h, { act: 'roll', bet, pickedNumber: 3 });
  assert.equal(asked(h, 'casino').prompt.view.stage, 'again');
  await answer(g, h, { act: 'cash' }); // declines the second wager
  assert.equal(cash(g, A), START_CASH - bet + (bet * singleHitMultiplier - singleHitFee));
});

test('Casino (lucky): two jackpots send the player to jail', async () => {
  const { g, h } = await start(2);
  const [A] = g.S.turnOrder;
  await draw(g, h, [4, 4, 4, 4]); // both dice on the picked number, twice
  await goto(g, h, A, LUCKY);
  const bet = CASINO_MIN_BET.lucky;
  const { doubleHitMultiplier, doubleHitFee } = BALANCE.casino.lucky;
  await answer(g, h, { act: 'roll', bet, pickedNumber: 4 });
  await answer(g, h, { act: 'roll', bet, pickedNumber: 4 });
  assert.equal(cash(g, A), START_CASH - 2 * bet + 2 * (bet * doubleHitMultiplier - doubleHitFee));
  assert.equal(g.S.players[A].jail, true);
  assert.equal(g.S.players[A].tile, JAIL);
});

test('Casino (stakes): gain follows the dice total and bet after the fee', async () => {
  const { g, h } = await start(2);
  const [A] = g.S.turnOrder;
  const bet = CASINO_MIN_BET.stakes;
  const { basePips, divisor, fee } = BALANCE.casino.stakes;
  await draw(g, h, [4, 5]);
  await goto(g, h, A, STAKES);
  await answer(g, h, { act: 'roll', bet });
  assert.equal(asked(h, 'casino').prompt.view.stage, 'again');
  await answer(g, h, { act: 'cash' });
  assert.equal(cash(g, A), START_CASH - bet + Math.round((4 + 5 - basePips) / divisor * (bet - fee)));
});
