// Regular cities: bought, upgraded, rented.
//   unowned — a BUY offer at the tile's price; nothing is asked when cash can't reach it. Buying records paid 0.
//   upgrade — an UPGRADE card at `up` per level, to Lv 3; a maxed lot stays silent.
//   rent    — a share of price by level; owning a whole region adds a monopoly bonus;
//             a mortgaged tile or a jailed owner collects nothing.
//   buyout  — landing on another player's mortgaged lot offers a forced buyout paid to the bank
//             at 1.5× its lot value; accepting takes the lot unmortgaged with its level intact,
//             declining or lacking cash leaves it mortgaged with no rent, and one's own mortgaged
//             lot is never offered for buyout.
//   redeem  — a turn may open by buying mortgaged lots back at their full lot value — offered only
//             while the cheapest is affordable, and the pick must fit the cash.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BALANCE, MONOPOLY_RENT_BONUS, START_CASH, TILES, answer, asked, cash, give, goto, hasMonopoly, idle, lotValue, maxLevel, setCash, setFlag, start, tileAt } from './harness.ts';

const WEL = tileAt('wellington'), CAN = tileAt('canberra'), SYD = tileAt('sydney'); // Oceania
const ZUR = tileAt('zurich');

test('an unowned city offers a BUY card at its price', async () => {
  const { g, h } = await start(2);
  const [A, B] = g.S.turnOrder;
  await goto(g, h, A, WEL);
  const a = asked(h, 'deed');
  assert.equal(a.prompt.mode, 'buy');
  assert.equal(a.prompt.tile, WEL);
  assert.equal(a.prompt.price, TILES[WEL].price);
  await answer(g, h, true);
  assert.deepEqual(g.S.ownedByTile[WEL], { owner: A, level: 0, mortgaged: false, upgradePaid: 0 });
  assert.equal(cash(g, A), START_CASH - TILES[WEL].price);

  await goto(g, h, B, CAN); // B's turn: declining buys nothing
  await answer(g, h, false);
  assert.equal(g.S.ownedByTile[CAN], undefined);
  assert.equal(cash(g, B), START_CASH);
});

test('no card when the price is out of reach', async () => {
  const { g, h } = await start(2);
  const [A, B] = g.S.turnOrder;
  setCash(g, A, 100);
  await goto(g, h, A, WEL);
  assert.equal(g.S.ownedByTile[WEL], undefined);
  assert(!h.evs.some((e) => e.t === 'ask' && e.prompt.k === 'deed'), 'nothing was asked');
  assert.equal(h.pending.player, B);
});

test('an owned city offers UPGRADE at `up`; a maxed lot stays silent', async () => {
  const { g, h } = await start(2);
  const [A, B] = g.S.turnOrder;
  give(g, WEL, A, 0);
  await goto(g, h, A, WEL);
  const a = asked(h, 'deed');
  assert.equal(a.prompt.mode, 'upgrade');
  const { upgradeCost } = TILES[WEL];
  assert.equal(a.prompt.price, upgradeCost);
  await answer(g, h, true);
  assert.equal(g.S.ownedByTile[WEL].level, 1);
  assert.equal(g.S.ownedByTile[WEL].upgradePaid, upgradeCost);
  assert.equal(cash(g, A), START_CASH - upgradeCost);

  await idle(g, h);
  give(g, WEL, A, maxLevel(TILES[WEL])); // topped out
  const deeds = h.evs.filter((e) => e.t === 'ask' && e.prompt.k === 'deed').length;
  await goto(g, h, A, WEL);
  assert.equal(h.evs.filter((e) => e.t === 'ask' && e.prompt.k === 'deed').length, deeds, 'no card at max level');
  assert.equal(h.pending.player, B);
});

test('city rent is a share of the price by level', async () => {
  const { g, h } = await start(2);
  const [A, B] = g.S.turnOrder;
  const rents = BALANCE.city.rentRatios.map((ratio) => Math.round(TILES[WEL].price * ratio));
  for (let lv = 0; lv < 4; lv++) {
    give(g, WEL, B, lv);
    const [a0, b0] = [cash(g, A), cash(g, B)];
    await goto(g, h, A, WEL);
    assert.equal(cash(g, A), a0 - rents[lv], `Lv ${lv}`);
    assert.equal(cash(g, B), b0 + rents[lv]);
    await idle(g, h);
  }
});

test('a whole region in one hand adds the monopoly bonus to rent', async () => {
  const { g, h } = await start(2);
  const [A, B] = g.S.turnOrder;
  give(g, SYD, B, 0);
  await goto(g, h, A, SYD);
  const rent = Math.round(TILES[SYD].price * BALANCE.city.rentRatios[0]);
  assert.equal(cash(g, A), START_CASH - rent, 'no monopoly yet');

  await idle(g, h);
  give(g, WEL, B, 0); give(g, CAN, B, 0); // all of Oceania now
  assert(hasMonopoly(g.S, TILES[SYD]));
  await goto(g, h, A, SYD);
  const monopolyRent = Math.round(rent * (1 + MONOPOLY_RENT_BONUS));
  assert.equal(cash(g, A), START_CASH - rent - monopolyRent);
  assert.equal(cash(g, B), START_CASH + rent + monopolyRent);
});

test('a mortgaged city, or a jailed owner, collects nothing', async () => {
  const { g, h } = await start(2);
  const [A, B] = g.S.turnOrder;
  give(g, WEL, B, 1, true); // mortgaged
  await goto(g, h, A, WEL);
  await answer(g, h, false); // A declines the forced buyout offer
  assert.equal(cash(g, A), START_CASH);
  assert.equal(cash(g, B), START_CASH);

  await answer(g, h, null); // B declines its redeem offer first
  await idle(g, h);
  give(g, WEL, B, 1); // working again — but the owner is in jail
  setFlag(g, B, 'jail');
  await goto(g, h, A, WEL);
  assert.equal(cash(g, A), START_CASH);
  assert.equal(cash(g, B), START_CASH);
});

test('landing on another player’s mortgaged lot offers forced buyout paid to the bank', async () => {
  const { g, h } = await start(2);
  const [A, B] = g.S.turnOrder;
  give(g, WEL, B, 2, true);
  g.emit({ t: 'earn', tile: WEL, amount: 1200 });
  const expectedPrice = Math.round(lotValue(TILES[WEL], g.S.ownedByTile[WEL]) * 1.5);
  await goto(g, h, A, WEL);
  const a = asked(h, 'deed');
  assert.equal(a.player, A);
  assert.equal(a.prompt.mode, 'buyout');
  assert.equal(a.prompt.tile, WEL);
  assert.equal(a.prompt.price, expectedPrice);
  await answer(g, h, true);
  assert.deepEqual(g.S.ownedByTile[WEL], { owner: A, level: 2, mortgaged: false, upgradePaid: 2 * TILES[WEL].upgradeCost });
  assert.equal(cash(g, A), START_CASH - expectedPrice);
  assert.equal(cash(g, B), START_CASH, 'payment goes to the bank, not the former owner');
  assert.equal(h.pending.player, B);
  assert.equal(h.pending.prompt.k, 'roll', 'B no longer gets a redeem offer for the bought-out lot');
});

test('buyout works for mortgaged special cities and is silent when unaffordable or self-owned', async () => {
  const { g, h } = await start(2);
  const [A, B] = g.S.turnOrder;
  give(g, ZUR, B, 1, true);
  const zurichPrice = Math.round(lotValue(TILES[ZUR], g.S.ownedByTile[ZUR]) * 1.5);
  setCash(g, A, zurichPrice - 1);
  await goto(g, h, A, ZUR);
  assert.equal(g.S.ownedByTile[ZUR].owner, B);
  assert.equal(g.S.ownedByTile[ZUR].mortgaged, true);
  assert(!h.evs.some((e) => e.t === 'ask' && e.prompt.k === 'deed'), 'no card when cash is short');

  await answer(g, h, null); // B skips redeeming Zurich
  await goto(g, h, B, ZUR); // B lands on its own mortgaged Zurich: no buyout offer
  assert(!h.evs.some((e) => e.t === 'ask' && e.prompt.k === 'deed'), 'own mortgaged lot is never offered for buyout');

  setCash(g, A, zurichPrice);
  await goto(g, h, A, ZUR);
  const a = asked(h, 'deed');
  assert.equal(a.prompt.mode, 'buyout');
  assert.equal(a.prompt.price, zurichPrice);
  await answer(g, h, true);
  assert.deepEqual(g.S.ownedByTile[ZUR], { owner: A, level: 1, mortgaged: false, upgradePaid: TILES[ZUR].upgradeCost });
  assert.equal(cash(g, A), 0);
  assert.equal(cash(g, B), START_CASH);
});

test('redeem: a turn may open by buying mortgaged lots back', async () => {
  const { g, h } = await start(2);
  const [A] = g.S.turnOrder;
  const wellingtonValue = TILES[WEL].price + TILES[WEL].upgradeCost, canberraValue = TILES[CAN].price;
  const spareCash = 500;
  give(g, WEL, A, 1, true);
  give(g, CAN, A, 0, true);
  setCash(g, A, wellingtonValue + spareCash);
  await idle(g, h); // A idles its first turn; the redeem pick opens the next
  await idle(g, h);
  const a = asked(h, 'pick');
  assert.equal(a.player, A);
  assert.equal(a.prompt.rule.k, 'redeem');
  assert.deepEqual(a.prompt.items, [{ index: WEL, amount: wellingtonValue }, { index: CAN, amount: canberraValue }]);
  g.answer(A, a.id, [WEL, CAN]); // both exceed available cash: refused
  assert.equal(h.pending.id, a.id);
  await answer(g, h, [WEL]);
  assert.equal(g.S.ownedByTile[WEL].mortgaged, false);
  assert.equal(g.S.ownedByTile[CAN].mortgaged, true, 'still mortgaged');
  assert.equal(cash(g, A), spareCash);
  assert.equal(asked(h, 'roll').player, A, 'the roll question follows');
});

test('redeem is not offered when even the cheapest lot is out of reach', async () => {
  const { g, h } = await start(2);
  const [A] = g.S.turnOrder;
  give(g, CAN, A, 0, true);
  setCash(g, A, 1000);
  await idle(g, h);
  await idle(g, h); // back to A's turn
  assert.equal(h.pending.prompt.k, 'roll', 'no redeem pick — straight to the roll');
});
