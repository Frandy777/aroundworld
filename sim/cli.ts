import { mkdir, writeFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { buildReport, markdownReport } from './report.ts';
import { runSimulations } from './runner.ts';
import { BASELINES, PERSONAS, type AgentSpec, type BalanceReport, type SimConfig } from './types.ts';

const DEFAULT_AGENTS = 'rollout:rational,cautious,greedy,random';
const DEFAULT_WORKERS = Math.min(4, availableParallelism());
const DEFAULT_OUTPUT_DIRECTORY = '/tmp/aw-balance';
const DEFAULT_ROUNDS = 200;
const DEFAULT_MAX_SIM_ROUNDS = 300;
const DEFAULT_HORIZON_ROUNDS = 13;
const DEFAULT_MAX_ROLLOUT_STEPS = 600;
const HELP = `Aroundworld Monte Carlo and balance telemetry

Usage
  npm run balance -- [options]
  node scripts/balance.mjs [options]

Options
  --games N                   Number of games (default 20)
  --seed N                    Unsigned 32-bit seed (default 1)
  --workers N                 Parallel workers (default ${DEFAULT_WORKERS})
  --mode limited|endless      Game mode (default limited)
  --rounds N                  Limited-game rounds (default ${DEFAULT_ROUNDS})
  --max-sim-rounds N          Endless-game observation cap (default ${DEFAULT_MAX_SIM_ROUNDS})
  --agents SPEC,SPEC[,SPEC]   Two to four agent specs (default ${DEFAULT_AGENTS})
  --rollouts-per-action N     CRN samples per candidate (default 6)
  --horizon-rounds N          Lookahead rounds (default ${DEFAULT_HORIZON_ROUNDS}, about one lap)
  --max-rollout-steps N       Answer cap per trajectory (default ${DEFAULT_MAX_ROLLOUT_STEPS})
  --out DIR                   Write balance.json and balance.md (default ${DEFAULT_OUTPUT_DIRECTORY})
  --quiet                     Suppress timing and progress on stderr
  --help                      Show this help

Agent specs
  ${BASELINES.join(', ')}, ${PERSONAS.map((persona) => `rollout:${persona}`).join(', ')}

Aliases
  --rollouts, --horizon, --max-rounds, --out-dir
`;

function integer(value: string | undefined, fallback: number, option: string, minimum = 1, maximum = Number.MAX_SAFE_INTEGER): number {
  if (value === undefined) return fallback;
  const result = Number(value);
  if (!value.trim() || !Number.isSafeInteger(result) || result < minimum || result > maximum) {
    throw new Error(`--${option} must be an integer from ${minimum} to ${maximum}`);
  }
  return result;
}

function* jsonReport({ schemaVersion, config, summary, games }: BalanceReport): Generator<string> {
  // Large batches can exceed the maximum JavaScript string size if serialized in one call.
  const header = JSON.stringify({ schemaVersion, config, summary }, null, 2);
  yield header.slice(0, -2) + ',\n  "games": [\n';
  for (const [index, game] of games.entries()) {
    yield '    ' + JSON.stringify(game) + (index + 1 < games.length ? ',\n' : '\n');
  }
  yield '  ]\n}\n';
}

export async function main(args: string[] = process.argv.slice(2)): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      games: { type: 'string' }, seed: { type: 'string' }, workers: { type: 'string' }, mode: { type: 'string' }, rounds: { type: 'string' },
      'max-sim-rounds': { type: 'string' }, 'max-rounds': { type: 'string' }, agents: { type: 'string' },
      'rollouts-per-action': { type: 'string' }, rollouts: { type: 'string' }, 'horizon-rounds': { type: 'string' }, horizon: { type: 'string' },
      'max-rollout-steps': { type: 'string' }, out: { type: 'string' }, 'out-dir': { type: 'string' },
      quiet: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) { process.stdout.write(HELP); return; }
  const specs = (values.agents ?? DEFAULT_AGENTS).split(',').map((agent) => agent.trim());
  const validAgents = new Set<string>([...BASELINES, ...PERSONAS.map((persona) => `rollout:${persona}`)]);
  if (specs.length < 2 || specs.length > 4 || !specs.every((spec) => validAgents.has(spec))) {
    throw new Error('--agents must contain two to four valid agent specs (see --help)');
  }
  const mode = values.mode ?? 'limited';
  if (mode !== 'limited' && mode !== 'endless') throw new Error('--mode must be limited or endless');
  const config: SimConfig = {
    games: integer(values.games, 20, 'games'), seed: integer(values.seed, 1, 'seed', 0, 0xffffffff),
    workers: integer(values.workers, DEFAULT_WORKERS, 'workers'),
    settings: { mode, rounds: integer(values.rounds, DEFAULT_ROUNDS, 'rounds') },
    agents: specs as AgentSpec[],
    maxSimRounds: integer(values['max-sim-rounds'] ?? values['max-rounds'], DEFAULT_MAX_SIM_ROUNDS, 'max-sim-rounds'),
    rolloutsPerAction: integer(values['rollouts-per-action'] ?? values.rollouts, 6, 'rollouts-per-action'),
    horizonRounds: integer(values['horizon-rounds'] ?? values.horizon, DEFAULT_HORIZON_ROUNDS, 'horizon-rounds'),
    maxRolloutSteps: integer(values['max-rollout-steps'], DEFAULT_MAX_ROLLOUT_STEPS, 'max-rollout-steps'),
  };
  const outputDirectory = resolve(values.out ?? values['out-dir'] ?? DEFAULT_OUTPUT_DIRECTORY);
  const startedAt = performance.now();
  let lastProgressAt = startedAt;
  const games = await runSimulations(config, (finished, total) => {
    if (values.quiet) return;
    const now = performance.now();
    if (finished < total && now - lastProgressAt < 1000) return;
    lastProgressAt = now;
    const seconds = (now - startedAt) / 1000;
    process.stderr.write(`${finished}/${total} games · ${seconds.toFixed(2)} s · ${(finished / seconds).toFixed(2)} games/s\n`);
  });
  const report = buildReport(config, games);
  await mkdir(outputDirectory, { recursive: true });
  await Promise.all([
    writeFile(join(outputDirectory, 'balance.json'), jsonReport(report)),
    writeFile(join(outputDirectory, 'balance.md'), markdownReport(report)),
  ]);
  const { summary } = report;
  process.stdout.write(`${summary.games} games, ${summary.games - summary.outcomes.truncated} completed, ${summary.outcomes.truncated} truncated. Cash residual ${summary.ledger.residual}.\n`);
}

if (import.meta.main) {
  try { await main(); }
  catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
