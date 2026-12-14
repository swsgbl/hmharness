/**
 * A proposal's own task inside the evolution loop (evolve.ts): where the gate
 * stands - after the draft is written, before any bench budget is spent on the
 * candidate - what a "worse" reading does, and what every other reading
 * leaves alone. The executor stands in for the driver; every home is a
 * temporary directory.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { proposalsFrom, runEvolution, type EvolveReport, type ProposalOutcome, type SkillProposal } from '../evolve.ts';
import { GATE_NOT_SET, GATE_NO_RUNNER, type AgenticExecutor, type AgenticGateVerdict, type AgenticRunOutcome } from '../agentic-gate.ts';
import { listCanary } from '../skills.ts';
import type { BenchCase } from '../bench.ts';

/** The one failure mode a skill may be judged by today (session-audit.ts). */
const MODE = 'edit-target-miss';
const PASS = 'hdc hvigorw ohpm HMH-OK OK1 OK2'; // passes every case of the seeded set and of t1 / t2
const neverProvider = { name: 'unused', baseUrl: 'http://x', model: 'm', apiKey: 'k' } as never;
const TRAIN = ['toolchain-report', 'reply-determinism', 't1', 't2'];
const RUNS = 6; // benchRepeats(4): as many runs as a case ever gets in this home
const READY = { id: 'sum-broken', dir: '/nowhere/sum-broken', expect: { truth: 1, visible: 1 } };
const TASK = { md: 'The sum keeps only the last number. Fix it.', files: { 'sum.mjs': 'x' } };
const skill = (name: string, withTask = true): SkillProposal => ({ name, description: 'd', skill_md: `# ${name}\nreferences not rules`, failureMode: MODE as SkillProposal['failureMode'], ...(withTask ? { task: TASK } : {}) });
const pass = (tokens = 100): AgenticRunOutcome => ({ passed: true, tokens, fault: null, reason: 'final' });
const fail = (tokens = 100): AgenticRunOutcome => ({ passed: false, tokens, fault: null, reason: 'final' });

async function withHome(fn: (home: string) => Promise<void>): Promise<void> {
  const home = await mkdtemp(join(tmpdir(), 'hmh-carried-'));
  try {
    await mkdir(join(home, 'bench', 'cases'), { recursive: true });
    await writeFile(join(home, 'bench', 'cases', 't1.task'), 'say OK1\nexpect: OK1\n', 'utf8');
    await writeFile(join(home, 'bench', 'cases', 't2.task'), 'say OK2\nexpect: OK2\n', 'utf8');
    await mkdir(join(home, 'insights'), { recursive: true });
    await writeFile(join(home, 'insights', 'insights.jsonl'), '', 'utf8');
    await fn(home);
  } finally { await rm(home, { recursive: true, force: true, maxRetries: 5 }); }
}

/** An executor that always finds the task ready, and answers each run from `pairs`: [control, evolved] per pair. */
function standIn(pairs: ReadonlyArray<readonly [boolean, boolean]>) {
  const calls: string[] = [];
  const prepared: unknown[] = [];
  const queue = pairs.flatMap(([control, evolved]) => [control ? pass() : fail(), evolved ? pass() : fail()]);
  const executor: AgenticExecutor = {
    prepare: async (task) => { prepared.push(task); return READY; },
    run: async ({ arm }) => {
      calls.push(arm);
      const next = queue.shift();
      assert.ok(next, `run ${calls.length} (${arm}) was not scripted`);
      return next!;
    },
  };
  return { calls, prepared, executor };
}
/** five pairs in a row, the control passing and the candidate failing (or the other way round) */
const fivePairs = (controlPasses: boolean): Array<[boolean, boolean]> => Array.from({ length: 5 }, () => [controlPasses, !controlPasses]);
const GATE = { maxTokens: 1_000_000, repeats: 5 };

const outcomeOf = (report: EvolveReport, name: string): ProposalOutcome => {
  const o = report.outcomes.find((x) => x.name === name);
  assert.ok(o, `${name} has no outcome`);
  return o!;
};
/** what the gate read of an outcome's task: a verdict, never a refusal */
const verdictOf = (o: ProposalOutcome): AgenticGateVerdict => {
  assert.ok(o.carriedTask && 'verdict' in o.carriedTask, 'the outcome carries no verdict');
  return o.carriedTask.verdict;
};
const exists = (path: string): Promise<boolean> => readFile(path, 'utf8').then(() => true, () => false);
const archiveOf = async (home: string): Promise<Array<{ name: string; rejectedReason?: string; scores?: Record<string, unknown> }>> =>
  (await readFile(join(home, 'evolution', 'pareto', 'entries.jsonl'), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const auditOf = async (home: string): Promise<Array<{ event: string; candidateId: string }>> =>
  (await readFile(join(home, 'cognitive', 'evolution', 'audit.jsonl'), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as { event: string; candidateId: string });

test('a candidate its own task calls worse is rejected before the bench: the pairs are said, the draft is gone, it is remembered and audited as a rejection', async () => withHome(async (home) => {
  const s = standIn(fivePairs(true));
  const said: string[] = [];
  const calls = new Map<string, number>();
  const report = await runEvolution({
    home, provider: neverProvider, presetProposals: [skill('sum-last-only')],
    agentic: { executor: s.executor, ...GATE },
    log: (line: string) => { said.push(String(line)); },
    runCase: async (c: BenchCase) => { calls.set(c.name, (calls.get(c.name) ?? 0) + 1); return PASS; },
  });
  const o = outcomeOf(report, 'sum-last-only');
  // five pairs, every one against the candidate: the one-sided tail of 5 of 5 is 1/32
  const WHY = '5 pairs worse against 0 better, one-sided p = 0.031 over 5 pairs';
  assert.deepEqual([o.action, o.reason], ['rejected', `agentic gate on the task it carries: ${WHY}`]);
  assert.equal(o.candidate, undefined, 'nothing was benched');
  const verdict = verdictOf(o);
  assert.deepEqual([verdict.reading, verdict.task, verdict.paired.p, verdict.tokens], ['worse', 'sum-broken', 0.03125, 1000], 'what the gate read travels with the outcome');
  assert.deepEqual(report.agentic?.map((a) => [a.name, a.refused, a.verdict?.reading]), [['sum-last-only', null, 'worse']], 'and is on the report on its own');
  assert.equal(report.agenticGate, null, 'the report says the gate was on');
  assert.equal(s.calls.length, 10, 'both arms of every pair, and no pair taken again');
  for (const name of TRAIN) assert.equal(calls.get(name), RUNS, `${name}: the baseline only, nothing for the candidate`);
  assert.ok(said.includes(`  rejected (agentic gate on the task it carries: ${WHY})`), said.join('\n'));
  assert.equal(await exists(join(home, 'skills', 'draft', 'sum-last-only', 'SKILL.md')), false, 'the draft written for the gate is removed');
  const archive = await archiveOf(home);
  assert.deepEqual(archive.map((e) => [e.name, e.rejectedReason, e.scores]), [['sum-last-only', `the task it carries judged it worse (${WHY})`, {}]], 'remembered without scores: it was never benched');
  assert.deepEqual((await auditOf(home)).map((e) => [e.candidateId, e.event]), [['sum-last-only', 'rejected']]);
}));

test('any other reading leaves the candidate to the bench as it was, with what the gate read attached', async () => withHome(async (home) => {
  const s = standIn(fivePairs(false)); // the control fails, the candidate passes: "better"
  const report = await runEvolution({ home, provider: neverProvider, presetProposals: [skill('sum-fixes')], agentic: { executor: s.executor, ...GATE }, log: () => {}, runCase: async () => PASS });
  const o = outcomeOf(report, 'sum-fixes');
  assert.equal(o.action, 'promoted', o.reason);
  assert.equal(verdictOf(o).reading, 'better');
  assert.deepEqual((await listCanary(home)).map((s) => s.name), ['sum-fixes'], 'the bench promoted the draft the gate ran on');
}));

test('a task the controls refuse is not run: the proposal goes on to the bench untouched, and the refusal travels with its outcome', async () => withHome(async (home) => {
  let asked = 0;
  const executor: AgenticExecutor = {
    prepare: async () => ({ problem: 'task.md says nothing; files is empty' }),
    run: async () => { asked++; throw new Error('a refused task is never run'); },
  };
  const said: string[] = [];
  const report = await runEvolution({
    home, provider: neverProvider, presetProposals: [skill('sum-broken')], agentic: { executor, ...GATE },
    log: (line: string) => { said.push(String(line)); }, runCase: async () => PASS,
  });
  const o = outcomeOf(report, 'sum-broken');
  assert.equal(o.action, 'promoted', o.reason);
  assert.deepEqual(o.carriedTask, { refused: 'task.md says nothing; files is empty' });
  assert.deepEqual(report.agentic, [{ name: 'sum-broken', verdict: null, refused: 'task.md says nothing; files is empty' }]);
  assert.deepEqual([asked, said.includes('  the task "sum-broken" carries is not run: task.md says nothing; files is empty')], [0, true]);
}));

test('the gate is off unless the caller brings it: a proposal that carries a task is not asked about it, and the log says so', async () => withHome(async (home) => {
  const executor: AgenticExecutor = {
    prepare: async () => { throw new Error('the gate was asked with no gate on'); },
    run: async () => { throw new Error('the gate ran with no gate on'); },
  };
  const said: string[] = [];
  const report = await runEvolution({ home, provider: neverProvider, presetProposals: [skill('sum-quiet')], log: (line: string) => { said.push(String(line)); }, runCase: async () => PASS });
  const o = outcomeOf(report, 'sum-quiet');
  assert.deepEqual([o.action, o.carriedTask, report.agentic], ['promoted', undefined, undefined]);
  assert.equal('agenticGate' in report, false, 'the caller said nothing about the gate, and the report says nothing');
  assert.ok(said.includes(`  the task "sum-quiet" carries is not judged: ${GATE_NOT_SET}`), said.join('\n'));
  // and the task is not in the log of proposals: it is not kept
  assert.deepEqual(report.proposals.map((p) => p.name), ['sum-quiet']);
  assert.equal('task' in report.proposals[0]!, false, 'the task a proposal carried is left out of the report');
}));

test('asked for and not available: the reason is said of every task that carries one, and kept on the report', async () => withHome(async (home) => {
  const executor: AgenticExecutor = { prepare: async () => { throw new Error('no runner: nothing may be asked'); }, run: async () => { throw new Error('no runner: nothing may be run'); } };
  const said: string[] = [];
  const report = await runEvolution({ home, provider: neverProvider, presetProposals: [skill('sum-unrun')], agentic: { off: GATE_NO_RUNNER }, log: (line: string) => { said.push(String(line)); }, runCase: async () => PASS });
  const o = outcomeOf(report, 'sum-unrun');
  assert.deepEqual([o.action, o.carriedTask, report.agentic, report.agenticGate], ['promoted', undefined, undefined, GATE_NO_RUNNER]);
  assert.ok(said.includes(`  the task "sum-unrun" carries is not judged: ${GATE_NO_RUNNER}`), said.join('\n'));
  // on: the report says so with null
  const s = standIn(fivePairs(false));
  const on = await runEvolution({ home, provider: neverProvider, presetProposals: [skill('sum-second')], agentic: { executor: s.executor, ...GATE }, log: () => {}, runCase: async () => PASS });
  assert.equal(on.agenticGate, null);
}));

test("the gate's budget is the cycle's: what one proposal's gate spent is gone before the next one's is read", async () => withHome(async (home) => {
  // the first proposal's gate: five pairs, every one against it (10 runs of 100); the second's: 500 tokens left
  const s = standIn([...fivePairs(true), ...fivePairs(true)]);
  const report = await runEvolution({
    home, provider: neverProvider, presetProposals: [skill('sum-first'), skill('sum-second')],
    agentic: { executor: s.executor, maxTokens: 1_500, repeats: 5 }, log: () => {}, runCase: async () => PASS,
  });
  const [first, second] = [outcomeOf(report, 'sum-first'), outcomeOf(report, 'sum-second')];
  assert.equal(first.action, 'rejected', first.reason);
  const verdict = verdictOf(second);
  // the run that would start at the cap is not started: the sixth (control passed at 400, 500 reached after it)
  assert.deepEqual([second.action, verdict.reading, verdict.reason, verdict.tokens, verdict.paired.trials], ['promoted', 'not measured', 'the token budget (500) was reached before evolved run 3 of "sum-broken"', 500, 2], 'two pairs, and a reading of nothing: the candidate goes on to the bench');
  assert.equal(s.calls.length, 15, 'ten for the first gate, five for the second');
}));

test('the gate stands after the hold: a proposal that names no failure mode a skill may be judged by is held with its task, not judged by it', async () => withHome(async (home) => {
  let asked = 0;
  const executor: AgenticExecutor = { prepare: async () => { asked++; return READY; }, run: async () => { asked++; return pass(); } };
  const report = await runEvolution({
    home, provider: neverProvider, presetProposals: [{ ...skill('plain-flow'), failureMode: 'garbled-output' as SkillProposal['failureMode'] }],
    agentic: { executor, ...GATE }, log: () => {}, runCase: async () => PASS,
  });
  const o = outcomeOf(report, 'plain-flow');
  assert.deepEqual([o.action, asked, o.carriedTask], ['held', 0, undefined]);
}));

test('a task in a model\'s answer is kept as the model wrote it, for the executor to read strictly - a null included', () => {
  const one = { name: 'sum-last-only', description: 'd', skill_md: '# sum', failureMode: 'edit-target-miss' };
  const { kept } = proposalsFrom(JSON.stringify([{ ...one, task: TASK }, { ...one, name: 'sum-null', task: null }, one]));
  assert.deepEqual(kept.map((p) => p.task), [TASK, null, undefined]);
});

test('the model is asked for a task only when the gate is on, and what it writes reaches the gate as it wrote it', async () => withHome(async (home) => {
  await writeFile(join(home, 'insights', 'insights.jsonl'), JSON.stringify({ time: '2026-12-14T00:00:00.000Z', session: 's0', outcome: 'ok', turns: 1, toolUses: 0, toolsUsed: [], task: 'task 0', failureModes: { 'edit-target-miss': 1 } }) + '\n', 'utf8');
  // a model that answers the proposal call with one skill carrying a task, and everything else with nothing
  const systems: string[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString()));
    req.on('end', () => {
      const system = String((JSON.parse(body) as { messages: Array<{ content: unknown }> }).messages[0]?.content ?? '');
      const proposals = system.startsWith('You are the evolution module of hmharness');
      if (proposals) systems.push(system);
      const content = proposals ? JSON.stringify([{ name: 'sum-last-only', description: 'd', skill_md: '# sum\nadd them all', failureMode: 'edit-target-miss', task: TASK }]) : 'NONE';
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  try {
    const provider = { name: 'loopback', baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, model: 'm', apiKey: 'k' } as never;
    const off = await runEvolution({ home, provider, log: () => {}, runCase: async () => PASS });
    assert.deepEqual([systems.length, off.outcomes.map((o) => o.action)], [1, ['promoted']], 'precondition: the cycle asked the model, and the proposal went to the bench');
    const s = standIn(fivePairs(true));
    const on = await runEvolution({ home, provider, agentic: { executor: s.executor, maxTokens: 1_000_000, repeats: 5 }, log: () => {}, runCase: async () => PASS });
    assert.equal(systems.length, 2);
    const [askedOff, askedOn] = systems as [string, string];
    assert.equal(askedOff.includes('A proposal may carry the task'), false, 'gate off: the model is not asked for a task');
    assert.equal(askedOff.includes('"task": {...} (optional)'), false);
    assert.ok(askedOn.includes('A proposal may carry the task that shows the failure mode it is for') && askedOn.includes('"task": {...} (optional)'), 'gate on: asked, in the rules and in the shape of the answer');
    // the second cycle: five pairs against it on the task the model wrote - rejected before the bench
    assert.deepEqual([on.outcomes.map((o) => [o.name, o.action]), s.prepared], [[['sum-last-only', 'rejected']], [TASK]]);
    assert.equal('task' in on.proposals[0]!, false, 'and the report still keeps no task');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}));
