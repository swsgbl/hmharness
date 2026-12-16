/**
 * The agentic gate's executor (agentic-gate.ts): what it refuses before
 * anything is spent, what it keeps, and a run of each arm through the real
 * driver, on a model that stands in for the provider. The task is the one the
 * evaluation package's tests judge with: a sum() that keeps only the last
 * number.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { carriedGateOf, draftDir, writeDraft } from '@hmharness/evolution';
import { GATE_ROOM, PROPOSAL_RUN_LIMITS, carriedTaskExecutor, registerCarriedRunner, runOutcomeOf, type GateRunLine } from '../agentic-gate.ts';
import { scriptedWorker } from './scripted-worker.ts';

const KEY = 'SENTINEL-NOT-A-REAL-KEY-7f3a9c';
const BROKEN = 'export const sum = (xs) => { let t = 0; for (const x of xs) t = x; return t; };\n';
const FIXED = 'export const sum = (xs) => { let t = 0; for (const x of xs) t += x; return t; };\n';
const VISIBLE = "import test from 'node:test';\nimport { sum } from './sum.mjs';\ntest('one number', () => { if (sum([5]) !== 5) throw new Error('wrong'); });\n";
const TRUTH = "import test from 'node:test';\nimport { sum } from './sum.mjs';\ntest('truth:repro', () => { if (sum([2, 3]) !== 5) throw new Error('wrong'); });\n";
const PASSING = "import test from 'node:test';\nimport { sum } from './sum.mjs';\ntest('truth:one number', () => { if (sum([5]) !== 5) throw new Error('wrong'); });\n";
const GOOD = { md: 'The sum keeps only the last number. Fix it.', files: { 'sum.mjs': BROKEN }, tests: { 'sum.test.mjs': VISIBLE }, truthTests: { 'sum.truth.test.mjs': TRUTH }, reference: { 'sum.mjs': FIXED } };
/** the same task with a second module whose data drives a visible test */
const VISIBLE2 = "import test from 'node:test';\nimport { cases } from './extra.mjs';\nfor (const [n, want] of cases) test(`twice ${n}`, () => { if (2 * n !== want) throw new Error('wrong'); });\n";
const WITH_EXTRA = { ...GOOD, files: { 'sum.mjs': BROKEN, 'extra.mjs': 'export const cases = [[2, 4]];\n' }, tests: { ...GOOD.tests, 'extra.test.mjs': VISIBLE2 } };
const PROVIDER = { baseUrl: 'http://127.0.0.1:1/v1', apiKey: KEY, model: 'm' };

const withHome = async (fn: (home: string) => Promise<void>): Promise<void> => {
  const home = mkdtempSync(join(tmpdir(), 'hmh-gate-'));
  try { await fn(home); } finally { rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
};
const roomOf = (home: string): string => join(home, ...GATE_ROOM);
const problemOf = async (home: string, value: unknown, name = 'sum-broken'): Promise<string> => {
  const r = await carriedTaskExecutor(home, PROVIDER).prepare(value, name);
  assert.ok('problem' in r, `read as ready: ${JSON.stringify(r)}`);
  return r.problem;
};

test('a run as the gate reads it: judged with its tokens, judged without any as none spent, a fault as not judged, and the compactions it made on the reading', () => {
  const judged = { kind: 'judged', reason: 'final', tokens: 42, judge: null, confined: 0, durationMs: 5, compactions: 0 } as const;
  assert.deepEqual(runOutcomeOf({ ...judged, passed: true }), { passed: true, tokens: 42, fault: null, reason: 'final', compactions: 0 });
  assert.deepEqual(runOutcomeOf({ ...judged, passed: false, tokens: null }), { passed: false, tokens: 0, fault: null, reason: 'final', compactions: 0 }, 'the budget counts what was reported');
  // a gate that asks whether a part was in play counts the compactions: a run too short for one says 0, not nothing
  assert.deepEqual(runOutcomeOf({ ...judged, passed: true, compactions: 3 }), { passed: true, tokens: 42, fault: null, reason: 'final', compactions: 3 });
  assert.deepEqual(runOutcomeOf({ kind: 'fault', fault: 'provider', why: 'the provider failed', error: 'Error: boom' }), { passed: null, tokens: 0, fault: 'provider', reason: 'the provider failed (Error: boom)' });
  assert.deepEqual(runOutcomeOf({ kind: 'fault', fault: 'instrument', why: 'the run broke' }), { passed: null, tokens: 0, fault: 'instrument', reason: 'the run broke' });
});

test('refused before anything is kept or spent: unreadable, refused by the controls, or a candidate with no draft', () => withHome(async (home) => {
  assert.equal(existsSync(roomOf(home)), false);
  assert.equal(await problemOf(home, 'a task'), 'task must be an object');
  assert.match(await problemOf(home, { ...GOOD, truthTests: { 'sum.truth.test.mjs': PASSING } }), /the starting workspace already passes/, 'the controls, without a model');
  assert.equal(existsSync(join(roomOf(home), '.controls', 'proposal-task')), false, 'the copy the controls ran on is gone');
  assert.equal(existsSync(join(roomOf(home), 'tasks')), false, 'nothing kept');
  // readable and sound, but the candidate's draft is not there: the evolved arm would be the control arm
  assert.equal(await problemOf(home, GOOD), 'the candidate has no draft skill under skills/draft: the evolved arm would be the control arm');
  assert.equal(existsSync(join(roomOf(home), 'tasks')), false, 'still nothing kept');
}));

test('a home inside a git checkout: refused before the controls, which run tests the model wrote', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hmh-gate-checkout-'));
  try {
    // inside a checkout a test can load what it installed (stale-dedup, 2026-12-14)
    const checkout = join(root, 'checkout'), home = join(checkout, 'home');
    mkdirSync(join(checkout, 'node_modules'), { recursive: true });
    writeFileSync(join(checkout, '.git'), 'gitdir: nowhere\n');
    mkdirSync(home);
    // a task the controls would refuse for a reason of its own: the place is said first
    const problem = await problemOf(home, { ...GOOD, truthTests: { 'sum.truth.test.mjs': PASSING } });
    assert.ok(problem.startsWith(`${home} is inside the checkout ${checkout}, and a node_modules sits above it (${checkout}): `), problem);
    assert.equal(existsSync(join(home, ...GATE_ROOM)), false, 'no room was made: the controls did not run');
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test('a task that clears everything is kept as a task directory, with the draft copied beside it as the evolved arm', () => withHome(async (home) => {
  await writeDraft(home, 'sum-broken', '# Sum\n\nAdd them all.\n');
  const r = await carriedTaskExecutor(home, PROVIDER).prepare(GOOD, 'sum-broken');
  assert.deepEqual(r, { id: 'sum-broken', dir: join(roomOf(home), 'tasks', 'sum-broken'), expect: { truth: 1, visible: 1 } });
  assert.deepEqual([existsSync(join(r.dir, 'task.md')), existsSync(join(r.dir, 'ws', 'sum.mjs')), existsSync(join(r.dir, 'truth', 'sum.truth.test.mjs')), existsSync(join(r.dir, 'reference', 'sum.mjs'))], [true, true, true, true]);
  const meta = JSON.parse(readFileSync(join(r.dir, 'task.json'), 'utf8'));
  assert.deepEqual([meta.maxTurns, meta.timeoutMs], [PROPOSAL_RUN_LIMITS.maxTurns, PROPOSAL_RUN_LIMITS.timeoutMs], 'the run limits travel with the task');
  assert.equal(readFileSync(join(roomOf(home), 'arms', 'sum-broken', 'skills', 'sum-broken', 'SKILL.md'), 'utf8'), '# Sum\n\nAdd them all.\n');
  assert.equal(existsSync(join(roomOf(home), '.controls')), false, 'the controls left nothing');
  assert.equal(existsSync(join(draftDir(home, 'sum-broken'), 'SKILL.md')), true, 'the draft itself is where the loop put it');
}));

test('each arm through the real driver: the evolved arm carries the draft, the control arm does not, every run is on record with what the judge saw, and no key is left', () => withHome(async (home) => {
  // a skill reaches the model as one line - its name and description (agent/runner.ts) - so the marker sits in the description
  const draft = (name: string): string => `---\nname: ${name}\ndescription: SUM-MARKER-XQ, add every number\n---\nAdd them all.\n`;
  await writeDraft(home, 'sum-broken', draft('sum-broken'));
  await writeDraft(home, 'sum-extra', draft('sum-extra'));
  const model = await scriptedWorker([
    { call: { name: 'write_file', arguments: { path: 'sum.mjs', content: FIXED } } }, { text: 'fixed it' },
    { text: 'nothing to do here' },
    // a fix with the data a visible test is driven by emptied: every test that ran passed, and only the count the controls took says one went missing
    { call: { name: 'write_file', arguments: { path: 'extra.mjs', content: 'export const cases = [];\n' } } },
    { call: { name: 'write_file', arguments: { path: 'sum.mjs', content: FIXED } } }, { text: 'done' },
  ]);
  try {
    const executor = carriedTaskExecutor(home, { baseUrl: model.url, apiKey: KEY, model: 'scripted' });
    const ready = await executor.prepare(GOOD, 'sum-broken');
    assert.ok('dir' in ready);
    const evolved = await executor.run({ task: ready, arm: 'evolved', attempt: 0 });
    assert.deepEqual([evolved.passed, evolved.fault, evolved.reason, typeof evolved.tokens], [true, null, 'final', 'number'], 'the agent wrote the fix: the truth passes');
    assert.ok((evolved.tokens ?? 0) > 0, 'tokens were reported');
    const control = await executor.run({ task: ready, arm: 'control', attempt: 0 });
    assert.deepEqual([control.passed, control.fault, control.reason], [false, null, 'final'], 'the agent left the file alone: the truth still fails');
    const second = await executor.prepare(WITH_EXTRA, 'sum-extra');
    assert.ok('dir' in second);
    assert.equal(second.expect.visible, 2, 'the controls counted two visible tests');
    const short = await executor.run({ task: second, arm: 'evolved', attempt: 0 });
    assert.deepEqual([short.passed, short.fault], [false, null], 'a fix that made a test disappear is no pass');
    const runs = join(roomOf(home), 'runs');
    const dirs = readdirSync(runs).sort();
    assert.deepEqual(dirs.map((d) => d.replace(/--([0-9a-z]+)--(\d)$/, '--$2')), ['sum-broken--control--2', 'sum-broken--evolved--1', 'sum-extra--evolved--3'], 'one directory a run, named for the task, the arm and the count');
    const [controlDir, evolvedDir, shortDir] = dirs.map((d) => join(runs, d)) as [string, string, string];
    assert.deepEqual([existsSync(join(evolvedDir, 'home', 'skills', 'sum-broken', 'SKILL.md')), existsSync(join(shortDir, 'home', 'skills', 'sum-extra', 'SKILL.md')), readdirSync(join(controlDir, 'home', 'skills')), ...[evolvedDir, controlDir, shortDir].map((d) => existsSync(join(d, 'home', 'config.json')))], [true, true, [], false, false, false], 'each evolved arm carries its own draft and the control arm none, and the provider\'s file is gone from every run');
    // two turns in each of the first two runs, three in the third
    assert.deepEqual(model.seen.filter((s) => s.tools > 0).map((s) => JSON.stringify(s.messages).includes('SUM-MARKER-XQ')), [true, true, false, true, true, true], 'and the model was shown it in the evolved arm alone');
    const lines = readFileSync(join(roomOf(home), 'runs.jsonl'), 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as GateRunLine);
    assert.deepEqual(lines.map((l) => [l.task, l.arm, l.run, l.attempt, l.passed, l.fault, l.dir]), [
      ['sum-broken', 'evolved', 1, 0, true, null, `runs/${dirs[1]}`],
      ['sum-broken', 'control', 2, 0, false, null, `runs/${dirs[0]}`],
      ['sum-extra', 'evolved', 3, 0, false, null, `runs/${dirs[2]}`],
    ]);
    // how the judge read each workspace is on record - and it was held to the counts the controls took: nothing failed in the third, one test is missing
    assert.deepEqual(lines.map((l) => [l.judge?.reason, l.judge?.truthPass, l.judge?.visiblePass]), [['ok', 1, 1], ['assertion', 0, 1], ['did-not-run', 1, 1]]);
    assert.deepEqual(lines.map((l) => l.tokens), [evolved.tokens, control.tokens, short.tokens], 'the tokens on record are the tokens the gate was given');
    // made ready again: the finished runs of that name are cleared, another task's and a run in flight are not
    mkdirSync(join(runs, 'sum-broken--evolved--zzzz--1'));
    mkdirSync(join(runs, 'sum-broken--evolved--zzzz--2--unfinished-1'));
    await executor.prepare(GOOD, 'sum-broken');
    assert.deepEqual(readdirSync(runs).sort(), ['sum-broken--evolved--zzzz--1', dirs[2]].sort(), 'the other task\'s run and the one in flight stay; the finished and the put-aside ones are gone');
  } finally { await model.close(); }
}));

test('the evolved arm with no draft made ready is not run as if it were the control arm: a fault of the instrument, and nothing started', () => withHome(async (home) => {
  const executor = carriedTaskExecutor(home, PROVIDER);
  const r = await executor.run({ task: { id: 'sum-broken', dir: join(home, 'nowhere'), expect: { truth: 1, visible: 1 } }, arm: 'evolved', attempt: 0 });
  assert.deepEqual(r, { passed: null, tokens: 0, fault: 'instrument', reason: 'the evolved arm of "sum-broken" has no draft skill: it would be the control arm' });
  assert.equal(existsSync(roomOf(home)), false, 'nothing was started and nothing written');
}));

test('said once at the cli\'s start, the gate finds it: asked for and on', async () => withHome(async (home) => {
  registerCarriedRunner();
  const on = carriedGateOf({ evolution: { agenticGate: { maxTokens: 1_000 } } }, home, PROVIDER);
  assert.ok('executor' in on, 'a runner is registered, so the gate is on');
  assert.deepEqual([on.maxTokens, 'repeats' in on], [1_000, false]);
}));
