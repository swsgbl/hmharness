/**
 * The gate of a part through the real driver: the executor's arms differ by the
 * context manager the gate names and by nothing else (agentic-gate.ts), the
 * driver runs under what the run's own configuration says and counts the
 * compactions (agentic-driver.ts) - and with no arms named, a run is on the
 * legacy prune as it always was. Then the command: a kept proposal applied by
 * `hmh evolve`, and taken back by `hmh evolve --undo-part`. A scripted model
 * stands in for the provider; no real key, no real model.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RECALL_TOOL, contextVersionOf, type ChatMessage, type ProviderConfig } from '@hmharness/kernel';
import { proposalTaskFrom, writeProposalTask } from '@hmharness/evaluation';
import { GATE_ROOM, PROPOSAL_RUN_LIMITS, carriedTaskExecutor, type GateRunLine } from '../agentic-gate.ts';
import { mainRequests, scriptedWorker, text, type Step } from './scripted-worker.ts';

const MAIN = fileURLToPath(new URL('../main.ts', import.meta.url));
const KEY = 'SENTINEL-NOT-A-REAL-KEY-7f3a9c';
const BROKEN = 'export const sum = (xs) => { let t = 0; for (const x of xs) t = x; return t; };\n';
const FIXED = 'export const sum = (xs) => { let t = 0; for (const x of xs) t += x; return t; };\n';
/** The same sum, written another way: the alternate solution a set asks for */
const ALT = 'export const sum = (xs) => xs.reduce((t, x) => t + x, 0);\n';
// the visible tests pass on the broken sum, and the truth test does not: the task is a defect the visible tests let through
const VISIBLE = "import test from 'node:test';\nimport { sum } from './sum.mjs';\ntest('one number', () => { if (sum([5]) !== 5) throw new Error('wrong'); });\ntest('one number again', () => { if (sum([7]) !== 7) throw new Error('wrong'); });\n";
const TRUTH = "import test from 'node:test';\nimport { sum } from './sum.mjs';\ntest('truth:repro', () => { if (sum([2, 3]) !== 5) throw new Error('wrong'); });\n";
const PASSING = "import test from 'node:test';\nimport { sum } from './sum.mjs';\ntest('truth:repro', () => { if (sum([5]) !== 5) throw new Error('wrong'); });\n";
const GOOD = { md: 'The sum keeps only the last number. Fix it.', files: { 'sum.mjs': BROKEN }, tests: { 'sum.test.mjs': VISIBLE }, truthTests: { 'sum.truth.test.mjs': TRUTH }, reference: { 'sum.mjs': FIXED } };
const plain = (s: string): string => s.replace(/\x1b\[[0-9;]*m/g, '');

/** A window small enough that the reads are over the budget at once: its budget is the smallest the kernel gives (window.ts, MIN_CONTEXT_CHARS) - and under it a tool result is at most half the budget, 20,000 chars (window.ts, toolResultCap, since 2026-12-17). */
const SMALL_WINDOW = 8_000;
const BIG = 'x'.repeat(70_000);
/** A run that writes four large files, reads each of them once, and never touches the module. What a context manager measures is a message's content and its calls as they are (kernel/context.ts; until 2026-12-17 a call was eighty chars, arguments or not) - and what it may evict is a tool output outside the last eight messages, and since #109 the oldest of the tail too. Each read is half the budget here, so from the second read the transcript is over it and a pass follows every read after: three passes. Every read is of another file, for the dedup ring answers a repeated read with a note (until 2026-12-17 the run read two files back and forth, each read 60,000 chars: two passes, by another way). */
function longRun(): Step[] {
  const files = ['a.txt', 'b.txt', 'c.txt', 'd.txt'];
  const steps: Step[] = files.map((path) => ({ call: { name: 'write_file', arguments: { path, content: BIG } } }));
  for (const path of files) steps.push({ call: { name: 'read_file', arguments: { path } } });
  steps.push({ text: 'left the module as it was' });
  return steps;
}
const RUN = longRun();
const ARMS = { context: { evolved: { mode: 'v2', summarizeChunkChars: 12_000 } as const, control: { mode: 'v2' } as const } };
const WIDE = `v2 (config: settings ${contextVersionOf({ mode: 'v2', summarizeChunkChars: 12_000 })})`;

async function withRoot(fn: (root: string, home: string) => Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'hmh-part-gate-'));
  try { await fn(root, join(root, 'home')); } finally { rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
}
/** A directory of one task - the sum() that keeps only the last number - with its truth test as given. A proposal's task comes without an alternate solution and is not asked for one; a set is asked (the protocol's fourth control), so the second fix is written here, and task.json says so. */
async function taskSet(root: string, truth: string): Promise<string> {
  const read = proposalTaskFrom({ ...GOOD, truthTests: { 'sum.truth.test.mjs': truth } }, 'sum-broken');
  assert.ok(read.task, read.problem ?? '');
  const dir = join(root, 'set', 'sum-broken');
  await writeProposalTask(read.task, dir, PROPOSAL_RUN_LIMITS);
  await mkdir(join(dir, 'reference-alt'), { recursive: true });
  await writeFile(join(dir, 'reference-alt', 'sum.mjs'), ALT, 'utf8');
  const meta = JSON.parse(readFileSync(join(dir, 'task.json'), 'utf8')) as Record<string, unknown>;
  await writeFile(join(dir, 'task.json'), JSON.stringify({ ...meta, source: 'written by a proposal of the evolution loop; its alternate solution by hand' }, null, 1) + '\n', 'utf8');
  return join(root, 'set');
}
const roomOf = (home: string): string => join(home, ...GATE_ROOM);
const resultOf = (runDir: string): Record<string, any> => JSON.parse(readFileSync(join(runDir, 'result.json'), 'utf8'));

test('a directory of tasks is checked without a model: what clears its controls is ready, and one bad task refuses the set', () => withRoot(async (root, home) => {
  const provider = { baseUrl: 'http://127.0.0.1:1/v1', apiKey: KEY, model: 'scripted' } as ProviderConfig;
  const executor = carriedTaskExecutor(home, provider, ARMS);
  const set = await taskSet(root, TRUTH);
  assert.deepEqual(await executor.tasks!(set), { ready: [{ id: 'sum-broken', dir: join(set, 'sum-broken'), expect: { truth: 1, visible: 2 } }] });
  assert.equal(existsSync(join(roomOf(home), '.controls-set')), false, 'the controls left nothing');
  assert.deepEqual(readdirSync(roomOf(home)), [], 'nothing was run');
  mkdirSync(join(root, 'bad'));
  const refused = await executor.tasks!(await taskSet(join(root, 'bad'), PASSING));
  assert.match((refused as { problem: string }).problem, /^1 of 1 task\(s\) in .*did not clear their controls: sum-broken: the starting workspace already passes/);
  // a home inside a checkout with a node_modules above it: none of its tasks is run there, since their tests could load what the checkout installed
  const inCheckout = carriedTaskExecutor(fileURLToPath(new URL('../../../../.audit/iso-home/', import.meta.url)), provider, ARMS);
  assert.match(((await inCheckout.tasks!(set)) as { problem: string }).problem, / is inside the checkout .*, and a node_modules sits above it \(/);
}));

test('each arm through the real driver: it runs under the setting the gate named for it, with no skill to either, and the compactions of a long run are counted', () => withRoot(async (root, home) => {
  // three runs, one script each: the evolved arm, the control arm, and one with no arms named; every side call is held fifteen milliseconds, so the handoffs have a time of their own
  const model = await scriptedWorker([...RUN, ...RUN, ...RUN], { sideDelayMs: 15 });
  try {
    const provider = { baseUrl: model.url, apiKey: KEY, model: 'scripted', contextWindow: SMALL_WINDOW } as ProviderConfig;
    const executor = carriedTaskExecutor(home, provider, ARMS);
    const { ready } = (await executor.tasks!(await taskSet(root, TRUTH))) as { ready: Array<{ id: string; dir: string; expect: { truth: number; visible: number } }> };
    const evolved = await executor.run({ task: ready[0]!, arm: 'evolved', attempt: 0 });
    const control = await executor.run({ task: ready[0]!, arm: 'control', attempt: 0 });
    for (const r of [evolved, control]) {
      assert.deepEqual([r.passed, r.fault, r.reason], [false, null, 'final'], 'the module was left alone: the truth still fails, and the run was judged');
      // three passes over the four reads when this was written; the floor leaves one for a manager that opens its windows elsewhere
      assert.ok((r.compactions ?? 0) >= 2, 'the earlier reads fell out of the tail every context manager keeps whole, and the manager passed over the transcript');
    }
    const runs = join(roomOf(home), 'runs');
    const dirs = readdirSync(runs).sort();
    const evolvedDir = dirs.find((d) => d.includes('--evolved--'))!, controlDir = dirs.find((d) => d.includes('--control--'))!;
    // what each run was under, as the catalogue names it: the proposal's number on the evolved arm, the defaults on the control arm
    assert.deepEqual([resultOf(join(runs, evolvedDir)).context, resultOf(join(runs, controlDir)).context], [WIDE, 'v2 (config)']);
    assert.deepEqual([resultOf(join(runs, evolvedDir)).compactions, resultOf(join(runs, controlDir)).compactions], [evolved.compactions, control.compactions]);
    // what each run spent on its context management is in its usage and told apart (2026-12-16: until then a handoff was in no run's usage), and the tokens the gate reads are the whole of that usage
    for (const [d, outcome] of [[evolvedDir, evolved], [controlDir, control]] as const) {
      const { usage, contextUsage, handoffWriteMs, durationMs } = resultOf(join(runs, d));
      assert.ok((contextUsage?.promptTokens ?? 0) + (contextUsage?.completionTokens ?? 0) > 0, 'the call that wrote the handoffs is counted');
      assert.ok(contextUsage!.promptTokens <= usage!.promptTokens && contextUsage!.completionTokens <= usage!.completionTokens, 'a part of the usage, never more than it');
      assert.equal(outcome.tokens, usage!.promptTokens + usage!.completionTokens, 'the gate is given what the run spent, the handoffs included');
      assert.ok(Number.isInteger(handoffWriteMs) && handoffWriteMs >= 10 && handoffWriteMs <= durationMs!, 'how long the passes spent writing handoffs is on the record: at least the fifteen milliseconds of one held call, within the run\'s own time');
    }
    for (const d of [evolvedDir, controlDir]) {
      assert.deepEqual([readdirSync(join(runs, d, 'home', 'skills')), existsSync(join(runs, d, 'home', 'config.json'))], [[], false], 'no skill to either arm, and the instrument\'s file is gone');
    }
    const lines = readFileSync(join(roomOf(home), 'runs.jsonl'), 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as GateRunLine);
    assert.deepEqual(lines.map((l) => [l.arm, l.passed, l.compactions]), [['evolved', false, evolved.compactions], ['control', false, control.compactions]]);
    // with no arms named, a run is on the legacy prune as it always was - and a digest is no compaction
    const bare = carriedTaskExecutor(home, provider);
    const prune = await bare.run({ task: ready[0]!, arm: 'control', attempt: 0 });
    const pruneDir = readdirSync(runs).find((d) => d.includes('--control--') && !d.includes(controlDir))!;
    assert.deepEqual([prune.compactions, resultOf(join(runs, pruneDir)).context], [0, 'prune']);
    // what the model was told it has is what it was offered, on every request of the three runs - and under the second manager recall_context is in both (until 2026-12-16 the note and the record left it out, and the model was offered it all the same)
    const NOTE = 'The tools in this session are exactly: ';
    const namesOf = (ms: ChatMessage[]): string[] => { const note = ms.find((m) => text(m).startsWith(NOTE))!; return text(note).slice(NOTE.length).split('.')[0]!.split(', '); };
    const requests = mainRequests(model);
    assert.ok(requests.length >= 10, `${requests.length} requests with tools on offer`);
    for (const s of requests) assert.equal(namesOf(s.messages).length, s.tools, 'the note names as many tools as the request offers');
    assert.ok(namesOf(requests[0]!.messages).includes(RECALL_TOOL), 'the first request of all is the evolved arm\'s: its note names recall_context');
    assert.ok(!namesOf(requests.at(-1)!.messages).includes(RECALL_TOOL), 'the last is the prune run\'s: its note does not');
    const recorded = (d: string): string[] => (JSON.parse(readFileSync(join(runs, d, 'tools.json'), 'utf8')) as Array<{ function: { name: string } }>).map((t) => t.function.name);
    for (const d of [evolvedDir, controlDir]) assert.deepEqual([recorded(d).includes(RECALL_TOOL), resultOf(join(runs, d)).tools], [true, recorded(d)], 'the record of a run under the second manager names recall_context, and its result names what the record does');
    assert.ok(!recorded(pruneDir).includes(RECALL_TOOL), 'the prune run is offered what the driver registered, and no more');
  } finally { await model.close(); }
}));

/* ------------------------------ the command ------------------------------ */

/** A model for everything one `hmh evolve` asks when a part's gate is on: no skill proposal, nothing for the bench, and for the driver's agent the long run, which compacts and never touches the module. The gate's runs come one after another, and each begins with a transcript that holds no turn yet; from there its turns are counted here, and the count only grows - what the model is shown cannot be counted on, since a fresh window takes the older turns out of it. */
async function oneCycleModel(): Promise<{ url: string; close(): Promise<void> }> {
  let turn = 0;
  const sse = (delta: object, finish: string | null = null): string => `data: ${JSON.stringify({ choices: [{ delta, finish_reason: finish }] })}\n\n`;
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString()));
    req.on('end', () => {
      if (!(req.url || '').includes('/chat/completions')) { res.writeHead((req.url || '').includes('/models') ? 200 : 404, { 'content-type': 'application/json' }); res.end('{}'); return; }
      const parsed = JSON.parse(body) as { messages?: ChatMessage[]; tools?: unknown[]; stream?: boolean };
      const messages = parsed.messages ?? [];
      const stream = Boolean(parsed.stream);
      const answer = (content: string, call?: object): void => {
        if (stream) {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          if (call) res.write(sse({ tool_calls: [{ index: 0, ...call }] }));
          if (content) res.write(sse({ content }));
          res.write(sse({}, call ? 'tool_calls' : 'stop'));
          res.end('data: [DONE]\n\n');
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: call ? null : content, ...(call ? { tool_calls: [call] } : {}) }, finish_reason: call ? 'tool_calls' : 'stop' }] }));
      };
      const system = String(messages[0]?.content ?? '');
      if (!(parsed.tools ?? []).length) return answer('NONE');
      if (system.startsWith('You are the evolution module of hmharness')) return answer('[]');
      // the gate's run alone: the driver's note on its tools is in what it is asked on, and the task is the one of the set
      const gate = messages.some((m) => m.role === 'system' && String(m.content).startsWith('The tools in this session are exactly:')) && messages.some((m) => m.role === 'user' && String(m.content).includes('Fix it.'));
      if (!gate) return answer('DONE');
      // a run begins with nothing answered yet
      if (!messages.some((m) => m.role === 'assistant' || m.role === 'tool')) turn = 0;
      const step = RUN[turn] ?? { text: 'DONE' };
      if ('call' in step) {
        const c = { id: 'call_' + turn, type: 'function' as const, function: { name: step.call.name, arguments: JSON.stringify(step.call.arguments) } };
        turn++;
        return answer('', c);
      }
      turn++;
      answer('text' in step ? step.text : 'DONE');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  return { url: `http://127.0.0.1:${port}/v1`, close: () => new Promise<void>((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); }) };
}

function cli(args: string[], home: string, killAfterMs = 280_000): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--import', 'tsx', MAIN, ...args], { env: { ...process.env, HMH_HOME: home }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    // the search reads nineteen rows, the controls run the task's tests, and the gate four runs of five turns: a slow machine gets this long
    const timer = setTimeout(() => child.kill(), killAfterMs);
    let out = '', err = '';
    child.stdout!.setEncoding('utf8');
    child.stderr!.setEncoding('utf8');
    child.stdout!.on('data', (d: string) => { out += d; });
    child.stderr!.on('data', (d: string) => { err += d; });
    child.on('exit', (code) => { clearTimeout(timer); resolve({ code, out, err }); });
  });
}

/** A home for a cycle with the gate of a part: the scripted model, the second manager, one task of two pairs - and the gate as `onFew` says. By default a proposal read on two pairs is not applied: the gate is registered for sixty. */
async function gateHome(root: string, model: { url: string }, onFew?: boolean): Promise<{ home: string; gate: Record<string, unknown> }> {
  const home = join(root, 'home');
  mkdirSync(join(home, 'insights'), { recursive: true });
  writeFileSync(join(home, 'insights', 'insights.jsonl'), '', 'utf8');
  const set = await taskSet(root, TRUTH);
  const gate: Record<string, unknown> = { tasks: set, maxTokens: 5_000_000, repeats: 2, ...(onFew !== undefined ? { applyOnFewPairs: onFew } : {}) };
  writeFileSync(join(home, 'config.json'), JSON.stringify({
    provider: { baseUrl: model.url, apiKey: KEY, model: 'scripted', contextWindow: SMALL_WINDOW },
    contextManager: { mode: 'v2' },
    evolution: { parts: { gate } },
  }, null, 2), 'utf8');
  return { home, gate };
}

test('hmh evolve with the gate of a part: a proposal read on two pairs is not applied - too few pairs, the gate being registered for sixty - and the configuration is as it was', { timeout: 300_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'hmh-part-gate-few-cli-'));
  const model = await oneCycleModel();
  try {
    const { home } = await gateHome(root, model);
    const asItWas = readFileSync(join(home, 'config.json'), 'utf8');
    const read = await cli(['evolve'], home);
    assert.equal(read.code, 0, plain(read.out + read.err).slice(-2500));
    const out = plain(read.out);
    assert.match(out, /the gate of the part: too few pairs - not worse on 1 task\(s\) in play, but only 2 pairs over them: only 2 paired trials, under the 60 the gate is registered for: a candidate 20 pass points worse on every case gets through almost always \(simulated\); nothing is applied \(the candidate \d+ tokens against \d+, \d+ compactions against \d+\)/);
    assert.match(out, /part-evolution proposed: .* - not applied: the gate of the part did not keep it: too few pairs/);
    assert.equal(readFileSync(join(home, 'config.json'), 'utf8'), asItWas, 'the file is byte for byte as it was');
    assert.ok(!existsSync(join(home, 'evolution', 'parts-applied.jsonl')), 'nothing applied, so nothing recorded as applied');
    // the cycle's own record: what was in play, and how many pairs it was read on
    const line = JSON.parse(readFileSync(join(home, 'evolution', 'parts.jsonl'), 'utf8').trim()) as { gate: { reading: string; inPlay: string[]; notInPlay: string[]; pairs: number; each: Array<{ task: string }> } };
    assert.deepEqual([line.gate.reading, line.gate.inPlay, line.gate.notInPlay, line.gate.pairs], ['too few pairs', [line.gate.each[0]!.task], [], 2]);
  } finally { await model.close(); rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test('hmh evolve with the gate of a part, asked to apply on few pairs: a kept proposal reaches the configuration - the one number, on record - and hmh evolve --undo-part takes it back', { timeout: 300_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'hmh-part-gate-cli-'));
  const model = await oneCycleModel();
  try {
    const { home, gate } = await gateHome(root, model, true);
    const applied = await cli(['evolve'], home);
    assert.equal(applied.code, 0, plain(applied.out + applied.err).slice(-2500));
    const out = plain(applied.out);
    assert.match(out, /the gate of the part: kept - not worse on 1 task\(s\) in play; 2 pairs; the candidate \d+ tokens against \d+, \d+ compactions against \d+; [0-9.]+ times the tokens; kept on 2 pairs, under the 60 the gate is registered for, as the home asked/);
    assert.match(out, /part-evolution applied: summarizeChunkChars 6000 -> 12000 \(settings the defaults -> settings [0-9a-f]{8}\); hmh evolve --undo-part takes it back/);
    assert.match(out, /part-evolution proposed: .* - applied/);
    // the configuration: the one number, and the rest as it was
    const after = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')) as Record<string, any>;
    assert.deepEqual(after.contextManager, { mode: 'v2', summarizeChunkChars: 12_000 });
    assert.deepEqual([after.provider.baseUrl, after.provider.contextWindow, after.evolution], [model.url, SMALL_WINDOW, { parts: { gate } }]);
    const lines = readFileSync(join(home, 'evolution', 'parts-applied.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, any>);
    assert.deepEqual([lines.length, lines[0]!.change, lines[0]!.before, lines[0]!.after.version, lines[0]!.gate.reading], [1, { key: 'summarizeChunkChars', from: 6_000, to: 12_000 }, { settings: {}, version: null }, contextVersionOf({ mode: 'v2', summarizeChunkChars: 12_000 }), 'kept']);
    // the gate's runs: two pairs, each arm under its setting, each compacted
    const runs = readFileSync(join(home, ...GATE_ROOM, 'runs.jsonl'), 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as GateRunLine);
    assert.deepEqual(runs.map((r) => r.arm).sort(), ['control', 'control', 'evolved', 'evolved']);
    assert.ok(runs.every((r) => r.compactions >= 2), JSON.stringify(runs.map((r) => [r.arm, r.compactions])));
    // taken back: the number is as it was, and said in the language of the run
    const undone = await cli(['evolve', '--undo-part'], home);
    assert.equal(undone.code, 0, plain(undone.out + undone.err));
    assert.equal(plain(undone.out).trim(), '已撤回 上下文管理的设置已撤回:summarizeChunkChars 不再是 12000;现在是 缺省设置(撤回前是 settings ' + contextVersionOf({ mode: 'v2', summarizeChunkChars: 12_000 }) + ')');
    assert.deepEqual(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')).contextManager, { mode: 'v2' });
    // not twice
    const twice = await cli(['evolve', '--undo-part'], home);
    assert.equal(twice.code, 1);
    assert.match(plain(twice.out), /^上下文管理的设置没有撤回:\S+ 落地的那一回已经撤回过了/);
    assert.equal(readFileSync(join(home, 'evolution', 'parts-applied.jsonl'), 'utf8').trim().split('\n').length, 2, 'one line for the application, one for taking it back');
  } finally { await model.close(); rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test('hmh evolve --undo-part with nothing ever applied: said in the language of the run, the exit code 1, and no cycle is run', { timeout: 60_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'hmh-part-gate-undo-'));
  const home = join(root, 'home');
  try {
    const none = await cli(['evolve', '--undo-part', '--locale=en'], home, 50_000);
    // said on stdout, as every line of the command is
    assert.deepEqual([none.code, plain(none.out).trim()], [1, 'context management setting not taken back: no setting of a part was ever applied here']);
    assert.equal(existsSync(join(home, 'evolution')), false, 'no cycle was run');
    const help = await cli(['help'], home, 50_000);
    assert.match(help.out, /hmh evolve --undo-part   take back the last setting of a part the cycle/);
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test('hmh evolve --undo-part on a setting changed by hand since it was applied: left alone, said so, the exit code 1', { timeout: 60_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'hmh-part-gate-byhand-'));
  const home = join(root, 'home');
  try {
    mkdirSync(join(home, 'evolution'), { recursive: true });
    const inForce = { mode: 'v2', summarizeChunkChars: 12_000 } as const;
    const asApplied = { mode: 'v2', summarizeChunkChars: 9_000 } as const;
    const record = JSON.stringify({ at: '2026-12-16T00:00:00.000Z', part: 'context.management', change: { key: 'summarizeChunkChars', from: 6_000, to: 9_000 }, before: { settings: {}, version: null }, after: { settings: { summarizeChunkChars: 9_000 }, version: contextVersionOf(asApplied) }, gate: { tasks: '/tasks', reading: 'kept', reason: 'not worse on 1 task(s)' } }) + '\n';
    // what a cycle leaves behind an application, and then a number changed by hand
    writeFileSync(join(home, 'config.json'), JSON.stringify({ provider: { baseUrl: 'http://127.0.0.1:1/v1', apiKey: KEY, model: 'scripted' }, contextManager: inForce }, null, 2), 'utf8');
    writeFileSync(join(home, 'evolution', 'parts-applied.jsonl'), record, 'utf8');
    const changed = await cli(['evolve', '--undo-part', '--locale=en'], home, 50_000);
    assert.deepEqual([changed.code, plain(changed.out).trim()], [1, `context management setting not taken back: the setting in force is settings ${contextVersionOf(inForce)}, not the one applied last (settings ${contextVersionOf(asApplied)}) - it was changed since, and is left alone`]);
    assert.equal(existsSync(join(home, 'evolution', 'log.jsonl')), false, 'no cycle was run');
    assert.deepEqual([JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')).contextManager, readFileSync(join(home, 'evolution', 'parts-applied.jsonl'), 'utf8')], [inForce, record], 'the configuration and the record are as they were');
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});
