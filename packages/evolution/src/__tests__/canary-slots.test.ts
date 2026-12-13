/**
 * Canary slots (stage 3.2 of the self-evolution plan, second half, 2026-12-14).
 *
 * Two rules about the place a skill goes after it passes the bench:
 * - A proposal that names no failure mode a skill may be judged by is held
 *   before any bench budget is spent. Until today it was benched, promoted to
 *   canary, and judged there by whether an answer came at all - and nothing
 *   could tell when it should leave.
 * - One canary a failure mode. Canaries are injected into a session as one
 *   block, so two skills named for the same mode share one exposed group and
 *   one control: the impact loop could not tell their effects apart. The slot
 *   is looked at before a candidate's bench (a taken slot costs nothing) and
 *   again before its promotion (another process may have taken it meanwhile);
 *   a candidate that finds it taken is deferred and remembered.
 * Every home is a temporary directory; the model calls go to a loopback
 * stand-in.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { runEvolution, type ProposalOutcome, type SkillProposal } from '../evolve.ts';
import { recordParetoEntry } from '../impact.ts';
import { listCanary, promoteSkill, slotHolder, writeDraft, writeSkillTarget } from '../skills.ts';
import { findWorkflowClusters } from '../workflows.ts';
import type { BenchCase } from '../bench.ts';

/** The one failure mode a skill may be judged by today (session-audit.ts). */
const MODE = 'edit-target-miss';
const PASS = 'hdc hvigorw ohpm HMH-OK OK1 OK2'; // passes every case of the seeded set and of t1 / t2
const neverProvider = { name: 'unused', baseUrl: 'http://x', model: 'm', apiKey: 'k' } as never;
const TRAIN = ['toolchain-report', 'reply-determinism', 't1', 't2'];
const RUNS = 6; // benchRepeats(4): as many runs as a case ever gets in this home
const skill = (name: string, failureMode?: string): SkillProposal => ({ name, description: 'd', skill_md: `# ${name}\nreferences not rules`, ...(failureMode ? { failureMode: failureMode as SkillProposal['failureMode'] } : {}) });

async function withHome(fn: (home: string) => Promise<void>): Promise<void> {
  const home = await mkdtemp(join(tmpdir(), 'hmh-slots-'));
  try {
    await mkdir(join(home, 'bench', 'cases'), { recursive: true });
    await writeFile(join(home, 'bench', 'cases', 't1.task'), 'say OK1\nexpect: OK1\n', 'utf8');
    await writeFile(join(home, 'bench', 'cases', 't2.task'), 'say OK2\nexpect: OK2\n', 'utf8');
    await mkdir(join(home, 'insights'), { recursive: true });
    await writeFile(join(home, 'insights', 'insights.jsonl'), '', 'utf8');
    await fn(home);
  } finally { await rm(home, { recursive: true, force: true, maxRetries: 5 }); }
}

/** Put a skill in the canary slot, named for `mode` or for nothing. */
async function seat(home: string, name: string, mode?: string): Promise<void> {
  await writeDraft(home, name, `# ${name}\nreferences not rules`);
  if (mode) await writeSkillTarget(home, name, mode);
  await promoteSkill(home, name, { canary: true });
}

const outcomesOf = (report: unknown) => (report as { outcomes: ProposalOutcome[] }).outcomes;
const exists = (path: string): Promise<boolean> => readFile(path, 'utf8').then(() => true, () => false);
const archiveOf = async (home: string): Promise<Array<{ name: string; rejectedReason?: string; scores?: Record<string, unknown> }>> =>
  (await readFile(join(home, 'evolution', 'pareto', 'entries.jsonl'), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const auditOf = async (home: string): Promise<Array<{ event: string; candidateId: string }>> =>
  (await readFile(join(home, 'cognitive', 'evolution', 'audit.jsonl'), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map((l) => { const e = JSON.parse(l) as { event: string; candidateId: string }; return { event: e.event, candidateId: e.candidateId }; });

test('slotHolder: the canary named for the same mode holds the slot, unless it is the candidate itself', async () => withHome(async (home) => {
  assert.equal(await slotHolder(home, MODE, 'second'), null, 'no canary at all');
  await seat(home, 'first', MODE);
  await seat(home, 'legacy'); // names no mode: it was promoted before a proposal could name one
  await seat(home, 'other', 'unverified-edit');
  assert.equal(await slotHolder(home, MODE, 'second'), 'first');
  assert.equal(await slotHolder(home, MODE, 'first'), null, 'a canary of the candidate\'s own name is its earlier version');
  assert.equal(await slotHolder(home, 'repeat-loop', 'second'), null, 'a canary for another mode holds no slot here');
  assert.equal(await slotHolder(home, 'unverified-edit', 'second'), 'other');
}));

test('a proposal that names no failure mode is held before any bench budget is spent', async () => withHome(async (home) => {
  const said: string[] = [];
  const calls = new Map<string, number>();
  const report = await runEvolution({
    home, provider: neverProvider, presetProposals: [skill('plain-workflow')],
    log: (line: string) => { said.push(String(line)); },
    runCase: async (c: BenchCase) => { calls.set(c.name, (calls.get(c.name) ?? 0) + 1); return PASS; },
  });
  const o = outcomesOf(report);
  assert.deepEqual(o.map((x) => x.action), ['held']);
  assert.equal(o[0]?.reason, 'held, not benched: it names no failure mode a skill may be judged by - a canary that cannot be measured never leaves its slot');
  assert.equal(o[0]?.candidate, undefined, 'nothing was measured');
  for (const name of TRAIN) assert.equal(calls.get(name), RUNS, `${name}: the baseline only, nothing for the candidate`);
  assert.ok(said.includes('  held, not benched (names no failure mode)'), said.join('\n'));
  assert.equal(await exists(join(home, 'skills', 'draft', 'plain-workflow', 'SKILL.md')), false, 'no draft was written');
  assert.deepEqual(await listCanary(home), []);
  assert.deepEqual(await archiveOf(home), [], 'not a judgement of the skill: nothing is entered as a rejection');
  assert.deepEqual(await auditOf(home), [{ event: 'held', candidateId: 'plain-workflow' }], 'the audit trail says held, not error');
}));

test('a preset that names a mode no skill may be judged by is held too, and the reason says what was measured', async () => withHome(async (home) => {
  const calls = new Map<string, number>();
  const report = await runEvolution({
    home, provider: neverProvider, maxProposals: 2,
    presetProposals: [skill('check-before-handover', 'unverified-edit'), skill('gbk-reader', 'garbled-output')],
    log: () => {},
    runCase: async (c: BenchCase) => { calls.set(c.name, (calls.get(c.name) ?? 0) + 1); return PASS; },
  });
  const o = outcomesOf(report);
  assert.deepEqual(o.map((x) => [x.name, x.action]), [['check-before-handover', 'held'], ['gbk-reader', 'held']]);
  // 9 of 10, lower bound 60%, under the line
  assert.match(o[0]?.reason ?? '', /^held, not benched: it is for "unverified-edit" - .*9 of 10.*60%/);
  assert.match(o[1]?.reason ?? '', /^held, not benched: it is for "garbled-output" - the framework repairs it in code; no skill is judged by it$/);
  for (const name of TRAIN) assert.equal(calls.get(name), RUNS, `${name}: the baseline only`);
}));

test('one canary a failure mode: a passing candidate is deferred before its bench while the slot is held, and remembered', async () => withHome(async (home) => {
  await seat(home, 'first', MODE);
  const said: string[] = [];
  const calls = new Map<string, number>();
  const report = await runEvolution({
    home, provider: neverProvider, presetProposals: [skill('second', MODE)],
    log: (line: string) => { said.push(String(line)); },
    runCase: async (c: BenchCase) => { calls.set(c.name, (calls.get(c.name) ?? 0) + 1); return PASS; },
  });
  const o = outcomesOf(report);
  assert.deepEqual(o.map((x) => [x.name, x.action]), [['second', 'deferred']]);
  assert.equal(o[0]?.reason, `deferred, not benched: the canary slot for ${MODE} is held by "first" - one canary a failure mode, until the impact loop moves it`);
  for (const name of TRAIN) assert.equal(calls.get(name), RUNS, `${name}: the baseline only - the bench was not spent on a skill that cannot be promoted`);
  assert.ok(said.includes(`  deferred, not benched (the canary slot for ${MODE} is held by first)`), said.join('\n'));
  assert.deepEqual((await listCanary(home)).map((s) => s.name), ['first'], 'the occupant stays');
  assert.equal(await exists(join(home, 'skills', 'draft', 'second', 'SKILL.md')), false, 'no draft was written');
  const archive = await archiveOf(home);
  assert.equal(archive.length, 1);
  assert.match(archive[0]?.rejectedReason ?? '', /^deferred before the bench: the canary slot for edit-target-miss is held by first$/);
  assert.deepEqual(archive[0]?.scores, {}, 'remembered without scores: it was never benched');
  assert.deepEqual(await auditOf(home), [{ event: 'deferred', candidateId: 'second' }]);
}));

test('a canary of the candidate\'s own name is its earlier version, not an occupant: the new version takes the slot', async () => withHome(async (home) => {
  await seat(home, 'even-keel', MODE);
  const report = await runEvolution({ home, provider: neverProvider, presetProposals: [skill('even-keel', MODE)], log: () => {}, runCase: async () => PASS });
  const o = outcomesOf(report)[0];
  assert.equal(o?.action, 'promoted', o?.reason);
  assert.match(o?.reason ?? '', /previous version archived/);
  assert.deepEqual((await listCanary(home)).map((s) => s.name), ['even-keel'], 'one version in the slot, not two');
  assert.deepEqual(await archiveOf(home), []);
}));

test('a canary for another failure mode, or one that names none, holds no slot here; one named for a mode no skill may be judged by leaves it in the cycle', async () => withHome(async (home) => {
  await seat(home, 'other', 'unverified-edit');
  await seat(home, 'legacy');
  const report = await runEvolution({ home, provider: neverProvider, presetProposals: [skill('second', MODE)], log: () => {}, runCase: async () => PASS });
  assert.equal(outcomesOf(report)[0]?.action, 'promoted', outcomesOf(report)[0]?.reason);
  // the candidate took the free slot; the other, which nothing here can ever judge, left its own in the cycle's impact loop
  assert.deepEqual((await listCanary(home)).map((s) => s.name).sort(), ['legacy', 'second']);
  assert.equal(await exists(join(home, 'skills', 'draft', 'other', 'SKILL.md')), true, 'it went to the draft, nothing deleted');
}));

test('within one cycle the first candidate for a mode takes the slot, and the second is not benched at all', async () => withHome(async (home) => {
  const said: string[] = [];
  const calls = new Map<string, number>();
  const report = await runEvolution({
    home, provider: neverProvider, presetProposals: [skill('a-first', MODE), skill('b-second', MODE)],
    log: (line: string) => { said.push(String(line)); },
    runCase: async (c: BenchCase) => { calls.set(c.name, (calls.get(c.name) ?? 0) + 1); return PASS; },
  });
  const [first, second] = outcomesOf(report);
  assert.deepEqual([first?.action, second?.action], ['promoted', 'deferred'], `${first?.reason} | ${second?.reason}`);
  assert.equal(second?.reason, `deferred, not benched: the canary slot for ${MODE} is held by "a-first" - one canary a failure mode, until the impact loop moves it`);
  assert.equal(second?.candidate, undefined, 'it was never benched: the slot was looked at before its bench');
  for (const name of TRAIN) assert.equal(calls.get(name), RUNS * 2, `${name}: the baseline and the first candidate only`);
  assert.equal(calls.get('toolchain-ohpm-status'), RUNS * 2, 'the holdout: the baseline and the first candidate');
  assert.ok(said.includes(`  deferred, not benched (the canary slot for ${MODE} is held by a-first)`), said.join('\n'));
  const archive = await archiveOf(home);
  assert.deepEqual(archive.map((e) => [e.name, e.rejectedReason, e.scores]), [['b-second', `deferred before the bench: the canary slot for ${MODE} is held by a-first`, {}]]);
  assert.deepEqual((await listCanary(home)).map((s) => s.name), ['a-first']);
  assert.deepEqual((await auditOf(home)).map((e) => [e.candidateId, e.event]), [['a-first', 'promoted'], ['b-second', 'deferred']]);
}));

test('a slot taken while a candidate is benched (another process) defers it after the bench, with scores; its holdout is not run', async () => withHome(async (home) => {
  const said: string[] = [];
  const calls = new Map<string, number>();
  let taken = false;
  const report = await runEvolution({
    home, provider: neverProvider, presetProposals: [skill('b-second', MODE)],
    log: (line: string) => { said.push(String(line)); },
    // the slot was free when this candidate was looked at; the candidate's bench has begun when another process seats a skill for the same mode
    runCase: async (c: BenchCase, injection: string) => {
      calls.set(c.name, (calls.get(c.name) ?? 0) + 1);
      if (!taken && injection.includes('Draft skill under evaluation')) {
        taken = true;
        await seat(home, 'late-comer', MODE);
      }
      return PASS;
    },
  });
  assert.ok(taken, 'precondition: the candidate was benched');
  const o = outcomesOf(report)[0];
  assert.equal(o?.action, 'deferred', o?.reason);
  assert.equal(o?.reason, `passed the bench, but the canary slot for ${MODE} is held by "late-comer" - deferred, not promoted`);
  assert.ok(o?.baseline && o?.candidate && o.paired, 'the bench it did run is on record');
  assert.equal(o?.holdout, undefined, 'the holdout was not run for it');
  for (const name of TRAIN) assert.equal(calls.get(name), RUNS * 2, `${name}: the baseline and the candidate`);
  assert.equal(calls.get('toolchain-ohpm-status'), RUNS, 'the holdout: the baseline only');
  assert.ok(said.includes(`  deferred, not promoted (the canary slot for ${MODE} is held by late-comer)`), said.join('\n'));
  assert.equal(await exists(join(home, 'skills', 'draft', 'b-second', 'SKILL.md')), false, 'its draft is removed, so the name can be proposed again');
  const archive = await archiveOf(home);
  assert.equal(archive.length, 1);
  assert.equal(archive[0]?.rejectedReason, `deferred after the bench: the canary slot for ${MODE} is held by late-comer`);
  assert.equal(archive[0]?.scores?.train, 1, 'remembered with the score it earned');
  assert.deepEqual((await listCanary(home)).map((s) => s.name), ['late-comer'], 'the one that took the slot keeps it');
  assert.deepEqual(await auditOf(home), [{ event: 'deferred', candidateId: 'b-second' }]);
}));

/* ---------- what the loop tells the model ---------- */

/** A loopback stand-in for the model: every call is answered by `answer`. */
async function withModel<T>(answer: (system: string, user: string) => string, fn: (opts: { provider: never; asked: string[]; prompts: Array<{ system: string; user: string }> }) => Promise<T>): Promise<T> {
  const asked: string[] = [];
  const prompts: Array<{ system: string; user: string }> = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString()));
    req.on('end', () => {
      const messages = (JSON.parse(body) as { messages: Array<{ content: unknown }> }).messages;
      const system = String(messages[0]?.content ?? '');
      const user = String(messages[messages.length - 1]?.content ?? '');
      asked.push(system.slice(0, 40));
      if (system.startsWith('You are the evolution module of hmharness')) prompts.push({ system, user });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: answer(system, user) } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  try {
    const provider = { name: 'loopback', baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, model: 'm', apiKey: 'k' } as never;
    return await fn({ provider, asked, prompts });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
const record = (n: number, task: string, failureModes?: Record<string, number>): string => JSON.stringify({ time: '2026-12-14T00:00:00.000Z', session: `s${n}`, task, outcome: 'ok', turns: 1, toolUses: 1, toolsUsed: [], ...(failureModes ? { failureModes } : {}) });

test('the model is asked to name a failure mode and told that a proposal without one is held', async () => withHome(async (home) => {
  await writeFile(join(home, 'insights', 'insights.jsonl'), record(0, 'edit a file', { [MODE]: 1 }) + '\n' + record(1, 'clean') + '\n', 'utf8');
  await withModel(() => '[]', async ({ provider, prompts }) => {
    const report = await runEvolution({ home, provider, log: () => {}, runCase: async () => PASS });
    assert.equal(prompts.length, 1, 'the cycle asked for proposals once');
    const ask = prompts[0]!;
    for (const needle of [
      'one that names none is held, not benched',
      '"failureMode":"<one of the ids above>"',
      'A proposal without a failureMode is held, not benched.',
      'When signals.trajectory.withTrajectory is 0, no record carries it yet and there is nothing a proposal could be judged by: respond with an empty array ([]).',
    ]) {
      assert.ok(ask.system.includes(needle), `the prompt should say "${needle}"`);
    }
    for (const gone of ['or leave it out', 'propose without a failureMode']) assert.ok(!ask.system.includes(gone), `the prompt no longer says "${gone}"`);
    assert.deepEqual(outcomesOf(report), []);
  });
}));

test('a repeated task archetype does not get the workflow meta-call: nothing it induces could be benched', async () => withHome(async (home) => {
  // the same archetype four times (the first six words are what it is keyed by): the reuse signal AWM was run on
  await writeFile(join(home, 'insights', 'insights.jsonl'), [0, 1, 2, 3].map((n) => record(n, `fix build error in the login module number ${n}`)).join('\n') + '\n', 'utf8');
  assert.equal((await findWorkflowClusters(home, 3, 120)).length, 1, 'precondition: an archetype repeated enough to have triggered the call');
  const said: string[] = [];
  await withModel(() => '[]', async ({ provider, asked }) => {
    await runEvolution({ home, provider, log: (line: string) => { said.push(String(line)); }, runCase: async () => PASS });
    assert.ok(asked.some((s) => s.startsWith('You are the evolution module')), 'the cycle asked the model for proposals');
    assert.ok(!asked.some((s) => s.startsWith('You induce reusable workflow templates')), 'the model was not asked to induce a workflow: ' + JSON.stringify(asked));
  });
  assert.ok(said.includes('  awm skipped: a workflow proposal names no failure mode, so none could be benched'), said.join('\n'));
}));

test('to the model, a deferred candidate in the archive is a candidate not judged, not a rejected one to be mended', async () => withHome(async (home) => {
  const entry = { name: 'waited', parentInsights: [], metaModel: 'm', at: '2026-12-14T00:00:00.000Z', skillMd: '# waited\nreferences not rules' };
  await recordParetoEntry(home, { ...entry, rejectedReason: `deferred before the bench: the canary slot for ${MODE} is held by first`, scores: {} });
  await withModel(() => '[]', async ({ provider, prompts }) => {
    await runEvolution({ home, provider, log: () => {}, runCase: async () => PASS });
    const ask = prompts[0]!;
    assert.ok(ask.user.includes('Past candidate not judged (sampled from the archive - the canary slot for its failure mode was taken; nothing in it was shown wrong, so it may be proposed again as it is)'), ask.user.slice(-700));
    assert.ok(ask.user.includes('not judged because: deferred before the bench: the canary slot for edit-target-miss is held by first'));
    assert.ok(!ask.user.includes('Past rejected candidate'), 'it was not rejected');
    assert.ok(ask.user.includes('# waited'), 'its content still travels, to be proposed again');
  });
  // control: a rejected candidate is still described as one to learn from (it is sampled at random: wait for a round that picked it as the ancestor)
  await recordParetoEntry(home, { ...entry, name: 'lost', skillMd: '# lost', rejectedReason: 'bench regression (6 pairs worse against 0 better, one-sided p = 0.016 over 24 pairs)', scores: { train: 0.5 } });
  const head = 'Past rejected candidate (sampled from the archive - learn from why it failed, propose a VARIATION that fixes it):\nname: lost';
  await withModel(() => '[]', async ({ provider, prompts }) => {
    for (let round = 0; round < 12 && !prompts.some((p) => p.user.includes(head)); round++) {
      await runEvolution({ home, provider, log: () => {}, runCase: async () => PASS });
    }
    const ask = prompts.find((p) => p.user.includes(head));
    assert.ok(ask, 'the rejected one was sampled as the ancestor in some round');
    assert.ok(ask.user.includes('rejected because: bench regression ('));
  });
}));

test('the audit trail still tells a rollback apart from a rejection, and a rejection stays one', async () => withHome(async (home) => {
  const rolled = await runEvolution({
    home, provider: neverProvider, presetProposals: [skill('even-keel', MODE)],
    log: () => {}, runCase: async (c: BenchCase, injection: string) => (injection.includes('Draft skill under evaluation') && c.holdout ? 'nope' : PASS),
  });
  assert.equal(outcomesOf(rolled)[0]?.action, 'rejected', 'precondition: rolled back on the holdout');
  assert.deepEqual(await auditOf(home), [{ event: 'rolled-back', candidateId: 'even-keel' }]);
  const refused = await runEvolution({
    home, provider: neverProvider, presetProposals: [skill('half-good', MODE)],
    log: () => {}, runCase: async (c: BenchCase) => (c.name === 't1' || c.name === 't2' ? 'nope' : PASS),
  });
  assert.match(refused.outcomes[0]?.reason ?? '', /below quality floor/);
  assert.deepEqual((await auditOf(home)).at(-1), { event: 'rejected', candidateId: 'half-good' });
}));
