/**
 * The two arms of the evolution gate, measured like for like (2026-12-13),
 * and judged by a paired decision with a written-down error rate (2026-12-14).
 *
 * An audit of the production log found the gate sampling its two arms
 * differently: the baseline ran every case once, a candidate had to pass every
 * case twice, and any case that passed for the baseline and failed for the
 * candidate was a "regression". For a case that passes with probability p the
 * baseline scored p and the candidate p², so a candidate identical to the
 * baseline looked worse by construction - in 90 real gate runs a candidate
 * that changed nothing would have been rejected with probability 98.4%, and
 * 105 real candidates were all rejected. The arms were made equal; the rule
 * stayed, and still rejected everything (111 of 111 by 2026-12-14). Now every
 * run is paired with the baseline's run of the same case and an exact one-sided
 * test decides (paired.ts). These tests drive one cycle with a scripted case
 * runner; the ones about sampling fail on the old sampling, the ones about the
 * decision on the old rule. Four train cases and one holdout case make a small
 * bench: six runs a case, 24 and 6 pairs, a gate that says it is weak.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runEvolution, type ProposalOutcome, type SkillProposal } from '../evolve.ts';
import type { BenchCase } from '../bench.ts';

const PASS = 'hdc hvigorw ohpm HMH-OK OK1 OK2'; // passes every case of the seeded set and of t1 / t2
/** A passing output of about `tokens` estimated tokens. */
const wordy = (tokens: number) => PASS.padEnd(tokens * 4, 'x');
const neverProvider = { name: 'unused', baseUrl: 'http://x', model: 'm', apiKey: 'k' } as never;
const noopLog = () => {};
/** The preset names the failure mode a skill may be judged by today: since 2026-12-14 a proposal that names none is held, not benched (canary-slots.test.ts). */
const MODE = 'edit-target-miss';
const SKILL: SkillProposal = { name: 'even-keel', description: 'd', skill_md: '# even\nreferences not rules', failureMode: MODE };
const TRAIN = ['toolchain-report', 'reply-determinism', 't1', 't2'];
const RUNS = 6; // benchRepeats(4) and benchRepeats(1): as many runs as a case ever gets
/** What the gate says about this bench: 24 train pairs against the 60 it is registered for (measured: such a gate lets one through 3 times in 5). */
const WEAK_TRAIN = `only ${TRAIN.length * RUNS} paired trials, under the 60 the gate is registered for: a candidate 20 pass points worse on every case gets through about 3 times in 5 (simulated)`;
const CANDIDATE = 'Draft skill under evaluation';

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
/** The recorded baseline of a cycle, with how many times a case was run in each arm. */
const REPEATS = { train: RUNS, holdout: RUNS };

async function withHome(fn: (home: string) => Promise<void>): Promise<void> {
  const home = await mkdtemp(join(tmpdir(), 'hmh-sampling-'));
  try { await seed(home); await fn(home); } finally { await rm(home, { recursive: true, force: true }); }
}

test('every case is run the same number of times for the baseline as for the candidate', async () => withHome(async (home) => {
  const calls = new Map<string, number>();
  const report = await runEvolution({
    home, provider: neverProvider, presetProposals: [SKILL], log: noopLog,
    runCase: async (c: BenchCase) => { calls.set(c.name, (calls.get(c.name) ?? 0) + 1); return PASS; },
  });
  assert.deepEqual(report.baseline, { passRate: 1, cases: 4, threw: 0, repeats: REPEATS }, 'the baseline run is recorded with the cycle, runs a case included');
  assert.equal(outcomesOf(report)[0]?.action, 'promoted');
  for (const name of [...TRAIN, 'toolchain-ohpm-status']) {
    assert.equal(calls.get(name), RUNS * 2, `${name}: ${RUNS} times for the baseline, ${RUNS} times for the candidate`);
  }
}));

test('a case that passes at random no longer counts against the candidate', async () => withHome(async (home) => {
  const seen = new Map<string, number>();
  const report = await runEvolution({
    home, provider: neverProvider, presetProposals: [SKILL], log: noopLog,
    // t1 alternates: pass, fail, pass, fail. Baseline: three of six pass.
    // Candidate: three of six pass. Every pair agrees: nothing to decide on.
    runCase: async (c: BenchCase) => {
      const n = (seen.get(c.name) ?? 0) + 1;
      seen.set(c.name, n);
      return c.name === 't1' && n % 2 === 0 ? 'nope' : PASS;
    },
  });
  const o = outcomesOf(report)[0];
  assert.equal(o?.action, 'promoted', 'the old sampling passed t1 for the baseline (one run) and failed it for the candidate: a "regression". ' + o?.reason);
  assert.match(o?.baseline?.cases ?? '', /t1:3\/6/);
  assert.match(o?.candidate?.cases ?? '', /t1:3\/6/);
  // a case passes an arm only when every run of it passes: t1 is no pass, for either arm
  assert.equal(o?.baseline?.passRate, 0.75);
  assert.equal(o?.candidate?.passRate, 0.75);
  assert.deepEqual(o?.paired, { trials: 24, worse: 0, better: 0, p: 1, regression: false, weak: WEAK_TRAIN });
}));

test('cost is compared like for like: the largest of the baseline runs against the largest of the candidate runs', async () => withHome(async (home) => {
  const baselineRuns = new Map<string, number>();
  const report = await runEvolution({
    home, provider: neverProvider, presetProposals: [SKILL], log: noopLog,
    // t2: the baseline runs short, then long, then short again; the candidate runs 1000 every time
    runCase: async (c: BenchCase, injection: string) => {
      if (c.name !== 't2') return PASS;
      if (injection.includes(CANDIDATE)) return wordy(1000);
      const n = (baselineRuns.get(c.name) ?? 0) + 1;
      baselineRuns.set(c.name, n);
      return wordy(n === 2 ? 4000 : 300);
    },
  });
  const o = outcomesOf(report)[0];
  assert.equal(baselineRuns.get('t2'), RUNS, 'the baseline ran t2 as many times as the candidate did');
  assert.equal(o?.action, 'promoted', 'against a single short baseline run the candidate looked like it was rambling. ' + o?.reason);
  assert.ok(!o?.reason?.includes('rambling'), 'the baseline\'s cost is its largest run, wherever it came');
}));

test('a baseline that collapsed against earlier cycles judges nothing', async () => withHome(async (home) => {
  await seedSteadyHistory(home);
  let candidateRuns = 0;
  const report = await runEvolution({
    home, provider: neverProvider, presetProposals: [SKILL], log: noopLog,
    runCase: async (c: BenchCase, injection: string) => {
      if (injection.includes(CANDIDATE)) candidateRuns++;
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
  assert.deepEqual(report.baseline, { passRate: 0.25, cases: 4, threw: 3, repeats: REPEATS });
  assert.match(report.baselineOutage ?? '', /3 of 4 cases threw/);
  assert.equal(report.outcomes.length, 0);
}));

test('a candidate whose own run broke is "not judged", not "regression": it is not entered in the archive as a rejection', async () => withHome(async (home) => {
  const report = await runEvolution({
    home, provider: neverProvider, presetProposals: [SKILL], log: noopLog,
    runCase: async (c: BenchCase, injection: string) => {
      if (injection.includes(CANDIDATE) && c.name !== 't1') throw new Error('provider: failed after 6 attempts (HTTP 429)');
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

test('a case that fails one run is run again: the runs after a failure are pairs too', async () => withHome(async (home) => {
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
  assert.match(o?.baseline?.cases ?? '', /t1:5\/6/, 'the baseline passed t1 five times out of six');
  assert.match(o?.candidate?.cases ?? '', /t1:pass/, 'for the candidate t1 passed every time');
  assert.equal(calls.get('t1'), RUNS * 2, 'neither arm stopped at the failed run (until 2026-12-14 each arm did)');
  assert.equal(o?.paired?.better, 1, 'the first pair went the candidate\'s way');
}));

test('one case failing under the candidate after passing under the baseline is not a rejection by itself', async () => withHome(async (home) => {
  const said: string[] = [];
  const candidateRuns = new Map<string, number>();
  const report = await runEvolution({
    home, provider: neverProvider, presetProposals: [SKILL], log: (line: string) => { said.push(String(line)); },
    // t1 fails once under the candidate, in its first run
    runCase: async (c: BenchCase, injection: string) => {
      if (injection.includes(CANDIDATE)) {
        const n = (candidateRuns.get(c.name) ?? 0) + 1;
        candidateRuns.set(c.name, n);
        if (c.name === 't1' && n === 1) return 'nope';
      }
      return PASS;
    },
  });
  const o = outcomesOf(report)[0];
  assert.equal(o?.action, 'promoted', 'the old rule rejected this candidate ("bench regression on a previously passing case"). ' + o?.reason);
  assert.deepEqual(o?.paired, { trials: 24, worse: 1, better: 0, p: 0.5, regression: false, weak: WEAK_TRAIN });
  assert.equal(candidateRuns.get('t1'), RUNS, 'the case was run every time for the candidate');
  assert.match(o?.candidate?.cases ?? '', /t1:5\/6/);
  assert.ok(said.includes('  no regression (1 pair worse against 0 better, one-sided p = 0.500 over 24 pairs; ' + WEAK_TRAIN + ')'), 'the log names the evidence: ' + said.join('\n'));
  assert.match(o?.reason ?? '', /\[WEAK GATE: train: only 24 paired trials/, 'a pass on 24 pairs is a weak pass, and the outcome says so');
}));

test('a candidate that loses a case outright is rejected, and the outcome says by how much', async () => withHome(async (home) => {
  const said: string[] = [];
  const report = await runEvolution({
    home, provider: neverProvider, presetProposals: [SKILL], log: (line: string) => { said.push(String(line)); },
    runCase: async (c: BenchCase, injection: string) => (injection.includes(CANDIDATE) && c.name === 't1' ? 'nope' : PASS),
  });
  const o = outcomesOf(report)[0];
  assert.equal(o?.action, 'rejected');
  assert.match(o?.reason ?? '', /^bench regression: 6 pairs worse against 0 better, one-sided p = 0\.016 over 24 pairs$/);
  assert.deepEqual(o?.paired, { trials: 24, worse: 6, better: 0, p: 0.015625, regression: true, weak: WEAK_TRAIN });
  assert.ok(said.includes('  rejected (bench regression: 6 pairs worse against 0 better, one-sided p = 0.016 over 24 pairs)'), said.join('\n'));
  assert.equal(await readFile(join(home, 'skills', 'drafts', 'even-keel.md'), 'utf8').catch(() => ''), '', 'the draft is removed');
  const archive = await readFile(join(home, 'evolution', 'pareto', 'entries.jsonl'), 'utf8');
  assert.ok(archive.includes('"rejectedReason":"bench regression (6 pairs worse against 0 better, one-sided p = 0.016 over 24 pairs)"'), 'the archive remembers the evidence, not only the word: ' + archive);
}));

test('pairs for the candidate count too: a candidate that mends a case is judged on the balance, not on its worst case', async () => withHome(async (home) => {
  const seen = new Map<string, number>();
  const report = await runEvolution({
    home, provider: neverProvider, presetProposals: [SKILL], log: noopLog,
    // the baseline never passes t2 (it answers at length, wrongly), the candidate always does;
    // t1 passes the candidate half the time
    runCase: async (c: BenchCase, injection: string) => {
      const n = (seen.get(c.name) ?? 0) + 1;
      seen.set(c.name, n);
      if (c.name === 't2') return injection.includes(CANDIDATE) ? PASS : 'nope'.padEnd(4000, 'x');
      return c.name === 't1' && injection.includes(CANDIDATE) && n % 2 === 0 ? 'nope' : PASS;
    },
  });
  const o = outcomesOf(report)[0];
  assert.equal(o?.action, 'promoted', 'the old rule rejected this candidate for the three t1 flips. ' + o?.reason);
  // three pairs against the candidate, six for it: among 9 that differed, P(3 or more against) = 466/512
  assert.deepEqual(o?.paired, { trials: 24, worse: 3, better: 6, p: 0.91015625, regression: false, weak: WEAK_TRAIN });
  assert.match(o?.baseline?.cases ?? '', /t2:FAIL/);
  assert.match(o?.candidate?.cases ?? '', /t2:pass/);
}));

test('a run that threw counts as failed runs of that arm: the case is not a pass, and its pairs are not left out', async () => withHome(async (home) => {
  const candidateRuns = new Map<string, number>();
  const report = await runEvolution({
    home, provider: neverProvider, presetProposals: [SKILL], log: noopLog,
    // t2's third run under the candidate breaks; the runs after it are not made
    runCase: async (c: BenchCase, injection: string) => {
      if (injection.includes(CANDIDATE)) {
        const n = (candidateRuns.get(c.name) ?? 0) + 1;
        candidateRuns.set(c.name, n);
        if (c.name === 't2' && n === 3) throw new Error('provider: connection reset');
      }
      return PASS;
    },
  });
  const o = outcomesOf(report)[0];
  assert.equal(candidateRuns.get('t2'), 3, 'the arm moved on to the next case');
  assert.match(o?.candidate?.cases ?? '', /t2:FAIL/, 'the whole case reads as failed, the two runs it did make included');
  assert.deepEqual(o?.paired, { trials: 24, worse: 6, better: 0, p: 0.015625, regression: true, weak: WEAK_TRAIN });
  assert.equal(o?.action, 'rejected', 'six pairs against the candidate and none for it. ' + o?.reason);
}));

test('the same break under the baseline does not flatter the candidate into a verdict it did not earn', async () => withHome(async (home) => {
  const baselineRuns = new Map<string, number>();
  const report = await runEvolution({
    home, provider: neverProvider, presetProposals: [SKILL], log: noopLog,
    runCase: async (c: BenchCase, injection: string) => {
      if (!injection.includes(CANDIDATE)) {
        const n = (baselineRuns.get(c.name) ?? 0) + 1;
        baselineRuns.set(c.name, n);
        if (c.name === 't2' && n === 3) throw new Error('provider: connection reset');
      }
      return PASS;
    },
  });
  const o = outcomesOf(report)[0];
  assert.match(o?.baseline?.cases ?? '', /t2:FAIL/);
  assert.deepEqual(o?.paired, { trials: 24, worse: 0, better: 6, p: 1, regression: false, weak: WEAK_TRAIN }, 'pairs for the candidate do not add up to a rejection');
  assert.equal(o?.action, 'promoted', o?.reason);
}));

test('the named blind spot, seen up close: one case lost outright is two pairs on a bench of two runs a case', async () => withHome(async (home) => {
  await writeFile(join(home, 'config.json'), JSON.stringify({ evolution: { benchRepeats: 2 } }), 'utf8');
  const report = await runEvolution({
    home, provider: neverProvider, presetProposals: [SKILL], log: noopLog,
    runCase: async (c: BenchCase, injection: string) => (injection.includes(CANDIDATE) && c.name === 't1' ? 'nope' : PASS),
  });
  const o = outcomesOf(report)[0];
  // two pairs worse and none better: p = 0.25. Not enough to call the candidate worse, and the
  // outcome carries the weak-gate note that says how little this bench can see.
  assert.deepEqual(o?.paired, { trials: 8, worse: 2, better: 0, p: 0.25, regression: false, weak: 'only 8 paired trials, under the 60 the gate is registered for: a candidate 20 pass points worse on every case gets through almost always (simulated)' });
  assert.equal(o?.action, 'promoted', o?.reason);
  assert.match(o?.reason ?? '', /\[WEAK GATE: train: only 8 paired trials/);
}));

test('evolution.benchRepeats is the home\'s own choice; anything but a whole number of runs leaves the choice to the rule', async () => withHome(async (home) => {
  await writeFile(join(home, 'config.json'), JSON.stringify({ evolution: { benchRepeats: 1 } }), 'utf8');
  const calls = new Map<string, number>();
  const report = await runEvolution({
    home, provider: neverProvider, presetProposals: [SKILL], log: noopLog,
    runCase: async (c: BenchCase) => { calls.set(c.name, (calls.get(c.name) ?? 0) + 1); return PASS; },
  });
  assert.deepEqual(report.baseline?.repeats, { train: 1, holdout: 1 });
  assert.equal(calls.get('t1'), 2, 'once for the baseline, once for the candidate');
  assert.deepEqual(outcomesOf(report)[0]?.paired, { trials: 4, worse: 0, better: 0, p: 1, regression: false, weak: 'only 4 paired trials, under the 60 the gate is registered for: a candidate 20 pass points worse on every case gets through almost always (simulated)' });

  await writeFile(join(home, 'config.json'), JSON.stringify({ evolution: { benchRepeats: 0 } }), 'utf8');
  calls.clear();
  const derived = await runEvolution({
    home, provider: neverProvider, presetProposals: [{ ...SKILL, name: 'even-keel-2' }], log: noopLog,
    runCase: async (c: BenchCase) => { calls.set(c.name, (calls.get(c.name) ?? 0) + 1); return PASS; },
  });
  assert.deepEqual(derived.baseline?.repeats, { train: RUNS, holdout: RUNS }, 'a zero is not a number of runs');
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
    runCase: async (c: BenchCase, injection: string) => (injection.includes(CANDIDATE) && c.name === HOLDOUT ? 'nope' : PASS),
  });
  const o = outcomesOf(report)[0];
  assert.equal(o?.action, 'rejected');
  assert.match(o?.reason ?? '', /^holdout regression after promotion \(train 1 vs 1, holdout 0 vs 1; 6 pairs worse against 0 better, one-sided p = 0\.016 over 6 pairs\) - rolled back$/);
  assert.deepEqual(o?.holdout?.paired, { trials: 6, worse: 6, better: 0, p: 0.015625, regression: true, weak: 'only 6 paired trials, under the 60 the gate is registered for: a candidate 20 pass points worse on every case gets through almost always (simulated)' });
  // Until 2026-12-13 the rollback looked in skills/active only, and a first promotion stayed
  // in canary: one real candidate sat in the slot for two days after it was "rolled back".
  assert.deepEqual(await slotsOf(home, SKILL.name), [], 'in no slot');
  const kept = (await readdir(join(home, 'skills', 'archive'))).filter((n) => n.startsWith('rejected-') && n.endsWith(`_${SKILL.name}`));
  assert.equal(kept.length, 1, 'kept in the archive as a rejected snapshot, not deleted');
}));

test('a holdout case that flips once against the candidate does not roll a promotion back', async () => withHome(async (home) => {
  const holdoutRuns = new Map<string, number>();
  const report = await runEvolution({
    home, provider: neverProvider, presetProposals: [SKILL], log: noopLog,
    runCase: async (c: BenchCase, injection: string) => {
      if (injection.includes(CANDIDATE) && c.name === HOLDOUT) {
        const n = (holdoutRuns.get(c.name) ?? 0) + 1;
        holdoutRuns.set(c.name, n);
        if (n === 2) return 'nope';
      }
      return PASS;
    },
  });
  const o = outcomesOf(report)[0];
  assert.equal(o?.action, 'promoted', 'the old rule rolled the promotion back for one flipped holdout case. ' + o?.reason);
  assert.deepEqual(o?.holdout?.paired, { trials: 6, worse: 1, better: 0, p: 0.5, regression: false, weak: 'only 6 paired trials, under the 60 the gate is registered for: a candidate 20 pass points worse on every case gets through almost always (simulated)' });
  assert.match(o?.reason ?? '', /\[WEAK GATE: train: only 24 paired trials, under the 60 the gate is registered for: [^;]+; holdout: only 6 paired trials/, 'both weak arms are named');
  assert.deepEqual(await slotsOf(home, SKILL.name), ['canary']);
}));

test('a candidate whose holdout run broke is taken back the same way, and is not judged', async () => withHome(async (home) => {
  const report = await runEvolution({
    home, provider: neverProvider, presetProposals: [SKILL], log: noopLog,
    runCase: async (c: BenchCase, injection: string) => {
      // the train gate passes; the holdout verification cannot run
      if (injection.includes(CANDIDATE) && c.name === HOLDOUT) throw new Error('provider: failed after 6 attempts (HTTP 429)');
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
