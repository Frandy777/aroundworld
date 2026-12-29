import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { build } from 'esbuild';
import { resolveMatch } from '../src/shared/match.ts';
import type { GameTelemetry, SimConfig, WorkerCommand, WorkerJob, WorkerMessage } from './types.ts';

export async function runSimulations(
  config: SimConfig, progress: (finished: number, total: number) => void,
): Promise<GameTelemetry[]> {
  const output = await build({
    entryPoints: {
      worker: fileURLToPath(new URL('./worker.ts', import.meta.url)),
      visits: fileURLToPath(new URL('./visits.ts', import.meta.url)),
    },
    outdir: '.',
    bundle: true, format: 'esm', platform: 'node', write: false,
  });
  const bundle = (name: string) => {
    const file = output.outputFiles.find(({ path }) => basename(path) === `${name}.js`);
    if (!file) throw new Error(`Missing simulation bundle ${name}`);
    return `data:text/javascript;base64,${Buffer.from(file.contents).toString('base64')}`;
  };
  const code = new URL(bundle('worker'));
  // Visit probabilities depend only on the board and news deck, so compute them once per batch.
  const { steadyStateVisits } = await import(bundle('visits')) as typeof import('./visits.ts');
  const match = resolveMatch(config.settings, config.balanceOverride);
  const visits = steadyStateVisits(match.board);
  const workerCount = Math.min(config.games, config.workers);
  const workers: Worker[] = [];
  const games: GameTelemetry[] = [];
  let nextGameIndex = 0, finished = 0;
  try {
    await Promise.all(Array.from({ length: workerCount }, (_, workerIndex) => new Promise<void>((resolve, reject) => {
      const workerData: WorkerJob = { config, visits };
      const worker = new Worker(code, { workerData });
      workers.push(worker);
      let assignedGameIndex: number | null = null;
      const assignGame = () => {
        assignedGameIndex = nextGameIndex < config.games ? nextGameIndex++ : null;
        const command: WorkerCommand = assignedGameIndex === null ? { done: true } : { gameIndex: assignedGameIndex };
        worker.postMessage(command);
      };
      worker.on('message', (message: WorkerMessage) => {
        if ('error' in message) { reject(new Error(message.error)); return; }
        const { game } = message;
        if (game.gameIndex !== assignedGameIndex) {
          reject(new Error(`Worker ${workerIndex} returned unexpected game ${game.gameIndex}`));
          return;
        }
        // Aggregate in game order regardless of which worker finishes first.
        games[game.gameIndex] = game;
        assignGame();
        progress(++finished, config.games);
      });
      worker.once('error', reject);
      worker.once('exit', (exitCode) => {
        if (exitCode !== 0) reject(new Error(`Worker ${workerIndex} exited with code ${exitCode}`));
        else if (assignedGameIndex !== null) reject(new Error(`Worker ${workerIndex} exited before returning game ${assignedGameIndex}`));
        else resolve();
      });
      assignGame();
    })));
    if (finished !== config.games) throw new Error(`Workers returned ${finished} of ${config.games} games`);
    return games;
  } finally {
    await Promise.allSettled(workers.map((worker) => worker.terminate()));
  }
}
