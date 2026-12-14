/**
 * @hmharness/evaluation - agentic task controls
 *
 * A task is valid only when its controls pass, and none of them needs a
 * model (protocol, section 3). Each control judges one workspace:
 *
 *   reference   ws/ + reference/      must pass - the fix that was really
 *                                     made solves the task as it is judged
 *   setup       ws/                  must fail the truth and pass every
 *                                     visible test - there is something to
 *                                     fix, and what the agent can see is
 *                                     not already broken
 *   alternate   ws/ + reference-alt/  must pass too - the truth is not
 *                                     written to the one fix
 *
 * The smoke control - a one-line task runs end to end - needs a model; the
 * runner takes it before a set is run. These three are what a task must
 * clear before anything is spent on it, and they also fix what a judged run
 * of the task must count: the tests the reference ran, and no others.
 */
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { listAgenticTasks, type AgenticTask } from './agentic-task.ts';
import { judgeWorkspace, materializeWorkspace, runTestFiles, type JudgeResult, type RunTests, type TestCount } from './agentic-judge.ts';

export interface ControlReadings {
  hasReference: boolean;
  reference: JudgeResult;
  setup: JudgeResult;
  /** null when the task has no alternate solution */
  alternate: JudgeResult | null;
}

export interface ControlsVerdict {
  ok: boolean;
  /** what a judged run of this task must count; null unless ok */
  expect: TestCount | null;
  /** what is wrong with the task, in the order the controls go; empty when ok */
  problems: string[];
}

const said = (r: JudgeResult): string => `${r.outcome} (${r.reason}; truth ${r.truthPass}/${r.truthTotal}, visible ${r.visiblePass}/${r.visibleTotal})`;
const sameTests = (a: JudgeResult, b: JudgeResult): boolean => a.truthTotal === b.truthTotal && a.visibleTotal === b.visibleTotal;
const counts = (r: JudgeResult): string => `truth ${r.truthTotal}, visible ${r.visibleTotal}`;

/** The three controls as one verdict on the task. */
export function controlsVerdict(c: ControlReadings): ControlsVerdict {
  return verdictOf(c, true);
}

/** The same controls for a task a proposal brings (agentic-proposal-task.ts).
 *  Nobody but its author wrote a second fix, so the task has no alternate and
 *  is not asked for one; everything else is asked as it is. What that leaves
 *  open - the truth may be written to the one fix - is why such a task may
 *  back a proposal's own gate and no claim under the protocol. */
export function proposalControlsVerdict(c: ControlReadings): ControlsVerdict {
  return verdictOf(c, false);
}

function verdictOf(c: ControlReadings, alternateRequired: boolean): ControlsVerdict {
  const problems: string[] = [];
  if (!c.hasReference) problems.push('no reference solution in the task (reference/)');
  else if (c.reference.outcome !== 'pass') problems.push(`the reference solution does not pass: ${said(c.reference)}`);
  if (c.setup.outcome === 'pass') problems.push('the starting workspace already passes: there is nothing to fix');
  else if (c.setup.outcome === 'harness') problems.push(`the starting workspace's test log could not be read: ${said(c.setup)}`);
  else {
    if (c.setup.truthTotal === 0) problems.push('no truth test ran on the starting workspace');
    if (c.setup.visiblePass !== c.setup.visibleTotal) problems.push(`the visible tests do not all pass on the starting workspace: ${c.setup.visiblePass}/${c.setup.visibleTotal}`);
  }
  if (!sameTests(c.setup, c.reference)) problems.push(`the starting workspace and the reference do not run the same tests (${counts(c.setup)} against ${counts(c.reference)})`);
  if (c.alternate === null) {
    if (alternateRequired) problems.push('no alternate solution in the task (reference-alt/): the truth may be written to the one fix');
  } else {
    if (c.alternate.outcome !== 'pass') problems.push(`the alternate solution does not pass: ${said(c.alternate)}`);
    if (!sameTests(c.alternate, c.reference)) problems.push(`the alternate solution and the reference do not run the same tests (${counts(c.alternate)} against ${counts(c.reference)})`);
  }
  const ok = problems.length === 0;
  return { ok, expect: ok ? { truth: c.reference.truthTotal, visible: c.reference.visibleTotal } : null, problems };
}

export interface TaskControls extends ControlsVerdict {
  reference: JudgeResult;
  setup: JudgeResult;
  alternate: JudgeResult | null;
}

/** A task's three controls, each on a fresh copy of its workspace under
 *  `scratchDir`. The copies are removed afterwards whatever happens. */
export async function checkTask(task: AgenticTask, scratchDir: string, run: RunTests = runTestFiles): Promise<TaskControls> {
  const room = join(scratchDir, 'controls');
  await rm(room, { recursive: true, force: true });
  try {
    const hasReference = existsSync(join(task.dir, 'reference'));
    const reference = await judgeWorkspace(task, await materializeWorkspace(task, join(room, 'reference-ws'), hasReference ? 'reference' : undefined), null, run);
    const setup = await judgeWorkspace(task, await materializeWorkspace(task, join(room, 'setup-ws')), null, run);
    const alternate = existsSync(join(task.dir, 'reference-alt')) ? await judgeWorkspace(task, await materializeWorkspace(task, join(room, 'alternate-ws'), 'reference-alt'), null, run) : null;
    return { ...controlsVerdict({ hasReference, reference, setup, alternate }), reference, setup, alternate };
  } finally {
    await rm(room, { recursive: true, force: true });
  }
}

export interface TaskSetCheck {
  dir: string;
  id: string | null;
  ok: boolean;
  /** the controls' verdict on a task that could be loaded */
  controls: TaskControls | null;
  /** why the directory is not a task at all; null when it is one */
  problem: string | null;
}

/** Every task in a set, each checked on its own: one bad task does not stop the others. */
export async function checkTaskSet(setDir: string, scratchDir: string, run: RunTests = runTestFiles): Promise<TaskSetCheck[]> {
  const out: TaskSetCheck[] = [];
  // runs are paired and reported by id: two tasks with one id would be read as one
  const seen = new Set<string>();
  for (const entry of await listAgenticTasks(setDir)) {
    if (!entry.task) {
      out.push({ dir: entry.dir, id: null, ok: false, controls: null, problem: entry.problem });
      continue;
    }
    const id = entry.task.meta.id;
    if (seen.has(id)) {
      out.push({ dir: entry.dir, id, ok: false, controls: null, problem: `another task in the set is already called ${id}` });
      continue;
    }
    seen.add(id);
    const controls = await checkTask(entry.task, join(scratchDir, id), run);
    out.push({ dir: entry.dir, id, ok: controls.ok, controls, problem: null });
  }
  return out;
}
