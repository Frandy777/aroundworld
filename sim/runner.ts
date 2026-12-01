import { readFile } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { build, type Plugin } from 'esbuild';
import type { GameTelemetry, SimConfig, WorkerJob, WorkerMessage } from './types.ts';
import type { VisitProbabilities } from './visits.ts';

const gamePath = fileURLToPath(new URL('../src/worker/game.ts', import.meta.url));
const engineValidation: Plugin = {
  name: 'simulation-engine-validation',
  setup(builder) {
    // Keep the production validator and fallback authoritative without changing the engine on disk.
    builder.onLoad({ filter: /game\.ts$/ }, async ({ path }) => {
      if (path !== gamePath) return;
      const source = await readFile(path, 'utf8');
      return {
        contents: source + '\nexport { check as simulationCheck, fallback as simulationFallback };\n',
        loader: 'ts', resolveDir: dirname(path),
      };
    });
  },
};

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
    plugins: [engineValidation],
  });
  const bundle = (name: string) => {
    const file = output.outputFiles.find(({ path }) => basename(path) === `${name}.js`);
    if (!file) throw new Error(`Missing simulation bundle ${name}`);
    return `data:text/javascript;base64,${Buffer.from(file.contents).toString('base64')}`;
  };
  const code = new URL(bundle('worker'));
  // Visit probabilities depend only on the board and news deck, so compute them once per batch.
  const { landProb, passProb, jailRate } = await import(bundle('visits')) as VisitProbabilities;
  const visits = { landProb, passProb, jailRate };
  const workerCount = Math.min(config.games, config.workers);
  const workers: Worker[] = [];
  const games: GameTelemetry[] = [];
  let finished = 0;
  try {
    await Promise.all(Array.from({ length: workerCount }, (_, workerIndex) => new Promise<void>((resolve, reject) => {
      const workerData: WorkerJob = { config, workerIndex, workerCount, visits };
      const worker = new Worker(code, { workerData });
      workers.push(worker);
      worker.on('message', (message: WorkerMessage) => {
        if ('error' in message) { reject(new Error(message.error)); return; }
        const { game } = message;
        if (games[game.gameIndex]) { reject(new Error(`Worker repeated game ${game.gameIndex}`)); return; }
        games[game.gameIndex] = game;
        progress(++finished, config.games);
      });
      worker.once('error', reject);
      worker.once('exit', (exitCode) => exitCode === 0 ? resolve() : reject(new Error(`Worker ${workerIndex} exited with code ${exitCode}`)));
    })));
    if (finished !== config.games) throw new Error(`Workers returned ${finished} of ${config.games} games`);
    return games;
  } finally {
    await Promise.allSettled(workers.map((worker) => worker.terminate()));
  }
}
