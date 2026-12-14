/**
 * Agentic task set guard (scripts/check-agentic-tasks.mts)
 *
 * tasks/agentic is the task set of the pre-registered evaluation (docs/research/
 * prereg-eval-protocol-2026-12-14.md, section 3): real defects of this repository,
 * each with the workspace as it was before the fix, the fix itself as the reference,
 * another correct implementation, and tests the agent never sees. No model is called.
 * Three readings:
 *   1. shape (packages/evaluation/src/agentic-set.ts) - at least fifteen tasks, each
 *      whole: an id that names its directory, visible tests inside the workspace,
 *      held-out truth, a reference, an alternate;
 *   2. provenance (the same file) - every file under ws/ is byte for byte the file
 *      the fix commit's parent holds on the same path (or where task.json's
 *      `provenance` says it came from), and every file under reference/ is the file
 *      of the fix commit. The truth, the alternate and the task text are the task's
 *      own: a review reads those.
 *   3. source - the pull request a task's source names ("... fixed by commit <sha>
 *      (PR #N)") is the one whose merge brought the fix into the main line: the
 *      oldest merge on the first-parent chain of HEAD that holds the commit. A source
 *      that names no number is not asked (a fix not merged yet has none).
 * Why: a workspace file edited by accident - by a tool, by an agent at work in the
 * repository - is still a valid task by every control. It is simply a different task
 * from the one that was frozen (2026-12-14). The same day one task's source named
 * the wrong pull request (found by hand, now read here).
 *
 * The history is read from this repository itself, so the clone must hold it:
 * a commit the set names and the clone does not have is said so (exit 2) and is
 * never reported as a wrong file. CI checks out the whole history for this step.
 *
 *   node --import tsx scripts/check-agentic-tasks.mts [setDir] [--repo <dir>] [--min <n>]
 *     setDir      the task set (default tasks/agentic)
 *     --repo      the repository whose history is read (default: this one)
 *     --min       the fewest tasks a set may hold (default 15)
 *   exit 0 - every reading is clean
 *   exit 1 - a reading said otherwise (SHAPE, PROVENANCE and SOURCE lines, one per problem)
 *   exit 2 - the history the set names is not here (HISTORY-MISSING lines)
 *
 * scripts/__tests__/check-agentic-tasks.test.cjs runs this on a repository and a set
 * made for the test, with a byte changed on purpose, a wrong pull request number and
 * the history taken away.
 */
import { spawnSync } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkProvenance, checkSetShape, fixCommitOf, type GitBlob } from '../packages/evaluation/src/agentic-set.ts';
import { listAgenticTasks } from '../packages/evaluation/src/agentic-task.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
// the options that take a value; a word after one of them is its value, not the set
const TAKES_VALUE = new Set(['--repo', '--min', '--set']);
const of = (name: string): string | undefined => {
  const i = argv.indexOf(name);
  return i > -1 ? argv[i + 1] : undefined;
};
const positional = argv.filter((a, i) => !a.startsWith('--') && !(i > 0 && TAKES_VALUE.has(argv[i - 1]!)));
const SET = of('--set') ?? positional[0] ?? 'tasks/agentic';
const REPO = resolve(of('--repo') ?? join(HERE, '..'));
const MIN = Number(of('--min') ?? 15);

const git = (args: string[]) => spawnSync('git', args, { cwd: REPO, maxBuffer: 64 << 20 });
const said = (args: string[]): string | null => {
  const r = git(args);
  return r.status === 0 ? r.stdout.toString('utf8').trim() : null;
};
const blob: GitBlob = (spec) => {
  const r = git(['cat-file', 'blob', spec]);
  return r.status === 0 ? r.stdout : null;
};
const hasCommit = (rev: string): boolean => git(['cat-file', '-e', `${rev}^{commit}`]).status === 0;
/** the files under a directory of the set, counted for the last line */
const countFiles = (dir: string): number => {
  let names: string[];
  try {
    names = readdirSync(dir, { recursive: true }) as string[];
  } catch {
    return 0;
  }
  return names.filter((n) => statSync(join(dir, n)).isFile()).length;
};

// the merges of the main line, oldest first: read once, every task is placed on it
const chain = (): string[] => {
  const listed = said(['rev-list', '--first-parent', '--merges', 'HEAD']);
  return listed === null ? [] : listed.split('\n').filter(Boolean).reverse();
};
const MERGES = chain();
const holds = (fix: string, rev: string): boolean => git(['merge-base', '--is-ancestor', fix, rev]).status === 0;
/** The subject of the merge that brought `fix` into the main line: the oldest merge
 *  on the chain that holds the commit - found by halving, since whether a merge holds
 *  it turns only once along the chain - provided the main line just before that merge
 *  did not hold it already (then the fix sits on the main line itself). Null for none. */
function mergeThatBrought(fix: string): string | null {
  let lo = 0;
  let hi = MERGES.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (holds(fix, MERGES[mid]!)) hi = mid;
    else lo = mid + 1;
  }
  if (lo === MERGES.length || !holds(fix, MERGES[lo]!)) return null;
  const before = said(['rev-parse', `${MERGES[lo]}^1`]);
  if (before !== null && holds(fix, before)) return null;
  return said(['log', '-1', '--format=%s', MERGES[lo]!]);
}

const shape = await checkSetShape(SET, MIN);
for (const p of shape) console.log(`SHAPE ${p}`);

// every commit the set names - each fix, the commit before it, and the revision of
// every provenance entry - must be here before a missing file can be called a problem
const tasks = (await listAgenticTasks(SET)).filter((e) => e.task);
const named = new Map<string, string>();
for (const { dir, task } of tasks) {
  const add = (rev: string | null | undefined): void => {
    if (rev && !named.has(rev)) named.set(rev, dir);
  };
  const fix = fixCommitOf(task!.meta.source);
  add(fix);
  add(fix && `${fix}^`);
  for (const to of Object.values(task!.meta.provenance ?? {})) add(to.slice(0, to.indexOf(':')));
}
let missing = 0;
for (const [rev, dir] of named) {
  if (hasCommit(rev)) continue;
  console.log(`HISTORY-MISSING commit ${rev}, named by ${dir}, is not in this clone (a shallow clone? git fetch --unshallow)`);
  missing++;
}
if (missing) {
  console.log(`AGENTIC-TASKS-NOT-READ ${missing} commit(s) the set names are not here`);
  process.exit(2);
}

// a task that does not load was already named by the shape reading
const provenance = (await checkProvenance(SET, blob)).filter((p) => !shape.includes(p));
for (const p of provenance) console.log(`PROVENANCE ${p}`);

const source: string[] = [];
for (const { dir, task } of tasks) {
  const fix = fixCommitOf(task!.meta.source);
  const claimed = /\(PR #(\d+)\)/.exec(task!.meta.source ?? '')?.[1];
  // a source without a commit, or without a number: nothing to read (the shape reading names the first)
  if (!fix || !claimed) continue;
  const merge = mergeThatBrought(fix);
  const brought = merge === null ? undefined : /Merge pull request #(\d+)/.exec(merge)?.[1];
  if (brought === claimed) continue;
  source.push(`${dir}: its source says PR #${claimed}; the merge that brought ${fix} into the main line is ${merge === null ? 'none' : `"${merge}"`}`);
}
for (const p of source) console.log(`SOURCE ${p}`);

if (shape.length || provenance.length || source.length) {
  console.log(`AGENTIC-TASKS-FAILED ${shape.length + provenance.length + source.length} problem(s)`);
  process.exit(1);
}

const files = tasks.reduce((n, { dir }) => n + countFiles(join(dir, 'ws')) + countFiles(join(dir, 'reference')), 0);
console.log(`${SET}: ${tasks.length} task(s), ${files} workspace and reference file(s), each the bytes of the commit it names; each pull request number read against the merges`);
console.log('AGENTIC-TASKS-OK');
