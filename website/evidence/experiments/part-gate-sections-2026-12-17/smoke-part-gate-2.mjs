// Self-check of the second reading's instrument (part-gate-real-2.mts) before a real key is spent:
// the whole path - the home and its config, the proposal named on the command line, the gate's runs on
// a task of the repository's own kind, the record, the apply and the take-back, summary.json - is
// walked once against a scripted model in this process. Nothing is asked of a real provider.
//   node G:/hmh-eval/drafts/smoke-part-gate-2.mjs
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { proposalTaskFrom, writeProposalTask } from 'file:///G:/hmharness-wtR/packages/evaluation/dist/index.js';
import { PROPOSAL_RUN_LIMITS } from 'file:///G:/hmharness-wtR/packages/cli/dist/agentic-gate.js';

const WT = 'G:/hmharness-wtR';
const ROOT = 'G:/hmh-eval/part-gate/smoke2';
const BROKEN = 'export const sum = (xs) => { let t = 0; for (const x of xs) t = x; return t; };\n';
const FIXED = 'export const sum = (xs) => { let t = 0; for (const x of xs) t += x; return t; };\n';
const ALT = 'export const sum = (xs) => xs.reduce((t, x) => t + x, 0);\n';
const VISIBLE = "import test from 'node:test';\nimport { sum } from './sum.mjs';\ntest('one number', () => { if (sum([5]) !== 5) throw new Error('wrong'); });\ntest('one number again', () => { if (sum([7]) !== 7) throw new Error('wrong'); });\n";
const TRUTH = "import test from 'node:test';\nimport { sum } from './sum.mjs';\ntest('truth:repro', () => { if (sum([2, 3]) !== 5) throw new Error('wrong'); });\n";
const GOOD = { md: 'The sum keeps only the last number. Fix it.', files: { 'sum.mjs': BROKEN }, tests: { 'sum.test.mjs': VISIBLE }, truthTests: { 'sum.truth.test.mjs': TRUTH }, reference: { 'sum.mjs': FIXED } };

if (existsSync(ROOT)) rmSync(ROOT, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
mkdirSync(ROOT, { recursive: true });
// the task set: one task, with its alternate solution
const read = proposalTaskFrom({ ...GOOD, truthTests: { 'sum.truth.test.mjs': TRUTH } }, 'sum-broken');
if (!read.task) throw new Error(read.problem ?? 'the task was not read');
const dir = join(ROOT, 'set', 'sum-broken');
await writeProposalTask(read.task, dir, PROPOSAL_RUN_LIMITS);
mkdirSync(join(dir, 'reference-alt'), { recursive: true });
writeFileSync(join(dir, 'reference-alt', 'sum.mjs'), ALT, 'utf8');

// the scripted model: for the driver's agent a long run that compacts and never touches the module
const BIG = 'x'.repeat(70_000);
const steps = [{ call: { name: 'write_file', arguments: { path: 'a.txt', content: BIG } } }, { call: { name: 'write_file', arguments: { path: 'b.txt', content: BIG } } }];
for (let i = 0; i < 8; i++) steps.push({ call: { name: 'read_file', arguments: { path: i % 2 ? 'b.txt' : 'a.txt' } } });
steps.push({ text: 'left the module as it was' });
let turn = 0;
let asked = 0;
const sse = (delta, finish = null) => `data: ${JSON.stringify({ choices: [{ delta, finish_reason: finish }] })}\n\n`;
const server = createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c.toString()));
  req.on('end', () => {
    if (!(req.url || '').includes('/chat/completions')) { res.writeHead((req.url || '').includes('/models') ? 200 : 404, { 'content-type': 'application/json' }); res.end('{}'); return; }
    asked++;
    const parsed = JSON.parse(body);
    const messages = parsed.messages ?? [];
    const stream = Boolean(parsed.stream);
    const answer = (content, call) => {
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
    const gate = messages.some((m) => m.role === 'system' && String(m.content).startsWith('The tools in this session are exactly:')) && messages.some((m) => m.role === 'user' && String(m.content).includes('Fix it.'));
    if (!gate) return answer('DONE');
    if (!messages.some((m) => m.role === 'assistant' || m.role === 'tool')) turn = 0;
    const step = steps[turn] ?? { text: 'DONE' };
    if ('call' in step) {
      const c = { id: 'call_' + turn, type: 'function', function: { name: step.call.name, arguments: JSON.stringify(step.call.arguments) } };
      turn++;
      return answer('', c);
    }
    turn++;
    answer('text' in step ? step.text : 'DONE');
  });
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const providers = join(ROOT, 'providers.json');
writeFileSync(providers, JSON.stringify({ scripted: { baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: 'SENTINEL-NOT-A-REAL-KEY-7f3a9c' } }), 'utf8');

// the instrument, as the launch template runs it
const work = join(ROOT, 'work');
const t0 = Date.now();
const child = spawn(process.execPath, ['--import', 'tsx', '.audit/selfevo/part-gate-real-2.mts', providers, 'scripted', 'scripted', join(ROOT, 'set'), work, '5000000', '2', '8000', 'handoffSectionChars', '8000', '4000'], { cwd: WT, env: { ...process.env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
let out = '', err = '';
child.stdout.setEncoding('utf8');
child.stderr.setEncoding('utf8');
child.stdout.on('data', (d) => (out += d));
child.stderr.on('data', (d) => (err += d));
const code = await new Promise((resolve) => child.on('exit', resolve));
await new Promise((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); });
console.log(`instrument exit ${code}, ${Math.round((Date.now() - t0) / 1000)} s, ${asked} request(s) asked of the scripted model`);
console.log(out.split('\n').filter((l) => l.includes('the gate of the part') || l.includes('agentic gate,') || l.includes('part-evolution') || l.includes('taken back') || l.startsWith('summary:')).map((l) => '  ' + l.slice(0, 330)).join('\n'));
if (err.trim()) console.log('stderr:\n' + err.slice(0, 1500));
const file = join(work, 'summary.json');
if (!existsSync(file)) { console.log('NO SUMMARY - the instrument did not get to its end'); process.exit(1); }
const s = JSON.parse(readFileSync(file, 'utf8'));
console.log(JSON.stringify({ setting: s.setting, arms: s.arms, applyOnFewPairs: s.applyOnFewPairs, reading: s.outcome?.gate?.reading, inPlay: s.outcome?.gate?.inPlay, pairs: s.outcome?.gate?.pairs, applied: Boolean(s.outcome?.applied), takenBack: s.takenBack, contextManager: s.contextManager }));
for (const r of s.runs) console.log(JSON.stringify({ arm: r.arm, run: r.run, passed: r.passed, compactions: r.compactions, context: r.context, promptTokens: r.promptTokens, completionTokens: r.completionTokens, contextUsage: r.contextUsage, handoffWriteMs: r.handoffWriteMs, durationMs: r.durationMs }));
const bad = [];
if (code !== 0) bad.push('exit code');
if (!s.outcome?.applied) bad.push('not applied');
if (!s.takenBack || 'problem' in s.takenBack) bad.push('not taken back');
if (s.runs.length !== 4) bad.push(`${s.runs.length} runs`);
if (!s.runs.every((r) => r.contextUsage && r.contextUsage.promptTokens > 0 && Number.isInteger(r.handoffWriteMs) && r.handoffWriteMs >= 0)) bad.push('a run without contextUsage or handoffWriteMs');
if (!s.runs.every((r) => r.compactions >= 2)) bad.push('a run that did not compact');
console.log(bad.length ? 'SMOKE-FAILED: ' + bad.join('; ') : 'SMOKE-OK');
process.exit(bad.length ? 1 : 0);
