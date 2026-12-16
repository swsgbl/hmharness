/**
 * @hmharness/cli - the agentic gate's executor
 *
 * The gate of a proposal's own task is @hmharness/evolution's (agentic-gate.ts
 * there): it needs someone who can make a task ready and run it under an
 * arm, and that is here, next to the driver.
 *
 *   hmh evolve ...          with evolution.agenticGate set in config.json
 *
 * What it does, and what it refuses to do:
 * - prepare: the task as the model wrote it is read strictly and checked by
 *   the controls that need no model (evaluation's agentic-proposal-task.ts).
 *   Only one that clears them is kept, under <home>/evolution/agentic/tasks/.
 *   One that does not is refused with every reason, and nothing is spent on
 *   it. The candidate's draft skill is copied beside it: it is the evolved arm.
 * - run: the driver (agentic-driver.ts) runs the task in a directory of its
 *   own, the way the pre-registered evaluation runs one (agentic-run.ts) -
 *   the evolved arm with the draft in the run's home, the control arm
 *   without it. Every run is one directory under <home>/evolution/agentic/runs/
 *   and one line of runs.jsonl beside it. The provider's file is gone before
 *   the run returns, however it ended.
 * - The tests the model wrote run as real processes on this machine, under no
 *   fence - in the controls before anything is spent, and in every run after.
 *   That is what evolution.agenticGate asks for, and why it is off by default.
 *
 * The gate of a part (evolution.parts.gate) is served by the same executor with
 *   other arms (2026-12-16): tasks(dir) checks a directory of tasks the home names
 *   without a model, and run gives each arm the context manager the gate named
 *   for it - the evolved arm the proposal, the control arm the setting in force -
 *   and a skill to neither. By that, and by nothing else, the arms differ.
 */
import { appendFileSync, cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';
import type { ProviderConfig } from '@hmharness/kernel';
import { checkProposalTask, checkTaskSet, isolationOf, loadAgenticTask, proposalTaskFrom, writeProposalTask, type ProposalTaskRunLimits } from '@hmharness/evaluation';
import { draftDir, registerAgenticRunner, type AgenticExecutor, type AgenticReadyTask, type AgenticRunOutcome, type GateArms } from '@hmharness/evolution';
import { DRIVER, LOADER, driverExecutor, type JudgeNote, type Outcome } from './agentic-run.ts';

/** How long one run of a proposal's task may take. A task a model writes to
 *  show one failure is small; the set's own tasks get 20 to 30 minutes. */
export const PROPOSAL_RUN_LIMITS: ProposalTaskRunLimits = { maxTurns: 20, timeoutMs: 900_000 };

/** The gate's room in a home: tasks/, arms/, runs/ and runs.jsonl. */
export const GATE_ROOM = ['evolution', 'agentic'] as const;

/** One run as <home>/evolution/agentic/runs.jsonl keeps it. */
export interface GateRunLine {
  at: string;
  task: string;
  arm: 'evolved' | 'control';
  /** this cycle's count of runs started, both arms */
  run: number;
  attempt: number;
  /** whether the run passed the task; null when it was not judged */
  passed: boolean | null;
  fault: 'provider' | 'instrument' | null;
  reason: string;
  /** the tokens the run reported; null when it reported none, or was not judged */
  tokens: number | null;
  /** how many compactions the run's context manager made */
  compactions: number;
  durationMs: number;
  /** how the judge read the workspace the run left - what counted, and why it
   *  failed when it did; null when the run was not judged, or timed out */
  judge: JudgeNote | null;
  /** under the gate's room */
  dir: string;
}

/** The run as the gate reads it. A run that reported no tokens spent none as
 *  far as the budget knows - the record says it reported none. */
export function runOutcomeOf(out: Outcome): AgenticRunOutcome {
  if (out.kind === 'judged') return { passed: out.passed, tokens: out.tokens ?? 0, fault: null, reason: out.reason, compactions: out.compactions };
  return { passed: null, tokens: 0, fault: out.fault, reason: out.error ? `${out.why} (${out.error})` : out.why };
}

/** The runs of an earlier cycle that hold this task's name are cleared when
 *  the task is made ready again: a finished run would be read, not repeated,
 *  and a run put aside as unfinished is kept for nothing. A run in flight -
 *  neither finished nor put aside - is left where it is. */
function clearOlderRuns(home: string, id: string): void {
  const runs = join(home, ...GATE_ROOM, 'runs');
  if (!existsSync(runs)) return;
  for (const name of readdirSync(runs)) {
    if (!name.startsWith(`${id}--`)) continue;
    const dir = join(runs, name);
    if (existsSync(join(dir, 'result.json')) || existsSync(join(dir, 'driver-error.json')) || name.includes('--unfinished-')) rmSync(dir, { recursive: true, force: true });
  }
}

/** The executor for one home, for one cycle: what the gate asks of it is
 *  answered with the controls and the driver. The count of runs starts at 1
 *  and the run directories carry a stamp, so two cycles never name a run
 *  alike. With arms whose difference is a context manager (the gate of a part),
 *  no skill is given to either arm and each runs under its own setting. */
export function carriedTaskExecutor(home: string, provider: ProviderConfig, arms?: GateArms): AgenticExecutor {
  const room = join(home, ...GATE_ROOM);
  const records = join(room, 'runs.jsonl');
  const controls = join(room, '.controls');
  /** by task id: the directory whose children are the evolved arm's skills */
  const skillsOf = new Map<string, string>();
  const stamp = Date.now().toString(36);
  let count = 0;
  return {
    tasks: async (dir) => {
      const set = resolve(dir);
      // before the controls, which run the tasks' tests: inside a checkout they could load what it installed
      const isolation = isolationOf(home);
      if ('refused' in isolation) return { problem: isolation.refused };
      const checked = await checkTaskSet(set, join(room, '.controls-set'));
      rmSync(join(room, '.controls-set'), { recursive: true, force: true });
      // one bad task and nothing is spent on any: the set is read whole or not at all
      const bad = checked.filter((c) => !c.ok);
      if (bad.length) return { problem: `${bad.length} of ${checked.length} task(s) in ${set} did not clear their controls: ${bad.map((c) => `${c.id ?? basename(c.dir)}: ${c.problem ?? c.controls?.problems.join(', ')}`).join('; ')}` };
      const ready: AgenticReadyTask[] = [];
      for (const c of checked) {
        if (!c.ok || !c.controls || !c.id) continue;
        clearOlderRuns(home, c.id);
        ready.push({ id: c.id, dir: c.dir, expect: { truth: c.controls.reference.truthTotal, visible: c.controls.reference.visibleTotal } });
      }
      return { ready };
    },
    prepare: async (value, name) => {
      const read = proposalTaskFrom(value, name);
      if (read.task === null) return { problem: read.problem ?? 'the task could not be read' };
      // before the controls, which run tests the model wrote: inside a checkout they could load what it installed
      const isolation = isolationOf(home);
      if ('refused' in isolation) return { problem: isolation.refused };
      const checked = await checkProposalTask(read.task, controls, PROPOSAL_RUN_LIMITS);
      // the controls take their copy away but leave the empty directory: the room keeps only what is kept
      rmSync(controls, { recursive: true, force: true });
      if (!checked.ok || !checked.expect) return { problem: checked.problems.join('; ') || 'the controls did not pass it' };
      // the candidate's draft is the evolved arm; without it the two arms would be one run twice
      const draft = draftDir(home, name);
      if (!existsSync(join(draft, 'SKILL.md'))) return { problem: 'the candidate has no draft skill under skills/draft: the evolved arm would be the control arm' };
      const dir = join(room, 'tasks', read.task.id);
      await writeProposalTask(read.task, dir, PROPOSAL_RUN_LIMITS);
      const armRoom = join(room, 'arms', read.task.id);
      await rmSync(armRoom, { recursive: true, force: true });
      const skills = join(armRoom, 'skills');
      mkdirSync(skills, { recursive: true });
      cpSync(draft, join(skills, basename(draft)), { recursive: true });
      skillsOf.set(read.task.id, skills);
      clearOlderRuns(home, read.task.id);
      return { id: read.task.id, dir, expect: checked.expect };
    },
    run: async ({ task, arm, attempt }) => {
      // driverExecutor gives a skills directory to the evolved arm alone (agentic-run.ts) - unless the arms
      // differ by a context manager, and then neither has one
      const skills = arms?.context ? null : (skillsOf.get(task.id) ?? null);
      if (!arms?.context && arm === 'evolved' && !skills) return { passed: null, tokens: 0, fault: 'instrument', reason: `the evolved arm of "${task.id}" has no draft skill: it would be the control arm` };
      const contextManager = arms?.context ? (arm === 'evolved' ? arms.context.evolved : arms.context.control) : undefined;
      const loaded = await loadAgenticTask(task.dir);
      const runDir = join(room, 'runs', `${task.id}--${arm}--${stamp}--${++count}`);
      const execute = driverExecutor({ driver: DRIVER, loader: LOADER, provider, skills, controlSkills: null, ...(contextManager ? { contextManager } : {}), expect: () => task.expect });
      const out = await execute({ task: loaded, arm, run: count, attempt, stage: 1, runDir });
      const line: GateRunLine = {
        at: new Date().toISOString(), task: task.id, arm, run: count, attempt,
        passed: out.kind === 'judged' ? out.passed : null,
        fault: out.kind === 'fault' ? out.fault : null,
        reason: out.kind === 'judged' ? out.reason : `${out.why}${out.error ? ` (${out.error})` : ''}`,
        tokens: out.kind === 'judged' ? out.tokens : null,
        durationMs: out.durationMs ?? 0,
        compactions: out.kind === 'judged' ? out.compactions : 0,
        judge: out.kind === 'judged' ? out.judge : null,
        dir: relative(room, runDir).replace(/\\/g, '/'),
      };
      appendFileSync(records, JSON.stringify(line) + '\n');
      return runOutcomeOf(out);
    },
  };
}

/** Said once at the cli's start: in this process, the tasks proposals carry
 *  are run by this (the gate asks - agentic-gate.ts in @hmharness/evolution). */
export function registerCarriedRunner(): void {
  registerAgenticRunner(carriedTaskExecutor);
}
