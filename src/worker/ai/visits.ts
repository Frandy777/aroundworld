import { DEFAULT_MATCH, type BoardRuntime } from '../../shared/match';
import { buildLuckDeck, buildNewsDeck, getNewsMeta, type NewsMeta } from '../news';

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

function landingOutcomes(board: BoardRuntime, newsMeta: readonly NewsMeta[], jailTile: number) {
  const { tiles, count } = board;
  const startTile = board.kindAt('start');
  const places = tiles.filter((tile) => tile.type === 'city' || tile.type === 'special-city');
  const luckMeta = board.kindAt('luck') >= 0 ? getNewsMeta(buildLuckDeck(board)) : [];
  const ordinaryLandings: Landing[][] = tiles.map((tile) => {
    switch (tile.kind) {
      case 'go-to-jail': return jailTile < 0 ? [{ tile: tile.i, chance: 1 }] : [{ tile: tile.i, chance: 1, jump: jailTile, jailed: true }];
      case 'nightclub': return [{ tile: tile.i, chance: 1, stops: true }];
      case 'news-agency':
      case 'luck': {
        const deck = tile.kind === 'luck' ? luckMeta : newsMeta;
        const cardChance = deck.length ? 1 / deck.length : 0;
        const jumpPlaceCount = places.length ? deck.filter((card) => card.k === 'jumpPlace').length : 0;
        const homecomingCount = startTile >= 0 ? deck.filter((card) => card.k === 'homecoming').length : 0;
        return [
          { tile: tile.i, chance: 1 - (jumpPlaceCount + homecomingCount) * cardChance },
          ...places.map(({ i }) => ({ tile: tile.i, chance: jumpPlaceCount * cardChance / places.length, jump: i })),
          // Approximate Homecoming as the active player making the transport company owner jump.
          ...(homecomingCount ? [{ tile: tile.i, chance: homecomingCount * cardChance, jump: startTile }] : []),
        ];
      }
      default: return [{ tile: tile.i, chance: 1 }];
    }
  });
  const destinations = tiles.filter((tile) => tile.kind !== 'area-51');
  const teleporters = tiles.filter((tile) => tile.kind === 'area-51');
  const exits = destinations.flatMap(({ i }) => ordinaryLandings[i].map((outcome) => ({ ...outcome, chance: outcome.chance / destinations.length })));
  return tiles.map(({ i, kind }) => {
    if (kind === 'area-51' && !destinations.length) return null;
    if (kind !== 'go-to-jail' && kind !== 'nightclub' && kind !== 'news-agency' && kind !== 'luck' && kind !== 'area-51') return null;
    return {
      outcomes: (kind === 'area-51' ? exits : ordinaryLandings[i]).map(({ tile, chance, jump, jailed, stops }) => ({
        tile, chance, end: jump ?? tile, landsAgain: jump !== undefined && !jailed, jailed: !!jailed, stops: !!(jailed || stops),
      })),
      // Each jump excludes the current Area 51. Conditional on exiting, all other kinds are equally likely.
      teleportVisits: kind === 'area-51' ? teleporters.map((tile) => ({
        tile: tile.i, chance: (Number(tile.i === i) + 1 / destinations.length) * (count - 1) / count,
      })) : null,
    };
  });
}

function stationaryDistribution(columns: Float64Array[]) {
  const count = columns.length;
  let current = new Float64Array(count).fill(1 / count);
  let next = new Float64Array(count);
  for (let iteration = 0; iteration < 60; iteration++) {
    for (let to = 0; to < count; to++) {
      const column = columns[to];
      let probability = 0;
      for (let from = 0; from < count; from++) probability += column[from] * current[from];
      next[to] = probability;
    }
    const previous = current;
    current = next;
    next = previous;
  }
  return current;
}

export function steadyStateVisits(board: BoardRuntime = DEFAULT_MATCH.board, newsMeta: readonly NewsMeta[] = getNewsMeta(buildNewsDeck(board))) {
  const { tiles, count } = board;
  const jailTile = board.kindAt('jail');
  const land = () => new Float64Array(count);
  const origins = tiles.map(() => ({ end: land(), land: land(), pass: land(), jailed: 0, stops: 0 }));
  const landings = landingOutcomes(board, newsMeta, jailTile);

  for (const { i: origin } of tiles) {
    const row = origins[origin], { land: landedVisits, pass: passedVisits, end: endedVisits } = row;
    let positions = land();
    positions[origin] = 1;
    for (let streak = 0; streak < 3; streak++) {
      const next = land();
      const finalRoll = streak === 2;
      for (let from = 0; from < count; from++) {
        const probability = positions[from];
        if (!probability) continue;
        if (finalRoll) {
          // On the third double the player goes to jail before taking any steps.
          endedVisits[jailTile >= 0 ? jailTile : from] += probability / 6;
          if (jailTile >= 0) {
            row.jailed += probability / 6;
            row.stops += probability / 6;
          }
        }
        for (let roll = 0; roll < dice.length; roll++) {
          const { steps, singles, doubles } = dice[roll];
          const rollAgain = finalRoll ? 0 : probability * doubles;
          const rollEnds = probability * singles;
          if (!rollAgain && !rollEnds) continue;
          const unwrapped = from + steps;
          const landed = unwrapped % count;
          const rollTotal = rollEnds + rollAgain;
          for (let tile = from + 1; tile < unwrapped; tile++) passedVisits[tile % count] += rollTotal;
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

  const positions = stationaryDistribution(tiles.map((_, to) => Float64Array.from(origins, (row) => row.end[to])));

  const landProb = land(), passProb = land();
  let jailRate = 0, skipRate = 0;
  for (const { i } of tiles) {
    const row = origins[i], chance = positions[i];
    jailRate += row.jailed * chance;
    skipRate += row.stops * chance;
    for (let tile = 0; tile < count; tile++) {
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

const visitsByBoard = new Map<string, VisitProbabilities>();
if (precomputedVisits) {
  visitsByBoard.set(DEFAULT_MATCH.board.key, {
    landProb: Float64Array.from(precomputedVisits.landProb),
    passProb: Float64Array.from(precomputedVisits.passProb),
    jailRate: precomputedVisits.jailRate,
  });
}

export function setVisits(visits: VisitProbabilities, boardKey = DEFAULT_MATCH.board.key): void {
  visitsByBoard.set(boardKey, visits);
}

export function getVisits(board = DEFAULT_MATCH.board, newsMeta?: readonly NewsMeta[]): VisitProbabilities {
  const cached = visitsByBoard.get(board.key);
  if (cached) return cached;
  const visits = steadyStateVisits(board, newsMeta);
  setVisits(visits, board.key);
  return visits;
}
