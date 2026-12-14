/**
 * `hmh evolve` with evolution.agenticGate set: the gate of a proposal's own
 * task as a command (stage 3.4, fifth part). The real `main.ts` in a child
 * process, a temporary home, and a model that stands in for the provider -
 * the same one answers the cycle, the bench and the driver. No real key.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GATE_NOT_SET } from '@hmharness/evolution';
import type { ChatMessage } from '@hmharness/kernel';
import { GATE_ROOM, type GateRunLine } from '../agentic-gate.ts';

const MAIN = fileURLToPath(new URL('../main.ts', import.meta.url));
const KEY = 'SENTINEL-NOT-A-REAL-KEY-7f3a9c';
const PASS = 'hdc hvigorw ohpm HMH-OK OK1 OK2'; // passes every case of the seeded bench
const BROKEN = 'export const sum = (xs) => { let t = 0; for (const x of xs) t = x; return t; };\n';
const PROPOSAL = {
  name: 'sum-last-only', description: 'd', skill_md: '# sum\nadd every number', failureMode: 'edit-target-miss',
  task: {
    md: 'The sum keeps only the last number. Fix it.', files: { 'sum.mjs': BROKEN },
    tests: { 'sum.test.mjs': "import test from 'node:test';\nimport { sum } from './sum.mjs';\ntest('one number', () => { if (sum([5]) !== 5) throw new Error('wrong'); });\n" },
    truthTests: { 'sum.truth.test.mjs': "import test from 'node:test';\nimport { sum } from './sum.mjs';\ntest('truth:repro', () => { if (sum([2, 3]) !== 5) throw new Error('wrong'); });\n" },
    reference: { 'sum.mjs': 'export const sum = (xs) => { let t = 0; for (const x of xs) t += x; return t; };\n' },
  },
};
const plain = (s: string): string => s.replace(/\x1b\[[0-9;]*m/g, '');

function cli(args: string[], home: string): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--import', 'tsx', MAIN, ...args], { env: { ...process.env, HMH_HOME: home }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const timer = setTimeout(() => child.kill(), 110_000);
    let out = '', err = '';
    child.stdout!.setEncoding('utf8');
    child.stderr!.setEncoding('utf8');
    child.stdout!.on('data', (d: string) => { out += d; });
    child.stderr!.on('data', (d: string) => { err += d; });
    child.on('exit', (code) => { clearTimeout(timer); resolve({ code, out, err }); });
  });
}

/** A model for everything one cycle asks: the proposal (one skill carrying a task), the bench cases (they all pass), and the driver's agent (which does nothing). */
async function standInModel(): Promise<{ url: string; close(): Promise<void>; toolRequests: () => number }> {
  let toolRequests = 0;
  const sse = (delta: object, finish: string | null = null): string => `data: ${JSON.stringify({ choices: [{ delta, finish_reason: finish }] })}\n\n`;
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString()));
    req.on('end', () => {
      if (!(req.url || '').includes('/chat/completions')) { res.writeHead((req.url || '').includes('/models') ? 200 : 404, { 'content-type': 'application/json' }); res.end('{}'); return; }
      const parsed = JSON.parse(body) as { messages?: ChatMessage[]; tools?: unknown[]; stream?: boolean };
      const messages = parsed.messages ?? [];
      const system = String(messages[0]?.content ?? '');
      // the driver's agent is the one asked to do the task; the bench cases are asked something else, tools or not
      const driver = messages.some((m) => m.role === 'user' && String(m.content).includes('Fix it.'));
      if (driver) toolRequests++;
      const text = driver ? 'DONE' : system.startsWith('You are the evolution module of hmharness') ? JSON.stringify([PROPOSAL]) : PASS;
      if (parsed.stream) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write(sse({ content: text }));
        res.end(sse({}, 'stop') + 'data: [DONE]\n\n');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: text }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  return { url: `http://127.0.0.1:${port}/v1`, toolRequests: () => toolRequests, close: () => new Promise<void>((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); }) };
}

async function withHome(fn: (root: string, home: string, model: { url: string; toolRequests(): number }) => Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'hmh-gate-cli-'));
  const model = await standInModel();
  try { await fn(root, join(root, 'home'), model); } finally { await model.close(); rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
}

/** A home with one recorded failure a skill may be judged by, and the provider pointing at the stand-in. */
function seed(home: string, url: string, evolution?: object): void {
  mkdirSync(join(home, 'insights'), { recursive: true });
  writeFileSync(join(home, 'insights', 'insights.jsonl'), JSON.stringify({ time: '2026-12-14T00:00:00.000Z', session: 's0', outcome: 'ok', turns: 1, toolUses: 0, toolsUsed: [], task: 'sum a list and got the last number', failureModes: { 'edit-target-miss': 1 } }) + '\n', 'utf8');
  writeFileSync(join(home, 'config.json'), JSON.stringify({ provider: { baseUrl: url, apiKey: KEY, model: 'scripted' }, ...(evolution ? { evolution } : {}) }), 'utf8');
}
const reportsOf = (home: string): Array<Record<string, any>> => readFileSync(join(home, 'evolution', 'log.jsonl'), 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
const runsOf = (home: string): GateRunLine[] => readFileSync(join(home, ...GATE_ROOM, 'runs.jsonl'), 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as GateRunLine);

test('hmh evolve with the gate on: the task the model carries is run under both arms through the real driver before the bench', () => withHome(async (root, home, model) => {
  seed(home, model.url, { agenticGate: { maxTokens: 1_000_000, repeats: 2 } });
  const on = await cli(['evolve'], home);
  assert.equal(on.code, 0, plain(on.out + on.err));
  assert.ok(plain(on.out).includes('agentic gate, "sum-last-only": no verdict'), plain(on.out).slice(-1500));
  const report = reportsOf(home).at(-1)!;
  assert.equal(report.agenticGate, null, 'the report says the gate was on');
  const [judged] = report.agentic;
  assert.deepEqual([judged.name, judged.refused, judged.verdict.reading, judged.verdict.paired.trials, judged.verdict.faults], ['sum-last-only', null, 'no verdict', 2, { provider: 0, instrument: 0 }], 'two pairs, the same on both arms: the agent did nothing in either');
  assert.deepEqual([report.outcomes[0].action, report.outcomes[0].carriedTask.verdict.reading], ['promoted', 'no verdict'], `no verdict is no rejection: the candidate went on to the bench | ${report.outcomes[0].reason} | ${plain(on.out).slice(-1800)}`);
  // the control side first, then the evolved side, once each a pair - each a run of the real driver, judged on the truth and found short
  const runs = runsOf(home);
  assert.deepEqual(runs.map((r) => [r.task, r.arm, r.attempt, r.passed, r.fault, r.judge?.reason]), [
    ['sum-last-only', 'control', 0, false, null, 'assertion'], ['sum-last-only', 'evolved', 0, false, null, 'assertion'],
    ['sum-last-only', 'control', 0, false, null, 'assertion'], ['sum-last-only', 'evolved', 0, false, null, 'assertion'],
  ]);
  assert.equal(model.toolRequests(), 4, 'four runs of the driver, one request each');
  assert.equal(existsSync(join(home, 'skills', 'draft', 'sum-last-only', 'SKILL.md')), false, 'the draft left the draft folder: it was promoted');
  assert.equal(report.proposals[0].task, undefined, 'the task is not kept on the report');
}));

test('the same command with the gate not set: the task is said of and not judged, and nothing is run', () => withHome(async (root, home, model) => {
  seed(home, model.url);
  const off = await cli(['evolve'], home);
  assert.equal(off.code, 0, plain(off.out + off.err));
  assert.ok(plain(off.out).includes(`the task "sum-last-only" carries is not judged: ${GATE_NOT_SET}`), plain(off.out).slice(-1500));
  const report = reportsOf(home).at(-1)!;
  assert.deepEqual([report.agenticGate, report.agentic, report.outcomes[0].action], [GATE_NOT_SET, undefined, 'promoted']);
  assert.deepEqual([existsSync(join(home, ...GATE_ROOM)), model.toolRequests()], [false, 0], 'no room in the home, no run of the driver');
}));

test('a setting that cannot be read stops the command, said where the setting is', () => withHome(async (root, home, model) => {
  seed(home, model.url, { agenticGate: { maxTokens: 0 } });
  const bad = await cli(['evolve'], home);
  assert.notEqual(bad.code, 0);
  assert.ok(plain(bad.out + bad.err).includes('evolution.agenticGate.maxTokens must be a whole number of tokens above 0'), plain(bad.out + bad.err).slice(-800));
  assert.equal(model.toolRequests(), 0, 'nothing was run');
}));

test('every cycle is given the gate as the config asks for it, and the cli says at its start who runs a task', () => {
  const main = readFileSync(MAIN, 'utf8'), tui = readFileSync(fileURLToPath(new URL('../tui.ts', import.meta.url)), 'utf8');
  const runner = readFileSync(fileURLToPath(new URL('../../../agent/src/runner.ts', import.meta.url)), 'utf8');
  assert.equal(main.split('agentic: carriedGateOf(cfg, home, provider),').length - 1 + main.split('agentic: carriedGateOf(cfg, homeDir(), provider),').length - 1, 2, 'the REPL and the evolve command');
  assert.equal(tui.split('agentic: carriedGateOf(cfg, home, provider),').length - 1, 1, 'the full-screen interface');
  assert.equal(runner.split('agentic: carriedGateOf(cfg, home, provider),').length - 1, 1, 'the background cycle');
  assert.equal(main.split('registerCarriedRunner();').length - 1, 1, 'said once, before any command runs');
});
