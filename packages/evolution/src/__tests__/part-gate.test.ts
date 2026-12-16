/**
 * The gate of a part (agentic-gate.ts, its second half) and what comes after it
 * (part-settings.ts): a kept proposal read on the home's tasks under both
 * settings; the readings that keep it and those that do not; applying it to
 * the configuration - one number, and a record of what was in force before -
 * and taking it back. The executor stands in for the driver here; the real
 * driver is the cli's tests', and the cycle is part-settings.test.ts'.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { contextVersionOf, type HmhConfig, type ProviderConfig } from '@hmharness/kernel';
import { DEFAULT_PART_COST_RATIO, PART_GATE_NO_RUNNER, PART_GATE_NOT_SET, judgePartSetting, partTaskGateOf, registerAgenticRunner, type AgenticExecutor, type AgenticRunOutcome, type GateArms, type PartGate, type PartGateVerdict } from '../agentic-gate.ts';
import { applyPartSetting, gatePartProposal, undoPartSetting, type PartApplied, type PartOutcome, type PartProposal } from '../part-settings.ts';

const TASKS = ['t1', 't2'].map((id) => ({ id, dir: `/nowhere/${id}`, expect: { truth: 1, visible: 1 } }));
const PROVIDER = { baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'k', model: 'm' } as ProviderConfig;

/** An executor for the gate of a part: the set is ready as given, and every run is answered by what it is asked. What it was asked is kept, in order. */
function partStandIn(answer: (task: string, arm: 'evolved' | 'control') => AgenticRunOutcome, opts: { ready?: typeof TASKS; problem?: string } = {}) {
  const calls: Array<[string, string, number]> = [];
  const executor: AgenticExecutor = {
    prepare: async () => ({ problem: 'a carried task is not made ready here' }),
    tasks: async () => (opts.problem ? { problem: opts.problem } : { ready: opts.ready ?? TASKS }),
    run: async ({ task, arm, attempt }) => { calls.push([task.id, arm, attempt]); return answer(task.id, arm); },
  };
  return { calls, executor };
}
const pass = (tokens = 100, compactions = 1): AgenticRunOutcome => ({ passed: true, tokens, fault: null, reason: 'final', compactions });
const fail = (tokens = 100, compactions = 1): AgenticRunOutcome => ({ passed: false, tokens, fault: null, reason: 'final', compactions });
const broken = (): AgenticRunOutcome => ({ passed: null, tokens: 5, fault: 'instrument', reason: 'the judge could not read the run' });
const gateOf = (executor: AgenticExecutor, opts: Partial<PartGate['opts']> = {}): PartGate => ({ executor: executor as PartGate['executor'], opts: { tasks: '/nowhere/set', maxTokens: 1_000_000, ...opts } });
const keptOr = (v: PartGateVerdict | { refused: string }): PartGateVerdict => { if ('refused' in v) assert.fail(`refused: ${v.refused}`); return v as PartGateVerdict; };

test('a proposal that is not worse on any task, with the part in play and a cost alike: kept - and every task is read under both arms, pair by pair', async () => {
  const s = partStandIn(() => pass());
  const lines: string[] = [];
  const v = keptOr(await judgePartSetting(gateOf(s.executor), (l) => lines.push(l)));
  assert.equal(v.reading, 'kept');
  assert.deepEqual(v.each.map((x) => [x.task, x.reading, x.repeats]), [['t1', 'no verdict', 6], ['t2', 'no verdict', 6]], 'both arms pass every pair: no verdict on a task, which is not worse');
  assert.deepEqual([v.tasks, v.tokens, v.costRatio, v.compactions], ['/nowhere/set', 2_400, 1, { evolved: 12, control: 12 }]);
  assert.match(v.reason, /^not worse on 2 task\(s\); the candidate 1200 tokens against 1200, 12 compactions against 12; 1\.00 times the tokens$/);
  // every task, every pair, the control side first
  assert.deepEqual(s.calls.slice(0, 4), [['t1', 'control', 0], ['t1', 'evolved', 0], ['t1', 'control', 0], ['t1', 'evolved', 0]]);
  assert.equal(s.calls.length, 24, 'two tasks, six pairs, two sides');
  assert.deepEqual(lines.filter((l) => l.startsWith('  the gate of the part: ')), [`  the gate of the part: kept - ${v.reason}`]);
});

test('behind on one task is worse - with pairs enough to call it so, and with too few to call it anything: a configuration is not changed on a candidate that lost anywhere', async () => {
  const s = partStandIn((task, arm) => (task === 't2' && arm === 'evolved' ? fail() : pass()));
  const v = keptOr(await judgePartSetting(gateOf(s.executor)));
  assert.equal(v.reading, 'worse');
  assert.match(v.reason, /^behind on "t2": 6 pairs worse against 0 better, one-sided p = [0-9.]+ over 6 pairs \(the candidate 1200 tokens against 1200, 12 compactions against 12\)$/);
  assert.deepEqual(v.each.map((x) => [x.reading, x.tokensByArm]), [['no verdict', { evolved: 600, control: 600 }], ['worse', { evolved: 600, control: 600 }]]);
  // two pairs of two against it: the statistic says "too few pairs to judge either way", and the gate does not keep it on that
  const few = keptOr(await judgePartSetting(gateOf(partStandIn((_task, arm) => (arm === 'evolved' ? fail() : pass())).executor, { repeats: 2 })));
  assert.deepEqual([few.reading, few.each.map((x) => x.reading)], ['worse', ['no verdict', 'no verdict']]);
  assert.match(few.reason, /^behind on "t1", "t2": 2 pairs worse against 0 better.* - too few pairs to judge either way; 2 pairs worse against 0 better/);
  // ahead on one task and level on the other is kept; level everywhere is kept
  assert.equal(keptOr(await judgePartSetting(gateOf(partStandIn((task, arm) => (task === 't2' && arm === 'control' ? fail() : pass())).executor))).reading, 'kept');
});

test('tasks too short for a compaction: the part was not in play, and nothing is kept on what they say', async () => {
  const s = partStandIn(() => pass(100, 0));
  const v = keptOr(await judgePartSetting(gateOf(s.executor)));
  assert.deepEqual([v.reading, v.compactions], ['not exercised', { evolved: 0, control: 0 }]);
  assert.match(v.reason, /^no run of 2 task\(s\) reached a compaction under either setting/);
  // in play under one arm is in play
  const one = keptOr(await judgePartSetting(gateOf(partStandIn((_task, arm) => (arm === 'evolved' ? pass(100, 1) : pass(100, 0))).executor)));
  assert.equal(one.reading, 'kept');
});

test('a candidate that costs more than the home allows is a cost regression; allowed, it is kept - and the default allowance is three halves', async () => {
  assert.equal(DEFAULT_PART_COST_RATIO, 1.5);
  const dear = (): PartGate => gateOf(partStandIn((_task, arm) => (arm === 'evolved' ? pass(200) : pass(100))).executor);
  const v = keptOr(await judgePartSetting(dear()));
  assert.deepEqual([v.reading, v.costRatio, v.tokens], ['cost regression', 2, 3_600]);
  assert.match(v.reason, /^the candidate 2400 tokens against 1200, 12 compactions against 12: 2\.00 times the setting in force's, and 1\.5 is the most allowed$/);
  // worse is read before cost, and not being in play before both: their reasons stand first
  assert.equal(keptOr(await judgePartSetting(gateOf(partStandIn((_task, arm) => (arm === 'evolved' ? pass(200, 0) : pass(100, 0))).executor))).reading, 'not exercised');
  const allowed = keptOr(await judgePartSetting(gateOf(dear().executor, { maxCostRatio: 2.5 })));
  assert.equal(allowed.reading, 'kept');
  assert.match(allowed.reason, /2\.00 times the tokens$/);
  // a fifth dearer is within the allowance nobody named: the default is what stands
  const near = keptOr(await judgePartSetting(gateOf(partStandIn((_task, arm) => (arm === 'evolved' ? pass(120) : pass(100))).executor)));
  assert.deepEqual([near.reading, near.costRatio], ['kept', 1.2]);
});

test('a set the controls refuse is not run, and neither is a set with nothing that cleared them', async () => {
  const refused = partStandIn(() => pass(), { problem: '1 of 2 task(s) in /nowhere/set did not clear their controls: t2: the starting workspace already passes' });
  const lines: string[] = [];
  assert.deepEqual(await judgePartSetting(gateOf(refused.executor), (l) => lines.push(l)), { refused: '1 of 2 task(s) in /nowhere/set did not clear their controls: t2: the starting workspace already passes' });
  assert.deepEqual([refused.calls, lines], [[], ['  the gate of the part is not run: 1 of 2 task(s) in /nowhere/set did not clear their controls: t2: the starting workspace already passes']]);
  const empty = partStandIn(() => pass(), { ready: [] });
  assert.deepEqual(await judgePartSetting(gateOf(empty.executor)), { refused: 'no task in /nowhere/set cleared its controls' });
  assert.deepEqual(empty.calls, []);
});

test('a task the budget or a fault of the instrument stops reading: stopped there, and the tasks after it are not read', async () => {
  const lines: string[] = [];
  const faulty = partStandIn((_task, arm) => (arm === 'control' ? broken() : pass()));
  const v = keptOr(await judgePartSetting(gateOf(faulty.executor), (l) => lines.push(l)));
  assert.equal(v.reading, 'stopped');
  assert.match(v.reason, /^t1: control run 1 of "t1" was an instrument fault: the judge could not read the run$/);
  assert.deepEqual(faulty.calls, [['t1', 'control', 0]], 'nothing after the run that broke, and no task after the one it broke in');
  assert.match(lines.at(-1)!, /^  the gate of the part: stopped - /);
  // the budget is one for the whole gate: 1,000 tokens are five pairs, and the sixth does not start
  const thrifty = partStandIn(() => pass(100));
  const spent = keptOr(await judgePartSetting(gateOf(thrifty.executor, { maxTokens: 1_000 })));
  assert.deepEqual([spent.reading, spent.tokens, thrifty.calls.length], ['stopped', 1_000, 10]);
  assert.match(spent.reason, /^t1: the token budget \(1000\) was reached before control run 6 of "t1"$/);
  // and one budget for every task: what the first task spent, the second has left - read to its fifth pair whole, and stopped in the sixth
  const across = partStandIn(() => pass(100));
  const shared = keptOr(await judgePartSetting(gateOf(across.executor, { maxTokens: 2_300 })));
  assert.deepEqual([shared.reading, shared.tokens, across.calls.length, shared.each.map((x) => x.reading)], ['stopped', 2_300, 23, ['no verdict', 'not measured']]);
  assert.match(shared.reason, /^t2: the token budget \(2300\) was reached before evolved run 6 of "t2"$/);
});

test('the gate as the config asks for it: off without evolution.parts.gate, off and said without a runner, on with one - and the two settings reach the runner', () => {
  const s = partStandIn(() => pass());
  const asked: Array<[string, ProviderConfig, GateArms | undefined]> = [];
  registerAgenticRunner((home, provider, arms) => { asked.push([home, provider, arms]); return s.executor; });
  try {
    const arms: GateArms = { context: { evolved: { mode: 'v2', summarizeChunkChars: 12_000 }, control: { mode: 'v2' } } };
    assert.deepEqual(partTaskGateOf({}, '/h', PROVIDER, arms), { off: PART_GATE_NOT_SET });
    assert.deepEqual(partTaskGateOf({ evolution: { parts: true } }, '/h', PROVIDER, arms), { off: PART_GATE_NOT_SET });
    // an object that names no gate asks for the search alone, as true does
    assert.deepEqual(partTaskGateOf({ evolution: { parts: {} as never } }, '/h', PROVIDER, arms), { off: PART_GATE_NOT_SET });
    assert.deepEqual(asked, [], 'nothing is asked of a runner the config did not ask for');
    const onOf = (parts: NonNullable<HmhConfig['evolution']>['parts'], arms: GateArms): PartGate => { const g = partTaskGateOf({ evolution: { parts } }, '/h', PROVIDER, arms); if ('off' in g) assert.fail(g.off); return g as PartGate; };
    const on = onOf({ gate: { tasks: '/tasks', maxTokens: 5_000 } }, arms);
    assert.deepEqual([on.opts, 'repeats' in on.opts, 'maxCostRatio' in on.opts], [{ tasks: '/tasks', maxTokens: 5_000 }, false, false]);
    assert.deepEqual(onOf({ gate: { tasks: '/tasks', maxTokens: 5_000, repeats: 3, maxCostRatio: 2 } }, arms).opts, { tasks: '/tasks', maxTokens: 5_000, repeats: 3, maxCostRatio: 2 });
    assert.deepEqual(asked, [['/h', PROVIDER, arms], ['/h', PROVIDER, arms]], 'the runner is asked with the home, the provider and both settings');
    // a wrong setting is an error, said where the setting is
    const bad: Array<[unknown, RegExp]> = [
      [{ tasks: '', maxTokens: 5_000 }, /evolution\.parts\.gate\.tasks must be a directory of tasks/],
      [{ tasks: 5, maxTokens: 5_000 }, /evolution\.parts\.gate\.tasks must be a directory of tasks/],
      [{ tasks: '/t', maxTokens: 0 }, /evolution\.parts\.gate\.maxTokens must be a whole number of tokens above 0/],
      [{ tasks: '/t', maxTokens: 1.5 }, /evolution\.parts\.gate\.maxTokens must be a whole number of tokens above 0/],
      [{ tasks: '/t', maxTokens: 500, repeats: 1.5 }, /evolution\.parts\.gate\.repeats must be a whole number/],
      [{ tasks: '/t', maxTokens: 500, maxCostRatio: 0.5 }, /evolution\.parts\.gate\.maxCostRatio must be a number of 1 or more/],
    ];
    for (const [gate, words] of bad) {
      assert.throws(() => partTaskGateOf({ evolution: { parts: { gate: gate as never } } }, '/h', PROVIDER, arms), words);
    }
    // a runner that cannot read a set is no runner of a part's gate
    const carried: AgenticExecutor = { prepare: async () => TASKS[0]!, run: async () => pass() };
    registerAgenticRunner(() => carried);
    assert.deepEqual(partTaskGateOf({ evolution: { parts: { gate: { tasks: '/tasks', maxTokens: 5_000 } } } }, '/h', PROVIDER, arms), { off: PART_GATE_NO_RUNNER });
    registerAgenticRunner(() => null);
    assert.deepEqual(partTaskGateOf({ evolution: { parts: { gate: { tasks: '/tasks', maxTokens: 5_000 } } } }, '/h', PROVIDER, arms), { off: PART_GATE_NO_RUNNER });
  } finally { registerAgenticRunner(null); }
  assert.deepEqual(partTaskGateOf({ evolution: { parts: { gate: { tasks: '/tasks', maxTokens: 5_000 } } } }, '/h', PROVIDER, {}), { off: PART_GATE_NO_RUNNER }, 'and with nothing registered at all');
});

/* ------------------------------ applied, and taken back ------------------------------ */

async function withHome(fn: (home: string) => Promise<void>): Promise<void> {
  const home = await mkdtemp(join(tmpdir(), 'hmh-partapplied-'));
  try { await fn(home); } finally { await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
}
const config = async (home: string): Promise<Record<string, any>> => JSON.parse(await readFile(join(home, 'config.json'), 'utf8'));
const appliedLines = async (home: string): Promise<Array<Record<string, any>>> => (await readFile(join(home, 'evolution', 'parts-applied.jsonl'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
const proposal = (key: string, to: number): PartProposal => { const settings = { mode: 'v2', [key]: to } as PartProposal['settings']; return { part: 'context.management', settings, version: contextVersionOf(settings) ?? '', change: { key, from: 6_000, to } as PartProposal['change'] }; };
const verdict = (over: Partial<PartGateVerdict> = {}): PartGateVerdict => ({ tasks: '/tasks', each: [], reading: 'kept', reason: 'not worse on 1 task(s)', tokens: 1_200, costRatio: 1, compactions: { evolved: 2, control: 2 }, ...over });
const HOME_CONFIG = { provider: { baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'k', model: 'm' }, evolution: { parts: true }, contextManager: { mode: 'v2', handoffPrompt: 'MY OWN RULES', keepRecentMessages: 8 } };

test('applied: the one number moves and everything else in the file stands; the record says what was in force before and is after', () => withHome(async (home) => {
  await writeFile(join(home, 'config.json'), JSON.stringify(HOME_CONFIG, null, 2) + '\n', 'utf8');
  const applied = await applyPartSetting(home, proposal('summarizeChunkChars', 12_000), null, verdict());
  assert.ok(!('problem' in applied));
  const done = applied as PartApplied;
  assert.deepEqual(await config(home), { ...HOME_CONFIG, contextManager: { ...HOME_CONFIG.contextManager, summarizeChunkChars: 12_000 } });
  assert.deepEqual([done.part, done.change, done.before, done.after, done.gate], ['context.management', { key: 'summarizeChunkChars', from: 6_000, to: 12_000 }, { settings: {}, version: null }, { settings: { summarizeChunkChars: 12_000 }, version: contextVersionOf({ mode: 'v2', summarizeChunkChars: 12_000 }) }, { tasks: '/tasks', reading: 'kept', reason: 'not worse on 1 task(s)' }]);
  assert.ok(Math.abs(Date.parse(done.at) - Date.now()) < 60_000);
  assert.deepEqual(await appliedLines(home), [done], 'one line, append-only');
  // a setting already moved is moved on: the record has both
  const again = await applyPartSetting(home, proposal('summarizeChunkChars', 6_000), done.after.version, verdict());
  assert.ok(!('problem' in again));
  const second = again as PartApplied;
  assert.deepEqual([second.before.version, second.after.version, (await config(home)).contextManager.summarizeChunkChars], [done.after.version, null, 6_000]);
  assert.equal((await appliedLines(home)).length, 2);
}));

test('not applied when the setting in force is no longer the one the search read, and not over a configuration that cannot be read', () => withHome(async (home) => {
  const moved = { ...HOME_CONFIG, contextManager: { mode: 'v2', maxHandoffChars: 500 } };
  await writeFile(join(home, 'config.json'), JSON.stringify(moved, null, 2) + '\n', 'utf8');
  const refused = await applyPartSetting(home, proposal('summarizeChunkChars', 12_000), null, verdict());
  assert.deepEqual(refused, { problem: `the setting in force (settings ${contextVersionOf({ mode: 'v2', maxHandoffChars: 500 })}) is no longer the one the search read (settings null): nothing was changed` });
  assert.deepEqual(await config(home), moved, 'the file is as it was');
  await assert.rejects(readFile(join(home, 'evolution', 'parts-applied.jsonl')), 'nothing was recorded');
  // a file that cannot be parsed stops the change, as it stops every writer of the configuration
  await writeFile(join(home, 'config.json'), '{ not json', 'utf8');
  await assert.rejects(applyPartSetting(home, proposal('summarizeChunkChars', 12_000), null, verdict()), /无法解析/);
  assert.equal(await readFile(join(home, 'config.json'), 'utf8'), '{ not json');
  // no file yet is a fresh configuration
  await mkdir(join(home, 'fresh'));
  const fresh = await applyPartSetting(join(home, 'fresh'), proposal('summarizeChunkChars', 12_000), null, verdict());
  assert.ok(!('problem' in fresh));
  assert.deepEqual(await config(join(home, 'fresh')), { contextManager: { mode: 'v2', summarizeChunkChars: 12_000 } }, 'a configuration with nothing yet gets the second manager and the number');
}));

test('taken back: the number is as it was and a line says so; not twice, not over a setting changed by hand since, and not when nothing was applied', () => withHome(async (home) => {
  await writeFile(join(home, 'config.json'), JSON.stringify(HOME_CONFIG, null, 2) + '\n', 'utf8');
  assert.deepEqual(await undoPartSetting(home), { problem: 'no setting of a part was ever applied here', kind: 'none' });
  const first = (await applyPartSetting(home, proposal('summarizeChunkChars', 12_000), null, verdict())) as PartApplied;
  const second = (await applyPartSetting(home, proposal('maxHandoffChars', 4_000), first.after.version, verdict())) as PartApplied;
  const undone = await undoPartSetting(home);
  assert.ok(!('problem' in undone));
  const back = undone as { undone: PartApplied; now: PartApplied['before'] };
  assert.deepEqual([back.undone.at, back.now], [second.at, first.after], 'what the second application found in force is in force again');
  assert.deepEqual((await config(home)).contextManager, { ...HOME_CONFIG.contextManager, summarizeChunkChars: 12_000 });
  const lines = await appliedLines(home);
  assert.equal(lines.length, 3);
  assert.deepEqual([lines[2].kind, lines[2].appliedAt, lines[2].before, lines[2].after], ['undo', second.at, second.after, first.after]);
  assert.ok(Math.abs(Date.parse(lines[2].at) - Date.now()) < 60_000);
  // the one before it can be taken back too: each application is undone on its own
  const earlier = await undoPartSetting(home);
  assert.ok(!('problem' in earlier));
  assert.deepEqual((await config(home)).contextManager, HOME_CONFIG.contextManager);
  assert.match((await undoPartSetting(home) as { problem: string }).problem, /^the setting applied at .* was already taken back$/);
  // a setting changed by hand since is left alone and said so
  await writeFile(join(home, 'config.json'), JSON.stringify({ ...HOME_CONFIG, contextManager: { mode: 'v2', summarizeChunkChars: 9_000 } }, null, 2) + '\n', 'utf8');
  const third = (await applyPartSetting(home, proposal('summarizeChunkChars', 12_000), contextVersionOf({ mode: 'v2', summarizeChunkChars: 9_000 }), verdict())) as PartApplied;
  assert.equal(third.before.settings.summarizeChunkChars, 9_000);
  await writeFile(join(home, 'config.json'), JSON.stringify({ ...HOME_CONFIG, contextManager: { mode: 'v2', summarizeChunkChars: 7_000 } }, null, 2) + '\n', 'utf8');
  const byHand = await undoPartSetting(home);
  assert.match((byHand as { problem: string }).problem, /^the setting in force \(settings [0-9a-f]{8}\) is not the one applied last \(settings [0-9a-f]{8}\): nothing was changed$/);
  assert.equal((await config(home)).contextManager.summarizeChunkChars, 7_000);
}));

/* ------------------------------ after a search ------------------------------ */

test('after a search: a kept proposal is applied by the gate\'s reading, and one over a configuration that moved since the search read it is not - and why is kept on the outcome, said once', () => withHome(async (home) => {
  const s = partStandIn(() => pass());
  registerAgenticRunner(() => s.executor);
  try {
    const asked = { parts: { gate: { tasks: '/nowhere/set', maxTokens: 1_000_000 } } } as HmhConfig['evolution'];
    const proposed = (): PartOutcome => ({ status: 'proposed', reason: 'kept more on the session held out', proposal: proposal('summarizeChunkChars', 12_000), incumbent: { version: null } });
    const lines: string[] = [];
    // moved by hand between the search and the gate: the gate reads it, and nothing is written
    const moved = { ...HOME_CONFIG, contextManager: { mode: 'v2', maxHandoffChars: 500 } };
    await writeFile(join(home, 'config.json'), JSON.stringify(moved, null, 2) + '\n', 'utf8');
    const out = await gatePartProposal(home, PROVIDER, asked, { mode: 'v2' }, proposed(), (l) => lines.push(l));
    assert.deepEqual([out.status, out.gate && 'reading' in out.gate ? out.gate.reading : null, out.applied, out.notApplied], ['proposed', 'kept', undefined, `the setting in force (settings ${contextVersionOf({ mode: 'v2', maxHandoffChars: 500 })}) is no longer the one the search read (settings null): nothing was changed`]);
    assert.equal(await readFile(join(home, 'config.json'), 'utf8'), JSON.stringify(moved, null, 2) + '\n', 'the file is byte for byte as it was');
    assert.ok(!lines.some((l) => l.includes('part-evolution')), 'nothing of the step\'s line is said here: why is said once, at the end of the step');
    // as the search left it: applied - the one number, and said with the way back
    await writeFile(join(home, 'config.json'), JSON.stringify(HOME_CONFIG, null, 2) + '\n', 'utf8');
    const done = await gatePartProposal(home, PROVIDER, asked, { mode: 'v2' }, proposed(), (l) => lines.push(l));
    assert.deepEqual([done.applied?.change, (await config(home)).contextManager], [{ key: 'summarizeChunkChars', from: 6_000, to: 12_000 }, { ...HOME_CONFIG.contextManager, summarizeChunkChars: 12_000 }]);
    assert.deepEqual(lines.filter((l) => l.includes('part-evolution')), [`  part-evolution applied: summarizeChunkChars 6000 -> 12000 (settings the defaults -> settings ${contextVersionOf({ mode: 'v2', summarizeChunkChars: 12_000 })}); hmh evolve --undo-part takes it back`]);
    assert.equal((await appliedLines(home)).length, 1);
  } finally { registerAgenticRunner(null); }
}));
