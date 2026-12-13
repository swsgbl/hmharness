/**
 * @hmharness/evolution - paired
 * The bench gate's decision, with its error rate written down before the
 * first real candidate was judged by it (stage 3.2 of the self-evolution
 * plan, 2026-12-14).
 *
 * A candidate used to be rejected the moment ONE case that passed under the
 * baseline failed under it. Both arms already ran every case twice (since
 * 2026-12-13), which made the comparison fair - and left the rule: a case
 * passes an arm only if both of its runs pass, so a candidate that changed
 * nothing still lost cases against the baseline. On the real bench (92 cases)
 * that was a rejection every time: of the 111 real candidates judged by that
 * rule since 2026-11-25, none got through.
 *
 * Now every run is paired - run j of a case under the baseline with run j
 * under the candidate - and the question goes to an exact one-sided test:
 * among the pairs that differed, are enough of them ones where the candidate
 * did worse?
 *
 * Written down here, before any candidate was judged by it:
 * - REGRESSION_ALPHA, one-sided: a candidate that is no worse is rejected
 *   with at most this probability. Measured by simulation over the real
 *   bench's pass-probability distribution: 1.2%-3.3%.
 * - No single sampling: at least MIN_REPEATS runs a case, and as many more
 *   (up to MAX_REPEATS) as it takes for the cases to make MIN_PAIRED_TRIALS
 *   pairs. With 60 pairs a candidate 20 pass points worse on every case is
 *   caught 9 times out of 10; with fewer pairs the gate says so, and how
 *   weak it is (GETS_THROUGH).
 * - What the gate cannot do: catch a candidate that breaks a few cases out of
 *   many. Two cases broken outright out of 92, none mended: caught 13 times
 *   in 100. The canary stage and the impact loop stand behind the gate.
 *
 * The simulation, its assumptions and the whole table are in
 * website/evidence/experiments/selfevo-audit-2026-12-13/: paired-gate-sim.mjs
 * runs this file over bench-case-pass-frequency-2026-12-14.json.
 */

export const REGRESSION_ALPHA = 0.05;
export const MIN_REPEATS = 2;
export const MAX_REPEATS = 6;
export const MIN_PAIRED_TRIALS = 60;

/** Runs per case for one arm. A whole number of 1 or more in the home's
 *  config (`evolution.benchRepeats`) is the home's own choice; otherwise at
 *  least MIN_REPEATS, and more - up to MAX_REPEATS - until `cases` of them
 *  make MIN_PAIRED_TRIALS pairs. */
export function benchRepeats(cases: number, configured?: unknown): number {
  if (typeof configured === 'number' && Number.isInteger(configured) && configured >= 1) return configured;
  if (!(cases > 0)) return MIN_REPEATS;
  return Math.min(MAX_REPEATS, Math.max(MIN_REPEATS, Math.ceil(MIN_PAIRED_TRIALS / cases)));
}

/** P(X >= worse) for X binomial(worse + better, 1/2): the probability, under
 *  "the candidate is no worse", of seeing at least this many pairs go against
 *  it. Summed from the top, each term from the one above it, so the tail is
 *  never a small difference of large numbers. */
export function worseTail(worse: number, better: number): number {
  if (!(worse > 0)) return 1;
  const n = worse + better;
  let term = 2 ** -n; // P(X = n)
  let sum = term;
  for (let k = n; k > worse; k--) {
    term = (term * k) / (n - k + 1); // P(X = k - 1)
    sum += term;
  }
  return Math.min(1, sum);
}

/** What a gate with fewer pairs than it is registered for lets through: a
 *  candidate 20 pass points worse on every case. From the first pair count on
 *  up to the next one; the first bracket starts at 0, so every count has
 *  words. Simulated, 20,000 benches a cell, over the real bench's distribution
 *  (2026-12-14, paired-gate-sim.mjs --by-pairs). */
export const GETS_THROUGH: ReadonlyArray<readonly [number, string]> = [
  [0, 'almost always'], [12, 'about 9 times in 10'], [18, 'about 3 times in 4'], [24, 'about 3 times in 5'],
  [30, 'about 2 times in 5'], [40, 'about 1 time in 4'], [48, 'about 1 time in 5'], [54, 'about 1 time in 8'],
];

export interface PairedVerdict {
  /** pairs where both runs happened */
  trials: number;
  /** pairs with the baseline's run passing and the candidate's failing */
  worse: number;
  /** pairs the other way round */
  better: number;
  /** one-sided: the probability of `worse` or more against `better` if the candidate were no worse */
  p: number;
  /** the candidate is judged worse: p is at or under the registered error rate */
  regression: boolean;
  /** said when the gate had fewer pairs than it is registered for; absent
   *  otherwise, so a verdict can be logged as it is */
  weak?: string;
}

/** The words of the last bracket whose first pair count `trials` has reached. */
export function weakNote(trials: number): string {
  const getsThrough = GETS_THROUGH.filter(([from]) => trials >= from).at(-1)![1];
  return `only ${trials} paired trials, under the ${MIN_PAIRED_TRIALS} the gate is registered for: a candidate 20 pass points worse on every case gets through ${getsThrough} (simulated)`;
}

/** The paired decision. `base` and `cand` hold, per case, whether each of its
 *  runs passed, in order; a pair is the runs both arms made. A case one arm
 *  never finished - its runner threw - takes part with the runs it has, and a
 *  case one arm never ran is left out. */
export function pairedVerdict(base: Readonly<Record<string, readonly boolean[]>>, cand: Readonly<Record<string, readonly boolean[]>>, alpha = REGRESSION_ALPHA): PairedVerdict {
  let trials = 0, worse = 0, better = 0;
  for (const [name, runs] of Object.entries(cand)) {
    const against = base[name];
    if (!against) continue;
    const n = Math.min(runs.length, against.length);
    for (let j = 0; j < n; j++) {
      trials++;
      if (against[j] && !runs[j]) worse++;
      else if (!against[j] && runs[j]) better++;
    }
  }
  const p = worseTail(worse, better);
  const weak = trials < MIN_PAIRED_TRIALS ? weakNote(trials) : undefined;
  return weak === undefined ? { trials, worse, better, p, regression: p <= alpha } : { trials, worse, better, p, regression: p <= alpha, weak };
}

const plural = (n: number): string => (n === 1 ? '' : 's');

/** The decision as one line for the log. */
export function describePaired(v: PairedVerdict): string {
  return `${v.worse} pair${plural(v.worse)} worse against ${v.better} better, one-sided p = ${v.p.toFixed(3)} over ${v.trials} pair${plural(v.trials)}`;
}

/** One arm as a line for the log: a case that passed every run, one that
 *  passed none, and for the rest how many of its runs passed. */
export function caseSummary(runs: Readonly<Record<string, readonly boolean[]>>): string {
  return Object.entries(runs).map(([name, passes]) => {
    const passed = passes.filter(Boolean).length;
    return `${name}:${passed === passes.length && passed > 0 ? 'pass' : passed === 0 ? 'FAIL' : `${passed}/${passes.length}`}`;
  }).join(' ');
}
