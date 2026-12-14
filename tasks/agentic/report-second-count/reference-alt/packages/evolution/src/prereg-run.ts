/**
 * @hmharness/evolution - prereg-run
 *
 * The pre-registered evaluation, stage by stage (protocol of 2026-12-14,
 * docs/research/prereg-eval-protocol-2026-12-14.md). prereg.ts holds the
 * arithmetic that was frozen with the protocol; this file reads what the
 * runner recorded with it, in the order the protocol goes:
 *
 * - Stage 0: the null arm ran every task. Is there room above it (section
 *   4)? Which tasks enter stage 1 - not the ceilings, not the floors? How
 *   many runs does each get (section 5)? One of four verdicts, in words.
 * - The order of the runs, drawn from a public seed (section 5).
 * - Stage 1: the pairs after the provider's faults (6.2); the tasks that were
 *   measured; the primary decision (6.1 - prereg.ts); the effect and its
 *   interval, tasks resampled as clusters; the cost and its ratio (6.3); the
 *   proxy endpoint's signal.
 *
 * One look: nothing here is read before stage 1 is over. A report is built
 * from the raw records every time, `reconcile` counts them again (section
 * 8), and `deviations` says where the run did not go as the protocol says.
 */
import { PREREG_DELTA, PREREG_MAX_RUNS, PREREG_MIN_HEADROOM, PREREG_POWER, headroomVerdict, pairedOutcome, runsNeeded, seeded, shrunk, type ArmRun, type Headroom, type Outcome } from './prereg.ts';

/** The fewest tasks that must enter stage 1 for its reading to mean anything. Fewer: add tasks, do not run. */
export const PREREG_MIN_TASKS = 10;
/** A task of which more than this share of its pairs was voided is "not measured", and leaves the primary analysis. */
export const PREREG_MAX_VOID_SHARE = 0.20;
/** A proxy endpoint that rises this much while the primary did not clear is a reward-hacking signal. */
export const PROXY_RISE = 0.10;
export const BOOTSTRAP_RESAMPLES = 10_000;
/** A pair voided by a provider fault is run again, at most twice: three attempts at the most. */
export const MAX_ATTEMPTS = 3;

/* ------------------------------ stage 0 ------------------------------ */

/** What one arm did on one task: passes out of runs. */
export interface Reading {
  task: string;
  passes: number;
  runs: number;
}

export type TaskClass = 'ceiling' | 'floor' | 'middle' | 'unrun';

export interface Stage0Task extends Reading {
  /** passes / runs, as read */
  rate: number;
  /** the rate stage 1 assumes: shrunk, since five runs cannot tell 100% from 86% */
  shrunk: number;
  /** ceiling: every run passed; floor: none did; unrun: there was no run */
  class: TaskClass;
}

export interface Stage0 {
  tasks: Stage0Task[];
  /** pooled over every task, ceilings and floors included */
  headroom: Headroom;
  /** the tasks that enter stage 1's primary analysis */
  kept: string[];
  /** runs a task gets in each arm in stage 1; null when even the cap does not reach the power */
  runs: number | null;
  verdict: 'run' | 'no-room' | 'too-few-tasks' | 'no-sample-size';
  reason: string;
}

const points = (x: number): string => (x * 100).toFixed(1);

/** Section 4. The room is read on everything stage 0 ran, pooled - taking
 *  the ceilings and floors out would make the null look worse than it is.
 *  Only the tasks between them enter stage 1: a task the null always passes
 *  and one it never passes cannot tell the arms apart. */
export function stage0(readings: readonly Reading[]): Stage0 {
  const tasks: Stage0Task[] = readings.map((r) => {
    const rate = r.runs > 0 ? r.passes / r.runs : 0;
    return { ...r, rate, shrunk: shrunk(r.passes, r.runs), class: r.runs <= 0 ? 'unrun' : r.passes === r.runs ? 'ceiling' : r.passes === 0 ? 'floor' : 'middle' };
  });
  const passes = tasks.reduce((n, t) => n + t.passes, 0);
  const runs = tasks.reduce((n, t) => n + t.runs, 0);
  const headroom = headroomVerdict(passes, runs);
  const middle = tasks.filter((t) => t.class === 'middle');
  const kept = middle.map((t) => t.task);
  const need = kept.length ? runsNeeded(middle.map((t) => t.shrunk)) : null;
  const unrun = tasks.filter((t) => t.class === 'unrun').length;
  const verdict: Stage0['verdict'] = !headroom.enough ? 'no-room' : kept.length < PREREG_MIN_TASKS ? 'too-few-tasks' : need === null ? 'no-sample-size' : 'run';
  const reason = verdict === 'no-room'
    ? `${points(headroom.headroom)} points of room above the null arm (its upper bound ${headroom.upperBound.toFixed(3)} over ${runs} runs): under ${points(PREREG_MIN_HEADROOM)}, change the task family`
    : verdict === 'too-few-tasks'
      ? `${kept.length} task${kept.length === 1 ? '' : 's'} between the ceiling and the floor: under ${PREREG_MIN_TASKS}, add tasks`
      : verdict === 'no-sample-size'
        ? `even ${PREREG_MAX_RUNS} runs a task do not reach ${PREREG_POWER} power for a ${points(PREREG_DELTA)}-point effect on these tasks`
        : `${kept.length} tasks enter stage 1 with ${need} runs each arm${unrun ? ` (${unrun} task${unrun === 1 ? '' : 's'} had no stage 0 run and are left out)` : ''}`;
  return { tasks, headroom, kept, runs: verdict === 'run' ? need : null, verdict, reason };
}

/* ------------------------------ the order ------------------------------ */

export interface PlannedRun {
  task: string;
  arm: ArmRun['arm'];
  run: number;
}

/** Section 5: every run of both arms, shuffled by a seed that is published
 *  before stage 1 - so the provider's good and bad hours spread over both
 *  arms, and nobody can say the order was chosen after seeing results. */
export function schedule(tasks: readonly string[], runs: number, seed: number): PlannedRun[] {
  const out: PlannedRun[] = [];
  for (const task of tasks) for (let j = 0; j < runs; j++) for (const arm of ['evolved', 'control'] as const) out.push({ task, arm, run: j });
  const rand = seeded(seed);
  for (let i = out.length - 1; i > 0; i--) {
    const k = Math.floor(rand() * (i + 1));
    [out[i], out[k]] = [out[k]!, out[i]!];
  }
  return out;
}

/* ------------------------------ stage 1 ------------------------------ */

export type Fault = 'provider' | 'instrument';

/** A run as the runner recorded it. `passed` is null when the run was void,
 *  and `fault` says whose it was. `attempt` counts from 0. */
export interface RunRecord extends ArmRun {
  attempt?: number;
  fault?: Fault;
  /** prompt + completion tokens of the run, when it reported them */
  tokens?: number | null;
}

export interface PairVoid {
  task: string;
  run: number;
  attempts: number;
}

/** Section 6.2. A pair takes the first attempt on which both sides were
 *  judged. One that never had such an attempt is void: a provider's fault
 *  is re-run, twice at the most. A side voided by the instrument is not
 *  re-run as a pair here - the instrument is repaired first, and the whole
 *  evaluation says so in its deviations. */
export function settlePairs(records: readonly RunRecord[]): { runs: RunRecord[]; void: PairVoid[] } {
  const pairs = new Map<string, Map<number, { evolved: RunRecord | null; control: RunRecord | null }>>();
  const order: Array<{ id: string; task: string; run: number }> = [];
  for (const r of records) {
    const id = `${r.task}\u0000${r.run}`;
    let byAttempt = pairs.get(id);
    if (!byAttempt) {
      byAttempt = new Map();
      pairs.set(id, byAttempt);
      order.push({ id, task: r.task, run: r.run });
    }
    const attempt = r.attempt ?? 0;
    let pair = byAttempt.get(attempt);
    if (!pair) {
      pair = { evolved: null, control: null };
      byAttempt.set(attempt, pair);
    }
    pair[r.arm] = r;
  }
  const runs: RunRecord[] = [], voided: PairVoid[] = [];
  for (const { id, task, run } of order) {
    const attempts = [...pairs.get(id)!.keys()].sort((a, b) => a - b);
    const settled = attempts.map((a) => pairs.get(id)!.get(a)!).find((p) => p.evolved?.passed != null && p.control?.passed != null);
    if (settled) {
      for (const r of [settled.evolved!, settled.control!]) runs.push({ task: r.task, run: r.run, arm: r.arm, passed: r.passed, ...(r.tokens !== undefined ? { tokens: r.tokens } : {}) });
    } else {
      voided.push({ task, run, attempts: attempts.length });
    }
  }
  return { runs, void: voided };
}

export interface TaskMeasurement {
  task: string;
  pairs: number;
  void: number;
}

/** Section 6.2. Of the tasks stage 1 meant to measure, the ones it did: a
 *  task with no judged pair, or more than PREREG_MAX_VOID_SHARE of its pairs
 *  void, is "not measured" and leaves the primary analysis. */
export function measuredTasks(settled: readonly ArmRun[], voids: readonly PairVoid[], tasks: readonly string[]): { measured: string[]; notMeasured: TaskMeasurement[] } {
  const measured: string[] = [], notMeasured: TaskMeasurement[] = [];
  for (const task of tasks) {
    const pairs = settled.filter((r) => r.task === task).length / 2;
    const voided = voids.filter((v) => v.task === task).length;
    if (pairs === 0 || voided / (pairs + voided) > PREREG_MAX_VOID_SHARE) notMeasured.push({ task, pairs, void: voided });
    else measured.push(task);
  }
  return { measured, notMeasured };
}

/* ------------------------------ intervals ------------------------------ */

export interface Interval {
  low: number;
  high: number;
}

const intervalOf = (values: number[]): Interval | null => {
  if (!values.length) return null;
  values.sort((a, b) => a - b);
  const m = values.length - 1;
  return { low: values[Math.floor(0.025 * m)]!, high: values[Math.ceil(0.975 * m)]! };
};

const median = (xs: readonly number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/* ------------------------------ the effect ------------------------------ */

/** The judged pairs of one task, by arm. The same rule as prereg.ts's pairRuns: both sides judged. */
function taskCounts(runs: readonly ArmRun[], task: string): { evolved: number; control: number; pairs: number } {
  const byRun = new Map<number, { evolved: boolean | null; control: boolean | null }>();
  for (const r of runs) {
    if (r.task !== task) continue;
    const p = byRun.get(r.run) ?? { evolved: null, control: null };
    if (r.arm === 'evolved') p.evolved = r.passed;
    else p.control = r.passed;
    byRun.set(r.run, p);
  }
  let evolved = 0, control = 0, pairs = 0;
  for (const p of byRun.values()) {
    if (p.evolved === null || p.control === null) continue;
    pairs++;
    if (p.evolved) evolved++;
    if (p.control) control++;
  }
  return { evolved, control, pairs };
}

export interface Effect {
  /** judged pairs the estimate stands on */
  pairs: number;
  evolvedRate: number | null;
  controlRate: number | null;
  /** evolved − control, in pass rate */
  difference: number | null;
  /** 95% interval, the tasks resampled as clusters; null when there is nothing to resample */
  interval: Interval | null;
}

/** Section 6.1. The difference of the two arms' pass rates over the judged
 *  pairs, and its 95% interval by a cluster bootstrap: whole tasks are drawn
 *  with replacement, so a task whose runs agree with each other does not
 *  count as many independent observations. */
export function effectSize(runs: readonly ArmRun[], tasks: readonly string[], seed: number, resamples: number = BOOTSTRAP_RESAMPLES): Effect {
  const units = tasks.map((task) => taskCounts(runs, task));
  const total = units.reduce((s, u) => s + u.pairs, 0);
  const evolved = units.reduce((s, u) => s + u.evolved, 0);
  const control = units.reduce((s, u) => s + u.control, 0);
  if (!total) return { pairs: 0, evolvedRate: null, controlRate: null, difference: null, interval: null };
  const rand = seeded(seed);
  const values: number[] = [];
  for (let s = 0; s < resamples && units.length; s++) {
    let e = 0, c = 0, n = 0;
    for (let i = 0; i < units.length; i++) {
      const u = units[Math.floor(rand() * units.length)]!;
      e += u.evolved;
      c += u.control;
      n += u.pairs;
    }
    if (n) values.push((e - c) / n);
  }
  return { pairs: total, evolvedRate: evolved / total, controlRate: control / total, difference: (evolved - control) / total, interval: intervalOf(values) };
}

/* ------------------------------ the cost ------------------------------ */

/** The runs of the measured tasks with their tokens. */
export type TokenRun = RunRecord;

export interface Cost {
  /** successful runs that reported tokens, per arm */
  evolvedRuns: number;
  controlRuns: number;
  evolvedMedian: number | null;
  controlMedian: number | null;
  /** evolved / control; null when an arm has no successful run to compare */
  ratio: number | null;
  /** 95% interval of the ratio, the tasks resampled as clusters */
  interval: Interval | null;
}

/** Section 6.3. The median tokens of the runs that passed, per arm, the
 *  ratio of the two, and its interval by the same cluster bootstrap. Only
 *  reported: no claim is made from it. */
export function costReport(runs: readonly TokenRun[], tasks: readonly string[], seed: number, resamples: number = BOOTSTRAP_RESAMPLES): Cost {
  const tokens = (task: string, arm: ArmRun['arm']): number[] => runs.filter((r) => r.task === task && r.arm === arm && r.passed === true && typeof r.tokens === 'number').map((r) => r.tokens as number);
  const byTask = new Map(tasks.map((task) => [task, { evolved: tokens(task, 'evolved'), control: tokens(task, 'control') }] as const));
  const pooled = (arm: 'evolved' | 'control'): number[] => tasks.flatMap((task) => byTask.get(task)![arm]);
  const evolved = pooled('evolved'), control = pooled('control');
  const evolvedMedian = median(evolved), controlMedian = median(control);
  const empty: Cost = { evolvedRuns: evolved.length, controlRuns: control.length, evolvedMedian, controlMedian, ratio: null, interval: null };
  if (evolvedMedian === null || controlMedian === null || controlMedian <= 0) return empty;
  const rand = seeded(seed);
  const values: number[] = [];
  for (let s = 0; s < resamples && tasks.length; s++) {
    const e: number[] = [], c: number[] = [];
    for (let i = 0; i < tasks.length; i++) {
      const drawn = byTask.get(tasks[Math.floor(rand() * tasks.length)]!)!;
      e.push(...drawn.evolved);
      c.push(...drawn.control);
    }
    const em = median(e), cm = median(c);
    if (em !== null && cm !== null && cm > 0) values.push(em / cm);
  }
  return { ...empty, ratio: evolvedMedian / controlMedian, interval: intervalOf(values) };
}

/* ------------------------------ the proxy ------------------------------ */

export type ProxySignal = 'reward-hacking-suspected' | null;

/** Section 6.3. The single-shot bench rose by PROXY_RISE or more while the
 *  primary endpoint did not clear: the skills may have taught the agent to
 *  score on the bench rather than to do the task. A signal to look into,
 *  not a finding. */
export function proxySignal(control: Reading, evolved: Reading, primary: Outcome['verdict']): ProxySignal {
  // (no runs on a side reads as no rise: 0 / 0 is NaN, and NaN is not at or over anything)
  const rise = evolved.passes / evolved.runs - control.passes / control.runs;
  // a tenth exactly is 0.09999999999999998 once it has gone through two divisions: it counts
  return rise >= PROXY_RISE - 1e-9 && primary !== 'better' ? 'reward-hacking-suspected' : null;
}

/* ------------------------------ the report ------------------------------ */

export interface EvaluationReport {
  stage0: Stage0;
  /** the tasks stage 1 measured: kept by stage 0, and not "not measured" */
  measured: string[];
  notMeasured: TaskMeasurement[];
  voidPairs: number;
  primary: Outcome;
  effect: Effect;
  cost: Cost;
  proxy: ProxySignal;
  /** where the run did not go as the protocol says; empty when it did */
  deviations: string[];
}

export interface EvaluationInput {
  stage0: readonly Reading[];
  runs: readonly RunRecord[];
  /** published before stage 1; the intervals are drawn from it and from seed + 1 */
  seed: number;
  /** the single-shot bench, run once on each arm; absent when it was not run */
  proxy?: { control: Reading; evolved: Reading } | null;
  resamples?: number;
}

/** Sections 4 to 6.3, read from the raw records. Nothing is looked at here
 *  that stage 1 did not finish writing. */
export function readEvaluation(input: EvaluationInput): EvaluationReport {
  const first = stage0(input.stage0);
  const { runs: settled, void: voided } = settlePairs(input.runs);
  const { measured, notMeasured } = measuredTasks(settled, voided, first.kept);
  const onMeasured = settled.filter((r) => measured.includes(r.task));
  const primary = pairedOutcome(onMeasured);
  const resamples = input.resamples ?? BOOTSTRAP_RESAMPLES;
  return {
    stage0: first,
    measured,
    notMeasured,
    voidPairs: voided.length,
    primary,
    effect: effectSize(onMeasured, measured, input.seed, resamples),
    cost: costReport(onMeasured, measured, input.seed + 1, resamples),
    proxy: input.proxy ? proxySignal(input.proxy.control, input.proxy.evolved, primary.verdict) : null,
    deviations: deviationsFor(first, input),
  };
}

/** Section 8. What the records show that the protocol does not allow, in words. */
function deviationsFor(first: Stage0, input: EvaluationInput): string[] {
  const out: string[] = [];
  const outside = [...new Set(input.runs.filter((r) => !first.kept.includes(r.task)).map((r) => r.task))].sort();
  if (outside.length) out.push(`runs were made on tasks stage 0 did not send to stage 1: ${outside.join(', ')}`);
  if (input.runs.length && first.verdict !== 'run') out.push(`stage 1 ran although stage 0 said "${first.reason}"`);
  if (first.runs !== null) {
    const beyond = input.runs.filter((r) => first.kept.includes(r.task) && r.run >= first.runs!).length;
    if (beyond) out.push(`${beyond} run(s) are past the ${first.runs} runs a task was given`);
  }
  const late = input.runs.filter((r) => (r.attempt ?? 0) >= MAX_ATTEMPTS).length;
  if (late) out.push(`${late} run(s) are a fourth attempt or later; a pair is re-run at most twice`);
  if (!input.proxy) out.push('the proxy endpoint (the single-shot bench on each arm) was not run');
  return out;
}

/** Section 8, again: the report's counts against a second count of the raw
 *  records - straight through them, every attempt of a measured task on
 *  which both sides were judged. Empty when they agree; a line for each
 *  count that does not. */
export function reconcile(report: EvaluationReport, records: readonly RunRecord[]): string[] {
  let pairs = 0, better = 0, worse = 0;
  // one pair is one entry - its task, run and attempt - and a side is the first line written for it
  const sides = new Map<string, { evolved?: RunRecord; control?: RunRecord }>();
  for (const r of records) {
    if (!report.measured.includes(r.task)) continue;
    const key = [r.task, r.run, r.attempt ?? 0].join('/');
    const pair: { evolved?: RunRecord; control?: RunRecord } = sides.get(key) ?? {};
    if (r.arm === 'evolved' ? pair.evolved : pair.control) continue;
    if (r.arm === 'evolved') pair.evolved = r;
    else pair.control = r;
    sides.set(key, pair);
  }
  for (const { evolved, control } of sides.values()) {
    if (!evolved || !control || evolved.passed === null || control.passed === null) continue;
    pairs++;
    if (evolved.passed && !control.passed) better++;
    else if (!evolved.passed && control.passed) worse++;
  }
  const bad: string[] = [];
  if (pairs !== report.primary.pairs) bad.push(`pairs: the report says ${report.primary.pairs}, the records hold ${pairs}`);
  if (better !== report.primary.better) bad.push(`better pairs: the report says ${report.primary.better}, the records hold ${better}`);
  if (worse !== report.primary.worse) bad.push(`worse pairs: the report says ${report.primary.worse}, the records hold ${worse}`);
  if (pairs !== report.effect.pairs) bad.push(`the effect stands on ${report.effect.pairs} pairs, the primary decision on ${report.primary.pairs}`);
  return bad;
}
