import { mkdir, writeFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { diffSummary, markdownDiff, readBalanceReport } from './diff.ts';
import { buildReport, markdownReport } from './report.ts';
import { runSimulations } from './runner.ts';
import { BASELINES, isRolloutAgent, PERSONAS, STUDIES, type AgentSpec, type BalanceReport, type SimConfig, type Study } from './types.ts';

const DEFAULT_STUDY: Study = 'balance';
const DEFAULT_PLAYERS = 4;
const DEFAULT_GAMES = 96;
const STUDY_LINEUPS: Record<Exclude<Study, 'balance'>, AgentSpec[]> = {
  meta: ['rollout:rational', 'rollout:averse', 'rollout:gambler', 'rollout:shark'],
  ladder: ['rollout:rational', 'cautious', 'greedy', 'random'],
};
const DEFAULT_WORKERS = Math.max(1, availableParallelism() - 1);
const DEFAULT_OUTPUT_DIRECTORY = '/tmp/aw-balance';
const DEFAULT_ROUNDS = 200;
const DEFAULT_MAX_SIM_ROUNDS = 300;
const DEFAULT_ROLLOUTS_PER_ACTION = 16;
const DEFAULT_FINALIST_ROLLOUTS = 16;
const DEFAULT_PROBE_ROLLOUTS = 24;
const DEFAULT_HORIZON_ROUNDS = 13;
const DEFAULT_MAX_ROLLOUT_STEPS = 600;
const HELP = `Aroundworld Monte Carlo simulation and evaluation

Usage
  npm run balance -- [options]
  node scripts/balance.mjs [options]
  npm run balance -- --diff BASELINE.json CANDIDATE.json [--out DIR]

Studies (--study)
  balance   Symmetric rational lineup for game balance, economy, tiles, pacing & tension (default)
  meta      All four rollout personas at equal depth for playstyle competitiveness & divergence
  ladder    Rollout rational vs cautious, greedy, random for AI strength & skill expression

Options
  --study NAME                ${STUDIES.join(' | ')} (default ${DEFAULT_STUDY}, or inferred from --agents)
  --players N                 Player count 2-4 for --study balance (default ${DEFAULT_PLAYERS})
  --agents SPEC,SPEC[,SPEC]   Custom 2-4 agent specs (must match --study if both are set)
  --games N                   Number of games (default ${DEFAULT_GAMES})
  --seed N                    Unsigned 32-bit seed (default 1)
  --workers N                 Parallel workers (default ${DEFAULT_WORKERS})
  --mode limited|endless      Game mode (default limited)
  --rounds N                  Limited-game rounds (default ${DEFAULT_ROUNDS})
  --max-sim-rounds N          Endless-game observation cap (default ${DEFAULT_MAX_SIM_ROUNDS})
  --rollouts-per-action N     Shared screening seeds for every candidate (default ${DEFAULT_ROLLOUTS_PER_ACTION})
  --finalist-rollouts N       Additional shared seeds for up to three finalists (default ${DEFAULT_FINALIST_ROLLOUTS}, 0 skips refinement)
  --probe-rollouts N          Fresh shared seeds for the selected action, runner-up, and distinct persona winners (default ${DEFAULT_PROBE_ROLLOUTS}, 0 reuses selection samples)
  --horizon-rounds N          Lookahead rounds (default ${DEFAULT_HORIZON_ROUNDS}, about one lap)
  --max-rollout-steps N       Answer cap per trajectory (default ${DEFAULT_MAX_ROLLOUT_STEPS})
  --out DIR                   Write balance.json and balance.md (default ${DEFAULT_OUTPUT_DIRECTORY})
  --vs BASELINE.json          Compare the simulation with a baseline and write diff.md to the output directory
  --diff                      Print a diff of two existing reports and write diff.md if --out is supplied
  --quiet                     Suppress timing and progress on stderr
  --help                      Show this help

Agent specs
  ${BASELINES.join(', ')}, ${PERSONAS.map((persona) => `rollout:${persona}`).join(', ')}

Aliases
  --rollouts, --horizon, --max-rounds, --out-dir
`;

function inferStudy(agents: readonly AgentSpec[]): Study {
  if (new Set(agents).size === 1) return 'balance';
  return agents.every(isRolloutAgent) ? 'meta' : 'ladder';
}

function resolveStudyAndAgents(studyArg: string | undefined, playersArg: string | undefined, agentsArg: string | undefined): { study: Study; agents: AgentSpec[] } {
  let explicitStudy: Study | undefined;
  if (studyArg !== undefined) {
    if (!(STUDIES as readonly string[]).includes(studyArg)) {
      throw new Error(`--study must be one of ${STUDIES.join(', ')}`);
    }
    explicitStudy = studyArg as Study;
  }
  if (agentsArg !== undefined) {
    if (playersArg !== undefined) throw new Error('--players cannot be combined with --agents');
    const specs = agentsArg.split(',').map((agent) => agent.trim());
    const validAgents = new Set<string>([...BASELINES, ...PERSONAS.map((persona) => `rollout:${persona}`)]);
    if (specs.length < 2 || specs.length > 4 || !specs.every((spec) => validAgents.has(spec))) {
      throw new Error('--agents must contain two to four valid agent specs (see --help)');
    }
    const agents = specs as AgentSpec[];
    const inferred = inferStudy(agents);
    if (explicitStudy && explicitStudy !== inferred) {
      const expectation = explicitStudy === 'balance'
        ? 'identical agents across all seats (symmetric lineup)'
        : explicitStudy === 'meta'
          ? 'at least two distinct rollout personas and no baselines'
          : 'at least two distinct agents including a baseline';
      throw new Error(`--study ${explicitStudy} requires ${expectation}; lineup [${agents.join(', ')}] belongs to --study ${inferred}`);
    }
    return { study: explicitStudy ?? inferred, agents };
  }
  const study = explicitStudy ?? DEFAULT_STUDY;
  if (study !== 'balance') {
    if (playersArg !== undefined) throw new Error('--players only applies to --study balance (pass --agents to customize meta or ladder)');
    return { study, agents: [...STUDY_LINEUPS[study]] };
  }
  const players = integer(playersArg, DEFAULT_PLAYERS, 'players', 2, 4);
  return { study, agents: Array.from({ length: players }, () => 'rollout:rational' as const) };
}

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
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      study: { type: 'string' }, players: { type: 'string' },
      games: { type: 'string' }, seed: { type: 'string' }, workers: { type: 'string' }, mode: { type: 'string' }, rounds: { type: 'string' },
      'max-sim-rounds': { type: 'string' }, 'max-rounds': { type: 'string' }, agents: { type: 'string' },
      'rollouts-per-action': { type: 'string' }, rollouts: { type: 'string' },
      'finalist-rollouts': { type: 'string' }, 'probe-rollouts': { type: 'string' },
      'horizon-rounds': { type: 'string' }, horizon: { type: 'string' },
      'max-rollout-steps': { type: 'string' }, out: { type: 'string' }, 'out-dir': { type: 'string' },
      vs: { type: 'string' }, diff: { type: 'boolean' }, quiet: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) { process.stdout.write(HELP); return; }
  const outputArg = values.out ?? values['out-dir'];
  if (values.diff) {
    const conflict = Object.keys(values).find((option) => !['diff', 'out', 'out-dir'].includes(option));
    if (conflict) throw new Error(`--diff cannot be combined with --${conflict}`);
    if (positionals.length !== 2) throw new Error('--diff requires exactly two paths: BASELINE.json CANDIDATE.json');
    const [baseline, candidate] = await Promise.all(positionals.map(readBalanceReport));
    const markdown = markdownDiff(baseline, candidate);
    if (outputArg !== undefined) {
      const outputDirectory = resolve(outputArg);
      await mkdir(outputDirectory, { recursive: true });
      await writeFile(join(outputDirectory, 'diff.md'), markdown);
    }
    process.stdout.write(markdown);
    return;
  }
  if (positionals.length) throw new Error('Positional paths require --diff');
  if (values.vs !== undefined && !values.vs.trim()) throw new Error('--vs requires a baseline JSON path');
  const { study, agents } = resolveStudyAndAgents(values.study, values.players, values.agents);
  const mode = values.mode ?? 'limited';
  if (mode !== 'limited' && mode !== 'endless') throw new Error('--mode must be limited or endless');
  const config: SimConfig = {
    study,
    games: integer(values.games, DEFAULT_GAMES, 'games'), seed: integer(values.seed, 1, 'seed', 0, 0xffffffff),
    workers: integer(values.workers, DEFAULT_WORKERS, 'workers'),
    settings: { mode, rounds: integer(values.rounds, DEFAULT_ROUNDS, 'rounds') },
    agents,
    maxSimRounds: integer(values['max-sim-rounds'] ?? values['max-rounds'], DEFAULT_MAX_SIM_ROUNDS, 'max-sim-rounds'),
    rolloutsPerAction: integer(values['rollouts-per-action'] ?? values.rollouts, DEFAULT_ROLLOUTS_PER_ACTION, 'rollouts-per-action'),
    finalistRollouts: integer(values['finalist-rollouts'], DEFAULT_FINALIST_ROLLOUTS, 'finalist-rollouts', 0),
    probeRollouts: integer(values['probe-rollouts'], DEFAULT_PROBE_ROLLOUTS, 'probe-rollouts', 0),
    horizonRounds: integer(values['horizon-rounds'] ?? values.horizon, DEFAULT_HORIZON_ROUNDS, 'horizon-rounds'),
    maxRolloutSteps: integer(values['max-rollout-steps'], DEFAULT_MAX_ROLLOUT_STEPS, 'max-rollout-steps'),
  };
  const outputDirectory = resolve(outputArg ?? DEFAULT_OUTPUT_DIRECTORY);
  const baseline = values.vs === undefined ? undefined : await readBalanceReport(values.vs);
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
  process.stdout.write(`[${config.study}] ${summary.games} games, ${summary.games - summary.outcomes.truncated} completed, ${summary.outcomes.truncated} truncated. Cash residual ${summary.ledger.residual}.\n`);
  if (baseline) {
    const diffPath = join(outputDirectory, 'diff.md');
    await writeFile(diffPath, markdownDiff(baseline, report));
    process.stdout.write(`A/B diff · ${diffSummary(baseline, report)} · ${diffPath}\n`);
  }
}

if (import.meta.main) {
  try { await main(); }
  catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
