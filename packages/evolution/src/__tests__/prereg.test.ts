/**
 * The arithmetic of the pre-registered evaluation (2026-12-14, stage 3.3 of
 * the self-evolution plan; docs/research/prereg-eval-protocol-2026-12-14.md).
 * The protocol is frozen before any run; these tests pin what it computes.
 * The binomial sums are checked against exact integer-and-rational
 * arithmetic, a second way to the same numbers.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { binomCdf, headroomVerdict, nullUpperBound, oneEvaluation, pairedOutcome, pairRuns, powerAt, runsNeeded, seeded, shrunk, type ArmRun } from '../prereg.ts';
import { PREREG_ALPHA, PREREG_DELTA, PREREG_HEADROOM_CONFIDENCE, PREREG_MAX_RUNS, PREREG_MIN_HEADROOM, PREREG_NULL_RUNS, PREREG_POWER } from '../prereg.ts';

const close = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

/** P(X <= k) exactly, with BigInt: the sum of C(n, i) p^i (1-p)^(n-i) at p = num / den. */
function exactCdf(k: number, n: number, num: bigint, den: bigint): number {
  const choose = (n: number, k: number): bigint => {
    let r = 1n;
    for (let i = 1; i <= k; i++) r = (r * BigInt(n - k + i)) / BigInt(i);
    return r;
  };
  let sum = 0n;
  for (let i = 0; i <= k; i++) sum += choose(n, i) * num ** BigInt(i) * (den - num) ** BigInt(n - i);
  return Number(sum) / Number(den ** BigInt(n));
}

const row = (task: string, run: number, arm: 'evolved' | 'control', passed: boolean | null): ArmRun => ({ task, run, arm, passed });
/** A report with `better` pairs one way and `worse` the other. */
const report = (better: number, worse: number): ArmRun[] => [
  ...Array.from({ length: better }, (_, j): ArmRun[] => [row('t', j, 'evolved', true), row('t', j, 'control', false)]),
  ...Array.from({ length: worse }, (_, j): ArmRun[] => [row('t', better + j, 'evolved', false), row('t', better + j, 'control', true)]),
].flat();

test('the protocol: what is written down before the runs', () => {
  assert.deepEqual([PREREG_DELTA, PREREG_ALPHA, PREREG_NULL_RUNS, PREREG_MIN_HEADROOM], [0.30, 0.025, 5, 0.30]);
  assert.deepEqual([PREREG_MAX_RUNS, PREREG_POWER, PREREG_HEADROOM_CONFIDENCE], [10, 0.80, 0.80]);
  // five runs cannot tell 100% from 86%: a read pass rate is shrunk by one either way
  assert.deepEqual([shrunk(5, 5), shrunk(0, 5), shrunk(2, 5)], [6 / 7, 1 / 7, 3 / 7]);
});

test('the binomial sum: known answers, and against exact arithmetic', () => {
  // none of five: the only way is five misses
  assert.ok(close(binomCdf(0, 5, 0.2), 0.8 ** 5), String(binomCdf(0, 5, 0.2)));
  assert.deepEqual([binomCdf(5, 5, 0.3), binomCdf(-1, 5, 0.3), binomCdf(2, 5, 1), binomCdf(2, 5, 0)], [1, 0, 0, 1]);
  // an even coin: up to the middle is more than half, by the middle's own share
  assert.ok(close(binomCdf(5, 10, 0.5), 0.5 + 252 / 1024 / 2), String(binomCdf(5, 10, 0.5)));
  for (const [k, n, num, den] of [[3, 7, 1, 4], [0, 9, 2, 3], [6, 6, 1, 2], [45, 75, 3, 5], [12, 30, 7, 10], [1, 1, 1, 2]] as const) {
    assert.ok(close(binomCdf(k!, n!, num! / den!), exactCdf(k!, n!, BigInt(num!), BigInt(den!))), `${k} of ${n} at ${num}/${den}`);
  }
  // it rises with k and falls with p
  assert.ok(binomCdf(2, 10, 0.4) < binomCdf(3, 10, 0.4) && binomCdf(3, 10, 0.4) > binomCdf(3, 10, 0.5));
});

test('the upper bound of a null pass rate: all passed is no bound; none passed of five leaves a small one, by hand', () => {
  assert.equal(nullUpperBound(75, 75), 1);
  assert.equal(nullUpperBound(0, 0), 1);
  // none of five: the bound is where five misses in a row still come up one time in five - (1 - u)^5 = 0.2
  assert.ok(close(nullUpperBound(0, 5), 1 - 0.2 ** (1 / 5)), String(nullUpperBound(0, 5)));
  // at the bound itself the read result is exactly as unlikely as 1 - confidence allows
  for (const [passes, runs] of [[45, 75], [30, 75], [60, 75], [2, 5]] as const) assert.ok(close(binomCdf(passes!, runs!, nullUpperBound(passes!, runs!)), 0.2), `${passes} of ${runs}`);
  // more passes, a higher bound; a surer confidence, a wider one
  assert.ok(nullUpperBound(30, 75) < nullUpperBound(45, 75) && nullUpperBound(45, 75) <= nullUpperBound(45, 75, 0.95));
});

test('stage 0\'s gate: a task set with no room for the effect is not run on', () => {
  const ceiling = headroomVerdict(75, 75);
  assert.deepEqual([ceiling.headroom, ceiling.enough], [0, false], 'the null passes everything: nothing to gain');
  const floor = headroomVerdict(0, 75);
  assert.ok(floor.enough && close(floor.headroom, 0.2 ** (1 / 75)), String(floor.headroom));
  const nearCeiling = headroomVerdict(71, 75);
  assert.deepEqual([nearCeiling.passRate, nearCeiling.enough], [71 / 75, false]);
  // the line itself: 34.7 points of room is enough, 22.0 is not (ten more passes between them)
  assert.deepEqual([headroomVerdict(45, 75).enough, headroomVerdict(55, 75).enough], [true, false]);
  // whatever the reading, the verdict is the room against the line, and the room is what the bound leaves
  for (const [passes, runs] of [[45, 75], [40, 75], [55, 75], [3, 5], [0, 5]] as const) {
    const v = headroomVerdict(passes!, runs!);
    assert.deepEqual([v.headroom, v.enough, v.passRate], [1 - v.upperBound, 1 - v.upperBound >= PREREG_MIN_HEADROOM, passes! / runs!]);
  }
});

test('the pairs: the j-th run of one arm against the j-th of the other; a void side judges nothing', () => {
  // two better against one worse: the arms are told apart by which side passed, not only by a difference
  const pairing = pairRuns([
    row('a', 0, 'evolved', true), row('a', 0, 'control', false),   // better
    row('a', 1, 'control', true), row('a', 1, 'evolved', true),    // same (the order of the rows is nothing)
    row('a', 2, 'evolved', false), row('a', 2, 'control', true),   // worse
    row('a', 3, 'evolved', null), row('a', 3, 'control', true),    // void: an instrument failure
    row('a', 4, 'control', false), row('a', 4, 'evolved', true),   // better
    row('b', 0, 'evolved', false),                                 // void: the control side never ran
    row('c', 0, 'control', null), row('c', 0, 'evolved', false),   // void
  ]);
  assert.deepEqual(pairing, { pairs: 4, better: 2, worse: 1, same: 1, void: 3 });
  assert.deepEqual(pairRuns([]), { pairs: 0, better: 0, worse: 0, same: 0, void: 0 });
});

test('the verdict: only the pairs that differ are counted, and six unanimous ones are the fewest that decide', () => {
  assert.deepEqual([pairedOutcome(report(7, 0)).verdict, pairedOutcome(report(7, 0)).benefit], ['better', 2 ** -7]);
  assert.equal(pairedOutcome(report(6, 0)).verdict, 'better', 'at the line: 0.5^6 = 0.0156 is inside 0.025');
  assert.equal(pairedOutcome(report(5, 0)).verdict, 'nothing-shown', 'one short of it: 0.031 is outside');
  assert.deepEqual([pairedOutcome(report(0, 6)).verdict, pairedOutcome(report(0, 6)).harm], ['worse', 2 ** -6]);
  assert.deepEqual([pairedOutcome(report(0, 5)).verdict, pairedOutcome(report(9, 9)).verdict, pairedOutcome([]).verdict], ['nothing-shown', 'nothing-shown', 'nothing-shown']);
  // the same pairs that agree are not evidence either way
  const withSame = pairedOutcome([...report(6, 0), row('t', 90, 'evolved', true), row('t', 90, 'control', true)]);
  assert.deepEqual([withSame.verdict, withSame.pairs, withSame.same], ['better', 7, 1]);
});

test('power: no effect is not called one, a great effect always is, more runs see more', () => {
  const even = Array.from({ length: 15 }, () => 0.5);
  const se = (p: number, n: number): number => Math.sqrt((p * (1 - p)) / n);
  for (const runs of [1, 3, 6]) assert.ok(powerAt(even, runs, 0, 20000, 11) <= PREREG_ALPHA + 3 * se(PREREG_ALPHA, 20000), `no effect with ${runs} runs`);
  assert.ok(powerAt(even, 6, 0.5, 20000, 12) >= 0.999, '50 points on every task');
  let previous = 0;
  for (const runs of [1, 2, 3, 5, 8]) {
    const p = powerAt(even, runs);
    assert.ok(p >= previous - 4 * se(0.5, 20000), `power falls from ${previous} to ${p}`);
    previous = p;
  }
});

test('the runs a task needs: the first count over the target, and none at all for a ceiling task set', () => {
  const even = Array.from({ length: 15 }, () => 0.5);
  const need = runsNeeded(even)!;
  assert.deepEqual([need, powerAt(even, need) >= 0.80, powerAt(even, need - 1) < 0.80], [4, true, true]);
  const ceiling = Array.from({ length: 15 }, () => 0.98);
  assert.equal(runsNeeded(ceiling), null, 'two points of room: no count up to the most gets there');
  assert.ok(powerAt(ceiling, PREREG_MAX_RUNS) < 0.80);
});

test('one evaluation is the same evaluation twice on the same seed, and void runs drop out of it', () => {
  const rates = [0.2, 0.5, 0.7];
  assert.deepEqual(oneEvaluation(rates, 3, PREREG_DELTA, seeded(7)), oneEvaluation(rates, 3, PREREG_DELTA, seeded(7)));
  assert.notDeepEqual(oneEvaluation(rates, 3, PREREG_DELTA, seeded(7)), oneEvaluation(rates, 3, PREREG_DELTA, seeded(8)));
  // the simulation counts what the pairing counts: three tasks, three runs, nine pairs
  assert.equal(oneEvaluation(rates, 3, 0, seeded(7)).pairs, 9);
  // (the null rates are only read on the control side: with no effect the arms are the same coin)
  const none = oneEvaluation([0, 0, 0], 4, 0, seeded(3));
  assert.deepEqual([none.better, none.worse], [0, 0]);
});
