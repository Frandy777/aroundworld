// Core allows either victory mode without DLC. World requires Legacy World.
// Core starts at $15,000 on a 44-tile loop with eight three-city monopolies,
// cities flanking every non-city tile, and evenly spaced transport companies.
// Luck draws only personal, player and movement cards, without BBC benefits.
// Investments pay dividends and scaled tolls, CSCEC grants the first upgrade,
// and bankruptcy ends endless play as soon as just one player survives.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answer, asked, cash, compileBoard, draw, give, goto, investment, putAt, resolveMatch, setCash, start, validateMatchConfig } from './harness.ts';

const settings = { mapId: 'core-44', mode: 'endless', rounds: 30, dlcs: [] };
function core() {
  assert.equal(validateMatchConfig(settings).ok, true, 'Core must be playable without DLC');
  return start(2, { settings });
}

test('Core allows endless and limited play without Legacy World and forbids enabling it', () => {
  assert.equal(validateMatchConfig(settings).ok, true);
  assert.equal(validateMatchConfig({ ...settings, mode: 'limited' }).ok, true);
  assert.equal(validateMatchConfig({ ...settings, dlcs: ['legacy-world'] }).ok, false);
  assert.deepEqual(resolveMatch({ mapId: 'core-44' }).dlcs, []);
});

test('World requires Legacy World and includes it by default', () => {
  const world = { mapId: 'world-92', mode: 'limited', rounds: 30 };
  assert.equal(validateMatchConfig({ ...world, dlcs: ['legacy-world'] }).ok, true);
  assert.deepEqual(validateMatchConfig({ ...world, dlcs: [] }), { ok: false, reason: 'missingRequiredDlc' });
  assert.deepEqual(resolveMatch(world).dlcs, ['legacy-world']);
});

test('Core starts each player with $15,000 and offers eight three-city monopolies on 44 tiles', async () => {
  const { g } = await core();
  assert.deepEqual(g.S.players.map((p) => p.cash), [15000, 15000]);
  const { count, tiles, regions, citiesInRegion, tilesOfKind } = g.board;
  assert.equal(count, 44);
  assert.equal(regions.length, 8);
  assert.ok(regions.includes('eastern-europe') && !regions.includes('southeast-asia'));
  for (const region of regions) assert.equal(citiesInRegion(region).length, 3);
  assert.deepEqual(citiesInRegion('china').map((i) => tiles[i].id), ['shenzhen', 'shanghai', 'beijing']);
  assert.equal(tiles.filter((t) => t.type === 'public').length, 12);
  assert.equal(tiles.filter((t) => t.type === 'investment').length, 8);
  for (const [kind, total] of Object.entries({
    city: 24, 'special-city': 0, 'transport-company': 3, chokepoint: 2, 'military-base': 2, 'construction-company': 1,
    luck: 3, 'stock-exchange': 1, casino: 1, nightclub: 1, 'tax-bureau': 2, bank: 0, 'news-agency': 0,
  })) assert.equal(tilesOfKind(kind).length, total, kind);
  for (let i = 0; i < count; i++) {
    if (tiles[i].type === 'city') continue;
    assert.equal(tiles[(i + count - 1) % count].type, 'city', `tile ${i} (${tiles[i].id}) left neighbor`);
    assert.equal(tiles[(i + 1) % count].type, 'city', `tile ${i} (${tiles[i].id}) right neighbor`);
  }
  const transports = tilesOfKind('transport-company');
  assert.deepEqual(
    transports.map((i, idx) => (transports[(idx + 1) % transports.length] - i + count) % count),
    [15, 14, 15],
  );
});

test('Luck offers only personal money, player interactions and personal actions', async () => {
  const { g, h } = await core();
  await draw(g, h, Array(20).fill(1));
  assert.deepEqual(g.luckDeck.map((deal) => deal(g, 0).card.id), [
    'lostWallet', 'scratchCard', 'distantWill', 'insuranceAdjustment', 'luxuryScam', 'hushMoney', 'homeRepairs',
    'weddingBells', 'grandBanquet', 'pickpocket', 'findersKeepers',
    'buyOneGetOne', 'worldTour', 'hotDestination', 'bodySwap', 'waitForMe', 'blindDate', 'runningMan',
  ]);
});

test('Lost Wallet pays $80 on Luck without a BBC bonus or redraw even for the BBC owner', async () => {
  assert.ok(validateMatchConfig(settings).ok);
  const match = resolveMatch(settings);
  const slots = [...match.map.slots];
  slots[match.board.tileAt('cscec')] = { base: investment('media-organization', 'bbc') };
  match.board = compileBoard({ ...match.map, slots }, [], match.balance);
  const { g, h } = await start(2, { settings, match });
  give(g, g.board.tileAt('bbc'), 0);
  await draw(g, h, [1, 4]);
  await goto(g, h, 0, g.board.tilesOfKind('luck')[0]);
  assert.equal(asked(h, 'roll').player, 1);
  const card = h.evs.find((ev) => ev.t === 'news').card;
  assert.equal(card.deck, 'luck');
  assert.equal(card.id, 'lostWallet');
  assert.equal(cash(g, 0), 15080);
});

test('Luck Body Swap exchanges positions and Hot Destination resolves the last Core city', async () => {
  const { g, h } = await core();
  const lucks = g.board.tilesOfKind('luck');
  const lastCity = g.board.tilesOfKind('city').at(-1)!;
  const stagingTile = lastCity - 1;
  putAt(g, 1, stagingTile);
  await draw(g, h, [15]);
  await goto(g, h, 0, lucks[1]);
  await answer(g, h, [1]);
  assert.deepEqual(g.S.players.map((p) => p.tile), [stagingTile, lucks[1]]);
  await draw(g, h, [14, 24]);
  await goto(g, h, 1, lucks[2]);
  assert.equal(g.S.players[1].tile, lastCity);
  assert.equal(asked(h, 'deed').prompt.tile, lastCity);
});

test('London Stock Exchange pays $150 per investment in Core', async () => {
  const { g, h } = await core();
  give(g, g.board.tileAt('china-railway'), 0);
  give(g, g.board.tileAt('maersk'), 0);
  await goto(g, h, 0, g.board.tileAt('lse'));
  assert.equal(cash(g, 0), 15300);
});

test('Owning both Core chokepoints raises the toll from $100 to $150', async () => {
  const { g, h } = await core();
  const malacca = g.board.tileAt('strait-of-malacca');
  const bering = g.board.tileAt('bering-strait');
  give(g, malacca, 1);
  await goto(g, h, 0, malacca);
  assert.equal(cash(g, 1), 15100);
  await goto(g, h, 1, g.board.tileAt('jail'));
  give(g, bering, 1);
  await goto(g, h, 0, bering);
  assert.equal(cash(g, 1), 15250);
  assert.equal(cash(g, 0), 14750);
});

test('CSCEC upgrades Shenzhen from level zero to one for free', async () => {
  const { g, h } = await core();
  const cscec = g.board.tileAt('cscec');
  const shenzhen = g.board.tileAt('shenzhen');
  give(g, cscec, 0);
  give(g, shenzhen, 0);
  await goto(g, h, 0, shenzhen);
  await answer(g, h, true);
  assert.equal(g.S.ownedByTile[shenzhen].level, 1);
  assert.equal(cash(g, 0), 15000);
});

test('An unpaid nightclub fee ends endless Core immediately with the survivor first', async () => {
  const { g, h } = await core();
  setCash(g, 0, 10);
  await goto(g, h, 0, g.board.tileAt('nightclub'));
  assert.equal(g.S.players[0].bankruptRound, 1);
  assert.equal(g.S.over, true);
  assert.equal(h.evs.find((ev) => ev.t === 'over').rank[0].player, 1);
});
