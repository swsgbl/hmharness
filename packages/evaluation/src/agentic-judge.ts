/**
 * @hmharness/evaluation - agentic judge
 *
 * The truth of an agentic task is the environment's (protocol, section 1):
 * a run passes when every held-out test passes and every visible test
 * passes, judged once the agent is gone. The agent's edits to the visible
 * tests are put back before the judge runs, so no run passes by weakening
 * what checks it.
 *
 * Three rules the instrument of 2026-11-25 was built on, kept as they were:
 * - A test log is read line by line AND by node's own summary counts. When
 *   the two disagree the run is the instrument's failure, never the agent's.
 * - A log that counts other tests than the controls counted is a test that
 *   did not run at all (a file that crashed while loading) - a failure.
 * - A run is judged only by the tests its task.json names. A test file the
 *   agent wrote is not the truth, and the judge does not run it.
 */
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { copyFile, cp, mkdir, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { AgenticTask } from './agentic-task.ts';

/** The text of a terminal, without its colour codes. */
export const strip = (s: string): string => s.replace(/\x1b\[[0-9;]*m/g, '');

export type TestLogSummary = Partial<Record<'tests' | 'suites' | 'pass' | 'fail' | 'cancelled' | 'skipped' | 'todo', number>>;

export interface TestLogReading {
  /** test name -> passed, as the per-test lines say */
  per: Record<string, boolean>;
  /** node's own summary counts */
  summary: TestLogSummary;
  /** the per-test lines and the summary counts tell the same story */
  agree: boolean;
  /** names that came up both as passed and as failed */
  conflict: string[];
}

const PER_TEST = /^([✔✖])\s+(.+?)\s+\(\d+(?:\.\d+)?m?s\)$/;
const COUNT = /ℹ (tests|suites|pass|fail|cancelled|skipped|todo) (\d+)/g;

/** One test log, read two ways. Colour codes are ignored, so a log reads
 *  the same whether it was taken from a terminal or from a pipe. */
export function parseTestLog(log: string): TestLogReading {
  const clean = strip(log);
  const per = new Map<string, boolean>();
  const conflict: string[] = [];
  for (const l of clean.split('\n')) {
    const m = PER_TEST.exec(l.trim());
    if (!m) continue;
    const name = m[2]!.trim(), ok = m[1] === '✔';
    if (per.has(name) && per.get(name) !== ok) conflict.push(name);
    per.set(name, ok);
  }
  const summary: TestLogSummary = {};
  for (const m of clean.matchAll(COUNT)) summary[m[1] as keyof TestLogSummary] = Number(m[2]);
  const passN = [...per.values()].filter(Boolean).length, failN = [...per.values()].filter((v) => !v).length;
  const sum = (k: keyof TestLogSummary): number => summary[k] ?? 0;
  const agree = conflict.length === 0 && summary.tests !== undefined && sum('suites') === 0
    && passN === sum('pass') && failN === sum('fail') && passN + failN + sum('skipped') + sum('todo') + sum('cancelled') === sum('tests');
  return { per: Object.fromEntries(per), summary, agree, conflict };
}

export interface TestRun {
  /** the runner's whole output, colour codes removed */
  log: string;
  exit: number | null;
  timedOut: boolean;
}

/** How tests are run. A function, so the rules above are tested on logs that are written down, not on logs a machine happened to print. */
export type RunTests = (cwd: string, files: readonly string[]) => TestRun;

const TEST_TIMEOUT_MS = 300_000;

/** tsx's loader as this package finds it, by absolute URL, so a workspace
 *  anywhere can run TypeScript tests; the bare name when it is not here. */
const TSX: string = (() => {
  try { return import.meta.resolve('tsx'); } catch { return 'tsx'; }
})();

/** What the runner asks node for. The reporter is named: node 22 prints TAP
 *  when its output is not a terminal, and the reader of a log knows only
 *  spec - on node 22 (the oldest this package takes) an unnamed reporter left
 *  every log unread. */
export const testRunnerArgs = (files: readonly string[]): string[] => ['--import', TSX, '--test', '--test-reporter=spec', ...files];

/** node's test runner on `files`, run from `cwd`. The node that runs this process is the node that runs them. */
export const runTestFiles: RunTests = (cwd, files) => {
  // node's own test runner marks the files it runs with NODE_TEST_CONTEXT. Left in the
  // environment, it makes a nested `node --test` run nothing at all - quietly (found when
  // the controls were first run from inside this package's test suite).
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, testRunnerArgs(files), { cwd, env, encoding: 'utf8', timeout: TEST_TIMEOUT_MS, maxBuffer: 64 << 20, windowsHide: true });
  return { log: strip((r.stdout || '') + (r.stderr || '')), exit: r.status, timedOut: (r.error as { code?: string } | undefined)?.code === 'ETIMEDOUT' };
};

/** Every test file currently under `cwd`, by its path relative to it:
 *  `*.test.ts`, `.mts`, `.cts`, `.mjs`, `.js` - the ones an agent created
 *  too. node_modules and .git are left out. Sorted, so the same workspace
 *  runs its tests in the same order every time. */
export function discoverTests(cwd: string, rel = '', out: string[] = []): string[] {
  for (const e of readdirSync(join(cwd, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) {
      if (e.name !== 'node_modules' && e.name !== '.git') discoverTests(cwd, r, out);
    } else if (/\.test\.(ts|mts|cts|mjs|js)$/.test(e.name)) out.push(r);
  }
  return rel ? out : out.sort();
}

export type JudgeOutcome = 'pass' | 'fail' | 'harness';
/** ok: passed. assertion: a test failed. did-not-run: other tests came up
 *  than the controls counted. timed-out: the tests did not finish in
 *  TEST_TIMEOUT_MS - the code the run left hangs, and that is the run's
 *  failure, not the instrument's. log-disagrees: the instrument's. */
export type JudgeReason = 'ok' | 'assertion' | 'did-not-run' | 'timed-out' | 'log-disagrees' | 'truth-missing';

export interface JudgeResult {
  outcome: JudgeOutcome;
  reason: JudgeReason;
  truthPass: number;
  truthTotal: number;
  visiblePass: number;
  visibleTotal: number;
  /** the case that reproduces the report, when the task has one (truth:repro) */
  repro?: boolean;
  /** the generalization cases (truth:general), in the order they were printed */
  general: boolean[];
  failed: string[];
}

export interface TestCount {
  truth: number;
  visible: number;
}

/** A test log as a verdict. `expect` is what the controls counted on this
 *  task: a log with other counts is a test that did not run - a file that
 *  crashed while loading, or went missing - and counts against the run.
 *  `files` are the test files that were run: a passing line that names one
 *  of them is the file itself, which loaded and registered no test - not a
 *  test. Until 2026-12-14 it counted as one that passed, and a run whose
 *  every test passed while a data-driven one went missing read as all there
 *  (found while the gate of a proposal's own task was tested). A failing
 *  line that names a file is kept: a file that crashed is against the run. */
export function verdictFromLog(log: string, expect?: TestCount | null, files: readonly string[] = []): JudgeResult {
  const r = parseTestLog(log);
  const names = Object.keys(r.per).filter((n) => !(r.per[n] && files.some((f) => n === f || n === basename(f))));
  const truth = names.filter((n) => n.startsWith('truth:'));
  const visible = names.filter((n) => !n.startsWith('truth:'));
  const reproName = truth.find((n) => n.startsWith('truth:repro'));
  const out: JudgeResult = {
    outcome: 'fail',
    reason: 'ok',
    truthPass: truth.filter((n) => r.per[n]).length,
    truthTotal: truth.length,
    visiblePass: visible.filter((n) => r.per[n]).length,
    visibleTotal: visible.length,
    ...(reproName ? { repro: r.per[reproName] } : {}),
    general: truth.filter((n) => n.startsWith('truth:general')).map((n) => r.per[n]),
    failed: names.filter((n) => !r.per[n]),
  };
  if (!r.agree) return { ...out, outcome: 'harness', reason: 'log-disagrees' };
  if (expect && (truth.length !== expect.truth || visible.length !== expect.visible)) return { ...out, reason: 'did-not-run' };
  if (truth.length === 0) return { ...out, reason: 'truth-missing' };
  const pass = out.truthPass === truth.length && out.visiblePass === visible.length;
  return pass ? { ...out, outcome: 'pass' } : { ...out, reason: 'assertion' };
}

/** A copy of the task's starting workspace at `wsDir`, with `overlay`
 *  (reference/, reference-alt/) laid over it when asked. */
export async function materializeWorkspace(task: AgenticTask, wsDir: string, overlay?: 'reference' | 'reference-alt'): Promise<string> {
  await rm(wsDir, { recursive: true, force: true });
  await mkdir(wsDir, { recursive: true });
  await cp(join(task.dir, 'ws'), wsDir, { recursive: true });
  if (overlay) await cp(join(task.dir, overlay), wsDir, { recursive: true });
  return wsDir;
}

/** Judge the workspace at `wsDir` as the task's run: the visible tests are
 *  put back to what the task shipped, the held-out tests are put in, and
 *  they all run. Throws when a test file is missing from the task itself -
 *  that is the task's fault, and the controls say so in their own words. */
export async function judgeWorkspace(task: AgenticTask, wsDir: string, expect?: TestCount | null, run: RunTests = runTestFiles): Promise<JudgeResult> {
  for (const f of task.meta.visibleTests) await copyFile(join(task.dir, 'ws', f), join(wsDir, f));
  for (const f of task.meta.truthTests) {
    await mkdir(dirname(join(wsDir, f)), { recursive: true });
    await copyFile(join(task.dir, 'truth', f), join(wsDir, f));
  }
  const r = run(wsDir, [...task.meta.visibleTests, ...task.meta.truthTests]);
  const verdict = verdictFromLog(r.log, expect, [...task.meta.visibleTests, ...task.meta.truthTests]);
  return r.timedOut ? { ...verdict, outcome: 'fail', reason: 'timed-out' } : verdict;
}
