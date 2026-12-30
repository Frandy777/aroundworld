import { resolveMatch } from '../src/shared/match.ts';
import type { BalanceDiffInput } from './diff-input.ts';
import { boardPacing } from './measures.ts';

export type CheckStatus = 'pass' | 'warn' | 'fail';

export interface ScorecardCheck {
  name: string;
  value: string;
  target: string;
  status: CheckStatus;
}

export interface ScorecardAnomaly {
  description: string;
  priority: number;
}

export interface Scorecard {
  counts: Record<CheckStatus, number>;
  checks: ScorecardCheck[];
  anomalies: ScorecardAnomaly[];
}

const percent = (value: number) => `${(value * 100).toFixed(1)}%`;
const points = (value: number) => `${(value * 100).toFixed(1)} pp`;
const number = (value: number) => value.toLocaleString('en-US', { maximumFractionDigits: 2 });
const measured = (value: number | null | undefined): value is number => value != null;
const statusOrder: Record<CheckStatus, number> = { pass: 0, warn: 1, fail: 2 };

function balanceAnomalies({ tiles, subsystemRates }: BalanceDiffInput['summary']): ScorecardAnomaly[] {
  const anomalies: ScorecardAnomaly[] = [];
  for (const tile of tiles) {
    const { name, buyOpportunitiesPerGame, attributedRoi, earlyBuyerWinRateAdded, lowSampleEarlyBuyer, buyPickRate } = tile;
    if (buyOpportunitiesPerGame > 0 && attributedRoi !== null && (attributedRoi > 2 || attributedRoi < 0.25)) {
      anomalies.push({ description: `${name} attributed ROI ${number(attributedRoi)}× (target 0.25–2×)`,
        priority: Math.max(attributedRoi / 2 - 1, 1 - attributedRoi / 0.25) });
    }
    if (!lowSampleEarlyBuyer && earlyBuyerWinRateAdded !== null && Math.abs(earlyBuyerWinRateAdded) >= 0.12) {
      anomalies.push({ description: `${name} early-buyer win rate added ${points(earlyBuyerWinRateAdded)}`,
        priority: Math.abs(earlyBuyerWinRateAdded) / 0.12 - 1 });
    }
    if (buyOpportunitiesPerGame >= 0.5 && buyPickRate !== null && buyPickRate < 0.20) {
      anomalies.push({ description: `${name} bought on ${percent(buyPickRate)} of offers (${number(buyOpportunitiesPerGame)} offers/game)`,
        priority: 1 - buyPickRate / 0.20 });
    }
  }
  const subsystemPicks = [
    ['Voluntary mortgage', subsystemRates.voluntaryMortgageRate], ['Deposit placement', subsystemRates.depositPlacementRate],
    ['Redeem', subsystemRates.redeemRate], ['Mortgaged buyout', subsystemRates.mortgagedBuyoutRate], ['Military strike', subsystemRates.militaryStrikeRate],
    ['Media redraw', subsystemRates.redrawRate], ['Bail', subsystemRates.bailRate],
  ] as const;
  for (const [name, pickRate] of subsystemPicks) {
    if (pickRate !== null && (pickRate < 0.05 || pickRate > 0.95)) {
      anomalies.push({ description: `${name} picked on ${percent(pickRate)} of offers`,
        priority: 1 - Math.min(pickRate, 1 - pickRate) / 0.05 });
    }
  }
  return anomalies.sort((left, right) => right.priority - left.priority).slice(0, 10);
}

export function evaluateScorecard({ config, summary }: BalanceDiffInput): Scorecard {
  const { study, settings, agents } = config;
  const { fun, fairness, ledger, outcomes } = summary;
  const counts = { pass: 0, warn: 0, fail: 0 };
  const checks: ScorecardCheck[] = [];
  const add = (name: string, value: string, target: string, status: CheckStatus) => {
    checks.push({ name, value, target, status });
    counts[status]++;
  };
  const threshold = (name: string, value: number | null | undefined, pass: number, warn: number, display = percent) => {
    if (!measured(value)) return;
    const passes = pass > warn ? value >= pass : value <= pass;
    const warns = pass > warn ? value >= warn : value <= warn;
    add(name, display(value), `${pass > warn ? '≥' : '≤'} ${display(pass)}`, passes ? 'pass' : warns ? 'warn' : 'fail');
  };
  const completedGames = outcomes.lastSurvivor + outcomes.roundLimit;
  const byAgent = fairness.byAgent;
  const winRateGap = (first: number, second: number) => Number((first - second).toPrecision(15));
  if (ledger.residual !== undefined) {
    add('Cash ledger residual', number(ledger.residual), '0', ledger.residual === 0 ? 'pass' : 'fail');
  }
  threshold('Completion rate', summary.completionRate, 0.95, 0.85);
  if (study === 'ladder') {
    const rational = byAgent['rollout:rational']?.winRate, random = byAgent.random?.winRate;
    if (completedGames >= 20 && measured(rational) && measured(random)) {
      const separation = winRateGap(rational, random);
      add('Skill separation', points(separation), '≥ 15.0 pp', separation >= 0.15 ? 'pass' : separation > 0 ? 'warn' : 'fail');
    }
    return { counts, checks, anomalies: [] };
  }

  if (study === 'balance') {
    const rate = summary.firstBankruptcyGames / summary.games;
    const pacing = boardPacing(resolveMatch(settings).board);
    if (settings.mode === 'endless') {
      threshold('First bankruptcy rate', rate, 0.95, 0.80);
    } else if (settings.rounds >= pacing.limitedBankruptcyMinRounds) {
      add('First bankruptcy rate', percent(rate), '35.0–90.0%', rate >= 0.35 && rate <= 0.90 ? 'pass'
        : rate >= 0.20 && rate <= 0.98 ? 'warn' : 'fail');
    }
    threshold('Garbage time ratio', fun.garbageTimeRatio, 0.25, 0.35);
  }
  if (completedGames >= 20) {
    if (study === 'meta') {
      const rates = Object.values(byAgent).map((agent) => agent?.winRate).filter(measured);
      if (rates.length >= 2) {
        threshold('Playstyle win-rate spread', winRateGap(Math.max(...rates), Math.min(...rates)), 0.20, 0.30, points);
      }
    }
    const slotRates = fairness.byTurnOrderSlot.map((slot) => slot.winRate).filter(measured);
    if (slotRates.length) {
      threshold(study === 'meta' ? 'Turn-order control max deviation' : 'Turn-order max win-rate deviation',
        Math.max(...slotRates.map((rate) => Math.abs(winRateGap(rate, 1 / agents.length)))), 0.10, 0.15, points);
    }
  }
  if (study === 'balance') threshold('Lead changes/game', fun.leadChangesPerGame, 2, 1, number);
  threshold('No-brainer decision rate', fun.decisions.noBrainerRate, 0.45, 0.60);
  threshold('Close-call decision rate', fun.decisions.closeCallRate, 0.20, 0.12);
  if (study === 'balance') {
    threshold('Skipped turn rate', fun.skippedTurnRate, 0.12, 0.18);
    threshold('Active-passive turn rate', fun.activePassiveTurnRate, 0.55, 0.70);
  }
  return { counts, checks, anomalies: study === 'balance' ? balanceAnomalies(summary) : [] };
}

export function diffScorecards(baseline: Scorecard, candidate: Scorecard) {
  const previous = new Map(baseline.checks.map((check) => [check.name, check]));
  const regressions = [], resolved = [], remaining = [];
  for (const check of candidate.checks) {
    const before = previous.get(check.name);
    const change = { before, after: check };
    if (before && statusOrder[check.status] > statusOrder[before.status]) regressions.push(change);
    else if (check.status === 'pass' && before && before.status !== 'pass') resolved.push(change);
    else if (check.status !== 'pass') remaining.push(change);
  }
  return { regressions, resolved, remaining };
}

export function markdownTable(headers: string[], rows: (string | number)[][]): string {
  const row = (cells: (string | number)[]) =>
    `| ${cells.map((cell) => String(cell).replaceAll('|', '\\|').replace(/[\r\n]+/g, ' ')).join(' | ')} |`;
  return [row(headers), row(headers.map(() => '---')), ...rows.map(row)].join('\n');
}

export const scorecardCounts = ({ counts }: Scorecard) => `${counts.pass}/${counts.warn}/${counts.fail}`;

export function markdownScorecard(scorecard: Scorecard, heading = '##'): string {
  const { counts, checks, anomalies } = scorecard;
  return [
    `${heading} Design scorecard`,
    `${counts.pass} pass · ${counts.warn} warn · ${counts.fail} fail`,
    markdownTable(['Check', 'Observed', 'Pass target', 'Status'], checks.map(({ name, value, target, status }) =>
      [name, value, target, status])),
    'Top anomalies',
    anomalies.length ? anomalies.map(({ description }) => `- ${description}`).join('\n') : 'None flagged.',
  ].join('\n\n');
}

export function markdownScorecardDiff(baseline: Scorecard, candidate: Scorecard): string {
  const { regressions, resolved, remaining } = diffScorecards(baseline, candidate);
  const group = (title: string, changes: typeof regressions) => `### ${title}\n\n` + (changes.length
    ? changes.map(({ before, after }) => `- ${after.name} · ${before ? `${before.status} (${before.value})` : '—'} → ${after.status} (${after.value})`).join('\n')
    : 'None.');
  return [
    '## Scorecard & guardrail diff',
    `Baseline ${scorecardCounts(baseline)} → candidate ${scorecardCounts(candidate)} (pass/warn/fail).`,
    group('New regressions', regressions), group('Resolved alerts', resolved), group('Remaining alerts', remaining),
  ].join('\n\n');
}
