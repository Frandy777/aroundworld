// Investments: ownable companies with no building levels and no ordinary rent — each applies its effect.
// They can never be mortgaged, but a mortgaged property elsewhere still counts... except investments
// can't be mortgaged in the first place: only cities and specials can.
//   Transport Co.  — a visitor pays rent based on how many transport companies the owner holds.
//   Construction Co. — the owner's upgrade of any city from empty land to Lv 1 costs nothing (and adds no lot value).
//   Military Base  — the owner stopping here may pay to lower up to 1/2/3 built regular/special cities (matching bases owned) by 1 level and collect a share of each target's cumulative earnings; buying a base grants one immediate free strike.
//   Chokepoint     — players passing or stopping pay a toll based on how many chokepoints the owner holds.
//   Oil Co.        — the owner earns a bonus whenever they pass their own oil tile; stopping there pays nothing.
//   Media          — whenever anyone triggers News the owner earns a bonus; the owner triggering News may discard it and draw again.
//   Prison Island  — when another player is jailed the owner earns a bonus; when the owner would be jailed they may choose normal jail + bonus, or skip jail without moving there.
// Shared rules: a jailed owner collects nothing; landing on your own investment is uneventful.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CHOKEPOINT_TOLLS, MEDIA_ORGANIZATION_NEWS_BONUS, MILITARY_STRIKE_FEE, MILITARY_STRIKE_LOOT_RATE, OIL_COMPANY_PASS_BONUS, PRISON_ISLAND_JAIL_BONUS,
  START_CASH, TILES, TRANSPORT_COMPANY_RENTS, answer, asked, canMortgage, cash, draw, give, goto, idle, kindAt, lotValue, putAt, roll, setCash, start, tileAt,
} from './harness.ts';

const [CR, MAE, UA] = ['china-railway', 'maersk', 'united-airlines'].map(tileAt); // transport-company
const [MAL, BER, PAN, HOR] = ['strait-of-malacca', 'bering-strait', 'panama-canal', 'strait-of-hormuz'].map(tileAt); // chokepoints
const [CSCEC] = ['cscec'].map(tileAt); // construction-company
const [WSB, WHB] = ['west-sea-base', 'white-sands-base'].map(tileAt); // military-base
const PDVSA = tileAt('pdvsa'); // oil
const BBC = tileAt('bbc'), DEVIL = tileAt('devils-island');
const WEL = tileAt('wellington'), SYD = tileAt('sydney'), SIN = tileAt('singapore');
const JAIL = kindAt('jail'), GOJAIL = kindAt('go-to-jail'), NEWS_T = kindAt('news-agency');

test('Transport Co.: rent scales with companies held', async () => {
  const { g, h } = await start(2);
  const [A, B] = g.S.turnOrder;
  give(g, CR, B);
  await goto(g, h, A, CR);
  assert.equal(cash(g, A), START_CASH - TRANSPORT_COMPANY_RENTS[0]);
  assert.equal(cash(g, B), START_CASH + TRANSPORT_COMPANY_RENTS[0]);

  await idle(g, h);
  give(g, MAE, B);
  await goto(g, h, A, CR);
  assert.equal(cash(g, A), START_CASH - TRANSPORT_COMPANY_RENTS[0] - TRANSPORT_COMPANY_RENTS[1]);

  await idle(g, h);
  give(g, UA, B);
  await goto(g, h, A, MAE);
  const totalRent = TRANSPORT_COMPANY_RENTS[0] + TRANSPORT_COMPANY_RENTS[1] + TRANSPORT_COMPANY_RENTS[2];
  assert.equal(cash(g, A), START_CASH - totalRent);
  assert.equal(cash(g, B), START_CASH + totalRent);
});

test('Chokepoint: toll on pass and on stop, scaling with count', async () => {
  const { g, h } = await start(2);
  const [A, B] = g.S.turnOrder;
  give(g, MAL, B);
  putAt(g, A, MAL - 2); // on Jakarta
  await roll(g, h, [1, 2]); // passes Malacca, lands on Kuala Lumpur
  assert.equal(cash(g, A), START_CASH - CHOKEPOINT_TOLLS[0]);
  assert.equal(cash(g, B), START_CASH + CHOKEPOINT_TOLLS[0]);
  await answer(g, h, false); // Kuala Lumpur deed

  await idle(g, h);
  await goto(g, h, A, MAL); // stopping pays the toll too
  assert.equal(cash(g, A), START_CASH - 2 * CHOKEPOINT_TOLLS[0]);
  assert.equal(cash(g, B), START_CASH + 2 * CHOKEPOINT_TOLLS[0]);

  await idle(g, h);
  for (const i of [BER, PAN, HOR]) give(g, i, B); // four chokepoints held
  putAt(g, A, MAL - 2);
  await roll(g, h, [1, 2]);
  const totalToll = 2 * CHOKEPOINT_TOLLS[0] + CHOKEPOINT_TOLLS[3];
  assert.equal(cash(g, A), START_CASH - totalToll);
  assert.equal(cash(g, B), START_CASH + totalToll);
  await answer(g, h, false);
});

test('Oil: owner earns a bonus passing their own tile — not stopping, not others passing', async () => {
  const { g, h } = await start(2);
  const [A, B] = g.S.turnOrder;
  give(g, PDVSA, A);
  putAt(g, A, PDVSA - 2); // on Panama Canal
  await roll(g, h, [1, 2]); // A passes its own oil, lands on Buenos Aires
  assert.equal(cash(g, A), START_CASH + OIL_COMPANY_PASS_BONUS);
  await answer(g, h, false); // Buenos Aires deed

  await idle(g, h);
  await goto(g, h, A, PDVSA); // stopping on own oil: uneventful
  assert.equal(cash(g, A), START_CASH + OIL_COMPANY_PASS_BONUS);

  await idle(g, h);
  putAt(g, B, PDVSA - 2);
  await roll(g, h, [1, 2]); // B walks past A's oil
  assert.equal(cash(g, B), START_CASH);
  assert.equal(cash(g, A), START_CASH + OIL_COMPANY_PASS_BONUS);
  await answer(g, h, false); // B declines Buenos Aires
});

test('Construction Co.: the upgrade from empty land to Lv 1 is free', async () => {
  const { g, h } = await start(2);
  const [A] = g.S.turnOrder;
  give(g, CSCEC, A);
  give(g, WEL, A, 0);
  await goto(g, h, A, WEL);
  assert.equal(asked(h, 'deed').prompt.price, 0);
  await answer(g, h, true);
  assert.equal(g.S.ownedByTile[WEL].level, 1);
  assert.equal(cash(g, A), START_CASH);
  assert.equal(lotValue(TILES[WEL], g.S.ownedByTile[WEL]), TILES[WEL].price + TILES[WEL].upgradeCost, 'free upgrade counts toward lot value');
});

test('without Construction Co. the same upgrade costs its price', async () => {
  const { g, h } = await start(2);
  const [A] = g.S.turnOrder;
  give(g, WEL, A, 0);
  const { upgradeCost } = TILES[WEL];
  await goto(g, h, A, WEL);
  assert.equal(asked(h, 'deed').prompt.price, upgradeCost);
  await answer(g, h, true);
  assert.equal(g.S.ownedByTile[WEL].level, 1);
  assert.equal(lotValue(TILES[WEL], g.S.ownedByTile[WEL]), TILES[WEL].price + upgradeCost);
  assert.equal(cash(g, A), START_CASH - upgradeCost);
});

test('Military Base: owner may pay to lower any built city', async () => {
  const { g, h } = await start(2);
  const [A, B] = g.S.turnOrder;
  give(g, WSB, A);
  give(g, SYD, B, 2);
  await goto(g, h, A, WSB);
  const a = asked(h, 'pick');
  assert.deepEqual(a.prompt.items.map((x) => x.index), [SYD], 'every built city is a target');
  await answer(g, h, [SYD]);
  assert.equal(g.S.ownedByTile[SYD].level, 1);
  assert.equal(lotValue(TILES[SYD], g.S.ownedByTile[SYD]), TILES[SYD].price + TILES[SYD].upgradeCost, 'one upgrade is removed from the lot value');
  assert.equal(cash(g, A), START_CASH - MILITARY_STRIKE_FEE);
  assert(h.evs.some((e) => e.t === 'militaryStrike' && e.to === SYD));
});

test('Military Base: skipping the strike costs nothing', async () => {
  const { g, h } = await start(2);
  const [A, B] = g.S.turnOrder;
  give(g, WSB, A);
  give(g, SYD, B, 2);
  await goto(g, h, A, WSB);
  await answer(g, h, null); // SKIP
  assert.equal(g.S.ownedByTile[SYD].level, 2);
  assert.equal(cash(g, A), START_CASH);
});

test('Military Base: scales target count with bases owned and collects cumulative earnings share', async () => {
  const { g, h } = await start(2);
  const [A, B] = g.S.turnOrder;
  give(g, WSB, A);
  give(g, WHB, A); // 2 military bases -> up to 2 targets
  give(g, SYD, B, 2);
  give(g, SIN, B, 1);
  give(g, WEL, B, 1);
  g.emit({ t: 'earn', tile: SYD, amount: 2500 });
  g.emit({ t: 'earn', tile: SIN, amount: 1000 });

  await goto(g, h, A, WSB);
  const a = asked(h, 'pick');
  assert.deepEqual(a.prompt.rule, { k: 'upTo', max: 2 });
  await answer(g, h, [SYD, SIN]);

  assert.equal(g.S.ownedByTile[SYD].level, 1);
  assert.equal(g.S.ownedByTile[SIN].level, 0);
  assert.equal(g.S.ownedByTile[WEL].level, 1);
  const expectedLoot = Math.round(2500 * MILITARY_STRIKE_LOOT_RATE) + Math.round(1000 * MILITARY_STRIKE_LOOT_RATE);
  assert.equal(cash(g, A), START_CASH - MILITARY_STRIKE_FEE + expectedLoot);
  assert.equal(cash(g, B), START_CASH - expectedLoot);
  assert.equal(g.S.ownedByTile[WSB].earnedCash, expectedLoot);
  assert.equal(g.S.ownedByTile[SYD].earnedCash, 2500, 'target cumulative earnings are not deducted');
});

test('Military Base: buying grants an immediate free strike', async () => {
  const { g, h } = await start(2);
  const [A, B] = g.S.turnOrder;
  give(g, SYD, B, 2);
  g.emit({ t: 'earn', tile: SYD, amount: 2000 });

  await goto(g, h, A, WSB);
  assert.equal(asked(h, 'deed').prompt.mode, 'buy');
  await answer(g, h, true); // buy West Sea Base
  const a = asked(h, 'pick');
  assert.equal(a.prompt.context.reason, 'militaryStrike');
  assert.equal(a.prompt.context.fee, 0);
  await answer(g, h, [SYD]);

  assert.equal(g.S.ownedByTile[SYD].level, 1);
  const expectedLoot = Math.round(2000 * MILITARY_STRIKE_LOOT_RATE);
  assert.equal(cash(g, A), START_CASH - TILES[WSB].price + expectedLoot);
  assert.equal(cash(g, B), START_CASH - expectedLoot);
});

test('Media: owner earns a bonus whenever anyone triggers News', async () => {
  const { g, h } = await start(2);
  const [A, B] = g.S.turnOrder;
  give(g, BBC, B);
  await draw(g, h, [1, 1]); // first NEWS card (Lost Wallet), first amount ($20)
  await goto(g, h, A, NEWS_T);
  assert.equal(cash(g, B), START_CASH + MEDIA_ORGANIZATION_NEWS_BONUS);
  assert.equal(cash(g, A), START_CASH + 20, 'the drawn story still runs');
});

test('Media: the owner may discard their own News and draw again', async () => {
  const { g, h } = await start(2);
  const [A] = g.S.turnOrder;
  give(g, BBC, A);
  await draw(g, h, [1, 1, 5, 1]); // Lost Wallet ($20) → redrawn as Insurance Adjustment ($30)
  await goto(g, h, A, NEWS_T);
  asked(h, 'news');
  await answer(g, h, true); // discard and draw again
  assert.equal(cash(g, A), START_CASH + MEDIA_ORGANIZATION_NEWS_BONUS - 30, 'own Media bonus minus the redrawn premium');
});

test("Devil's Island: owner earns a bonus whenever anyone is jailed", async () => {
  const { g, h } = await start(2);
  const [A, B] = g.S.turnOrder;
  give(g, DEVIL, B);
  await goto(g, h, A, GOJAIL);
  assert.equal(g.S.players[A].jail, true);
  assert.equal(g.S.players[A].tile, JAIL);
  assert.equal(cash(g, B), START_CASH + PRISON_ISLAND_JAIL_BONUS);
});

test("Devil's Island: owner may waive jail without paying or moving to Jail", async () => {
  const { g, h } = await start(2);
  const [A] = g.S.turnOrder;
  give(g, DEVIL, A);
  setCash(g, A, 0);
  await goto(g, h, A, GOJAIL);
  asked(h, 'confirm');
  await answer(g, h, true); // waive jail
  assert.equal(cash(g, A), 0, 'no fee paid and no jail bonus earned');
  assert.equal(g.S.players[A].tile, GOJAIL, 'stays put instead of moving to Jail');
  assert.equal(g.S.players[A].jail, false, 'is not jailed');
});

test("Devil's Island: owner choosing to go to jail is jailed and earns the bonus", async () => {
  const { g, h } = await start(2);
  const [A] = g.S.turnOrder;
  give(g, DEVIL, A);
  await goto(g, h, A, GOJAIL);
  asked(h, 'confirm');
  await answer(g, h, false); // go to jail and earn bonus
  assert.equal(g.S.players[A].jail, true);
  assert.equal(g.S.players[A].tile, JAIL);
  assert.equal(cash(g, A), START_CASH + PRISON_ISLAND_JAIL_BONUS);
});

test('investments cannot be mortgaged — cities and specials can', () => {
  assert.equal(canMortgage(TILES[CR]), false);
  assert.equal(canMortgage(TILES[WSB]), false);
  assert.equal(canMortgage(TILES[PDVSA]), false);
  assert.equal(canMortgage(TILES[SYD]), true);
  assert.equal(canMortgage(TILES[tileAt('zurich')]), true);
});
