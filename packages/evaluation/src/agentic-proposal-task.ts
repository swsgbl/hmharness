/**
 * @hmharness/evaluation - a task a proposal brings
 *
 * A proposal of the evolution loop may carry a task that reproduces the
 * failure mode it names (the plan's stage 3.4, fifth part): a workspace, tests
 * the agent can see, tests it cannot, and a fix. It is written by a model, so
 * it is treated as one:
 *
 *   - read strictly before anything is written - kinds, paths, sizes;
 *   - checked by the controls that need no model before it is kept: the
 *     visible tests pass on the starting workspace, the truth fails there and
 *     really ran, the fix passes;
 *   - asked for no alternate solution, because nobody but its author wrote a
 *     second fix. That is exactly what it cannot show - that the truth is not
 *     written to the one fix - so such a task may back a proposal's own gate
 *     and no claim under the protocol (tasks/agentic holds the tasks that
 *     have an alternate).
 */
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isTaskId, isWorkspacePath, loadAgenticTask, type AgenticTask } from './agentic-task.ts';
import { runTestFiles, type JudgeResult, type RunTests } from './agentic-judge.ts';
import { checkTask, proposalControlsVerdict, type ControlsVerdict } from './agentic-controls.ts';

export interface ProposalTask {
  id: string;
  /** what the agent is told (task.md) */
  md: string;
  /** the starting workspace, by path: the defect included */
  files: Record<string, string>;
  /** tests the agent can see and run; every one must pass on the starting workspace */
  tests: Record<string, string>;
  /** tests the agent never sees; at least one must fail on the starting workspace */
  truthTests: Record<string, string>;
  /** the fix, by path, laid over the workspace */
  reference: Record<string, string>;
}

/** A task written by a model is kept small on purpose: its tests run three
 *  times before anything else is spent on it, and a workspace of this size is
 *  enough to reproduce a failure of the agent's. */
export const PROPOSAL_TASK_LIMITS = { files: 12, tests: 8, truthTests: 6, reference: 12, charsPerFile: 32 * 1024, charsTotal: 128 * 1024, mdChars: 8 * 1024 } as const;

/** What a proposal's task says about where it came from. */
export const PROPOSAL_TASK_SOURCE = 'written by a proposal of the evolution loop; no alternate solution';

/** How long one run of it may take: the gate that runs it sets both. */
export interface ProposalTaskRunLimits {
  maxTurns: number;
  timeoutMs: number;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const shown = (s: string): string => JSON.stringify(s.length > 80 ? `${s.slice(0, 80)}…` : s);

/** The id of a task directory, made of a proposal's name: the rule every task
 *  id meets (agentic-task.ts), by keeping its letters, digits, dots, dashes
 *  and underscores. Null when nothing is left to make one of. */
function idFrom(name: string): string | null {
  const id = name.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[._-]+/, '').slice(0, 64).replace(/[._-]+$/, '');
  return isTaskId(id) ? id : null;
}

/** One "path: content" group of a proposal's task, or null after saying why not. */
function filesOf(value: unknown, what: string, max: number, problems: string[]): Record<string, string> | null {
  if (!isRecord(value)) {
    problems.push(`${what} must be an object of workspace paths to file contents`);
    return null;
  }
  const out: Record<string, string> = {};
  for (const [p, content] of Object.entries(value)) {
    if (!isWorkspacePath(p)) {
      problems.push(`${what}: ${shown(p)} is not a workspace path`);
      return null;
    }
    if (typeof content !== 'string') {
      problems.push(`${what}: ${shown(p)} is not a string`);
      return null;
    }
    out[p] = content;
  }
  if (Object.keys(out).length > max) {
    problems.push(`${what} holds more than ${max} file(s)`);
    return null;
  }
  return out;
}

/** A proposal's `task` as a task, or every reason it cannot be one. `name` is
 *  the proposal's; the task takes its id from it. */
export function proposalTaskFrom(value: unknown, name: string): { task: ProposalTask | null; problem: string | null } {
  if (!isRecord(value)) return { task: null, problem: 'task must be an object' };
  const problems: string[] = [];
  const id = idFrom(name);
  if (!id) problems.push('no task id can be made of the proposal\'s name');
  const md = value.md;
  if (typeof md !== 'string' || !md.trim()) problems.push('task.md says nothing');
  else if (md.length > PROPOSAL_TASK_LIMITS.mdChars) problems.push(`task.md is longer than ${PROPOSAL_TASK_LIMITS.mdChars} characters`);
  const files = filesOf(value.files, 'files', PROPOSAL_TASK_LIMITS.files, problems);
  const tests = value.tests === undefined ? {} : filesOf(value.tests, 'tests', PROPOSAL_TASK_LIMITS.tests, problems);
  const truthTests = filesOf(value.truthTests, 'truthTests', PROPOSAL_TASK_LIMITS.truthTests, problems);
  const reference = filesOf(value.reference, 'reference', PROPOSAL_TASK_LIMITS.reference, problems);
  if (files && Object.keys(files).length === 0) problems.push('files is empty: no starting workspace');
  if (truthTests && Object.keys(truthTests).length === 0) problems.push('truthTests is empty: nothing could judge the task');
  if (reference && Object.keys(reference).length === 0) problems.push('reference is empty: no fix to check the truth against');
  if (files && tests && truthTests && reference) {
    // every group is measured on its own: a path the fix changes is in two groups
    const everywhere: Array<[string, string]> = ([['files', files], ['tests', tests], ['truthTests', truthTests], ['reference', reference]] as Array<[string, Record<string, string>]>).flatMap(([what, group]) => Object.entries(group).map(([p, c]): [string, string] => [`${what}/${p}`, c]));
    const long = everywhere.filter(([, c]) => c.length > PROPOSAL_TASK_LIMITS.charsPerFile).map(([p]) => p);
    if (long.length) problems.push(`${long.length} file(s) longer than ${PROPOSAL_TASK_LIMITS.charsPerFile} characters: ${long.slice(0, 3).join(', ')}`);
    const total = everywhere.reduce((n, [, c]) => n + c.length, 0);
    if (total > PROPOSAL_TASK_LIMITS.charsTotal) problems.push(`the task is larger than ${PROPOSAL_TASK_LIMITS.charsTotal} characters in all`);
    const twice = Object.keys(tests).filter((p) => p in files);
    if (twice.length) problems.push(`in files and in tests: ${twice.slice(0, 3).join(', ')}`);
    // the truth is hidden by being outside the workspace; a truth test the agent can read is no truth
    const readable = Object.keys(truthTests).filter((p) => p in files || p in tests);
    if (readable.length) problems.push(`truth tests are in the workspace, where the agent can read them: ${readable.slice(0, 3).join(', ')}`);
    const touched = Object.keys(reference).filter((p) => p in truthTests);
    if (touched.length) problems.push(`the fix overwrites a truth test: ${touched.slice(0, 3).join(', ')}`);
    // a truth test named like a visible test makes the test log unreadable (two
    // lines with one name), and the controls could only say "log could not be
    // read" - said here, where the name is
    const unnamed = Object.keys(truthTests).filter((p) => !/['"]truth:/.test(truthTests[p]!));
    if (unnamed.length) problems.push(`truth tests are named "truth: ...", so that no visible test shares their name: ${unnamed.slice(0, 3).join(', ')}`);
    const masquerading = Object.keys(tests).filter((p) => /['"]truth:/.test(tests[p]!));
    if (masquerading.length) problems.push(`visible tests are not named "truth: ...", that name is the truth's: ${masquerading.slice(0, 3).join(', ')}`);
  }
  if (problems.length || !id || typeof md !== 'string' || !files || !tests || !truthTests || !reference) return { task: null, problem: problems.join('; ') };
  return { task: { id, md, files, tests, truthTests, reference }, problem: null };
}

/** The task written as a task directory under `dir` - the layout of every task
 *  (agentic-task.ts), without an alternate - and read back the way every task
 *  is: strictly. Whatever was at `dir` is replaced. */
export async function writeProposalTask(task: ProposalTask, dir: string, limits: ProposalTaskRunLimits): Promise<AgenticTask> {
  await rm(dir, { recursive: true, force: true });
  const put = async (rel: string, text: string): Promise<void> => {
    await mkdir(dirname(join(dir, rel)), { recursive: true });
    await writeFile(join(dir, rel), text, 'utf8');
  };
  for (const [p, c] of Object.entries(task.files)) await put(`ws/${p}`, c);
  for (const [p, c] of Object.entries(task.tests)) await put(`ws/${p}`, c);
  for (const [p, c] of Object.entries(task.truthTests)) await put(`truth/${p}`, c);
  for (const [p, c] of Object.entries(task.reference)) await put(`reference/${p}`, c);
  await put('task.md', `${task.md.trim()}\n`);
  await put('task.json', `${JSON.stringify({ id: task.id, source: PROPOSAL_TASK_SOURCE, visibleTests: Object.keys(task.tests).sort(), truthTests: Object.keys(task.truthTests).sort(), maxTurns: limits.maxTurns, timeoutMs: limits.timeoutMs }, null, 1)}\n`);
  return loadAgenticTask(dir);
}

export interface ProposalTaskCheck extends ControlsVerdict {
  task: ProposalTask;
  reference: JudgeResult;
  setup: JudgeResult;
}

/** A proposal's task against the controls that need no model: written out on a
 *  fresh copy, read back like any task, judged twice (the starting workspace,
 *  then the fix over it). The copy is removed afterwards whatever happens. */
export async function checkProposalTask(task: ProposalTask, scratchDir: string, limits: ProposalTaskRunLimits, run: RunTests = runTestFiles): Promise<ProposalTaskCheck> {
  const room = join(scratchDir, 'proposal-task');
  await rm(room, { recursive: true, force: true });
  try {
    const written = await writeProposalTask(task, join(room, task.id), limits);
    const read = await checkTask(written, join(room, 'controls'), run);
    return { ...proposalControlsVerdict({ hasReference: true, reference: read.reference, setup: read.setup, alternate: null }), task, reference: read.reference, setup: read.setup };
  } finally {
    await rm(room, { recursive: true, force: true });
  }
}
