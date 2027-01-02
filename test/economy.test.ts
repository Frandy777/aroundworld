// Economy rules for city deeds.
//   Purchases and upgrades count toward the round played, including the last limited round.
//   Construction costs do not change the buyout or redemption price of a mortgaged lot.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEconomy, resolveEconomyConfig } from '../src/shared/economy/index.ts';
import { Game, TILES, answer, asked, fresh, give, goto, host, idle, orderRig, players, settle, tileAt } from './harness.ts';

const WEL = tileAt('wellington');

async function economyGame() {
  const checkpoint = fresh(players(2), { mode: 'limited', rounds: 2 });
  checkpoint.riggedDraws = orderRig(2);
  checkpoint.S.economy = createEconomy(resolveEconomyConfig({ modules: ['macro', 'industry'] }), checkpoint.S.players.map(p => p.cash));
  const h = host(), g = new Game(h, checkpoint);
  g.done = g.run();
  await settle();
  return { g, h };
}

test('each completed round counts its own city spending through the round limit', async (t) => {
  const { g, h } = await economyGame();
  t.after(() => g.dispose());
  const [A] = g.S.turnOrder;
  const { economy } = g.S;
  assert.equal(economy.round, 0);
  await goto(g, h, A, WEL);
  await answer(g, h, true);
  await idle(g, h);
  assert.equal(economy.round, 1);
  assert.equal(economy.indicators.gdp, TILES[WEL].price);
  await goto(g, h, A, WEL);
  await answer(g, h, true);
  await idle(g, h);
  assert(g.S.over);
  assert.equal(economy.round, 2);
  assert.equal(economy.indicators.gdp, TILES[WEL].upgradeCost);
});

test('higher construction costs leave mortgage buyout and redemption at their lot-value rates', async (t) => {
  const { g, h } = await economyGame();
  t.after(() => g.dispose());
  const [A, B] = g.S.turnOrder;
  const { industry } = g.S.economy;
  g.emit({ t: 'economy', ev: { k: 'modulePatch', industry: { ...industry, buildCostMultiplierBps: 20_000 } } });
  give(g, WEL, B, 1, true);
  await goto(g, h, A, WEL);
  const buyout = asked(h, 'deed').prompt.price;
  await answer(g, h, false);
  const redemption = asked(h, 'pick').prompt.items[0].amount;
  const value = TILES[WEL].price + TILES[WEL].upgradeCost;
  assert.deepEqual([buyout, redemption], [1.5 * value, value]);
});
