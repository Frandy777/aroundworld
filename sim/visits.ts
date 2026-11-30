import { TILE_COUNT, TILES, kindAt } from '../src/shared/data.ts';
import { NEWS } from '../src/worker/news.ts';

const startTile = kindAt('start');
const jailTile = kindAt('jail');
const places = TILES.filter((tile) => tile.type === 'city' || tile.type === 'special');
const newsCardChance = 1 / NEWS.length;
const dice = Array.from({ length: 11 }, (_, index) => {
  const steps = index + 2;
  const doubles = Number(steps % 2 === 0);
  return { steps, doubles: doubles / 36, singles: (6 - Math.abs(7 - steps) - doubles) / 36 };
});

interface Landing {
  tile: number;
  chance: number;
  jump?: number;
  jailed?: boolean;
  stops?: boolean;
}

const ordinaryLandings: Landing[][] = TILES.map((tile) => {
  switch (tile.kind) {
    case 'gojail': return [{ tile: tile.i, chance: 1, jump: jailTile, jailed: true }];
    case 'club': return [{ tile: tile.i, chance: 1, stops: true }];
    case 'news': return [
      { tile: tile.i, chance: 1 - 2 * newsCardChance },
      ...places.map(({ i }) => ({ tile: tile.i, chance: newsCardChance / places.length, jump: i })),
      // Approximate Homecoming as the active player making the Transport-owner jump.
      { tile: tile.i, chance: newsCardChance, jump: startTile },
    ];
    default: return [{ tile: tile.i, chance: 1 }];
  }
});

function stationaryDistribution(columns: number[][]) {
  let current = Array<number>(TILE_COUNT).fill(1 / TILE_COUNT);
  let next = Array<number>(TILE_COUNT).fill(0);
  for (let iteration = 0; iteration < 60; iteration++) {
    for (let to = 0; to < TILE_COUNT; to++) {
      const column = columns[to];
      let probability = 0;
      for (let from = 0; from < TILE_COUNT; from++) probability += column[from] * current[from];
      next[to] = probability;
    }
    const previous = current;
    current = next;
    next = previous;
  }
  return current;
}

function steadyStateVisits() {
  const land = () => new Float64Array(TILE_COUNT);
  const origins = TILES.map(() => ({ end: land(), land: land(), pass: land(), jailed: 0, stops: 0 }));
  const destinations = TILES.filter((tile) => tile.kind !== 'area51');
  const teleporters = TILES.filter((tile) => tile.kind === 'area51');

  for (const { i: origin } of TILES) {
    const row = origins[origin];
    let positions = land();
    positions[origin] = 1;
    for (let streak = 0; streak < 3; streak++) {
      const next = land();
      for (let from = 0; from < TILE_COUNT; from++) {
        const probability = positions[from];
        if (!probability) continue;
        if (streak === 2) {
          // On the third double the player goes to jail before taking any steps.
          row.end[jailTile] += probability / 6;
          row.jailed += probability / 6;
          row.stops += probability / 6;
        }
        for (const { steps, singles, doubles } of dice) {
          const rollAgain = streak < 2 ? probability * doubles : 0;
          const rollEnds = probability * singles;
          if (!rollAgain && !rollEnds) continue;
          const landed = (from + steps) % TILE_COUNT;
          for (let step = 1; step < steps; step++) row.pass[(from + step) % TILE_COUNT] += rollEnds + rollAgain;
          const teleported = TILES[landed].kind === 'area51';
          const exitCount = teleported ? destinations.length : 1;
          if (teleported) {
            // Each jump excludes the current Area 51. Conditional on exiting, all other kinds are equally likely.
            for (const { i } of teleporters) {
              const visits = (Number(i === landed) + 1 / exitCount) * (TILE_COUNT - 1) / TILE_COUNT;
              row.land[i] += (rollEnds + rollAgain) * visits;
            }
          }
          for (const { i } of teleported ? destinations : [TILES[landed]]) {
            for (const outcome of ordinaryLandings[i]) {
              const chance = outcome.chance / exitCount;
              const total = (rollEnds + rollAgain) * chance;
              row.land[outcome.tile] += total;
              const end = outcome.jump ?? outcome.tile;
              if (outcome.jump !== undefined && !outcome.jailed) row.land[end] += total;
              if (outcome.jailed) row.jailed += total;
              if (outcome.jailed || outcome.stops) {
                row.end[end] += total;
                row.stops += total;
              } else {
                row.end[end] += rollEnds * chance;
                next[end] += rollAgain * chance;
              }
            }
          }
        }
      }
      positions = next;
    }
  }

  const positions = stationaryDistribution(TILES.map((_, to) => origins.map((row) => row.end[to])));

  const landProb = land(), passProb = land();
  let jailRate = 0, skipRate = 0;
  for (const { i } of TILES) {
    const row = origins[i], chance = positions[i];
    jailRate += row.jailed * chance;
    skipRate += row.stops * chance;
    for (let tile = 0; tile < TILE_COUNT; tile++) {
      landProb[tile] += row.land[tile] * chance;
      passProb[tile] += row.pass[tile] * chance;
    }
  }
  // Each jail or party ending consumes a skipped round before the next active turn.
  const turnRate = 1 / (1 + skipRate);
  return { landProb: landProb.map((value) => value * turnRate), passProb: passProb.map((value) => value * turnRate), jailRate: jailRate * turnRate };
}

export const { landProb, passProb, jailRate } = steadyStateVisits();
