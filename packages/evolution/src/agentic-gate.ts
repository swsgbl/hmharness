/**
 * @hmharness/evolution - the agentic gate of a proposal's own task
 *
 * A proposal may carry a task that reproduces the failure mode it names (the
 * plan's stage 3.4, fifth part). The task is the proposal's to write, so it is
 * read strictly and checked by the controls that need no model before anything
 * is spent on it; only a task that clears them is kept and run.
 *
 * The gate runs the task under both arms - the draft skill in one home, not
 * in the other - run j against run j, and reads the pairs with the bench
 * gate's own decision (paired.ts): the same error rate, and the same words
 * about how few pairs it has. With at most MAX_REPEATS pairs it can call a
 * candidate worse only when nearly every pair goes against it; a reading
 * short of that is "no verdict", and the candidate goes on to the bench as
 * any other. What it can show - the failure mode the skill is for, on a
 * workspace written to show it - the single-shot bench cannot.
 *
 * It needs real model calls, so it is off unless the config asks for it
 * (evolution.agenticGate) AND the process can run a task: the driver that
 *  brings the model is the cli's, and this package must not depend on the
 *  cli. A process that has the driver says so here once at its start
 * (registerAgenticRunner); carriedGateOf reads the config and asks here, and
 *  a cycle is given what it returns. It stops at its token budget.
 *
 * The gate of a part (2026-12-16, the design's improvement E, fourth step -
 * second half) is the same reading with other arms: a proposal for a context
 * manager's setting is run on the tasks of a directory the home names, under
 * the setting in force and under the proposal, and by nothing else do the arms
 * differ. It is applied only if it is not worse on any task, the part was in
 * play (a compaction happened: tasks too short for one say nothing about a
 * context setting), and what it cost is within what the home allows.
 *
 * What the first real reading found (2026-12-16, DEVLOG 146), and this says
 * since: a task under which neither setting compacted says nothing about the
 * setting - its pairs are not counted, for the candidate or against it. And
 * `kept` on fewer pairs than the gate is registered for is not a reading that
 * anything was for the candidate: it is `too few pairs`, and nothing is
 * applied, unless the home asks for it (applyOnFewPairs).
 */
import type { HmhConfig, ProviderConfig } from '@hmharness/kernel';
import { MAX_REPEATS, MIN_PAIRED_TRIALS, MIN_REPEATS, REGRESSION_ALPHA, describePaired, pairedVerdict, weakNote, worseTail, type PairedVerdict } from './paired.ts';

/** A context manager's setting, as the part's gate gives one to each arm. */
export type GateContextManager = NonNullable<HmhConfig['contextManager']>;

export interface AgenticRunOutcome {
  /** whether the run passed the task; null when it was not judged */
  passed: boolean | null;
  tokens: number;
  fault: 'provider' | 'instrument' | null;
  reason: string;
  /** how many compactions the run's context manager made; absent where the runner does not say */
  compactions?: number;
}

/** A task that cleared the controls: where it is kept, and what a run of it must count. */
export interface AgenticReadyTask {
  id: string;
  dir: string;
  expect: { truth: number; visible: number };
}

export interface AgenticExecutor {
  /** The task a proposal carries, made ready: read strictly, checked without a
   *  model, kept. One that is refused comes back with the reason - and nothing
   *  is spent on it. */
  prepare(task: unknown, name: string): Promise<AgenticReadyTask | { problem: string }>;
  /** The tasks of a directory, each checked without a model - what the gate of
   *  a part reads. One bad task and the set is refused, and nothing is spent on
   *  any. Absent where only a carried task can be made ready. */
  tasks?(dir: string): Promise<{ ready: AgenticReadyTask[] } | { problem: string }>;
  /** One run of a ready task under one arm. */
  run(req: { task: AgenticReadyTask; arm: 'evolved' | 'control'; attempt: number }): Promise<AgenticRunOutcome>;
}

/** What makes the two arms differ. A carried task's gate needs none of this:
 *  the draft skill is the evolved arm. A part's gate gives each arm the
 *  context manager it runs under, and the arms differ by that and nothing else. */
export interface GateArms {
  context?: { evolved: GateContextManager; control: GateContextManager | undefined };
}

export interface AgenticGateOptions {
  /** the gate stops before the run that would start at or past this many tokens */
  maxTokens: number;
  /** runs an arm: MAX_REPEATS unless given, never fewer than MIN_REPEATS */
  repeats?: number;
}

/** The gate as a cycle is given it: who runs a task, and what may be spent. */
export interface CarriedGate {
  executor: AgenticExecutor;
  maxTokens: number;
  repeats?: number;
}

/** The gate is off, and this says why - the config does not ask for it, or
 *  asks and nothing in this process can run a task. */
export interface GateOff {
  off: string;
}

/** Who in this process can run a task, by home. The driver is the cli's; a
 *  process that has it says so here once at its start. The arms, when the gate
 *  is one whose arms differ by more than a draft skill (a part's gate). Null
 *  clears it, for the tests. */
export type AgenticRunner = (home: string, provider: ProviderConfig, arms?: GateArms) => AgenticExecutor | null;
let runner: AgenticRunner | null = null;
export function registerAgenticRunner(make: AgenticRunner | null): void {
  runner = make;
}

export const GATE_NOT_SET = 'the agentic gate is off (evolution.agenticGate is not set)';
export const GATE_NO_RUNNER = "evolution.agenticGate is set, but nothing in this process can run a task: the driver is the cli's";

/** What the config asks of the gate, and whether this process can deliver
 *  it. A config that asks and cannot be read is an error, said where the
 *  setting is. */
export function carriedGateOf(cfg: Pick<HmhConfig, 'evolution'>, home: string, provider: ProviderConfig, arms?: GateArms): CarriedGate | GateOff {
  const on = cfg.evolution?.agenticGate;
  if (!on) return { off: GATE_NOT_SET };
  if (!Number.isSafeInteger(on.maxTokens) || on.maxTokens <= 0) throw new Error('evolution.agenticGate.maxTokens must be a whole number of tokens above 0');
  if (on.repeats !== undefined && !Number.isSafeInteger(on.repeats)) throw new Error('evolution.agenticGate.repeats must be a whole number');
  const executor = runner?.(home, provider, arms) ?? null;
  if (!executor) return { off: GATE_NO_RUNNER };
  return { executor, maxTokens: on.maxTokens, ...(on.repeats !== undefined ? { repeats: on.repeats } : {}) };
}

export type AgenticReading = 'worse' | 'better' | 'no verdict' | 'not measured';

export interface AgenticGateVerdict {
  task: string;
  repeats: number;
  reading: AgenticReading;
  reason: string;
  paired: PairedVerdict;
  tokens: number;
  /** the tokens each arm's runs reported */
  tokensByArm: { evolved: number; control: number };
  /** how many compactions each arm's runs made; 0 where the runner does not say */
  compactions: { evolved: number; control: number };
  faults: { provider: number; instrument: number };
}

/** A pair a side was lost on is taken again whole, at most this often in all. */
export const AGENTIC_MAX_ATTEMPTS = 3;

/** A budget shared by every task of one gate: the gate stops before the run that would start at or past its limit. */
export interface TokenBudget {
  maxTokens: number;
  spent: number;
}

/** A ready task judged on both arms, run j against run j, with the bench gate's own decision (paired.ts). */
export async function judgeReadyTask(
  ready: AgenticReadyTask,
  exec: AgenticExecutor,
  budget: TokenBudget,
  opts: { repeats?: number },
  say: (line: string) => void = () => undefined,
): Promise<AgenticGateVerdict> {
  const repeats = Math.max(MIN_REPEATS, Math.min(MAX_REPEATS, opts.repeats ?? MAX_REPEATS));
  const verdict: AgenticGateVerdict = { task: ready.id, repeats, reading: 'not measured', reason: '', paired: { trials: 0, worse: 0, better: 0, p: 1, regression: false }, tokens: 0, tokensByArm: { evolved: 0, control: 0 }, compactions: { evolved: 0, control: 0 }, faults: { provider: 0, instrument: 0 } };
  const evolved: boolean[] = [];
  const control: boolean[] = [];
  let lostPairs = 0;
  let stopped: string | null = null;
  for (let run = 0; run < repeats && stopped === null; run++) {
    let judged: { evolved: boolean; control: boolean } | null = null;
    // the pair is taken again whole: a side judged on an attempt the other side
    // lost is not kept - it could never be paired
    for (let attempt = 0; attempt < AGENTIC_MAX_ATTEMPTS && judged === null && stopped === null; attempt++) {
      const sides: { evolved: boolean | null; control: boolean | null } = { evolved: null, control: null };
      for (const arm of ['control', 'evolved'] as const) {
        if (budget.spent >= budget.maxTokens) {
          stopped = `the token budget (${budget.maxTokens}) was reached before ${arm} run ${run + 1} of "${ready.id}"`;
          break;
        }
        const r = await exec.run({ task: ready, arm, attempt });
        budget.spent += Math.max(0, r.tokens);
        verdict.tokens += Math.max(0, r.tokens);
        verdict.tokensByArm[arm] += Math.max(0, r.tokens);
        verdict.compactions[arm] += r.compactions ?? 0;
        // a side a fault lost is not judged, and counts as its fault's; one
        // that came back with no verdict is none either - it could never be paired
        if (r.fault !== null) {
          verdict.faults[r.fault]++;
          if (r.fault === 'instrument') {
            stopped = `${arm} run ${run + 1} of "${ready.id}" was an instrument fault: ${r.reason}`;
            break;
          }
        } else sides[arm] = r.passed;
      }
      if (stopped !== null) break;
      // a side lost on this attempt is not kept: it could never be paired
      if (sides.evolved !== null && sides.control !== null) judged = { evolved: sides.evolved, control: sides.control };
    }
    if (judged) {
      evolved.push(judged.evolved);
      control.push(judged.control);
    } else if (stopped === null) lostPairs++;
  }
  const paired = pairedVerdict({ [ready.id]: control }, { [ready.id]: evolved });
  verdict.paired = paired;
  if (stopped !== null) {
    verdict.reason = stopped;
  } else if (lostPairs * 5 > repeats) {
    verdict.reason = `${lostPairs} of ${repeats} pairs of "${ready.id}" were lost (${verdict.faults.provider} to the provider): too few pairs to read`;
  } else if (paired.regression) {
    verdict.reading = 'worse';
    verdict.reason = describePaired(paired);
  } else if (worseTail(paired.better, paired.worse) <= REGRESSION_ALPHA) {
    verdict.reading = 'better';
    verdict.reason = describePaired(paired);
  } else {
    verdict.reading = 'no verdict';
    verdict.reason = `${describePaired(paired)} - too few pairs to judge either way`;
  }
  say(`  agentic gate, "${ready.id}": ${verdict.reading} - ${verdict.reason}${paired.weak ? ` (${paired.weak})` : ''}; ${verdict.tokens} tokens, ${verdict.faults.provider} provider fault(s), ${verdict.faults.instrument} instrument fault(s)`);
  return verdict;
}

/** The task a proposal carries, judged on both arms. `refused` is the reason
 *  the task was not run at all; `verdict` is null then. */
export async function judgeCarriedTask(
  task: unknown,
  name: string,
  exec: AgenticExecutor,
  opts: AgenticGateOptions,
  say: (line: string) => void = () => undefined,
): Promise<{ verdict: AgenticGateVerdict | null; refused: string | null }> {
  const ready = await exec.prepare(task, name);
  if ('problem' in ready) {
    say(`  the task "${name}" carries is not run: ${ready.problem}`);
    return { verdict: null, refused: ready.problem };
  }
  return { verdict: await judgeReadyTask(ready, exec, { maxTokens: opts.maxTokens, spent: 0 }, opts, say), refused: null };
}

/* ------------------------------ the gate of a part ------------------------------ */

export interface PartGateOptions {
  /** the directory of tasks the proposal is read on, as `hmh bench --agentic=<dir>` takes one */
  tasks: string;
  /** the gate stops before the run that would start at or past this many tokens, over every task */
  maxTokens: number;
  repeats?: number;
  /** the candidate's tokens, over all its runs, as a multiple of the setting in force's; DEFAULT_PART_COST_RATIO unless given */
  maxCostRatio?: number;
  /** apply a proposal that was not read worse although the tasks under which
   *  the part was in play made fewer pairs than the gate is registered for
   *  (MIN_PAIRED_TRIALS). Off unless asked: with 2 pairs a candidate 20 pass
   *  points worse on every task gets through almost always (simulated) */
  applyOnFewPairs?: boolean;
}

/** The candidate may cost this multiple of the setting in force's tokens, over the gate's runs. */
export const DEFAULT_PART_COST_RATIO = 1.5;

/** The gate of a part as a cycle is given it: who runs the tasks, the two settings, and what may be spent. */
export interface PartGate {
  executor: AgenticExecutor & { tasks(dir: string): Promise<{ ready: AgenticReadyTask[] } | { problem: string }> };
  opts: PartGateOptions;
}

export const PART_GATE_NOT_SET = 'the gate of a part is not asked for (evolution.parts.gate is not set)';
export const PART_GATE_NO_RUNNER = 'evolution.parts.gate is set, but nothing in this process can run a task: the driver is the cli\'s';

/** What the config asks of a part's gate, and whether this process can deliver it: off unless the gate is given; the settings of the config are read as the gate's others are - a wrong one is an error, said where it is. */
export function partTaskGateOf(cfg: Pick<HmhConfig, 'evolution'>, home: string, provider: ProviderConfig, arms: GateArms): PartGate | { off: string } {
  const on = cfg.evolution?.parts;
  if (typeof on !== 'object' || on === null || !on.gate) return { off: PART_GATE_NOT_SET };
  const g = on.gate;
  if (typeof g.tasks !== 'string' || !g.tasks.trim()) throw new Error('evolution.parts.gate.tasks must be a directory of tasks');
  if (!Number.isSafeInteger(g.maxTokens) || g.maxTokens <= 0) throw new Error('evolution.parts.gate.maxTokens must be a whole number of tokens above 0');
  if (g.repeats !== undefined && !Number.isSafeInteger(g.repeats)) throw new Error('evolution.parts.gate.repeats must be a whole number');
  if (g.maxCostRatio !== undefined && !(typeof g.maxCostRatio === 'number' && g.maxCostRatio >= 1)) throw new Error('evolution.parts.gate.maxCostRatio must be a number of 1 or more');
  if (g.applyOnFewPairs !== undefined && typeof g.applyOnFewPairs !== 'boolean') throw new Error('evolution.parts.gate.applyOnFewPairs must be true or false');
  const executor = runner?.(home, provider, arms) ?? null;
  if (!executor || !executor.tasks) return { off: PART_GATE_NO_RUNNER };
  return { executor: executor as PartGate['executor'], opts: { tasks: g.tasks, maxTokens: g.maxTokens, ...(g.repeats !== undefined ? { repeats: g.repeats } : {}), ...(g.maxCostRatio !== undefined ? { maxCostRatio: g.maxCostRatio } : {}), ...(g.applyOnFewPairs !== undefined ? { applyOnFewPairs: g.applyOnFewPairs } : {}) } };
}

/** How a part's gate read a proposal on real tasks. `kept`: not worse on any task under which the part was in play, the part in play, the cost within what was allowed, and enough pairs to read it - the one reading a proposal is applied on. `too few pairs`: nothing against it, but fewer pairs than the gate is registered for; nothing is applied unless the home asked. */
export type PartGateReading = 'kept' | 'worse' | 'not exercised' | 'cost regression' | 'too few pairs' | 'stopped' | 'not measured';

export interface PartGateVerdict {
  tasks: string;
  /** one per task that cleared its controls: how its pairs read */
  each: AgenticGateVerdict[];
  reading: PartGateReading;
  reason: string;
  /** what the gate spent, over every task */
  tokens: number;
  /** the candidate's tokens over all its runs, as a multiple of the setting in force's; 1 when neither reported any */
  costRatio: number;
  compactions: { evolved: number; control: number };
  /** the tasks that ran and under which a run compacted, under either setting: the ones that say something about a context setting */
  inPlay: string[];
  /** the tasks that ran and under which none did: they say nothing about the setting, and their pairs are not counted - for the candidate or against it */
  notInPlay: string[];
  /** the pairs over the tasks in play; the gate is registered for MIN_PAIRED_TRIALS of them */
  pairs: number;
}

/** Which of the tasks that ran say something about a context setting: those under which a run compacted, under either setting. The others say nothing, and their pairs are not counted; a task that did not run at all is in neither list. */
const byPlay = (each: readonly AgenticGateVerdict[]): { inPlay: string[]; notInPlay: string[]; pairs: number; counted: (v: AgenticGateVerdict) => boolean } => {
  const inPlay: string[] = [];
  const notInPlay: string[] = [];
  for (const v of each) {
    if (v.reading === 'not measured') continue;
    (v.compactions.evolved + v.compactions.control > 0 ? inPlay : notInPlay).push(v.task);
  }
  const counted = (v: AgenticGateVerdict): boolean => inPlay.includes(v.task);
  return { inPlay, notInPlay, pairs: each.reduce((n, v) => n + (counted(v) ? v.paired.trials : 0), 0), counted };
};

const pairWord = (n: number): string => `${n} pair${n === 1 ? '' : 's'}`;

/** Said when the tasks in play are too few for the pairs the gate is registered for, however many repeats a reading takes (at most MAX_REPEATS pairs a task): such a directory is read on few pairs every time, and only tasks under which the part is in play change that. Nothing, when the tasks in play can make the pairs. */
const shortDirectory = (inPlay: number): string => inPlay * MAX_REPEATS >= MIN_PAIRED_TRIALS
  ? ''
  : `; with ${inPlay} task(s) in play the directory can make at most ${inPlay * MAX_REPEATS} pairs (${MAX_REPEATS} a task at the most): never the ${MIN_PAIRED_TRIALS} the gate is registered for, whatever the repeats - only tasks under which the part is in play, added to the directory, change that; evolution.parts.gate.applyOnFewPairs applies a proposal on the pairs there are`;

/** A part's proposal read on real tasks: every task of the directory under both settings, paired, as a carried task is; then the whole of it - not worse on any task under which the part was in play, the part in play in at least one run, the cost within what was allowed, and enough pairs over the tasks in play for the reading to be one. The set is checked without a model first, and one bad task means nothing is spent on any. */
export async function judgePartSetting(gate: PartGate, say: (line: string) => void = () => undefined): Promise<PartGateVerdict | { refused: string }> {
  const set = await gate.executor.tasks(gate.opts.tasks);
  if ('problem' in set) {
    say(`  the gate of the part is not run: ${set.problem}`);
    return { refused: set.problem };
  }
  if (!set.ready.length) return { refused: `no task in ${gate.opts.tasks} cleared its controls` };
  const budget: TokenBudget = { maxTokens: gate.opts.maxTokens, spent: 0 };
  const each: AgenticGateVerdict[] = [];
  for (const ready of set.ready) {
    const verdict = await judgeReadyTask(ready, gate.executor, budget, gate.opts, say);
    each.push(verdict);
    if (verdict.reading === 'not measured') break;
  }
  return readPartGate(gate.opts.tasks, each, gate.opts, say);
}

/** The whole of the reading, over the tasks that ran: not worse on any task the part was in play under, the part in play in at least one run, the cost within what was allowed, and enough pairs over the tasks in play - in that order, for the first that fails says the reading. */
function readPartGate(tasks: string, each: AgenticGateVerdict[], opts: PartGateOptions, say: (line: string) => void): PartGateVerdict {
  const tokens = each.reduce((n, v) => n + v.tokens, 0);
  const byArm = { evolved: each.reduce((n, v) => n + v.tokensByArm.evolved, 0), control: each.reduce((n, v) => n + v.tokensByArm.control, 0) };
  const compactions = { evolved: each.reduce((n, v) => n + v.compactions.evolved, 0), control: each.reduce((n, v) => n + v.compactions.control, 0) };
  // what the candidate cost, as a multiple of the setting in force; neither reporting any is a cost alike
  const costRatio = byArm.control > 0 ? byArm.evolved / byArm.control : 1;
  const play = byPlay(each);
  const out: PartGateVerdict = { tasks, each, reading: 'not measured', reason: '', tokens, costRatio, compactions, inPlay: play.inPlay, notInPlay: play.notInPlay, pairs: play.pairs };
  const stopped = each.find((v) => v.reading === 'not measured');
  // behind on a task the part was in play under - more pairs against the candidate than for it, judged with enough
  // pairs or not: a person's configuration is not changed on a candidate that lost anywhere it was read, and "too
  // few pairs to call it worse" is no recommendation either
  const behind = each.filter((v) => play.counted(v) && v.paired.worse > v.paired.better);
  const allowed = opts.maxCostRatio ?? DEFAULT_PART_COST_RATIO;
  const tally = (): string => `the candidate ${byArm.evolved} tokens against ${byArm.control}, ${compactions.evolved} compactions against ${compactions.control}`;
  // the tasks that said nothing about the setting, by name and by what their pairs were
  const apart = (): string => (out.notInPlay.length ? `; ${out.notInPlay.length} task(s) under which no run compacted, not counted: ${each.filter((v) => out.notInPlay.includes(v.task)).map((v) => `"${v.task}" ${v.paired.worse} worse against ${v.paired.better} better`).join(', ')}` : '');
  if (stopped) {
    out.reading = 'stopped';
    out.reason = `${stopped.task}: ${stopped.reason}`;
  } else if (behind.length) {
    out.reading = 'worse';
    out.reason = `behind on ${behind.map((v) => `"${v.task}"`).join(', ')}: ${behind.map((v) => v.reason).join('; ')} (${tally()})`;
  } else if (!out.inPlay.length) {
    out.reading = 'not exercised';
    out.reason = `no run of ${each.length} task(s) reached a compaction under either setting: the part was not in play, and the tasks say nothing about it`;
  } else if (costRatio > allowed) {
    out.reading = 'cost regression';
    out.reason = `${tally()}: ${costRatio.toFixed(2)} times the setting in force's, and ${allowed} is the most allowed`;
  } else if (out.pairs < MIN_PAIRED_TRIALS && !opts.applyOnFewPairs) {
    // not worse is not "for": the gate is registered for MIN_PAIRED_TRIALS pairs, and on fewer it says
    // how weak it is - a person's configuration is not changed on that
    out.reading = 'too few pairs';
    out.reason = `not worse on ${out.inPlay.length} task(s) in play, but only ${pairWord(out.pairs)} over them: ${weakNote(out.pairs)}; nothing is applied (${tally()})${apart()}${shortDirectory(out.inPlay.length)}`;
  } else {
    out.reading = 'kept';
    const better = each.filter((v) => play.counted(v) && v.reading === 'better').length;
    const few = out.pairs < MIN_PAIRED_TRIALS ? `; kept on ${pairWord(out.pairs)}, under the ${MIN_PAIRED_TRIALS} the gate is registered for, as the home asked${shortDirectory(out.inPlay.length)}` : '';
    out.reason = `not worse on ${out.inPlay.length} task(s) in play${better ? `, better on ${better}` : ''}; ${pairWord(out.pairs)}${apart()}; ${tally()}; ${costRatio.toFixed(2)} times the tokens${few}`;
  }
  say(`  the gate of the part: ${out.reading} - ${out.reason}`);
  return out;
}
