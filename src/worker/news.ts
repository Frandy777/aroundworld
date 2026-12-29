import type { InvestmentTileKind } from '../shared/balance';
import type { RegionKey } from '../shared/catalog';
import { DEFAULT_MATCH, resolveMatch, type BoardRuntime } from '../shared/match';
import { stats } from '../shared/state';
import type { CashReason, NewsCard, NewsId } from '../shared/types';
import type { Game } from './game';

// `reason` is what the log gives as the reason of any money a story moves.
export interface Story { card: NewsCard; run(reason: CashReason): Promise<void> }
export type NewsMeta =
  | { k: 'bankGain' | 'investmentIncentive' | 'jumpPlace' | 'homecoming' | 'other' }
  | { k: 'boom'; kinds: readonly InvestmentTileKind[]; gainChance: number }
  | { k: 'jailOwners'; kinds: readonly InvestmentTileKind[] };
export type Def = ((g: Game, pi: number) => Story) & { readonly meta?: NewsMeta };
const withMeta = (meta: NewsMeta, draw: Def): Def => Object.assign(draw, { meta });

const newsCash = { source: 'news' } as const;

// ---- Money: the player who drew it ----
const win = (id: NewsId, vals: number[]): Def => withMeta({ k: 'bankGain' }, (g, pi) => {
  const v = g.pick(vals);
  return { card: { category: 'money', id, amount: v, effect: { k: 'cash', amount: v } }, run: async (reason) => g.give(pi, v, reason, newsCash) };
});
const lose = (id: NewsId, vals: number[]): Def => (g, pi) => {
  const v = g.pick(vals);
  return { card: { category: 'money', id, amount: -v, effect: { k: 'cash', amount: -v } }, run: async (reason) => { await g.pay(pi, v, reason, newsCash); } };
};
const lostWallet = win('lostWallet', [20, 40, 60, 80, 100]);
const scratchCard = win('scratchCard', [10, 20, 30, 40, 50]);
const distantWill = win('distantWill', [60, 80, 100, 120, 140]);
const insuranceAdjustment = lose('insuranceAdjustment', [30, 50, 70]);
const luxuryScam = lose('luxuryScam', [100, 200, 300]);
const hushMoney = lose('hushMoney', [50, 100, 150]);
const incentive = withMeta({ k: 'investmentIncentive' }, (g, pi) => {
  const v = 50 * g.owned(pi, 'investment');
  return { card: { category: 'money', id: 'investmentIncentive', amount: v || undefined, effect: { k: 'cash', amount: v } }, run: async (reason) => g.give(pi, v, reason, newsCash) };
});
const repairs: Def = (g, pi) => {
  const v = 10 * stats(g.S, pi, g.match).levels;
  return { card: { category: 'money', id: 'homeRepairs', amount: v ? -v : undefined, effect: { k: 'cash', amount: v ? -v : 0 } }, run: async (reason) => { await g.pay(pi, v, reason, newsCash); } };
};

// ---- Asset: everyone who owns a kind of investment, gaining or losing the same sum ----
const boomStory = (kinds: readonly InvestmentTileKind[], up: NewsId, down: NewsId, vals: number[]): Def => withMeta({ k: 'boom', kinds, gainChance: 1 / 2 }, (g) => {
  const gain = g.coin(), v = g.pick(vals);
  return {
    card: { category: 'asset', id: gain ? up : down, effect: { k: 'assetCash', kinds, amount: gain ? v : -v } },
    run: async (reason) => {
      for (const o of g.owners(kinds)) {
        if (gain) { if (g.collects(o)) g.give(o, v, reason, newsCash); } else await g.pay(o, v, reason, newsCash);
        if (g.over()) return;
      }
    },
  };
});
const strike = (kinds: InvestmentTileKind[]): Def => (g) => {
  const v = g.pick([100, 200, 300]);
  return {
    card: { category: 'asset', id: 'laborStrike', effect: { k: 'assetCash', kinds, amount: -v } },
    run: async (reason) => { for (const o of g.owners(kinds)) { await g.pay(o, v, reason, newsCash); if (g.over()) return; } },
  };
};

// ---- Players: money moving between the one who drew it and the others ----
const wedding: Def = (g, pi) => {
  const v = g.pick([50, 100, 150, 200, 250]);
  return {
    card: { category: 'players', id: 'weddingBells', effect: { k: 'collectAll', amount: v } },
    run: async (reason) => { for (const o of g.alive()) { if (o !== pi) await g.pay(o, v, reason, newsCash, pi); if (g.over()) return; } },
  };
};
const banquet: Def = (g, pi) => {
  const v = g.pick([20, 40, 60, 80, 100]);
  return {
    card: { category: 'players', id: 'grandBanquet', effect: { k: 'payAll', amount: v } },
    run: async (reason) => { for (const o of g.alive()) { if (o !== pi && !(await g.pay(pi, v, reason, newsCash, o))) return; if (g.over()) return; } },
  };
};
const pickpocket: Def = (g, pi) => {
  const take = g.coin(), v = g.pick([20, 50, 100]), hit = [...g.passedPlayers];
  return {
    card: { category: 'players', id: take ? 'pickpocket' : 'hustler', effect: { k: 'passedPlayers', amount: take ? v : -v, count: hit.length } },
    run: async (reason) => {
      for (const o of hit) {
        if (g.S.players[o].bankruptRound) continue;
        if (take) await g.pay(o, v, reason, newsCash, pi); else if (!(await g.pay(pi, v, reason, newsCash, o))) return;
        if (g.over()) return;
      }
    },
  };
};
const finders: Def = (g, pi) => {
  const v = g.pick([50, 100, 150]), o = g.nearest(pi, -1);
  return {
    card: { category: 'players', id: 'findersKeepers', effect: { k: 'payNearestBehind', amount: v, hasTarget: o >= 0 } },
    run: async (reason) => { if (o >= 0) await g.pay(pi, v, reason, newsCash, o); },
  };
};

// ---- Position: whoever stands somewhere pays ----
const placesOn = (board: BoardRuntime) => board.tiles.filter((t) => t.type === 'city' || t.type === 'special-city').map((t) => t.i);
const investmentsOn = (board: BoardRuntime) => board.tiles.filter((t) => t.type === 'investment').map((t) => t.i);
const olympics: Def = (g) => {
  const at = g.pick(placesOn(g.board)), v = 200;
  return {
    card: { category: 'position', id: 'olympicFever', effect: { k: 'tileFee', tile: at, amount: v, toOwner: false } },
    run: async (reason) => { for (const o of g.alive()) { if (g.S.players[o].tile === at) await g.pay(o, v, reason, newsCash); if (g.over()) return; } },
  };
};
const visas: Def = (g) => {
  const r = g.pick(g.board.regions), v = 300;
  return {
    card: { category: 'position', id: 'visaCrackdown', effect: { k: 'regionFee', region: r, amount: v } },
    run: async (reason) => { for (const o of g.alive()) { if (g.board.tileRegion(g.S.players[o].tile) === r) await g.pay(o, v, reason, newsCash); if (g.over()) return; } },
  };
};
const tour: Def = (g) => {
  const at = g.pick(investmentsOn(g.board)), v = 100;
  const cash = { ...newsCash, tile: at };
  return {
    card: { category: 'position', id: 'studyTour', effect: { k: 'tileFee', tile: at, amount: v, toOwner: true } },
    run: async (reason) => {
      for (const o of g.alive()) {
        if (g.S.players[o].tile !== at) continue;
        const own = g.S.ownedByTile[at]; // a jailed owner collects nothing: the bank gets it
        await g.pay(o, v, reason, cash, own && own.owner !== o && g.collects(own.owner) ? own.owner : null);
        if (g.over()) return;
      }
    },
  };
};

// ---- Action: the one who drew it ----
const another: Def = (g) => ({ card: { category: 'action', id: 'buyOneGetOne', effect: { k: 'extraTurn' } }, run: async () => { g.extraTurn = true; } });
const worldTour: Def = (g, pi) => ({ card: { category: 'action', id: 'worldTour', effect: { k: 'backward' } }, run: async () => { g.moveMods[pi].backward = true; } });
const destination = withMeta({ k: 'jumpPlace' }, (g, pi) => {
  const at = g.pick(placesOn(g.board));
  return {
    card: { category: 'action', id: 'hotDestination', effect: { k: 'jumpPlace', tile: at } },
    run: async () => { g.move(pi, at, 'jump'); await g.landOn(pi, at); },
  };
});

// ---- Action: everyone who owns something ----
const homecomingEffect = { k: 'homecoming', kinds: ['transport-company'], fee: 1000 } as const;
const homecoming = withMeta({ k: homecomingEffect.k }, (g) => ({
  card: { category: 'action', id: 'homecoming', effect: homecomingEffect },
  run: async (reason) => {
    const startTile = g.board.kindAt('start');
    if (startTile < 0) return;
    for (const o of g.owners(homecomingEffect.kinds)) {
      g.move(o, startTile, 'jump');
      await g.landOn(o, startTile);
      if (!g.S.players[o].bankruptRound) await g.pay(o, homecomingEffect.fee, reason, newsCash);
      if (g.over()) return;
    }
  },
}));
const shoddyConstructionEffect = { k: 'shoddyConstruction', kinds: ['construction-company'] } as const;
const shoddyConstruction: Def = (g) => ({
  card: { category: 'action', id: 'shoddyConstruction', effect: shoddyConstructionEffect },
  run: async () => {
    for (const o of g.owners(shoddyConstructionEffect.kinds)) {
      const mine = Object.keys(g.S.ownedByTile).map(Number).filter((i) => g.S.ownedByTile[i].owner === o && g.board.tiles[i].type === 'city' && g.S.ownedByTile[i].level > 0);
      if (!mine.length) continue;
      const [i] = (await g.ask(o, {
        k: 'pick', of: 'tile', context: { reason: 'shoddyConstruction' },
        items: mine.map((i) => ({ index: i, level: g.S.ownedByTile[i].level })), rule: { k: 'one' },
      })) as number[];
      g.lower(i);
    }
  },
});
const martialEffect = { k: 'jailOwners', kinds: ['military-base'] } as const;
const martial = withMeta(martialEffect, (g) => ({
  card: { category: 'action', id: 'courtMartial', effect: martialEffect },
  run: async () => { for (const o of g.owners(martialEffect.kinds)) { await g.sendToJail(o); if (g.over()) return; } },
}));
const standoffEffect = { k: 'stayOwners', kinds: ['chokepoint'] } as const;
const standoff: Def = (g) => ({
  card: { category: 'action', id: 'straitStandoff', effect: standoffEffect },
  run: async () => { for (const o of g.owners(standoffEffect.kinds)) { g.emit({ t: 'flag', player: o, flag: 'stay', active: true }); if (!g.silent) g.log({ k: 'straitStandoff', player: o }); } },
});
const fuelEffect = { k: 'extraStepsOwners', kinds: ['oil-company'] } as const;
const fuel: Def = (g) => ({
  card: { category: 'action', id: 'fuelSurplus', effect: fuelEffect },
  run: async () => { for (const o of g.owners(fuelEffect.kinds)) { g.moveMods[o].extraSteps = true; if (!g.silent) g.log({ k: 'fuelSurplus', player: o }); } },
});
const winds = (kinds: InvestmentTileKind[]): Def => (g) => ({
  card: { category: 'action', id: 'windsOfChange', effect: { k: 'shiftOwners', kinds } },
  run: async () => {
    for (const o of g.owners(kinds)) {
      const n = g.rnd(12) % g.board.count;
      g.move(o, (g.S.players[o].tile + (g.coin() ? n : g.board.count - n)) % g.board.count, 'jump');
    }
  },
});

// ---- Action: two players ----
const swap: Def = (g, pi) => ({
  card: { category: 'action', id: 'bodySwap', effect: { k: 'bodySwap' } },
  run: async () => {
    const others = g.alive().filter((o) => o !== pi);
    if (!others.length) return;
    const [o] = (await g.ask(pi, {
      k: 'pick', of: 'player', context: { reason: 'bodySwap' },
      items: others.map((i) => ({ index: i, tile: g.S.players[i].tile })), rule: { k: 'one' },
    })) as number[];
    const [a, b] = [g.S.players[pi].tile, g.S.players[o].tile];
    g.move(pi, b, 'jump'); g.move(o, a, 'jump');
    if (!g.silent) g.log({ k: 'bodySwap', player: pi, other: o });
  },
});
const meet: Def = (g, pi) => ({
  card: { category: 'action', id: 'waitForMe', effect: { k: 'waitForMe' } },
  run: async () => {
    const forwardDistance = (fromTile: number, toTile: number) => (toTile - fromTile + g.board.count) % g.board.count;
    const at = (x: number) => g.S.players[x].tile, me = at(pi);
    const near = (x: number) => Math.min(forwardDistance(me, at(x)), forwardDistance(at(x), me));
    const o = g.alive().filter((x) => x !== pi).sort((a, b) => near(a) - near(b))[0];
    if (o === undefined) return;
    const there = at(o), dir = forwardDistance(me, there) <= forwardDistance(there, me) ? 1 : -1, d = near(o);
    const first = Math.min(3, d), second = Math.min(3, d - first); // you walk up to 3, then they do
    if (first) g.move(pi, (me + dir * first + g.board.count) % g.board.count, 'jump');
    if (second) g.move(o, (there - dir * second + g.board.count) % g.board.count, 'jump');
    if (!g.silent) g.log({ k: 'waitForMe', player: pi, other: o, met: first + second === d });
  },
});
const blindDate: Def = (g, pi) => ({
  card: { category: 'action', id: 'blindDate', effect: { k: 'blindDate' } },
  run: async () => { g.moveMods[pi].blindDate = true; },
});
const runningMan: Def = (g, pi) => ({
  card: { category: 'action', id: 'runningMan', effect: { k: 'runningMan' } },
  run: async () => { const o = g.nearest(pi, 1); if (o >= 0) g.move(pi, (g.S.players[o].tile + 1) % g.board.count, 'jump'); },
});

// ---- Weather ----
const weatherStory = (id: NewsId, regions: RegionKey[]): Def => (g) => ({
  card: { category: 'weather', id, effect: { k: 'weather', regions } },
  run: async () => {
    for (const o of g.alive()) {
      const r = g.board.tileRegion(g.S.players[o].tile);
      if (r && regions.includes(r)) { g.moveMods[o].halfSteps = true; if (!g.silent) g.log({ k: 'weatherSlow', player: o }); }
    }
  },
});

function asLuck(draw: Def): Def {
  const deal: Def = (g, player) => {
    const story = draw(g, player);
    story.card.deck = 'luck';
    return story;
  };
  return draw.meta ? withMeta(draw.meta, deal) : deal;
}

const luckCards = [
  lostWallet, scratchCard, distantWill, insuranceAdjustment, luxuryScam, hushMoney, repairs,
  wedding, banquet, pickpocket, finders,
  another, worldTour, destination, swap, meet, blindDate, runningMan,
].map(asLuck);

export function buildLuckDeck(board: BoardRuntime): Def[] {
  return placesOn(board).length ? luckCards.slice() : luckCards.filter((draw) => draw.meta?.k !== 'jumpPlace');
}

export function buildNewsDeck(board: BoardRuntime): Def[] {
  const hasPlaces = placesOn(board).length > 0;
  const present = (kind: InvestmentTileKind) => board.tilesOfKind(kind).length > 0;
  const targeted = (kinds: InvestmentTileKind[], story: (targets: InvestmentTileKind[]) => Def) => {
    const targets = kinds.filter(present);
    return targets.length > 0 && story(targets);
  };
  const boom = (kinds: InvestmentTileKind[], up: NewsId, down: NewsId, vals: number[]) =>
    targeted(kinds, (targets) => boomStory(targets, up, down, vals));
  const weather = (id: NewsId, regions: RegionKey[]) => {
    const targets = regions.filter((region) => board.regions.includes(region));
    return targets.length > 0 && weatherStory(id, targets);
  };

  return [
    lostWallet, scratchCard, incentive, distantWill, insuranceAdjustment, luxuryScam, hushMoney, repairs,
    boom(['oil-company'], 'oilDiscovery', 'greenEnergy', [100, 150, 200]),
    boom(['transport-company'], 'touristSeason', 'offSeason', [50, 70, 90]),
    boom(['chokepoint'], 'cargoPeak', 'piracy', [60, 90, 120]),
    boom(['construction-company'], 'buildingBoom', 'housingBubble', [100, 150, 200]),
    boom(['military-base'], 'armsRace', 'tensions', [150, 250, 350]),
    targeted(['chokepoint', 'transport-company', 'construction-company', 'oil-company'], strike),
    wedding, banquet, pickpocket, finders,
    hasPlaces && olympics, board.regions.length > 0 && visas, investmentsOn(board).length > 0 && tour,
    another, worldTour, hasPlaces && destination,
    homecomingEffect.kinds.some(present) && homecoming,
    shoddyConstructionEffect.kinds.some(present) && shoddyConstruction,
    martialEffect.kinds.some(present) && martial,
    standoffEffect.kinds.some(present) && standoff,
    fuelEffect.kinds.some(present) && fuel,
    targeted(['media-organization', 'prison-island'], winds),
    swap, meet, blindDate, runningMan,
    weather('severeCold', ['japan-korea', 'russia', 'eastern-europe', 'north-atlantic']),
    weather('heatWave', ['oceania', 'africa', 'middle-east', 'south-asia']),
    weather('gale', ['southeast-asia', 'china', 'united-states', 'central-america']),
    weather('heavyRain', ['western-europe', 'south-america']),
  ].filter((story): story is Def => !!story);
}

export function getNewsMeta(deck: readonly Def[]): readonly NewsMeta[] {
  return deck.map((draw) => draw.meta ?? { k: 'other' });
}

export const LUCK = buildLuckDeck(resolveMatch({ mapId: 'core-44' }).board);
export const NEWS = buildNewsDeck(DEFAULT_MATCH.board);
export const NEWS_META = getNewsMeta(NEWS);
