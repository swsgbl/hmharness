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
 */
import type { HmhConfig, ProviderConfig } from '@hmharness/kernel';
import { MAX_REPEATS, MIN_REPEATS, REGRESSION_ALPHA, describePaired, pairedVerdict, worseTail, type PairedVerdict } from './paired.ts';

export interface AgenticRunOutcome {
  /** whether the run passed the task; null when it was not judged */
  passed: boolean | null;
  tokens: number;
  fault: 'provider' | 'instrument' | null;
  reason: string;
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
  /** One run of a ready task under one arm. */
  run(req: { task: AgenticReadyTask; arm: 'evolved' | 'control'; attempt: number }): Promise<AgenticRunOutcome>;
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

/** Who in this process can run a carried task, by home. The driver is the
 *  cli's; a process that has it says so here once at its start. Null clears
 *  it, for the tests. */
export type AgenticRunner = (home: string, provider: ProviderConfig) => AgenticExecutor | null;
let runner: AgenticRunner | null = null;
export function registerAgenticRunner(make: AgenticRunner | null): void {
  runner = make;
}

export const GATE_NOT_SET = 'the agentic gate is off (evolution.agenticGate is not set)';
export const GATE_NO_RUNNER = "evolution.agenticGate is set, but nothing in this process can run a task: the driver is the cli's";

/** What the config asks of the gate, and whether this process can deliver
 *  it. A config that asks and cannot be read is an error, said where the
 *  setting is. */
export function carriedGateOf(cfg: Pick<HmhConfig, 'evolution'>, home: string, provider: ProviderConfig): CarriedGate | GateOff {
  const on = cfg.evolution?.agenticGate;
  if (!on) return { off: GATE_NOT_SET };
  if (!Number.isSafeInteger(on.maxTokens) || on.maxTokens <= 0) throw new Error('evolution.agenticGate.maxTokens must be a whole number of tokens above 0');
  if (on.repeats !== undefined && !Number.isSafeInteger(on.repeats)) throw new Error('evolution.agenticGate.repeats must be a whole number');
  const executor = runner?.(home, provider) ?? null;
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
  faults: { provider: number; instrument: number };
}

/** A pair a side was lost on is taken again whole, at most this often in all. */
export const AGENTIC_MAX_ATTEMPTS = 3;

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
  const repeats = Math.max(MIN_REPEATS, Math.min(MAX_REPEATS, opts.repeats ?? MAX_REPEATS));
  const verdict: AgenticGateVerdict = { task: ready.id, repeats, reading: 'not measured', reason: '', paired: { trials: 0, worse: 0, better: 0, p: 1, regression: false }, tokens: 0, faults: { provider: 0, instrument: 0 } };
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
        if (verdict.tokens >= opts.maxTokens) {
          stopped = `the token budget (${opts.maxTokens}) was reached before ${arm} run ${run + 1} of "${ready.id}"`;
          break;
        }
        const r = await exec.run({ task: ready, arm, attempt });
        verdict.tokens += Math.max(0, r.tokens);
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
  return { verdict, refused: null };
}
