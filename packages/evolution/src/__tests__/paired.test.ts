/**
 * The paired bench gate (stage 3.2 of the self-evolution plan, 2026-12-14):
 * an exact one-sided test on run-for-run pairs, with its error rate written
 * down before the first real candidate was judged by it (paired.ts).
 *
 * Three kinds of check. Known answers: the tail is the binomial tail, to the
 * last digit, against a second computation and against fractions worked out by
 * hand. The rule: what each verdict is made of. And the numbers the product
 * quotes about itself - how often a harmless candidate is rejected, how often a
 * harmful one is caught, what a small bench lets through - are measured again
 * here, with a seeded simulation over the pass-probability distribution of a
 * real bench (website/evidence/.../bench-case-pass-frequency-2026-12-14.json,
 * counts only). The whole table is in that directory's README, built by
 * paired-gate-sim.mjs; this file re-measures the lines the product relies on.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  GETS_THROUGH, MAX_REPEATS, MIN_PAIRED_TRIALS, MIN_REPEATS, REGRESSION_ALPHA,
  benchRepeats, caseSummary, describePaired, pairedVerdict, weakNote, worseTail,
  type PairedVerdict,
} from '../paired.ts';

const close = (a: number, b: number, tol = 1e-12): boolean => Math.abs(a - b) <= tol;

/** A second way to the same tail: the binomial coefficients straight from their product formula. */
function fromCoefficients(worse: number, better: number): number {
  const n = worse + better;
  const choose = (nn: number, k: number): number => { let c = 1; for (let i = 1; i <= k; i++) c = (c * (nn - k + i)) / i; return c; };
  let sum = 0;
  for (let k = worse; k <= n; k++) sum += choose(n, k) / 2 ** n;
  return Math.min(1, sum);
}

test('the tail is the binomial tail to the last digit, against a second computation', () => {
  for (let n = 0; n <= 40; n++) {
    for (let worse = 0; worse <= n; worse++) {
      assert.ok(close(worseTail(worse, n - worse), fromCoefficients(worse, n - worse)), `worse ${worse} of ${n}`);
    }
  }
});

test('the tail by hand: exact fractions, including both sides of the line', () => {
  assert.equal(worseTail(0, 0), 1, 'nothing differed');
  assert.equal(worseTail(0, 5), 1, 'every pair went the candidate\'s way');
  assert.equal(worseTail(1, 0), 1 / 2);
  assert.equal(worseTail(4, 0), 1 / 16, '0.0625: over the line, the candidate goes through');
  assert.equal(worseTail(5, 0), 1 / 32, '0.03125: under the line');
  assert.equal(worseTail(6, 0), 1 / 64);
  assert.equal(worseTail(6, 1), 1 / 16);
  assert.equal(worseTail(7, 1), 9 / 256);
  assert.equal(worseTail(8, 2), 56 / 1024);
  assert.equal(worseTail(9, 2), 67 / 2048);
  assert.equal(worseTail(10, 3), 378 / 8192, '0.0461: still under the line');
  assert.equal(worseTail(9, 3), 299 / 4096, '0.073: over it');
  // as many against as for: the candidate is worse with probability a half, plus half of "exactly level"
  assert.equal(worseTail(20, 20), 0.5 + 137846528820 / 2 ** 41, '137846528820 being C(40,20)');
});

test('the line: five pairs worse and none better rejects, four do not; each pair for the candidate moves the line', () => {
  const decide = (worse: number, better: number): boolean => pairedVerdict({ c: Array.from({ length: worse + better }, (_, j) => j < worse) }, { c: Array.from({ length: worse + better }, (_, j) => j >= worse) }).regression;
  assert.equal(decide(4, 0), false);
  assert.equal(decide(5, 0), true);
  assert.equal(decide(6, 1), false);
  assert.equal(decide(7, 1), true);
  assert.equal(decide(8, 2), false);
  assert.equal(decide(9, 2), true);
  assert.equal(decide(10, 3), true);
  assert.equal(decide(9, 3), false);
  assert.equal(decide(0, 30), false, 'a candidate that only did better');
  assert.equal(decide(30, 30), false, 'a wash is not a regression');
});

test('the error rate is a named constant, and it is the one the verdict uses', () => {
  assert.equal(REGRESSION_ALPHA, 0.05);
  const fiveAgainst = { c: Array.from({ length: 5 }, () => true) };
  const fiveLost = { c: Array.from({ length: 5 }, () => false) };
  assert.equal(pairedVerdict(fiveAgainst, fiveLost).regression, true);
  assert.equal(pairedVerdict(fiveAgainst, fiveLost, 0.01).regression, false, 'a stricter home sees the same five pairs differently');
  // a probability that lands exactly on the line is under it
  const fourAgainst = { c: Array.from({ length: 4 }, () => true) };
  const fourLost = { c: Array.from({ length: 4 }, () => false) };
  assert.equal(pairedVerdict(fourAgainst, fourLost, 1 / 16).regression, true, 'p = 1/16 against a line of 1/16');
  assert.equal(pairedVerdict(fourAgainst, fourLost).regression, false, 'the same four pairs against the registered line');
});

test('runs a case: at least two, as many as it takes for sixty pairs, never more than six', () => {
  const table: Array<[number, number]> = [[0, 2], [1, 6], [9, 6], [10, 6], [11, 6], [12, 5], [13, 5], [15, 4], [16, 4], [20, 3], [21, 3], [23, 3], [24, 3], [30, 2], [31, 2], [59, 2], [60, 2], [92, 2], [126, 2]];
  for (const [cases, repeats] of table) assert.equal(benchRepeats(cases), repeats, `${cases} cases`);
  for (let cases = 10; cases <= 600; cases++) {
    const repeats = benchRepeats(cases);
    assert.ok(repeats >= MIN_REPEATS && repeats <= MAX_REPEATS, `${cases} cases: ${repeats} runs`);
    assert.ok(cases * repeats >= MIN_PAIRED_TRIALS, `${cases} cases x ${repeats} runs must reach ${MIN_PAIRED_TRIALS} pairs`);
  }
  for (let cases = 1; cases < 10; cases++) assert.equal(benchRepeats(cases), MAX_REPEATS, `${cases} cases cannot reach sixty pairs: the most runs a case may get`);
  // the home's own number, when it is one; anything else is left to the rule
  assert.equal(benchRepeats(92, 1), 1);
  assert.equal(benchRepeats(92, 3), 3);
  assert.equal(benchRepeats(92, 10), 10);
  for (const bad of [0, -1, 1.5, NaN, '3', null, true, {}]) assert.equal(benchRepeats(92, bad), 2, `config ${String(bad)} is not a number of runs`);
});

test('a verdict is made of the runs both arms made of the same case: concordant pairs count as trials only', () => {
  const v = pairedVerdict(
    { a: [true, true, false], b: [true, true], c: [false, false], d: [true, true] },
    { a: [true, false, false], b: [true, true], c: [false, true], e: [false, false] },
  );
  assert.deepEqual(v, { trials: 7, worse: 1, better: 1, p: 0.75, regression: false, weak: weakNote(7) });
  // a case one arm ran fewer times is paired over the runs both made
  assert.deepEqual(pairedVerdict({ a: [true, true, true] }, { a: [true, false] }), { trials: 2, worse: 1, better: 0, p: 0.5, regression: false, weak: weakNote(2) });
  // no pair at all decides nothing, and says the gate had nothing
  assert.deepEqual(pairedVerdict({}, { a: [true] }), { trials: 0, worse: 0, better: 0, p: 1, regression: false, weak: weakNote(0) });
});

test('the gate says when it is weak, with what a gate that small lets through', () => {
  assert.equal(pairedVerdict({ c: Array.from({ length: 60 }, () => true) }, { c: Array.from({ length: 60 }, () => true) }).weak, undefined, 'sixty pairs is what the gate is registered for');
  const weak = pairedVerdict({ c: Array.from({ length: 59 }, () => true) }, { c: Array.from({ length: 59 }, () => true) }).weak;
  assert.match(weak ?? '', /^only 59 paired trials, under the 60 the gate is registered for: a candidate 20 pass points worse on every case gets through about 1 time in 8 \(simulated\)$/);
  // the brackets cover every pair count below the registered number, in order, and each reads as meant
  assert.deepEqual(GETS_THROUGH.map(([from]) => from), [0, 12, 18, 24, 30, 40, 48, 54]);
  assert.ok(GETS_THROUGH.at(-1)![0] < MIN_PAIRED_TRIALS);
  const said = (trials: number): string => weakNote(trials).replace(/.*gets through /, '').replace(' (simulated)', '');
  assert.deepEqual([0, 11, 12, 17, 18, 23, 24, 29, 30, 39, 40, 47, 48, 53, 54, 59].map(said), [
    'almost always', 'almost always', 'about 9 times in 10', 'about 9 times in 10', 'about 3 times in 4', 'about 3 times in 4',
    'about 3 times in 5', 'about 3 times in 5', 'about 2 times in 5', 'about 2 times in 5', 'about 1 time in 4', 'about 1 time in 4',
    'about 1 time in 5', 'about 1 time in 5', 'about 1 time in 8', 'about 1 time in 8',
  ]);
});

test('the log line names the evidence', () => {
  const v = pairedVerdict({ c: Array.from({ length: 9 }, (_, j) => j < 3) }, { c: Array.from({ length: 9 }, (_, j) => j >= 3) });
  assert.equal(describePaired(v), '3 pairs worse against 6 better, one-sided p = 0.910 over 9 pairs');
  assert.equal(describePaired({ ...v, worse: 1, trials: 1 }), '1 pair worse against 6 better, one-sided p = 0.910 over 1 pair');
  assert.equal(caseSummary({ a: [true, true], b: [true, false], c: [false], d: [] }), 'a:pass b:1/2 c:FAIL d:FAIL');
  assert.equal(caseSummary({}), '');
});

/* ---------- measured again, on a real bench's distribution ---------- */

const DISTRIBUTION = 'website/evidence/experiments/selfevo-audit-2026-12-13/bench-case-pass-frequency-2026-12-14.json';
interface FrequencyFile { note: string; since: string; countedAt: string; gateRuns: Record<string, unknown>; cases: Array<{ runs: number; passed: number }> }
const file = JSON.parse(readFileSync(DISTRIBUTION, 'utf8')) as FrequencyFile;

/** Per-run pass probability of each case: the baseline arm's pass frequency with one pass and one failure added. */
const P = file.cases.map((c) => (c.passed + 1) / (c.runs + 2));

/** A small deterministic generator (mulberry32): the same benches come back every time. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** One bench: `cases` cases drawn from the distribution, each run `repeats` times in both arms, the candidate's pass probability p -> effect(p). */
function oneBench(order: number[], cases: number, repeats: number, effect: (p: number, i: number) => number, rand: () => number): PairedVerdict {
  const base: Record<string, boolean[]> = {};
  const cand: Record<string, boolean[]> = {};
  for (let i = 0; i < cases; i++) {
    const j = i + Math.floor(rand() * (order.length - i));
    [order[i], order[j]] = [order[j], order[i]];
    const p = P[order[i]];
    const q = Math.max(0, Math.min(1, effect(p, i)));
    base[`c${i}`] = Array.from({ length: repeats }, () => rand() < p);
    cand[`c${i}`] = Array.from({ length: repeats }, () => rand() < q);
  }
  return pairedVerdict(base, cand);
}

/** How many of `benches` such benches the gate rejects, and how many pairs a bench had. */
function rejected(cases: number, repeats: number, effect: (p: number, i: number) => number, benches: number, seed: number): { rate: number; pairs: number } {
  const rand = rng(seed);
  const order = P.map((_, i) => i);
  let count = 0, pairs = 0;
  for (let s = 0; s < benches; s++) {
    const v = oneBench(order, cases, repeats, effect, rand);
    if (v.regression) count++;
    pairs += v.trials;
  }
  return { rate: count / benches, pairs: pairs / benches };
}
const NEUTRAL = (p: number): number => p;
const MINUS_20 = (p: number): number => p - 0.2;
const REAL = { cases: file.cases.length, repeats: benchRepeats(file.cases.length) };
const BENCHES = 4000;

test('the distribution the numbers rest on is counts only: no case name travels with it', () => {
  assert.deepEqual(Object.keys(file).sort(), ['cases', 'countedAt', 'gateRuns', 'note', 'since']);
  assert.equal(file.cases.length, 92);
  for (const c of file.cases) {
    assert.deepEqual(Object.keys(c).sort(), ['passed', 'runs'], 'a row holds two numbers');
    assert.ok(Number.isInteger(c.runs) && c.runs >= 1 && Number.isInteger(c.passed) && c.passed >= 0 && c.passed <= c.runs);
  }
  for (const p of P) assert.ok(p > 0 && p < 1, 'never exactly 0 or 1: a case that never passed may yet pass');
  assert.deepEqual(REAL, { cases: 92, repeats: 2 }, 'the real bench runs every case twice');
});

test('a candidate that changed nothing is rejected no more often than the registered error rate', () => {
  // the real bench, a holdout-sized bench and the smallest bench that still makes sixty pairs
  for (const [cases, repeats] of [[REAL.cases, REAL.repeats], [24, benchRepeats(24)], [10, benchRepeats(10)]]) {
    const { rate, pairs } = rejected(cases, repeats, NEUTRAL, BENCHES, 20261214);
    assert.ok(pairs >= MIN_PAIRED_TRIALS, `${cases} cases make ${pairs} pairs`);
    assert.ok(rate <= REGRESSION_ALPHA, `${cases} cases: ${rate * 100}% of harmless candidates rejected, the line is ${REGRESSION_ALPHA * 100}%`);
  }
  // and it does happen: the gate is not simply letting everything through
  assert.ok(rejected(REAL.cases, REAL.repeats, NEUTRAL, BENCHES, 20261214).rate > 0);
});

test('a candidate 20 pass points worse on every case is caught most of the time with sixty pairs, and nearly always on the real bench', () => {
  const sixty = rejected(10, benchRepeats(10), MINUS_20, BENCHES, 7);
  assert.ok(sixty.rate >= 0.85, `ten cases: caught ${sixty.rate * 100}%`);
  const real = rejected(REAL.cases, REAL.repeats, MINUS_20, BENCHES, 7);
  assert.ok(real.rate >= 0.97, `the real bench: caught ${real.rate * 100}%`);
});

test('the blind spot is real and bounded: two cases broken outright out of ninety-two are mostly not caught, nine are', () => {
  const two = rejected(REAL.cases, REAL.repeats, (p, i) => (i < 2 ? 0 : p), BENCHES, 11);
  assert.ok(two.rate >= 0.03 && two.rate <= 0.25, `two cases broken: caught ${two.rate * 100}%`);
  const ninth = rejected(REAL.cases, REAL.repeats, (p, i) => (i < 9 ? 0 : p), BENCHES, 11);
  assert.ok(ninth.rate >= 0.8, `nine cases broken: caught ${ninth.rate * 100}%`);
});

test('every line of the weak-gate note is what a gate of that size measured', () => {
  /** What the note claims, as a share. */
  const claimed = (text: string): number => {
    const m = /(\d+) times? in (\d+)/.exec(text);
    return m ? Number(m[1]) / Number(m[2]) : 0.97; // "almost always"
  };
  // two runs a case, so a bench has an even number of pairs: the lowest and the highest even count of each bracket
  const even = (pairs: number, up: boolean): number => (pairs % 2 === 0 ? pairs : pairs + (up ? 1 : -1));
  let previous = 1;
  for (const [from, text] of GETS_THROUGH) {
    const next = GETS_THROUGH.find(([at]) => at > from)?.[0] ?? MIN_PAIRED_TRIALS;
    for (const pairs of [even(Math.max(2, from), true), even(next - 1, false)]) {
      const letsThrough = 1 - rejected(pairs / 2, 2, MINUS_20, BENCHES, 1000 + pairs).rate;
      assert.ok(Math.abs(letsThrough - claimed(text)) <= 0.13, `${pairs} pairs let one through ${letsThrough * 100}%; the note for ${from} and up says "${text}"`);
    }
    assert.ok(claimed(text) <= previous, 'the more pairs, the less gets through');
    previous = claimed(text);
  }
});
