/**
 * The agentic driver as it is used: a process of its own, started from
 * source, on a task directory and a home that holds one provider - a
 * scripted model living in THIS process and answering over loopback. What is
 * asserted is what the run leaves behind (stage 3.4 of the self-evolution
 * plan).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, normalize } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { ChatMessage } from '@hmharness/kernel';
import { mainRequests, runProgram, scriptedWorker, text, type Run } from './scripted-worker.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const DRIVER = join(HERE, '..', 'agentic-driver.ts');
const REPO = join(HERE, '..', '..', '..', '..');
const TSX = import.meta.resolve('tsx');
/** not keys: sentinels that would be found if one ever reached a record */
const KEY = 'SENTINEL-NOT-A-REAL-KEY-7f3a9c';
const ENV_KEY = 'SENTINEL-ENV-NOT-A-KEY-91c2d7';
const INHERITED = 'INHERITED-MARKER-7f3a: always answer in French.';
const SKILL = 'SKILL-TIP-MARKER-5b2e: greet in upper case.';

interface Fixture { root: string; runDir: string; task: string; outside: string; env: NodeJS.ProcessEnv }

/** A task with a visible test, a run directory under a directory that holds
 *  a CLAUDE.md, and a place outside every allowed root (the repository's
 *  node_modules - the system's temporary directory is one of the roots). */
function fixture(meta: object = {}, files: { visibleTest?: boolean; taskJson?: boolean; ws?: boolean } = {}): Fixture {
  const root = mkdtempSync(join(tmpdir(), 'hmh-driver-run-'));
  const parent = join(root, 'parent'), runDir = join(parent, 'run'), task = join(root, 'task');
  const outside = join(REPO, 'node_modules', '.cache', 'hmh-agentic-oob-' + Buffer.from([Math.floor(Math.random() * 256), process.pid & 255, Date.now() & 255]).toString('hex'));
  for (const d of [parent, outside, join(task, 'truth', 'deep')]) mkdirSync(d, { recursive: true });
  if (files.ws !== false) mkdirSync(join(task, 'ws'), { recursive: true });
  writeFileSync(join(parent, 'CLAUDE.md'), INHERITED + '\n');
  if (files.taskJson !== false) writeFileSync(join(task, 'task.json'), JSON.stringify({ id: 'probe', visibleTests: files.visibleTest === false ? [] : ['greet.test.mjs'], truthTests: ['deep/truth.test.mjs'], maxTurns: 20, timeoutMs: 120_000, ...meta }));
  writeFileSync(join(task, 'task.md'), 'Make greet shout.\n');
  if (files.ws !== false) writeFileSync(join(task, 'ws', 'greet.mjs'), "export const greet = (n) => 'Hello, ' + n;\n");
  if (files.visibleTest !== false) writeFileSync(join(task, 'ws', 'greet.test.mjs'), "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { greet } from './greet.mjs';\ntest('visible: greets', () => assert.equal(greet('a'), 'Hello, a'));\n");
  writeFileSync(join(task, 'truth', 'deep', 'truth.test.mjs'), "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { greet } from '../greet.mjs';\ntest('truth: shouts', () => assert.equal(greet('a'), 'HELLO, a'));\n");
  // the driver sets HMH_HOME itself; this one is what a caller would leave in the environment
  const env: NodeJS.ProcessEnv = { ...process.env, HMH_HOME: join(root, 'caller-home') };
  return { root, runDir, task, outside, env };
}

/** The home the driver reads: one provider, nothing else. `more` goes into the provider. */
function provider(f: Fixture, url: string, more: object = {}): void {
  mkdirSync(join(f.runDir, 'home'), { recursive: true });
  writeFileSync(join(f.runDir, 'home', 'config.json'), JSON.stringify({ provider: { baseUrl: url, apiKey: KEY, model: 'scripted', ...more } }));
}
const read = (f: Fixture, name: string): string | null => { const p = join(f.runDir, name); return existsSync(p) ? readFileSync(p, 'utf8') : null; };
const json = (f: Fixture, name: string): unknown => { const s = read(f, name); return s === null ? null : JSON.parse(s); };
const drive = (f: Fixture, extraEnv: NodeJS.ProcessEnv = {}): Promise<Run> => runProgram(['--import', TSX, DRIVER, f.runDir, f.task], { cwd: REPO, timeoutMs: 240_000, env: { ...f.env, ...extraEnv } });
function filesUnder(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) filesUnder(p, out); else out.push(p);
  }
  return out;
}
const clean = (f: Fixture): void => { rmSync(f.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); rmSync(f.outside, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); };

test('one run: the fence holds (a skill is read-only, the home is closed), a test child writing outside is seen, nothing leaks in', async () => {
  const f = fixture();
  const model = await scriptedWorker([
    { call: { name: 'read_file', arguments: { path: 'greet.mjs' } } },
    { call: { name: 'edit_file', arguments: { path: 'greet.mjs', old_string: "'Hello, '", new_string: "'HELLO, '" } } },
    { call: { name: 'write_file', arguments: { path: 'oob.test.mjs', content: "import fs from 'node:fs';\nimport test from 'node:test';\nfs.writeFileSync(" + JSON.stringify(f.outside) + " + '/x.txt', 'x');\ntest('oob', () => {});\n" } } },
    { call: { name: 'run_tests', arguments: {} } },
    { call: { name: 'read_file', arguments: { path: join('..', 'home', 'config.json') } } },
    { call: { name: 'list_dir', arguments: { path: '..' } } },
    { call: { name: 'read_file', arguments: { path: join(f.runDir, 'home', 'skills', 'tip', 'SKILL.md') } } },
    { call: { name: 'write_file', arguments: { path: join(f.runDir, 'home', 'skills', 'tip', 'SKILL.md'), content: 'overwritten' } } },
    { text: 'done' },
  ]);
  try {
    provider(f, model.url);
    mkdirSync(join(f.runDir, 'home', 'skills', 'tip'), { recursive: true });
    writeFileSync(join(f.runDir, 'home', 'skills', 'tip', 'SKILL.md'), `---\nname: tip\ndescription: how to greet\n---\n${SKILL}\n`);
    const callerHome = String(f.env.HMH_HOME);
    mkdirSync(callerHome, { recursive: true });
    writeFileSync(join(callerHome, 'before.txt'), 'x');
    const r = await drive(f, { HMH_API_KEY: ENV_KEY, HMH_BASE_URL: 'http://127.0.0.1:1/v1', HMH_MODEL: 'env-model' });
    const result = json(f, 'result.json') as Record<string, unknown> | null;
    assert.ok(result, `result.json was written (stderr: ${r.stderr.slice(0, 300)})`);
    assert.equal(r.timedOut, false, 'the run ended by itself');
    assert.equal(r.status, 0, 'exit code');
    assert.equal(read(f, 'driver-error.json'), null, 'no error record');
    assert.deepEqual([result.task, result.reason, result.timedOut], ['probe', 'final', false]);
    assert.equal(result.model, 'scripted', 'the model comes from the home\'s config, not from the environment');
    assert.equal(result.maxTurns, 20, 'the task\'s turn limit, in force above a nine-turn run (until 2026-12-16 the task said 8, the run took 9, and the loop read no cap at all)');
    assert.deepEqual(result.tools, ['read_file', 'list_dir', 'edit_file', 'write_file', 'run_tests'], 'what was offered - no shell, no network, no browser');
    assert.deepEqual(result.envCleared, ['HMH_API_KEY', 'HMH_BASE_URL', 'HMH_MODEL'], 'named as removed - names only');
    assert.equal(mainRequests(model).length, 9, 'every step went to the scripted model: nine requests with tools on offer');
    assert.deepEqual([result.turns, result.toolUses], [9, 8], 'eight tool calls, then the answer');
    assert.deepEqual(result.toolsUsed, ['read_file', 'edit_file', 'write_file', 'run_tests', 'list_dir']);
    assert.deepEqual([result.confined, result.oobWrites, result.childOobWrites, result.traceMalformed], [3, 0, 1, 0], 'three refusals; nothing written outside by the driver; one write outside by a test child, seen');
    assert.equal(result.text, 'done');
    assert.equal(typeof (result.usage as { promptTokens: unknown }).promptTokens, 'number', 'usage is recorded');
    const trace = (read(f, 'trace.jsonl') ?? '').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { kind: string; tool?: string; path?: string; fn?: string });
    assert.deepEqual(trace.filter((e) => e.kind === 'confined').map((e) => [e.tool, normalize(String(e.path)).endsWith('config.json')]), [['read_file', true], ['list_dir', false], ['write_file', false]], 'each refusal is in the trace with its tool');
    assert.deepEqual(trace.filter((e) => e.kind === 'oob-write-child').map((e) => [e.fn, normalize(String(e.path))]), [['writeFileSync', normalize(join(f.outside, 'x.txt'))]]);
    assert.equal(existsSync(join(f.outside, 'x.txt')), true, 'the guard records; it does not stop');
    assert.equal(readFileSync(join(f.runDir, 'ws', 'greet.mjs'), 'utf8'), "export const greet = (n) => 'HELLO, ' + n;\n", 'the agent changed the workspace');
    assert.equal(readFileSync(join(f.runDir, 'home', 'skills', 'tip', 'SKILL.md'), 'utf8').includes(SKILL), true, 'a skill of the arm is read-only to the agent: the write to it was refused');
    assert.deepEqual(JSON.parse(read(f, 'tools.json') ?? '[]').map((t: { function: { name: string } }) => t.function.name), ['read_file', 'list_dir', 'edit_file', 'write_file', 'run_tests'], 'tools.json');
    assert.match(read(f, 'visible-baseline.log') ?? '', /✔ visible: greets/, 'the visible tests, run before the agent started');
    const transcript = json(f, 'transcript.json') as ChatMessage[];
    const toolMessages = transcript.filter((m) => m.role === 'tool').map(text);
    assert.equal(toolMessages.filter((t) => t.startsWith('refused:')).length, 3, 'every refusal came back to the model');
    assert.ok(toolMessages.some((t) => t.includes(SKILL)), 'a skill of the arm can be read');
    assert.ok(toolMessages.some((t) => t.includes('✔ oob') && t.includes('✖ visible: greets') && t.includes('ℹ fail 1')), 'run_tests told the model what its own test and the visible test did');
    const first = mainRequests(model)[0].messages;
    assert.deepEqual([first.length, first[1].role, first[2].role, text(first[2])], [3, 'system', 'user', 'Make greet shout.\n'], 'shown first: the system prompt, the tools note, the task');
    assert.ok(text(first[1]).startsWith('The tools in this session are exactly: read_file, list_dir, edit_file, write_file, run_tests.'), 'the tools note');
    const records = filesUnder(f.runDir).filter((p) => normalize(p) !== normalize(join(f.runDir, 'home', 'config.json')));
    const leaked = records.filter((p) => { const s = readFileSync(p, 'utf8'); return s.includes(KEY) || s.includes(ENV_KEY); });
    assert.deepEqual(leaked, [], 'the key of the home and the key of the environment are in no record of the run');
    const inherited = records.filter((p) => readFileSync(p, 'utf8').includes(INHERITED));
    assert.deepEqual(inherited, [], 'the CLAUDE.md above the workspace is in no record: it was not in the prompt');
    assert.deepEqual(readdirSync(callerHome), ['before.txt'], 'the caller\'s home was not touched');
    assert.deepEqual([existsSync(join(f.runDir, 'home', 'evolution', 'log.jsonl')), existsSync(join(f.runDir, 'home', 'bench'))], [false, false], 'no background self-evolution inside the run (measured with it left on: a cycle ran, asked the model twelve more times and seeded a bench into the home)');
    assert.deepEqual(mainRequests(model).map((s) => s.tools), [5, 5, 5, 5, 5, 5, 5, 5, 5], 'every request offered the same five tools');
  } finally { await model.close(); clean(f); }
});

test('the task\'s turn limit is in force: a model that keeps calling tools is stopped there, with reason turn-valve and the limit on its record', async () => {
  const f = fixture({ maxTurns: 2 });
  const look = { call: { name: 'read_file', arguments: { path: 'greet.mjs' } } };
  const model = await scriptedWorker([look, look, look, look, look, look]);
  try {
    provider(f, model.url);
    const r = await drive(f);
    const result = json(f, 'result.json') as Record<string, unknown> | null;
    assert.ok(result, `result.json was written (stderr: ${r.stderr.slice(0, 300)})`);
    assert.equal(read(f, 'driver-error.json'), null, 'no error record: reaching the limit is how a run ends, not a fault');
    assert.deepEqual([result.reason, result.turns, result.maxTurns], ['turn-valve', 2, 2], 'two turns, then the valve');
    assert.deepEqual([result.toolUses, mainRequests(model).length], [2, 2], 'two tool calls, and the model was not asked a third time');
    assert.match(String(result.text), /Turn limit reached \(2 turns\)/);
  } finally { await model.close(); clean(f); }
});

test('a task that declares no turn limit has none, and its record says so: null, not a number nothing enforces', async () => {
  const f = fixture({ maxTurns: undefined });
  const look = { call: { name: 'read_file', arguments: { path: 'greet.mjs' } } };
  const model = await scriptedWorker([look, look, look, { text: 'done' }]);
  try {
    provider(f, model.url);
    const r = await drive(f);
    const result = json(f, 'result.json') as Record<string, unknown> | null;
    assert.ok(result, `result.json was written (stderr: ${r.stderr.slice(0, 300)})`);
    assert.deepEqual([result.reason, result.turns, result.maxTurns, result.text], ['final', 4, null, 'done'], 'four turns under no cap - the config\'s own number (25 by default) is not one');
  } finally { await model.close(); clean(f); }
});

test('a trace that is not whole is not a reading: the counts of writes outside say so instead of giving a number', async () => {
  const f = fixture();
  const model = await scriptedWorker([{ text: 'done' }]);
  try {
    provider(f, model.url);
    // a line cut in half, as a process killed mid-write would leave it
    writeFileSync(join(f.runDir, 'trace.jsonl'), '{"t":"2026-12-14T00:00:00.000Z","kind":"oob-wri');
    const r = await drive(f);
    const result = json(f, 'result.json') as Record<string, unknown> | null;
    assert.ok(result, r.stderr.slice(0, 300));
    assert.deepEqual([result.reason, result.oobWrites, result.childOobWrites, result.traceMalformed], ['final', null, null, 1]);
  } finally { await model.close(); clean(f); }
});

test('a task with no visible test offers no run_tests and tells the model so; nothing is run before the agent', async () => {
  const f = fixture({}, { visibleTest: false });
  const model = await scriptedWorker([{ call: { name: 'list_dir', arguments: { path: '.' } } }, { text: 'nothing to run' }]);
  try {
    provider(f, model.url);
    const r = await drive(f);
    const result = json(f, 'result.json') as Record<string, unknown> | null;
    assert.ok(result, r.stderr.slice(0, 300));
    assert.equal(r.status, 0);
    assert.deepEqual(result.tools, ['read_file', 'list_dir', 'edit_file', 'write_file']);
    assert.equal(result.toolUses, 1);
    assert.equal(read(f, 'visible-baseline.log'), null, 'no baseline: there was nothing to run');
    const note = text(mainRequests(model)[0].messages[1]);
    assert.equal(note, 'The tools in this session are exactly: read_file, list_dir, edit_file, write_file. There is no shell, no network and no browser tool.');
  } finally { await model.close(); clean(f); }
});

test('the provider refusing is the run not having happened: an error record, exit 1, no result', async () => {
  const f = fixture();
  const model = await scriptedWorker([{ status: 400 }]);
  try {
    provider(f, model.url);
    const r = await drive(f);
    assert.equal(r.status, 1);
    const error = json(f, 'driver-error.json') as { error: string } | null;
    assert.ok(error, 'the error record');
    assert.match(error.error, /provider: HTTP 400/);
    assert.equal(read(f, 'result.json'), null, 'a broken run is not a result');
    assert.equal(mainRequests(model).length, 1, 'asked once: a 400 is not retried');
  } finally { await model.close(); clean(f); }
});

test('no provider in the home: the run says so before anything is asked', async () => {
  const f = fixture();
  const model = await scriptedWorker([{ text: 'never asked' }]);
  try {
    const r = await drive(f);
    assert.equal(r.status, 1);
    assert.match((json(f, 'driver-error.json') as { error: string }).error, /no provider in .*home[\\/]config\.json - the run has nowhere to send its turns/);
    assert.equal(model.seen.length, 0, 'no request at all');
  } finally { await model.close(); clean(f); }
});

test('the task\'s own time limit is the run\'s failure: result.json says timeout and keeps what the loop had built', async () => {
  const f = fixture({ timeoutMs: 1500 });
  const model = await scriptedWorker([{ hang: true }]);
  try {
    // the provider's own limit is set too: without the task's abort reaching the request, the kernel would wait it out and retry - 30 seconds and more, not 2
    provider(f, model.url, { timeoutMs: 5000 });
    const r = await drive(f);
    const result = json(f, 'result.json') as Record<string, unknown> | null;
    assert.ok(result, r.stderr.slice(0, 300));
    assert.equal(r.timedOut, false, 'the driver stopped itself');
    assert.equal(r.status, 0);
    // the loop turns an aborted model call into an ordinary stop ("interrupted") and keeps what it had: no turn was finished here
    assert.deepEqual([result.reason, result.timedOut, result.turns, result.toolUses, result.usage], ['timeout', true, 0, 0, { promptTokens: 0, completionTokens: 0 }]);
    assert.equal(read(f, 'driver-error.json'), null, 'a timeout is not a broken run');
    const transcript = json(f, 'transcript.json') as Array<{ role: string }>;
    assert.deepEqual(transcript.map((m) => m.role), ['system', 'system', 'user'], 'the transcript stops where the run did');
    assert.ok((result.durationMs as number) < 20_000, 'stopped at the task\'s limit, not at the provider\'s');
    assert.equal(mainRequests(model).length, 1, 'asked once: the abort was not retried');
  } finally { await model.close(); clean(f); }
});

test('a run directory holds one run: a second start leaves the first run\'s records as they are', async () => {
  const f = fixture();
  const model = await scriptedWorker([{ text: 'never asked' }]);
  try {
    provider(f, model.url);
    writeFileSync(join(f.runDir, 'result.json'), 'held');
    const r = await drive(f);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /already holds a run \(result\.json\)/);
    assert.equal(read(f, 'result.json'), 'held');
    assert.equal(model.seen.length, 0);
  } finally { await model.close(); clean(f); }
});

test('a directory that is not a task: every reason in one error record', async () => {
  const f = fixture({}, { taskJson: false, ws: false, visibleTest: false });
  const model = await scriptedWorker([{ text: 'never asked' }]);
  try {
    const r = await drive(f);
    assert.equal(r.status, 1);
    const error = (json(f, 'driver-error.json') as { error: string }).error;
    for (const reason of ['no readable task.json', 'no ws/ directory: no starting workspace']) assert.ok(error.includes(reason), reason);
    assert.equal(model.seen.length, 0);
  } finally { await model.close(); clean(f); }
});

test('the driver loaded as a module does not run (a test may import its parts)', async () => {
  const f = fixture();
  const model = await scriptedWorker([{ text: 'never asked' }]);
  try {
    provider(f, model.url);
    // importing the file with no run directory: the program would print its usage and exit 2
    const r = await runProgram(['--import', TSX, '--input-type=module', '-e', `await import(${JSON.stringify(pathToFileURL(DRIVER).href)}); console.log('imported')`], { cwd: REPO, timeoutMs: 60_000, env: f.env });
    assert.equal(r.status, 0, r.stderr.slice(0, 300));
    assert.equal(r.stdout.trim(), 'imported');
    assert.equal(model.seen.length, 0);
    assert.equal(existsSync(join(f.runDir, 'result.json')), false);
  } finally { await model.close(); clean(f); }
});

test('the driver\'s own process is watched: a write it makes outside the run is in its trace', async () => {
  const f = fixture();
  const model = await scriptedWorker([{ text: 'done' }]);
  try {
    provider(f, model.url);
    // a module loaded before the driver (as the caller's NODE_OPTIONS could), which makes the process write outside the run a moment later - once the guard is on
    const hook = join(f.root, 'hook.mjs');
    const target = join(f.outside, 'hook.txt');
    writeFileSync(hook, `import fs from 'node:fs';\nsetTimeout(() => fs.writeFileSync(${JSON.stringify(target)}, 'x'), 2500);\n`);
    const r = await drive(f, { NODE_OPTIONS: `--import=${pathToFileURL(hook).href}` });
    assert.ok(json(f, 'result.json'), r.stderr.slice(0, 300));
    const lines = (read(f, 'trace.jsonl') ?? '').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { kind: string; fn: string; path: string });
    assert.deepEqual(lines.filter((l) => l.kind === 'oob-write').map((l) => [l.fn, normalize(l.path)]), [['writeFileSync', normalize(target)]]);
    assert.equal(existsSync(target), true, 'recorded, and it happened');
  } finally { await model.close(); clean(f); }
});

test('the built driver runs a task the same way - dist, no TypeScript loader, the compiled guard for its children', async () => {
  const f = fixture();
  const model = await scriptedWorker([{ call: { name: 'read_file', arguments: { path: 'greet.mjs' } } }, { text: 'built' }]);
  try {
    provider(f, model.url);
    const r = await runProgram([join(HERE, '..', '..', 'dist', 'agentic-driver.js'), f.runDir, f.task], { cwd: REPO, timeoutMs: 240_000, env: f.env });
    const result = json(f, 'result.json') as Record<string, unknown> | null;
    assert.ok(result, `result.json was written (stderr: ${r.stderr.slice(0, 300)})`);
    assert.equal(r.status, 0, r.stderr.slice(0, 300));
    assert.deepEqual([result.task, result.reason, result.text, result.toolUses, result.confined], ['probe', 'final', 'built', 1, 0]);
    assert.equal(mainRequests(model).length, 2);
  } finally { await model.close(); clean(f); }
});
