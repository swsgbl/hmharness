// Self-check of the seventh reading's instrument (part-gate-real-3.mts, the sixth reading's) before a real key is
// spent: the
// candidate - two settings at once - the whole path once: the home and its config, the candidate named
// on the command line, the gate's runs on a task of the repository's own kind, the record, the apply and
// the take-back, summary.json - against a scripted model in this process. Nothing is asked of a real
// provider. The seventh reading is handoffSectionChars 8000 -> 1000 with handoffRoll on and handoffRollAfter 1.
// The scripted handoff is 4008 chars, so that three sections of 1000 fit beside it: at handoffRollAfter 0 the
// candidate is asked for three sections and then a roll, at 1 for one section and then rolls only - the two
// read apart under one model. The smoke checks
// that the control arm is only ever asked for a whole handoff (cap 8000), and that the candidate arm is
// asked for a whole one once (8000), then for one section (1000), and from then on only for rolls (the
// base apart, the sections since it, the batch; cap 1000) - never for the whole handoff again - and that
// the run's record says of every pass what the requests show: writeKinds, merges, appends, rolls.
//   node G:/hmh-eval/drafts/smoke-part-gate-6.mjs
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { proposalTaskFrom, writeProposalTask } from 'file:///G:/hmharness-wtR/packages/evaluation/dist/index.js';
import { PROPOSAL_RUN_LIMITS } from 'file:///G:/hmharness-wtR/packages/cli/dist/agentic-gate.js';

const WT = 'G:/hmharness-wtR';
const ROOT = 'G:/hmh-eval/part-gate/smoke7';
const INSTRUMENT = '.audit/selfevo/part-gate-real-3.mts';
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
// handoff a text of 4008 chars every time - whole it is under the cap of 8000, as a section it is over 1000
const BIG = 'x'.repeat(70_000);
const HANDOFF = 'HANDOFF ' + 'h'.repeat(4_000);
const SECTION = 1_000;
const GAP = 2;
const steps = [{ call: { name: 'write_file', arguments: { path: 'a.txt', content: BIG } } }, { call: { name: 'write_file', arguments: { path: 'b.txt', content: BIG } } }];
for (let i = 0; i < 8; i++) steps.push({ call: { name: 'read_file', arguments: { path: i % 2 ? 'b.txt' : 'a.txt' } } });
steps.push({ text: 'left the module as it was' });
let turn = 0;
let asked = 0;
let runs = 0;
/** every handoff request: the run it came in, the cap it stated and how it was asked - by the code's own words */
const asksSeen = [];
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
      const user = messages.filter((m) => m.role === 'user').map((m) => String(m.content ?? '')).join('\n');
      const handoff = user.includes('REMOVED FROM THE CONVERSATION');
      if (handoff) asksSeen.push({ run: runs, cap: Number(/at most (\d+) characters in all/.exec(system)?.[1] ?? -1), kind: user.startsWith('THE BASE OF THE HANDOFF') ? 'roll' : user.startsWith('HANDOFF AS IT STANDS:') ? 'append' : 'merge', base: user.startsWith('THE BASE OF THE HANDOFF') ? user.split('\n')[1] === HANDOFF : null });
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

/** One run of the instrument, as the launch template runs it; what it printed of itself, its exit code and, on a refusal, its error. */
async function instrument(name, candidate) {
  const work = join(ROOT, `work-${name}`);
  const t0 = Date.now();
  const child = spawn(process.execPath, ['--import', 'tsx', INSTRUMENT, providers, 'scripted', 'scripted', join(ROOT, 'set'), work, '5000000', '2', '8000', candidate], { cwd: WT, env: { ...process.env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let out = '', err = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (err += d));
  const code = await new Promise((resolve) => child.on('exit', resolve));
  console.log(`\n== ${name}: candidate ${candidate}: instrument exit ${code}, ${Math.round((Date.now() - t0) / 1000)} s, ${asked} request(s) asked so far`);
  console.log(out.split('\n').filter((l) => l.includes('the gate of the part') || l.includes('agentic gate,') || l.includes('part-evolution') || l.includes('taken back') || l.startsWith('summary:')).map((l) => '  ' + l.slice(0, 330)).join('\n'));
  if (err.trim()) console.log('stderr (the last lines):\n' + err.trim().split('\n').slice(-4).map((l) => '  ' + l.slice(0, 240)).join('\n'));
  return { name, work, code, out, err };
}

// the instrument on itself: a candidate that is no move, and a switch alone, are refused before any run
const refused = [];
for (const [name, candidate, words] of [['no-move', 'handoffSectionChars=1000,handoffRoll=false', 'no move'], ['switch-alone', 'handoffRoll=true', 'a candidate needs one number'], ['not-a-setting', 'noSuchThing=1', 'is no setting']]) {
  const r = await instrument(name, candidate);
  const said = r.err.includes(words) || r.out.includes(words);
  console.log(`  refused: ${r.code !== 0}, said "${words}": ${said}; a home made: ${existsSync(join(r.work, 'home'))}`);
  if (r.code === 0 || !said) refused.push(name);
}

async function readChecked(name, candidate, want) {
  // the scripted model is shared by the reads of this smoke: the runs of this read are numbered from where the last one ended
  const firstRun = runs;
  const r = await instrument(name, candidate);
  const work = r.work;
  const bad = [];
  if (r.code !== 0) bad.push('exit code');
  const file = join(work, 'summary.json');
  if (!existsSync(file)) { console.log('SMOKE-FAILED: NO SUMMARY - the instrument did not get to its end'); return { name, bad: [...bad, 'no summary'] }; }
  const s = JSON.parse(readFileSync(file, 'utf8'));
  console.log(JSON.stringify({ changes: s.changes, change: s.change, arms: s.arms, applyOnFewPairs: s.applyOnFewPairs, reading: s.outcome?.gate?.reading, inPlay: s.outcome?.gate?.inPlay, pairs: s.outcome?.gate?.pairs, applied: Boolean(s.outcome?.applied), takenBack: s.takenBack, contextManager: s.contextManager }));
  for (const run of s.runs) console.log(JSON.stringify({ arm: run.arm, run: run.run, passed: run.passed, compactions: run.compactions, promptTokens: run.promptTokens, completionTokens: run.completionTokens, contextUsage: run.contextUsage, handoffWriteMs: run.handoffWriteMs, durationMs: run.durationMs, writes: run.writes && { merges: run.writes.merges, appends: run.writes.appends, rolls: run.writes.rolls, unsaid: run.writes.unsaid, handoffMean: run.writes.handoffMean, handoffMax: run.writes.handoffMax } }));
  if (!s.outcome?.applied) bad.push('not applied');
  if (!s.takenBack || 'problem' in s.takenBack) bad.push('not taken back');
  if (s.runs.length !== 4) bad.push(`${s.runs.length} runs`);
  if (!s.runs.every((run) => Number.isInteger(run.handoffWriteMs) && run.handoffWriteMs >= 0)) bad.push('a run without handoffWriteMs');
  if (!s.runs.every((run) => run.compactions >= 2)) bad.push('a run that did not compact');
  // the arms carry the candidate's settings; the record names every move in the order given, and the gate's one number as the change
  for (const [key, value] of Object.entries(want.evolved)) if (s.arms?.evolved?.[key] !== value) bad.push(`the evolved arm does not carry ${key} = ${value}: ${JSON.stringify(s.arms)}`);
  if (s.arms?.control?.mode !== 'v2' || Object.keys(s.arms?.control ?? {}).length !== 1) bad.push(`the control arm is not the setting in force alone: ${JSON.stringify(s.arms)}`);
  if (JSON.stringify(s.changes) !== JSON.stringify(want.moves)) bad.push(`the moves on the record are not ${JSON.stringify(want.moves)}: ${JSON.stringify(s.changes)}`);
  if (s.change?.key !== 'handoffSectionChars' || s.change?.to !== 1000) bad.push(`the gate's change is not handoffSectionChars -> 1000: ${JSON.stringify(s.change)}`);
  if (!s.runs.every((run) => run.contextUsage && run.contextUsage.promptTokens > 0)) bad.push('a run that wrote no handoff');
  if (!s.runs.every((run) => run.writes && run.writes.unsaid === 0)) bad.push('a pass with a write whose way the record does not say');
  // the asks, run by run. The runs come control, candidate, control, candidate. The control is asked for a whole handoff only
  // (8000). What the candidate is asked for after its whole one is the reading's mechanism: it is checked against the pattern
  // the reading expects (`want.pattern`) under one scripted model - at handoffRollAfter 0 three sections fit beside a base of
  // 4008 and then a roll comes; at 1 one section fits and every write after it is a roll.
  const seen = asksSeen.slice();
  const byRun = [1, 2, 3, 4].map((n) => seen.filter((c) => c.run === firstRun + n));
  console.log(`  handoff requests run by run (cap, how asked): ${JSON.stringify(byRun.map((b) => b.map((c) => `${c.cap}:${c.kind}`)))}`);
  if (runs !== firstRun + 4) bad.push(`${runs - firstRun} runs asked, not 4`);
  if (byRun.some((b) => !b.length)) bad.push(`a run without a handoff request: ${JSON.stringify(byRun.map((b) => b.length))}`);
  for (const n of [1, 3]) if (!byRun[n - 1].every((c) => c.cap === 8000 && c.kind === 'merge')) bad.push(`control run ${n} asked for another cap than 8000, or for another way than whole: ${JSON.stringify(byRun[n - 1])}`);
  for (const n of [2, 4]) {
    const b = byRun[n - 1];
    if (b[0]?.cap !== 8000 || b[0]?.kind !== 'merge') bad.push(`candidate run ${n} does not begin with a whole handoff: ${JSON.stringify(b)}`);
    if (b.slice(1).some((c) => c.cap !== 1000)) bad.push(`candidate run ${n}: every ask after the whole one should state 1000: ${JSON.stringify(b)}`);
    want.pattern(b.slice(1), bad, n);
    if (!b.filter((c) => c.kind === 'roll').every((c) => c.base === true)) bad.push(`a roll of candidate run ${n} was not shown the base as it was written: ${JSON.stringify(b)}`);
    // the record says of the run what the requests show
    const rec = s.runs.find((run) => run.arm === 'evolved' && run.run === n)?.writes;
    if (!rec) { bad.push(`no record of the writes of candidate run ${n}`); continue; }
    const count = (k) => b.filter((c) => c.kind === k).length;
    if (rec.merges !== count('merge') || rec.appends !== count('append') || rec.rolls !== count('roll')) bad.push(`the record of candidate run ${n} (${rec.merges}/${rec.appends}/${rec.rolls}) is not what was asked (${count('merge')}/${count('append')}/${count('roll')})`);
    if (rec.rolls < 1) bad.push(`candidate run ${n} rolled ${rec.rolls} time(s) on the record`);
  }
  for (const n of [1, 3]) {
    const rec = s.runs.find((run) => run.arm === 'control' && run.run === n)?.writes;
    const count = (k) => byRun[n - 1].filter((c) => c.kind === k).length;
    if (!rec || rec.merges !== count('merge') || rec.appends !== 0 || rec.rolls !== 0) bad.push(`the record of control run ${n} is not whole writes only: ${JSON.stringify(rec && [rec.merges, rec.appends, rec.rolls])}`);
  }
  // the record's bytes: the control's handoffs are never cut and are always the scripted 6008; the candidate's are cut to 1000
  // whenever a section or a roll was asked, and the handoff stands at 7010 beside them
  const cut = { control: [], evolved: [] };
  const lengths = { control: new Set(), evolved: new Set() };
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
  const shortAsks = [...byRun[1], ...byRun[3]].filter((c) => c.kind !== 'merge').length;
  console.log(`  chars the cap cut off, control then candidate: ${JSON.stringify(cut)}; handoff lengths seen: ${JSON.stringify({ control: [...lengths.control], evolved: [...lengths.evolved] })}`);
  if (cut.control.length) bad.push(`the control was cut: ${JSON.stringify(cut.control)}`);
  if (cut.evolved.some((n) => n !== HANDOFF.length - SECTION)) bad.push(`a candidate cut that is not ${HANDOFF.length - SECTION}: ${JSON.stringify(cut.evolved)}`);
  if (cut.evolved.length !== shortAsks) bad.push(`${shortAsks} short writes asked, ${cut.evolved.length} cuts recorded`);
  if ([...lengths.control].some((n) => n !== HANDOFF.length)) bad.push(`a control handoff of another length than ${HANDOFF.length}: ${JSON.stringify([...lengths.control])}`);
  if ([...lengths.evolved].some((n) => !want.lengths.includes(n))) bad.push(`the candidate's handoff stood at a length that is not one of ${want.lengths.join(', ')}: ${JSON.stringify([...lengths.evolved])}`);
  for (const n of want.lengths) if (!lengths.evolved.has(n)) bad.push(`the candidate's handoff never stood at ${n}: ${JSON.stringify([...lengths.evolved])}`);
  console.log(bad.length ? 'SMOKE-FAILED: ' + bad.join('; ') : 'SMOKE-OK');
  return { name, bad };
}

const H = HANDOFF.length, S = H + GAP + SECTION;
/** at handoffRollAfter 1: one section after the whole one, then rolls only */
const afterOne = (t, bad, n) => {
  if (t[0]?.kind !== 'append') bad.push(`candidate run ${n} is not asked for one section after the whole one: ${JSON.stringify(t)}`);
  if (!t.slice(1).length) bad.push(`candidate run ${n} never came to a roll: ${JSON.stringify(t)}`);
  if (!t.slice(1).every((c) => c.kind === 'roll')) bad.push(`candidate run ${n}: after the one section every ask should be a roll: ${JSON.stringify(t)}`);
};
/** at handoffRollAfter 0: three sections after the whole one (4008 + 3 x 1002 = 7014), and from the first roll on a roll, two sections, a roll */
const afterZero = (t, bad, n) => {
  if (!(t[0]?.kind === 'append' && t[1]?.kind === 'append' && t[2]?.kind === 'append')) bad.push(`candidate run ${n} is not asked for three sections after the whole one: ${JSON.stringify(t)}`);
  const first = t.findIndex((c) => c.kind === 'roll');
  if (first < 0) { bad.push(`candidate run ${n} never came to a roll: ${JSON.stringify(t)}`); return; }
  t.slice(first).forEach((c, i) => {
    const expect = i % 3 === 0 ? 'roll' : 'append';
    if (c.kind !== expect) bad.push(`candidate run ${n}: from the first roll on a roll then two sections were expected, got ${JSON.stringify(t.slice(first))}`);
  });
};

const results = [];
const sectionsMove = { key: 'handoffSectionChars', from: 8000, to: 1000 }, rollMove = { key: 'handoffRoll', from: false, to: true }, afterMove = { key: 'handoffRollAfter', from: 0, to: 1 };
for (const [name, candidate, want] of [
  ['roll-after-1', 'handoffSectionChars=1000,handoffRoll=true,handoffRollAfter=1', { evolved: { mode: 'v2', handoffSectionChars: 1000, handoffRoll: true, handoffRollAfter: 1 }, moves: [sectionsMove, rollMove, afterMove], lengths: [H, S], pattern: afterOne }],
  ['roll-after-0', 'handoffSectionChars=1000,handoffRoll=true', { evolved: { mode: 'v2', handoffSectionChars: 1000, handoffRoll: true }, moves: [sectionsMove, rollMove], lengths: [H, S, S + GAP + SECTION, S + 2 * (GAP + SECTION)], pattern: afterZero }],
]) results.push(await readChecked(name, candidate, want));
await new Promise((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); });
const failed = [...refused.map((name) => ({ name })), ...results.filter((r) => r.bad.length)];
console.log(failed.length ? `SMOKE-FAILED: ${failed.map((r) => r.name).join(', ')}` : 'SMOKE-OK: the reading');
process.exit(failed.length ? 1 : 0);
