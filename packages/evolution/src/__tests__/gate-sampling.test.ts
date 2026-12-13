/**
 * The two arms of the evolution gate, measured like for like (2026-12-13).
 *
 * An audit of the production log found the gate sampling its two arms
 * differently: the baseline ran every case once, a candidate had to pass every
 * case twice, and any case that passed for the baseline and failed for the
 * candidate was a "regression". For a case that passes with probability p the
 * baseline scored p and the candidate p², so a candidate identical to the
 * baseline looked worse by construction - in 90 real gate runs a candidate
 * that changed nothing would have been rejected with probability 98.4%, and
 * 105 real candidates were all rejected. These tests drive one cycle with a
 * scripted case runner; each one fails on the old sampling.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runEvolution, type ProposalOutcome } from '../evolve.ts';
import type { BenchCase } from '../bench.ts';

const PASS = 'hdc hvigorw ohpm HMH-OK OK1 OK2 OK'; // passes every case of the seeded set and of t1 / t2
/** A passing output of about `tokens` estimated tokens. */
const wordy = (tokens: number) => PASS.padEnd(tokens * 4, 'x');
const neverProvider = { name: 'unused', baseUrl: 'http://x', model: 'm', apiKey: 'k' } as never;
const noopLog = () => {};
const SKILL = { name: 'even-keel', description: 'd', skill_md: '# even\nreferences not rules' };
const TRAIN = ['toolchain-report', 'reply-determinism', 't1', 't2'];

async function seed(home: string): Promise<void> {
  await mkdir(join(home, 'bench', 'cases'), { recursive: true });
  await writeFile(join(home, 'bench', 'cases', 't1.task'), 'say OK1\nexpect: OK1\n', 'utf8');
  await writeFile(join(home, 'bench', 'cases', 't2.task'), 'say OK2\nexpect: OK2\n', 'utf8');
  await mkdir(join(home, 'insights'), { recursive: true });
  await writeFile(join(home, 'insights', 'insights.jsonl'), '', 'utf8');
}

/** Five earlier cycles whose baselines sat near 90%. */
async function seedSteadyHistory(home: string): Promise<void> {
  await mkdir(join(home, 'evolution'), { recursive: true });
  await writeFile(join(home, 'evolution', 'log.jsonl'), [0.9, 0.89, 0.92, 0.91, 0.88].map((passRate, i) => JSON.stringify({ time: `t${i}`, baseline: { passRate, cases: 4, threw: 0 }, outcomes: [] })).join('\n') + '\n', 'utf8');
}

const outcomesOf = (report: unknown) => (report as { outcomes: ProposalOutcome[] }).outcomes;

async function withHome(fn: (home: string) => Promise<void>): Promise<void> {
  const home = await mkdtemp(join(tmpdir(), 'hmh-sampling-'));
  try { await seed(home); await fn(home); } finally { await rm(home, { recursive: true, force: true }); }
}

test('every case runs twice for the baseline as well as for the candidate', async () => withHome(async (home) => {
  const calls = new Map<string, number>();
  const report = await runEvolution({
    home, provider: neverProvider, presetProposals: [SKILL], log: noopLog,
    runCase: async (c: BenchCase) => { calls.set(c.name, (calls.get(c.name) ?? 0) + 1); return PASS; },
  });
  assert.deepEqual(report.baseline, { passRate: 1, cases: 4, threw: 0 }, 'the baseline run is recorded with the cycle');
  assert.equal(outcomesOf(report)[0]?.action, 'promoted');
  for (const name of [...TRAIN, 'toolchain-ohpm-status']) {
    assert.equal(calls.get(name), 4, `${name}: twice for the baseline, twice for the candidate`);
  }
}));

test('a case that passes at random no longer counts against the candidate', async () => withHome(async (home) => {
  const seen = new Map<string, number>();
  const report = await runEvolution({
    home, provider: neverProvider, presetProposals: [SKILL], log: noopLog,
    // t1 alternates: pass, fail, pass, fail. Baseline: pass then fail -> failed.
    // Candidate: pass then fail -> failed. Both arms failed it: not a regression.
    runCase: async (c: BenchCase) => {
      const n = (seen.get(c.name) ?? 0) + 1;
      seen.set(c.name, n);
      return c.name === 't1' && n % 2 === 0 ? 'nope' : PASS;
    },
  });
  const o = outcomesOf(report)[0];
  assert.equal(o?.action, 'promoted', 'the old sampling passed t1 for the baseline (one run) and failed it for the candidate: a "regression". ' + o?.reason);
  assert.match(o?.baseline?.cases ?? '', /t1:FAIL/);
  assert.match(o?.candidate?.cases ?? '', /t1:FAIL/);
}));

test('cost is compared like for like: the larger of two baseline runs against the larger of two candidate runs', async () => withHome(async (home) => {
  const baselineRuns = new Map<string, number>();
  const report = await runEvolution({
    home, provider: neverProvider, presetProposals: [SKILL], log: noopLog,
    // t2: the baseline runs short (200) then long (4000); the candidate runs 1000 twice
    runCase: async (c: BenchCase, injection: string) => {
      if (c.name !== 't2') return PASS;
      if (injection.includes('Draft skill under evaluation')) return wordy(1000);
      const n = (baselineRuns.get(c.name) ?? 0) + 1;
      baselineRuns.set(c.name, n);
      return wordy(n === 1 ? 200 : 4000);
    },
  });
  const o = outcomesOf(report)[0];
  assert.equal(baselineRuns.get('t2'), 2, 'the baseline ran t2 twice');
  assert.equal(o?.action, 'promoted', 'against the single short baseline run the candidate looked like it was rambling. ' + o?.reason);
}));

test('a baseline that collapsed against earlier cycles judges nothing', async () => withHome(async (home) => {
  await seedSteadyHistory(home);
  let candidateRuns = 0;
  const report = await runEvolution({
    home, provider: neverProvider, presetProposals: [SKILL], log: noopLog,
    runCase: async (c: BenchCase, injection: string) => {
      if (injection.includes('Draft skill under evaluation')) candidateRuns++;
      return c.name === 't1' ? PASS : 'nope';
    },
  });
  assert.match(report.baselineOutage ?? '', /baseline pass rate 25% is far below the 5 earlier baselines/);
  assert.equal(report.proposals.length, 0, 'nothing is proposed');
  assert.equal(report.outcomes.length, 0, 'no candidate is judged');
  assert.equal(candidateRuns, 0, 'no bench budget is spent on a broken baseline');
  const lastRow = (await readFile(join(home, 'evolution', 'log.jsonl'), 'utf8')).trim().split('\n').at(-1) ?? '';
  const logged = JSON.parse(lastRow) as { baselineOutage?: string; baseline?: { passRate: number } };
  assert.equal(logged.baselineOutage, report.baselineOutage, 'the cycle says in the log why it judged nothing');
  assert.equal(logged.baseline?.passRate, 0.25, 'and records its own baseline for later cycles to compare with');
}));

test('control: the same weak baseline with no history to compare with is still judged against (the quality floor decides)', async () => withHome(async (home) => {
  const report = await runEvolution({
    home, provider: neverProvider, presetProposals: [SKILL], log: noopLog,
    runCase: async (c: BenchCase) => (c.name === 't1' ? PASS : 'nope'),
  });
  assert.equal(report.baselineOutage, undefined);
  assert.equal(report.outcomes.length, 1);
  assert.match(report.outcomes[0].reason, /below quality floor/);
}));

test('a baseline whose runner threw mid-run judges nothing, whatever its rate', async () => withHome(async (home) => {
  const report = await runEvolution({
    home, provider: neverProvider, presetProposals: [SKILL], log: noopLog,
    runCase: async (c: BenchCase) => {
      if (c.name !== 't1') throw new Error('provider: failed after 6 attempts (HTTP 429)');
      return PASS;
    },
  });
  assert.deepEqual(report.baseline, { passRate: 0.25, cases: 4, threw: 3 });
  assert.match(report.baselineOutage ?? '', /3 of 4 cases threw/);
  assert.equal(report.outcomes.length, 0);
}));

test('a candidate whose own run broke is "not judged", not "regression": it is not entered in the archive as a rejection', async () => withHome(async (home) => {
  const report = await runEvolution({
    home, provider: neverProvider, presetProposals: [SKILL], log: noopLog,
    runCase: async (c: BenchCase, injection: string) => {
      if (injection.includes('Draft skill under evaluation') && c.name !== 't1') throw new Error('provider: failed after 6 attempts (HTTP 429)');
      return PASS;
    },
  });
  const o = report.outcomes[0];
  assert.equal(o?.action, 'error');
  assert.match(o?.reason ?? '', /candidate bench not a measurement: 3 of 4 cases threw while it ran - not judged/);
  assert.equal(await readFile(join(home, 'skills', 'drafts', 'even-keel.md'), 'utf8').catch(() => ''), '', 'the draft is removed so the skill can be proposed again');
  const archive = await readFile(join(home, 'evolution', 'pareto', 'entries.jsonl'), 'utf8').catch(() => '');
  assert.ok(!archive.includes('bench regression'), 'the archive must not remember an outage as a bad skill: ' + archive);
}));

test('a case that fails its first run has failed that arm: the arm does not spend a second run on it', async () => withHome(async (home) => {
  const calls = new Map<string, number>();
  const report = await runEvolution({
    home, provider: neverProvider, presetProposals: [SKILL], log: noopLog,
    // t1 fails its very first run; every run after that passes
    runCase: async (c: BenchCase) => {
      const n = (calls.get(c.name) ?? 0) + 1;
      calls.set(c.name, n);
      return c.name === 't1' && n === 1 ? 'nope' : PASS;
    },
  });
  const o = outcomesOf(report)[0];
  assert.match(o?.baseline?.cases ?? '', /t1:FAIL/);
  assert.match(o?.candidate?.cases ?? '', /t1:pass/, 'for the candidate t1 passed twice');
  assert.equal(calls.get('t1'), 3, 'the baseline stopped after its one failed run; the candidate ran it twice');
}));

/** The seeded holdout case. */
const HOLDOUT = 'toolchain-ohpm-status';
/** The slots a copy of the skill sits in. */
async function slotsOf(home: string, name: string): Promise<string[]> {
  const found: string[] = [];
  for (const slot of ['canary', 'active']) if (await stat(join(home, 'skills', slot, name)).then(() => true, () => false)) found.push(slot);
  return found;
}

test('a first promotion that fails the holdout leaves the canary slot: the gate\'s "no" reaches the sessions', async () => withHome(async (home) => {
  const report = await runEvolution({
    home, provider: neverProvider, presetProposals: [SKILL], log: noopLog,
    runCase: async (c: BenchCase, injection: string) => (injection.includes('Draft skill under evaluation') && c.name === HOLDOUT ? 'nope' : PASS),
  });
  const o = outcomesOf(report)[0];
  assert.equal(o?.action, 'rejected');
  assert.match(o?.reason ?? '', /holdout regression after promotion/);
  // Until 2026-12-13 the rollback looked in skills/active only, and a first promotion stayed
  // in canary: one real candidate sat in the slot for two days after it was "rolled back".
  assert.deepEqual(await slotsOf(home, SKILL.name), [], 'in no slot');
  const kept = (await readdir(join(home, 'skills', 'archive'))).filter((n) => n.startsWith('rejected-') && n.endsWith(`_${SKILL.name}`));
  assert.equal(kept.length, 1, 'kept in the archive as a rejected snapshot, not deleted');
}));

test('a candidate whose holdout run broke is taken back the same way, and is not judged', async () => withHome(async (home) => {
  const report = await runEvolution({
    home, provider: neverProvider, presetProposals: [SKILL], log: noopLog,
    runCase: async (c: BenchCase, injection: string) => {
      // the train gate passes; the holdout verification cannot run
      if (injection.includes('Draft skill under evaluation') && c.name === HOLDOUT) throw new Error('provider: failed after 6 attempts (HTTP 429)');
      return PASS;
    },
  });
  const o = report.outcomes[0];
  assert.equal(o?.action, 'error');
  assert.match(o?.reason ?? '', /holdout bench not a measurement: 1 of 1 cases threw while it ran - promotion rolled back, not judged/);
  assert.deepEqual(await slotsOf(home, SKILL.name), [], 'the promotion that had just been made is taken back');
  await assert.rejects(stat(join(home, 'skills', 'draft', SKILL.name)), 'and no draft is left behind');
  const archive = await readFile(join(home, 'evolution', 'pareto', 'entries.jsonl'), 'utf8').catch(() => '');
  assert.ok(!archive.includes('bench regression'), 'a broken verification is not remembered as a bad skill: ' + archive);
}));

test('code evolution is not attempted while the baseline is not a measurement', async () => withHome(async (home) => {
  await seedSteadyHistory(home);
  const said: string[] = [];
  await runEvolution({
    home, provider: neverProvider, presetProposals: [SKILL], log: (line: string) => { said.push(String(line)); },
    runCase: async (c: BenchCase) => (c.name === 't1' ? PASS : 'nope'),
  });
  const aboutIt = said.filter((l) => l.includes('code-evolution'));
  assert.deepEqual(aboutIt, ['  code-evolution skipped: the baseline is not a measurement this cycle']);
}));
