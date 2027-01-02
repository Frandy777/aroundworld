import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { economyMarkdown, simulateEconomy } from '../sim/economy-sim.ts';

const help = `Usage: npm run econ:sim -- [options]

  --runs N         Independent simulations (default 100)
  --rounds N       Rounds per run (default 60)
  --players N      Players per run (default 4)
  --seed N         Random seed (default 1)
  --modules CSV    Enabled modules (default macro,industry,monetary,stock)
  --start-cash N   Initial cash per player (default 15000)
  --out DIR        Write econ.json and econ.md here (default /tmp/aw-econ)
  --quiet          Suppress progress output
  --help           Show this help
`;

async function main() {
  const { values } = parseArgs({
    options: {
      runs: { type: 'string', default: '100' }, rounds: { type: 'string', default: '60' },
      players: { type: 'string', default: '4' }, seed: { type: 'string', default: '1' },
      modules: { type: 'string', default: 'macro,industry,monetary,stock' },
      'start-cash': { type: 'string', default: '15000' }, out: { type: 'string', default: '/tmp/aw-econ' },
      quiet: { type: 'boolean' }, help: { type: 'boolean' },
    },
  });
  if (values.help) return process.stdout.write(help);
  const integer = (key, minimum = 1) => {
    const value = Number(values[key]);
    if (!values[key].trim() || !Number.isSafeInteger(value) || value < minimum) throw new Error(`--${key} must be an integer >= ${minimum}`);
    return value;
  };
  const modules = values.modules.split(',').map((id) => id.trim());
  const report = simulateEconomy({
    runs: integer('runs'), rounds: integer('rounds'), players: integer('players'), seed: integer('seed', 0),
    startCash: integer('start-cash', 0), modules,
  });
  await mkdir(values.out, { recursive: true });
  await writeFile(join(values.out, 'econ.json'), JSON.stringify(report, null, 2) + '\n');
  await writeFile(join(values.out, 'econ.md'), economyMarkdown(report));
  if (!values.quiet) process.stdout.write(`Conservation passed for ${report.conservation.checkedRounds} rounds. Reports in ${values.out}\n`);
}

try { await main(); }
catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
