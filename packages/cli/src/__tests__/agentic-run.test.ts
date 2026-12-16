/**
 * The two arms of the pre-registered evaluation as a product: what a run
 * directory says, where an interrupted evaluation stands, and the two stages
 * run in order (stage 3.4 of the self-evolution plan, third of five).
 *
 * The stages are run here against a driver that stands in for the real one
 * (it answers by a rule and remembers every call), so the order, the retries,
 * the stop and the resume can be read without a process. The real driver is
 * used where it matters: once on its own, once through stage 0.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { isolationOf, loadAgenticTask, type checkTaskSet, type TaskSetCheck } from '@hmharness/evaluation';
import { schedule, type PlannedRun } from '@hmharness/evolution';
import { DRIVER, LOADER, driverExecutor, faultOf, fingerprint, nullArmOf, outcomeOf, PROVIDER_WAIT_S, providerOf, reportText, runAgentic, spentOf, standingOf, startDriver, type ExecRequest, type Outcome, type RunLine, type RunReport } from '../agentic-run.ts';
import { validTask } from './agentic-fixture.ts';
import { scriptedWorker } from './scripted-worker.ts';

const KEY = 'SENTINEL-NOT-A-REAL-KEY-7f3a9c';

const withRoot = async <T>(fn: (root: string) => Promise<T>): Promise<T> => {
  const root = mkdtempSync(join(tmpdir(), 'hmh-agentic-run-'));
  try { return await fn(root); } finally { rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
};
/** `needles` as one pattern for a command line, written so that it does not
 *  match the text of the query that carries it (a class of one letter is not
 *  that letter, as text). */
const pattern = (...needles: string[]): string => needles.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/.$/, '[$&]')).join('|');
/** How many processes carry one of `needles` on their command line; a query never counts itself. */
const processes = (...needles: string[]): number => {
  if (process.platform === 'win32') {
    const r = spawnSync('powershell', ['-NoProfile', '-Command', `@(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match '${pattern(...needles)}' }).Count`], { encoding: 'utf8', windowsHide: true });
    return Number((r.stdout || '').trim() || 0);
  }
  const r = spawnSync('ps', ['-eo', 'args'], { encoding: 'utf8' });
  return (r.stdout || '').split('\n').filter((l) => needles.some((n) => l.includes(n))).length;
};
/** Waits until the count reads `want`; the last reading is what comes back. */
const processesBecome = async (needles: readonly string[], want: number, ms = 20_000): Promise<number> => {
  const until = Date.now() + ms;
  for (let n = processes(...needles); n !== want && Date.now() < until; n = processes(...needles)) await new Promise((r) => setTimeout(r, 500));
  return processes(...needles);
};
/** Stops every process that carries one of `needles` - what a test of this file started, and nothing else. */
const stopThem = (...needles: string[]): void => {
  if (process.platform === 'win32') spawnSync('powershell', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match '${pattern(...needles)}' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`], { windowsHide: true });
  else for (const n of needles) spawnSync('pkill', ['-f', n]);
};
const IDS = Array.from({ length: 12 }, (_, i) => `t${String(i + 1).padStart(2, '0')}`);
/** the controls' verdict without running them: every task valid, one truth test and one visible test */
const fakeControls = (root: string, ids: readonly string[] = IDS): TaskSetCheck[] => ids.map((id) => ({
  dir: validTask(join(root, 'tasks'), id), id, ok: true, problem: null,
  controls: { ok: true, expect: { truth: 1, visible: 1 }, problems: [], reference: null as never, setup: null as never, alternate: null as never },
}));
const fakeCheck = (root: string): typeof checkTaskSet => async () => fakeControls(root);

interface Call { task: string; arm: string; run: number; attempt: number; stage: number; runDir: string }
const judged = (passed: boolean, tokens: number | null): Outcome => ({ kind: 'judged', passed, reason: 'final', tokens, judge: { outcome: passed ? 'pass' : 'fail', reason: passed ? 'ok' : 'assertion', truthPass: passed ? 1 : 0, truthTotal: 1, visiblePass: 1, visibleTotal: 1 }, confined: 0, durationMs: 1, compactions: 0 });
/** the control arm's answer in stage 1: it passes on t07..t12 and on nothing before them */
const controlPass = (task: string): boolean => Number(task.slice(1)) > 6;
/** A driver that stands in for the real one: it answers by `rule` when the rule has something to say, else - in stage 0 the control arm passes its last two runs, in stage 1 the evolved arm always passes and the control arm passes on the second half of the tasks. */
function fakeDriver(rule: (c: Call) => Outcome | undefined = () => undefined) {
  const calls: Call[] = [];
  const execute = async (req: ExecRequest): Promise<Outcome> => {
    const c: Call = { task: req.task.meta.id, arm: req.arm, run: req.run, attempt: req.attempt, stage: req.stage, runDir: req.runDir };
    calls.push(c);
    const said = rule(c);
    if (said) return said;
    if (req.stage === 0) return judged(req.run >= 3, 50);
    return req.arm === 'evolved' ? judged(true, 100) : judged(controlPass(c.task), 200);
  };
  return { calls, execute };
}
const lines = (out: string): RunLine[] => readFileSync(join(out, 'runs.jsonl'), 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as RunLine);
type Note = (string | number | boolean | null | undefined)[];
const say = (l: RunLine): Note => [l.arm, l.attempt, l.passed === null ? l.fault : l.passed];
const of = (all: readonly RunLine[], q: { task: string; run: number }): Note[] => all.filter((l) => l.task === q.task && l.run === q.run).map(say);
/** the published order of stage 1 for the twelve tasks, and where each side's turn is in it */
const PLAN: readonly PlannedRun[] = schedule(IDS, 5, 11);
const turn = (task: string, run: number, arm: string): number => PLAN.findIndex((q) => q.task === task && q.run === run && q.arm === arm);
/** the one config file, with things in it that must not be read */
const configOf = (root: string, provider: object): string => { const p = join(root, 'provider.json'); writeFileSync(p, JSON.stringify({ provider, autoEvolveEvery: 3, mcpServers: { x: { command: 'never-started' } } })); return p; };
const PROVIDER = { baseUrl: 'http://127.0.0.1:1/v1', apiKey: KEY, model: 'm' };
/** a directory of one skill, where an arm's skills go: the folder inside carries the skill's own name */
const skillsAt = (root: string, name = 'arm-skills', skill = 'tip'): string => {
  const dir = join(root, name);
  mkdirSync(join(dir, skill), { recursive: true });
  writeFileSync(join(dir, skill, 'SKILL.md'), `---\nname: ${skill}\ndescription: how to greet\n---\nA space after Hello, never a comma.\n`);
  return dir;
};

/* ------------------------------ read from a run directory ------------------------------ */

test('whose fault a broken run is: the kernel\'s words for a provider that kept failing, anything else the instrument\'s', () => {
  assert.equal(faultOf('Error: provider: failed after 6 attempts (https://example.invalid/v1): fetch failed\n    at chat'), 'provider');
  assert.equal(faultOf('Error: provider: response had no choices\n    at chat'), 'provider');
  assert.equal(faultOf('Error: provider: HTTP 401: {"error":"bad key"}\n    at chat'), 'instrument', 'a key the provider refuses is not repaired by running again');
  assert.equal(faultOf('TypeError: cannot read properties of undefined'), 'instrument');
});

test('the provider an explicit config names for chat - the routed one when it has an address, else the top-level one; nothing else from the file', () => {
  const legacy = { baseUrl: 'https://legacy.invalid/v1', apiKey: 'k', model: 'old' };
  assert.deepEqual(providerOf(JSON.stringify({ provider: legacy })), legacy);
  const routed = { baseUrl: 'https://routed.invalid/v1', apiKey: 'k2', model: 'new' };
  assert.deepEqual(providerOf(JSON.stringify({ provider: legacy, providers: { a: routed }, routing: { chat: 'a' } })), routed, 'routing.chat names the provider');
  assert.deepEqual(providerOf(JSON.stringify({ provider: legacy, providers: { a: { model: 'no-address' } }, routing: { chat: 'a' } })), legacy, 'a routed provider without an address is not one');
  assert.equal(providerOf(JSON.stringify({ providers: { a: routed } })), null, 'a named provider nobody routes to is not the chat provider');
  assert.deepEqual(providerOf('\uFEFF' + JSON.stringify({ provider: legacy })), legacy, 'a byte-order mark is ignored');
  for (const text of ['{}', 'null', '[]', '"text"', '{"provider":{"model":"m"}}', '{"provider":{"baseUrl":"https://x.invalid"}}']) assert.equal(providerOf(text), null, text);
  assert.throws(() => providerOf('{ not json'), 'a file that cannot be parsed stops the evaluation before anything is run');
  assert.deepEqual(Object.keys(providerOf(JSON.stringify({ provider: legacy, autoEvolveEvery: 3 })) ?? {}), ['baseUrl', 'apiKey', 'model'], 'only the provider comes out');
});

test('what a run directory says: a broken run first, then the fence, then the time limit, and only then the judge', async () => {
  const base = { task: 't', reason: 'final', timedOut: false, text: '', turns: 1, toolUses: 1, toolsUsed: [], usage: { promptTokens: 30, completionTokens: 12 }, durationMs: 5, confined: 0, oobWrites: 0, childOobWrites: 0, traceMalformed: 0, model: 'm', maxTurns: 8, tools: [], envCleared: [] };
  const result = (over: object): string => JSON.stringify({ ...base, ...over });
  const pass = { outcome: 'pass', reason: 'ok', truthPass: 1, truthTotal: 1, visiblePass: 1, visibleTotal: 1, failed: [], general: [] } as never as ReturnType<() => import('@hmharness/evaluation').JudgeResult>;
  let asked = 0;
  const judge = (): typeof pass => { asked++; return pass; };

  assert.deepEqual(await outcomeOf({ result: null, error: 'Error: provider: failed after 6 attempts (u): fetch failed\n  at x' }, judge), { kind: 'fault', fault: 'provider', why: 'the provider failed', error: 'Error: provider: failed after 6 attempts (u): fetch failed' });
  assert.deepEqual(await outcomeOf({ result: null, error: 'TypeError: boom\n  at y' }, judge), { kind: 'fault', fault: 'instrument', why: 'the run broke', error: 'TypeError: boom' });
  assert.deepEqual(await outcomeOf({ result: result({ reason: 'final' }), error: 'TypeError: boom' }, judge), { kind: 'fault', fault: 'instrument', why: 'the run broke', error: 'TypeError: boom' }, 'when both are there the error record wins');
  assert.deepEqual(await outcomeOf({ result: null, error: null }, judge), { kind: 'fault', fault: 'instrument', why: 'the driver ended without a result and without an error record' });
  assert.deepEqual(await outcomeOf({ result: '{not json', error: null }, judge), { kind: 'fault', fault: 'instrument', why: 'the result cannot be read' });
  assert.deepEqual(await outcomeOf({ result: result({ oobWrites: 1 }), error: null }, judge), { kind: 'fault', fault: 'instrument', why: 'a write landed outside the run directory' });
  assert.deepEqual(await outcomeOf({ result: result({ childOobWrites: 2 }), error: null }, judge), { kind: 'fault', fault: 'instrument', why: 'a write landed outside the run directory' });
  assert.deepEqual(await outcomeOf({ result: result({ oobWrites: null, childOobWrites: null, traceMalformed: 1 }), error: null }, judge), { kind: 'fault', fault: 'instrument', why: 'the trace of writes outside the run is not whole' });
  assert.deepEqual(await outcomeOf({ result: result({ timedOut: true, reason: 'timeout' }), error: null }, judge), { kind: 'judged', passed: false, reason: 'timeout', tokens: 42, judge: null, confined: 0, durationMs: 5, compactions: 0 }, 'a run that ran out of the task\'s time is a failure, and is not judged');
  assert.deepEqual(await outcomeOf({ result: result({ timedOut: true, reason: 'interrupted' }), error: null }, judge), { kind: 'judged', passed: false, reason: 'timeout', tokens: 42, judge: null, confined: 0, durationMs: 5, compactions: 0 }, 'the task\'s clock stopping a model call mid-way is the same failure');
  assert.deepEqual(await outcomeOf({ result: result({ timedOut: false, reason: 'timeout' }), error: null }, judge), { kind: 'judged', passed: false, reason: 'timeout', tokens: 42, judge: null, confined: 0, durationMs: 5, compactions: 0 }, 'and a record that only says "timeout" is read the same: the word is not judged');
  assert.deepEqual(await outcomeOf({ result: result({ reason: 'interrupted' }), error: null }, judge), { kind: 'fault', fault: 'instrument', why: 'the run was stopped before it ended' }, 'stopped by anything else: no reading - the workspace it half-finished is not judged');
  assert.equal(asked, 0, 'none of that reached the judge');
  assert.deepEqual(await outcomeOf({ result: result({ confined: 2 }), error: null }, () => ({ ...pass, outcome: 'harness' })), { kind: 'fault', fault: 'instrument', why: 'the judge could not read the run: ok' }, 'a judge that cannot read is the instrument\'s fault');
  const ok = await outcomeOf({ result: result({ reason: 'turn-valve', confined: 1 }), error: null }, judge);
  assert.deepEqual(ok, { kind: 'judged', passed: true, reason: 'turn-valve', tokens: 42, judge: { outcome: 'pass', reason: 'ok', truthPass: 1, truthTotal: 1, visiblePass: 1, visibleTotal: 1 }, confined: 1, durationMs: 5, compactions: 0 }, 'the truth is the workspace: a run that never said done is judged all the same, and its refusals are kept');
  assert.deepEqual(await outcomeOf({ result: result({ usage: null }), error: null }, () => ({ ...pass, outcome: 'fail' })), { kind: 'judged', passed: false, reason: 'final', tokens: null, judge: { outcome: 'fail', reason: 'ok', truthPass: 1, truthTotal: 1, visiblePass: 1, visibleTotal: 1 }, confined: 0, durationMs: 5, compactions: 0 }, 'no usage is no number, not zero');
  // how many compactions the run's context manager made is read with the run; a record that does not say has none
  const counted = await outcomeOf({ result: result({ compactions: 3 }), error: null }, judge);
  assert.equal(counted.kind === 'judged' ? counted.compactions : null, 3);
});

test('where a run of stage 0 stands: judged, void, or to be run from the first attempt that has no record', () => {
  const line = (over: object): RunLine => ({ task: 't01', arm: 'control', run: 0, attempt: 0, stage: 0, passed: false, dir: 'runs/x', ...over }) as RunLine;
  const key = { stage: 0 as const, task: 't01', arm: 'control' as const, run: 0 };
  assert.deepEqual(standingOf([], key), { done: false, nextAttempt: 0 });
  assert.deepEqual(standingOf([line({ task: 't02', passed: true }), line({ run: 1, passed: true }), line({ stage: 1, passed: true }), line({ arm: 'evolved', passed: true })], key), { done: false, nextAttempt: 0 }, 'another task, another run, another stage, the other arm - judged or not - do not count');
  assert.deepEqual(standingOf([line({ passed: true })], key), { done: true, nextAttempt: 0 }, 'judged: not run again');
  assert.deepEqual(standingOf([line({ passed: null, fault: 'provider' }), line({ attempt: 1, passed: true })], key), { done: true, nextAttempt: 0 }, 'lost once and then judged: judged');
  assert.deepEqual(standingOf([line({ passed: null, fault: 'provider' })], key), { done: false, nextAttempt: 1 }, 'a provider\'s fault: run again from the next attempt');
  assert.deepEqual(standingOf([line({ passed: null, fault: 'provider' }), line({ passed: null, fault: 'provider', attempt: 1 }), line({ passed: null, fault: 'provider', attempt: 2 })], key), { done: true, nextAttempt: 3 }, 'three lost to the provider: void, and it stays void');
  assert.deepEqual(standingOf([line({ passed: null, fault: 'instrument' })], key), { done: false, nextAttempt: 1 }, 'the instrument\'s fault: repaired first, then the next attempt');
  assert.deepEqual(standingOf([line({ passed: null, fault: 'instrument' }), line({ passed: null, fault: 'instrument', attempt: 1 }), line({ passed: null, fault: 'provider', attempt: 2 })], key), { done: true, nextAttempt: 3 }, 'three attempts are three attempts, whoever lost them');
});

test('what stage 0 cost, as the records stand: runs judged, what a run cost in the middle, and what each stage spent', () => {
  const line = (stage: 0 | 1, passed: boolean | null, tokens?: number | null): RunLine => ({ task: 't', run: 0, arm: 'control', attempt: 0, stage, passed, dir: 'runs/x', ...(tokens !== undefined ? { tokens } : {}) }) as RunLine;
  assert.deepEqual(nullArmOf([]), { runs: 0, median: null });
  assert.deepEqual(nullArmOf([line(0, true, 100), line(0, false, 10), line(0, true, 30), line(0, false, 20)]), { runs: 4, median: 25 }, 'an even count takes the middle two');
  assert.deepEqual(nullArmOf([line(0, true, 100), line(0, false, 10), line(0, true, 30)]), { runs: 3, median: 30 }, 'the middle, not the mean: one long run does not move it');
  assert.deepEqual(nullArmOf([line(0, true, null), line(0, false), line(0, null, 900)]), { runs: 2, median: null }, 'a run that reported nothing is a run with no price; a lost one is no run at all');
  assert.deepEqual(nullArmOf([line(1, true, 5)]), { runs: 0, median: null }, "stage 1's runs are not the null arm's on record");
  assert.deepEqual(spentOf([line(0, true, 100), line(0, null, 7), line(0, true, null), line(1, false, 3), line(1, true)]), { stage0: 107, stage1: 3 }, "a lost run's tokens were spent all the same; nothing reported adds nothing");
});

test('the report in lines a person can read', () => {
  const evaluation = {
    stage0: null as never, measured: ['t01'], notMeasured: [{ task: 't02', pairs: 0, void: 3 }], voidPairs: 3,
    primary: { pairs: 5, better: 5, worse: 0, same: 0, void: 0, benefit: 0.03125, harm: 1, verdict: 'better' as const },
    effect: { pairs: 5, evolvedRate: 1, controlRate: 0, difference: 1, interval: { low: 1, high: 1 } },
    cost: { evolvedRuns: 5, controlRuns: 0, evolvedMedian: 100, controlMedian: null, ratio: null, interval: null },
    proxy: null, deviations: ['the proxy endpoint (the single-shot bench on each arm) was not run'],
  };
  const text = reportText({
    stage0: { tasks: [{ task: 't01', passes: 2, runs: 5, rate: 0.4, shrunk: 0.43, class: 'middle' }], headroom: { passRate: 0.4, upperBound: 0.6, headroom: 0.4, enough: true }, kept: ['t01'], runs: 5, verdict: 'run', reason: '1 task enters stage 1 with 5 runs each arm' },
    evaluation, secondCount: [], stopped: null, runsDone: 65, instrumentFaults: 0, spent: { stage0: 500, stage1: 18200 }, nullArm: { runs: 10, median: 50 },
  });
  assert.equal(text, [
    'stage 0: 1 task enters stage 1 with 5 runs each arm',
    '  t01: 2/5 (middle)',
    '  headroom 40.0% (the null arm\'s upper bound 0.600 over 5 runs)',
    '  spent so far: 500 tokens in stage 0, 18200 in stage 1',
    '  the null arm: 10 runs judged, median 50 tokens a run',
    '  stage 1 at that price: about 500 tokens (5 on each arm of 1 task, if the evolved arm costs what the null arm does)',
    'stage 1: better (benefit 0.0313, harm 1.0000; 5 pairs: 5 better, 0 worse, 0 same)',
    '  evolved 100.0% against control 0.0%: difference 100.0%, 95% interval 100.0% to 100.0%',
    '  measured: 1 task; not measured: t02 (0 pairs, 3 void); void pairs: 3',
    '  cost: median tokens 100 evolved against ? control (ratio ?) - reported, not judged',
    '  deviations:',
    '    the proxy endpoint (the single-shot bench on each arm) was not run',
    '  second count: agrees',
    '  instrument faults on record: 0 - listed, not counted as failures',
    'done: 65 runs started by this call',
  ].join('\n'));
  assert.equal(reportText({ stage0: null, evaluation: null, secondCount: [], stopped: 't01 control run 3: the driver did not end', runsDone: 1, instrumentFaults: 1, spent: { stage0: 150, stage1: 0 }, nullArm: { runs: 3, median: null } }), [
    'stage 0 did not finish',
    '  spent so far: 150 tokens in stage 0, 0 in stage 1',
    '  the null arm: 3 runs judged, median ? tokens a run',
    '  instrument faults on record: 1 - listed, not counted as failures',
    'STOPPED: t01 control run 3: the driver did not end',
  ].join('\n'), 'no median, no price: nothing is guessed');
  const reading = { tasks: [{ task: 't01', passes: 2, runs: 5, rate: 0.4, shrunk: 0.43, class: 'middle' as const }], headroom: { passRate: 0.4, upperBound: 0.6, headroom: 0.4, enough: true }, kept: ['t01', 't02'], runs: 5, verdict: 'run' as const, reason: '2 tasks enter stage 1 with 5 runs each arm' };
  assert.equal(reportText({ stage0: reading, evaluation: null, secondCount: [], stopped: null, runsDone: 1, instrumentFaults: 0, spent: { stage0: 500, stage1: 18200 }, nullArm: { runs: 1, median: 40 } }), [
    'stage 0: 2 tasks enter stage 1 with 5 runs each arm',
    '  t01: 2/5 (middle)',
    "  headroom 40.0% (the null arm's upper bound 0.600 over 5 runs)",
    '  spent so far: 500 tokens in stage 0, 18200 in stage 1',
    '  the null arm: 1 run judged, median 40 tokens a run',
    '  stage 1 at that price: about 800 tokens (5 on each arm of 2 tasks, if the evolved arm costs what the null arm does)',
    '  instrument faults on record: 0 - listed, not counted as failures',
    'done: 1 run started by this call',
  ].join('\n'), 'both arms, every kept task, the runs a task was given, at the null arm\'s middle price');
  const priced = (stage0: RunReport['stage0'], nullArm: { runs: number; median: number | null }): boolean => reportText({ stage0, evaluation: null, secondCount: [], stopped: null, runsDone: 0, instrumentFaults: 0, spent: { stage0: 0, stage1: 0 }, nullArm }).includes('stage 1 at that price');
  assert.deepEqual([priced({ ...reading, runs: 5 }, { runs: 0, median: null }), priced({ ...reading, runs: 0 }, { runs: 1, median: 40 })], [false, false], 'no middle price, or no runs given: nothing is guessed');
  assert.equal(reportText({ stage0: null, evaluation, secondCount: ['2 pairs, the report says 5'], stopped: null, runsDone: 1, instrumentFaults: 0, spent: { stage0: 500, stage1: 18200 }, nullArm: { runs: 10, median: 50 } }), [
    'stage 0 did not finish',
    '  spent so far: 500 tokens in stage 0, 18200 in stage 1',
    '  the null arm: 10 runs judged, median 50 tokens a run',
    'stage 1: better (benefit 0.0313, harm 1.0000; 5 pairs: 5 better, 0 worse, 0 same)',
    '  evolved 100.0% against control 0.0%: difference 100.0%, 95% interval 100.0% to 100.0%',
    '  measured: 1 task; not measured: t02 (0 pairs, 3 void); void pairs: 3',
    '  cost: median tokens 100 evolved against ? control (ratio ?) - reported, not judged',
    '  deviations:',
    '    the proxy endpoint (the single-shot bench on each arm) was not run',
    '  SECOND COUNT DIFFERS:',
    '    2 pairs, the report says 5',
    '  instrument faults on record: 0 - listed, not counted as failures',
    'done: 1 run started by this call',
  ].join('\n'), 'a second count that does not agree is said in capital letters, line for line');
});

/* ------------------------------ the two stages, on a driver that stands in ------------------------------ */

test('stage 0 then stage 1 on twelve tasks: every run in the published order, a lost side takes its pair again, the report read from the records', () => withRoot(async (root) => {
  const out = join(root, 'out'), logged: string[] = [];
  // one pair whose evolved side comes first in the order, one whose control side does: the evolved side of each loses its first attempt
  const evolvedFirst = PLAN.find((q) => turn(q.task, q.run, 'evolved') < turn(q.task, q.run, 'control'))!;
  const controlFirst = PLAN.find((q) => turn(q.task, q.run, 'control') < turn(q.task, q.run, 'evolved'))!;
  const again = { task: controlFirst.task, run: controlFirst.run };
  const injected = new Set([evolvedFirst, controlFirst].map((q) => `${q.task} ${q.run}`));
  const driver = fakeDriver((c) => (c.stage === 1 && c.arm === 'evolved' && c.attempt === 0 && injected.has(`${c.task} ${c.run}`)
    ? { kind: 'fault', fault: 'provider', why: 'the provider failed', error: 'Error: provider: failed after 6 attempts (u): fetch failed' }
    : undefined));
  const report = await runAgentic({ tasks: join(root, 'tasks'), out, config: configOf(root, PROVIDER), skills: skillsAt(root), seed: 11, stage0: true, stage1: true, check: fakeCheck(root), execute: driver.execute, log: (l) => { logged.push(l); } });
  // stage 0: 2 of 5 on every task
  assert.deepEqual([report.stage0?.verdict, report.stage0?.runs, report.stage0?.kept.length, report.stopped, report.instrumentFaults], ['run', 5, 12, null, 0]);
  const all = lines(out);
  const stage0 = all.filter((l) => l.stage === 0), stage1 = all.filter((l) => l.stage === 1);
  assert.equal(stage0.length, 60, 'five runs of the control arm on each of twelve tasks');
  assert.deepEqual(stage0.slice(0, 6).map((l) => [l.task, l.arm, l.run, l.attempt, l.passed]), [['t01', 'control', 0, 0, false], ['t01', 'control', 1, 0, false], ['t01', 'control', 2, 0, false], ['t01', 'control', 3, 0, true], ['t01', 'control', 4, 0, true], ['t02', 'control', 0, 0, false]], 'in name order, five each');
  assert.equal(stage1.length, 123, '120 judged runs, two lost attempts and the two runs beside them, taken again');
  const passOf = (q: PlannedRun): boolean => (q.arm === 'evolved' ? true : controlPass(q.task));
  assert.deepEqual(of(stage1, evolvedFirst), [['evolved', 0, 'provider'], ['evolved', 1, true], ['control', 1, passOf({ ...evolvedFirst, arm: 'control' })]], 'the side whose turn it was lost its attempt and took the next one at once; the other side ran once - at the second attempt, at its own turn');
  assert.deepEqual(of(stage1, again), [['control', 0, controlPass(again.task)], ['evolved', 0, 'provider'], ['control', 1, controlPass(again.task)], ['evolved', 1, true]], 'the side that had already run was run again with it: it is the pair that is taken again, not the run');
  const faultAt = stage1.findIndex((l) => l.task === again.task && l.run === again.run && l.fault === 'provider');
  assert.deepEqual(stage1.slice(faultAt, faultAt + 3).map((l) => [l.arm, l.attempt]), [['evolved', 0], ['control', 1], ['evolved', 1]], 'taken again at once, both sides, in the published order');
  // what was judged, in the order it was judged: the published order, with the pair taken again at its second side's turn giving one more run there
  const atTurn = (q: PlannedRun): (string | number)[][] => (q.task === again.task && q.run === again.run && q.arm === 'evolved' ? [[q.task, 'control', q.run], [q.task, 'evolved', q.run]] : [[q.task, q.arm, q.run]]);
  assert.deepEqual(stage1.filter((l) => l.passed != null).map((l) => [l.task, l.arm, l.run]), PLAN.flatMap(atTurn));
  const lost = stage1.find((l) => l.task === evolvedFirst.task && l.run === evolvedFirst.run && l.fault === 'provider')!;
  assert.deepEqual([lost.dir, lost.passed, lost.tokens, lost.error], [`runs/${lost.task}--evolved--${lost.run}--0`, null, null, 'Error: provider: failed after 6 attempts (u): fetch failed'], 'the lost attempt is on record like any run');
  assert.deepEqual([report.runsDone, driver.calls.length], [183, 183]);
  assert.deepEqual([report.nullArm, report.spent], [{ runs: 60, median: 50 }, { stage0: 3000, stage1: 18200 }], 'every token on record is counted as spent, the lost attempts and the runs taken again included; the null arm is read from its own 60 runs');
  const e = report.evaluation!;
  assert.deepEqual([e.primary.verdict, e.primary.pairs, e.primary.better, e.primary.worse, e.primary.same], ['better', 60, 30, 0, 30]);
  assert.ok(e.primary.benefit < 0.025 && e.primary.harm > 0.5, `benefit ${e.primary.benefit}, harm ${e.primary.harm}`);
  assert.deepEqual([e.effect.evolvedRate, e.effect.controlRate, e.effect.difference], [1, 0.5, 0.5]);
  assert.deepEqual([e.cost.evolvedMedian, e.cost.controlMedian, e.cost.ratio], [100, 200, 0.5], 'the cost is read from the runs that settled the pairs: a run taken again is not counted twice');
  assert.deepEqual([e.measured.length, e.notMeasured.length, e.voidPairs], [12, 0, 0]);
  assert.deepEqual(e.deviations, ['the proxy endpoint (the single-shot bench on each arm) was not run'], 'nothing else left the protocol');
  assert.deepEqual(report.secondCount, [], 'the pairs counted again agree');
  for (const name of ['plan.json', 'stage0.json', 'report.json']) assert.ok(existsSync(join(out, name)), name);
  assert.deepEqual(JSON.parse(readFileSync(join(out, 'plan.json'), 'utf8')).seed, 11, 'the seed was written down');
  assert.deepEqual(JSON.parse(readFileSync(join(out, 'stage0.json'), 'utf8')).verdict, 'run');
  assert.equal(existsSync(join(out, '.controls')), false, "the controls' scratch directory is not left behind");
  // on a machine whose temporary directory is under a node_modules with no checkout around it, the place is said first
  const place = isolationOf(out);
  const saidOfThePlace = 'caveat' in place ? [place.caveat] : [];
  assert.deepEqual(logged.slice(0, saidOfThePlace.length), saidOfThePlace, 'the place is said once and first, or nothing is said');
  const runLines = logged.slice(saidOfThePlace.length);
  assert.equal(runLines[0], 't01 control 0 attempt 0: FAIL (truth 0/1, visible 1/1; final) 50 tokens', 'a line a person can read, for every run');
  assert.equal(runLines.filter((l) => /VOID \(provider - the provider failed\)/.test(l)).length, 2, 'each lost attempt is said');
  assert.equal(runLines.length, 183, 'and nothing else is logged: a line for a run - the reading itself is in the report, not said twice');
}));

test('a pair the provider keeps losing is void after three attempts, and a task with more than a fifth of its pairs void is not measured', () => withRoot(async (root) => {
  const out = join(root, 'out'), logged: string[] = [];
  const voided = [['t03', 0], ['t04', 0], ['t04', 1]] as const;
  const lost = new Set(voided.map(([task, run]) => `${task} ${run}`));
  const driver = fakeDriver((c) => (c.stage === 1 && c.arm === 'evolved' && lost.has(`${c.task} ${c.run}`) ? { kind: 'fault', fault: 'provider', why: 'the provider failed' } : undefined));
  const report = await runAgentic({ tasks: join(root, 'tasks'), out, config: configOf(root, PROVIDER), seed: 11, stage0: true, stage1: true, check: fakeCheck(root), execute: driver.execute, log: (l) => { logged.push(l); } });
  const stage1 = lines(out).filter((l) => l.stage === 1);
  assert.deepEqual([report.stopped, report.instrumentFaults], [null, 0]);
  // read off the published order: the control side of each of the three pairs has its turn first
  for (const [task, run] of voided) {
    assert.ok(turn(task, run, 'control') < turn(task, run, 'evolved'), `${task} ${run}`);
    assert.deepEqual(of(stage1, { task, run }), [['control', 0, controlPass(task)], ['evolved', 0, 'provider'], ['control', 1, controlPass(task)], ['evolved', 1, 'provider'], ['control', 2, controlPass(task)], ['evolved', 2, 'provider']], `${task} ${run}: three attempts, both sides each time`);
    assert.ok(logged.includes(`${task} run ${run}: void, 3 attempts lost to the provider`));
  }
  assert.equal(stage1.length, 132, '120 runs, three pairs of which gave six lines each instead of two');
  assert.deepEqual([report.runsDone, driver.calls.length], [192, 192]);
  const e = report.evaluation!;
  assert.deepEqual([e.measured.length, e.notMeasured, e.voidPairs], [11, [{ task: 't04', pairs: 3, void: 2 }], 3], 'one void pair in five is a fifth, not more: t03 is measured with four pairs');
  assert.deepEqual([e.primary.pairs, e.primary.better, e.primary.worse, e.primary.same, e.primary.verdict], [54, 24, 0, 30, 'better']);
  assert.deepEqual([e.effect.evolvedRate, e.effect.controlRate, e.effect.difference].map((x) => Math.round(x! * 54)), [54, 30, 24]);
  assert.deepEqual([e.cost.evolvedMedian, e.cost.controlMedian, e.cost.ratio], [100, 200, 0.5]);
  assert.deepEqual(report.secondCount, []);
}));

test('when stage 0 says not to run, stage 1 does not start, and the report says why', () => withRoot(async (root) => {
  const few = fakeDriver();
  const opts = { tasks: join(root, 'tasks'), config: configOf(root, PROVIDER), seed: 11, stage0: true, stage1: true };
  const short = await runAgentic({ ...opts, out: join(root, 'few'), check: async () => fakeControls(root, ['t01']), execute: few.execute });
  assert.deepEqual([short.stage0?.verdict, short.stopped, short.runsDone, new Set(few.calls.map((c) => c.stage))], ['too-few-tasks', 'stage 0 said not to run: 1 task between the ceiling and the floor: under 10, add tasks', 5, new Set([0])], 'one task is under ten: stage 0 ran and stage 1 did not');
  assert.deepEqual([short.evaluation, existsSync(join(root, 'few', 'report.json')), existsSync(join(root, 'few', 'stage0.json'))], [null, false, true], 'no stage 1 report; the reading that said no is kept');
  const ceiling = fakeDriver((c) => (c.stage === 0 ? judged(true, 50) : undefined));
  const tight = await runAgentic({ ...opts, out: join(root, 'tight'), check: fakeCheck(root), execute: ceiling.execute });
  assert.deepEqual([tight.stage0?.verdict, tight.stopped, tight.runsDone, new Set(ceiling.calls.map((c) => c.stage))], ['no-room', 'stage 0 said not to run: 0.0 points of room above the null arm (its upper bound 1.000 over 60 runs): under 30.0, change the task family', 60, new Set([0])], 'a null arm that passes everything leaves no room to see an effect in');
}));

test('a fault of the instrument stops stage 1; the next call takes the pair again whole and goes on where the records end', () => withRoot(async (root) => {
  // the fifth planned run: the other side of its pair is still ahead in the order; the fourth: its other side has already run
  for (const [at, name] of [[5, 'a'], [4, 'b']] as const) {
    const out = join(root, name), logged: string[] = [];
    const hit = PLAN[at - 1]!;
    const beside = PLAN.slice(0, at - 1).filter((q) => q.task === hit.task && q.run === hit.run).length;
    let stage1Calls = 0;
    const broken = fakeDriver((c) => {
      if (c.stage !== 1) return undefined;
      return ++stage1Calls === at ? { kind: 'fault', fault: 'instrument', why: 'a write landed outside the run directory' } : undefined;
    });
    const opts = { tasks: join(root, 'tasks'), out, config: configOf(root, PROVIDER), skills: skillsAt(root), seed: 11, check: fakeCheck(root), log: (l: string) => { logged.push(l); } };
    const stage1 = (): RunLine[] => lines(out).filter((l) => l.stage === 1);
    const first = await runAgentic({ ...opts, stage0: true, stage1: true, execute: broken.execute });
    assert.deepEqual([stage1().length, first.stopped, first.instrumentFaults], [at, `${hit.task} ${hit.arm} run ${hit.run}: a write landed outside the run directory`, 1], `at ${at}: nothing was run after the fault`);
    assert.deepEqual(say(stage1()[at - 1]!), [hit.arm, 0, 'instrument'], 'the fault is where the published order says');
    assert.deepEqual([first.evaluation!.measured.length + first.evaluation!.notMeasured.length, existsSync(join(out, 'report.json'))], [12, true], 'the report is read from what there is - every task accounted for, measured or not - and written all the same');
    assert.equal(logged.filter((l) => l.includes('VOID (instrument')).length, 1);

    const healthy = fakeDriver();
    // the next call gives no seed: it runs under the one that was published
    const second = await runAgentic({ ...opts, seed: undefined, stage1: true, execute: healthy.execute });
    assert.deepEqual([second.stopped, second.instrumentFaults], [null, 1], 'the fault stays on record, counted on its own');
    const after = stage1()[at]!;
    assert.deepEqual([after.task, after.run, after.attempt], [hit.task, hit.run, 1], 'and under that seed: the first thing it does is the pair that was stopped, at its second attempt');
    assert.equal(healthy.calls.length, 121 - at + beside, `at ${at}: the ${at - 1 - beside} runs judged before the stop were not run again; the broken pair was taken again, both sides`);
    assert.deepEqual(of(stage1(), hit).filter((x) => x[1] === 1).sort((x, y) => String(x[0]).localeCompare(String(y[0]))), [['control', 1, controlPass(hit.task)], ['evolved', 1, true]], 'both sides of the pair were judged on the second attempt');
    assert.equal(stage1().filter((l) => l.passed != null).length, 120 + beside, 'every run judged once, and the one the fault set aside');
    assert.deepEqual([second.evaluation!.primary.verdict, second.evaluation!.primary.pairs, second.evaluation!.primary.better, second.evaluation!.primary.same, second.secondCount], ['better', 60, 30, 30, []]);
  }
}));

test('a fault of the instrument stops stage 0; the next call goes on from the next attempt, and a run that spent its three attempts is said to be whose they were', () => withRoot(async (root) => {
  const out = join(root, 'out'), logged: string[] = [];
  let times = 0;
  const driver = fakeDriver((c) => {
    if (c.stage !== 0 || c.task !== 't01' || c.run !== 2) return undefined;
    times++;
    return times === 1 ? { kind: 'fault', fault: 'instrument', why: 'the run broke', error: 'TypeError: boom' } : { kind: 'fault', fault: 'provider', why: 'the provider failed' };
  });
  const opts = { tasks: join(root, 'tasks'), out, config: configOf(root, PROVIDER), seed: 11, check: fakeCheck(root), execute: driver.execute, log: (l: string) => { logged.push(l); } };
  const first = await runAgentic(opts);
  assert.deepEqual([first.stopped, first.runsDone, first.stage0, first.instrumentFaults], ['t01 control run 2: the run broke (TypeError: boom)', 3, null, 1]);
  assert.equal(existsSync(join(out, 'stage0.json')), false, 'no verdict from a stage that did not finish');
  const second = await runAgentic(opts);
  assert.deepEqual([second.stopped, second.runsDone, second.instrumentFaults, second.stage0?.verdict], [null, 59, 1, 'run'], 'the two runs judged before the stop were not run again; the broken one was taken twice more and then the rest');
  assert.deepEqual(of(lines(out), { task: 't01', run: 2 }), [['control', 0, 'instrument'], ['control', 1, 'provider'], ['control', 2, 'provider']]);
  const t01 = second.stage0!.tasks.find((t) => t.task === 't01')!;
  assert.deepEqual([t01.passes, t01.runs, t01.rate, t01.class], [2, 4, 0.5, 'middle'], 'a void run is no run: the reading is passes over what was judged');
  assert.ok(logged.includes('t01 control 2: void, 3 attempts spent: 2 lost to the provider, 1 to the instrument'), logged.join('\n'));
}));

test('three attempts lost to the provider make a run of stage 0 void, and the stage goes on', () => withRoot(async (root) => {
  const out = join(root, 'out'), logged: string[] = [];
  const driver = fakeDriver((c) => (c.task === 't02' && c.run === 1 ? { kind: 'fault', fault: 'provider', why: 'the provider failed' } : undefined));
  const report = await runAgentic({ tasks: join(root, 'tasks'), out, config: configOf(root, PROVIDER), seed: 11, check: fakeCheck(root), execute: driver.execute, log: (l) => { logged.push(l); } });
  assert.deepEqual([report.stage0?.verdict, report.stage0?.runs], ['run', 5]);
  assert.deepEqual(lines(out).filter((l) => l.task === 't02' && l.run === 1).map((l) => [l.attempt, l.fault]), [[0, 'provider'], [1, 'provider'], [2, 'provider']], 'three directories, three lines, then no more');
  const t02 = report.stage0!.tasks.find((t) => t.task === 't02')!;
  assert.deepEqual([t02.passes, t02.runs], [2, 4], 'four judged runs are four runs');
  assert.ok(logged.includes('t02 control 1: void, 3 attempts lost to the provider'));
  assert.equal(report.runsDone, 62, 'five runs on eleven tasks, four judged and three lost on the twelfth');
}));

test('the budget stops anything further from starting, and no verdict is read from a stage that did not finish', () => withRoot(async (root) => {
  const out = join(root, 'out');
  const driver = fakeDriver((c) => (c.task === 't01' && c.run === 1 && c.attempt === 0 ? { kind: 'fault', fault: 'provider', why: 'the provider failed' } : undefined));
  // the controls may list the tasks in any order: stage 0 does not care, it goes by name
  const report = await runAgentic({ tasks: join(root, 'tasks'), out, config: configOf(root, PROVIDER), seed: 11, maxTokens: 120, check: async () => fakeControls(root).reverse(), execute: driver.execute });
  assert.deepEqual([report.stage0, report.runsDone], [null, 4], 'three runs at 50 tokens and one lost attempt that has no tokens of its own; the fifth would have gone past 120');
  assert.equal(report.stopped, 'stopped at the token budget: 150 tokens spent, no further run was started', 'a run that was lost adds nothing to what was spent');
  assert.deepEqual(lines(out).map((l) => [l.task, l.run, l.attempt, l.passed]), [['t01', 0, 0, false], ['t01', 1, 0, null], ['t01', 1, 1, false], ['t01', 2, 0, false]], 'by name whatever order the controls listed them in, each lost attempt in its place');
  assert.equal(existsSync(join(out, 'stage0.json')), false, 'no verdict from a stage that did not finish');
}));

/* ------------------------------ the provider's endpoint ------------------------------ */

/** A provider's endpoint in this process: it answers `status` to whatever it is asked, counts the questions, remembers the path of each and what authorization it carried; closed, it answers nothing. */
async function endpointAt(status = 401): Promise<{ url: string; asked: () => number; paths: string[]; authorizations: string[]; open: () => Promise<void>; close: () => Promise<void> }> {
  let asked = 0;
  const paths: string[] = [];
  const authorizations: string[] = [];
  const server = createServer((req, res) => { asked++; paths.push(String(req.url)); authorizations.push(String(req.headers.authorization ?? '')); res.writeHead(status); res.end(); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  // reopened on the port it was given the first time, so that the address stays what it was; a close that comes while it is still opening closes it the moment it is open
  const { port } = server.address() as AddressInfo;
  const shut = (): Promise<void> => new Promise((r) => server.close(() => r()));
  let closing = false;
  return {
    url: `http://127.0.0.1:${port}/v1`,
    asked: () => asked,
    paths,
    authorizations,
    open: async () => { closing = false; await new Promise<void>((r) => server.listen(port, '127.0.0.1', () => r())); if (closing) await shut(); },
    close: () => { closing = true; return shut(); },
  };
}
const waitsOf = (out: string): { from: number; until: number; asks: number; answered: boolean }[] => readFileSync(join(out, 'waits.jsonl'), 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
const oneTask = (root: string) => async () => fakeControls(root, ['t01']);

test('the endpoint is asked before every attempt - once, without a key - and an answer costs nothing: no wait, no line', () => withRoot(async (root) => {
  // any status is an answer: a real provider refuses the question with a 401, and that too says the way is open
  for (const status of [401, 404, 500]) {
    const endpoint = await endpointAt(status);
    try {
      const out = join(root, `out-${status}`), logged: string[] = [];
      const driver = fakeDriver();
      // the last of the three is asked under a base address with a slash left on it
      const report = await runAgentic({ tasks: join(root, 'tasks'), out, config: configOf(root, PROVIDER), seed: 11, check: oneTask(root), execute: driver.execute, endpoint: status === 500 ? `${endpoint.url}/` : endpoint.url, providerWaitS: 3, log: (l) => { logged.push(l); } });
      assert.deepEqual([driver.calls.length, endpoint.asked(), report.waited], [5, 5, { times: 0, ms: 0 }], `${status}: one question before each of the five runs, none of them a wait`);
      assert.deepEqual([existsSync(join(out, 'waits.jsonl')), logged.some((l) => l.includes('endpoint')), reportText(report).includes('waited for the provider')], [false, false, false], `${status}: nothing is said of a question that was answered`);
      assert.deepEqual([...new Set(endpoint.paths)], ['/v1/models'], `${status}: asked at the model list of the base address, a slash left on it or not`);
      assert.ok(endpoint.authorizations.every((a) => a === ''), 'no key is sent with the question');
    } finally { await endpoint.close(); }
  }
}));

test('a test that brings its own driver and names no endpoint is never asked, whatever the config says', () => withRoot(async (root) => {
  // the config's address answers nothing (nothing listens on port 1), and nothing is asked of it
  const driver = fakeDriver();
  const report = await runAgentic({ tasks: join(root, 'tasks'), out: join(root, 'out'), config: configOf(root, PROVIDER), seed: 11, check: oneTask(root), execute: driver.execute });
  assert.deepEqual([report.runsDone, report.waited], [5, { times: 0, ms: 0 }]);
}));

test('an endpoint that does not answer is waited for: no attempt is taken meanwhile, and none is lost to it', () => withRoot(async (root) => {
  const endpoint = await endpointAt();
  await endpoint.close();
  const began = Date.now();
  let listening = 0;
  // It answers again 700 ms after the wait for it began, and not before - counted from the line
  // that says the wait began, not from the start of the evaluation: the controls run first, and
  // on a loaded machine they can take longer than the 700 ms, and the wait then finds the
  // endpoint up at once (CI, 2026-12-16: two asks, 0 ms). The timer is cleared when the test
  // ends before it has fired: an endpoint opened behind a failed test would keep the test
  // process alive.
  let reopening: NodeJS.Timeout | undefined;
  try {
    const out = join(root, 'out'), logged: string[] = [];
    const driver = fakeDriver();
    const taken: number[] = [];
    const report = await runAgentic({ tasks: join(root, 'tasks'), out, config: configOf(root, PROVIDER), seed: 11, check: oneTask(root), execute: async (req) => { taken.push(Date.now()); return driver.execute(req); }, endpoint: endpoint.url, providerWaitS: 5, log: (l) => {
      logged.push(l);
      if (!reopening && l.includes('the provider\'s endpoint does not answer')) reopening = setTimeout(() => { void endpoint.open().then(() => { listening = Date.now(); }); }, 700);
    } });
    assert.ok(listening > 0, 'the endpoint came back');
    assert.ok(taken[0]! >= listening, `the first attempt waits for the endpoint: taken ${taken[0]! - began} ms after the start, the endpoint answered ${listening - began} ms after it`);
    assert.deepEqual([driver.calls.length, lines(out).length, report.waited?.times], [5, 5, 1], 'every run was taken and none lost; one wait');
    assert.ok(logged.includes('t01 control 0: the provider\'s endpoint does not answer - no attempt is taken until it does (waiting up to 5 s)'), logged.join('\n'));
    assert.ok(logged.some((l) => l.startsWith('t01 control 0: the provider\'s endpoint answers again after ')), logged.join('\n'));
    const [wait] = waitsOf(out);
    assert.deepEqual([waitsOf(out).length, wait.answered, wait.asks >= 3, wait.until - wait.from >= 700, wait.until <= taken[0]!], [1, true, true, true, true], 'one line for the wait: asked again and again, answered in the end, before the attempt');
    assert.deepEqual([report.waited?.ms === wait.until - wait.from, reportText(report).includes('  waited for the provider\'s endpoint: 1 time, ')], [true, true]);
  } finally { clearTimeout(reopening); await endpoint.close().catch(() => undefined); }
}));

test('an endpoint still down when the wait is over stops the evaluation - nothing was taken - and the next call goes on', () => withRoot(async (root) => {
  const endpoint = await endpointAt();
  await endpoint.close();
  // reopened below, to show that the next call goes on: closed again at the end, or the test process would not exit
  try {
    const out = join(root, 'out'), logged: string[] = [];
    const driver = fakeDriver();
    const opts = { tasks: join(root, 'tasks'), out, config: configOf(root, PROVIDER), seed: 11, check: oneTask(root), execute: driver.execute, endpoint: endpoint.url, log: (l: string) => { logged.push(l); } };
    const began = Date.now();
    const stopped = await runAgentic({ ...opts, providerWaitS: 1 });
    const took = Date.now() - began;
    assert.equal(stopped.stopped, 't01 control 0: the provider\'s endpoint has not answered for 1 s, no further attempt was taken - run the same command again to go on from the records');
    // the wait is designed to last the second minus what its last question may take (333 ms), so 667 ms and up:
    // a floor of 700 sat on top of that and failed once at 681 (2026-12-15)
    assert.ok(took >= 600 && took < 15_000, `a second of waiting, give or take a probe: ${took} ms`);
    assert.deepEqual([driver.calls.length, stopped.runsDone, existsSync(join(out, 'runs.jsonl')), stopped.stage0, stopped.waited?.times], [0, 0, false, null, 1], 'no attempt, no record, and no verdict from a stage that did not run');
    assert.deepEqual(logged.filter((l) => l.startsWith('t01 control')), ['t01 control 0: the provider\'s endpoint does not answer - no attempt is taken until it does (waiting up to 1 s)'], 'said once as the wait begins; no line of a run');
    const [wait] = waitsOf(out);
    assert.deepEqual([wait.answered, wait.asks > 1, wait.until - wait.from >= 600, wait.until - began <= took], [false, true, true, true], 'the wait is on record: asked again and again, never answered, as long as the command allowed');
    assert.ok(reportText(stopped).includes('STOPPED: t01 control 0: the provider\'s endpoint has not answered for 1 s'));
    // the endpoint is back: the same command goes on where it stood, from the first attempt
    await endpoint.open();
    logged.length = 0;
    const wentOn = await runAgentic({ ...opts, providerWaitS: 1 });
    assert.deepEqual([wentOn.stopped, wentOn.runsDone, wentOn.stage0?.tasks[0]?.runs, lines(out).map((l) => l.attempt), waitsOf(out).length], [null, 5, 5, [0, 0, 0, 0, 0], 1], 'five runs from their first attempt; the one wait stays on record');
    assert.equal(logged.some((l) => l.includes('endpoint')), false, logged.join('\n'));
  } finally { await endpoint.close().catch(() => undefined); }
}));

test('0 seconds: not at all - the attempt is taken while the endpoint is down, as it used to be', () => withRoot(async (root) => {
  const endpoint = await endpointAt();
  await endpoint.close();
  try {
    const driver = fakeDriver();
    const report = await runAgentic({ tasks: join(root, 'tasks'), out: join(root, 'out'), config: configOf(root, PROVIDER), seed: 11, check: oneTask(root), execute: driver.execute, endpoint: endpoint.url, providerWaitS: 0 });
    assert.deepEqual([report.runsDone, report.stopped, report.waited, existsSync(join(root, 'out', 'waits.jsonl'))], [5, null, { times: 0, ms: 0 }, false]);
  } finally { await endpoint.close().catch(() => undefined); }
}));

test('the wait is a whole number of seconds, or nothing runs', () => withRoot(async (root) => {
  for (const bad of [1.5, -1, Number.NaN]) {
    await assert.rejects(runAgentic({ tasks: join(root, 'tasks'), out: join(root, 'out'), config: configOf(root, PROVIDER), seed: 11, check: oneTask(root), execute: fakeDriver().execute, endpoint: 'http://127.0.0.1:1/v1', providerWaitS: bad }), /the wait for the provider must be a whole number of seconds/);
  }
  assert.equal(existsSync(join(root, 'out')), false, 'nothing was started, not even the directory');
  assert.equal(PROVIDER_WAIT_S, 30 * 60, 'half an hour unless the command says otherwise');
}));

test('stage 1 asks too: once before every attempt of every side, the ones taken again included', () => withRoot(async (root) => {
  const endpoint = await endpointAt();
  try {
    const out = join(root, 'out');
    // one pair is lost to the provider on its first attempt and settled on its second. A lost pair is taken again whole: whether the other side had already had its turn on the lost attempt decides what the pair costs - four attempts, or three
    const driver = fakeDriver((c) => (c.stage === 1 && c.task === 't03' && c.run === 2 && c.attempt === 0 ? { kind: 'fault', fault: 'provider', why: 'the provider failed' } : undefined));
    const report = await runAgentic({ tasks: join(root, 'tasks'), out, config: configOf(root, PROVIDER), seed: 11, stage0: true, stage1: true, check: fakeCheck(root), execute: driver.execute, endpoint: endpoint.url, providerWaitS: 3 });
    const taken = 180 + (turn('t03', 2, 'control') < turn('t03', 2, 'evolved') ? 2 : 1);
    assert.deepEqual([report.stopped, report.runsDone, driver.calls.length, report.evaluation?.voidPairs], [null, taken, taken, 0]);
    assert.equal(endpoint.asked(), taken, 'one question before each of the attempts taken');
  } finally { await endpoint.close(); }
}));

test('an out directory inside a git checkout is refused; under a node_modules with no checkout, the reading keeps the place', () => withRoot(async (root) => {
  // one task of the first set passed its controls under the repository and read 127/131 outside it
  // (stale-dedup, 2026-12-14): inside a checkout the tests of a workspace can load what it installed
  const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const checkout = join(root, 'checkout');
  mkdirSync(join(checkout, 'node_modules'), { recursive: true });
  writeFileSync(join(checkout, '.git'), 'gitdir: nowhere\n');
  const out = join(checkout, 'deep', 'out');
  const driver = fakeDriver();
  let asked = 0;
  const check: typeof checkTaskSet = async () => { asked++; return fakeControls(root); };
  await assert.rejects(runAgentic({ tasks: join(root, 'tasks'), out, config: configOf(root, PROVIDER), seed: 11, stage0: true, check, execute: driver.execute }), new RegExp(`${escape(out)} is inside the checkout ${escape(checkout)}, and a node_modules sits above it \\(${escape(checkout)}\\).*outside every checkout`));
  // the out directory itself holding a node_modules, inside the checkout
  const own = join(checkout, 'own');
  mkdirSync(join(own, 'node_modules'), { recursive: true });
  await assert.rejects(runAgentic({ tasks: join(root, 'tasks'), out: own, config: configOf(root, PROVIDER), seed: 11, stage0: true, check, execute: driver.execute }), new RegExp(`${escape(own)} is inside the checkout ${escape(checkout)}, and a node_modules sits above it \\(${escape(own)}\\)`));
  assert.deepEqual([asked, driver.calls.length, existsSync(out)], [0, 0, false], 'the controls were not run, nothing was started, not even the out directory was made');
  // under a node_modules with no git checkout around it: said once as it went, and kept with the report
  const plain = join(root, 'plain');
  mkdirSync(join(plain, 'node_modules'), { recursive: true });
  const said: string[] = [];
  const report = await runAgentic({ tasks: join(root, 'tasks'), out: join(plain, 'out'), config: configOf(root, PROVIDER), seed: 11, stage0: true, maxTokens: 0, check, execute: driver.execute, log: (l) => said.push(l) });
  assert.ok(report.under?.startsWith(`${join(plain, 'out')} is under ${plain}, which holds a node_modules: `), report.under);
  assert.deepEqual([asked, said.filter((l) => l === report.under).length, reportText(report).includes(`WHERE THE WORKSPACES SAT: ${report.under}`), existsSync(join(plain, 'out', 'plan.json'))], [1, 1, true, true]);
}));

test('what is refused before anything is run', () => withRoot(async (root) => {
  const driver = fakeDriver();
  const base = { tasks: join(root, 'tasks'), config: configOf(root, PROVIDER), skills: skillsAt(root), check: fakeCheck(root), execute: driver.execute };
  await assert.rejects(runAgentic({ ...base, out: join(root, 'a'), stage0: true }), /give a seed \(--seed=N\): it is written down before anything runs/, 'the seed is written down before anything runs');
  await assert.rejects(runAgentic({ ...base, out: join(root, 'b'), seed: 11, stage1: true }), /stage 0 has not been read on that directory: run --stage0 first/, 'no stage 1 without stage 0');
  assert.equal(driver.calls.length, 0, 'nothing was run for either');
  await assert.rejects(runAgentic({ ...base, out: join(root, 'i'), seed: Number('abc'), stage0: true }), /the seed must be a whole number/, 'a seed that is not a number is not written down as one');
  await assert.rejects(runAgentic({ ...base, out: join(root, 'j'), seed: 11, maxTokens: -5 }), /the token budget must be a whole number of tokens/);
  assert.deepEqual([existsSync(join(root, 'i')), existsSync(join(root, 'j'))], [false, false], 'nothing was written for either');
  const noSeed = join(root, 'k');
  mkdirSync(noSeed);
  writeFileSync(join(noSeed, 'plan.json'), '{}');
  await assert.rejects(runAgentic({ ...base, out: noSeed, stage0: true }), /plan\.json has no seed/, 'a plan with no seed in it is no plan');
  await runAgentic({ ...base, out: join(root, 'c'), seed: 11, stage0: true, maxTokens: 50 });
  assert.equal(driver.calls.length, 1, 'one run, then the budget');
  await assert.rejects(runAgentic({ ...base, out: join(root, 'c'), seed: 12, stage1: true }), /the seed was published as 11 in .*plan\.json: it does not change/);
  const noRoom = join(root, 'd');
  mkdirSync(noRoom);
  writeFileSync(join(noRoom, 'stage0.json'), JSON.stringify({ verdict: 'no-room', runs: null, reason: '14.8 points of room above the null arm: under 30.0, change the task family', tasks: [], kept: [], headroom: {} }));
  await assert.rejects(runAgentic({ ...base, out: noRoom, seed: 11, stage1: true }), /stage 0 said not to run: 14\.8 points of room/);
  const gone = join(root, 'g');
  mkdirSync(gone);
  writeFileSync(join(gone, 'stage0.json'), JSON.stringify({ verdict: 'run', runs: 5, reason: '13 tasks enter stage 1 with 5 runs each arm', tasks: [], kept: [...IDS, 't13'], headroom: {} }));
  await assert.rejects(runAgentic({ ...base, out: gone, seed: 11, stage1: true }), /stage 0 kept tasks that are not in the set any more: t13/);
  await assert.rejects(runAgentic({ ...base, out: join(root, 'e'), seed: 11, config: join(root, 'no-provider.json') }), /no-provider\.json is not there/, 'a config file that is not there is said so');
  writeFileSync(join(root, 'no-provider.json'), '{"provider":{"baseUrl":"https://x.invalid/v1","apiKey":"k"}}');
  await assert.rejects(runAgentic({ ...base, out: join(root, 'e'), seed: 11, config: join(root, 'no-provider.json') }), /names no provider with an address and a model/, 'an address without a model is no provider');
  const all = fakeControls(root);
  const mixed = async () => all.map((c, i) => (i === 3 ? { ...c, ok: false, controls: null, problem: 'task.json: no truth tests: nothing could judge the task' } : c));
  await assert.rejects(runAgentic({ ...base, out: join(root, 'f'), seed: 11, check: mixed }), /the set is not valid, nothing is run:\n {2}.*t04.*: task\.json: no truth tests/, 'one bad task stops the whole set');
  await assert.rejects(runAgentic({ ...base, out: join(root, 'h'), seed: 11, check: async () => [] }), /no tasks in that directory/);
  assert.equal(driver.calls.length, 1, 'still the one run under the budget: nothing else reached the driver');
}));

test('the plan holds the seed, the model and the task set, and the skills once stage 1 starts: a change after it was written is a new evaluation', () => withRoot(async (root) => {
  // what a directory holds, as one number: content, names and nesting each move it, the place does not
  const one = join(root, 'one'), two = join(root, 'two'), nested = join(root, 'nested'), copy = join(root, 'elsewhere', 'one');
  for (const d of [join(one, 'x'), join(two, 'x'), join(nested, 'y'), join(copy, 'x')]) mkdirSync(d, { recursive: true });
  writeFileSync(join(one, 'x', 'a.txt'), 'same');
  writeFileSync(join(copy, 'x', 'a.txt'), 'same');
  writeFileSync(join(two, 'x', 'a.txt'), 'other');
  writeFileSync(join(nested, 'y', 'a.txt'), 'same');
  const prints = [one, two, nested].map((d) => fingerprint(d));
  assert.deepEqual([new Set(prints).size, prints.every((p) => /^[0-9a-f]{16}$/.test(p!)), fingerprint(copy), fingerprint(undefined), fingerprint(join(root, 'nowhere'))], [3, true, prints[0], null, null]);
  // the skills an arm is given: a folder of skills, or nothing - not a path that is not there, not a folder of something else
  const skills = skillsAt(root);
  const files = join(root, 'not-skills');
  mkdirSync(files);
  writeFileSync(join(files, 'README.md'), 'about skills');
  const driver = fakeDriver();
  const opts = { tasks: join(root, 'tasks'), config: configOf(root, PROVIDER), seed: 11, check: fakeCheck(root), execute: driver.execute };
  await assert.rejects(runAgentic({ ...opts, out: join(root, 's1'), skills: join(root, 'no-skills') }), /no-skills is not there/);
  await assert.rejects(runAgentic({ ...opts, out: join(root, 's2'), skills: files }), /not-skills is not a directory of skills: it holds no folder with a SKILL\.md/);
  assert.equal(driver.calls.length, 0);

  const out = join(root, 'out');
  await runAgentic({ ...opts, out, skills });
  const plan = JSON.parse(readFileSync(join(out, 'plan.json'), 'utf8'));
  assert.deepEqual([plan.seed, plan.model, plan.tasks, 'skills' in plan, 'controlSkills' in plan], [11, 'm', fingerprint(join(root, 'tasks')), false, false], 'written before anything ran: stage 0 has no arms, so the skills are not held yet');
  assert.equal((await runAgentic({ ...opts, out, skills })).runsDone, 0, 'the same evaluation with the same inputs goes on where its records end');
  // a stray file in the set is a changed set; so is another model
  writeFileSync(join(root, 'tasks', 'notes.txt'), 'added later');
  await assert.rejects(runAgentic({ ...opts, out, skills }), /the task set changed since the plan was written \([0-9a-f]{16} before, [0-9a-f]{16} now\): that is a new evaluation, and it starts in a new directory/);
  rmSync(join(root, 'tasks', 'notes.txt'));
  await assert.rejects(runAgentic({ ...opts, out, skills, config: configOf(root, { ...PROVIDER, model: 'm2' }) }), /the model changed since the plan was written \(m before, m2 now\)/);
  configOf(root, PROVIDER);
  // stage 0 first and stage 1 afterwards, on the same directory: the skills are held from the first call that runs stage 1, and written into the plan that is already there
  const both = { ...opts, out, skills, controlSkills: skills, stage1: true };
  const later = await runAgentic(both);
  assert.deepEqual([later.stopped, later.evaluation?.primary.pairs], [null, 60], 'stage 1 ran to its end on the records stage 0 left');
  const held = JSON.parse(readFileSync(join(out, 'plan.json'), 'utf8'));
  assert.deepEqual([held.skills, held.controlSkills, held.seed], [fingerprint(skills), fingerprint(skills), 11], 'held from then on');
  writeFileSync(join(skills, 'tip', 'SKILL.md'), '---\nname: tip\ndescription: how to greet\n---\nSHOUT.\n');
  await assert.rejects(runAgentic(both), /the evolved arm's skills changed since the plan was written \([0-9a-f]{16} before, [0-9a-f]{16} now\)/, 'a pair already settled does not make the question go away');
  skillsAt(root);
  assert.equal((await runAgentic(both)).runsDone, 0, 'and with the skills as they were, nothing is left to run');
  // stage 1 starting on a directory of its own: the plan is written with the skills in it
  const ready = join(root, 'ready');
  mkdirSync(ready);
  writeFileSync(join(ready, 'stage0.json'), JSON.stringify({ verdict: 'run', runs: 5, reason: '12 tasks enter stage 1 with 5 runs each arm', tasks: [], kept: [...IDS], headroom: {} }));
  const stage1 = { ...opts, out: ready, stage1: true, maxTokens: 0 };
  await runAgentic({ ...stage1, skills, controlSkills: skills });
  const frozen = JSON.parse(readFileSync(join(ready, 'plan.json'), 'utf8'));
  assert.deepEqual([frozen.skills, frozen.controlSkills], [fingerprint(skills), fingerprint(skills)], 'frozen in the plan the moment stage 1 starts');
  writeFileSync(join(skills, 'tip', 'SKILL.md'), '---\nname: tip\ndescription: how to greet\n---\nSHOUT.\n');
  await assert.rejects(runAgentic({ ...stage1, skills, controlSkills: skills }), /the evolved arm's skills changed since the plan was written \([0-9a-f]{16} before, [0-9a-f]{16} now\)/);
  skillsAt(root);
  await runAgentic({ ...stage1, skills, controlSkills: skills });
  // a later call for stage 0 alone does not name the skills, and so does not open the question of them
  await runAgentic({ ...opts, out: ready, skills, maxTokens: 0 });
  // and an arm that had skills when stage 1 started cannot lose them either
  await assert.rejects(runAgentic(stage1), /the evolved arm's skills changed since the plan was written \([0-9a-f]{16} before, none now\)/);
  assert.equal(driver.calls.length, 180, 'stage 0 ran and stage 1 ran once; on the other directory stage 1 was held at a budget of zero every time');
}));

test('the second count is read through: records that do not add up the way the report counts them are said', () => withRoot(async (root) => {
  const out = join(root, 'out');
  validTask(join(root, 'tasks'), 't01');
  const line = (run: number, arm: 'evolved' | 'control', attempt: number): RunLine => ({ task: 't01', run, arm, attempt, stage: 1, passed: arm === 'evolved', tokens: 10, dir: `runs/t01--${arm}--${run}--${attempt}` });
  // five pairs - and the first pair judged a second time as well, on another attempt: a shape no run of this runner writes
  const records = [line(0, 'evolved', 1), line(0, 'control', 1), ...Array.from({ length: 5 }, (_, run) => [line(run, 'evolved', 0), line(run, 'control', 0)]).flat()];
  mkdirSync(out);
  writeFileSync(join(out, 'runs.jsonl'), records.map((l) => JSON.stringify(l)).join('\n') + '\n');
  // the reading stage 0 wrote for the task is what tells stage 1 which tasks it meant to measure
  writeFileSync(join(out, 'stage0.json'), JSON.stringify({ verdict: 'run', runs: 5, reason: '1 task enters stage 1 with 5 runs each arm', tasks: [{ task: 't01', passes: 2, runs: 5, rate: 0.4, shrunk: 0.4, class: 'middle' }], kept: ['t01'], headroom: {} }));
  const driver = fakeDriver();
  const report = await runAgentic({ tasks: join(root, 'tasks'), out, config: configOf(root, PROVIDER), seed: 11, stage1: true, check: async () => fakeControls(root, ['t01']), execute: driver.execute });
  assert.deepEqual([driver.calls.length, report.runsDone, report.stopped, report.evaluation?.primary.pairs], [0, 0, null, 5], 'every pair is settled on record: nothing was run');
  const said = ['pairs: the report says 5, the records hold 6', 'better pairs: the report says 5, the records hold 6', 'the effect stands on 5 pairs, the primary decision on 5'];
  assert.deepEqual([report.secondCount, JSON.parse(readFileSync(join(out, 'report.json'), 'utf8')).secondCount], [said, said], 'the report takes a pair once, where both sides were first judged; the second count walks every attempt, and does not agree');
}));

/* ------------------------------ the real driver ------------------------------ */

test('the real executor: each arm gets its own skills under home/skills, the key is gone before it returns, a finished run is read rather than repeated', () => withRoot(async (root) => {
  const task = await loadAgenticTask(validTask(join(root, 'tasks'), 'real'));
  const model = await scriptedWorker([
    { call: { name: 'read_file', arguments: { path: 'greet.mjs' } } }, { text: 'done' },
    { call: { name: 'write_file', arguments: { path: 'greet.mjs', content: "throw new Error('boom');\n" } } }, { text: 'done' },
  ]);
  try {
    const evolved = join(root, 'whatever-it-is-called'), control = join(root, 'baseline');
    mkdirSync(join(evolved, 'tip'), { recursive: true });
    writeFileSync(join(evolved, 'tip', 'SKILL.md'), '---\nname: tip\ndescription: how to greet\n---\nA space after Hello, never a comma.\n');
    mkdirSync(join(control, 'base'), { recursive: true });
    writeFileSync(join(control, 'base', 'SKILL.md'), '---\nname: base\ndescription: the old way\n---\nGreet with a comma.\n');
    const setup = { driver: DRIVER, loader: import.meta.resolve('tsx'), provider: { baseUrl: model.url, apiKey: KEY, model: 'scripted' }, skills: evolved, controlSkills: control, expect: () => ({ truth: 1, visible: 1 }) };
    const runDir = join(root, 'run');
    const request: ExecRequest = { task, arm: 'evolved', run: 0, attempt: 0, stage: 1, runDir };
    const out = await driverExecutor(setup)(request);
    assert.deepEqual([out.kind, out.kind === 'judged' ? out.passed : null, out.kind === 'judged' ? out.judge : null], ['judged', false, { outcome: 'fail', reason: 'assertion', truthPass: 0, truthTotal: 1, visiblePass: 1, visibleTotal: 1 }], 'the agent only read: the visible test still passes and the truth still fails');
    assert.deepEqual([existsSync(join(runDir, 'home', 'skills', 'tip', 'SKILL.md')), existsSync(join(runDir, 'home', 'skills', 'base'))], [true, false], 'the skills directory landed as home/skills, whatever it was called - and the other arm\'s did not');
    assert.equal(existsSync(join(runDir, 'home', 'config.json')), false, 'the provider\'s file is not left behind');
    assert.equal(existsSync(join(runDir, 'transcript.json')), true);
    // the control arm: its agent breaks the import - no test runs, and the counts the controls took are what tells the judge so
    const controlDir = join(root, 'run-control');
    const broke = await driverExecutor(setup)({ ...request, arm: 'control', runDir: controlDir });
    assert.deepEqual([broke.kind, broke.kind === 'judged' ? broke.passed : null, broke.kind === 'judged' ? broke.judge : null], ['judged', false, { outcome: 'fail', reason: 'did-not-run', truthPass: 0, truthTotal: 0, visiblePass: 0, visibleTotal: 2 }], 'not "an assertion failed": the tests did not run at all');
    assert.deepEqual([existsSync(join(controlDir, 'home', 'skills', 'base', 'SKILL.md')), existsSync(join(controlDir, 'home', 'skills', 'tip')), existsSync(join(controlDir, 'home', 'config.json'))], [true, false, false], 'the control arm got its own skills, none of the evolved arm\'s, and no key is left');
    const seen = model.seen.length;
    const repeated = await driverExecutor(setup)(request);
    assert.equal(model.seen.length, seen, 'a run that already finished is not started again');
    assert.deepEqual(repeated, out, 'and it reads the same');
  } finally { await model.close(); }
}));

// a minute: among what it checks is a driver that has to be stopped - one that is not would be waited for for good
test('a run directory left without an ending is put beside the run, and the run starts over clean', { timeout: 60_000 }, () => withRoot(async (root) => {
  // a driver that stands in: it lays the workspace like the real one and writes down what it found in the directory
  const standIn = join(root, 'stand-in.mjs');
  writeFileSync(standIn, [
    "import { cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';",
    "const [runDir, taskDir] = process.argv.slice(2);",
    "const found = { leftover: existsSync(runDir + '/home/leftover.txt'), tampered: existsSync(runDir + '/ws/greet.mjs') };",
    "mkdirSync(runDir, { recursive: true });",
    "cpSync(taskDir + '/ws', runDir + '/ws', { recursive: true });",
    "writeFileSync(runDir + '/found.json', JSON.stringify(found));",
    "writeFileSync(runDir + '/result.json', JSON.stringify({ task: 'real', reason: 'final', timedOut: false, usage: { promptTokens: 3, completionTokens: 2 }, durationMs: 1, confined: 0, oobWrites: 0, childOobWrites: 0 }));",
    '',
  ].join('\n'));
  const task = await loadAgenticTask(validTask(join(root, 'tasks'), 'real'));
  const setup = { driver: standIn, loader: null, provider: { baseUrl: 'http://127.0.0.1:1/v1', apiKey: KEY, model: 'm' }, skills: null, controlSkills: null, expect: () => ({ truth: 1, visible: 1 }) };
  const runDir = join(root, 'runs', 'real--evolved--0--0');
  mkdirSync(join(runDir, 'home'), { recursive: true });
  mkdirSync(join(runDir, 'ws'));
  writeFileSync(join(runDir, 'home', 'leftover.txt'), 'what a stopped run left in its home');
  // the provider's file as the stopped run still had it: written before the driver starts, removed after it ends
  writeFileSync(join(runDir, 'home', 'config.json'), JSON.stringify({ provider: setup.provider }, null, 2));
  writeFileSync(join(runDir, 'ws', 'greet.mjs'), 'half-finished');
  const out = await driverExecutor(setup)({ task, arm: 'evolved', run: 0, attempt: 0, stage: 1, runDir });
  assert.deepEqual(JSON.parse(readFileSync(join(runDir, 'found.json'), 'utf8')), { leftover: false, tampered: false }, 'the run found nothing of what was left there');
  assert.equal(readFileSync(join(`${runDir}--unfinished-1`, 'home', 'leftover.txt'), 'utf8'), 'what a stopped run left in its home', 'and what was left is kept, beside the run');
  // ... all but the key: the file that holds it is taken out before the directory is put aside (2026-12-14)
  assert.equal(existsSync(join(`${runDir}--unfinished-1`, 'home', 'config.json')), false, "the provider's file does not outlive the run it was written for, finished or not");
  assert.equal(existsSync(join(`${runDir}--unfinished-1`, 'home')), true, 'the home itself is kept');
  assert.deepEqual([out.kind, out.kind === 'judged' ? out.passed : null], ['judged', false]);
  // a second one beside it takes the next number; a finished run is still only read
  rmSync(join(runDir, 'result.json'));
  rmSync(join(runDir, 'found.json'));
  mkdirSync(join(runDir, 'home'), { recursive: true });
  writeFileSync(join(runDir, 'home', 'leftover.txt'), 'again');
  writeFileSync(join(runDir, 'home', 'config.json'), JSON.stringify({ provider: setup.provider }, null, 2));
  await driverExecutor(setup)({ task, arm: 'evolved', run: 0, attempt: 0, stage: 1, runDir });
  assert.deepEqual([existsSync(join(`${runDir}--unfinished-2`, 'home', 'leftover.txt')), existsSync(join(`${runDir}--unfinished-2`, 'home', 'config.json'))], [true, false], 'kept beside the run, the provider\'s file excepted');
  await driverExecutor(setup)({ task, arm: 'evolved', run: 0, attempt: 0, stage: 1, runDir });
  assert.deepEqual(readdirSync(join(root, 'runs')).sort(), ['real--evolved--0--0', 'real--evolved--0--0--unfinished-1', 'real--evolved--0--0--unfinished-2'], 'the finished run was read, not taken again');
  // a run that broke and left its error record - the driver writes it as JSON, indented - is read, not repeated: the driver is not started for it
  const record = (name: string, error: string): string => {
    const dir = join(root, 'runs', name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'driver-error.json'), JSON.stringify({ error, confined: 0, envCleared: [], durationMs: 3 }, null, 1));
    return dir;
  };
  const brokeDir = record('real--evolved--1--0', 'TypeError: boom\n    at x');
  assert.deepEqual(await driverExecutor(setup)({ task, arm: 'evolved', run: 1, attempt: 0, stage: 1, runDir: brokeDir }), { kind: 'fault', fault: 'instrument', why: 'the run broke', error: 'TypeError: boom' }, 'the message comes out of the record, and only its first line');
  assert.equal(existsSync(join(brokeDir, 'result.json')), false, 'the driver was not started for it');
  const providerDir = record('real--evolved--1--1', 'Error: provider: failed after 6 attempts (u): fetch failed\n    at chat');
  assert.deepEqual(await driverExecutor(setup)({ task, arm: 'evolved', run: 1, attempt: 1, stage: 1, runDir: providerDir }), { kind: 'fault', fault: 'provider', why: 'the provider failed', error: 'Error: provider: failed after 6 attempts (u): fetch failed' }, 'and whose fault it was is read the same way');
  const rawDir = record('real--evolved--1--2', 'raw text');
  writeFileSync(join(rawDir, 'driver-error.json'), 'TypeError: raw\n    at x');
  assert.deepEqual(await driverExecutor(setup)({ task, arm: 'evolved', run: 1, attempt: 2, stage: 1, runDir: rawDir }), { kind: 'fault', fault: 'instrument', why: 'the run broke', error: 'TypeError: raw' }, 'a record that is not JSON is read as the text it is');
  // a driver that refuses to start, and one that never ends: both the instrument's, each in its own words
  const script = (name: string, body: string): string => { const p = join(root, name); writeFileSync(p, `${body}\n`); return p; };
  const refuses = join(root, 'refuses');
  const refused = await driverExecutor({ ...setup, driver: script('refuse.mjs', "process.stderr.write('hmh: this run directory already holds a result\\n'); process.exitCode = 2;") })({ task, arm: 'evolved', run: 2, attempt: 0, stage: 1, runDir: refuses });
  assert.deepEqual(refused, { kind: 'fault', fault: 'instrument', why: 'the driver refused to start', error: 'hmh: this run directory already holds a result' });
    const hangs = join(root, 'hangs');
    const asked = Date.now();
    const hung = await driverExecutor({ ...setup, waitMs: () => 500, driver: script('hang.mjs', 'setInterval(() => {}, 1000);') })({ task, arm: 'evolved', run: 3, attempt: 0, stage: 1, runDir: hangs });
    assert.deepEqual(hung, { kind: 'fault', fault: 'instrument', why: 'the driver did not end' });
    assert.ok(Date.now() - asked < 60_000, `the wait asked for is the wait given: ${Date.now() - asked} ms`);
  assert.deepEqual([existsSync(join(refuses, 'home', 'config.json')), existsSync(join(hangs, 'home', 'config.json'))], [false, false], 'the key is gone however the driver ended');
}));

/** This run's own names: nothing left behind by an earlier run carries them.
 *  On 2026-12-15 a probe left behind by a run that hung was counted by the
 *  next run, and the next run's known answer did not come out. The probes
 *  end by themselves after five minutes, should they ever be left behind. */
const RUN = `${process.pid.toString(36)}${Date.now().toString(36)}`;
const TREE_TEST = `hmh-tree-test-${RUN}.mjs`;
const TREE_PROBE = `hmh-driver-probe-${RUN}`;
const HANG_FILE = `hang-driver-e2e-${RUN}.test.mjs`;
const HANG_PROBE = `hmh-driver-hang-${RUN}`;
// and once more when the file ends: a test that was timed out never gets to its own finally
after(() => stopThem(TREE_TEST, TREE_PROBE, HANG_FILE, HANG_PROBE));

// a minute: a driver that is never stopped would be waited for for good, and the test must say so instead
test('a driver that does not end is stopped whole: what it started goes with it', { timeout: 60_000 }, () => withRoot(async (root) => {
  // the stand-in starts a process that never ends - detached, as a test that means to leave something
  // behind does; started any other way it would die with its parent, and nothing whole would be left to stop
  const needles = [TREE_PROBE, TREE_TEST];
  const driver = join(root, TREE_TEST);
  writeFileSync(driver, ["import { spawn } from 'node:child_process';", `spawn(process.execPath, ['-e', 'setTimeout(() => {}, 300000)', '${TREE_PROBE}'], { detached: true, stdio: 'ignore' }).unref();`, 'setInterval(() => {}, 1000);', ''].join('\n'));
  const setup = { driver, loader: null, provider: { baseUrl: 'http://127.0.0.1:1/v1', apiKey: KEY, model: 'm' }, skills: null, controlSkills: null, expect: () => null };
  const task = await loadAgenticTask(validTask(join(root, 'tasks'), 'real'));
  let clean = false;
  try {
    const ended = startDriver(setup, { task, arm: 'evolved', run: 0, attempt: 0, stage: 1, runDir: join(root, 'run') }, 12_000);
    // known-answer: the stand-in really started something, and both are really still there
    assert.equal(await processesBecome(needles, 2), 2, 'the stand-in and its probe are not both on the machine');
    const got = await ended;
    assert.deepEqual([got.timedOut, got.stderr], [true, '']);
    // and it is gone with the driver - not left running on the machine
    clean = (await processesBecome(needles, 0)) === 0;
    assert.ok(clean, 'what the driver started outlived it');
  } finally {
    // a test that fails must not leave the probe behind
    if (!clean) stopThem(...needles);
  }
}));

/** A test file that never finishes, and that starts a process which never
 *  ends either - detached, so that stopping the runner alone would leave it.
 *  The test keeps its own loop alive with a timer: a child started detached
 *  and unref'ed does not, on node 22, and the test then ends by itself in
 *  half a second (CI, 2026-12-15). */
const hangTest = (): string => [
  "import test from 'node:test';",
  "import { spawn } from 'node:child_process';",
  "test('hangs', () => {",
  `  spawn(process.execPath, ['-e', 'setTimeout(() => {}, 300000)', '${HANG_PROBE}'], { detached: true, stdio: 'ignore' }).unref();`,
  '  setInterval(() => {}, 60_000);',
  "  return new Promise(() => {});",
  "});",
  '',
].join('\n');

test("through the real driver: the task's time limit ends a run_tests that hangs - a timeout on record, in the task's own time, and nothing left running", { timeout: 60_000 }, () => withRoot(async (root) => {
  const dir = validTask(join(root, 'tasks'), 'real');
  // a task of four seconds
  writeFileSync(join(dir, 'task.json'), JSON.stringify({ id: 'real', visibleTests: ['greet.test.mjs'], truthTests: ['truth.test.mjs'], timeoutMs: 4_000 }));
  const needles = [HANG_PROBE, HANG_FILE];
  // the agent writes a test that hangs, and calls run_tests on it (the night of 2026-12-15, 04:59)
  const model = await scriptedWorker([
    { call: { name: 'write_file', arguments: { path: HANG_FILE, content: hangTest() } } },
    { call: { name: 'run_tests', arguments: {} } },
  ]);
  let clean = false;
  try {
    const task = await loadAgenticTask(dir);
    const runDir = join(root, 'runs', 'real--control--0--0');
    const setup = { driver: DRIVER, loader: LOADER, provider: { baseUrl: model.url, apiKey: KEY, model: 'scripted' }, skills: null, controlSkills: null, expect: () => ({ truth: 1, visible: 1 }) };
    const t0 = Date.now();
    const out = await driverExecutor(setup)({ task, arm: 'control', run: 0, attempt: 0, stage: 0, runDir });
    const elapsed = Date.now() - t0;
    assert.deepEqual([out.kind, out.kind === 'judged' ? [out.passed, out.reason] : out], ['judged', [false, 'timeout']], "the task's own time limit is the run's failure");
    assert.ok(elapsed < 30_000, `the run took ${elapsed} ms: it waited for something other than its own time limit`);
    // known-answer: run_tests was called, and came back in seconds - cut by the task's limit, not held to the five minutes of its own
    const trace = readFileSync(join(runDir, 'trace.jsonl'), 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as { t: string; kind: string; name?: string; output?: string });
    const call = trace.find((e) => e.kind === 'tool_call' && e.name === 'run_tests');
    const back = trace.find((e) => e.kind === 'tool_result' && e.name === 'run_tests');
    assert.ok(call !== undefined && back !== undefined, 'run_tests was called, and it came back');
    assert.match(back!.output!, /did not finish within the time limit/);
    const held = Date.parse(back!.t) - Date.parse(call!.t);
    assert.ok(held < 10_000, `run_tests was held for ${held} ms`);
    clean = (await processesBecome(needles, 0)) === 0;
    assert.ok(clean, 'what run_tests started outlived the run');
  } finally {
    if (!clean) stopThem(...needles);
    await model.close();
  }
}));

test('stage 0 through the real driver on one task: five runs of the control arm, each judged against the workspace it left', () => withRoot(async (root) => {
  validTask(join(root, 'tasks'), 'real');
  // the first run's agent breaks the import; the script is used up after that and the other four change nothing
  const model = await scriptedWorker([{ call: { name: 'write_file', arguments: { path: 'greet.mjs', content: "throw new Error('boom');\n" } } }, { text: 'nothing to do' }]);
  try {
    const out = join(root, 'out');
    const skills = skillsAt(root, 'evolved-skills'), controlSkills = skillsAt(root, 'control-skills', 'base');
    const report = await runAgentic({ tasks: join(root, 'tasks'), out, config: configOf(root, { baseUrl: model.url, apiKey: KEY, model: 'scripted' }), skills, controlSkills, seed: 11, stage0: true });
    assert.deepEqual([report.stopped, report.runsDone, report.stage0?.verdict], [null, 5, 'too-few-tasks']);
    assert.equal(report.stage0!.reason, '0 tasks between the ceiling and the floor: under 10, add tasks');
    assert.deepEqual(report.stage0!.tasks.map((t) => [t.task, t.passes, t.runs, t.class]), [['real', 0, 5, 'floor']]);
    const plan = JSON.parse(readFileSync(join(out, 'plan.json'), 'utf8'));
    assert.deepEqual([plan.seed, plan.model, plan.tasks, 'skills' in plan, 'controlSkills' in plan], [11, 'scripted', fingerprint(join(root, 'tasks')), false, false], 'the plan names the model and the task set - and no skills: stage 0 has no arms');
    assert.equal(readFileSync(join(out, 'plan.json'), 'utf8').includes(KEY), false, 'and no key');
    const all = lines(out);
    assert.deepEqual(all.map((l) => [l.task, l.arm, l.run, l.attempt, l.stage, l.passed]), Array.from({ length: 5 }, (_, i) => ['real', 'control', i, 0, 0, false]));
    for (const l of all) {
      assert.deepEqual([l.judge?.outcome, l.reason, l.judge?.reason, l.judge?.truthPass, l.judge?.visiblePass, l.dir], ['fail', 'final', l.run === 0 ? 'did-not-run' : 'assertion', 0, l.run === 0 ? 0 : 1, `runs/real--control--${l.run}--0`], l.run === 0 ? 'the first run broke the import: no test ran - said so because the controls counted one' : 'the other four changed nothing: the truth still fails and the visible test still passes');
      assert.deepEqual([l.confined, typeof l.tokens, typeof l.durationMs], [0, 'number', 'number'], 'nothing was refused in these runs, and what was spent and how long it took are on record');
      assert.equal(existsSync(join(out, l.dir, 'home', 'config.json')), false, 'no copy of the key is left in a run directory');
      assert.deepEqual([existsSync(join(out, l.dir, 'home', 'skills', 'base', 'SKILL.md')), existsSync(join(out, l.dir, 'home', 'skills', 'tip'))], [true, false], 'stage 0 is the control arm: it gets the control arm\'s skills and none of the evolved arm\'s');
      assert.ok(existsSync(join(out, l.dir, 'transcript.json')) && existsSync(join(out, l.dir, 'result.json')), 'what the driver left is kept');
    }
    assert.deepEqual([readdirSync(join(out, 'runs')), existsSync(join(out, '.controls'))], [Array.from({ length: 5 }, (_, i) => `real--control--${i}--0`), false], "and the controls' copies of the workspaces are not left behind");
    // the script is followed once across the five runs: the write and an answer in the first, then one answer in each of the other four
    assert.equal(model.seen.filter((s) => s.tools > 0).length, 6, 'no request beyond the script: nothing else in a run talks to the model');
    assert.equal(model.seen.filter((s) => s.tools > 0 && s.messages.some((m) => m.role === 'tool')).length, 1, 'only the first run ever called a tool');
  } finally { await model.close(); }
}));

test('stage 1 through the real driver on one pair: each arm in a run of its own with its own skills, the pair read and counted again', () => withRoot(async (root) => {
  validTask(join(root, 'tasks'), 'real');
  // a seed whose published order puts the evolved arm first: the script is followed across both runs, and it is the evolved arm's agent that fixes the greet
  const seed = [11, 12, 13, 14, 15, 16].find((s) => schedule(['real'], 1, s)[0]!.arm === 'evolved')!;
  const model = await scriptedWorker([
    { call: { name: 'edit_file', arguments: { path: 'greet.mjs', old_string: "'Hello, '", new_string: "'Hello '" } } }, { text: 'fixed' },
    { call: { name: 'read_file', arguments: { path: 'greet.mjs' } } }, { text: 'looks fine' },
  ]);
  try {
    const out = join(root, 'out');
    // a stage 0 that keeps the one task: its reading is what stage 1 measures against
    mkdirSync(out);
    writeFileSync(join(out, 'stage0.json'), JSON.stringify({ verdict: 'run', runs: 1, reason: '1 task enters stage 1 with 1 run each arm', tasks: [{ task: 'real', passes: 2, runs: 5, rate: 0.4, shrunk: 0.4, class: 'middle' }], kept: ['real'], headroom: {} }));
    const skills = skillsAt(root, 'evolved-skills'), controlSkills = skillsAt(root, 'control-skills', 'base');
    const report = await runAgentic({ tasks: join(root, 'tasks'), out, config: configOf(root, { baseUrl: model.url, apiKey: KEY, model: 'scripted' }), skills, controlSkills, seed, stage1: true });
    assert.deepEqual([report.stopped, report.runsDone, report.instrumentFaults, report.secondCount], [null, 2, 0, []]);
    const e = report.evaluation!;
    assert.deepEqual([e.measured, e.primary.pairs, e.primary.better, e.primary.worse, e.primary.same, e.primary.verdict], [['real'], 1, 1, 0, 0, 'nothing-shown'], 'one pair going the evolved arm\'s way is no evidence of anything');
    assert.deepEqual(lines(out).map((l) => [l.arm, l.attempt, l.passed, l.judge?.reason, l.tokens !== null]), [['evolved', 0, true, 'ok', true], ['control', 0, false, 'assertion', true]], 'in the published order');
    for (const l of lines(out)) {
      const own = l.arm === 'evolved' ? 'tip' : 'base', other = l.arm === 'evolved' ? 'base' : 'tip';
      assert.deepEqual([existsSync(join(out, l.dir, 'home', 'skills', own, 'SKILL.md')), existsSync(join(out, l.dir, 'home', 'skills', other)), existsSync(join(out, l.dir, 'home', 'config.json'))], [true, false, false], `${l.arm}: its own skills, none of the other arm's, and no key left`);
    }
    assert.equal(readFileSync(join(out, 'runs', 'real--evolved--0--0', 'ws', 'greet.mjs'), 'utf8'), "export const greet = (n) => 'Hello ' + n;\n", 'the evolved arm fixed the workspace it was given');
    assert.deepEqual(JSON.parse(readFileSync(join(out, 'report.json'), 'utf8')).evaluation.primary.pairs, 1);
  } finally { await model.close(); }
}));
