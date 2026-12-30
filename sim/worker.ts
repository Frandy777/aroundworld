import { parentPort, workerData } from 'node:worker_threads';
import { PLAYER_DEFS } from '../src/shared/catalog.ts';
import { resolveMatch } from '../src/shared/match.ts';
import { setVisits } from './visits.ts';
import { Game, fresh } from '../src/worker/game.ts';
import { legalActions } from './actions.ts';
import { baselineAction } from './policy.ts';
import { deriveSeed, randomFrom, shuffle, withRandom } from './rng.ts';
import { answerAsk, simulationHost } from './engine.ts';
import { rolloutAction } from './rollout.ts';
import { Collector } from './telemetry.ts';
import type { DecisionProbe, GameTelemetry, Persona, SimConfig, WorkerCommand, WorkerJob, WorkerMessage } from './types.ts';

function gameLineup(config: SimConfig, gameIndex: number) {
  const playerCount = config.agents.length, blockIndex = Math.floor(gameIndex / playerCount);
  // Rotate lineup entries so custom lineups can use the same agent in multiple seats.
  const lineupIndices = config.agents.map((_, lineupIndex) => lineupIndex);
  const seatOrder = shuffle(lineupIndices, randomFrom(deriveSeed(deriveSeed(config.seed, 0), blockIndex)));
  const rotation = gameIndex % playerCount;
  const lineupBySeat = [...seatOrder.slice(rotation), ...seatOrder.slice(0, rotation)];
  const agentsBySeat = lineupBySeat.map((lineupIndex) => config.agents[lineupIndex]);
  const riggedDraws: number[] = [];
  if (new Set(config.agents).size > 1) {
    const baseTurnOrder = shuffle(lineupIndices, randomFrom(deriveSeed(deriveSeed(config.seed, 2), blockIndex)));
    // The opening roll consumes one pair per seat and sorts by ascending total.
    for (const lineupIndex of lineupBySeat) {
      const turnSlot = (baseTurnOrder.indexOf(lineupIndex) + rotation) % playerCount;
      riggedDraws.push(turnSlot + 1, turnSlot + 1);
    }
  }
  return { agentsBySeat, riggedDraws };
}

async function runGame(gameIndex: number): Promise<GameTelemetry> {
  const seed = deriveSeed(deriveSeed(config.seed, 1), gameIndex);
  const { agentsBySeat, riggedDraws } = gameLineup(config, gameIndex);
  const roundCap = config.settings.mode === 'endless' ? config.maxSimRounds : Infinity;
  const collector = new Collector(gameIndex, seed, agentsBySeat, roundCap, match, visits);
  const simulation = simulationHost({ emit: (event) => collector.emit(event), onTelemetry: (entry) => collector.onTelemetry(entry) });
  const checkpoint = fresh(PLAYER_DEFS.slice(0, agentsBySeat.length), config.settings, config.balanceOverride);
  checkpoint.riggedDraws = riggedDraws;
  const rng = randomFrom(deriveSeed(seed, 0));
  const game = new Game(simulation.host, checkpoint, { checkpointing: true, silent: true, rng, match });
  const policySeed = deriveSeed(seed, 1);
  let decisionIndex = 0;
  return withRandom(rng, async () => {
    try {
      simulation.track(game.run());
      let ask = await simulation.nextAsk();
      while (ask && !collector.capped) {
        const decisionSeed = deriveSeed(policySeed, decisionIndex++);
        const random = randomFrom(decisionSeed);
        const actions = legalActions(ask, game.S, random, match);
        const agent = agentsBySeat[ask.player];
        let answer = actions[0], probe: DecisionProbe | undefined;
        if (actions.length > 1) {
          if (agent === 'passive' || agent === 'random' || agent === 'greedy' || agent === 'cautious') {
            answer = baselineAction(agent, ask, game.S, actions, random, match);
          } else {
            const persona = agent.slice('rollout:'.length) as Persona;
            ({ answer, probe } = await rolloutAction(game, ask, actions, persona, config, deriveSeed(decisionSeed, 0)));
          }
        }
        collector.decision(ask, answer, actions.length, probe);
        answerAsk(game, ask, answer);
        ask = await simulation.nextAsk();
      }
      return collector.finish();
    } finally {
      game.dispose();
    }
  });
}

const port = parentPort;
if (!port) throw new Error('The simulation worker must run in a worker thread');
const { config, visits } = workerData as WorkerJob;
const match = resolveMatch(config.settings, config.balanceOverride);
setVisits(visits, match.board.key);

port.on('message', async (command: WorkerCommand) => {
  if ('done' in command) { port.close(); return; }
  const { gameIndex } = command;
  try {
    const game = await runGame(gameIndex);
    port.postMessage({ game } satisfies WorkerMessage);
  } catch (error) {
    const detail = (error instanceof Error ? error.stack ?? error.message : String(error))
      .replace(/data:text\/javascript;base64,[\w+/=]+/g, 'sim-worker.mjs');
    port.postMessage({ error: `Game ${gameIndex} failed: ${detail}` } satisfies WorkerMessage);
    port.close();
  }
});
