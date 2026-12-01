import { randomFrom } from './rng.ts';
import type { ConfidenceInterval } from './types.ts';

export const MIN_TEST_GAMES = 10;
const NORMAL_CRITICAL_95 = 1.959963984540054;
const EPSILON = 2e-15;
const TINY = 1e-300;
const LANCZOS = [
  676.5203681218851, -1259.1392167224028, 771.3234287776531, -176.6150291621406,
  12.507343278686905, -0.13857109526572012, 9.984369578019572e-6, 1.5056327351493116e-7,
];
const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);
const probability = (value: number) => Math.max(0, Math.min(1, value));
const nonzero = (value: number) => Math.abs(value) < TINY ? (value < 0 ? -TINY : TINY) : value;
const sumSquares = (values: readonly number[]) => values.reduce((total, value) => total + value * value, 0);

export function sortedQuantile(sorted: readonly number[], fraction: number): number {
  const position = (sorted.length - 1) * fraction, lower = Math.floor(position);
  return sorted[lower] + (sorted[Math.ceil(position)] - sorted[lower]) * (position - lower);
}

export function wilsonCi95(wins: number, observations: number): ConfidenceInterval | null {
  if (!observations) return null;
  const z = NORMAL_CRITICAL_95, zSquared = z * z;
  const proportion = wins / observations;
  const denominator = 1 + zSquared / observations;
  const center = proportion + zSquared / (2 * observations);
  const margin = z * Math.sqrt((proportion * (1 - proportion) + zSquared / (4 * observations)) / observations);
  return { low: wins === 0 ? 0 : (center - margin) / denominator,
    high: wins === observations ? 1 : (center + margin) / denominator };
}

function lanczosSum(value: number): number {
  return LANCZOS.reduce((total, coefficient, index) => total + coefficient / (value + index), 0.99999999999980993);
}

function logGamma(value: number): number {
  if (value < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * value)) - logGamma(1 - value);
  const shifted = value + 6.5;
  return Math.log(Math.sqrt(2 * Math.PI) * lanczosSum(value)) + (value - 0.5) * Math.log(shifted) - shifted;
}

function logBeta(a: number, b: number): number {
  const larger = Math.max(a, b), smaller = Math.min(a, b);
  if (larger < 0.5) return logGamma(a) + logGamma(b) - logGamma(a + b);
  const shifted = larger + 6.5;
  // Combine the Lanczos log-gamma terms before subtraction to retain precision at large df.
  return logGamma(smaller) - smaller * Math.log(shifted) + smaller
    - (larger + smaller - 0.5) * Math.log1p(smaller / shifted)
    + Math.log(lanczosSum(larger) / lanczosSum(larger + smaller));
}

function betaFraction(a: number, b: number, x: number, complement: number): number {
  const initial = x > 0.5 ? (1 - b + (a + b) * complement) / (a + 1) : 1 - (a + b) * x / (a + 1);
  let c = 1, d = 1 / nonzero(initial), fraction = d;
  for (let step = 1; step <= 10000; step++) {
    const even = 2 * step;
    const term = step * (b - step) * x / ((a + even - 1) * (a + even));
    const dUpdate = term * d, cUpdate = term / c;
    const dScale = nonzero(1 + dUpdate), cScale = nonzero(1 + cUpdate);
    fraction *= cScale / dScale;
    const denominator = (a + even) * (a + even + 1);
    const ratio = (a + step) * (a + b + step) / denominator;
    // Compute 1 − ratio × x without subtracting nearly equal numbers near x = 1.
    const gap = x > 0.5 ? ((even + 1 - b) * a + step * (3 * step + 2 - b)) / denominator + ratio * complement
      : 1 - ratio * x;
    d = dScale / nonzero(gap + dUpdate);
    c = nonzero((gap + cUpdate) / cScale);
    const change = d * c;
    fraction *= change;
    if (Math.abs(change - 1) <= EPSILON) break;
  }
  return fraction;
}

function gammaUpper(shape: number, x: number): number {
  if (x === 0) return 1;
  if (x === Infinity) return 0;
  const shifted = shape + 6.5;
  const logKernel = shape < 0.5 || x < shifted / 2 ? shape * Math.log(x) - x - logGamma(shape)
    : shape * Math.log1p((x - shifted) / shifted) + (shifted - x)
      + 0.5 * Math.log(shifted) - Math.log(Math.sqrt(2 * Math.PI) * lanczosSum(shape));
  const kernel = Math.exp(logKernel);
  if (x < shape + 1) {
    let term = 1 / shape, series = term;
    for (let step = 1; step <= 10000; step++) {
      term *= x / (shape + step);
      series += term;
      if (term <= series * EPSILON) break;
    }
    return probability(1 - series * kernel);
  }
  let diagonal = x + 1 - shape, c = 1 / TINY, d = 1 / diagonal, fraction = d;
  for (let step = 1; step <= 10000; step++) {
    const numerator = step * (shape - step);
    diagonal += 2;
    d = 1 / nonzero(diagonal + numerator * d);
    c = nonzero(diagonal + numerator / c);
    const change = d * c;
    fraction *= change;
    if (Math.abs(change - 1) <= EPSILON) break;
  }
  return probability(kernel * fraction);
}

export function normalTwoSidedP(z: number): number {
  return gammaUpper(0.5, (z / Math.SQRT2) ** 2);
}

export function tTwoSidedP(t: number, df: number): number {
  if (!(df > 0) || Number.isNaN(t)) return NaN;
  if (df === Infinity) return normalTwoSidedP(t);
  if (t === 0) return 1;
  if (!Number.isFinite(t)) return 0;
  if (df === 1) return 2 * Math.atan2(1, Math.abs(t)) / Math.PI;
  const odds = (Math.abs(t) / Math.sqrt(df)) ** 2;
  const logDenominator = Number.isFinite(odds) ? Math.log1p(odds) : 2 * Math.log(Math.abs(t)) - Math.log(df);
  const x = 1 / (1 + odds), complement = Number.isFinite(odds) ? odds / (1 + odds) : 1;
  const a = df / 2, b = 0.5;
  const kernel = Math.exp(-a * logDenominator + b * Math.log(complement) - logBeta(a, b));
  return probability(complement > (b + 1) / (a + b + 2)
    ? kernel * betaFraction(a, b, x, complement) / a
    : 1 - kernel * betaFraction(b, a, complement, x) / b);
}

export function tCritical95(df: number): number {
  if (!(df > 0)) return NaN;
  if (df === 1) return 1 / Math.tan(Math.PI * 0.025);
  if (df >= 10000) {
    // The large-df quantile expansion avoids cancellation in the beta fraction near one.
    const z = NORMAL_CRITICAL_95;
    return z + ((z ** 3 + z) / 4 + (5 * z ** 5 + 16 * z ** 3 + 3 * z) / (96 * df)) / df;
  }
  let lower = NORMAL_CRITICAL_95, upper = 200;
  while (tTwoSidedP(upper, df) > 0.05 && Number.isFinite(upper)) upper *= 2;
  for (let step = 0; step < 60; step++) {
    const middle = lower + (upper - lower) / 2;
    if (tTwoSidedP(middle, df) > 0.05) lower = middle;
    else upper = middle;
  }
  return lower + (upper - lower) / 2;
}

export function chiSquareUpperP(statistic: number, df: number): number {
  if (!(statistic >= 0) || !(df > 0) || !Number.isFinite(df)) return NaN;
  return gammaUpper(df / 2, statistic / 2);
}

export function uniformityChiSquare(entries: readonly { count: number; weight?: number }[]): { statistic: number; df: number; pValue: number } | null {
  const positive = entries.map(({ count, weight = 1 }) => ({ count, weight })).filter(({ weight }) => weight > 0);
  const totalCount = sum(positive.map(({ count }) => count)), totalWeight = sum(positive.map(({ weight }) => weight));
  if (positive.length < 2 || totalCount === 0) return null;
  let statistic = 0;
  for (const { count, weight } of positive) {
    const expected = totalCount * weight / totalWeight;
    if (expected < 5) return null;
    statistic += (count - expected) ** 2 / expected;
  }
  const df = positive.length - 1;
  return { statistic, df, pValue: chiSquareUpperP(statistic, df) };
}

export interface RatioSample { num: number; den: number }

function ratioTotals(samples: readonly RatioSample[]) {
  let totalNum = 0, totalDen = 0, effectiveGames = 0;
  for (const { num, den } of samples) {
    totalNum += num;
    totalDen += den;
    if (den > 0) effectiveGames++;
  }
  return { totalNum, totalDen, effectiveGames, estimate: totalDen > 0 ? totalNum / totalDen : null };
}

function influences(samples: readonly RatioSample[], estimate: number, totalDen: number): number[] {
  const meanDen = totalDen / samples.length;
  return samples.map(({ num, den }) => (num - estimate * den) / meanDen);
}

const meanVariance = (values: readonly number[]) =>
  values.length < 2 ? 0 : sumSquares(values) / (values.length * (values.length - 1));

export function ratioCi95(samples: readonly RatioSample[], options?: { bounds?: readonly [number, number]; offset?: number }): ConfidenceInterval | null {
  const { totalNum, totalDen, effectiveGames, estimate } = ratioTotals(samples);
  if (estimate === null) return null;
  const offset = options?.offset ?? 0;
  if (samples.every(({ num, den }) => (den === 0 || den === 1) && (num === 0 || num === den))) {
    const { low, high } = wilsonCi95(totalNum, totalDen)!;
    return { low: low - offset, high: high - offset };
  }
  if (effectiveGames < 2) return null;
  const margin = tCritical95(effectiveGames - 1) * Math.sqrt(meanVariance(influences(samples, estimate, totalDen)));
  const [lower, upper] = options?.bounds ?? [-Infinity, Infinity];
  const clamp = (value: number) => Math.max(lower, Math.min(upper, value));
  return { low: clamp(estimate - margin) - offset, high: clamp(estimate + margin) - offset };
}

export interface ComparisonResult {
  baseline: number | null;
  candidate: number | null;
  delta: number | null;
  se: number | null;
  ci95: ConfidenceInterval | null;
  pValue: number | null;
  effectiveBaselineGames: number;
  effectiveCandidateGames: number;
}

function points(baseline: number | null, candidate: number | null, effectiveBaselineGames: number, effectiveCandidateGames: number): ComparisonResult {
  return { baseline, candidate, delta: baseline === null || candidate === null ? null : candidate - baseline,
    se: null, ci95: null, pValue: null, effectiveBaselineGames, effectiveCandidateGames };
}

export function compareRatios(baselineSamples: readonly RatioSample[], candidateSamples: readonly RatioSample[], paired: boolean,
  options?: { offset?: number; minEffectiveGames?: number }): ComparisonResult {
  const offset = options?.offset ?? 0, minEffectiveGames = options?.minEffectiveGames ?? MIN_TEST_GAMES;
  const baseline = ratioTotals(baselineSamples), candidate = ratioTotals(candidateSamples);
  const result = points(baseline.estimate === null ? null : baseline.estimate - offset,
    candidate.estimate === null ? null : candidate.estimate - offset, baseline.effectiveGames, candidate.effectiveGames);
  const { delta } = result;
  if (baseline.estimate === null || candidate.estimate === null || delta === null
    || baseline.effectiveGames < minEffectiveGames || candidate.effectiveGames < minEffectiveGames) return result;
  const baselineInfluence = influences(baselineSamples, baseline.estimate, baseline.totalDen);
  const candidateInfluence = influences(candidateSamples, candidate.estimate, candidate.totalDen);
  let variance: number, df: number;
  if (paired && baselineSamples.length === candidateSamples.length && baselineSamples.length >= 2) {
    variance = meanVariance(candidateInfluence.map((value, index) => value - baselineInfluence[index]));
    const activePairs = baselineSamples.filter(({ den }, index) => den > 0 || candidateSamples[index].den > 0).length;
    df = Math.max(1, activePairs - 1);
  } else {
    const baselineVariance = meanVariance(baselineInfluence), candidateVariance = meanVariance(candidateInfluence);
    const baselineDf = Math.max(1, baseline.effectiveGames - 1), candidateDf = Math.max(1, candidate.effectiveGames - 1);
    variance = baselineVariance + candidateVariance;
    df = baselineVariance > 0 && candidateVariance > 0
      ? 1 / ((baselineVariance / variance) ** 2 / baselineDf + (candidateVariance / variance) ** 2 / candidateDf)
      : baselineVariance > 0 ? baselineDf : candidateDf;
  }
  const se = Math.sqrt(variance);
  if (se === 0) {
    const indistinguishable = Math.abs(delta) <= 1e-12;
    const bound = indistinguishable ? 0 : delta;
    return { ...result, se, ci95: { low: bound, high: bound }, pValue: indistinguishable ? 1 : 0 };
  }
  const margin = tCritical95(df) * se;
  return { ...result, se, ci95: { low: delta - margin, high: delta + margin }, pValue: tTwoSidedP(delta / se, df) };
}

const ascending = (left: number, right: number) => left - right;
const median = (values: number[]) => values.length ? sortedQuantile(values.sort(ascending), 0.5) : null;
const observed = (value: number | null): value is number => value !== null;

function rankSum(entries: { value: number; selected: boolean }[]) {
  entries.sort((left, right) => left.value - right.value);
  let selectedRanks = 0, tieAdjustment = 0;
  for (let start = 0; start < entries.length;) {
    let end = start + 1;
    while (end < entries.length && entries[end].value === entries[start].value) end++;
    const rank = (start + 1 + end) / 2, tieCount = end - start;
    tieAdjustment += tieCount ** 3 - tieCount;
    for (let index = start; index < end; index++) if (entries[index].selected) selectedRanks += rank;
    start = end;
  }
  return { selectedRanks, tieAdjustment };
}

function signedRankP(baseline: readonly number[], candidate: readonly number[]): number {
  const differences = candidate.map((value, index) => value - baseline[index]).filter((value) => value !== 0);
  const count = differences.length;
  const { selectedRanks, tieAdjustment } = rankSum(differences.map((value) => ({ value: Math.abs(value), selected: value > 0 })));
  const variance = (count * (count + 1) * (2 * count + 1) - tieAdjustment / 2) / 24;
  return variance > 0 ? normalTwoSidedP((selectedRanks - count * (count + 1) / 4) / Math.sqrt(variance)) : 1;
}

function mannWhitneyP(baseline: readonly number[], candidate: readonly number[]): number {
  const { selectedRanks, tieAdjustment } = rankSum([
    ...baseline.map((value) => ({ value, selected: false })),
    ...candidate.map((value) => ({ value, selected: true })),
  ]);
  const total = baseline.length + candidate.length;
  const variance = baseline.length * candidate.length / 12 * (total + 1 - tieAdjustment / (total * (total - 1)));
  return variance > 0 ? normalTwoSidedP((selectedRanks - candidate.length * (total + 1) / 2) / Math.sqrt(variance)) : 1;
}

export function compareMedians(baselineValues: readonly (number | null)[], candidateValues: readonly (number | null)[], paired: boolean,
  options?: { minEffectiveGames?: number; bootstrapSamples?: number; seed?: number }): ComparisonResult {
  const baseline = baselineValues.filter(observed), candidate = candidateValues.filter(observed);
  const result = points(median(baseline.slice()), median(candidate.slice()), baseline.length, candidate.length);
  const minEffectiveGames = options?.minEffectiveGames ?? MIN_TEST_GAMES;
  if (result.delta === null || baseline.length < minEffectiveGames || candidate.length < minEffectiveGames) return result;

  const aligned = paired && baselineValues.length === candidateValues.length;
  const random = randomFrom(options?.seed ?? 1);
  const bootstrapSamples = options?.bootstrapSamples ?? 2000;
  const changes: number[] = [];
  const resample = (values: readonly number[]) => values.map(() => values[Math.floor(random() * values.length)]);
  for (let replicate = 0; replicate < bootstrapSamples; replicate++) {
    let baselineDraw: number[] = [], candidateDraw: number[] = [];
    if (aligned) {
      for (let draw = 0; draw < baselineValues.length; draw++) {
        const index = Math.floor(random() * baselineValues.length);
        const before = baselineValues[index], after = candidateValues[index];
        if (before !== null) baselineDraw.push(before);
        if (after !== null) candidateDraw.push(after);
      }
    } else {
      baselineDraw = resample(baseline);
      candidateDraw = resample(candidate);
    }
    const before = median(baselineDraw), after = median(candidateDraw);
    if (before !== null && after !== null) changes.push(after - before);
  }

  const pValue = aligned && baseline.length === baselineValues.length && candidate.length === candidateValues.length
    ? signedRankP(baseline, candidate) : mannWhitneyP(baseline, candidate);
  if (!changes.length) return { ...result, pValue };
  changes.sort(ascending);
  const mean = sum(changes) / changes.length;
  const se = changes.length < 2 ? 0 : Math.sqrt(sumSquares(changes.map((value) => value - mean)) / (changes.length - 1));
  return { ...result, se, ci95: { low: sortedQuantile(changes, 0.025), high: sortedQuantile(changes, 0.975) }, pValue };
}

export function benjaminiHochberg(pValues: readonly (number | null)[]): (number | null)[] {
  const sorted = pValues.flatMap((value, index) => value === null ? [] : [{ value, index }])
    .sort((left, right) => left.value - right.value);
  const adjusted: (number | null)[] = pValues.map(() => null);
  let minimum = 1;
  for (let index = sorted.length - 1; index >= 0; index--) {
    const entry = sorted[index];
    minimum = Math.min(minimum, probability(entry.value * sorted.length / (index + 1)));
    adjusted[entry.index] = minimum;
  }
  return adjusted;
}

export function formatPValue(value: number | null): string {
  if (value === null) return '—';
  return value < 0.0001 ? '<0.0001' : value.toFixed(4);
}
