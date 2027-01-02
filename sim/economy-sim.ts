import {
  accountsForCashSource, applyEconomyEvent, createEconomy, ledgerResidual, playerAccount, playerEconomyNetWorth,
  recordBoardSignal, resolveEconomyConfig, stepEconomyRound,
  type BoardSignal, type EconomyConfig, type EconomyModuleId, type EconomyTransition, type MacroIndicators,
} from '../src/shared/economy/index.ts';
import { deriveSeed, randomFrom } from './rng.ts';

interface SimulationOptions {
  runs: number;
  rounds: number;
  players: number;
  seed: number;
  modules: readonly EconomyModuleId[];
  startCash: number;
}

const metrics = ['moneySupply', 'gdp', 'cpi', 'policyRateBps', 'totalDebt', 'gini'] as const;
type Metric = typeof metrics[number];
interface City { tile: number; owner: number; level: number }
interface Conservation { checkedRounds: number; totalResidual: number; maxPlayerResidual: number }

function simulateRun(options: SimulationOptions, config: EconomyConfig, run: number, samples: MacroIndicators[][], conservation: Conservation) {
  const rng = randomFrom(deriveSeed(options.seed, run));
  const playerCash = Array<number>(options.players).fill(options.startCash);
  const propertyValue = playerCash.map(() => 0), alivePlayers = playerCash.map((_, player) => player);
  const cities: City[] = [];
  const state = createEconomy(config, playerCash);
  if (!state) throw new Error('Select at least one economy module');

  const apply = ({ events, cashTransfers }: EconomyTransition) => {
    for (const event of events) applyEconomyEvent(state, event);
    for (const { player, delta } of cashTransfers) playerCash[player] += delta;
  };
  const signal = (activity: BoardSignal) => apply(recordBoardSignal(state, activity));

  for (let round = 1; round <= options.rounds; round++) {
    const cash = (player: number, delta: number, category: string, tile: number) => {
      const [from, to] = accountsForCashSource(category, player, delta);
      playerCash[player] += delta;
      signal({ k: 'cashFlow', posting: { from, to, amount: Math.abs(delta), category, round, tile } });
    };
    for (const player of alivePlayers) {
      if (rng() < 0.15) cash(player, 2000, 'startPass', 0);
      // Synthetic city IDs and costs keep the workload independent of any map or tile catalog.
      if (rng() < 0.14) {
        const cost = 800 + 200 * Math.floor(rng() * 9);
        if (playerCash[player] >= cost) {
          const tile = cities.length + 1;
          cities.push({ tile, owner: player, level: 0 });
          cash(player, -cost, 'propertyBuy', tile);
          propertyValue[player] += cost;
          signal({ k: 'propertyBought', player, tile, tileType: 'city', cost, round });
        }
      }
      if (rng() < 0.18) {
        const city = cities.find((city) => city.owner === player && city.level < 3);
        const cost = 500;
        if (city && playerCash[player] >= cost) {
          cash(player, -cost, 'propertyUpgrade', city.tile);
          propertyValue[player] += cost;
          city.level++;
          signal({ k: 'propertyUpgraded', player, tile: city.tile, region: null, cost, level: city.level, round });
        }
      }
      if (cities.length && rng() < 0.4) {
        const { tile, owner, level } = cities[Math.floor(rng() * cities.length)];
        const amount = Math.min(playerCash[player], 100 * (1 + level));
        if (owner !== player && amount) {
          playerCash[player] -= amount;
          playerCash[owner] += amount;
          signal({ k: 'cashFlow', posting: {
            from: playerAccount(player), to: playerAccount(owner), amount, category: 'cityRent', round, tile,
          } });
          signal({ k: 'rentPaid', payer: player, recipient: owner, tile, amount, round });
        }
      }
      if (rng() < 0.1) {
        const amount = Math.round(playerCash[player] * 0.02);
        if (amount) {
          cash(player, -amount, 'taxPercentage', 0);
          signal({ k: 'taxPaid', player, tile: 0, amount, round });
        }
      }
    }
    const playerNetWorth = playerCash.map((value, player) => value + propertyValue[player] + playerEconomyNetWorth(state, player));
    apply(stepEconomyRound(state, { round, playerCash, playerNetWorth, alivePlayers }, rng));
    const { totalResidual, maxPlayerResidual } = ledgerResidual(state.ledger, playerCash);
    conservation.checkedRounds++;
    conservation.totalResidual = Math.max(conservation.totalResidual, Math.abs(totalResidual));
    conservation.maxPlayerResidual = Math.max(conservation.maxPlayerResidual, maxPlayerResidual);
    if (totalResidual !== 0 || maxPlayerResidual !== 0) {
      throw new Error(`Conservation failed in run ${run + 1}, round ${round} (total ${totalResidual}, player ${maxPlayerResidual})`);
    }
    samples[round - 1].push(state.indicators);
  }
}

function summarize(values: number[]) {
  values.sort((a, b) => a - b);
  const percentile = (fraction: number) => {
    const index = (values.length - 1) * fraction, lower = Math.floor(index);
    return values[lower] + (values[Math.ceil(index)] - values[lower]) * (index - lower);
  };
  return { mean: values.reduce((sum, value) => sum + value, 0) / values.length, p10: percentile(0.1), p90: percentile(0.9) };
}

export function simulateEconomy(options: SimulationOptions) {
  const config = resolveEconomyConfig({ modules: options.modules });
  if (!config) throw new Error('Select at least one economy module');
  const conservation = { checkedRounds: 0, totalResidual: 0, maxPlayerResidual: 0 };
  const samples = Array.from({ length: options.rounds }, (): MacroIndicators[] => []);
  for (let run = 0; run < options.runs; run++) simulateRun(options, config, run, samples, conservation);
  const rounds = samples.map((sample, index) => {
    const summary = {} as Record<Metric, ReturnType<typeof summarize>>;
    for (const metric of metrics) summary[metric] = summarize(sample.map((indicators) => indicators[metric]));
    return { round: index + 1, ...summary };
  });
  return {
    config: { ...options, modules: config.modules },
    conservation: { ok: true, ...conservation },
    rounds,
  };
}

export function economyMarkdown({ config, conservation, rounds }: ReturnType<typeof simulateEconomy>): string {
  const lines = [
    '# Economy Monte Carlo', '',
    `${config.runs} runs · ${config.rounds} rounds · ${config.players} players · starting cash ${config.startCash} · seed ${config.seed}`,
    '', `Modules in order — ${config.modules.join(', ')}`, '',
    `Conservation passed in all ${conservation.checkedRounds} rounds across runs. Total residual ${conservation.totalResidual}, maximum player residual ${conservation.maxPlayerResidual}.`,
    '', 'Each cell shows mean / p10 / p90.', '',
    `| Round | ${metrics.join(' | ')} |`, `| ---: | ${metrics.map(() => '---:').join(' | ')} |`,
  ];
  for (const row of rounds) {
    const cells = metrics.map((metric) => {
      const { mean, p10, p90 } = row[metric];
      return [mean, p10, p90].map((value) => Number(value.toFixed(metric === 'gini' ? 4 : 2))).join(' / ');
    });
    lines.push(`| ${row.round} | ${cells.join(' | ')} |`);
  }
  return lines.join('\n') + '\n';
}
