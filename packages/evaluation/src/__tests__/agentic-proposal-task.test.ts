/**
 * A task a proposal brings (agentic-proposal-task.ts): read strictly, written
 * like every task, judged by the controls that need no model - and asked for
 * no alternate. The samples are the ones agentic.test.ts judges with: a sum()
 * that keeps only the last number, one visible test it passes, a truth test it
 * fails, and the fix.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { controlsVerdict, proposalControlsVerdict, type ControlReadings } from '../agentic-controls.ts';
import { PROPOSAL_TASK_LIMITS, PROPOSAL_TASK_SOURCE, checkProposalTask, proposalTaskFrom, writeProposalTask, type ProposalTask } from '../agentic-proposal-task.ts';
import type { JudgeOutcome, JudgeReason, JudgeResult } from '../agentic-judge.ts';

const BROKEN = 'export const sum = (xs) => { let t = 0; for (const x of xs) t = x; return t; };\n';
const FIXED = 'export const sum = (xs) => { let t = 0; for (const x of xs) t += x; return t; };\n';
const VISIBLE = "import test from 'node:test';\nimport { sum } from './sum.mjs';\ntest('one number', () => { if (sum([5]) !== 5) throw new Error('wrong'); });\n";
const TRUTH = "import test from 'node:test';\nimport { sum } from './sum.mjs';\ntest('truth:repro', () => { if (sum([2, 3]) !== 5) throw new Error('wrong'); });\n";
const LIMITS = { maxTurns: 12, timeoutMs: 60_000 };
const good = (over: Record<string, unknown> = {}): Record<string, unknown> => ({ md: 'The sum keeps only the last number. Fix it.', files: { 'sum.mjs': BROKEN }, tests: { 'sum.test.mjs': VISIBLE }, truthTests: { 'sum.truth.test.mjs': TRUTH }, reference: { 'sum.mjs': FIXED }, ...over });
const refused = (value: unknown, name = 'sum-broken'): string => {
  const r = proposalTaskFrom(value, name);
  assert.ok(r.task === null, `read as a task: ${JSON.stringify(value).slice(0, 60)}`);
  assert.ok(r.problem, 'no reason given');
  return r.problem!;
};

async function withTemp(fn: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'hmh-proposal-task-'));
  try {
    await fn(root);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
}
const read = (value: unknown, name = 'sum-broken'): ProposalTask => {
  const r = proposalTaskFrom(value, name);
  assert.equal(r.problem, null, r.problem ?? '');
  return r.task!;
};
const said = (outcome: JudgeOutcome, reason: JudgeReason, truth: readonly [number, number], visible: readonly [number, number]): JudgeResult => ({ outcome, reason, truthPass: truth[0], truthTotal: truth[1], visiblePass: visible[0], visibleTotal: visible[1], failed: [], general: [] });

test("a proposal's task is read strictly: what is refused, each with its reason", () => {
  const cases: Array<[unknown, string, string]> = [
    ['a task', 'sum-broken', 'task must be an object'],
    [good(), '中文', "no task id can be made of the proposal's name"],
    [good({ md: '  \n' }), 'sum-broken', 'task.md says nothing'],
    [good({ md: 'x'.repeat(PROPOSAL_TASK_LIMITS.mdChars + 1) }), 'sum-broken', 'task.md is longer than'],
    [good({ files: [] }), 'sum-broken', 'files must be an object'],
    [good({ files: { '../out.mjs': 'x' } }), 'sum-broken', '"../out.mjs" is not a workspace path'],
    [good({ files: { 'sum.mjs': 7 } }), 'sum-broken', '"sum.mjs" is not a string'],
    [good({ files: {} }), 'sum-broken', 'files is empty'],
    [good({ truthTests: {} }), 'sum-broken', 'truthTests is empty'],
    [good({ reference: {} }), 'sum-broken', 'reference is empty'],
    [good({ files: Object.fromEntries(Array.from({ length: 13 }, (_, i) => [`f${i}.mjs`, 'x'])) }), 'sum-broken', 'files holds more than 12'],
    [good({ files: { 'sum.mjs': 'x'.repeat(PROPOSAL_TASK_LIMITS.charsPerFile + 1) } }), 'sum-broken', `1 file(s) longer than ${PROPOSAL_TASK_LIMITS.charsPerFile} characters: files/sum.mjs`],
    // the same path in the workspace and in the fix is measured twice: a long one is long in whichever group it is
    [good({ reference: { 'sum.mjs': 'x'.repeat(PROPOSAL_TASK_LIMITS.charsPerFile + 1) } }), 'sum-broken', `1 file(s) longer than ${PROPOSAL_TASK_LIMITS.charsPerFile} characters: reference/sum.mjs`],
    [good({ files: Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`f${i}.mjs`, 'x'.repeat(30 * 1024)])) }), 'sum-broken', 'larger than'],
    [good({ files: { 'sum.mjs': BROKEN, 'sum.test.mjs': VISIBLE } }), 'sum-broken', 'in files and in tests: sum.test.mjs'],
    [good({ files: { 'sum.mjs': BROKEN, 'sum.truth.test.mjs': TRUTH } }), 'sum-broken', 'truth tests are in the workspace'],
    [good({ reference: { 'sum.mjs': FIXED, 'sum.truth.test.mjs': TRUTH } }), 'sum-broken', 'the fix overwrites a truth test'],
    // a truth test with a name a visible test may share makes the test log unreadable; the controls could only say "log could not be read"
    [good({ truthTests: { 'sum.truth.test.mjs': VISIBLE } }), 'sum-broken', 'truth tests are named "truth: ...", so that no visible test shares their name: sum.truth.test.mjs'],
    [good({ tests: { 'sum.test.mjs': TRUTH } }), 'sum-broken', 'visible tests are not named "truth: ...", that name is the truth\'s: sum.test.mjs'],
  ];
  for (const [value, name, why] of cases) assert.ok(refused(value, name).includes(why), `${why} | got: ${refused(value, name)}`);
  // every reason at once, not the first
  assert.equal((refused(good({ md: '', reference: {} })).match(/;/g) ?? []).length, 1, refused(good({ md: '', reference: {} })));
});

test('what is read: the id from the name, the groups as they are, and no tests is no tests', () => {
  const t = read(good(), 'Edit Target Miss');
  assert.deepEqual([t.id, t.md, Object.keys(t.files), Object.keys(t.tests), Object.keys(t.truthTests), Object.keys(t.reference)], ['Edit-Target-Miss', 'The sum keeps only the last number. Fix it.', ['sum.mjs'], ['sum.test.mjs'], ['sum.truth.test.mjs'], ['sum.mjs']]);
  assert.equal(t.files['sum.mjs'], BROKEN, 'the bytes as given');
  assert.deepEqual(read(good({ tests: undefined }), ' a/b ').tests, {}, 'a task with no visible tests is a task');
  assert.equal(read(good(), ' a/b ').id, 'a-b', 'other characters become dashes');
  assert.ok(refused(good(), '../..').startsWith("no task id can be made"), 'a name with nothing left in it names no task');
});

test("a good task passes the controls on a fresh copy, and nothing is left behind", async () => withTemp(async (root) => {
  const scratch = join(root, 'scratch');
  await mkdir(scratch, { recursive: true });
  const c = await checkProposalTask(read(good()), scratch, LIMITS);
  assert.deepEqual([c.ok, c.expect, c.problems], [true, { truth: 1, visible: 1 }, []]);
  assert.deepEqual([c.setup.outcome, c.setup.truthPass, c.setup.truthTotal, c.reference.outcome, c.reference.truthPass], ['fail', 0, 1, 'pass', 1], 'the start fails the truth, the fix passes it');
  assert.equal(existsSync(join(scratch, 'proposal-task')), false, 'the copy is gone');
}));

test("what the controls refuse in a proposal's task", async () => withTemp(async (root) => {
  const scratch = join(root, 'scratch');
  const check = async (over: Record<string, unknown>): Promise<string[]> => {
    const c = await checkProposalTask(read(good(over)), scratch, LIMITS);
    assert.equal(c.ok, false, JSON.stringify(over).slice(0, 80));
    assert.equal(existsSync(join(scratch, 'proposal-task')), false, 'the copy is gone, whatever the verdict');
    return c.problems;
  };
  const cases: Array<[string, Record<string, unknown>, string]> = [
    // a truth test the broken code already passes: nothing to fix
    ['a truth test the broken code already passes', { truthTests: { 'sum.truth.test.mjs': "import test from 'node:test';\nimport { sum } from './sum.mjs';\ntest('truth:passes already', () => { if (sum([5]) !== 5) throw new Error('wrong'); });\n" } }, 'the starting workspace already passes'],
    ['a visible test broken from the start', { tests: { 'sum.test.mjs': "import test from 'node:test';\nimport { sum } from './sum.mjs';\ntest('two numbers', () => { if (sum([2, 3]) !== 5) throw new Error('wrong'); });\n" } }, 'the visible tests do not all pass on the starting workspace'],
    ['a fix that fixes nothing', { reference: { 'sum.mjs': BROKEN } }, 'the reference solution does not pass'],
    // a truth test that cannot even be loaded never runs: the fix cannot pass what never ran
    ['a truth test that cannot be loaded', { truthTests: { 'sum.truth.test.mjs': "import test from 'node:test';\nimport { nope } from './not-there.mjs';\ntest('truth:repro', () => { if (nope) throw new Error('wrong'); });\n" } }, 'the reference solution does not pass'],
  ];
  for (const [label, over, why] of cases) {
    const problems = await check(over);
    assert.ok(problems.some((p) => p.startsWith(why)), `${label}: ${problems.join(' | ')}`);
  }
}));

test("a proposal's task is not asked for an alternate; one that is there is still judged", () => {
  const pass = said('pass', 'ok', [1, 1], [1, 1]);
  const fail = said('fail', 'assertion', [0, 1], [1, 1]);
  const readings: ControlReadings = { hasReference: true, reference: pass, setup: fail, alternate: null };
  assert.deepEqual([proposalControlsVerdict(readings).ok, controlsVerdict(readings).ok], [true, false], 'the set asks for an alternate, a proposal does not');
  assert.deepEqual(controlsVerdict(readings).problems, ['no alternate solution in the task (reference-alt/): the truth may be written to the one fix']);
  const withAlternate = { ...readings, alternate: said('fail', 'assertion', [0, 1], [1, 1]) };
  assert.deepEqual([proposalControlsVerdict(withAlternate).ok, controlsVerdict(withAlternate).problems], [false, ['the alternate solution does not pass: fail (assertion; truth 0/1, visible 1/1)']]);
  // and the rest is asked of it as of any task
  assert.deepEqual(proposalControlsVerdict({ ...readings, setup: pass }).problems, ['the starting workspace already passes: there is nothing to fix']);
});

test('written like every task: it loads, says where it came from, carries the run limits, and has no alternate', async () => withTemp(async (root) => {
  const dir = join(root, 'set', 'sum-broken');
  await mkdir(join(dir, 'left-over.txt'), { recursive: true });
  const t = await writeProposalTask(read(good()), dir, LIMITS);
  assert.equal(t.dir, dir);
  assert.deepEqual([t.meta.id, t.meta.source, t.meta.visibleTests, t.meta.truthTests, t.meta.maxTurns, t.meta.timeoutMs, t.meta.provenance], ['sum-broken', PROPOSAL_TASK_SOURCE, ['sum.test.mjs'], ['sum.truth.test.mjs'], 12, 60_000, undefined]);
  assert.equal(await readFile(join(dir, 'task.md'), 'utf8'), 'The sum keeps only the last number. Fix it.\n');
  assert.deepEqual(await readdir(join(dir, 'reference')), ['sum.mjs'], 'the fix over the workspace, not the whole of it');
  assert.deepEqual([existsSync(join(dir, 'reference-alt')), existsSync(join(dir, 'left-over.txt'))], [false, false], 'no alternate; what was there before is replaced');
  assert.equal(readFileSync(join(dir, 'ws', 'sum.mjs'), 'utf8'), BROKEN);
  // several visible tests are listed in one order, whatever order they came in
  const sorted = await writeProposalTask(read(good({ tests: { 'b.test.mjs': VISIBLE, 'a.test.mjs': VISIBLE } })), join(root, 'sorted'), LIMITS);
  assert.deepEqual(sorted.meta.visibleTests, ['a.test.mjs', 'b.test.mjs']);
}));

test('the limits are "more than": twelve files, six truth tests, a file at the size and a task at the size in all are tasks; one more of any is not', () => {
  const { files, truthTests, charsPerFile, charsTotal } = PROPOSAL_TASK_LIMITS;
  const eleven = Object.fromEntries(Array.from({ length: files - 1 }, (_, i) => [`f${i}.mjs`, 'x'])); // with sum.mjs: exactly the limit
  assert.equal(read(good({ files: { ...eleven, 'sum.mjs': BROKEN } })).id, 'sum-broken', `${files} files`);
  assert.ok(refused(good({ files: { ...eleven, 'sum.mjs': BROKEN, 'one-more.mjs': 'x' } })).includes(`files holds more than ${files}`));
  const six = Object.fromEntries(Array.from({ length: truthTests }, (_, i) => [`t${i}.mjs`, TRUTH]));
  assert.equal(read(good({ truthTests: six })).id, 'sum-broken', `${truthTests} truth tests`);
  assert.ok(refused(good({ truthTests: { ...six, 'one-more.mjs': TRUTH } })).includes(`truthTests holds more than ${truthTests}`));
  const at = 'x'.repeat(charsPerFile);
  assert.equal(read(good({ files: { 'sum.mjs': BROKEN, 'big.mjs': at } })).files['big.mjs'], at, 'a file exactly at the size');
  assert.ok(refused(good({ files: { 'sum.mjs': BROKEN, 'big.mjs': `${at}x` } })).includes(`file(s) longer than ${charsPerFile} characters: files/big.mjs`));
  // everything the task holds, the tests and the fix included: exactly the limit in all
  const rest = charsTotal - 3 * charsPerFile - BROKEN.length - VISIBLE.length - TRUTH.length - FIXED.length;
  assert.ok(rest > 0 && rest <= charsPerFile, `the arithmetic of the sample: ${rest}`);
  const full = { 'sum.mjs': BROKEN, 'a.mjs': at, 'b.mjs': at, 'c.mjs': at, 'd.mjs': 'x'.repeat(rest) };
  assert.equal(read(good({ files: full })).id, 'sum-broken', 'exactly the size in all');
  assert.ok(refused(good({ files: { ...full, 'd.mjs': `x${'x'.repeat(rest)}` } })).includes(`larger than ${charsTotal} characters`));
});
