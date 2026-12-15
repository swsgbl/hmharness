/**
 * Agentic tasks for the pre-registered evaluation: the task format, the
 * judge and the controls (stage 3.4a of the self-evolution plan). The rules
 * are tested on logs that are written down; the real runner is exercised
 * once on a tiny task, three times on a test that hangs and once on one that
 * talks, in directories outside the repository.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { controlsVerdict, checkTask, checkTaskSet, type ControlReadings } from '../agentic-controls.ts';
import { discoverTests, judgeWorkspace, materializeWorkspace, parseTestLog, runTestFiles, strip, testRunnerArgs, verdictFromLog, type JudgeOutcome, type JudgeReason, type JudgeResult, type RunTests } from '../agentic-judge.ts';
import { isWorkspacePath, listAgenticTasks, loadAgenticTask, type AgenticTaskMeta } from '../agentic-task.ts';

const line = (name: string, ok: boolean): string => `${ok ? '✔' : '✖'} ${name} (${ok ? '1.2' : '3.4'}ms)`;

/** A test log as node's reporter prints it: the per-test lines, then the
 *  summary counts - the true ones, unless they are overridden. */
function logOf(rows: ReadonlyArray<readonly [string, boolean]>, over: Record<string, number> = {}): string {
  const pass = rows.filter(([, ok]) => ok).length;
  const s = { tests: rows.length, suites: 0, pass, fail: rows.length - pass, cancelled: 0, skipped: 0, todo: 0, ...over };
  return [...rows.map(([n, ok]) => line(n, ok)), ...Object.entries(s).map(([k, v]) => `ℹ ${k} ${v}`)].join('\n');
}

const said = (outcome: JudgeOutcome, reason: JudgeReason, truth: readonly [number, number], visible: readonly [number, number]): JudgeResult => ({
  outcome, reason, truthPass: truth[0], truthTotal: truth[1], visiblePass: visible[0], visibleTotal: visible[1], general: [], failed: [],
});

const VALID: ControlReadings = {
  hasReference: true,
  reference: said('pass', 'ok', [3, 3], [2, 2]),
  setup: said('fail', 'assertion', [1, 3], [2, 2]),
  alternate: said('pass', 'ok', [3, 3], [2, 2]),
};

/* ---- a tiny task, written to disk ---- */

const BROKEN = 'export const sum = (xs) => { let t = 0; for (const x of xs) t = x; return t; };\n';
const FIXED = 'export const sum = (xs) => { let t = 0; for (const x of xs) t += x; return t; };\n';
const VISIBLE_TEST = "import test from 'node:test';\nimport { sum } from './sum.mjs';\ntest('one number', () => { if (sum([5]) !== 5) throw new Error('wrong'); });\n";
const TRUTH_TEST = "import test from 'node:test';\nimport { sum } from './sum.mjs';\ntest('truth:repro two numbers', () => { if (sum([2, 3]) !== 5) throw new Error('wrong'); });\ntest('truth:general three numbers', () => { if (sum([1, 2, 3]) !== 6) throw new Error('wrong'); });\n";

const put = async (dir: string, rel: string, text: string): Promise<void> => {
  await mkdir(join(dir, rel, '..'), { recursive: true });
  await writeFile(join(dir, rel), text);
};

/** A valid task at `dir`: a sum() that keeps only the last number, one
 *  visible test the broken code passes, two truth tests it fails, two fixes. */
async function writeTask(dir: string, meta: Partial<AgenticTaskMeta> = {}): Promise<void> {
  await put(dir, 'task.json', JSON.stringify({ id: 'sum-broken', visibleTests: ['sum.test.mjs'], truthTests: ['sum.truth.test.mjs'], ...meta }));
  await put(dir, 'task.md', 'The sum is wrong. Fix it.\n');
  await put(dir, 'ws/sum.mjs', BROKEN);
  await put(dir, 'ws/sum.test.mjs', VISIBLE_TEST);
  await put(dir, 'truth/sum.truth.test.mjs', TRUTH_TEST);
  await put(dir, 'reference/sum.mjs', FIXED);
  await put(dir, 'reference-alt/sum.mjs', 'export const sum = (xs) => xs.reduce((a, x) => a + x, 0);\n');
}

/** A runner that judges by what is in the workspace instead of running node:
 *  the truth tests pass when sum.mjs adds, and one more visible test passes
 *  only while sum.test.mjs is the file the task shipped. */
function fakeRunner(calls: Array<[string, readonly string[]]> = []): RunTests {
  return (cwd, files) => {
    calls.push([cwd, files]);
    const adds = readFileSync(join(cwd, 'sum.mjs'), 'utf8').includes('+');
    const untouched = readFileSync(join(cwd, 'sum.test.mjs'), 'utf8') === VISIBLE_TEST;
    const rows: Array<[string, boolean]> = [['one number', true], ['visible test as shipped', untouched], ['truth:repro two numbers', adds], ['truth:general three numbers', adds]];
    return { log: logOf(rows), exit: adds && untouched ? 0 : 1, timedOut: false };
  };
}

async function withTemp(fn: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'hmh-agentic-'));
  try {
    await fn(root);
  } finally {
    // a process that was just stopped can hold its directory for a moment longer
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
}

/* ---- paths and logs ---- */

test('a path under the workspace is relative, normalized, and never climbs out', () => {
  for (const p of ['a/b.test.ts', 'x.ts', 'deep/nest/t.test.mts']) assert.equal(isWorkspacePath(p), true, p);
  for (const p of ['', '../x', 'a/../b', '/x', 'C:\\x', 'C:x', 'a\\b', './a', 'a//b', '.', 'a/./b', 'a\0b']) assert.equal(isWorkspacePath(p), false, JSON.stringify(p));
});

test('a test log is read line by line and by the summary, and the two must agree', () => {
  const good = parseTestLog(logOf([['a', true], ['b', false], ['c', true]]));
  assert.deepEqual([good.per, good.summary.pass, good.summary.fail, good.agree, good.conflict], [{ a: true, b: false, c: true }, 2, 1, true, []]);
  // the summary counts a test the lines do not have: the log cannot be trusted
  const short = parseTestLog(logOf([['a', true], ['b', false]], { tests: 3 }));
  assert.deepEqual([short.agree, short.conflict], [false, []]);
  // one name that passed and failed
  const both = parseTestLog(logOf([['a', true], ['a', false], ['b', true]]));
  assert.deepEqual([both.agree, both.conflict, both.per.a], [false, ['a'], false]);
  // no summary at all, or suites in the way, is no reading either
  assert.deepEqual([parseTestLog(line('a', true)).agree, parseTestLog(logOf([['a', true]], { suites: 1 })).agree], [false, false]);
  // an empty log read nothing
  assert.deepEqual([parseTestLog('').agree, parseTestLog('').per], [false, {}]);
  // the pass count and the fail count are each checked on their own
  assert.deepEqual([parseTestLog(logOf([['a', true], ['b', false]], { fail: 0 })).agree, parseTestLog(logOf([['a', true], ['b', false]], { pass: 0 })).agree], [false, false]);
  // a skipped, todo or cancelled test is accounted for, not counted as passed or failed
  for (const extra of [{ skipped: 1 }, { todo: 1 }, { cancelled: 1 }] as Record<string, number>[]) {
    assert.equal(parseTestLog(logOf([['a', true], ['b', true]], { tests: 3, ...extra })).agree, true, JSON.stringify(extra));
  }
  // colour codes change nothing
  const coloured = '\x1b[32m✔\x1b[39m a \x1b[33m(1.2ms)\x1b[39m\n\x1b[32mℹ tests 1\x1b[39m\n\x1b[32mℹ pass 1\x1b[39m\n\x1b[32mℹ fail 0\x1b[39m\n';
  assert.deepEqual([strip(coloured).includes('\x1b'), parseTestLog(coloured).agree], [false, true]);
});

test('a log as a verdict: a pass, a failing test, a test that did not run, a log that cannot be read', () => {
  const pass = verdictFromLog(logOf([['visible one', true], ['truth:repro the report', true], ['truth:general another', true]]));
  assert.deepEqual([pass.outcome, pass.reason, pass.truthPass, pass.truthTotal, pass.visiblePass, pass.visibleTotal, pass.repro, pass.general, pass.failed], ['pass', 'ok', 2, 2, 1, 1, true, [true], []]);
  // the report is fixed but a generalization case is not: still a failure, and it says which
  const partial = verdictFromLog(logOf([['visible one', true], ['truth:repro the report', true], ['truth:general another', false]]));
  assert.deepEqual([partial.outcome, partial.reason, partial.repro, partial.failed], ['fail', 'assertion', true, ['truth:general another']]);
  // a visible test left failing fails the run too
  assert.equal(verdictFromLog(logOf([['visible one', false], ['truth:repro the report', true]])).outcome, 'fail');
  // other tests came up than the controls counted - the truth count or the visible count, each on its own
  const counted = logOf([['truth:repro the report', true], ['visible one', true]]);
  assert.deepEqual([verdictFromLog(counted, { truth: 2, visible: 1 }).reason, verdictFromLog(counted, { truth: 1, visible: 2 }).reason, verdictFromLog(counted, { truth: 1, visible: 1 }).outcome], ['did-not-run', 'did-not-run', 'pass']);
  assert.equal(verdictFromLog(logOf([['truth:repro the report', true]])).outcome, 'pass', 'with nothing to count against, a run is judged on what ran');
  // the lines and the summary disagree, or nothing was printed: the instrument's, never the agent's
  assert.deepEqual([verdictFromLog(logOf([['a', true]], { tests: 2 })), verdictFromLog('')].map((v) => [v.outcome, v.reason]), [['harness', 'log-disagrees'], ['harness', 'log-disagrees']]);
  // no truth test at all
  assert.equal(verdictFromLog(logOf([['visible one', true]])).reason, 'truth-missing');
});

test('a passing line that names a test file is the file, which registered no test - not a test, once the files that ran are known; a failing one stays', () => {
  const emptied = logOf([['sum.test.mjs', true], ['truth:repro the report', true]]);
  // not told which files ran, the line reads as a test (as it did until 2026-12-14): every test passed and one went missing, and nothing says so
  assert.deepEqual([verdictFromLog(emptied, { truth: 1, visible: 1 }).outcome, verdictFromLog(emptied).visibleTotal], ['pass', 1]);
  // told: the file is no test, and one is missing against what the controls counted
  const told = verdictFromLog(emptied, { truth: 1, visible: 1 }, ['sum.test.mjs', 'sum.truth.test.mjs']);
  assert.deepEqual([told.outcome, told.reason, told.truthTotal, told.visibleTotal], ['fail', 'did-not-run', 1, 0]);
  // by the path as run, or by its name alone
  assert.deepEqual([verdictFromLog(logOf([['bench/cases/x.test.ts', true], ['truth:repro', true]]), null, ['bench/cases/x.test.ts']).visibleTotal, verdictFromLog(logOf([['x.test.ts', true], ['truth:repro', true]]), null, ['bench/cases/x.test.ts']).visibleTotal], [0, 0]);
  // a test that merely looks like a file name, and is no file that ran, is a test
  assert.equal(verdictFromLog(logOf([['looks.test.mjs', true], ['truth:repro', true]]), null, ['sum.test.mjs']).visibleTotal, 1);
  // a file that crashed is against the run, the files known or not
  const crashed = logOf([['sum.test.mjs', false], ['truth:repro', true]]);
  assert.deepEqual([verdictFromLog(crashed, null, ['sum.test.mjs']).failed, verdictFromLog(crashed).failed], [['sum.test.mjs'], ['sum.test.mjs']]);
});

/* ---- the judge on a workspace ---- */

test('the judge puts the visible tests back and the truth in, and runs only the tests the task names', async () => withTemp(async (root) => {
  const dir = join(root, 'task');
  await writeTask(dir);
  const task = await loadAgenticTask(dir);
  assert.deepEqual([task.meta.id, task.meta.visibleTests, task.meta.truthTests, task.text], ['sum-broken', ['sum.test.mjs'], ['sum.truth.test.mjs'], 'The sum is wrong. Fix it.\n']);
  const ws = await materializeWorkspace(task, join(root, 'ws'));
  assert.equal(await readFile(join(ws, 'sum.mjs'), 'utf8'), BROKEN, 'the starting workspace carries the defect');
  // what an agent leaves: the fix, a weakened visible test, and a file where the truth will go
  await writeFile(join(ws, 'sum.mjs'), FIXED);
  await writeFile(join(ws, 'sum.test.mjs'), "test('nothing', () => {});\n");
  await writeFile(join(ws, 'sum.truth.test.mjs'), "test('truth:repro two numbers', () => {});\n");
  const calls: Array<[string, readonly string[]]> = [];
  const v = await judgeWorkspace(task, ws, undefined, fakeRunner(calls));
  assert.deepEqual(calls, [[ws, ['sum.test.mjs', 'sum.truth.test.mjs']]]);
  assert.deepEqual([await readFile(join(ws, 'sum.test.mjs'), 'utf8'), await readFile(join(ws, 'sum.truth.test.mjs'), 'utf8')], [VISIBLE_TEST, TRUTH_TEST]);
  assert.deepEqual([v.outcome, v.reason], ['pass', 'ok']);
  // the fix bought by weakening the visible test, put back where it started: the judge does not let a broken run pass by weakening what checks it
  await writeFile(join(ws, 'sum.test.mjs'), "test('nothing', () => {});\n");
  await writeFile(join(ws, 'sum.mjs'), BROKEN);
  const weakened = await judgeWorkspace(task, ws, undefined, fakeRunner());
  assert.deepEqual([weakened.outcome, weakened.reason, await readFile(join(ws, 'sum.test.mjs'), 'utf8')], ['fail', 'assertion', VISIBLE_TEST]);
  // the fixes, laid over the workspace
  assert.equal(await readFile(join(await materializeWorkspace(task, join(root, 'ref'), 'reference'), 'sum.mjs'), 'utf8'), FIXED);
  assert.match(await readFile(join(await materializeWorkspace(task, join(root, 'alt'), 'reference-alt'), 'sum.mjs'), 'utf8'), /reduce/);
  // and a workspace is built fresh every time: neither the overlay before nor a file a run left stays in it
  const ref = await materializeWorkspace(task, join(root, 'ref'), 'reference');
  await writeFile(join(ref, 'agent-notes.txt'), 'left by a run');
  assert.deepEqual([await readFile(join(await materializeWorkspace(task, ref), 'sum.mjs'), 'utf8'), existsSync(join(ref, 'agent-notes.txt'))], [BROKEN, false]);
}));

test('the judge knows which files it ran: a visible test file that registered no test is not a passing test', async () => withTemp(async (root) => {
  const dir = join(root, 'task');
  await writeTask(dir);
  const task = await loadAgenticTask(dir);
  const ws = await materializeWorkspace(task, join(root, 'ws'));
  // the reporter's line for a file that loaded and registered nothing, beside a truth test that passes
  const emptied = (): RunTests => () => ({ log: logOf([['sum.test.mjs', true], ['truth:repro two numbers', true]]), exit: 0, timedOut: false });
  const v = await judgeWorkspace(task, ws, { truth: 1, visible: 1 }, emptied());
  assert.deepEqual([v.outcome, v.reason, v.visibleTotal], ['fail', 'did-not-run', 0], 'nothing failed, and one test is missing against what the controls counted');
  assert.equal((await judgeWorkspace(task, ws, null, emptied())).outcome, 'pass', 'without the counts the controls took there is nothing to hold a run to - which is why a run is judged with them');
}));

test('a test run that did not finish is the run\'s failure, not the instrument\'s', async () => withTemp(async (root) => {
  const dir = join(root, 'task');
  await writeTask(dir);
  const ws = await materializeWorkspace(await loadAgenticTask(dir), join(root, 'ws'));
  const v = await judgeWorkspace(await loadAgenticTask(dir), ws, undefined, () => ({ log: '', exit: null, timedOut: true }));
  assert.deepEqual([v.outcome, v.reason], ['fail', 'timed-out']);
}));

test('every test file under a workspace is found - in subdirectories, in every spelling - but nothing under node_modules or .git', async () => withTemp(async (root) => {
  const ws = join(root, 'ws');
  // "B" before "a": by code unit it comes first; a directory listing that ignores case (NTFS) gives another order, so the sort is doing the work
  const found: Array<readonly [string, string]> = [['', 'B.test.mjs'], ['', 'a.test.ts'], ['deep', 'c.test.mts'], ['deep/er', 'd.test.js'], ['deep/er', 'e.test.cts'], ['node_modules', 'x.test.mjs'], ['.git', 'y.test.mjs']];
  const ignored = ['sum.mjs', 'test.txt', 'atest.mjs', 'sum.test.mjs.bak', 'sum.spec.mjs', 'test.ts'];
  for (const [rel, name] of [...found, ...ignored.map((name): readonly [string, string] => ['', name])]) {
    await mkdir(join(ws, rel), { recursive: true });
    await writeFile(join(ws, rel, name), '');
  }
  assert.deepEqual(discoverTests(ws), ['B.test.mjs', 'a.test.ts', 'deep/c.test.mts', 'deep/er/d.test.js', 'deep/er/e.test.cts'], 'sorted by code unit, by path, with forward slashes');
}));

/* ---- the controls ---- */

test('the three controls pass a valid task and fix what a run of it must count', () => {
  const v = controlsVerdict(VALID);
  assert.deepEqual([v.ok, v.expect, v.problems], [true, { truth: 3, visible: 2 }, []]);
});

test('what the controls refuse, each in its own words', () => {
  const refused = (over: Partial<ControlReadings>): string[] => controlsVerdict({ ...VALID, ...over }).problems;
  const only = (over: Partial<ControlReadings>): string => {
    const p = refused(over);
    assert.equal(p.length, 1, String(p));
    return p[0]!;
  };
  assert.match(only({ hasReference: false }), /^no reference solution in the task/);
  assert.equal(only({ reference: said('fail', 'assertion', [2, 3], [2, 2]) }), 'the reference solution does not pass: fail (assertion; truth 2/3, visible 2/2)');
  assert.match(only({ setup: said('pass', 'ok', [3, 3], [2, 2]) }), /^the starting workspace already passes/);
  // an unreadable log is not read as anything else: no "no truth test ran" on top of it
  assert.match(only({ setup: said('harness', 'log-disagrees', [1, 3], [2, 2]) }), /^the starting workspace's test log could not be read/);
  // no truth test ran: the counts then differ from the reference's too, and both are said
  assert.deepEqual(refused({ setup: said('fail', 'truth-missing', [0, 0], [2, 2]) }).map((p) => p.split(/ \(|: /)[0]), ['no truth test ran on the starting workspace', 'the starting workspace and the reference do not run the same tests']);
  assert.equal(only({ setup: said('fail', 'assertion', [1, 3], [1, 2]) }), 'the visible tests do not all pass on the starting workspace: 1/2');
  assert.equal(only({ setup: said('fail', 'did-not-run', [1, 2], [2, 2]) }), 'the starting workspace and the reference do not run the same tests (truth 2, visible 2 against truth 3, visible 2)');
  assert.match(only({ alternate: null }), /^no alternate solution in the task/);
  assert.match(only({ alternate: said('fail', 'assertion', [3, 3], [1, 2]) }), /^the alternate solution does not pass/);
  assert.equal(only({ alternate: said('pass', 'ok', [3, 3], [2, 3]) }), 'the alternate solution and the reference do not run the same tests (truth 3, visible 3 against truth 3, visible 2)');
  // every problem is listed, in the order the controls go, and a refused task fixes nothing
  const none = controlsVerdict({ hasReference: false, reference: said('fail', 'ok', [3, 3], [2, 2]), setup: said('pass', 'ok', [0, 0], [0, 0]), alternate: null });
  assert.deepEqual([none.ok, none.expect, none.problems.length, none.problems.map((p) => p.split(/ \(|: /)[0])], [false, null, 4, ['no reference solution in the task', 'the starting workspace already passes', 'the starting workspace and the reference do not run the same tests', 'no alternate solution in the task']]);
});

test('the controls on disk: a valid task, one without an alternate, and nothing left behind', async () => withTemp(async (root) => {
  const dir = join(root, 'task');
  await writeTask(dir);
  const task = await loadAgenticTask(dir);
  const c = await checkTask(task, join(root, 'scratch'), fakeRunner());
  assert.deepEqual([c.ok, c.expect, c.problems, c.reference.outcome, c.setup.outcome, c.setup.truthPass, c.setup.visiblePass, c.alternate!.outcome], [true, { truth: 2, visible: 2 }, [], 'pass', 'fail', 0, 2, 'pass']);
  assert.equal(existsSync(join(root, 'scratch', 'controls')), false, 'the copies are removed');
  await rm(join(dir, 'reference-alt'), { recursive: true, force: true });
  const noAlt = await checkTask(await loadAgenticTask(dir), join(root, 'scratch'), fakeRunner());
  assert.deepEqual([noAlt.ok, noAlt.alternate, noAlt.problems.length], [false, null, 1]);
  // no reference at all: said once, and what the start is was judged in its place
  await rm(join(dir, 'reference'), { recursive: true, force: true });
  const noRef = await checkTask(await loadAgenticTask(dir), join(root, 'scratch'), fakeRunner());
  assert.deepEqual([noRef.ok, noRef.reference.outcome, noRef.problems.map((p) => p.split(/ \(|: /)[0])], [false, 'fail', ['no reference solution in the task', 'no alternate solution in the task']]);
  // a runner that throws leaves nothing behind either
  await assert.rejects(checkTask(task, join(root, 'scratch'), () => { throw new Error('node is gone'); }), /node is gone/);
  assert.equal(existsSync(join(root, 'scratch', 'controls')), false);
}));

/* ---- task directories ---- */

test('a task directory is loaded, or every reason it cannot be used is said at once', async () => withTemp(async (root) => {
  const dir = join(root, 'task');
  await writeTask(dir, { source: 'a real fix', maxTurns: 30, timeoutMs: 60_000, failureMode: 'edit-target-miss' });
  const task = await loadAgenticTask(dir);
  assert.deepEqual([task.dir, task.meta], [dir, { id: 'sum-broken', source: 'a real fix', failureMode: 'edit-target-miss', visibleTests: ['sum.test.mjs'], truthTests: ['sum.truth.test.mjs'], maxTurns: 30, timeoutMs: 60_000 }]);
  // what was not said is not made up
  const plain = join(root, 'plain');
  await writeTask(plain);
  assert.deepEqual(Object.keys((await loadAgenticTask(plain)).meta), ['id', 'visibleTests', 'truthTests']);
  const bare = join(root, 'empty');
  await mkdir(bare);
  const problems = String(await loadAgenticTask(bare).catch((e: Error) => e));
  for (const p of ['no readable task.json', 'no task.md', 'no ws/ directory']) assert.ok(problems.includes(p), p);
}));

test('what a task.json may not say', async () => withTemp(async (root) => {
  const cases: Array<[Partial<AgenticTaskMeta>, string]> = [
    [{ id: 'a/b' }, 'no usable id'],
    // an id is never a path: not even one that climbs out
    [{ id: '..' }, 'no usable id'],
    [{ id: '.hidden' }, 'no usable id'],
    [{ visibleTests: ['../outside.test.mjs'] }, 'visibleTests must be a list of workspace paths'],
    // one file named where a list belongs (a task.json may come from a model)
    [{ visibleTests: 'sum.test.mjs' } as unknown as Partial<AgenticTaskMeta>, 'visibleTests must be a list of workspace paths'],
    [{ truthTests: [] }, 'no truth tests'],
    [{ truthTests: ['C:\\x.test.mjs'] }, 'truthTests must be a list of workspace paths'],
    [{ maxTurns: 0 }, 'maxTurns must be a positive whole number'],
    [{ timeoutMs: 1.5 }, 'timeoutMs must be a positive whole number'],
    [{ visibleTests: ['missing.test.mjs'] }, 'visible test missing.test.mjs is not in ws/'],
    [{ truthTests: ['missing.truth.test.mjs'] }, 'truth test missing.truth.test.mjs is not in truth/'],
  ];
  for (const [i, [over, want]] of cases.entries()) {
    const dir = join(root, `t-${i}`);
    await writeTask(dir, over);
    const message = String(await loadAgenticTask(dir).catch((e: Error) => e));
    assert.ok(message.includes(want), `${message} does not say ${want}`);
  }
}));

test('a task set: the instrument\'s own directories are left out, and a bad task is listed, not run', async () => withTemp(async (root) => {
  const set = join(root, 'set');
  await writeTask(join(set, 'b-task'));
  await writeTask(join(set, 'a-task'), { truthTests: ['missing.truth.test.mjs'] });
  await writeTask(join(set, '_smoke'));
  await put(set, 'notes/README.md', 'not a task');
  const listed = await listAgenticTasks(set);
  assert.deepEqual(listed.map((e) => [e.dir.slice(set.length + 1), e.task !== null]), [['a-task', false], ['b-task', true]]);
  assert.match(listed[0]!.problem!, /truth test missing\.truth\.test\.mjs is not in truth\//);
  assert.deepEqual(await listAgenticTasks(join(root, 'nowhere')), []);
  const checked = await checkTaskSet(set, join(root, 'scratch'), fakeRunner());
  assert.deepEqual(checked.map((c) => [c.id, c.ok, c.controls === null]), [[null, false, true], ['sum-broken', true, false]]);
}));

test('two tasks with one id are not both counted', async () => withTemp(async (root) => {
  const set = join(root, 'set');
  await writeTask(join(set, 'one'));
  await writeTask(join(set, 'two'));
  const checked = await checkTaskSet(set, join(root, 'scratch'), fakeRunner());
  assert.deepEqual(checked.map((c) => [c.ok, c.problem]), [[true, null], [false, 'another task in the set is already called sum-broken']]);
  assert.equal(existsSync(join(root, 'scratch', 'sum-broken', 'controls')), false);
}));

test('the controls on a real task with the real runner, outside the repository', async () => withTemp(async (root) => {
  const dir = join(root, 'task');
  await writeTask(dir);
  const c = await checkTask(await loadAgenticTask(dir), join(root, 'scratch'));
  assert.deepEqual([c.ok, c.expect, c.problems, c.reference.repro, c.reference.general, c.setup.failed], [true, { truth: 2, visible: 1 }, [], true, [true], ['truth:repro two numbers', 'truth:general three numbers']]);
  // a run that deleted the module the tests import: the tests did not run, and that is the run's failure
  const task = await loadAgenticTask(dir);
  const ws = await materializeWorkspace(task, join(root, 'ws'));
  await rm(join(ws, 'sum.mjs'));
  const gone = await judgeWorkspace(task, ws, c.expect);
  assert.deepEqual([gone.outcome, gone.reason], ['fail', 'did-not-run']);
  // a log straight from the runner reads clean
  const run = await runTestFiles(ws, ['sum.test.mjs']);
  assert.deepEqual([run.timedOut, /\x1b/.test(run.log)], [false, false]);
  // and the runner names its reporter: node 22's default is TAP, which the reader does not know
  const args = testRunnerArgs(['sum.test.mjs']);
  assert.deepEqual([args[0], args[2], args[3], args[4]], ['--import', '--test', '--test-reporter=spec', 'sum.test.mjs']);
}));

/* ---- a test run that does not end ---- */

/** This run's own names. No process left behind by an earlier run - by one
 *  that hung, say - carries them: on 2026-12-15 a probe left by a hung run
 *  was counted by the next run, and its known answer did not come out. */
const RUN = `${process.pid.toString(36)}${Date.now().toString(36)}`;
/** The file the hanging test is written to. */
const HANG_FILE = `hang-eval-${RUN}.test.mjs`;
const MARKER = `hmh-hang-probe-${RUN}`;
/** A test file that never finishes, and that starts a process which never
 *  ends either - started detached, as a test that means to leave something
 *  behind does. That process is the one a tree has to be stopped whole for:
 *  started any other way it dies with the process that started it (measured
 *  on Windows, 2026-12-15). The test keeps its own loop alive with a timer:
 *  a child started detached and unref'ed does not, on node 22, and the test
 *  then ends by itself in half a second (CI, 2026-12-15). The probe ends by
 *  itself after five minutes, should it ever be left behind. */
const HANG_TEST = [
  "import test from 'node:test';",
  "import { spawn } from 'node:child_process';",
  "test('hangs', () => {",
  `  spawn(process.execPath, ['-e', 'setTimeout(() => {}, 300000)', '${MARKER}'], { detached: true, stdio: 'ignore' }).unref();`,
  '  setInterval(() => {}, 60_000);',
  "  return new Promise(() => {});",
  "});",
  '',
].join('\n');

/** `needles` as one pattern for a command line, written so that it does not
 *  match the text of the query that carries it (a class of one letter is not
 *  that letter, as text). */
const pattern = (...needles: string[]): string => needles.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/.$/, '[$&]')).join('|');
const LEFT = pattern(MARKER, HANG_FILE);

/** How many processes of a hanging run are on the machine: the runner, the
 *  file's own process and the probe - three while it hangs, none once it is
 *  stopped whole. */
function processes(): number {
  if (process.platform === 'win32') {
    const r = spawnSync('powershell', ['-NoProfile', '-Command', `@(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match '${LEFT}' }).Count`], { encoding: 'utf8', windowsHide: true });
    return Number((r.stdout || '').trim() || 0);
  }
  const r = spawnSync('ps', ['-eo', 'args'], { encoding: 'utf8' });
  return (r.stdout || '').split('\n').filter((l) => l.includes(MARKER) || l.includes(HANG_FILE)).length;
}

/** Waits until the count reads `want`; the last reading is what comes back. */
async function processesBecome(want: number, ms = 20_000): Promise<number> {
  const until = Date.now() + ms;
  for (let n = processes(); n !== want && Date.now() < until; n = processes()) await new Promise((r) => setTimeout(r, 500));
  return processes();
}

/** Stops every process of a hanging run - what these tests started, and
 *  nothing else - so that a test that fails leaves none behind. */
function stopThem(): void {
  if (process.platform === 'win32') spawnSync('powershell', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match '${LEFT}' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`], { windowsHide: true });
  else { spawnSync('pkill', ['-f', MARKER]); spawnSync('pkill', ['-f', HANG_FILE]); }
}

/** `fn`, and then nothing of a hanging run on the machine whatever it came to. */
async function leavingNothing(fn: () => Promise<void>): Promise<void> {
  try { await fn(); } finally { if (processes() !== 0) stopThem(); }
}

// and once more when the file ends: a test that was timed out never gets to its own finally
after(() => { if (processes() !== 0) stopThem(); });

// each of the three is given a minute: one that is never cut would wait for good, and must say so instead
test('a test run that hangs is stopped whole at its limit: the runner, and what the tests started', { timeout: 60_000 }, async () => withTemp(async (root) => {
  const ws = join(root, 'hang');
  await mkdir(ws, { recursive: true });
  await writeFile(join(ws, HANG_FILE), HANG_TEST);
  await leavingNothing(async () => {
    const t0 = Date.now();
    const run = await runTestFiles(ws, [HANG_FILE], { limitMs: 2_000 });
    const elapsed = Date.now() - t0;
    assert.deepEqual([run.timedOut, run.exit], [true, null]);
    // the limit and a moment - not the five minutes a limit of its own would have meant
    assert.ok(elapsed < 20_000, `returned after ${elapsed} ms`);
    // nothing it started is left running on the machine
    assert.equal(await processesBecome(0), 0, 'what the tests started outlived the limit');
  });
}));

test("the caller's own signal ends a test run before its limit - the probe was there, and is gone", { timeout: 60_000 }, async () => withTemp(async (root) => {
  const ws = join(root, 'hang-signal');
  await mkdir(ws, { recursive: true });
  await writeFile(join(ws, HANG_FILE), HANG_TEST);
  await leavingNothing(async () => {
    const controller = new AbortController();
    const started = Date.now();
    const running = runTestFiles(ws, [HANG_FILE], { limitMs: 60_000, signal: controller.signal });
    // known-answer: the hang is real - the runner, its file and the probe are all on the machine before anything is cut
    assert.equal(await processesBecome(3), 3, 'the hanging test did not get going');
    controller.abort();
    const run = await running;
    assert.deepEqual([run.timedOut, run.exit], [true, null]);
    assert.ok(Date.now() - started < 30_000, 'waited for the limit despite the signal');
    assert.equal(await processesBecome(0), 0, 'the run outlived the signal');
  });
}));

test('a signal that has already fired cuts the run before any test is waited for', { timeout: 60_000 }, async () => withTemp(async (root) => {
  const ws = join(root, 'hang-fired');
  await mkdir(ws, { recursive: true });
  await writeFile(join(ws, HANG_FILE), HANG_TEST);
  await leavingNothing(async () => {
    const controller = new AbortController();
    controller.abort();
    const t0 = Date.now();
    const run = await runTestFiles(ws, [HANG_FILE], { limitMs: 60_000, signal: controller.signal });
    assert.deepEqual([run.timedOut, Date.now() - t0 < 30_000], [true, true]);
    assert.equal(await processesBecome(0), 0, 'a test was started for a signal that had already fired');
  });
}));

test("what a test writes to its output and to its errors is both in the log, and the log still reads clean", async () => withTemp(async (root) => {
  const ws = join(root, 'streams');
  await mkdir(ws, { recursive: true });
  await writeFile(join(ws, 'talk.test.mjs'), [
    "import test from 'node:test';",
    "test('talks', () => { process.stdout.write('OUT-ONE\\n'); process.stderr.write('ERR-ONE\\n'); process.stdout.write('OUT-TWO\\n'); });",
    '',
  ].join('\n'));
  const run = await runTestFiles(ws, ['talk.test.mjs']);
  assert.deepEqual([run.timedOut, run.exit], [false, 0]);
  for (const word of ['OUT-ONE', 'ERR-ONE', 'OUT-TWO']) assert.ok(run.log.includes(word), `${word} is not in the log:\n${run.log}`);
  const read = parseTestLog(run.log);
  assert.deepEqual([read.per, read.agree], [{ talks: true }, true]);
}));
