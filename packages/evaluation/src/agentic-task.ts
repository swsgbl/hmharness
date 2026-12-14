/**
 * @hmharness/evaluation - agentic task
 *
 * An agentic task for the pre-registered evaluation (docs/research/
 * prereg-eval-protocol-2026-12-14.md, section 3): a workspace with a real
 * defect in it, tests the agent can see and run, and tests it cannot - the
 * truth, put in only once the agent is gone. A task is a directory:
 *
 *   task.json         id, visibleTests, truthTests, maxTurns?, timeoutMs?,
 *                     and where the defect came from (source)
 *   task.md           what the agent is told
 *   ws/               the starting workspace, the defect included
 *   truth/            the held-out tests, by their path under ws/; every
 *                     test in them is named "truth: ..."
 *   reference/        the fix that was really made, laid over ws/ (a control)
 *   reference-alt/    another correct implementation, written independently
 *                     (a control: a task without one cannot back a claim)
 *
 * Until 2026-12-14 this format lived in .audit/agentic, an instrument with
 * two tasks run by hand. It is a product now so that a task set is checked
 * without a model call, and so that a task a proposal brings is checked the
 * same way before anything is spent on it.
 */
import { access, readFile, readdir } from 'node:fs/promises';
import { isAbsolute, join, normalize } from 'node:path';

export interface AgenticTaskMeta {
  id: string;
  /** where the defect came from, as the task set records it */
  source?: string;
  /** the failure mode the task reproduces, when it names one */
  failureMode?: string;
  /** where a workspace file came from when it is not the fix commit's parent
   *  on the same path: its path under ws/ (or its folder, ending in "/") to
   *  "<rev>:<path>" in the repository. Read by checkProvenance. */
  provenance?: Record<string, string>;
  /** test files the agent can see and run, by their path under the workspace */
  visibleTests: string[];
  /** test files put in only for the judge; their tests are named "truth: ..." */
  truthTests: string[];
  maxTurns?: number;
  timeoutMs?: number;
}

export interface AgenticTask {
  /** the task's directory */
  dir: string;
  meta: AgenticTaskMeta;
  /** task.md: what the agent is told */
  text: string;
}

/** A path under the workspace: relative, already normalized, forward slashes,
 *  never climbing out. Anything else in a task.json is refused before it is
 *  ever joined to a directory and copied to - a task may come from a model. */
export function isWorkspacePath(p: unknown): p is string {
  if (typeof p !== 'string' || p === '' || p.includes('\\') || p.includes('\0')) return false;
  if (isAbsolute(p) || /^[a-zA-Z]:/.test(p)) return false;
  const norm = normalize(p).replace(/\\/g, '/');
  return norm === p && norm !== '.' && !norm.split('/').includes('..');
}

const isCount = (v: unknown): boolean => v === undefined || (typeof v === 'number' && Number.isInteger(v) && v > 0);
const isPathList = (v: unknown): v is string[] => Array.isArray(v) && v.every(isWorkspacePath);
/** `provenance`: workspace paths (or folders, ending in "/") to "<rev>:<path>" in the
 *  repository; "<rev>^" and "<rev>~N" name the commits before it. */
const isProvenance = (v: unknown): v is Record<string, string> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && Object.entries(v).every(([k, to]) => {
    // read into names first: in a condition the guard would narrow a key it refuses to never
    const own = isWorkspacePath(k);
    const folder = k.endsWith('/') && isWorkspacePath(k.slice(0, -1) + 'x');
    return (own || folder) && typeof to === 'string' && /^[0-9a-fA-F]{7,40}(?:\^|~[0-9]+)?:.+$/.test(to);
  });
/** A task's id names a directory and a line in a report: letters, digits,
 *  dots, dashes and underscores from a letter or a digit - never a path. */
export const isTaskId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(v);
const exists = (p: string): Promise<boolean> => access(p).then(() => true, () => false);

/** The task in `dir`. Throws one error listing every reason the directory
 *  cannot be used as a task, so a task set is checked in one pass. */
export async function loadAgenticTask(dir: string): Promise<AgenticTask> {
  const problems: string[] = [];
  let meta: unknown = null;
  try {
    meta = JSON.parse(await readFile(join(dir, 'task.json'), 'utf8'));
  } catch {
    problems.push('no readable task.json');
  }
  const m = (meta ?? {}) as Partial<AgenticTaskMeta>;
  if (meta !== null) {
    if (!isTaskId(m.id)) problems.push('task.json has no usable id (letters, digits, dots, dashes, underscores)');
    if (!isPathList(m.visibleTests)) problems.push('visibleTests must be a list of workspace paths');
    if (!isPathList(m.truthTests)) problems.push('truthTests must be a list of workspace paths');
    else if (m.truthTests.length === 0) problems.push('no truth tests: nothing could judge the task');
    if (!isCount(m.maxTurns)) problems.push('maxTurns must be a positive whole number');
    if (!isCount(m.timeoutMs)) problems.push('timeoutMs must be a positive whole number');
    if (m.provenance !== undefined && !isProvenance(m.provenance)) problems.push('provenance must map workspace paths, or folders ending in "/", to "<rev>:<path>" ("<rev>^" is the commit before the fix)');
  }
  let text = '';
  try {
    text = await readFile(join(dir, 'task.md'), 'utf8');
  } catch {
    problems.push('no task.md');
  }
  if (!(await exists(join(dir, 'ws')))) problems.push('no ws/ directory: no starting workspace');
  for (const f of isPathList(m.visibleTests) ? m.visibleTests : []) {
    if (!(await exists(join(dir, 'ws', f)))) problems.push(`visible test ${f} is not in ws/`);
  }
  for (const f of isPathList(m.truthTests) ? m.truthTests : []) {
    if (!(await exists(join(dir, 'truth', f)))) problems.push(`truth test ${f} is not in truth/`);
  }
  if (problems.length) throw new Error(`${dir}: ${problems.join('; ')}`);
  const { id, source, failureMode, provenance, visibleTests, truthTests, maxTurns, timeoutMs } = m as AgenticTaskMeta;
  const mapped = provenance && Object.keys(provenance).length ? { provenance } : {};
  return { dir, text, meta: { id, ...(source ? { source } : {}), ...(failureMode ? { failureMode } : {}), ...mapped, visibleTests, truthTests, ...(maxTurns ? { maxTurns } : {}), ...(timeoutMs ? { timeoutMs } : {}) } };
}

export interface TaskSetEntry {
  dir: string;
  task: AgenticTask | null;
  /** why the directory is not a task; null when it is one */
  problem: string | null;
}

/** Every task in a task set: the directories under `setDir` that hold a
 *  task.json, in name order. A directory starting with "_" is the
 *  instrument's own (a smoke task) and is left out. A directory that cannot
 *  be used is listed with its problem instead of stopping the set. */
export async function listAgenticTasks(setDir: string): Promise<TaskSetEntry[]> {
  let names: string[] = [];
  try {
    names = (await readdir(setDir, { withFileTypes: true })).filter((e) => e.isDirectory() && !e.name.startsWith('_')).map((e) => e.name).sort();
  } catch {
    return [];
  }
  const out: TaskSetEntry[] = [];
  for (const name of names) {
    const dir = join(setDir, name);
    if (!(await exists(join(dir, 'task.json')))) continue;
    try {
      out.push({ dir, task: await loadAgenticTask(dir), problem: null });
    } catch (e) {
      out.push({ dir, task: null, problem: String((e as Error).message) });
    }
  }
  return out;
}
