import { TILE_COUNT, TILES, kindAt } from '../../shared/data';
import { NEWS_META } from '../news';

const startTile = kindAt('start');
const jailTile = kindAt('jail');
const places = TILES.filter((tile) => tile.type === 'city' || tile.type === 'special-city');
const newsCardChance = 1 / NEWS_META.length;
const jumpPlaceCount = NEWS_META.filter((card) => card.k === 'jumpPlace').length;
const homecomingCount = NEWS_META.filter((card) => card.k === 'homecoming').length;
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

function landingOutcomes() {
  const ordinaryLandings: Landing[][] = TILES.map((tile) => {
    switch (tile.kind) {
      case 'go-to-jail': return [{ tile: tile.i, chance: 1, jump: jailTile, jailed: true }];
      case 'nightclub': return [{ tile: tile.i, chance: 1, stops: true }];
      case 'news-agency': return [
        { tile: tile.i, chance: 1 - (jumpPlaceCount + homecomingCount) * newsCardChance },
        ...places.map(({ i }) => ({ tile: tile.i, chance: jumpPlaceCount * newsCardChance / places.length, jump: i })),
        // Approximate Homecoming as the active player making the transport company owner jump.
        { tile: tile.i, chance: homecomingCount * newsCardChance, jump: startTile },
      ];
      default: return [{ tile: tile.i, chance: 1 }];
    }
  });
  const destinations = TILES.filter((tile) => tile.kind !== 'area-51');
  const teleporters = TILES.filter((tile) => tile.kind === 'area-51');
  const exits = destinations.flatMap(({ i }) => ordinaryLandings[i].map((outcome) => ({ ...outcome, chance: outcome.chance / destinations.length })));
  return TILES.map(({ i, kind }) => {
    if (kind !== 'go-to-jail' && kind !== 'nightclub' && kind !== 'news-agency' && kind !== 'area-51') return null;
    return {
      outcomes: (kind === 'area-51' ? exits : ordinaryLandings[i]).map(({ tile, chance, jump, jailed, stops }) => ({
        tile, chance, end: jump ?? tile, landsAgain: jump !== undefined && !jailed, jailed: !!jailed, stops: !!(jailed || stops),
      })),
      // Each jump excludes the current Area 51. Conditional on exiting, all other kinds are equally likely.
      teleportVisits: kind === 'area-51' ? teleporters.map((tile) => ({
        tile: tile.i, chance: (Number(tile.i === i) + 1 / destinations.length) * (TILE_COUNT - 1) / TILE_COUNT,
      })) : null,
    };
  });
}

function stationaryDistribution(columns: Float64Array[]) {
  let current = new Float64Array(TILE_COUNT).fill(1 / TILE_COUNT);
  let next = new Float64Array(TILE_COUNT);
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

export function steadyStateVisits() {
  const land = () => new Float64Array(TILE_COUNT);
  const origins = TILES.map(() => ({ end: land(), land: land(), pass: land(), jailed: 0, stops: 0 }));
  const landings = landingOutcomes();

  for (const { i: origin } of TILES) {
    const row = origins[origin], { land: landedVisits, pass: passedVisits, end: endedVisits } = row;
    let positions = land();
    positions[origin] = 1;
    for (let streak = 0; streak < 3; streak++) {
      const next = land();
      const finalRoll = streak === 2;
      for (let from = 0; from < TILE_COUNT; from++) {
        const probability = positions[from];
        if (!probability) continue;
        if (finalRoll) {
          // On the third double the player goes to jail before taking any steps.
          endedVisits[jailTile] += probability / 6;
          row.jailed += probability / 6;
          row.stops += probability / 6;
        }
        for (let roll = 0; roll < dice.length; roll++) {
          const { steps, singles, doubles } = dice[roll];
          const rollAgain = finalRoll ? 0 : probability * doubles;
          const rollEnds = probability * singles;
          if (!rollAgain && !rollEnds) continue;
          const unwrapped = from + steps;
          const landed = unwrapped < TILE_COUNT ? unwrapped : unwrapped - TILE_COUNT;
          const rollTotal = rollEnds + rollAgain;
          for (let tile = from + 1; tile < Math.min(unwrapped, TILE_COUNT); tile++) passedVisits[tile] += rollTotal;
          if (unwrapped >= TILE_COUNT) for (let tile = 0; tile < landed; tile++) passedVisits[tile] += rollTotal;
          const landing = landings[landed];
          if (!landing) {
            landedVisits[landed] += rollTotal;
            endedVisits[landed] += rollEnds;
            if (rollAgain) next[landed] += rollAgain;
            continue;
          }
          const { outcomes, teleportVisits } = landing;
          if (teleportVisits) {
            for (const { tile, chance } of teleportVisits) landedVisits[tile] += rollTotal * chance;
          }
          // Keep contributions in board and card order for identical floating-point sums.
          for (let index = 0; index < outcomes.length; index++) {
            const { tile, chance, end, landsAgain, jailed, stops } = outcomes[index];
            const total = rollTotal * chance;
            landedVisits[tile] += total;
            if (landsAgain) landedVisits[end] += total;
            if (stops) {
              if (jailed) row.jailed += total;
              endedVisits[end] += total;
              row.stops += total;
            } else {
              endedVisits[end] += rollEnds * chance;
              if (rollAgain) next[end] += rollAgain * chance;
            }
          }
        }
      }
      positions = next;
    }
  }

  const positions = stationaryDistribution(TILES.map((_, to) => Float64Array.from(origins, (row) => row.end[to])));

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

export type VisitProbabilities = ReturnType<typeof steadyStateVisits>;

interface PrecomputedVisits {
  landProb: number[];
  passProb: number[];
  jailRate: number;
}

declare const __AW_PRECOMPUTED_VISITS__: PrecomputedVisits | undefined;

const precomputedVisits = typeof __AW_PRECOMPUTED_VISITS__ !== 'undefined' ? __AW_PRECOMPUTED_VISITS__ : undefined;

let cachedVisits: VisitProbabilities | null = precomputedVisits
  ? {
      landProb: Float64Array.from(precomputedVisits.landProb),
      passProb: Float64Array.from(precomputedVisits.passProb),
      jailRate: precomputedVisits.jailRate,
    }
  : null;

export function setVisits(visits: VisitProbabilities): void {
  cachedVisits = visits;
}

export function getVisits(): VisitProbabilities {
  return (cachedVisits ??= steadyStateVisits());
}
