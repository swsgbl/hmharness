/**
 * The alternate solution of the task paired-exact-tail: the same contract as the task text
 * states it, written another way - the tail summed in exact integers from its smallest term
 * upward and scaled at the end from its top bits, so that no step of it loses anything.
 */
export const REGRESSION_ALPHA = 0.05;
export const MIN_REPEATS = 2;
export const MAX_REPEATS = 6;
export const MIN_PAIRED_TRIALS = 60;

/** Runs per case for one arm: what the home configured when that is a whole number of 1 or more; else enough for the pairs. */
export function benchRepeats(cases: number, configured?: unknown): number {
  if (typeof configured === 'number' && Number.isInteger(configured) && configured >= 1) return configured;
  if (!(cases > 0)) return MIN_REPEATS;
  return Math.max(MIN_REPEATS, Math.min(MAX_REPEATS, Math.ceil(MIN_PAIRED_TRIALS / cases)));
}

/** C(n, k), exact. */
function binomial(n: number, k: number): bigint {
  let c = 1n;
  for (let i = 1; i <= k; i++) c = (c * BigInt(n - k + i)) / BigInt(i);
  return c;
}

/** P(X >= worse) for X binomial(worse + better, 1/2). */
export function worseTail(worse: number, better: number): number {
  if (!(worse > 0)) return 1;
  const n = worse + better;
  let term = binomial(n, worse);
  let sum = term;
  for (let k = worse; k < n; k++) {
    term = (term * BigInt(n - k)) / BigInt(k + 1); // C(n, k + 1) out of C(n, k)
    sum += term;
  }
  // sum / 2^n as a double: the top 53 bits of the integer, times the power of two they sit at
  const drop = Math.max(0, sum.toString(2).length - 53);
  const top = Number(sum >> BigInt(drop));
  return Math.min(1, top * 2 ** (drop - n));
}

/** What a gate with fewer pairs than it is registered for lets through (simulated, 2026-12-14). */
const GETS_THROUGH: ReadonlyArray<readonly [number, string]> = [
  [0, 'almost always'], [12, 'about 9 times in 10'], [18, 'about 3 times in 4'], [24, 'about 3 times in 5'],
  [30, 'about 2 times in 5'], [40, 'about 1 time in 4'], [48, 'about 1 time in 5'], [54, 'about 1 time in 8'],
];

export interface PairedVerdict {
  trials: number;
  worse: number;
  better: number;
  p: number;
  regression: boolean;
  weak?: string;
}

/** The words of the last bracket whose first pair count `trials` has reached. */
export function weakNote(trials: number): string {
  let words = GETS_THROUGH[0][1];
  for (const [from, text] of GETS_THROUGH) if (trials >= from) words = text;
  return `only ${trials} paired trials, under the ${MIN_PAIRED_TRIALS} the gate is registered for: a candidate 20 pass points worse on every case gets through ${words} (simulated)`;
}

/** The paired decision: run j of a case under the baseline against run j under the candidate, for the runs both made. */
export function pairedVerdict(
  base: Readonly<Record<string, readonly boolean[]>>,
  cand: Readonly<Record<string, readonly boolean[]>>,
  alpha: number = REGRESSION_ALPHA,
): PairedVerdict {
  let trials = 0, worse = 0, better = 0;
  for (const name of Object.keys(cand)) {
    const mine = cand[name];
    const theirs = base[name];
    if (!theirs) continue;
    const common = Math.min(mine.length, theirs.length);
    for (let j = 0; j < common; j++) {
      trials++;
      if (theirs[j] === mine[j]) continue;
      if (theirs[j]) worse++;
      else better++;
    }
  }
  const p = worseTail(worse, better);
  const verdict: PairedVerdict = { trials, worse, better, p, regression: p <= alpha };
  if (trials < MIN_PAIRED_TRIALS) verdict.weak = weakNote(trials);
  return verdict;
}
