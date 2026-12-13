/**
 * @hmharness/evolution - prereg
 * The arithmetic of the pre-registered evaluation
 * (docs/research/prereg-eval-protocol-2026-12-14.md): does self-evolution
 * make the agent better on agentic tasks, where the truth is the
 * environment's. The protocol was written and frozen before any run was
 * made; these are its computations, so that what is decided before the runs
 * (is there room to gain, how many runs) and what is read after them (did
 * the evolved arm do better) are both this code and nothing else.
 *
 * - Stage 0 runs the null arm on every task. A task set on which the null
 *   already passes most of the time has no room for a skill to show 30
 *   points: headroomVerdict says so before anything is spent on stage 1.
 * - The runs a task gets in an arm are chosen for the power to see that
 *   effect (runsNeeded), by simulation under the null rates stage 0 read.
 * - The verdict counts only the pairs where the two arms differ, and tests
 *   them exactly (pairedOutcome) - the same tail as the bench gate.
 */
import { worseTail } from './paired.ts';

/** The effect the evaluation must be able to see: points of pass rate, on every task. */
export const PREREG_DELTA = 0.30;
/** One-sided level of "the evolved arm is better", and separately of "worse". */
export const PREREG_ALPHA = 0.025;
/** The power the sample size is chosen for. */
export const PREREG_POWER = 0.80;
/** The most runs a task gets in an arm. */
export const PREREG_MAX_RUNS = 10;
/** The runs a task gets in stage 0, on the null arm. */
export const PREREG_NULL_RUNS = 5;
/** The room a task set must leave for a skill to gain, to be run on at all. */
export const PREREG_MIN_HEADROOM = 0.30;
/** The confidence of the bound the room is read at. */
export const PREREG_HEADROOM_CONFIDENCE = 0.80;

/** A pass rate as stage 0 read it, shrunk: five runs cannot tell 100% from 86%. */
export const shrunk = (passes: number, runs: number): number => (passes + 1) / (runs + 2);

const logFact = (n: number): number => {
  let sum = 0;
  for (let i = 2; i <= n; i++) sum += Math.log(i);
  return sum;
};

/** P(X <= k) for X binomial(n, p), each term in logarithms. */
export function binomCdf(k: number, n: number, p: number): number {
  if (k < 0) return 0;
  if (k >= n || p === 0) return 1;
  let sum = 0;
  for (let i = 0; i <= k; i++) sum += Math.exp(logFact(n) - logFact(i) - logFact(n - i) + i * Math.log(p) + (n - i) * Math.log(1 - p));
  return Math.min(1, sum);
}

/** The one-sided upper bound of a pass rate: the largest rate at which
 *  `passes` of `runs` or fewer would still come up as often as
 *  1 - confidence. All passed is no bound at all: every rate passes n of
 *  n surely, so the search runs up to 1 by itself. */
export function nullUpperBound(passes: number, runs: number, confidence: number = PREREG_HEADROOM_CONFIDENCE): number {
  let low = 0, high = 1;
  for (let i = 0; i < 60; i++) {
    const mid = (low + high) / 2;
    if (binomCdf(passes, runs, mid) >= 1 - confidence) low = mid;
    else high = mid;
  }
  return low;
}

export interface Headroom {
  /** passes / runs, as read */
  passRate: number;
  /** the one-sided upper bound of the null pass rate */
  upperBound: number;
  /** 1 - upperBound: the most a skill can be shown to gain here */
  headroom: number;
  /** headroom is at least PREREG_MIN_HEADROOM */
  enough: boolean;
}

/** Stage 0's gate: is there room for the effect at all? Read on every valid
 *  task pooled, ceilings and floors included - leaving them out would make
 *  the null look worse than it is and the room look larger. */
export function headroomVerdict(passes: number, runs: number): Headroom {
  const upperBound = nullUpperBound(passes, runs);
  const headroom = 1 - upperBound;
  return { passRate: runs ? passes / runs : 0, upperBound, headroom, enough: headroom >= PREREG_MIN_HEADROOM };
}

/** A small deterministic generator (mulberry32): the same seed, the same runs. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One task of one arm: `passed` null when the run is void (an instrument failure or a provider fault). */
export interface ArmRun {
  task: string;
  /** from 0: the j-th run of its arm */
  run: number;
  arm: 'evolved' | 'control';
  passed: boolean | null;
}

export interface Pairing {
  /** pairs both sides of which were judged */
  pairs: number;
  /** evolved passed, control failed */
  better: number;
  /** evolved failed, control passed */
  worse: number;
  /** both passed or both failed */
  same: number;
  /** a side void or missing: judged nothing */
  void: number;
}

/** The pairs of §5: the j-th run of one arm against the j-th of the other, on the same task. */
export function pairRuns(runs: readonly ArmRun[]): Pairing {
  const byKey = new Map<string, ArmRun>();
  for (const r of runs) byKey.set(`${r.task}\u0000${r.run}\u0000${r.arm}`, r);
  const out: Pairing = { pairs: 0, better: 0, worse: 0, same: 0, void: 0 };
  const seen = new Set<string>();
  for (const r of runs) {
    const id = `${r.task}\u0000${r.run}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const evolved = byKey.get(`${id}\u0000evolved`);
    const control = byKey.get(`${id}\u0000control`);
    if (!evolved || !control || evolved.passed === null || control.passed === null) {
      out.void++;
      continue;
    }
    out.pairs++;
    if (evolved.passed && !control.passed) out.better++;
    else if (!evolved.passed && control.passed) out.worse++;
    else out.same++;
  }
  return out;
}

export interface Outcome extends Pairing {
  /** one-sided: the evolved arm is this much better or better, if the arms were the same */
  benefit: number;
  /** one-sided: this much worse or worse */
  harm: number;
  verdict: 'better' | 'worse' | 'nothing-shown';
}

/** §6.1: among the pairs where the arms differ, is the evolved arm's share more than chance? One look, two one-sided tests. */
export function pairedOutcome(runs: readonly ArmRun[]): Outcome {
  const pairing = pairRuns(runs);
  const benefit = worseTail(pairing.better, pairing.worse);
  const harm = worseTail(pairing.worse, pairing.better);
  return {
    ...pairing, benefit, harm,
    verdict: benefit <= PREREG_ALPHA ? 'better' : harm <= PREREG_ALPHA ? 'worse' : 'nothing-shown',
  };
}

/** One evaluation on tasks whose null pass rates are `rates`: `runs` pairs a task, with a true effect of `delta` on every task. */
export function oneEvaluation(rates: readonly number[], runs: number, delta: number, rand: () => number = seeded(1)): Outcome {
  const rows: ArmRun[] = [];
  for (const [t, p] of rates.entries()) {
    for (let j = 0; j < runs; j++) {
      rows.push({ task: String(t), run: j, arm: 'evolved', passed: rand() < Math.min(1, p + delta) }, { task: String(t), run: j, arm: 'control', passed: rand() < p });
    }
  }
  return pairedOutcome(rows);
}

/** The share of evaluations that would call the evolved arm better, when its true effect is `delta`. */
export function powerAt(rates: readonly number[], runs: number, delta: number = PREREG_DELTA, sims: number = 20000, seed: number = 1): number {
  const rand = seeded(seed + runs * 7919);
  let seen = 0;
  for (let s = 0; s < sims; s++) if (oneEvaluation(rates, runs, delta, rand).verdict === 'better') seen++;
  return seen / sims;
}

/** The fewest runs a task, from 1, whose power reaches `power`; null when even PREREG_MAX_RUNS does not get there. */
export function runsNeeded(rates: readonly number[], delta: number = PREREG_DELTA, power: number = PREREG_POWER): number | null {
  for (let runs = 1; runs <= PREREG_MAX_RUNS; runs++) if (powerAt(rates, runs, delta) >= power) return runs;
  return null;
}
