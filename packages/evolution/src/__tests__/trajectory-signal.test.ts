/**
 * Stage 2 of the self-evolution plan (2026-12-13): the archive says what each
 * session's trajectory showed, the evolution loop reads it, a proposal names
 * the failure mode it is for, and that skill is judged on that mode instead of
 * on whether an answer came. Every home here is a temporary directory.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { readInsights, recordInsight, type Insight } from '../insights.ts';
import { FAILURE_MODES, isFrameworkOwned, trajectorySignals } from '../session-audit.ts';
import { describeTarget, impactReport, modeSide } from '../impact.ts';
import { listCanary, listSkills, promoteSkill, skillTarget, writeDraft, writeSkillTarget } from '../skills.ts';
import { declaredFailureMode, proposalsFrom, runEvolution, type ProposalOutcome } from '../evolve.ts';
import type { BenchCase } from '../bench.ts';

const rec = (task: string, extra: Partial<Insight> = {}): Insight => ({ time: '2026-12-13T00:00:00.000Z', session: 's', task, outcome: 'ok', turns: 1, toolUses: 1, toolsUsed: [], ...extra });

async function withHome(fn: (home: string) => Promise<void>): Promise<void> {
  const home = await mkdtemp(join(tmpdir(), 'hmh-trajectory-'));
  try { await fn(home); } finally { await rm(home, { recursive: true, force: true, maxRetries: 5 }); }
}
const base = { time: '2026-12-13T00:00:00.000Z', session: 's1', outcome: 'ok' as const, turns: 1, toolUses: 0, toolsUsed: [] };

test('a record off disk carries its failure modes in shape: positive counts, an empty object as it is, anything else as nothing', async () => {
  await withHome(async (home) => {
    await mkdir(join(home, 'insights'), { recursive: true });
    const lines = [
      { ...base, task: 'looked at, two misses', failureModes: { 'edit-target-miss': 2 } },
      { ...base, task: 'looked at, nothing to report', failureModes: {} },
      { ...base, task: 'written before anyone looked' },
      { ...base, task: 'torn: counts that are not counts', failureModes: { 'edit-target-miss': 'two', 'repeat-loop': -1, 'claimed-verified': 0 } },
      { ...base, task: 'torn: a list', failureModes: ['edit-target-miss'] },
      { ...base, task: 'torn: a list of numbers', failureModes: [2] },
      { ...base, task: 'one good count among bad ones', failureModes: { 'garbled-output': 3, 'edit-target-miss': 0 } },
    ];
    await writeFile(join(home, 'insights', 'insights.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n', 'utf8');
    const rows = await readInsights(home);
    assert.deepEqual(rows.map((r) => [r.task, r.failureModes === undefined ? 'absent' : r.failureModes]), [
      ['looked at, two misses', { 'edit-target-miss': 2 }],
      ['looked at, nothing to report', {}],
      ['written before anyone looked', 'absent'],
      ['torn: counts that are not counts', 'absent'],
      ['torn: a list', 'absent'],
      ['torn: a list of numbers', 'absent'],
      ['one good count among bad ones', { 'garbled-output': 3 }],
    ]);
    // what the runner writes is what the reader reads back
    await recordInsight(home, { ...base, session: 's2', task: 'written by the runner', failureModes: {} });
    await recordInsight(home, { ...base, session: 's3', task: 'no field' });
    const onDisk = (await readFile(join(home, 'insights', 'insights.jsonl'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l) as Insight);
    assert.deepEqual(onDisk.slice(-2).map((r) => [r.session, r.failureModes === undefined ? 'absent' : r.failureModes]), [['s2', {}], ['s3', 'absent']]);
  });
});

test('trajectorySignals: every mode by the sessions it touched, the newest examples first - and the records that say nothing counted apart', () => {
  const long = 'e: a task with a long text '.repeat(8);
  const insights = [
    rec('old one'),
    rec('a: edit miss', { failureModes: { 'edit-target-miss': 2 } }),
    rec('b: edit miss', { failureModes: { 'edit-target-miss': 1, 'claimed-verified': 1 } }),
    rec('c: looked at, clean', { failureModes: {} }),
    rec('d: garbled', { failureModes: { 'garbled-output': 5 } }),
    rec(long, { failureModes: { 'edit-target-miss': 1 } }),
  ];
  const got = trajectorySignals(insights, 6, 2);
  assert.deepEqual([got.withTrajectory, got.withoutTrajectory], [5, 1], 'a clean session was looked at: it counts as a record that says something');
  assert.deepEqual(got.modes, [
    { id: 'edit-target-miss', sessions: 3, occurrences: 4, examples: [long.slice(0, 100), 'b: edit miss'] },
    { id: 'claimed-verified', sessions: 1, occurrences: 1, examples: ['b: edit miss'] },
    { id: 'garbled-output', sessions: 1, occurrences: 5, examples: ['d: garbled'] },
  ]);
  assert.deepEqual(trajectorySignals([rec('nothing yet'), rec('nor this')]), { withTrajectory: 0, withoutTrajectory: 2, modes: [] }, 'no record carries it: the loop sees that it saw nothing');
  assert.deepEqual(trajectorySignals([]), { withTrajectory: 0, withoutTrajectory: 0, modes: [] });
  assert.equal(trajectorySignals(insights, 1).modes.length, 1, 'only the top few are listed');
});

test('every failure mode is either the framework\'s own to repair or the agent\'s own doing, and the split is the one the plan names', () => {
  for (const m of FAILURE_MODES) assert.equal(typeof isFrameworkOwned(m.id), 'boolean');
  // an edit call that named no file joined them on 2026-12-13: the kernel now refuses it before anything happens
  assert.deepEqual(FAILURE_MODES.map((m) => m.id).filter(isFrameworkOwned), ['unix-command-refused', 'unix-command-misrefused', 'garbled-output', 'approval-timeout', 'approval-declined-late', 'edit-call-no-path']);
  assert.ok(!isFrameworkOwned('edit-target-miss') && !isFrameworkOwned('claimed-verified'));
});

test('proposalsFrom: a proposal keeps the failure mode it names when a skill may be judged by it; every other named mode is refused before anything is spent on it', () => {
  const skill = '# do\nsteps';
  const raw = JSON.stringify([
    { name: 'read-before-edit', description: 'd', skill_md: skill, failureMode: 'edit-target-miss' },
    { name: 'plain-workflow', description: 'd', skill_md: skill },
    { name: 'gbk-reader', description: 'd', skill_md: skill, failureMode: 'garbled-output' },
    { name: 'no-content', description: 'd' },
    { name: '', description: 'd', skill_md: skill, failureMode: 'repeat-loop' },
    { name: 'odd-mode', description: 'd', skill_md: skill, failureMode: 42 },
    { name: 'unknown-mode', description: 'd', skill_md: skill, failureMode: 'some-new-mode' },
    { name: 'check-before-handover', description: 'd', skill_md: skill, failureMode: 'unverified-edit' },
    { name: 'read-once', description: 'd', skill_md: skill, failureMode: 'reread-loop' },
    { name: 'claim-check', description: 'd', skill_md: skill, failureMode: 'claimed-verified' },
  ]);
  const { kept, refused } = proposalsFrom(raw);
  assert.deepEqual(kept.map((p) => [p.name, p.failureMode]), [['read-before-edit', 'edit-target-miss'], ['plain-workflow', undefined], ['odd-mode', undefined]]);
  assert.deepEqual(refused, [
    { name: 'gbk-reader', failureMode: 'garbled-output', reason: 'framework-owned' },
    { name: 'unknown-mode', failureMode: 'some-new-mode', reason: 'not-measured' },
    { name: 'check-before-handover', failureMode: 'unverified-edit', reason: 'below-floor' },
    { name: 'read-once', failureMode: 'reread-loop', reason: 'below-floor' },
    { name: 'claim-check', failureMode: 'claimed-verified', reason: 'not-measured' },
  ]);
  assert.deepEqual(proposalsFrom('not json at all'), { kept: [], refused: [] });
});

test('proposalsFrom: a proposal that left the field out and names its failure mode on a line of its own is read as naming it - and nothing is inferred from what the text is about', () => {
  // the shape of the one proposal of the first real cycle on agentic session records (2026-12-16): the mode on its third line, no field
  const real = '# Locate before editing\n\nFailure mode: edit-target-miss.\n\n1. Never edit from memory or a stale read.\n';
  const { kept, refused } = proposalsFrom(JSON.stringify([
    { name: 'edit-target-locate-before-write', description: 'd', skill_md: real },
    { name: 'bold-quoted-full-width', description: 'd', skill_md: '---\nname: x\n**Failure mode：** `unverified-edit`\n---\nsteps' },
    { name: 'in-a-step', description: 'd', skill_md: '# do\n1. This keeps edit-target-miss from happening.\nFailure mode is what it is.\n' },
    { name: 'a-line-that-says-more', description: 'd', skill_md: '# do\nFailure mode: edit-target-miss - and reread-loop besides.\n' },
    { name: 'too-deep', description: 'd', skill_md: '# do\n' + 'filler line\n'.repeat(10) + 'Failure mode: edit-target-miss.\n' },
    { name: 'declares-an-unknown-mode', description: 'd', skill_md: '# do\nFailure mode: some-new-mode.\nsteps' },
    { name: 'the-field-wins', description: 'd', skill_md: real, failureMode: 'reread-loop' },
    { name: 'names-none', description: 'd', skill_md: '# do\nsteps' },
  ]));
  assert.deepEqual(kept.map((p) => [p.name, p.failureMode, p.failureModeDeclaredIn]), [
    ['edit-target-locate-before-write', 'edit-target-miss', 'text'],
    ['in-a-step', undefined, undefined],
    ['a-line-that-says-more', undefined, undefined],
    ['too-deep', undefined, undefined],
    ['names-none', undefined, undefined],
  ]);
  // a mode declared in the text is decided where every named mode is decided: refused on sight when no skill may be judged by it
  assert.deepEqual(refused, [
    { name: 'bold-quoted-full-width', failureMode: 'unverified-edit', reason: 'below-floor' },
    { name: 'declares-an-unknown-mode', failureMode: 'some-new-mode', reason: 'not-measured' },
    { name: 'the-field-wins', failureMode: 'reread-loop', reason: 'below-floor' },
  ]);
  assert.deepEqual(
    [declaredFailureMode('Failure mode = Edit-Target-Miss'), declaredFailureMode('  **Failure mode:** `edit-target-miss`  '), declaredFailureMode('Failure mode: edit-target-miss. ')],
    ['edit-target-miss', 'edit-target-miss', 'edit-target-miss'],
    'the spelling of the line may vary: = or :, bold, quotes, a full stop, a capital',
  );
  assert.deepEqual([declaredFailureMode('# do\nsteps'), declaredFailureMode(''), declaredFailureMode('Failure mode: edit-target-miss (mostly)')], [undefined, undefined, undefined]);
});

test('one cycle, proposals from a model: a proposal that left the field out but names its mode on a line of its own goes to the bench - the first real cycle lost exactly this proposal (2026-12-16)', async () => {
  await withHome(async (home) => {
    await mkdir(join(home, 'bench', 'cases'), { recursive: true });
    await writeFile(join(home, 'bench', 'cases', 't1.task'), 'say OK1\nexpect: OK1\n', 'utf8');
    await writeFile(join(home, 'bench', 'cases', 't2.task'), 'say OK2\nexpect: OK2\n', 'utf8');
    await mkdir(join(home, 'insights'), { recursive: true });
    await writeFile(join(home, 'insights', 'insights.jsonl'), JSON.stringify({ ...base, session: 's0', task: 'task 0', failureModes: { 'edit-target-miss': 1 } }) + '\n', 'utf8');
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString()));
      req.on('end', () => {
        const system = String((JSON.parse(body) as { messages: Array<{ content: unknown }> }).messages[0]?.content ?? '');
        const content = system.startsWith('You are the evolution module of hmharness')
          ? JSON.stringify([{ name: 'edit-target-locate-before-write', description: 'Locate exact target lines with a grep before editing.', skill_md: '# Locate before editing\n\nFailure mode: edit-target-miss.\n\n1. Grep the symbol first.\n' }])
          : 'NONE';
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    try {
      const said: string[] = [];
      const benchSaw: string[] = [];
      const report = await runEvolution({
        home, provider: { name: 'loopback', baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, model: 'm', apiKey: 'k' } as never,
        log: (l: string) => said.push(l),
        runCase: async (_c: BenchCase, injection?: string) => { benchSaw.push(injection ?? ''); return 'hdc hvigorw ohpm HMH-OK OK1 OK2'; },
      });
      assert.deepEqual(report.proposals.map((p) => [p.name, p.failureMode, p.failureModeDeclaredIn]), [['edit-target-locate-before-write', 'edit-target-miss', 'text']], 'the report says where the mode was read from');
      assert.ok(said.includes('proposal "edit-target-locate-before-write": its failure mode read from a line of its own text, the field being left out (edit-target-miss)'), said.join('\n'));
      assert.deepEqual(report.outcomes.map((o) => [o.name, o.action]), [['edit-target-locate-before-write', 'promoted']], 'benched and promoted to canary, not held');
      assert.ok(benchSaw.some((s) => s.includes('Draft skill under evaluation: edit-target-locate-before-write')), 'the bench saw the draft');
      const canary = (await listCanary(home)).find((s) => s.name === 'edit-target-locate-before-write');
      assert.equal(canary ? await skillTarget(canary) : 'no canary', 'edit-target-miss', 'what the draft said it is for travelled with the skill');
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

test('a skill that names its failure mode is judged on that mode: how each side is counted, and what it prints (the rule itself is trial.test.ts)', () => {
  const side = (sessions: number, withMode: number) => ({ sessions, withMode, rate: sessions ? withMode / sessions : 0 });
  assert.deepEqual(modeSide([
    rec('a', { failureModes: { 'edit-target-miss': 1 } }), rec('b', { failureModes: {} }), rec('c', { failureModes: { 'repeat-loop': 1 } }),
    rec('old'), rec('torn', { failureModes: { 'edit-target-miss': -1 } }),
  ], 'edit-target-miss'), side(3, 1), 'only the records that say what their session showed are counted');
  assert.deepEqual(modeSide([], 'edit-target-miss'), side(0, 0));
  assert.equal(describeTarget({ failureMode: 'edit-target-miss', exposed: side(12, 3), control: side(40, 9) }), 'edit-target-miss: exposed 3/12 (25%), control 9/40 (23%)');
});

test('impactReport: the skill that names its mode is judged by its trial, promoted on that mode and carried to active; the one that names none keeps its old rule', async () => {
  await withHome(async (home) => {
    await writeDraft(home, 'edit-first', '---\nname: edit-first\ndescription: read before editing\n---\nsteps');
    await writeSkillTarget(home, 'edit-first', 'edit-target-miss');
    await promoteSkill(home, 'edit-first', { canary: true });
    await writeDraft(home, 'legacy', '---\nname: legacy\ndescription: written before a proposal could name a mode\n---\nsteps');
    await promoteSkill(home, 'legacy', { canary: true });
    const canary = await listCanary(home);
    assert.deepEqual([await skillTarget(canary.find((s) => s.name === 'edit-first')!), await skillTarget(canary.find((s) => s.name === 'legacy')!)], ['edit-target-miss', null]);

    // written after both were seated: a trial reads the records since its skill was seated
    const now = new Date().toISOString();
    const line = (n: number, injected: string[], modes?: Insight['failureModes']): string => JSON.stringify({ ...base, time: now, session: `s${n}`, task: `task ${n}`, skillsInjected: injected, ...(modes ? { failureModes: modes } : {}) });
    const rows: string[] = [];
    for (let i = 0; i < 10; i++) rows.push(line(i, ['legacy']));                                        // 10 with the older skill, nothing to say about the mode
    for (let i = 10; i < 40; i++) rows.push(line(i, ['edit-first'], i === 10 ? { 'edit-target-miss': 1 } : {}));   // exposed: 1 of 30
    for (let i = 40; i < 70; i++) rows.push(line(i, [], i % 2 === 0 ? { 'edit-target-miss': 1 } : {}));              // control: 15 of 30
    await mkdir(join(home, 'insights'), { recursive: true });
    await writeFile(join(home, 'insights', 'insights.jsonl'), rows.join('\n') + '\n', 'utf8');

    const { rows: report, applied } = await impactReport(home);
    const first = report.find((r) => r.skill === 'edit-first')!;
    assert.equal(first.decidedBy, 'failure-mode');
    assert.deepEqual([first.target?.failureMode, first.target?.exposed, first.target?.control], ['edit-target-miss', { sessions: 30, withMode: 1, rate: 1 / 30 }, { sessions: 30, withMode: 15, rate: 0.5 }]);
    assert.deepEqual([first.verdict, first.trial?.state, first.trial?.look], ['promote', 'promote', 1], 'the mode is far less frequent with the skill: the first look crossed its line');
    assert.deepEqual(applied, [`promoted to active: edit-first (${first.trial?.reason})`]);
    const old = report.find((r) => r.skill === 'legacy')!;
    assert.deepEqual([old.decidedBy, old.target, old.trial, old.verdict], ['final-answer', undefined, undefined, 'insufficient-data'], 'no mode named: the rule it was promoted under, which here has nothing to say');
    // the sidecar travelled with the skill
    assert.deepEqual((await listCanary(home)).map((s) => s.name), ['legacy']);
    assert.equal(await skillTarget((await listSkills(home)).find((s) => s.name === 'edit-first')!), 'edit-target-miss');
  });
});

test('impactReport: a skill that names its mode is never judged on whether an answer came', async () => {
  await withHome(async (home) => {
    await writeDraft(home, 'read-before-edit', '---\nname: read-before-edit\ndescription: read the file before editing it\n---\nsteps');
    await writeSkillTarget(home, 'read-before-edit', 'edit-target-miss');
    await promoteSkill(home, 'read-before-edit', { canary: true });
    const now = new Date().toISOString();
    const line = (n: number, injected: string[], outcome: string, modes?: Insight['failureModes']): string => JSON.stringify({ ...base, time: now, session: `s${n}`, task: `task ${n}`, outcome, skillsInjected: injected, ...(modes ? { failureModes: modes } : {}) });
    const rows: string[] = [];
    // every exposed session ended with an answer and every control session did not: the old rule would promote at once.
    // No control record says what its session showed, so on the mode there is nothing to compare
    for (let i = 0; i < 30; i++) rows.push(line(i, ['read-before-edit'], 'ok', i < 3 ? { 'edit-target-miss': 1 } : {}));
    for (let i = 30; i < 60; i++) rows.push(line(i, [], 'error'));
    await mkdir(join(home, 'insights'), { recursive: true });
    await writeFile(join(home, 'insights', 'insights.jsonl'), rows.join('\n') + '\n', 'utf8');
    const { rows: report, applied } = await impactReport(home);
    const row = report[0]!;
    assert.deepEqual([row.verdict, row.decidedBy, row.target?.exposed, row.target?.control], ['insufficient-data', 'failure-mode', { sessions: 30, withMode: 3, rate: 0.1 }, { sessions: 0, withMode: 0, rate: 0 }]);
    assert.deepEqual([row.trial?.state, row.trial?.reason], ['wait', 'waits for look 1 of 5: 30 of 30 exposed records with a trajectory, control 0 of 30 ("edit-target-miss" exposed 3/30 (10%), control 0/0 (0%))'], 'the trial waits for its control side');
    assert.deepEqual(applied, [], 'records with a trajectory on one side only decide nothing');
    assert.equal(row.exposed.okRate, 1, 'the control: the old signal would have said promote');
    assert.deepEqual((await listCanary(home)).map((s) => s.name), ['read-before-edit']);
  });
});

test('one cycle: a proposal that names its failure mode becomes a canary that is judged on it', async () => {
  await withHome(async (home) => {
    await mkdir(join(home, 'bench', 'cases'), { recursive: true });
    await writeFile(join(home, 'bench', 'cases', 't1.task'), 'say OK1\nexpect: OK1\n', 'utf8');
    await writeFile(join(home, 'bench', 'cases', 't2.task'), 'say OK2\nexpect: OK2\n', 'utf8');
    await mkdir(join(home, 'insights'), { recursive: true });
    await writeFile(join(home, 'insights', 'insights.jsonl'), [
      JSON.stringify({ ...base, session: 's0', task: 'task 0', failureModes: { 'edit-target-miss': 1 } }),
      JSON.stringify({ ...base, session: 's1', task: 'task 1', failureModes: {} }),
    ].join('\n') + '\n', 'utf8');
    const said: string[] = [];
    const report = await runEvolution({
      home, provider: { name: 'unused', baseUrl: 'http://x', model: 'm', apiKey: 'k' } as never, log: (l: string) => said.push(String(l)),
      presetProposals: [{ name: 'read-before-edit', description: 'd', skill_md: '# read\nbefore editing', failureMode: 'edit-target-miss' }],
      runCase: async () => 'hdc hvigorw ohpm HMH-OK OK1 OK2',
    });
    assert.equal((report as { outcomes: ProposalOutcome[] }).outcomes[0]?.action, 'promoted', 'precondition: the candidate passed the bench gates');
    const canary = (await listCanary(home)).find((s) => s.name === 'read-before-edit');
    assert.ok(canary, 'the skill sits in the canary slot');
    assert.equal(await skillTarget(canary), 'edit-target-miss', 'what it said it means to fix travelled with it');
    const row = (report as { impact?: { rows: Array<Record<string, unknown>> } }).impact?.rows.find((r) => r.skill === 'read-before-edit');
    // judged on the mode by its trial, which reads the records written since the skill was seated: these two are older
    assert.deepEqual([row?.decidedBy, row?.verdict, row?.target, row?.trial, row?.look], ['failure-mode', 'insufficient-data', 'edit-target-miss: exposed 0/0 (0%), control 0/0 (0%)', 'wait', 0]);
    assert.ok(said.includes('  canary trial: read-before-edit - waits for look 1 of 5: 0 of 30 exposed records with a trajectory, control 0 of 30 ("edit-target-miss" exposed 0/0 (0%), control 0/0 (0%))'), said.join('\n'));
  });
});

test('one cycle, proposals from a model: one for a failure the framework repairs itself is dropped before the bench, one that names its mode goes on', async () => {
  await withHome(async (home) => {
    await mkdir(join(home, 'bench', 'cases'), { recursive: true });
    await writeFile(join(home, 'bench', 'cases', 't1.task'), 'say OK1\nexpect: OK1\n', 'utf8');
    await writeFile(join(home, 'bench', 'cases', 't2.task'), 'say OK2\nexpect: OK2\n', 'utf8');
    await mkdir(join(home, 'insights'), { recursive: true });
    await writeFile(join(home, 'insights', 'insights.jsonl'), JSON.stringify({ ...base, session: 's0', task: 'task 0', failureModes: { 'edit-target-miss': 1 } }) + '\n', 'utf8');
    // a model that answers the proposal call with two skills and everything else with nothing
    const asked: string[] = [];
    const prompts: Array<{ system: string; user: string }> = [];
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString()));
      req.on('end', () => {
        const messages = (JSON.parse(body) as { messages: Array<{ content: unknown }> }).messages;
        const system = String(messages[0]?.content ?? '');
        asked.push(system.slice(0, 30));
        const proposals = system.startsWith('You are the evolution module of hmharness');
        if (proposals) prompts.push({ system, user: String(messages[messages.length - 1]?.content ?? '') });
        const content = proposals
          ? JSON.stringify([
            { name: 'gbk-reader', description: 'd', skill_md: '# gbk\nread output as gbk', failureMode: 'garbled-output' },
            { name: 'read-before-edit', description: 'd', skill_md: '# read\nbefore editing', failureMode: 'edit-target-miss' },
            { name: 'check-before-handover', description: 'd', skill_md: '# check\nbefore handing over', failureMode: 'unverified-edit' },
          ])
          : 'NONE';
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    try {
      const said: string[] = [];
      const benchSaw: string[] = [];
      const report = await runEvolution({
        home, provider: { name: 'loopback', baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, model: 'm', apiKey: 'k' } as never,
        log: (l: string) => said.push(l),
        runCase: async (_c: BenchCase, injection?: string) => { benchSaw.push(injection ?? ''); return 'hdc hvigorw ohpm HMH-OK OK1 OK2'; },
      });
      assert.ok(asked.some((s) => s.startsWith('You are the evolution module')), 'precondition: the cycle asked the model for proposals; asked ' + JSON.stringify(asked));
      // what the loop was told: the failure modes are the signal to read, the framework's own are not skill material, and what the trajectories showed
      const ask = prompts.at(-1)!;
      for (const needle of ['"failureMode": "<its id>"', 'withTrajectory is 0', 'unix-command-refused', 'approval-timeout', 'Name a failure mode only from this list: edit-target-miss.']) assert.ok(ask.system.includes(needle), `the proposal prompt should say "${needle}"`);
      assert.ok(ask.user.includes('"withTrajectory": 1') && ask.user.includes('"edit-target-miss"'), 'the loop is told what the trajectories showed: ' + ask.user.slice(0, 400));
      assert.ok(said.some((l) => l.includes('proposal "gbk-reader" dropped')), said.join('\n'));
      // named for a mode no skill may be judged by: dropped the same way, and the line says what the measurement was
      const dropped = said.find((l) => l.includes('proposal "check-before-handover" dropped'));
      assert.ok(dropped && dropped.includes('"unverified-edit"') && dropped.includes('measured 9 of 10, lower bound 60%, under 75%'), said.join('\n'));
      assert.ok(!benchSaw.some((s) => s.includes('gbk-reader') || s.includes('check-before-handover')), 'nothing was spent on the dropped proposals: ' + String(benchSaw.length));
      assert.deepEqual((report as { outcomes: ProposalOutcome[] }).outcomes.map((o) => o.name), ['read-before-edit']);
      const canary = (await listCanary(home)).find((s) => s.name === 'read-before-edit');
      assert.equal(canary ? await skillTarget(canary) : 'no canary', 'edit-target-miss');
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
