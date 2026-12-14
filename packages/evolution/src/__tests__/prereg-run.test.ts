/**
 * The pre-registered evaluation, stage by stage (stage 3.4b of the
 * self-evolution plan; protocol of 2026-12-14, sections 4 to 6.3 and 8).
 * The counts are checked against hand arithmetic and, where a second way
 * exists, against it: the pairs against prereg.ts's pairRuns, the report
 * against reconcile's own count of the records.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { PREREG_MAX_RUNS, pairRuns, seeded, type ArmRun } from '../prereg.ts';
import { MAX_ATTEMPTS, PREREG_MAX_VOID_SHARE, PROXY_RISE, costReport, effectSize, measuredTasks, proxySignal, readEvaluation, reconcile, schedule, settlePairs, stage0, type PlannedRun, type Reading, type RunRecord } from '../prereg-run.ts';

const read = (task: string, passes: number, runs: number): Reading => ({ task, passes, runs });
const rec = (task: string, run: number, arm: ArmRun['arm'], passed: boolean | null, extra: Partial<RunRecord> = {}): RunRecord => ({ task, run, arm, passed, ...extra });
/** `pairs` pairs on one task: the evolved arm passes where `evolved` says, the control arm where `control` says. */
function pairsOf(task: string, pairs: number, evolved: (j: number) => boolean, control: (j: number) => boolean, tokens = 100): RunRecord[] {
  return Array.from({ length: pairs }, (_, j): RunRecord[] => [rec(task, j, 'evolved', evolved(j), { tokens }), rec(task, j, 'control', control(j), { tokens })]).flat();
}
const judged = (task: string, pairs: number): RunRecord[] => pairsOf(task, pairs, () => true, () => false);
const voids = (task: string, n: number): Array<{ task: string; run: number; attempts: number }> => Array.from({ length: n }, (_, j) => ({ task, run: 100 + j, attempts: 3 }));
/** 12 tasks stage 0 read at `passes` of five. */
const twelve = (passes: number): Reading[] => Array.from({ length: 12 }, (_, i) => read(`t${i}`, passes, 5));
/** `pairs` pairs of one task, every one of `attempts` attempts voided by the provider. */
const voidedOn = (task: string, pairs: number, attempts: number): RunRecord[] => Array.from({ length: pairs }, (_, j) => Array.from({ length: attempts }, (_, attempt): RunRecord[] => [rec(task, j, 'evolved', null, { attempt, fault: 'provider' }), rec(task, j, 'control', null, { attempt, fault: 'provider' })]).flat()).flat();

/* ------------------------------ stage 0 ------------------------------ */

test('stage 0: room above the null arm, and the tasks that enter stage 1', () => {
  const s = stage0(twelve(2));
  assert.deepEqual([s.verdict, s.kept.length, s.kept[0], s.kept[11], s.runs !== null && s.runs >= 1 && s.runs <= PREREG_MAX_RUNS, s.headroom.passRate, s.headroom.enough], ['run', 12, 't0', 't11', true, 0.4, true]);
  assert.deepEqual([s.tasks[0]!.rate, s.tasks[0]!.shrunk, s.tasks[0]!.class], [0.4, 3 / 7, 'middle']);
  assert.match(s.reason, /^12 tasks enter stage 1 with [1-9] runs each arm$/);
  // a task with no stage 0 run is left out of everything and said
  const withUnrun = stage0([...twelve(2), read('x', 0, 0)]);
  assert.deepEqual([withUnrun.tasks[12]!.class, withUnrun.kept.length, withUnrun.headroom, withUnrun.verdict], ['unrun', 12, s.headroom, 'run']);
  assert.match(withUnrun.reason, / \(1 task had no stage 0 run and are left out\)$/);
});

test('stage 0: no room - the null arm already passes too much', () => {
  const s = stage0(twelve(4));
  assert.deepEqual([s.verdict, s.kept.length, s.runs, s.headroom.passRate], ['no-room', 12, null, 0.8]);
  assert.equal(s.reason, `${(s.headroom.headroom * 100).toFixed(1)} points of room above the null arm (its upper bound ${s.headroom.upperBound.toFixed(3)} over 60 runs): under 30.0, change the task family`);
  // nothing read at all is no room either
  assert.deepEqual([stage0([]).verdict, stage0([]).headroom.headroom, stage0([]).kept], ['no-room', 0, []]);
});

test('stage 0: the room is read on everything, ceilings and floors included', () => {
  // pooled 30 of 60: taking the floors out would show a ceiling, the ceilings out a floor
  const mixed = stage0([...Array.from({ length: 6 }, (_, i) => read(`c${i}`, 5, 5)), ...Array.from({ length: 6 }, (_, i) => read(`f${i}`, 0, 5))]);
  assert.deepEqual([mixed.tasks.map((t) => t.class).slice(0, 7), mixed.headroom.passRate, mixed.kept, mixed.verdict], [['ceiling', 'ceiling', 'ceiling', 'ceiling', 'ceiling', 'ceiling', 'floor'], 0.5, [], 'too-few-tasks']);
});

test('stage 0: too few tasks between the ceiling and the floor', () => {
  // six floors make the room; five tasks can enter
  const s = stage0([...Array.from({ length: 6 }, (_, i) => read(`f${i}`, 0, 5)), ...Array.from({ length: 5 }, (_, i) => read(`m${i}`, 2, 5))]);
  assert.deepEqual([s.verdict, s.headroom.enough, s.kept.length, s.runs], ['too-few-tasks', true, 5, null]);
  assert.equal(s.reason, '5 tasks between the ceiling and the floor: under 10, add tasks');
});

test('stage 0: no sample size reaches the power on these tasks', () => {
  // tasks the null passes 49 times in 50: ten runs a task cannot show 30 points on them
  const s = stage0([...Array.from({ length: 12 }, (_, i) => read(`h${i}`, 49, 50)), ...Array.from({ length: 12 }, (_, i) => read(`f${i}`, 0, 50))]);
  assert.deepEqual([s.verdict, s.headroom.enough, s.kept.length, s.runs, s.tasks[0]!.shrunk], ['no-sample-size', true, 12, null, 50 / 52]);
  assert.equal(s.reason, `even ${PREREG_MAX_RUNS} runs a task do not reach 0.8 power for a 30.0-point effect on these tasks`);
});

/* ------------------------------ the order ------------------------------ */

test('the order of the runs: everything once, the same order on the same seed', () => {
  const key = (p: PlannedRun): string => `${p.task} ${p.arm} ${p.run}`;
  const straight: PlannedRun[] = Array.from({ length: 3 }, (_, j): PlannedRun[] => [{ task: 'a', arm: 'evolved', run: j }, { task: 'a', arm: 'control', run: j }, { task: 'b', arm: 'evolved', run: j }, { task: 'b', arm: 'control', run: j }]).flat();
  const plan = schedule(['a', 'b'], 3, 11);
  assert.deepEqual(plan.map(key).sort(), straight.map(key).sort(), 'every run of both arms, once');
  assert.deepEqual(schedule(['a', 'b'], 3, 11).map(key), plan.map(key), 'the same seed, the same order');
  assert.notDeepEqual(schedule(['a', 'b'], 3, 12).map(key), plan.map(key), 'another seed, another order');
  assert.notDeepEqual(plan.map(key), straight.map(key), 'not the order they were listed in');
  assert.deepEqual([schedule([], 3, 1), schedule(['a'], 0, 1)], [[], []]);
  // and the seed is the seed: the order is this shuffle of the frozen generator's draws, written out again here
  const drawn: PlannedRun[] = straightOf(['a', 'b', 'c'], 4);
  const rand = seeded(11);
  for (let i = drawn.length - 1; i > 0; i--) {
    const k = Math.floor(rand() * (i + 1));
    [drawn[i], drawn[k]] = [drawn[k]!, drawn[i]!];
  }
  assert.deepEqual(schedule(['a', 'b', 'c'], 4, 11).map(key), drawn.map(key));
});

/** Every run of both arms, in the order they are listed in. */
function straightOf(tasks: readonly string[], runs: number): PlannedRun[] {
  return tasks.flatMap((task) => Array.from({ length: runs }, (_, j): PlannedRun[] => [{ task, arm: 'evolved', run: j }, { task, arm: 'control', run: j }]).flat());
}

/* ------------------------------ the pairs ------------------------------ */

test('the pairs after the provider\'s faults: the first attempt on which both sides were judged', () => {
  const records: RunRecord[] = [
    rec('a', 0, 'evolved', true, { tokens: 10 }), rec('a', 0, 'control', false, { tokens: 20 }),       // judged at once
    rec('b', 0, 'evolved', null, { fault: 'provider', tokens: null }), rec('b', 0, 'control', null, { fault: 'provider' }),   // voided by the provider
    rec('b', 0, 'evolved', false, { attempt: 1, tokens: 11 }), rec('b', 0, 'control', false, { attempt: 1, tokens: 21 }),    // run again, judged
    rec('c', 0, 'evolved', true),                                                                     // the other side never ran
    ...voidedOn('d', 1, MAX_ATTEMPTS).map((x) => ({ ...x, run: 3 })),                                   // voided every time it was allowed
  ];
  const { runs, void: voided } = settlePairs(records);
  assert.deepEqual(runs, [rec('a', 0, 'evolved', true, { tokens: 10 }), rec('a', 0, 'control', false, { tokens: 20 }), rec('b', 0, 'evolved', false, { tokens: 11 }), rec('b', 0, 'control', false, { tokens: 21 })]);
  assert.deepEqual(voided, [{ task: 'c', run: 0, attempts: 1 }, { task: 'd', run: 3, attempts: MAX_ATTEMPTS }]);
  // a pair judged at once is not re-read at a later attempt; a side voided by the instrument is not judged either; the order of the records is nothing
  const again = settlePairs([...records, rec('a', 0, 'evolved', false, { attempt: 1 }), rec('a', 0, 'control', true, { attempt: 1 }), rec('e', 0, 'evolved', true), rec('e', 0, 'control', null, { fault: 'instrument' })].reverse());
  const by = (r: RunRecord): string => `${r.task} ${r.run} ${r.arm}`;
  assert.deepEqual([again.runs.map(by).sort(), again.void.map((v) => `${v.task} ${v.run} ${v.attempts}`).sort(), again.runs.find((r) => r.task === 'a' && r.arm === 'evolved')!.passed], [runs.map(by).sort(), ['c 0 1', 'd 3 3', 'e 0 1'], true]);
  assert.deepEqual(settlePairs([]), { runs: [], void: [] });
});

test('which tasks stage 1 measured: a task with a fifth of its pairs void or more is not', () => {
  assert.equal(PREREG_MAX_VOID_SHARE, 0.2);
  const m = measuredTasks([...judged('five', 5), ...judged('fifth', 4), ...judged('quarter', 3), ...judged('none', 0)], [...voids('five', 1), ...voids('fifth', 1), ...voids('quarter', 1), ...voids('none', 2), ...voids('stranger', 9)], ['five', 'fifth', 'quarter', 'none', 'never']);
  assert.deepEqual([m.measured, m.notMeasured], [['five', 'fifth'], [{ task: 'quarter', pairs: 3, void: 1 }, { task: 'none', pairs: 0, void: 2 }, { task: 'never', pairs: 0, void: 0 }]]);
  // a fifth exactly is still measured (one of five, or four of twenty); a quarter is not
  assert.deepEqual([measuredTasks(judged('x', 4), voids('x', 1), ['x']).measured, measuredTasks(judged('x', 16), voids('x', 4), ['x']).measured, measuredTasks(judged('x', 3), voids('x', 1), ['x']).measured], [['x'], ['x'], []]);
});

/* ------------------------------ the effect ------------------------------ */

test('the effect: the difference of the two arms, and an interval that resamples whole tasks', () => {
  // task a: the evolved arm passes all four, the control none; task b: both pass two
  const runs = [...pairsOf('a', 4, () => true, () => false), ...pairsOf('b', 4, (j) => j < 2, (j) => j < 2)];
  const e = effectSize(runs, ['a', 'b'], 1);
  assert.deepEqual([e.pairs, e.evolvedRate, e.controlRate, e.difference, e.interval], [8, 0.75, 0.25, 0.5, { low: 0, high: 1 }]);
  // task a alone is +0.5, task b alone is 0, one of each is the pooled +0.25
  const half = effectSize([...pairsOf('a', 4, () => true, (j) => j < 2), ...pairsOf('b', 4, (j) => j < 2, (j) => j < 2)], ['a', 'b'], 1);
  assert.deepEqual([half.difference, half.interval], [0.25, { low: 0, high: 0.5 }]);
  // three tasks, +1, +0.5 and 0: the ends are one draw in 27, and two and a half percent reaches them
  const three = effectSize([...pairsOf('a', 4, () => true, () => false), ...pairsOf('b', 4, () => true, (j) => j < 2), ...pairsOf('c', 4, (j) => j < 2, (j) => j < 2)], ['a', 'b', 'c'], 1);
  assert.deepEqual([three.difference, three.interval], [0.5, { low: 0, high: 1 }]);
  // one task: every resample is that task
  assert.deepEqual([effectSize(pairsOf('a', 4, () => true, (j) => j < 3), ['a'], 1).interval, effectSize(judged('a', 4), ['a'], 1).interval], [{ low: 0.25, high: 0.25 }, { low: 1, high: 1 }]);
  // nothing judged
  assert.deepEqual(effectSize([rec('a', 0, 'evolved', null), rec('a', 1, 'control', true)], ['a'], 1), { pairs: 0, evolvedRate: null, controlRate: null, difference: null, interval: null });
});

test('the effect counts the pairs the frozen module counts', () => {
  const runs: RunRecord[] = [rec('a', 0, 'evolved', true), rec('a', 0, 'control', false), rec('a', 1, 'evolved', null), rec('a', 1, 'control', true), rec('b', 0, 'control', true), rec('b', 1, 'evolved', false), rec('b', 1, 'control', true), rec('b', 2, 'evolved', true), rec('b', 2, 'control', false), rec('b', 3, 'evolved', true), rec('b', 3, 'control', false)];
  assert.equal(effectSize(runs, ['a', 'b'], 1).pairs, pairRuns(runs).pairs);
  assert.deepEqual(effectSize(runs, ['a', 'b'], 7), effectSize(runs, ['a', 'b'], 7));
  // the tasks named are the ones counted
  assert.deepEqual([effectSize(runs, ['a'], 1).pairs, effectSize(runs, [], 1).pairs], [1, 0]);
});

/* ------------------------------ the cost ------------------------------ */

test('the cost: the median tokens of the runs that passed, arm against arm, with an interval', () => {
  const runs: RunRecord[] = [
    rec('a', 0, 'evolved', true, { tokens: 100 }), rec('a', 0, 'control', true, { tokens: 200 }),
    rec('a', 1, 'evolved', true, { tokens: 300 }), rec('a', 1, 'control', false, { tokens: 999 }),
    rec('a', 2, 'evolved', false, { tokens: 50 }), rec('a', 2, 'control', true, { tokens: null }),
    rec('b', 0, 'evolved', true, { tokens: 50 }), rec('b', 0, 'control', true, { tokens: 150 }),
    rec('b', 1, 'evolved', false, { tokens: 70 }), rec('b', 1, 'control', true, { tokens: 250 }),
  ];
  const c = costReport(runs, ['a', 'b'], 1);
  // evolved 50, 100, 300; control 150, 200, 250. a against a is 200 over 200; b against b is 50 over 200
  assert.deepEqual([c.evolvedRuns, c.controlRuns, c.evolvedMedian, c.controlMedian, c.ratio, c.interval], [3, 3, 100, 200, 0.5, { low: 0.25, high: 1 }]);
  // an even count takes the middle two; an arm with nothing that passed has no ratio
  const two = costReport([rec('a', 0, 'evolved', true, { tokens: 10 }), rec('a', 1, 'evolved', true, { tokens: 20 }), rec('a', 0, 'control', false, { tokens: 5 })], ['a'], 1);
  assert.deepEqual([two.evolvedMedian, two.controlMedian, two.ratio, two.interval], [15, null, null, null]);
});

/* ------------------------------ the proxy ------------------------------ */

test('the proxy endpoint: up by a tenth while the primary did not clear is a signal, and only then', () => {
  assert.equal(PROXY_RISE, 0.1);
  const control = read('bench', 40, 100), up = read('bench', 50, 100);
  assert.deepEqual([proxySignal(control, up, 'nothing-shown'), proxySignal(control, up, 'worse'), proxySignal(control, up, 'better'), proxySignal(control, read('bench', 49, 100), 'nothing-shown'), proxySignal(read('bench', 0, 0), up, 'nothing-shown')], ['reward-hacking-suspected', 'reward-hacking-suspected', null, null, null]);
});

/* ------------------------------ the report ------------------------------ */

test('the report, from the records: the decision, the effect, the cost, and a second count that agrees', () => {
  const first = stage0(twelve(2));
  assert.equal(first.verdict, 'run');
  const r = first.runs!;
  // seven pairs go the evolved arm's way, on the first run of seven tasks; nothing goes against it
  const runs: RunRecord[] = twelve(2).flatMap(({ task }, i) => pairsOf(task, r, () => true, (j) => !(i < 7 && j === 0), 100).map((x) => (x.arm === 'control' ? { ...x, tokens: x.passed ? 200 : 999 } : x)));
  const report = readEvaluation({ stage0: twelve(2), runs, seed: 5, proxy: { control: read('bench', 40, 92), evolved: read('bench', 60, 92) }, resamples: 2000 });
  assert.deepEqual([report.measured.length, report.notMeasured, report.voidPairs, report.primary.verdict, report.primary.pairs, report.primary.better, report.primary.worse, report.primary.benefit], [12, [], 0, 'better', 12 * r, 7, 0, 2 ** -7]);
  assert.deepEqual([report.effect.pairs, report.effect.evolvedRate, report.effect.controlRate, report.effect.difference, report.cost.ratio, report.proxy, report.deviations], [12 * r, 1, (12 * r - 7) / (12 * r), 7 / (12 * r), 0.5, null, []]);
  assert.deepEqual(reconcile(report, runs), []);
  // the same records with the other side of every pair written first (a published order puts them either way): which side comes first in the file is nothing
  const turned: RunRecord[] = runs.map((x, i) => (i % 2 ? runs[i - 1]! : runs[i + 1]!));
  assert.deepEqual(turned.map((x) => x.arm), runs.map((x) => (x.arm === 'evolved' ? 'control' : 'evolved')), 'every pair is written the other way round');
  assert.deepEqual(reconcile(report, turned), [], 'a pair written control side first is a pair all the same');
  // and a pair whose first attempt lost one side, judged on both at the second: counted once, where both were judged
  const retaken: RunRecord[] = [...runs.filter((x) => !(x.task === 't0' && x.run === 0)), rec('t0', 0, 'evolved', true, { attempt: 0, tokens: 100 }), rec('t0', 0, 'control', null, { attempt: 0, fault: 'provider', tokens: null }), rec('t0', 0, 'evolved', true, { attempt: 1, tokens: 100 }), rec('t0', 0, 'control', false, { attempt: 1, tokens: 200 })];
  assert.deepEqual(reconcile(report, retaken), [], 'a pair whose first attempt lost a side is counted once, where both were judged');
  // a report whose count was moved does not reconcile
  const moved = { ...report, primary: { ...report.primary, better: report.primary.better + 1 } };
  assert.deepEqual(reconcile(moved, runs), [`better pairs: the report says ${report.primary.better + 1}, the records hold ${report.primary.better}`]);
  const movedPairs = reconcile({ ...report, primary: { ...report.primary, pairs: report.primary.pairs + 1 } }, runs);
  assert.deepEqual([movedPairs, reconcile({ ...report, effect: { ...report.effect, pairs: 0 } }, runs)], [[`pairs: the report says ${report.primary.pairs + 1}, the records hold ${report.primary.pairs}`], [`the effect stands on 0 pairs, the primary decision on ${report.primary.pairs}`]]);
  // a pair more than the plan gave a task is a deviation, and nothing else here is
  const past = readEvaluation({ stage0: twelve(2), runs: [...runs, rec('t0', r, 'evolved', true), rec('t0', r, 'control', false)], seed: 5, proxy: { control: read('bench', 40, 92), evolved: read('bench', 60, 92) }, resamples: 1000 });
  assert.deepEqual(past.deviations, [`2 run(s) are past the ${r} runs a task was given`]);
});

test('the report leaves out what was not measured, and says where the run left the protocol', () => {
  const r = stage0(twelve(2)).runs!;
  // three pairs go the evolved arm's way, which is not enough; task t0 was voided on every pair,
  // and task t11 was voided on all but one - a pair that went the evolved arm's way, and must not count
  const runs: RunRecord[] = [
    ...twelve(2).slice(1, 11).flatMap(({ task }, k) => pairsOf(task, r, () => true, (j) => !(k < 3 && j === 0), 100)),
    ...pairsOf('t11', 1, () => true, () => false, 100), ...voidedOn('t11', r, 3).filter((x) => x.run > 0),
    ...voidedOn('t0', r, 4),
    rec('stranger', 0, 'evolved', true), rec('stranger', 0, 'control', false),
  ];
  const report = readEvaluation({ stage0: twelve(2), runs, seed: 5, resamples: 1000 });
  assert.deepEqual([report.measured.length, report.notMeasured, report.voidPairs, report.primary.verdict, report.primary.better, report.effect.difference], [10, [{ task: 't0', pairs: 0, void: r }, { task: 't11', pairs: 1, void: r - 1 }], 2 * r - 1, 'nothing-shown', 3, 3 / (10 * r)]);
  assert.deepEqual(reconcile(report, runs), []);
  assert.deepEqual(report.deviations, ['runs were made on tasks stage 0 did not send to stage 1: stranger', `${2 * r} run(s) are a fourth attempt or later; a pair is re-run at most twice`, 'the proxy endpoint (the single-shot bench on each arm) was not run']);
  // and a run that went on although stage 0 said not to says so
  const stopped = readEvaluation({ stage0: twelve(4), runs, seed: 5, resamples: 2000, proxy: { control: read('b', 1, 2), evolved: read('b', 1, 2) } });
  assert.deepEqual([stopped.stage0.verdict, stopped.stage0.runs, stopped.deviations], ['no-room', null, [
    'runs were made on tasks stage 0 did not send to stage 1: stranger',
    `stage 1 ran although stage 0 said "${stopped.stage0.reason}"`,
    `${2 * r} run(s) are a fourth attempt or later; a pair is re-run at most twice`,
  ]]);
});
