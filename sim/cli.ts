import { execFile } from 'node:child_process';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { basename, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { DEFAULT_MAP_ID, DLCS, MAPS, resolveMatch, ROUNDS_MAX, ROUNDS_MIN, validateMatchConfig, type DlcId, type MapId } from '../src/shared/match.ts';
import type { BalanceOverride } from '../src/shared/balance.ts';
import { balanceErrorMessage } from './balance-params.ts';
import { balanceParameterChanges, diffSummary, headlineHeaders, headlineMetrics, markdownDiff, readBalanceReport, type BalanceDiffInput } from './diff.ts';
import { boardPacing } from './measures.ts';
import { buildReport, markdownReport } from './report.ts';
import { runSimulations } from './runner.ts';
import { diffScorecards, evaluateScorecard, markdownScorecard, markdownTable, scorecardCounts } from './targets.ts';
import { BASELINES, isRolloutAgent, PERSONAS, STUDIES, type AgentSpec, type BalanceReport, type ReportMeta, type SimConfig, type Study } from './types.ts';

const DEFAULT_STUDY: Study = 'balance';
const DEFAULT_PLAYERS = 4;
const PROFILES = {
  quick: { games: 24, rolloutsPerAction: 8, finalistRollouts: 8, probeRollouts: 12 },
  standard: { games: 96, rolloutsPerAction: 16, finalistRollouts: 16, probeRollouts: 24 },
  confirm: { games: 192, rolloutsPerAction: 16, finalistRollouts: 16, probeRollouts: 24 },
};
const SUITES = {
  standard: ['balance', 'balance-3p', 'meta'],
  full: ['balance', 'balance-3p', 'meta', 'balance-2p', 'ladder'],
} as const;
const STUDY_LINEUPS: Record<Exclude<Study, 'balance'>, AgentSpec[]> = {
  meta: ['rollout:rational', 'rollout:averse', 'rollout:gambler', 'rollout:shark'],
  ladder: ['rollout:rational', 'cautious', 'greedy', 'random'],
};
const DEFAULT_WORKERS = Math.max(1, availableParallelism() - 1);
const DEFAULT_OUTPUT_DIRECTORY = '/tmp/aw-balance';
const DEFAULT_MAX_SIM_ROUNDS = 300;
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
  --profile quick|standard|confirm
                             Games/screening/finalist/probe defaults: 24/8/8/12, 96/16/16/24, 192/16/16/24
                             Standard is the default. Explicit options take precedence.
  --games N                   Number of games
  --seed N                    Unsigned 32-bit seed (default 1)
  --workers N                 Parallel workers (default ${DEFAULT_WORKERS})
  --map ID                    ${Object.keys(MAPS).join(' | ')} (default ${DEFAULT_MAP_ID})
  --dlcs CSV|none             DLC IDs (${Object.keys(DLCS).join(', ')}). Defaults to the map's required DLCs.
                             Use none or an empty string for no DLCs.
  --mode limited|endless      Game mode (default: map default; limited for world-92, endless for core-44)
  --rounds N                  Limited-game rounds (default: map-scaled, 200 for world-92, 95 for core-44)
  --max-sim-rounds N          Endless-game observation cap (default ${DEFAULT_MAX_SIM_ROUNDS})
  --rollouts-per-action N     Shared screening seeds for every candidate
  --finalist-rollouts N       Additional shared seeds for up to three finalists (0 skips refinement)
  --probe-rollouts N          Fresh shared decision probe seeds (0 reuses selection samples)
  --horizon-rounds N          Lookahead rounds (default: about one lap, 13 for world-92, 6 for core-44)
  --max-rollout-steps N       Answer cap per trajectory (default ${DEFAULT_MAX_ROLLOUT_STEPS})
  --params FILE.json          Apply a validated balance override for this run
  --override JSON             Apply an inline balance override (incompatible with --params and --sweep)
  --label NAME                Record a run label and default to ${DEFAULT_OUTPUT_DIRECTORY}/runs/<timestamp>-<label>
  --suite standard|full       Standard runs 4p balance, 3p balance, and meta. Full adds 2p balance and ladder.
                             Both use the selected --mode (or the map's default mode).
                             Incompatible with --study, --agents, --players, --diff, and --sweep.
  --sweep FILE1.json,FILE2.json
                             Compare overlays on common seeds, running a default baseline if --vs is omitted.
                             Incompatible with --params, --override, --diff, and --suite.
  --out DIR                   Output directory (default ${DEFAULT_OUTPUT_DIRECTORY}, or derived from --label)
  --vs PATH                   Baseline report JSON, or a baseline suite directory with --suite
  --diff                      Print a diff of two existing reports and write diff.md if --out is supplied
  --quiet                     Suppress timing and progress on stderr
  --help                      Show this help

Agent specs
  ${BASELINES.join(', ')}, ${PERSONAS.map((persona) => `rollout:${persona}`).join(', ')}

Aliases
  --rollouts, --horizon, --max-rounds, --out-dir

Examples
  npm run balance -- --profile quick --params tuning.json --vs baseline/balance.json
  npm run balance -- --profile quick --override '{"economy":{"startCash":22000}}'
  npm run balance -- --profile quick --sweep rent.json,cash.json --label screening
  npm run balance -- --profile confirm --suite standard --params tuning.json --vs baseline-suite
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

function* jsonReport({ schemaVersion, config, meta, summary, games }: BalanceReport): Generator<string> {
  // Large batches can exceed the maximum JavaScript string size if serialized in one call.
  const header = JSON.stringify({ schemaVersion, config, meta, summary }, null, 2);
  yield header.slice(0, -2) + ',\n  "games": [\n';
  for (const [index, game] of games.entries()) {
    yield '    ' + JSON.stringify(game) + (index + 1 < games.length ? ',\n' : '\n');
  }
  yield '  ]\n}\n';
}

const execGit = promisify(execFile);
const repoDirectory = fileURLToPath(new URL('../', import.meta.url));

async function gitOutput(...args: string[]): Promise<string | null> {
  try {
    return (await execGit('git', args, { cwd: repoDirectory, timeout: 1500 })).stdout.trim();
  } catch {
    return null;
  }
}

type RunParameters = Pick<ReportMeta, 'paramsPath' | 'paramsOverrides' | 'balance'>;
type RunProvenance = Omit<ReportMeta, keyof RunParameters>;

async function readParameters(settings: SimConfig['settings'], path?: string, inlineOverride?: string): Promise<RunParameters> {
  const paramsPath = path === undefined ? null : resolve(path);
  try {
    const json = paramsPath === null ? inlineOverride : await readFile(paramsPath, 'utf8');
    const overrides = json === undefined ? undefined : JSON.parse(json) as BalanceOverride;
    const { balance } = resolveMatch(settings, overrides);
    return { paramsPath, paramsOverrides: overrides ?? null, balance };
  } catch (error) {
    const source = paramsPath === null ? 'Invalid --override' : `Cannot read balance parameters ${paramsPath}`;
    throw new Error(`${source}: ${balanceErrorMessage(error)}`);
  }
}

function slug(name: string, fallback: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-/, '').slice(0, 80).replace(/-$/, '') || fallback;
}

async function runStudy(
  config: SimConfig, meta: ReportMeta, outputDirectory: string, quiet: boolean, baseline?: BalanceDiffInput,
) {
  const startedAt = performance.now();
  let lastProgressAt = startedAt;
  const runConfig = { ...config, balanceOverride: meta.paramsOverrides ?? undefined };
  const games = await runSimulations(runConfig, (finished, total) => {
    if (quiet) return;
    const now = performance.now();
    if (finished < total && now - lastProgressAt < 1000) return;
    lastProgressAt = now;
    const seconds = (now - startedAt) / 1000;
    process.stderr.write(`${finished}/${total} games · ${seconds.toFixed(2)} s · ${(finished / seconds).toFixed(2)} games/s\n`);
  });
  const report = buildReport(runConfig, games, meta);
  await mkdir(outputDirectory, { recursive: true });
  await Promise.all([
    writeFile(join(outputDirectory, 'balance.json'), jsonReport(report)),
    writeFile(join(outputDirectory, 'balance.md'), markdownReport(report)),
  ]);
  const { summary } = report;
  process.stdout.write(`[${config.study}] ${summary.games} games, ${summary.games - summary.outcomes.truncated} completed, ${summary.outcomes.truncated} truncated. Cash residual ${summary.ledger.residual}.\n`);
  const diff = baseline ? markdownDiff(baseline, report) : null;
  if (baseline && diff) {
    const diffPath = join(outputDirectory, 'diff.md');
    await writeFile(diffPath, diff);
    process.stdout.write(`A/B diff · ${diffSummary(baseline, report)} · ${diffPath}\n`);
  }
  return { report, diff };
}

async function runSuite(
  suite: keyof typeof SUITES, config: SimConfig, meta: ReportMeta, outputDirectory: string, quiet: boolean,
  baselineDirectory: string | undefined,
): Promise<void> {
  const names = SUITES[suite];
  const baselinePath = (name: string) => baselineDirectory === undefined ? undefined : join(baselineDirectory, name, 'balance.json');
  await Promise.all(names.map(async (name) => {
    const path = baselinePath(name);
    if (path) await access(path).catch((error: Error) => { throw new Error(`Cannot access suite baseline ${path}: ${error.message}`); });
  }));
  const rows: string[][] = [], scorecards: string[] = [], diffs: string[] = [];
  for (const name of names) {
    const lineup = name === 'balance-2p' || name === 'balance-3p'
      ? resolveStudyAndAgents('balance', name === 'balance-2p' ? '2' : '3', undefined)
      : resolveStudyAndAgents(name, undefined, undefined);
    const path = baselinePath(name);
    const baseline = path ? await readBalanceReport(path) : undefined;
    const { report, diff } = await runStudy({ ...config, ...lineup }, meta, join(outputDirectory, name), quiet, baseline);
    const scorecard = evaluateScorecard(report);
    rows.push([`[${name}](${name}/balance.md)`, scorecardCounts(scorecard), ...headlineMetrics(report)]);
    scorecards.push(`## ${name}\n\n${markdownScorecard(scorecard, '###')}`);
    if (diff) diffs.push(`## ${name}\n\n${diff.slice(diff.indexOf('\n\n') + 2).trim().replace(/^#/gm, '##')}`);
  }
  const headers = headlineHeaders(resolveMatch(config.settings).board);
  const summaryPath = join(outputDirectory, 'summary.md');
  await writeFile(summaryPath, [
    '# Balance suite summary', markdownTable(['Study', 'Scorecard P/W/F', ...headers], rows), ...scorecards,
  ].join('\n\n') + '\n');
  if (diffs.length) await writeFile(join(outputDirectory, 'diff.md'), ['# Balance suite A/B diff', ...diffs].join('\n\n') + '\n');
  process.stdout.write(`Suite summary · ${summaryPath}\n`);
}

async function runSweep(
  sweep: string, config: SimConfig, provenance: RunProvenance, outputDirectory: string, quiet: boolean,
  baselinePath: string | undefined,
): Promise<void> {
  const paths = sweep.split(',').map((path) => path.trim());
  if (paths.some((path) => !path)) throw new Error('--sweep requires a comma-separated list of parameter JSON files');
  const candidates = await Promise.all(paths.map((path) => readParameters(config.settings, path)));
  const baseline = baselinePath !== undefined ? await readBalanceReport(baselinePath) : (await runStudy(
    config, { ...provenance, ...await readParameters(config.settings) }, join(outputDirectory, 'baseline'), quiet,
  )).report;
  const baselineScorecard = evaluateScorecard(baseline);
  const baselineName = baselinePath === undefined ? '[Baseline](baseline/balance.md)' : 'Baseline';
  const rows = [[baselineName, '—', scorecardCounts(baselineScorecard), '—', ...headlineMetrics(baseline)]];
  const usedSlugs = new Set(['baseline']);
  for (const [index, params] of candidates.entries()) {
    const stem = slug(basename(paths[index], extname(paths[index])), 'candidate');
    let name = stem;
    for (let suffix = 2; usedSlugs.has(name); suffix++) name = `${stem}-${suffix}`;
    usedSlugs.add(name);
    const { report } = await runStudy(config, { ...provenance, ...params }, join(outputDirectory, name), quiet, baseline);
    const scorecard = evaluateScorecard(report);
    const { regressions, resolved } = diffScorecards(baselineScorecard, scorecard);
    const changes = balanceParameterChanges(baseline, report);
    rows.push([`[${name}](${name}/diff.md)`, String(changes?.length ?? '—'), scorecardCounts(scorecard),
      `${regressions.length}/${resolved.length}`, ...headlineMetrics(report)]);
  }
  const sweepPath = join(outputDirectory, 'sweep.md');
  const headers = ['Candidate', 'Param changes', 'Scorecard P/W/F', 'Regressions/Resolved', ...headlineHeaders(resolveMatch(config.settings).board)];
  await writeFile(sweepPath, `# Balance parameter sweep\n\n${markdownTable(headers, rows)}\n`);
  process.stdout.write(`Sweep summary · ${sweepPath}\n`);
}

export async function main(args: string[] = process.argv.slice(2)): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      map: { type: 'string' }, dlcs: { type: 'string' },
      study: { type: 'string' }, players: { type: 'string' },
      games: { type: 'string' }, seed: { type: 'string' }, workers: { type: 'string' }, mode: { type: 'string' }, rounds: { type: 'string' },
      'max-sim-rounds': { type: 'string' }, 'max-rounds': { type: 'string' }, agents: { type: 'string' },
      'rollouts-per-action': { type: 'string' }, rollouts: { type: 'string' },
      'finalist-rollouts': { type: 'string' }, 'probe-rollouts': { type: 'string' },
      'horizon-rounds': { type: 'string' }, horizon: { type: 'string' },
      'max-rollout-steps': { type: 'string' }, out: { type: 'string' }, 'out-dir': { type: 'string' },
      params: { type: 'string' }, override: { type: 'string' }, label: { type: 'string' }, profile: { type: 'string' },
      suite: { type: 'string' }, sweep: { type: 'string' },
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
  const { suite, sweep, vs, params, override, label = null, quiet = false } = values;
  const profile = values.profile ?? 'standard';
  if (profile !== 'quick' && profile !== 'standard' && profile !== 'confirm') {
    throw new Error('--profile must be quick, standard, or confirm');
  }
  if (suite !== undefined && suite !== 'standard' && suite !== 'full') throw new Error('--suite must be standard or full');
  if (suite !== undefined) {
    const conflict = (['study', 'agents', 'players', 'sweep'] as const).find((option) => values[option] !== undefined);
    if (conflict) throw new Error(`--suite cannot be combined with --${conflict}`);
  }
  if (sweep !== undefined && params !== undefined) throw new Error('--sweep cannot be combined with --params');
  if (override !== undefined && params !== undefined) throw new Error('--override cannot be combined with --params');
  if (override !== undefined && sweep !== undefined) throw new Error('--override cannot be combined with --sweep');
  if (vs !== undefined && !vs.trim()) throw new Error(suite ? '--vs requires a baseline suite directory' : '--vs requires a baseline JSON path');
  if (label !== null && !label.trim()) throw new Error('--label requires a non-empty name');
  const defaults = PROFILES[profile];
  const { study, agents } = resolveStudyAndAgents(values.study, values.players, values.agents);
  const mapId = values.map ?? DEFAULT_MAP_ID;
  if (!Object.hasOwn(MAPS, mapId)) {
    throw new Error(`Invalid --map ${mapId} (expected ${Object.keys(MAPS).join(', ')})`);
  }
  const map = MAPS[mapId as MapId];
  const mode = values.mode ?? map.allowedModes[0];
  if (mode !== 'limited' && mode !== 'endless') throw new Error('--mode must be limited or endless');
  const csv = values.dlcs?.trim();
  const dlcs = csv === undefined ? undefined : !csv || csv === 'none' ? [] : csv.split(',').map((id) => id.trim());
  const baseMatch = validateMatchConfig({ mapId: mapId as MapId, mode, rounds: ROUNDS_MIN, dlcs: dlcs as DlcId[] | undefined });
  if (!baseMatch.ok) {
    const reason = baseMatch.reason === 'missingMapTag' ? 'DLC incompatible with map' : baseMatch.reason;
    throw new Error(`Invalid --map ${mapId} with --dlcs ${csv ?? '(default)'} and --mode ${mode}: ${reason}`);
  }
  const pacing = boardPacing(resolveMatch(baseMatch.settings).board);
  const defaultRounds = Math.max(ROUNDS_MIN, Math.min(ROUNDS_MAX, pacing.defaultLimitedRounds));
  const rounds = integer(values.rounds, defaultRounds, 'rounds', ROUNDS_MIN, ROUNDS_MAX);
  const match = validateMatchConfig({ ...baseMatch.settings, rounds });
  if (!match.ok) throw new Error(`Invalid --rounds ${rounds}: ${match.reason}`);
  const config: SimConfig = {
    study,
    games: integer(values.games, defaults.games, 'games'), seed: integer(values.seed, 1, 'seed', 0, 0xffffffff),
    workers: integer(values.workers, DEFAULT_WORKERS, 'workers'),
    settings: match.settings,
    agents,
    maxSimRounds: integer(values['max-sim-rounds'] ?? values['max-rounds'], DEFAULT_MAX_SIM_ROUNDS, 'max-sim-rounds'),
    rolloutsPerAction: integer(values['rollouts-per-action'] ?? values.rollouts, defaults.rolloutsPerAction, 'rollouts-per-action'),
    finalistRollouts: integer(values['finalist-rollouts'], defaults.finalistRollouts, 'finalist-rollouts', 0),
    probeRollouts: integer(values['probe-rollouts'], defaults.probeRollouts, 'probe-rollouts', 0),
    horizonRounds: integer(values['horizon-rounds'] ?? values.horizon, pacing.lapRounds, 'horizon-rounds'),
    maxRolloutSteps: integer(values['max-rollout-steps'], DEFAULT_MAX_ROLLOUT_STEPS, 'max-rollout-steps'),
  };
  const createdAt = new Date().toISOString();
  const timestamp = createdAt.slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
  const outputDirectory = resolve(outputArg ?? (label === null
    ? DEFAULT_OUTPUT_DIRECTORY : join(DEFAULT_OUTPUT_DIRECTORY, 'runs', `${timestamp}-${slug(label, 'run')}`)));
  const [gitSha, gitStatus] = await Promise.all([gitOutput('rev-parse', '--short', 'HEAD'), gitOutput('status', '--porcelain')]);
  const provenance: RunProvenance = { createdAt, label, gitSha, gitDirty: gitStatus === null ? null : gitStatus !== '' };
  if (sweep !== undefined) return runSweep(sweep, config, provenance, outputDirectory, quiet, vs);
  const meta = { ...provenance, ...await readParameters(config.settings, params, override) };
  if (suite !== undefined) return runSuite(suite, config, meta, outputDirectory, quiet, vs);
  const baseline = vs === undefined ? undefined : await readBalanceReport(vs);
  await runStudy(config, meta, outputDirectory, quiet, baseline);
}

if (import.meta.main) {
  try { await main(); }
  catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
