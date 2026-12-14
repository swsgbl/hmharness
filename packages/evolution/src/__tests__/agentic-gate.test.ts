/**
 * The agentic gate of a proposal's own task (agentic-gate.ts), on an executor
 * that stands in for the driver: the pairs it makes, the pair it takes again
 * whole when a side is lost, the budget it stops at, and what it dares to say
 * with the few pairs it has.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { AGENTIC_MAX_ATTEMPTS, GATE_NOT_SET, GATE_NO_RUNNER, carriedGateOf, judgeCarriedTask, registerAgenticRunner, type AgenticExecutor, type AgenticGateOptions, type AgenticRunOutcome } from '../agentic-gate.ts';
import type { ProviderConfig } from '@hmharness/kernel';

const READY = { id: 'a-task', dir: '/nowhere/a-task', expect: { truth: 1, visible: 1 } };
const pass = (tokens = 100): AgenticRunOutcome => ({ passed: true, tokens, fault: null, reason: 'final' });
const fail = (tokens = 100): AgenticRunOutcome => ({ passed: false, tokens, fault: null, reason: 'final' });
const fault = (kind: 'provider' | 'instrument', tokens = 10): AgenticRunOutcome => ({ passed: null, tokens, fault: kind, reason: kind === 'provider' ? 'the provider refused' : 'the judge could not read' });

/** An executor with the task ready and a queue of what each run returns, in the order the gate asks. */
function standIn(queue: AgenticRunOutcome[], ready: AgenticExecutor['prepare'] = async () => READY) {
  const calls: Array<[string, number]> = [];
  const executor: AgenticExecutor = {
    prepare: ready,
    run: async ({ arm, attempt }) => {
      calls.push([arm, attempt]);
      const next = queue.shift();
      assert.ok(next, `run ${calls.length} (${arm}, attempt ${attempt}) was not scripted`);
      return next!;
    },
  };
  return { calls, executor };
}
const gate = (queue: AgenticRunOutcome[], opts: Partial<AgenticGateOptions> = {}, ready?: AgenticExecutor['prepare']) => judgeCarriedTask({ ok: true }, 'a-skill', standIn(queue, ready).executor, { maxTokens: 1_000_000, ...opts });
/** the queue of `n` pairs whose control side fails and evolved side passes - or the other way round */
const oneSided = (n: number, evolvedPasses: boolean): AgenticRunOutcome[] => Array.from({ length: n }, () => (evolvedPasses ? [fail(), pass()] : [pass(), fail()])).flat();

test('a task the controls refuse is not run, and the reason is given', async () => {
  const s = standIn([], async () => ({ problem: 'task.md says nothing; files is empty' }));
  const lines: string[] = [];
  const r = await judgeCarriedTask({ md: '' }, 'a-skill', s.executor, { maxTokens: 1_000_000 }, (l) => lines.push(l));
  assert.deepEqual([r.refused, r.verdict, s.calls.length], ['task.md says nothing; files is empty', null, 0]);
  assert.deepEqual(lines, ['  the task "a-skill" carries is not run: task.md says nothing; files is empty']);
});

test('every pair for the candidate, six of them: "better" - and every pair against it: "worse"', async () => {
  const better = await gate(oneSided(6, true));
  assert.equal(better.refused, null);
  assert.deepEqual([better.verdict!.reading, better.verdict!.task, better.verdict!.repeats, better.verdict!.paired.trials, better.verdict!.paired.better, better.verdict!.paired.worse, better.verdict!.paired.regression, better.verdict!.tokens, better.verdict!.faults], ['better', 'a-task', 6, 6, 6, 0, false, 1200, { provider: 0, instrument: 0 }]);
  assert.equal(better.verdict!.reason, '0 pairs worse against 6 better, one-sided p = 1.000 over 6 pairs');
  const worse = await gate(oneSided(6, false));
  assert.deepEqual([worse.verdict!.reading, worse.verdict!.paired.worse, worse.verdict!.paired.regression], ['worse', 6, true]);
  // the control side is asked first, then the evolved side, once each
  const s = standIn(oneSided(2, true));
  await judgeCarriedTask({}, 'a-skill', s.executor, { maxTokens: 1_000_000, repeats: 2 });
  assert.deepEqual(s.calls, [['control', 0], ['evolved', 0], ['control', 0], ['evolved', 0]]);
});

test('pairs split both ways, or too few of them: no verdict, said as too few to judge either way', async () => {
  const split = await gate([...oneSided(3, true), ...oneSided(3, false)]);
  assert.deepEqual([split.verdict!.reading, split.verdict!.paired.trials, split.verdict!.paired.better, split.verdict!.paired.worse], ['no verdict', 6, 3, 3]);
  // the one-sided tail of "3 or more worse out of 6" is (20 + 15 + 6 + 1) / 64
  assert.match(split.verdict!.reason, /^3 pairs worse against 3 better, one-sided p = 0\.656 over 6 pairs - too few pairs to judge either way$/);
  // four pairs all against it is not the registered error rate (1/16 > 0.05); five is
  const four = await gate(oneSided(4, false), { repeats: 4 });
  assert.deepEqual([four.verdict!.reading, four.verdict!.paired.p], ['no verdict', 0.0625]);
  const five = await gate(oneSided(5, false), { repeats: 5 });
  assert.deepEqual([five.verdict!.reading, five.verdict!.paired.p, five.verdict!.paired.weak === undefined], ['worse', 0.03125, false], 'and it says how few pairs it had');
});

test('a side a provider fault loses takes its pair again whole: the side that passed on the lost attempt is not kept', async () => {
  const s = standIn([fault('provider'), pass(), fail(), pass(), ...oneSided(5, true)]);
  const lines: string[] = [];
  const r = await judgeCarriedTask({}, 'a-skill', s.executor, { maxTokens: 1_000_000 }, (l) => lines.push(l));
  assert.deepEqual(s.calls.slice(0, 4), [['control', 0], ['evolved', 0], ['control', 1], ['evolved', 1]], 'both sides again on the next attempt');
  assert.equal(s.calls.length, 14, 'the pass of the lost attempt is not a pair');
  assert.deepEqual([r.verdict!.reading, r.verdict!.paired.trials, r.verdict!.paired.better, r.verdict!.faults.provider, r.verdict!.tokens], ['better', 6, 6, 1, 1310]);
  assert.match(lines.at(-1)!, /"a-task": better - 0 pairs worse against 6 better.*; 1310 tokens, 1 provider fault\(s\), 0 instrument fault\(s\)$/);
});

test('the budget is read before every run: the run that would start at or past it is not started', async () => {
  const s = standIn([pass(40), pass(40), pass(40), pass(40)]);
  const r = await judgeCarriedTask({}, 'a-skill', s.executor, { maxTokens: 100, repeats: 3 });
  assert.deepEqual([s.calls.length, r.verdict!.tokens], [3, 120], 'stopped after the run that crossed it: it is a cap read before a run, not a meter');
  assert.deepEqual([r.verdict!.reading, r.verdict!.paired.trials], ['not measured', 1], 'the pair that was done before the stop is on record, and reads nothing');
  assert.equal(r.verdict!.reason, 'the token budget (100) was reached before evolved run 2 of "a-task"');
});

test('an instrument fault stops the gate at once and is counted on its own', async () => {
  const s = standIn([pass(), fault('instrument', 0)]);
  const r = await judgeCarriedTask({}, 'a-skill', s.executor, { maxTokens: 1_000_000 });
  assert.deepEqual([s.calls.length, r.verdict!.reading, r.verdict!.faults, r.verdict!.tokens], [2, 'not measured', { provider: 0, instrument: 1 }, 100]);
  assert.equal(r.verdict!.reason, 'evolved run 1 of "a-task" was an instrument fault: the judge could not read');
});

test('a pair the provider keeps losing is given up after the last attempt, and too many lost pairs are no reading', async () => {
  // pair 1: the control side lost on every attempt (the evolved side still runs each time); pair 2: judged
  const s = standIn([fault('provider'), pass(), fault('provider'), pass(), fault('provider'), pass(), fail(), pass()]);
  const r = await judgeCarriedTask({}, 'a-skill', s.executor, { maxTokens: 1_000_000, repeats: 2 });
  assert.equal(s.calls.length, 2 * AGENTIC_MAX_ATTEMPTS + 2);
  assert.deepEqual([r.verdict!.reading, r.verdict!.paired.trials, r.verdict!.faults.provider], ['not measured', 1, 3]);
  assert.equal(r.verdict!.reason, '1 of 2 pairs of "a-task" were lost (3 to the provider): too few pairs to read');
});

test('runs an arm: six unless given, never fewer than two or more than six', async () => {
  assert.deepEqual([(await gate(oneSided(10, true), { repeats: 10 })).verdict!.repeats, (await gate(oneSided(2, true), { repeats: 1 })).verdict!.repeats, (await gate(oneSided(6, true))).verdict!.repeats], [6, 2, 6]);
});

test('the budget is "at or past": the run that would start exactly on it is not started', async () => {
  const s = standIn([pass(40), pass(40), pass(40), pass(40)]);
  const r = await judgeCarriedTask({}, 'a-skill', s.executor, { maxTokens: 80, repeats: 3 });
  assert.deepEqual([s.calls.length, r.verdict!.tokens], [2, 80]);
  assert.equal(r.verdict!.reason, 'the token budget (80) was reached before control run 2 of "a-task"');
});

test('a side that came back with no verdict and no fault is no side: the pair is taken again whole, and it is not counted as a fault', async () => {
  const none: AgenticRunOutcome = { passed: null, tokens: 7, fault: null, reason: 'no verdict' };
  const s = standIn([none, pass(), fail(), pass(), fail(), pass()]);
  const r = await judgeCarriedTask({}, 'a-skill', s.executor, { maxTokens: 1_000_000, repeats: 2 });
  // the pass of the attempt that had no control side is not a pair; both pairs were then judged for the candidate - and two are too few to call it better
  assert.deepEqual([s.calls.length, r.verdict!.reading, r.verdict!.paired.trials, r.verdict!.paired.better, r.verdict!.faults, r.verdict!.tokens], [6, 'no verdict', 2, 2, { provider: 0, instrument: 0 }, 507]);
});

test('a pair is given up only after the third attempt: lost three times it is lost, judged on the third it is a pair', async () => {
  /** an executor whose control side fails the first `faults` times it is asked, and passes ever after */
  const flaky = (faults: number) => {
    const calls: string[] = [];
    let left = faults;
    const executor: AgenticExecutor = {
      prepare: async () => READY,
      run: async ({ arm, attempt }) => {
        calls.push(`${arm} ${attempt}`);
        if (arm === 'control' && left > 0) { left--; return fault('provider'); }
        return pass();
      },
    };
    return { calls, executor };
  };
  const lost = flaky(3);
  const r = await judgeCarriedTask({}, 'a-skill', lost.executor, { maxTokens: 1_000_000, repeats: 2 });
  assert.deepEqual(lost.calls.slice(0, 8), ['control 0', 'evolved 0', 'control 1', 'evolved 1', 'control 2', 'evolved 2', 'control 0', 'evolved 0'], 'three attempts, both sides each, before the pair is given up; then the next pair from its first');
  assert.deepEqual([r.verdict!.reading, r.verdict!.paired.trials, r.verdict!.faults.provider], ['not measured', 1, 3], 'the second pair was judged; one of two lost is too many to read');
  const third = flaky(2);
  const s = await judgeCarriedTask({}, 'a-skill', third.executor, { maxTokens: 1_000_000, repeats: 2 });
  assert.deepEqual([third.calls.length, s.verdict!.reading, s.verdict!.paired.trials, s.verdict!.faults.provider], [8, 'no verdict', 2, 2], 'judged on the third attempt, and the next pair too - two pairs are too few to call it either way');
});

test('a pair given up is one pair fewer to read: four of five still read; a fifth of the pairs lost is not yet too many', async () => {
  // pair 1: the control side lost on every attempt; pairs 2 to 5: judged for the candidate - four pairs, and four are too few to call it better
  const s = standIn([fault('provider'), fail(), fault('provider'), fail(), fault('provider'), fail(), ...oneSided(4, true)]);
  const r = await judgeCarriedTask({}, 'a-skill', s.executor, { maxTokens: 1_000_000, repeats: 5 });
  assert.deepEqual([s.calls.length, r.verdict!.reading, r.verdict!.paired.trials, r.verdict!.paired.better, r.verdict!.faults.provider], [14, 'no verdict', 4, 4, 3]);
  assert.equal(r.verdict!.reason, '0 pairs worse against 4 better, one-sided p = 1.000 over 4 pairs - too few pairs to judge either way');
});

test('the gate as the config asks for it: off without the setting, off without a runner, on with both; a setting that cannot be read is an error', () => {
  const provider = { baseUrl: 'http://x', model: 'm', apiKey: 'k' } as ProviderConfig;
  const asked: Array<[string, ProviderConfig]> = [];
  const executor: AgenticExecutor = { prepare: async () => READY, run: async () => pass() };
  registerAgenticRunner((home, p) => { asked.push([home, p]); return executor; });
  assert.deepEqual(carriedGateOf({}, '/h', provider), { off: GATE_NOT_SET }, 'nothing asked');
  assert.deepEqual(carriedGateOf({ evolution: { autoPatch: true } }, '/h', provider), { off: GATE_NOT_SET });
  const on = carriedGateOf({ evolution: { agenticGate: { maxTokens: 1_000_000, repeats: 4 } } }, '/a-home', provider);
  assert.ok('executor' in on);
  assert.deepEqual([on.executor === executor, on.maxTokens, on.repeats, asked], [true, 1_000_000, 4, [['/a-home', provider]]], 'the runner is asked with the home and the provider');
  const bare = carriedGateOf({ evolution: { agenticGate: { maxTokens: 500 } } }, '/h', provider);
  assert.ok('executor' in bare);
  assert.equal('repeats' in bare, false, 'no repeats given: the gate takes its own');
  for (const bad of [0, -5, 1.5, Number.NaN]) assert.throws(() => carriedGateOf({ evolution: { agenticGate: { maxTokens: bad } } }, '/h', provider), /evolution\.agenticGate\.maxTokens must be a whole number of tokens above 0/, String(bad));
  assert.throws(() => carriedGateOf({ evolution: { agenticGate: { maxTokens: 500, repeats: 2.5 } } }, '/h', provider), /evolution\.agenticGate\.repeats must be a whole number/);
  // a runner that has nothing for a home, or no runner at all: off, said so
  registerAgenticRunner(() => null);
  assert.deepEqual(carriedGateOf({ evolution: { agenticGate: { maxTokens: 500 } } }, '/h', provider), { off: GATE_NO_RUNNER });
  registerAgenticRunner(null);
  assert.deepEqual(carriedGateOf({ evolution: { agenticGate: { maxTokens: 500 } } }, '/h', provider), { off: GATE_NO_RUNNER });
});
