import { parentPort, workerData } from 'node:worker_threads';
import { PLAYER_DEFS } from '../src/shared/data.ts';
import { Game, fresh } from '../src/worker/game.ts';
import { legalActions } from './actions.ts';
import { baselineAction } from './policy.ts';
import { deriveSeed, randomFrom, shuffle, withRandom } from './rng.ts';
import { answerAsk, simulationHost } from './engine.ts';
import { rolloutAction } from './rollout.ts';
import { Collector } from './telemetry.ts';
import type { AgentSpec, DecisionProbe, GameTelemetry, Persona, SimConfig, WorkerJob, WorkerMessage } from './types.ts';

function seatAgents(config: SimConfig, gameIndex: number): AgentSpec[] {
  const playerCount = config.agents.length, blockIndex = Math.floor(gameIndex / playerCount);
  const agents = shuffle(config.agents, randomFrom(deriveSeed(deriveSeed(config.seed, 0), blockIndex)));
  const rotation = gameIndex % playerCount;
  return [...agents.slice(rotation), ...agents.slice(0, rotation)];
}

async function runGame(config: SimConfig, gameIndex: number): Promise<GameTelemetry> {
  const seed = deriveSeed(deriveSeed(config.seed, 1), gameIndex);
  const agentsBySeat = seatAgents(config, gameIndex);
  const roundCap = config.settings.mode === 'endless' ? config.maxSimRounds : Infinity;
  const collector = new Collector(gameIndex, seed, agentsBySeat, roundCap);
  const simulation = simulationHost({ emit: (event) => collector.emit(event), onTelemetry: (entry) => collector.onTelemetry(entry) });
  const game = new Game(simulation.host, fresh(PLAYER_DEFS.slice(0, agentsBySeat.length), config.settings), { checkpointing: true, silent: true });
  const policySeed = deriveSeed(seed, 1);
  let decisionIndex = 0;
  return withRandom(randomFrom(deriveSeed(seed, 0)), async () => {
    try {
      simulation.track(game.run());
      let ask = await simulation.nextAsk();
      while (ask && !collector.capped) {
        const decisionSeed = deriveSeed(policySeed, decisionIndex++);
        const random = randomFrom(decisionSeed);
        const actions = legalActions(ask, game.S, random);
        const agent = agentsBySeat[ask.player];
        let answer = actions[0], probe: DecisionProbe | undefined;
        if (actions.length > 1) {
          if (agent === 'passive' || agent === 'random' || agent === 'greedy' || agent === 'cautious') {
            answer = baselineAction(agent, ask, game.S, actions, random);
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

async function runBatch({ config, workerIndex, workerCount }: WorkerJob): Promise<void> {
  for (let gameIndex = workerIndex; gameIndex < config.games; gameIndex += workerCount) {
    try {
      const game = await runGame(config, gameIndex);
      parentPort?.postMessage({ game } satisfies WorkerMessage);
    } catch (error) {
      const detail = (error instanceof Error ? error.stack ?? error.message : String(error))
        .replace(/data:text\/javascript;base64,[\w+/=]+/g, 'sim-worker.mjs');
      parentPort?.postMessage({ error: `Game ${gameIndex} failed: ${detail}` } satisfies WorkerMessage);
      return;
    }
  }
}

if (!parentPort) throw new Error('The simulation worker must run in a worker thread');
await runBatch(workerData as WorkerJob);
