// Self-check of the fifth reading's instrument (part-gate-real-2.mts) before a real key is spent: the
// setting of the reading, the whole path once - the home and its config, the proposal named on the command
// line, the gate's runs on a task of the repository's own kind, the record, the apply and the take-back,
// summary.json - against a scripted model in this process. Nothing is asked of a real provider. The fifth
// reading is handoffSectionChars 8000 -> 1000: a section that fits beside a standing handoff. The smoke
// checks that the control arm is only ever asked for a whole handoff (cap 8000), that the candidate arm is
// asked for a whole one first and then, by turns, for a short section (cap 1000) which is cut there and
// kept beside the one that stands.
//   node G:/hmh-eval/drafts/smoke-part-gate-5.mjs
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { proposalTaskFrom, writeProposalTask } from 'file:///G:/hmharness-wtR/packages/evaluation/dist/index.js';
import { PROPOSAL_RUN_LIMITS } from 'file:///G:/hmharness-wtR/packages/cli/dist/agentic-gate.js';

const WT = 'G:/hmharness-wtR';
const ROOT = 'G:/hmh-eval/part-gate/smoke5';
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

// the scripted model: for the driver's agent a long run that compacts and never touches the module; for the
// handoff a text of 6008 chars every time - whole it is under the cap of 8000, as a section it is over 1000
const BIG = 'x'.repeat(70_000);
const HANDOFF = 'HANDOFF ' + 'h'.repeat(6_000);
const SECTION = 1_000;
const GAP = 2;
const steps = [{ call: { name: 'write_file', arguments: { path: 'a.txt', content: BIG } } }, { call: { name: 'write_file', arguments: { path: 'b.txt', content: BIG } } }];
for (let i = 0; i < 8; i++) steps.push({ call: { name: 'read_file', arguments: { path: i % 2 ? 'b.txt' : 'a.txt' } } });
steps.push({ text: 'left the module as it was' });
let turn = 0;
let asked = 0;
let runs = 0;
/** the cap every handoff request stated, with the run it came in, in the order they came */
const capsSeen = [];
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
    if (!(parsed.tools ?? []).length) {
      // a handoff is asked with the evicted outputs: its system prompt is to state the cap it was given, and the model writes the same text whatever is asked
      const handoff = messages.some((m) => m.role === 'user' && String(m.content).includes('REMOVED FROM THE CONVERSATION'));
      if (handoff) capsSeen.push({ run: runs, cap: Number(/at most (\d+) characters in all/.exec(system)?.[1] ?? -1) });
      return answer(handoff ? HANDOFF : 'NONE');
    }
    if (system.startsWith('You are the evolution module of hmharness')) return answer('[]');
    const gate = messages.some((m) => m.role === 'system' && String(m.content).startsWith('The tools in this session are exactly:')) && messages.some((m) => m.role === 'user' && String(m.content).includes('Fix it.'));
    if (!gate) return answer('DONE');
    if (!messages.some((m) => m.role === 'assistant' || m.role === 'tool')) { turn = 0; runs++; }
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

// the reading of the instrument, as the launch template runs it
async function readChecked(name, setting, from, to) {
  const work = join(ROOT, `work-${name}`);
  const t0 = Date.now();
  const child = spawn(process.execPath, ['--import', 'tsx', '.audit/selfevo/part-gate-real-2.mts', providers, 'scripted', 'scripted', join(ROOT, 'set'), work, '5000000', '2', '8000', setting, from, to], { cwd: WT, env: { ...process.env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let out = '', err = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (err += d));
  const code = await new Promise((resolve) => child.on('exit', resolve));
  console.log(`\n== ${name}: ${setting} ${from} -> ${to}: instrument exit ${code}, ${Math.round((Date.now() - t0) / 1000)} s, ${asked} request(s) asked so far`);
  console.log(out.split('\n').filter((l) => l.includes('the gate of the part') || l.includes('agentic gate,') || l.includes('part-evolution') || l.includes('taken back') || l.startsWith('summary:')).map((l) => '  ' + l.slice(0, 330)).join('\n'));
  if (err.trim()) console.log('stderr:\n' + err.slice(0, 1500));
  const bad = [];
  if (code !== 0) bad.push('exit code');
  const file = join(work, 'summary.json');
  if (!existsSync(file)) { console.log('SMOKE-FAILED: NO SUMMARY - the instrument did not get to its end'); return { name, bad: [...bad, 'no summary'] }; }
  const s = JSON.parse(readFileSync(file, 'utf8'));
  console.log(JSON.stringify({ setting: s.setting, arms: s.arms, applyOnFewPairs: s.applyOnFewPairs, reading: s.outcome?.gate?.reading, inPlay: s.outcome?.gate?.inPlay, pairs: s.outcome?.gate?.pairs, applied: Boolean(s.outcome?.applied), takenBack: s.takenBack, contextManager: s.contextManager }));
  for (const r of s.runs) console.log(JSON.stringify({ arm: r.arm, run: r.run, passed: r.passed, compactions: r.compactions, promptTokens: r.promptTokens, completionTokens: r.completionTokens, contextUsage: r.contextUsage, handoffWriteMs: r.handoffWriteMs, durationMs: r.durationMs }));
  if (!s.outcome?.applied) bad.push('not applied');
  if (!s.takenBack || 'problem' in s.takenBack) bad.push('not taken back');
  if (s.runs.length !== 4) bad.push(`${s.runs.length} runs`);
  if (!s.runs.every((r) => Number.isInteger(r.handoffWriteMs) && r.handoffWriteMs >= 0)) bad.push('a run without handoffWriteMs');
  if (!s.runs.every((r) => r.compactions >= 2)) bad.push('a run that did not compact');
  const controlSays = s.arms?.control?.[setting];
  if (s.arms?.evolved?.[setting] !== Number(to) || (controlSays !== undefined && controlSays !== Number(from))) bad.push(`the arms do not carry ${setting} ${from} -> ${to}: ${JSON.stringify(s.arms)}`);
  if (!s.runs.every((r) => r.contextUsage && r.contextUsage.promptTokens > 0)) bad.push('a run that wrote no handoff');
  // the cap stated, run by run. The runs come control, candidate, control, candidate. The control is asked for a whole handoff only
  // (8000). The candidate is asked for a whole one first, then for a section (1000) while one fits beside the handoff that stands:
  // the scripted text makes a standing handoff of 6008, a section of 1000 fits once (7010), then none fits till the next whole write.
  const seen = capsSeen.slice();
  console.log(`  caps stated on the handoff requests, run by run: ${JSON.stringify(seen)}`);
  const byRun = [1, 2, 3, 4].map((r) => seen.filter((c) => c.run === r).map((c) => c.cap));
  if (runs !== 4) bad.push(`${runs} runs asked, not 4`);
  if (byRun.some((c) => !c.length)) bad.push(`a run without a handoff request: ${JSON.stringify(byRun)}`);
  for (const r of [1, 3]) if (!byRun[r - 1].every((n) => n === 8000)) bad.push(`control run ${r} asked for another cap than 8000: ${JSON.stringify(byRun[r - 1])}`);
  for (const r of [2, 4]) {
    const c = byRun[r - 1];
    if (c[0] !== 8000 || c.some((n) => n !== 8000 && n !== 1000)) bad.push(`candidate run ${r}: ${JSON.stringify(c)}`);
    if (!c.includes(1000)) bad.push(`candidate run ${r} was never asked for a section: ${JSON.stringify(c)}`);
    if (c.some((n, i) => i && n === c[i - 1])) bad.push(`candidate run ${r} does not go whole, section, whole, section: ${JSON.stringify(c)}`);
  }
  // the record: the control's handoffs are never cut and are always the scripted 6008; the candidate's are cut to the section's
  // 1000 whenever a section was asked - on those passes only - and a section stands beside the whole one (7010)
  const cut = { control: [], evolved: [] };
  const lengths = { control: new Set(), evolved: new Set() };
  const sectionsAsked = { control: 0, evolved: 0 };
  for (const run of readdirSync(work, { recursive: true }).filter((p) => String(p).endsWith('trajectory.jsonl'))) {
    const arm = String(run).includes('--control--') ? 'control' : String(run).includes('--evolved--') ? 'evolved' : null;
    if (!arm) continue;
    for (const line of readFileSync(join(work, String(run)), 'utf8').split('\n')) {
      if (!line.includes('"context.compacted"')) continue;
      const e = JSON.parse(line).payload;
      if (e.handoffCutChars) cut[arm].push(e.handoffCutChars);
      if (e.handoffChars !== null && e.handoffChars !== undefined) lengths[arm].add(e.handoffChars);
    }
  }
  sectionsAsked.control = [...byRun[0], ...byRun[2]].filter((n) => n === 1000).length;
  sectionsAsked.evolved = [...byRun[1], ...byRun[3]].filter((n) => n === 1000).length;
  console.log(`  chars the cap cut off, control then candidate: ${JSON.stringify(cut)}; handoff lengths seen: ${JSON.stringify({ control: [...lengths.control], evolved: [...lengths.evolved] })}; sections asked: ${JSON.stringify(sectionsAsked)}`);
  if (cut.control.length || sectionsAsked.control) bad.push(`the control was cut or asked for a section: ${JSON.stringify({ cut: cut.control, sections: sectionsAsked.control })}`);
  if (cut.evolved.some((n) => n !== HANDOFF.length - SECTION)) bad.push(`a candidate cut that is not ${HANDOFF.length - SECTION}: ${JSON.stringify(cut.evolved)}`);
  if (cut.evolved.length !== sectionsAsked.evolved) bad.push(`${sectionsAsked.evolved} sections asked, ${cut.evolved.length} cuts recorded`);
  if ([...lengths.control].some((n) => n !== HANDOFF.length)) bad.push(`a control handoff of another length than ${HANDOFF.length}: ${JSON.stringify([...lengths.control])}`);
  if ([...lengths.evolved].some((n) => n !== HANDOFF.length && n !== HANDOFF.length + GAP + SECTION) || !lengths.evolved.has(HANDOFF.length + GAP + SECTION)) bad.push(`the candidate's handoff is not the whole one with a section beside it (${HANDOFF.length + GAP + SECTION}): ${JSON.stringify([...lengths.evolved])}`);
  console.log(bad.length ? 'SMOKE-FAILED: ' + bad.join('; ') : 'SMOKE-OK');
  return { name, bad };
}

const results = [];
for (const [name, setting, from, to] of [['section-fits', 'handoffSectionChars', '8000', '1000']]) results.push(await readChecked(name, setting, from, to));
await new Promise((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); });
const failed = results.filter((r) => r.bad.length);
console.log(failed.length ? `SMOKE-FAILED: ${failed.map((r) => r.name).join(', ')}` : 'SMOKE-OK: the reading');
process.exit(failed.length ? 1 : 0);
