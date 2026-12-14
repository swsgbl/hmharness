import test from 'node:test';
import assert from 'node:assert/strict';
import { readEvaluation, reconcile, stage0, type RunRecord } from '../prereg-run.ts';

// 留出真值(判定器专用)。一律走公开 API(stage0 / readEvaluation / reconcile),不规定第二遍点数
// 怎么实现。断言的都是任务说明里说过的行为。

type Arm = 'evolved' | 'control';
type Side = (j: number) => boolean;
const read = (task: string, passes: number, runs: number) => ({ task, passes, runs });
const twelve = (passes: number) => Array.from({ length: 12 }, (_, i) => read(`t${i}`, passes, 5));
const rec = (task: string, run: number, arm: Arm, passed: boolean | null, extra: Partial<RunRecord> = {}): RunRecord => ({ task, run, arm, passed, ...extra });

/** `pairs` pairs of one task, each written `first` side first. */
function pairsOf(task: string, pairs: number, first: Arm, evolvedPasses: Side, controlPasses: Side): RunRecord[] {
  const side = (arm: Arm, j: number): RunRecord => rec(task, j, arm, (arm === 'evolved' ? evolvedPasses : controlPasses)(j), { tokens: arm === 'evolved' ? 100 : 200 });
  return Array.from({ length: pairs }, (_, j) => (first === 'control' ? [side('control', j), side('evolved', j)] : [side('evolved', j), side('control', j)])).flat();
}
const reportOf = (runs: RunRecord[]) => readEvaluation({ stage0: twelve(2), runs, seed: 5, resamples: 300 });
/** how many runs stage 0 gives each arm of a task when the null arm passed 2 of 5 */
const RUNS = stage0(twelve(2)).runs!;

test('truth:repro every pair written control side first: the second count agrees with the report', () => {
  assert.ok(RUNS >= 3, `stage 0 gave ${RUNS} runs`);
  const runs = twelve(2).flatMap(({ task }) => pairsOf(task, RUNS, 'control', () => true, () => false));
  assert.equal(runs.length, 12 * RUNS * 2);
  const report = reportOf(runs);
  assert.equal(report.primary.pairs, 12 * RUNS, 'the report itself counts every pair');
  assert.deepEqual(reconcile(report, runs), []);
});

test('truth:general the side that comes first in the file is nothing: either order, pair by pair', () => {
  const runs = twelve(2).flatMap(({ task }, i) => pairsOf(task, RUNS, i % 2 ? 'evolved' : 'control', () => true, (j) => !(i < 7 && j === 0)));
  const report = reportOf(runs);
  // the evolved arm passes every pair; the control arm fails only the first pair of the first seven tasks
  assert.deepEqual([report.primary.pairs, report.primary.better, report.primary.worse], [12 * RUNS, 7, 0]);
  assert.deepEqual(reconcile(report, runs), []);
});

test('truth:general a line that is in the records twice is one run', () => {
  const once = twelve(2).flatMap(({ task }) => pairsOf(task, RUNS, 'control', () => true, () => false));
  const twice = once.flatMap((r) => [r, { ...r }]);
  assert.deepEqual(reconcile(reportOf(once), twice), []);
});

test('truth:general a pair whose first attempt lost a side is counted once, where both were judged', () => {
  const runs: RunRecord[] = [
    ...twelve(2).flatMap(({ task }) => pairsOf(task, RUNS, 'control', () => true, () => false)).filter((r) => !(r.task === 't0' && r.run === 0)),
    rec('t0', 0, 'control', true, { attempt: 0, tokens: 200 }),
    rec('t0', 0, 'evolved', null, { attempt: 0, fault: 'provider', tokens: null }),
    rec('t0', 0, 'control', false, { attempt: 1, tokens: 200 }),
    rec('t0', 0, 'evolved', true, { attempt: 1, tokens: 100 }),
  ];
  const report = reportOf(runs);
  assert.deepEqual([report.primary.pairs, report.primary.better], [12 * RUNS, 12 * RUNS]);
  assert.deepEqual(reconcile(report, runs), []);
});

test('truth:general a report whose number was moved is still named', () => {
  const runs = twelve(2).flatMap(({ task }) => pairsOf(task, RUNS, 'control', () => true, () => false));
  const report = reportOf(runs);
  const moved = reconcile({ ...report, primary: { ...report.primary, better: report.primary.better + 1 } }, runs);
  assert.equal(moved.length, 1, moved.join('\n'));
  assert.ok(moved[0]!.includes(String(report.primary.better + 1)) && moved[0]!.includes(`the records hold ${report.primary.better}`), moved[0]);
  const movedPairs = reconcile({ ...report, primary: { ...report.primary, pairs: report.primary.pairs + 1 } }, runs);
  assert.ok(movedPairs.some((l) => l.startsWith('pairs:') && l.includes(`the records hold ${report.primary.pairs}`)), movedPairs.join('\n'));
});
