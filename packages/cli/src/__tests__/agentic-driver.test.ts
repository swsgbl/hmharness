/**
 * The agentic driver's parts that need no process (stage 3.4 of the
 * self-evolution plan). The run itself - a process of its own, a scripted
 * model, the fence, the child guard - is in agentic-driver-run.test.ts.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Tool } from '@hmharness/kernel';
import {
  NOT_INHERITED, checkSchemas, confine, countOutOfRun, deepClean, feedbackFromLog, normPath,
  outsidePath, runTestsTool, toolsNote, type DriverContext, type Fence,
} from '../agentic-driver.ts';

/** A directory of one's own, for the length of `fn` - awaited, so that an
 *  asynchronous `fn` still has it when it writes. */
const withDir = async <T>(fn: (dir: string) => T | Promise<T>): Promise<T> => {
  const dir = mkdtempSync(join(tmpdir(), 'hmh-driver-unit-'));
  try { return await fn(dir); } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
};
const tool = (name: string, readOnly = false): Tool & { ran: number } => {
  const t = {
    name, ran: 0,
    description: `${name} for the test`, readOnly,
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    async execute(args: Record<string, unknown>) { t.ran++; return { output: `${name} saw ${String(args.path)}` }; },
  };
  return t;
};
const refusals: Array<[string, string, boolean]> = [];
const fenceFor = (ws: string, skills: string): Fence => ({ read: [ws, skills], write: [ws], onRefusal: (t, p, w) => { refusals.push([t, p, w]); } });
const SPEC = [
  '▶ greet.test.mjs', '  ✔ visible: greets (0.7865ms)', '  ✖ visible: shouts (0.3ms)', 'ℹ tests 2', 'ℹ suites 0', 'ℹ pass 1', 'ℹ fail 1', 'ℹ cancelled 0', 'ℹ skipped 0', 'ℹ todo 0',
  '✖ visible: shouts (0.3ms)', '', 'failing tests:', '', 'test at greet.test.mjs:4:1', '✖ visible: shouts (0.3ms)', '  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:', '',
].join('\n');
/** the same log as run_tests hands it over: the test lines and the counts (not the file heading, not the blank line between them), then the failing detail from where it starts */
const EXPECTED = [
  '  ✔ visible: greets (0.7865ms)', '  ✖ visible: shouts (0.3ms)', 'ℹ tests 2', 'ℹ suites 0', 'ℹ pass 1', 'ℹ fail 1', 'ℹ cancelled 0', 'ℹ skipped 0', 'ℹ todo 0', '✖ visible: shouts (0.3ms)',
  '', 'failing tests:', '', 'test at greet.test.mjs:4:1', '✖ visible: shouts (0.3ms)', '  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:', '',
].join('\n');

test('outsidePath: inside the roots is null, outside is the path the call named', async () => {
  await withDir((dir) => {
    const ws = join(dir, 'ws'), skills = join(dir, 'skills');
    for (const d of [join(ws, 'deep'), skills]) mkdirSync(d, { recursive: true });
    assert.equal(outsidePath('greet.mjs', ws, [ws, skills]), null, 'a relative path inside the workspace');
    assert.equal(outsidePath('.', ws, [ws, skills]), null, 'the workspace itself');
    assert.equal(outsidePath(join(ws, 'deep', 'x.mjs'), ws, [ws, skills]), null, 'an absolute path inside');
    assert.equal(outsidePath(join(skills, 'a', 'SKILL.md'), ws, [ws, skills]), null, 'a skill file');
    assert.equal(normPath(outsidePath('..', ws, [ws, skills])!), normPath(dir), 'the parent of the workspace, by a relative path');
    assert.equal(normPath(outsidePath(join(dir, 'ws-other', 'x'), ws, [ws, skills])!), normPath(join(dir, 'ws-other', 'x')), 'a sibling whose name starts like the workspace is not inside it: the path comes back as it was named');
    const back = outsidePath('..\\home\\config.json', ws, [ws, skills]);
    if (process.platform === 'win32') {
      assert.ok(normPath(back!).endsWith('home/config.json'), 'a Windows spelling resolves, and it is outside');
      assert.equal(outsidePath(join(ws, 'Mixed', 'Case.mjs').toUpperCase(), ws, [ws, skills]), null, 'one spelling for one path: in upper case it is the same path, and inside');
    } else assert.equal(back, null, 'elsewhere a backslash is part of a file name, and the file is inside the workspace');
    assert.equal(outsidePath('', ws, [ws, skills]), null, 'an empty path names nothing');
    assert.equal(outsidePath(undefined, ws, [ws, skills]), null, 'no path names nothing');
    assert.equal(outsidePath(42, ws, [ws, skills]), null, 'a number names nothing');
  });
});

test('confine: a read may name the workspace and the skill library; a write only the workspace; a refusal never reaches the tool', async () => {
  await withDir(async (dir) => {
    refusals.length = 0;
    const ws = join(dir, 'ws'), skills = join(dir, 'skills'), home = join(dir, 'home');
    for (const d of [ws, join(skills, 'a'), home]) mkdirSync(d, { recursive: true });
    const ctx = { cwd: ws, home };
    const fence = fenceFor(ws, skills);
    const plainRead = tool('read_file', true), plainWrite = tool('write_file');
    const read = confine(plainRead, fence, false);
    const write = confine(plainWrite, fence, true);
    assert.equal((await read.execute({ path: 'greet.mjs' }, ctx)).output, 'read_file saw greet.mjs');
    assert.equal((await read.execute({ path: join(skills, 'a', 'SKILL.md') }, ctx)).isError, undefined, 'a skill file can be read');
    const r1 = await read.execute({ path: join(home, 'config.json') }, ctx);
    assert.equal(r1.isError, true, 'the home is not readable');
    assert.match(r1.output, /^refused: ".*config\.json" is outside the workspace \(the workspace and the skill library are what can be read\)\. Work inside /);
    assert.equal((await write.execute({ path: 'new.mjs' }, ctx)).isError, undefined, 'a write inside the workspace goes through');
    const r2 = await write.execute({ path: join(skills, 'a', 'SKILL.md') }, ctx);
    assert.equal(r2.isError, true, 'the skill library is not writable');
    assert.doesNotMatch(r2.output, /skill library/, 'a write is not told about a read rule');
    assert.equal((await write.execute({ path: '..' }, ctx)).isError, true, 'the parent directory is not writable');
    assert.equal((await read.execute({}, ctx)).isError, undefined, 'a call without a path is the tool\'s own business');
    assert.deepEqual(refusals, [
      ['read_file', normPath(join(home, 'config.json')), false],
      ['write_file', normPath(join(skills, 'a', 'SKILL.md')), true],
      ['write_file', normPath(dir), true],
    ], 'every refusal is reported with the tool, the path it named and whether it was a write');
    assert.equal(plainRead.ran, 3, 'the read tool ran for the three calls that were allowed');
    assert.equal(plainWrite.ran, 1, 'the write tool ran for the one call that was allowed');
    assert.equal(read.readOnly, true, 'a fenced read tool is still a read tool (the loop may reuse its result)');
    assert.equal(write.readOnly, false, 'a fenced write tool is still not one');
    // a fence whose read roots and write roots do not overlap: what may be written may be read back, and not the other way round
    refusals.length = 0;
    const split: Fence = { read: [join(dir, 'elsewhere')], write: [ws], onRefusal: fence.onRefusal };
    assert.equal((await confine(tool('read_file', true), split, false).execute({ path: 'greet.mjs' }, ctx)).isError, undefined, 'a write root is readable');
    assert.equal((await confine(tool('edit_file'), split, true).execute({ path: join(dir, 'elsewhere', 'x') }, ctx)).isError, true, 'a read root is not writable');
  });
});

test('checkSchemas: a complete tool passes; each hole is named before the provider can reject the request', () => {
  const good: Tool = { name: 'a', description: 'does a', parameters: { type: 'object', properties: {} }, async execute() { return { output: '' }; } };
  checkSchemas([good]);
  for (const [hole, bad] of [
    ['name', { ...good, name: '' }],
    ['name', { ...good, name: 5 }],
    ['description', { ...good, description: '' }],
    ['description', { ...good, description: 5 }],
    ['parameters', { ...good, parameters: undefined }],
    ['parameters', { ...good, parameters: null }],
    ['parameters', { ...good, parameters: 'a string' }],
  ] as const) {
    assert.throws(() => checkSchemas([good, bad as unknown as Tool]), new RegExp('tool ".*" has an incomplete schema'), hole);
  }
});

test('feedbackFromLog: every per-test line and count, then the failing detail; the tail when the log has neither; never longer than the cap', () => {
  const out = feedbackFromLog(SPEC);
  assert.equal(out, EXPECTED);
  // a file that crashed while loading prints a stack and no test line (the text is kept free of the phrases the mutation runner reads as "the code did not load")
  const crash = 'node:internal/modules/esm/load:123\n  throw new ERR_MODULE_NOT_FOUND\n    at ModuleJob.run (node:internal/modules/esm/module_job:194:5)';
  assert.equal(feedbackFromLog(crash), crash, 'a file that crashed while loading: the log itself is the feedback');
  assert.equal(feedbackFromLog('x'.repeat(10_000)), 'x'.repeat(4000), 'no test line, no counts: the last 4000 characters, and no more');
  const many = Array.from({ length: 400 }, (_, i) => `  ✖ case number ${i} of the long run (0.1ms)`).join('\n');
  assert.equal(feedbackFromLog(many).length, 8000, 'a long log is cut at the cap');
  assert.equal(feedbackFromLog(many).startsWith('  ✖ case number 0 of the long run (0.1ms)'), true, 'and it keeps its head');
  assert.equal(feedbackFromLog('y'.repeat(500), 100), 'y'.repeat(100), 'a caller\'s cap');
  assert.equal(feedbackFromLog(''), '', 'nothing in, nothing out');
});

test('toolsNote: what the session has, and what it will never have', () => {
  const five = toolsNote(['read_file', 'list_dir', 'edit_file', 'write_file', 'run_tests']);
  assert.equal(five, 'The tools in this session are exactly: read_file, list_dir, edit_file, write_file, run_tests. There is no shell, no network and no browser tool. To run or verify code, use run_tests.');
  const four = toolsNote(['read_file', 'list_dir', 'edit_file', 'write_file']);
  assert.equal(four, 'The tools in this session are exactly: read_file, list_dir, edit_file, write_file. There is no shell, no network and no browser tool.');
  assert.doesNotMatch(four, /run_tests/, 'a tool the session does not have is not mentioned');
});

test('countOutOfRun: this process, a child, and a line that does not parse', () => {
  const line = (kind: string): string => JSON.stringify({ t: '2026-12-14T00:00:00.000Z', kind }) + '\n';
  const text = line('tool_call') + line('oob-write') + line('confined') + line('oob-write-child') + line('oob-write-child') + '{"t":"2026-12-14T00:00:00.000Z","kind":"oob-wri';
  assert.deepEqual(countOutOfRun(text), { driver: 1, child: 2, malformed: 1 });
  assert.deepEqual(countOutOfRun(''), { driver: 0, child: 0, malformed: 0 }, 'no trace is no write');
  assert.deepEqual(countOutOfRun('\n  \n'), { driver: 0, child: 0, malformed: 0 }, 'blank lines are nothing');
});

test('deepClean: every string, at every depth; the shape unchanged', () => {
  const seen: string[] = [];
  const clean = (s: string): string => { seen.push(s); return s.replace('KEY', '<removed>'); };
  const out = deepClean({ a: 'has KEY', b: ['x', { c: 'KEY too' }], d: 3, e: null, f: true }, clean);
  assert.deepEqual(out, { a: 'has <removed>', b: ['x', { c: '<removed> too' }], d: 3, e: null, f: true });
  assert.deepEqual(seen, ['has KEY', 'x', 'KEY too'], 'strings only - keys and numbers are not touched');
  assert.equal(deepClean('plain', clean), 'plain');
});

test('NOT_INHERITED names the provider variables and the two switches that strip the harness', () => {
  assert.deepEqual([...NOT_INHERITED], ['HMH_API_KEY', 'HMH_BASE_URL', 'HMH_MODEL', 'HMH_NO_CONTEXT', 'HMH_NO_COGNITIVE']);
});

test('runTestsTool: the files the workspace holds now, through the runner it was given', async () => {
  await withDir(async (dir) => {
    mkdirSync(join(dir, 'ws'));
    const calls: Array<[string, string[]]> = [];
    let next: { log: string; exit: number | null; timedOut: boolean } = { log: SPEC, exit: 1, timedOut: false };
    const runTestFiles = (cwd: string, files: readonly string[]): { log: string; exit: number | null; timedOut: boolean } => { calls.push([cwd, [...files]]); return next; };
    const find = { discoverTests: (cwd: string): string[] => [cwd === join(dir, 'ws') ? 'greet.test.mjs' : 'other.test.mjs'], runTestFiles };
    const t = runTestsTool(find);
    assert.equal(t.name, 'run_tests');
    assert.deepEqual(t.parameters, { type: 'object', properties: {}, required: [] }, 'no arguments: it runs what is there');
    assert.equal((await t.execute({}, { cwd: join(dir, 'ws'), home: dir })).output, EXPECTED, 'the feedback is the log, read');
    assert.deepEqual(calls, [[join(dir, 'ws'), ['greet.test.mjs']]], 'run from the workspace, on what was discovered there');
    next = { log: '', exit: null, timedOut: true };
    const slow = await t.execute({}, { cwd: join(dir, 'ws'), home: dir });
    assert.equal(slow.isError, true, 'a hang is an error');
    assert.equal(slow.output, "The tests did not finish within the time limit (five minutes at most; the task's own time limit ends them sooner): a test, or the code it runs, hangs.");
    const none = await runTestsTool({ discoverTests: () => [], runTestFiles }).execute({}, { cwd: join(dir, 'ws'), home: dir });
    assert.equal(none.isError, true, 'no test file is an error');
    assert.match(none.output!, /No test file/);
    assert.equal(calls.length, 2, 'the timed-out run was the second and last: nothing was run for an empty workspace');
  });
});

test("run_tests: the task's time limit is handed to the runner, and a runner that answers later is waited for", async () => {
  const seen: Array<AbortSignal | undefined> = [];
  let answer: (() => void) | undefined;
  const runTestFiles = (_cwd: string, _files: readonly string[], options?: { signal?: AbortSignal }): Promise<{ log: string; exit: number | null; timedOut: boolean }> => {
    seen.push(options?.signal);
    return new Promise((done) => { answer = () => done({ log: SPEC, exit: 0, timedOut: false }); });
  };
  const controller = new AbortController();
  const ctx: DriverContext = { cwd: process.cwd(), home: process.cwd(), signal: controller.signal };
  let settled = false;
  const pending = runTestsTool({ discoverTests: () => ['greet.test.mjs'], runTestFiles }).execute({}, ctx).then((r) => { settled = true; return r; });
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual([seen, settled], [[controller.signal], false], 'the runner is given the signal on the context, and the tool waits for its answer');
  answer!();
  assert.equal((await pending).output, EXPECTED);
  // and a context without one - a caller that passes none - is given none
  await runTestsTool({ discoverTests: () => ['greet.test.mjs'], runTestFiles: async () => ({ log: SPEC, exit: 0, timedOut: false }) }).execute({}, { cwd: process.cwd(), home: process.cwd() });
  assert.equal(seen[1], undefined);
});
