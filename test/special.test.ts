// Special tiles: ownable landmarks, upgraded like cities but to Lv 2 (cost = the tile's `up`), mortgageable.
// Landing on another player's special city never charges rent — each works by trigger instead:
//   Hong Kong — players passing or stopping pay the owner a share of their cash by level, rounded to $10.
//   Pyongyang — its owner gets a level-based discount on regular city rent.
//   Zurich    — whenever anyone gets money from the bank, the owner earns a bonus by level.
//   New York  — whenever anyone upgrades a city, the owner earns a bonus by level.
//   Las Vegas — a visitor stopping here rolls the dice and pays the owner the total times a rate by level.
//   Rio       — whenever anyone rolls doubles, the owner earns a bonus by level.
//   Jerusalem — its owner gets a level-based discount on buying, buying out, and redeeming properties (excluding upgrades).
//   Singapore — boosts the owner's city rent income by level (stacks with the monopoly bonus).
// Shared rules: a mortgaged tile pays nothing; a jailed owner collects nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BALANCE, HONG_KONG_RATES, JERUSALEM_DISCOUNTS, LAS_VEGAS_PER_PIP, MONOPOLY_RENT_BONUS, NEW_YORK_BONUSES,
  PYONGYANG_RENT_DISCOUNTS, RIO_BONUSES, SINGAPORE_RENT_BONUSES, START_CASH, START_PASS_BONUS, TILES, TILE_COUNT,
  ZURICH_BONUSES, answer, asked, cash, draw, give, goto, idle, putAt, roll, setCash, setFlag, start, stats, tileAt,
} from './harness.ts';

const HK = tileAt('hong-kong'), PYO = tileAt('pyongyang'), ZUR = tileAt('zurich'), NY = tileAt('new-york'),
  LV = tileAt('las-vegas'), RIO = tileAt('rio'), JERU = tileAt('jerusalem'), SG = tileAt('singapore');
const WEL = tileAt('wellington'), CAN = tileAt('canberra'), SYD = tileAt('sydney');
const sydneyBaseRent = Math.round(TILES[SYD].price * BALANCE.city.rentRatios[0]);

test('Hong Kong: passers-by pay a share of their cash by owner level', async () => {
  const { g, h } = await start(2);
  const [A, B] = g.S.turnOrder;
  give(g, HK, B, 0);
  const passerCash = START_CASH - 151;
  const firstLevy = Math.round(passerCash * HONG_KONG_RATES[0] / 10) * 10;
  setCash(g, A, passerCash);
  putAt(g, A, HK - 2);
  await roll(g, h, [1, 2]); // passes Hong Kong, lands on Shenzhen
  assert.equal(cash(g, A), passerCash - firstLevy);
  assert.equal(cash(g, B), START_CASH + firstLevy);
  await answer(g, h, false); // declines the Shenzhen deed

  give(g, HK, B, 2);
  await idle(g, h);
  const secondLevy = Math.round(START_CASH * HONG_KONG_RATES[2] / 10) * 10;
  setCash(g, A, START_CASH);
  putAt(g, A, HK - 2);
  await roll(g, h, [1, 2]);
  assert.equal(cash(g, A), START_CASH - secondLevy);
  assert.equal(cash(g, B), START_CASH + firstLevy + secondLevy);
  await answer(g, h, false);
});

test('Hong Kong: stopping pays the levy too', async () => {
  const { g, h } = await start(2);
  const [A, B] = g.S.turnOrder;
  give(g, HK, B, 1);
  const levy = Math.round(START_CASH * HONG_KONG_RATES[1] / 10) * 10;
  await goto(g, h, A, HK);
  assert.equal(cash(g, A), START_CASH - levy);
  assert.equal(cash(g, B), START_CASH + levy);
});

test('Hong Kong: a mortgaged tile, or the owner passing, charges nothing', async () => {
  const { g, h } = await start(2);
  const [A, B] = g.S.turnOrder;
  give(g, HK, B, 0, true); // mortgaged
  putAt(g, A, HK - 2);
  await roll(g, h, [1, 2]); // A passes the mortgaged tile
  assert.equal(cash(g, A), START_CASH);
  assert.equal(cash(g, B), START_CASH);
  await answer(g, h, false); // Shenzhen deed

  await answer(g, h, null); // B's turn opens with a redeem offer for its mortgaged Hong Kong: skipped
  give(g, HK, B, 0); // unmortgaged again
  putAt(g, B, HK - 2);
  await roll(g, h, [1, 2]); // B walks past its own Hong Kong
  assert.equal(cash(g, A), START_CASH);
  assert.equal(cash(g, B), START_CASH);
  await answer(g, h, false); // B declines the Shenzhen deed
});

test('Zurich: earns when anyone gets bank money, nothing while jailed', async () => {
  const { g, h } = await start(2);
  const [A, B] = g.S.turnOrder;
  give(g, ZUR, B, 2);
  putAt(g, A, TILE_COUNT - 2);
  await roll(g, h, [1, 2]); // passes START
  assert.equal(cash(g, A), START_CASH + START_PASS_BONUS);
  assert.equal(cash(g, B), START_CASH + ZURICH_BONUSES[2]);
  await answer(g, h, false); // Wellington deed

  await idle(g, h);
  setFlag(g, B, 'jail');
  putAt(g, A, TILE_COUNT - 2);
  await roll(g, h, [1, 2]);
  assert.equal(cash(g, A), START_CASH + 2 * START_PASS_BONUS);
  assert.equal(cash(g, B), START_CASH + ZURICH_BONUSES[2], 'a jailed owner collects nothing');
  await answer(g, h, false);
});

test('New York: owner earns whenever a city is upgraded', async () => {
  const { g, h } = await start(2);
  const [A, B] = g.S.turnOrder;
  give(g, NY, B, 1);
  give(g, CAN, A, 0);
  const { upgradeCost } = TILES[CAN];
  await goto(g, h, A, CAN);
  const a = asked(h, 'deed');
  assert.equal(a.prompt.mode, 'upgrade');
  assert.equal(a.prompt.price, upgradeCost);
  await answer(g, h, true);
  assert.equal(g.S.ownedByTile[CAN].level, 1);
  assert.equal(cash(g, A), START_CASH - upgradeCost);
  assert.equal(cash(g, B), START_CASH + NEW_YORK_BONUSES[1]);
});

test('Las Vegas: a visitor pays the owner the dice total × level rate', async () => {
  const { g, h } = await start(2);
  const [A, B] = g.S.turnOrder;
  give(g, LV, B, 1);
  await draw(g, h, [3, 4]); // the casino roll: 7
  await goto(g, h, A, LV);
  const fee = (3 + 4) * LAS_VEGAS_PER_PIP[1];
  assert.equal(cash(g, A), START_CASH - fee);
  assert.equal(cash(g, B), START_CASH + fee);
});

test('Rio: owner earns on any doubles, nothing while jailed', async () => {
  const { g, h } = await start(2);
  const [A, B] = g.S.turnOrder;
  give(g, RIO, B, 1);
  await roll(g, h, [2, 2]); // A rolls doubles
  assert.equal(cash(g, B), START_CASH + RIO_BONUSES[1]);
  await answer(g, h, false); // Jakarta deed

  setFlag(g, B, 'jail');
  await roll(g, h, [4, 4]); // doubles again on the bonus roll — the owner is jailed now
  assert.equal(cash(g, B), START_CASH + RIO_BONUSES[1], 'a jailed owner collects nothing');
});

test('Rio: on a third consecutive double, the owner collects before going to jail', async () => {
  const { g, h } = await start(2);
  const [A] = g.S.turnOrder;
  give(g, RIO, A, 0);
  await roll(g, h, [1, 1]);
  await answer(g, h, false);
  await roll(g, h, [2, 2]);
  await answer(g, h, false);
  await roll(g, h, [3, 3]); // 3rd double: Rio pays A before A is jailed
  assert.equal(g.S.players[A].jail, true);
  assert.equal(cash(g, A), START_CASH + 3 * RIO_BONUSES[0], 'collected on all three doubles before being jailed');
  const lastCash = h.evs.findLastIndex((e) => e.t === 'cash' && e.player === A);
  const jailedAt = h.evs.findLastIndex((e) => e.t === 'flag' && e.player === A && e.flag === 'jail' && e.active);
  assert(lastCash >= 0 && lastCash < jailedAt, 'Rio payout precedes jailing');
});

test('Jerusalem: owner gets a level-based discount on buying, buyout, and redeeming, but not upgrades', async () => {
  const { g, h } = await start(2);
  const [A, B] = g.S.turnOrder;
  give(g, JERU, A, 0);

  // Buying an unowned city at level 0
  await goto(g, h, A, SYD);
  const buyPrice = Math.round(TILES[SYD].price * (1 - JERUSALEM_DISCOUNTS[0]));
  assert.equal(asked(h, 'deed').prompt.price, buyPrice);
  await answer(g, h, true);
  assert.equal(cash(g, A), START_CASH - buyPrice);

  // Upgrading is NOT discounted
  await idle(g, h); // B's turn
  give(g, JERU, A, 2);
  await goto(g, h, A, SYD);
  assert.equal(asked(h, 'deed').prompt.mode, 'upgrade');
  assert.equal(asked(h, 'deed').prompt.price, TILES[SYD].upgradeCost);
  await answer(g, h, true);
  assert.equal(cash(g, A), START_CASH - buyPrice - TILES[SYD].upgradeCost);

  // Buying out an opponent's mortgaged city at level 2
  await idle(g, h); // B's turn
  give(g, WEL, B, 0, true);
  const buyoutBase = Math.round(TILES[WEL].price * BALANCE.economy.mortgagedBuyoutRate);
  const buyoutPrice = Math.round(buyoutBase * (1 - JERUSALEM_DISCOUNTS[2]));
  await goto(g, h, A, WEL);
  assert.equal(asked(h, 'deed').prompt.mode, 'buyout');
  assert.equal(asked(h, 'deed').prompt.price, buyoutPrice);
  await answer(g, h, true);
  assert.equal(cash(g, A), START_CASH - buyPrice - TILES[SYD].upgradeCost - buyoutPrice);

  // Redeeming own mortgaged city at level 1
  give(g, JERU, A, 1);
  give(g, CAN, A, 0, true);
  await idle(g, h); // B's turn -> A's turn opens with redeem prompt
  const redeemPrice = Math.round(TILES[CAN].price * (1 - JERUSALEM_DISCOUNTS[1]));
  const cashBeforeRedeem = cash(g, A);
  assert.equal(asked(h, 'pick').prompt.items[0].amount, redeemPrice);
  await answer(g, h, [CAN]);
  assert.equal(cash(g, A), cashBeforeRedeem - redeemPrice);
  assert.equal(g.S.ownedByTile[CAN].mortgaged, false);
});

test('Jerusalem: landing on own Jerusalem does not charge others, and a mortgaged Jerusalem gives no discount', async () => {
  const { g, h } = await start(2);
  const [A, B] = g.S.turnOrder;
  give(g, JERU, A, 0);

  // Landing on own Jerusalem only offers upgrade, no dice toll on B
  await goto(g, h, A, JERU);
  assert.equal(cash(g, B), START_CASH);
  assert.equal(asked(h, 'deed').prompt.mode, 'upgrade');
  assert.equal(asked(h, 'deed').prompt.price, TILES[JERU].upgradeCost);
  await answer(g, h, false);

  // Mortgaged Jerusalem: redeeming Jerusalem + another lot charges full lot value for both
  give(g, JERU, A, 2, true);
  give(g, CAN, A, 0, true);
  await idle(g, h); // B's turn -> A's turn opens with redeem prompt
  const pick = asked(h, 'pick').prompt;
  const fullTotal = TILES[JERU].price + 2 * TILES[JERU].upgradeCost + TILES[CAN].price;
  assert.equal(pick.items.reduce((s, item) => s + item.amount, 0), fullTotal);
  await answer(g, h, [JERU, CAN]);
  assert.equal(cash(g, A), START_CASH - fullTotal);
});

test('Singapore: adds its level rate to city rent income, stacking with monopoly', async () => {
  const { g, h } = await start(2);
  const [A, B] = g.S.turnOrder;
  give(g, SG, B, 2);
  give(g, SYD, B, 0);
  await goto(g, h, A, SYD);
  const boostedRent = Math.round(sydneyBaseRent * (1 + SINGAPORE_RENT_BONUSES[2]));
  assert.equal(cash(g, A), START_CASH - boostedRent);
  assert.equal(cash(g, B), START_CASH + boostedRent);

  await idle(g, h);
  give(g, WEL, B, 0); give(g, CAN, B, 0); // B now holds all of Oceania
  give(g, SG, B, 0);
  await goto(g, h, A, SYD);
  const monopolyRent = Math.round(sydneyBaseRent * (1 + (MONOPOLY_RENT_BONUS + SINGAPORE_RENT_BONUSES[0])));
  assert.equal(cash(g, A), START_CASH - boostedRent - monopolyRent);
});

test('Pyongyang: its owner pays less rent on regular cities', async () => {
  const { g, h } = await start(2);
  const [A, B] = g.S.turnOrder;
  give(g, PYO, A, 2);
  give(g, SYD, B, 0);
  await goto(g, h, A, SYD);
  const discountedRent = Math.round(sydneyBaseRent * (1 - PYONGYANG_RENT_DISCOUNTS[2]));
  assert.equal(cash(g, A), START_CASH - discountedRent);
  assert.equal(cash(g, B), START_CASH + discountedRent);
});

test('specials carry no rent: landing on another player\'s does nothing', async () => {
  const { g, h } = await start(2);
  const [A, B] = g.S.turnOrder;
  give(g, ZUR, B, 0);
  await goto(g, h, A, ZUR);
  assert.equal(cash(g, A), START_CASH);
  assert.equal(cash(g, B), START_CASH);
});

test('specials are bought and upgraded like cities, at their own prices', async () => {
  const { g, h } = await start(2);
  const [A] = g.S.turnOrder;
  const { price, upgradeCost } = TILES[ZUR];
  await goto(g, h, A, ZUR); // unowned: deed to buy
  assert.equal(asked(h, 'deed').prompt.price, price);
  await answer(g, h, true);
  assert.equal(cash(g, A), START_CASH - price);
  assert.equal(g.S.ownedByTile[ZUR].owner, A);

  await idle(g, h);
  await goto(g, h, A, ZUR); // own tile: upgrade offered
  assert.equal(asked(h, 'deed').prompt.price, upgradeCost);
  await answer(g, h, true);
  assert.equal(g.S.ownedByTile[ZUR].level, 1);
  assert.equal(g.S.ownedByTile[ZUR].upgradePaid, upgradeCost);
  assert.equal(stats(g.S, A).propertyValue, price + upgradeCost, 'lot value = price + paid upgrades');
  assert.equal(cash(g, A), START_CASH - price - upgradeCost);
});
