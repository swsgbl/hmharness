/**
 * agentic-run - the two arms of the pre-registered evaluation, run in order
 * and read (stage 3.4 of the self-evolution plan, third of five: the second
 * half - agentic-driver.ts is the first).
 *
 *   hmh bench --agentic=<tasks> --stage0 --config=<file> --seed=N [--out=<dir>]
 *   hmh bench --agentic=<tasks> --stage1 --config=<file> --seed=N --skills=<dir>
 *
 * What it does, and what it refuses to do:
 * - Nothing is spent on a task that fails its controls: the set is checked
 *   first, without a model, and one bad task stops the whole set.
 * - The provider comes from the one config file it is given by name. Only
 *   the provider is read from it; it is written into a run's isolated home
 *   just before the driver starts, and that file is removed the moment the
 *   driver has ended. The real home is never read for a key.
 * - Every run is one directory and one line of runs.jsonl, appended as it
 *   happens. An evaluation that was interrupted continues where its records
 *   end: a run that was judged is not run again, and a run whose directory
 *   holds a finished run is read, not repeated.
 * - The seed is written down before anything runs and may not change; nor
 *   may the model or the task set, nor - once stage 1 starts - the skills.
 * - In stage 1 the pair is what is run again (protocol 6.2): when a side is
 *   lost, the attempt is lost with it, and both sides go to the next attempt
 *   - the one that had already passed included. At most twice; then the
 *   pair is void.
 * - A provider's fault is run again. Before every attempt the provider's
 *   endpoint is asked whether it answers at all; while it does not, the
 *   attempt waits: an endpoint that is down takes the attempt in its way,
 *   and must not take the two after it as well (2026-12-15: one that was
 *   down for an hour took three attempts from a run and voided it). An
 *   endpoint still down when the wait is over stops the evaluation - nothing
 *   was taken, and the next call goes on where the record says. So does a
 *   fault of the instrument - a write outside the run, a judge that cannot
 *   read what it got, a driver that did not end: it is repaired first.
 *   Instrument faults are counted on their own and are never a task's failure.
 * - A run directory that a run left without ending (the command was stopped)
 *   is not built on: it is put beside the run, named --unfinished-N, and the
 *   run starts over clean - nothing of a half-finished run reaches the next.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseJsonText, type HmhConfig, type ProviderConfig } from '@hmharness/kernel';
import { checkTaskSet, isolationOf, judgeWorkspace, loadAgenticTask, stopTree, type AgenticTask, type JudgeResult, type TaskSetCheck, type TestCount } from '@hmharness/evaluation';
import { MAX_ATTEMPTS, PREREG_NULL_RUNS, readEvaluation, reconcile, schedule, stage0, type EvaluationReport, type PlannedRun, type Reading, type RunRecord, type Stage0 } from '@hmharness/evolution';
import type { DriverResult } from './agentic-driver.ts';

export type Arm = 'evolved' | 'control';
export type Fault = 'provider' | 'instrument';

export interface JudgeNote { outcome: string; reason: string; truthPass: number; truthTotal: number; visiblePass: number; visibleTotal: number }

/** One run as runs.jsonl keeps it: the protocol's run record, with what the driver and the judge said. */
export interface RunLine extends RunRecord {
  stage: 0 | 1;
  attempt: number;
  reason?: string;
  judge?: JudgeNote | null;
  tokens?: number | null;
  confined?: number;
  durationMs?: number;
  /** under the output directory */
  dir: string;
  /** the first line of the error record of a run that broke */
  error?: string;
}

export type Outcome =
  | { kind: 'judged'; passed: boolean; reason: string; tokens: number | null; judge: JudgeNote | null; confined: number; durationMs: number; /** how many compactions the run's context manager made */ compactions: number }
  | { kind: 'fault'; fault: Fault; why: string; error?: string; durationMs?: number };

const firstLine = (s: string): string => s.split('\n', 1)[0] ?? '';
const read = (p: string): string | null => (existsSync(p) ? readFileSync(p, 'utf8') : null);
/** The driver's error record is JSON with the message under `error`. It is
 *  read as that when it is, and as the text itself when it is not. */
const errorText = (file: string): string | null => {
  const text = read(file);
  if (text === null) return null;
  try {
    const record = JSON.parse(text) as { error?: unknown } | null;
    if (record && typeof record.error === 'string') return record.error;
  } catch { /* not JSON: the text is the record */ }
  return text;
};

/** Whose fault a broken run is. The kernel's own words for a provider that
 *  kept failing are the provider's. Anything else - a key the provider
 *  refuses, a request it will not take, a driver that crashed - is the
 *  instrument's, and is repaired before anything else runs. */
export function faultOf(error: string): Fault {
  return /provider: (failed after \d+ attempts|response had no choices)/.test(error) ? 'provider' : 'instrument';
}

export interface RunFiles { result: string | null; error: string | null }

/** What a run directory says, read in the order that matters: a broken run
 *  first, then the fence, then the task's own time limit, and only then the
 *  judge - the truth of a run is its workspace, never the agent's word. */
export async function outcomeOf(files: RunFiles, judge: () => JudgeResult | Promise<JudgeResult>): Promise<Outcome> {
  if (files.error !== null) {
    const fault = faultOf(files.error);
    return { kind: 'fault', fault, why: fault === 'provider' ? 'the provider failed' : 'the run broke', error: firstLine(files.error) };
  }
  if (files.result === null) return { kind: 'fault', fault: 'instrument', why: 'the driver ended without a result and without an error record' };
  let r: Partial<DriverResult>;
  try { r = JSON.parse(files.result) as Partial<DriverResult>; } catch { return { kind: 'fault', fault: 'instrument', why: 'the result cannot be read' }; }
  if (r.oobWrites !== 0 || r.childOobWrites !== 0) {
    return { kind: 'fault', fault: 'instrument', why: r.oobWrites === null || r.childOobWrites === null ? 'the trace of writes outside the run is not whole' : 'a write landed outside the run directory' };
  }
  const tokens = r.usage ? r.usage.promptTokens + r.usage.completionTokens : null;
  const confined = r.confined ?? 0;
  const compactions = r.compactions ?? 0;
  if (r.timedOut || r.reason === 'timeout') return { kind: 'judged', passed: false, reason: 'timeout', tokens, judge: null, confined, durationMs: r.durationMs ?? 0, compactions };
  // the driver's only clock is the task's; a result that says "interrupted" without that clock having rung was stopped by something else, and its half-finished workspace is no reading
  if (r.reason === 'interrupted') return { kind: 'fault', fault: 'instrument', why: 'the run was stopped before it ended' };
  const v = await judge();
  const note: JudgeNote = { outcome: v.outcome, reason: v.reason, truthPass: v.truthPass, truthTotal: v.truthTotal, visiblePass: v.visiblePass, visibleTotal: v.visibleTotal };
  if (v.outcome === 'harness') return { kind: 'fault', fault: 'instrument', why: `the judge could not read the run: ${v.reason}` };
  return { kind: 'judged', passed: v.outcome === 'pass', reason: String(r.reason ?? ''), tokens, judge: note, confined, durationMs: r.durationMs ?? 0, compactions };
}

/** The provider an explicit config file names for chat, the way the kernel
 *  resolves it: the one routing.chat names when it names one with an
 *  address, else the top-level provider. Nothing else in that file is read. */
export function providerOf(text: string): ProviderConfig | null {
  const raw = parseJsonText(text) as { provider?: ProviderConfig; providers?: Record<string, ProviderConfig>; routing?: Record<string, string> } | null;
  if (!raw || typeof raw !== 'object') return null;
  const named = raw.routing?.chat ? raw.providers?.[raw.routing.chat] : undefined;
  const chosen = named?.baseUrl ? named : raw.provider;
  return chosen && chosen.baseUrl && chosen.model ? chosen : null;
}

/* ------------------------------ the records ------------------------------ */

const RECORDS = 'runs.jsonl';

function readRecords(file: string): RunLine[] {
  const text = read(file);
  if (text === null) return [];
  return text.split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as RunLine);
}

/** Where a planned run of stage 0 stands: judged already, void already (every
 *  attempt lost), or to be run - from the first attempt that has no record. */
export function standingOf(records: readonly RunLine[], key: { stage: 0 | 1; task: string; arm: Arm; run: number }): { done: boolean; nextAttempt: number } {
  const mine = records.filter((r) => r.stage === key.stage && r.task === key.task && r.arm === key.arm && r.run === key.run);
  if (mine.some((r) => r.passed != null)) return { done: true, nextAttempt: 0 };
  const lost = new Set(mine.filter((r) => r.fault !== undefined).map((r) => r.attempt));
  let next = 0;
  while (lost.has(next)) next++;
  return { done: lost.size >= MAX_ATTEMPTS, nextAttempt: next };
}

const tokensOf = (records: readonly RunLine[]): number => records.reduce((n, r) => n + (typeof r.tokens === 'number' ? r.tokens : 0), 0);
/** Everything spent so far, both stages: what the budget is read against. */
const spent = (records: readonly RunLine[]): number => tokensOf(records);

/** What each stage has spent so far, as the records stand. */
export function spentOf(records: readonly RunLine[]): { stage0: number; stage1: number } {
  return { stage0: tokensOf(records.filter((r) => r.stage === 0)), stage1: tokensOf(records.filter((r) => r.stage === 1)) };
}

/** The null arm as stage 0 put it on record: how many runs were judged and
 *  what one cost in the middle. Stage 1's price is read from it (protocol
 *  10: once stage 0 is in, the estimate is made again from what was
 *  measured, and published). */
export function nullArmOf(records: readonly RunLine[]): { runs: number; median: number | null } {
  const judged = records.filter((r) => r.stage === 0 && r.passed != null);
  const cost = judged.map((r) => r.tokens).filter((t): t is number => typeof t === 'number').sort((a, b) => a - b);
  const middle = cost.length >> 1;
  return { runs: judged.length, median: cost.length ? (cost.length % 2 ? cost[middle]! : (cost[middle - 1]! + cost[middle]!) / 2) : null };
}

function readingsOf(records: readonly RunLine[], tasks: readonly string[], stage: 0 | 1): Reading[] {
  return tasks.map((task) => {
    const judged = records.filter((r) => r.stage === stage && r.task === task && r.arm === 'control' && r.passed != null);
    return { task, runs: judged.length, passes: judged.filter((r) => r.passed === true).length };
  });
}

function toLine(key: Key, attempt: number, out: Outcome, dir: string): RunLine {
  const base = { task: key.task.meta.id, run: key.run, arm: key.arm, attempt, stage: key.stage, dir };
  if (out.kind === 'judged') return { ...base, passed: out.passed, tokens: out.tokens, reason: out.reason, judge: out.judge, confined: out.confined, durationMs: out.durationMs };
  return { ...base, passed: null, fault: out.fault, tokens: null, ...(out.error ? { error: out.error } : {}), ...(out.durationMs !== undefined ? { durationMs: out.durationMs } : {}) };
}

function lineText(key: Key, attempt: number, out: Outcome): string {
  const head = `${key.task.meta.id} ${key.arm} ${key.run} attempt ${attempt}:`;
  if (out.kind === 'fault') return `${head} VOID (${out.fault} - ${out.why})`;
  const judge = out.judge ? `truth ${out.judge.truthPass}/${out.judge.truthTotal}, visible ${out.judge.visiblePass}/${out.judge.visibleTotal}` : 'not judged';
  return `${head} ${out.passed ? 'PASS' : 'FAIL'} (${judge}; ${out.reason}) ${out.tokens ?? '?'} tokens`;
}

/** Why a run or a pair is void, counted by attempt and by whose fault it was. */
function voidText(mine: readonly RunLine[]): string {
  const ofKind = (fault: Fault): number => new Set(mine.filter((r) => r.fault === fault).map((r) => r.attempt)).size;
  const instrument = ofKind('instrument');
  return instrument === 0 ? `void, ${MAX_ATTEMPTS} attempts lost to the provider` : `void, ${MAX_ATTEMPTS} attempts spent: ${ofKind('provider')} lost to the provider, ${instrument} to the instrument`;
}

/* ------------------------------ the driver ------------------------------ */

export interface ExecRequest { task: AgenticTask; arm: Arm; run: number; attempt: number; stage: 0 | 1; runDir: string }
/** One run: prepare the directory, start the driver, wait, read what it left. */
export type Execute = (req: ExecRequest) => Promise<Outcome>;

export interface DriverSetup {
  driver: string;
  /** the TypeScript loader, when the driver is run from source */
  loader: string | null;
  provider: ProviderConfig;
  /** the evolved arm's skills; the control arm's when it has any */
  skills: string | null;
  controlSkills: string | null;
  /** the context manager the arm runs under, when the instrument names one (the gate of a part: the arms differ by it); absent, the run is asked on the legacy prune */
  contextManager?: HmhConfig['contextManager'];
  /** what the controls counted on a task */
  expect: (task: AgenticTask) => TestCount | null;
  /** how long the driver may take before it is stopped; the task's own time
   *  limit and two more minutes unless a test says otherwise */
  waitMs?: (task: AgenticTask) => number;
}

const SELF = fileURLToPath(import.meta.url);
/** The driver as this file finds it: the same directory, in the same shape. */
export const DRIVER = join(dirname(SELF), `agentic-driver${SELF.endsWith('.ts') ? '.ts' : '.js'}`);
/** The loader the driver is started with; the gate of a proposal's task starts it the same way (agentic-gate.ts). */
export const LOADER: string | null = SELF.endsWith('.ts') ? (() => { try { return import.meta.resolve('tsx'); } catch { return 'tsx'; } })() : null;

interface Ended { exit: number | null; timedOut: boolean; stderr: string }

/** Start the driver and wait for it to end. It is given the task's own time
 *  limit and two more minutes; one that is still running after that is
 *  stopped whole - the driver and everything it started, a test run of its
 *  own included (2026-12-15: one was going when its driver was stopped, and
 *  only the driver was). A driver that does not end is not a run that can be
 *  waited out. */
export function startDriver(setup: DriverSetup, req: ExecRequest, killAfterMs: number): Promise<Ended> {
  const args = [...(setup.loader ? ['--import', setup.loader] : []), setup.driver, req.runDir, req.task.dir];
  return new Promise((resolvePromise) => {
    const child = spawn(process.execPath, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true, detached: process.platform !== 'win32' });
    let stderr = '', timedOut = false;
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (d: string) => { stderr = (stderr + d).slice(-4000); });
    const timer = setTimeout(() => { timedOut = true; if (child.pid !== undefined) stopTree(child.pid); }, killAfterMs);
    child.on('error', (e) => { clearTimeout(timer); resolvePromise({ exit: null, timedOut: false, stderr: stderr + String(e) }); });
    child.on('close', (exit) => { clearTimeout(timer); resolvePromise({ exit, timedOut, stderr }); });
  });
}

/** What is in a skills directory goes into the run's `skills/`, whatever the
 *  directory is called. */
function copySkills(from: string, to: string): void {
  for (const name of readdirSync(from)) cpSync(join(from, name), join(to, name), { recursive: true });
}

/** A directory a run left without ending is not built on: the home would
 *  carry what the half-finished run wrote. The provider's file is taken out
 *  first - a run stopped between its start and its end leaves it there, key
 *  and all (2026-12-14) - then the directory is put beside the run, named
 *  for what it is, and kept. The rest of the home is kept as it was found:
 *  it is what tells how far the run got. */
function putAside(runDir: string): void {
  rmSync(join(runDir, 'home', 'config.json'), { force: true });
  for (let n = 1; ; n++) {
    const aside = `${runDir}--unfinished-${n}`;
    if (existsSync(aside)) continue;
    renameSync(runDir, aside);
    return;
  }
}

/** The executor as it is used: the run directory is laid out for the driver
 *  (the arm's skills, the one provider), the driver runs, and the workspace
 *  it left is judged against what the controls counted. The provider's file
 *  is gone before this returns, however the run ended. A directory that
 *  already holds a finished run is read, not repeated - the evaluation was
 *  interrupted between the run and its line; one that holds no finished run
 *  is put aside, and the run starts over clean. */
export function driverExecutor(setup: DriverSetup): Execute {
  return async (req) => {
    const home = join(req.runDir, 'home'), config = join(home, 'config.json');
    const files = (): RunFiles => ({ result: read(join(req.runDir, 'result.json')), error: errorText(join(req.runDir, 'driver-error.json')) });
    const judge = (): Promise<JudgeResult> => judgeWorkspace(req.task, join(req.runDir, 'ws'), setup.expect(req.task));
    const left = files();
    if (left.result !== null || left.error !== null) return await outcomeOf(left, judge);
    if (existsSync(req.runDir)) putAside(req.runDir);
    mkdirSync(join(home, 'skills'), { recursive: true });
    const skills = req.arm === 'evolved' ? setup.skills : setup.controlSkills;
    if (skills) copySkills(skills, join(home, 'skills'));
    // the run's configuration is the instrument's own: the provider, and the context management it names for this arm
    writeFileSync(config, JSON.stringify({ provider: setup.provider, ...(setup.contextManager ? { contextManager: setup.contextManager } : {}) }, null, 2));
    try {
      const ended = await startDriver(setup, req, (setup.waitMs ?? ((t: AgenticTask) => (t.meta.timeoutMs ?? 600_000) + 120_000))(req.task));
      if (ended.timedOut) return { kind: 'fault', fault: 'instrument', why: 'the driver did not end' };
      if (ended.exit === 2) return { kind: 'fault', fault: 'instrument', why: 'the driver refused to start', error: firstLine(ended.stderr) };
      return await outcomeOf(files(), judge);
    } finally {
      rmSync(config, { force: true });
    }
  };
}

/* ------------------------------ the provider's endpoint ------------------------------ */

const WAITS = 'waits.jsonl';
/** How long one probe of the provider's endpoint may take, and how long until it is asked again while it does not answer. */
const ASK_MS = 10_000;
const AGAIN_MS = 30_000;
/** How long an attempt waits for the provider's endpoint, in seconds, unless the command says otherwise. */
export const PROVIDER_WAIT_S = 30 * 60;

/** A wait before an attempt: when it began and ended, how many probes it took, and whether the endpoint answered in the end. */
export interface EndpointWait { from: number; until: number; asks: number; answered: boolean }

/** The endpoint as it is asked: the model list of the provider's base address. */
const askedUrl = (baseUrl: string): string => `${baseUrl.replace(/\/+$/, '')}/models`;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Whether the endpoint answers at all. Any status is an answer - an unauthenticated GET is refused with a 401, and that too says the way is open; only when nothing comes back is it down. No key is sent. */
async function answers(url: string, timeoutMs: number): Promise<boolean> {
  try { await fetch(url, { signal: AbortSignal.timeout(timeoutMs), redirect: 'manual' }); return true; } catch { return false; }
}

/** No attempt is taken while the provider's endpoint does not answer. Asked
 *  once before every attempt; while it does not answer, asked again every
 *  half minute, for at most as long as the command allows. A wait is said as
 *  it begins and as it ends, and is one line of waits.jsonl. Returns true
 *  when the evaluation stops here: the endpoint is still down, nothing was
 *  taken, and the next call goes on where the record says. */
export async function endpointReady(ctx: Ctx, key: Key): Promise<boolean> {
  // nothing to ask: no endpoint is named (a test that brings its own executor), or the command said not to wait
  if (ctx.endpoint === undefined) return false;
  const waitMs = (ctx.opts.providerWaitS ?? PROVIDER_WAIT_S) * 1000;
  if (waitMs <= 0) return false;
  // a short wait is asked short and often, so that a test need not sit through half an hour of it
  const askMs = Math.min(ASK_MS, Math.floor(waitMs / 3)), againMs = Math.min(AGAIN_MS, Math.floor(waitMs / 10));
  const url = askedUrl(ctx.endpoint);
  const name = `${key.task.meta.id} ${key.arm} ${key.run}`;
  const from = Date.now();
  if (await answers(url, askMs)) return false;
  ctx.opts.log?.(`${name}: the provider's endpoint does not answer - no attempt is taken until it does (waiting up to ${Math.round(waitMs / 1000)} s)`);
  let asks = 1;
  let answered = false;
  while (!answered && Date.now() - from + askMs <= waitMs) {
    await sleep(againMs);
    asks++;
    answered = await answers(url, askMs);
  }
  const wait: EndpointWait = { from, until: Date.now(), asks, answered };
  ctx.waits.push(wait);
  appendFileSync(join(ctx.opts.out, WAITS), JSON.stringify(wait) + '\n');
  if (answered) {
    ctx.opts.log?.(`${name}: the provider's endpoint answers again after ${Math.round((wait.until - from) / 1000)} s`);
    return false;
  }
  ctx.stopped = `${name}: the provider's endpoint has not answered for ${Math.round(waitMs / 1000)} s, no further attempt was taken - run the same command again to go on from the records`;
  return true;
}

/* ------------------------------ the two stages ------------------------------ */

interface Key { stage: 0 | 1; task: AgenticTask; arm: Arm; run: number }
interface Ctx {
  opts: RunOptions;
  tasks: readonly AgenticTask[];
  seed: number;
  records: RunLine[];
  file: string;
  execute: Execute;
  runsDone: number;
  stopped: string | null;
  /** said when a node_modules sits above the out directory (isolationOf) */
  under?: string;
  /** the provider's base address, asked before every attempt; undefined when no provider is named */
  endpoint?: string;
  /** the waits before attempts in this call */
  waits: EndpointWait[];
}

/** One run of one attempt: the driver's answer, on record the moment it is in. */
async function runOnce(ctx: Ctx, key: Key, attempt: number): Promise<Outcome> {
  const runDir = join(ctx.opts.out, 'runs', `${key.task.meta.id}--${key.arm}--${key.run}--${attempt}`);
  const out = await ctx.execute({ task: key.task, arm: key.arm, run: key.run, attempt, stage: key.stage, runDir });
  const line = toLine(key, attempt, out, relative(ctx.opts.out, runDir).replace(/\\/g, '/'));
  appendFileSync(ctx.file, JSON.stringify(line) + '\n');
  ctx.records.push(line);
  ctx.runsDone++;
  ctx.opts.log?.(lineText(key, attempt, out));
  return out;
}

/** The budget, read before every run: once it is reached nothing further is
 *  started. Returns true when the evaluation stops here. */
function overBudget(ctx: Ctx): boolean {
  if (ctx.opts.maxTokens === undefined || spent(ctx.records) < ctx.opts.maxTokens) return false;
  ctx.stopped = `stopped at the token budget: ${spent(ctx.records)} tokens spent, no further run was started`;
  return true;
}

/** A fault of the instrument: the evaluation stops here and the record says where. Returns true. */
function stopFor(ctx: Ctx, key: Key, out: Extract<Outcome, { kind: 'fault' }>): true {
  ctx.stopped = `${key.task.meta.id} ${key.arm} run ${key.run}: ${out.why}${out.error ? ` (${out.error})` : ''}`;
  return true;
}

/** One run of stage 0, to its end: judged, or void after three attempts, or
 *  stopped. Stage 0 is the null arm alone - there is no pair, the run is
 *  what is taken again. Returns true when the evaluation stops here. */
async function oneRun(ctx: Ctx, key: Key): Promise<boolean> {
  const stand = standingOf(ctx.records, { stage: key.stage, task: key.task.meta.id, arm: key.arm, run: key.run });
  if (stand.done) return false;
  let lost = false;
  for (let attempt = stand.nextAttempt; attempt < MAX_ATTEMPTS; attempt++) {
    if (overBudget(ctx)) return true;
    if (await endpointReady(ctx, key)) return true;
    const out = await runOnce(ctx, key, attempt);
    if (out.kind === 'judged') return false;
    if (out.fault === 'instrument') return stopFor(ctx, key, out);
    lost = true;
  }
  if (lost) ctx.opts.log?.(`${key.task.meta.id} ${key.arm} ${key.run}: ${voidText(ctx.records.filter((r) => r.stage === key.stage && r.task === key.task.meta.id && r.run === key.run && r.fault !== undefined))}`);
  return false;
}

/** Stage 0: the control arm, five times on every task, in name order. Its
 *  verdict is written only when every run is on record - none is read from a
 *  stage that did not finish. */
async function stageZero(ctx: Ctx): Promise<Stage0 | null> {
  const byId = new Map(ctx.tasks.map((t) => [t.meta.id, t] as const));
  const ids = [...byId.keys()].sort();
  for (const id of ids) {
    for (let run = 0; run < PREREG_NULL_RUNS && !ctx.stopped; run++) await oneRun(ctx, { stage: 0, task: byId.get(id)!, arm: 'control', run });
    if (ctx.stopped) return null;
  }
  const first = stage0(readingsOf(ctx.records, ids, 0));
  writeFileSync(join(ctx.opts.out, 'stage0.json'), JSON.stringify(first, null, 1));
  return first;
}

function readStage0(file: string): Stage0 | null {
  const text = read(file);
  return text === null ? null : JSON.parse(text) as Stage0;
}

/* ------------------------------ stage 1: the pair ------------------------------ */

interface PairKey { task: string; run: number }
const ARMS = ['evolved', 'control'] as const;
const pairLines = (records: readonly RunLine[], key: PairKey): RunLine[] => records.filter((r) => r.stage === 1 && r.task === key.task && r.run === key.run);
const judgedAt = (mine: readonly RunLine[], arm: Arm, attempt: number): boolean => mine.some((r) => r.arm === arm && r.attempt === attempt && r.passed != null);

/** The first attempt on which both sides of a pair were judged, when there is one: the pair is settled there, and nothing later counts. */
const settledAt = (mine: readonly RunLine[]): number | null => {
  for (const attempt of [...new Set(mine.map((r) => r.attempt))].sort((a, b) => a - b)) {
    if (judgedAt(mine, 'evolved', attempt) && judgedAt(mine, 'control', attempt)) return attempt;
  }
  return null;
};

/** The attempt a pair is on: the first that no side has lost yet. An attempt
 *  is lost the moment either side faults on it, and the pair moves to the
 *  next one - whole. */
const openAttempt = (mine: readonly RunLine[]): number => {
  const lost = new Set(mine.filter((r) => r.fault !== undefined).map((r) => r.attempt));
  let attempt = 0;
  while (lost.has(attempt)) attempt++;
  return attempt;
};

/** One line of the published order in stage 1. The run it names is made at
 *  the attempt its pair is on, when that side still owes one; a side whose
 *  turn is still ahead in the order is left to its turn. When a side is lost,
 *  the pair is taken again at once as far as its turn has come - both sides,
 *  in the published order (protocol 6.2). Returns true when the evaluation
 *  stops here. */
async function plannedRun(ctx: Ctx, plan: readonly PlannedRun[], turn: ReadonlyMap<string, number>, i: number): Promise<boolean> {
  const p = plan[i]!;
  const key: PairKey = { task: p.task, run: p.run };
  const task = ctx.tasks.find((t) => t.meta.id === p.task)!;
  const at = (arm: Arm): number => turn.get(`${key.task}\u0000${key.run}\u0000${arm}`)!;
  let lost = false;
  for (;;) {
    const mine = pairLines(ctx.records, key);
    if (settledAt(mine) !== null) return false;
    const attempt = openAttempt(mine);
    if (attempt >= MAX_ATTEMPTS) {
      if (lost) ctx.opts.log?.(`${key.task} run ${key.run}: ${voidText(mine)}`);
      return false;
    }
    // the side that owes this attempt and whose turn has come, first in the published order; the rest follow in the next pass
    const next = ARMS.filter((arm) => !mine.some((r) => r.arm === arm && r.attempt === attempt) && at(arm) <= i).sort((a, b) => at(a) - at(b))[0];
    if (next === undefined) return false;
    if (overBudget(ctx)) return true;
    const taking: Key = { stage: 1, task, arm: next, run: key.run };
    if (await endpointReady(ctx, taking)) return true;
    const out = await runOnce(ctx, taking, attempt);
    if (out.kind === 'fault') {
      if (out.fault === 'instrument') return stopFor(ctx, taking, out);
      lost = true;
    }
  }
}

/** Stage 1: every run of both arms in the published order, then the report,
 *  read from the records whatever stopped the stage. */
async function stageOne(ctx: Ctx, first: Stage0 | null): Promise<RunReport> {
  const saved = first ?? readStage0(join(ctx.opts.out, 'stage0.json'));
  if (!saved) throw new Error('stage 0 has not been read on that directory: run --stage0 first');
  // a stage 0 that said no gives no number of runs
  if (saved.runs === null) throw new Error(`stage 0 said not to run: ${saved.reason}`);
  const gone = saved.kept.filter((id) => !ctx.tasks.some((t) => t.meta.id === id));
  if (gone.length) throw new Error(`stage 0 kept tasks that are not in the set any more: ${gone.join(', ')}`);
  const plan = schedule(saved.kept, saved.runs, ctx.seed);
  const turn = new Map(plan.map((q, i) => [`${q.task}\u0000${q.run}\u0000${q.arm}`, i] as const));
  for (let i = 0; i < plan.length; i++) if (await plannedRun(ctx, plan, turn, i)) break;
  const runs: RunRecord[] = ctx.records.filter((r) => r.stage === 1).map(({ task, run, arm, passed, attempt, fault, tokens }) => ({ task, run, arm, passed, attempt, fault, tokens }));
  const evaluation = readEvaluation({ stage0: saved.tasks.map(({ task, passes, runs: n }) => ({ task, passes, runs: n })), runs, seed: ctx.seed });
  const report: RunReport = { ...finished(ctx), stage0: saved, evaluation, secondCount: reconcile(evaluation, runs) };
  writeFileSync(join(ctx.opts.out, 'report.json'), JSON.stringify(report, null, 1));
  return report;
}

/** What a directory holds, as one short number: every file's path and
 *  bytes, in order. The plan keeps it for the task set, the model's name
 *  and - once stage 1 starts - each arm's skills: protocol 6.4, a changed
 *  list is a new evaluation. */
export function fingerprint(dir: string | undefined): string | null {
  if (dir === undefined || !existsSync(dir)) return null;
  const hash = createHash('sha256');
  const walk = (at: string): void => {
    for (const name of readdirSync(at).sort()) {
      const p = join(at, name);
      const folder = statSync(p).isDirectory();
      hash.update(`${relative(dir, p).replace(/\\/g, '/')}${folder ? '/' : ''}\n`);
      if (folder) walk(p);
      else hash.update(readFileSync(p));
    }
  };
  walk(dir);
  return hash.digest('hex').slice(0, 16);
}

/** A skills directory as the two arms need it: a folder of skills, each in a
 *  folder of its own with a SKILL.md. None named is none; one named that is
 *  not there, or that is no such folder, is refused - an arm that silently
 *  ran without its skills would measure nothing and say nothing. */
function skillsOf(dir: string | undefined): string | null {
  if (dir === undefined) return null;
  if (!existsSync(dir)) throw new Error(`${dir} is not there`);
  if (!readdirSync(dir).some((name) => existsSync(join(dir, name, 'SKILL.md')))) throw new Error(`${dir} is not a directory of skills: it holds no folder with a SKILL.md`);
  return fingerprint(dir);
}

/** What the plan holds an evaluation to besides the seed. A key that is not
 *  there has not been held yet; null is "none", held like any value. */
interface Held { model?: string | null; tasks?: string | null; skills?: string | null; controlSkills?: string | null }

/** The plan of one evaluation directory: written before anything runs, and
 *  held to from then on. The skills are frozen when stage 1 first starts -
 *  stage 0 has none. */
interface Plan extends Held { seed: number; written: string }

const HELD = [['model', 'the model'], ['tasks', 'the task set'], ['skills', "the evolved arm's skills"], ['controlSkills', "the control arm's skills"]] as const;

/** The plan the evaluation runs under: the one already written in the output
 *  directory, or the one given now and written down. The seed may not
 *  change; nor may the model or the task set; nor, once stage 1 has started,
 *  the skills. Returns the seed. */
function settlePlan(out: string, now: Held & { seed?: number }): number {
  const file = join(out, 'plan.json');
  const kept = read(file);
  if (kept === null) {
    if (now.seed === undefined) throw new Error('give a seed (--seed=N): it is written down before anything runs, and it does not change');
    writeFileSync(file, JSON.stringify({ ...now, written: new Date().toISOString() }, null, 1));
    return now.seed;
  }
  const was = JSON.parse(kept) as Partial<Plan>;
  if (was.seed === undefined) throw new Error(`${file} has no seed`);
  if (now.seed !== undefined && was.seed !== now.seed) throw new Error(`the seed was published as ${was.seed} in ${file}: it does not change`);
  let froze = false;
  for (const [key, what] of HELD) {
    // a call that does not name it (stage 0 alone) does not open the question
    if (now[key] === undefined) continue;
    if (was[key] === undefined) { was[key] = now[key]; froze = true; continue; }
    if (was[key] !== now[key]) throw new Error(`${what} changed since the plan was written (${was[key] ?? 'none'} before, ${now[key] ?? 'none'} now): that is a new evaluation, and it starts in a new directory`);
  }
  if (froze) writeFileSync(file, JSON.stringify(was, null, 1));
  return was.seed;
}

export interface RunOptions {
  tasks: string;
  out: string;
  /** the one config file the provider is read from */
  config: string;
  /** the evolved arm's skills (a skills directory) */
  skills?: string;
  /** the control arm's skills, when the two arms share a baseline */
  controlSkills?: string;
  stage0?: boolean;
  stage1?: boolean;
  seed?: number;
  /** no further run is started once this many tokens were spent */
  maxTokens?: number;
  log?: (line: string) => void;
  /** for tests: the controls, and whatever stands in for the driver */
  check?: typeof checkTaskSet;
  execute?: Execute;
  /** for tests: the endpoint asked before every attempt - with the real driver it is the provider's base address, and a test that brings its own executor names none and is never asked */
  endpoint?: string;
  /** how long an attempt waits, in seconds, for the provider's endpoint when it does not answer: half an hour unless said, not at all on 0 */
  providerWaitS?: number;
}

export interface RunReport {
  /** null when stage 0 did not finish */
  stage0: Stage0 | null;
  evaluation: EvaluationReport | null;
  /** the pairs counted again, straight through the records; empty when they agree */
  secondCount: string[];
  /** why the evaluation stopped before it was done; null when it ran to its end */
  stopped: string | null;
  /** runs started by this call */
  runsDone: number;
  /** on record in this directory, both stages: counted on their own, never a task's failure */
  instrumentFaults: number;
  /** what each stage has spent so far, as the records stand */
  spent: { stage0: number; stage1: number };
  /** the null arm's judged runs and what one cost in the middle; no middle when none reported tokens */
  nullArm: { runs: number; median: number | null };
  /** said when a node_modules sits above the out directory and no checkout does: the reading keeps the place */
  under?: string;
  /** the waits before attempts in this call: how many, and how long in all - no attempt was taken in them */
  waited?: { times: number; ms: number };
}

/** What every report of this directory says, whatever stage was asked for. */
const finished = (ctx: Ctx): Pick<RunReport, 'stopped' | 'runsDone' | 'instrumentFaults' | 'spent' | 'nullArm' | 'under' | 'waited'> => ({
  stopped: ctx.stopped,
  runsDone: ctx.runsDone,
  instrumentFaults: ctx.records.filter((r) => r.fault === 'instrument').length,
  spent: spentOf(ctx.records),
  nullArm: nullArmOf(ctx.records),
  under: ctx.under,
  waited: { times: ctx.waits.length, ms: ctx.waits.reduce((n, w) => n + w.until - w.from, 0) },
});

const pct = (x: number | null | undefined): string => (x === null || x === undefined ? '?' : `${(x * 100).toFixed(1)}%`);
const num = (x: number | null | undefined, digits = 3): string => (x === null || x === undefined ? '?' : x.toFixed(digits));

/** The report in lines a person can read: stage 0's reading, then stage 1's
 *  decision with the effect beside it, the cost, every deviation, the second
 *  count, and the instrument's faults on their own. */
export function reportText(report: RunReport): string {
  const out: string[] = [];
  if (report.stage0) {
    const runs = report.stage0.tasks.reduce((n, t) => n + t.runs, 0);
    out.push(`stage 0: ${report.stage0.reason}`);
    for (const t of report.stage0.tasks) out.push(`  ${t.task}: ${t.passes}/${t.runs} (${t.class})`);
    out.push(`  headroom ${pct(report.stage0.headroom.headroom)} (the null arm's upper bound ${num(report.stage0.headroom.upperBound)} over ${runs} runs)`);
  } else out.push('stage 0 did not finish');
  out.push(`  spent so far: ${report.spent.stage0} tokens in stage 0, ${report.spent.stage1} in stage 1`);
  out.push(`  the null arm: ${report.nullArm.runs} run${report.nullArm.runs === 1 ? '' : 's'} judged, median ${num(report.nullArm.median, 0)} tokens a run`);
  // protocol 10: what stage 1 will cost, read off what the null arm cost - the evolved arm may cost more
  if (report.stage0?.runs && report.nullArm.median !== null) out.push(`  stage 1 at that price: about ${2 * report.stage0.runs * report.stage0.kept.length * report.nullArm.median} tokens (${report.stage0.runs} on each arm of ${report.stage0.kept.length} task${report.stage0.kept.length === 1 ? '' : 's'}, if the evolved arm costs what the null arm does)`);
  const e = report.evaluation;
  if (e) {
    const p = e.primary;
    out.push(`stage 1: ${p.verdict} (benefit ${num(p.benefit, 4)}, harm ${num(p.harm, 4)}; ${p.pairs} pairs: ${p.better} better, ${p.worse} worse, ${p.same} same)`);
    out.push(`  evolved ${pct(e.effect.evolvedRate)} against control ${pct(e.effect.controlRate)}: difference ${pct(e.effect.difference)}${e.effect.interval ? `, 95% interval ${pct(e.effect.interval.low)} to ${pct(e.effect.interval.high)}` : ''}`);
    const notMeasured = e.notMeasured.map((m) => `${m.task} (${m.pairs} pairs, ${m.void} void)`).join(', ');
    out.push(`  measured: ${e.measured.length} task${e.measured.length === 1 ? '' : 's'}; not measured: ${notMeasured || 'none'}; void pairs: ${e.voidPairs}`);
    const costInterval = e.cost.interval ? `, 95% interval ${num(e.cost.interval.low, 2)} to ${num(e.cost.interval.high, 2)}` : '';
    out.push(`  cost: median tokens ${num(e.cost.evolvedMedian, 0)} evolved against ${num(e.cost.controlMedian, 0)} control (ratio ${num(e.cost.ratio, 2)}${costInterval}) - reported, not judged`);
    if (e.proxy) out.push(`  proxy: ${e.proxy}`);
    out.push(e.deviations.length ? `  deviations:\n${e.deviations.map((d) => `    ${d}`).join('\n')}` : '  no deviation from the protocol');
    out.push(report.secondCount.length ? `  SECOND COUNT DIFFERS:\n${report.secondCount.map((d) => `    ${d}`).join('\n')}` : '  second count: agrees');
  }
  if (report.under) out.push(`  WHERE THE WORKSPACES SAT: ${report.under}`);
  if (report.waited?.times) out.push(`  waited for the provider's endpoint: ${report.waited.times} time${report.waited.times === 1 ? '' : 's'}, ${Math.round(report.waited.ms / 1000)} s in all - no attempt was taken meanwhile`);
  out.push(`  instrument faults on record: ${report.instrumentFaults} - listed, not counted as failures`);
  out.push(report.stopped ? `STOPPED: ${report.stopped}` : `done: ${report.runsDone} run${report.runsDone === 1 ? '' : 's'} started by this call`);
  return out.join('\n');
}

/** Check the set, read the one provider, write the seed down, then run the
 *  stage asked for. Without a stage flag it is stage 0; with both it is
 *  stage 0 and then stage 1 when stage 0 says run - and stopped, with the
 *  reason, when stage 0 says no. Nothing runs inside a git checkout that holds
 *  a node_modules: the tests of a workspace there could load what it installed.
 *  A node_modules above the out directory with no checkout around is said, and
 *  kept with the report (`under`). */
export async function runAgentic(opts: RunOptions): Promise<RunReport> {
  if (opts.seed !== undefined && !Number.isSafeInteger(opts.seed)) throw new Error('the seed must be a whole number');
  if (opts.maxTokens !== undefined && !(Number.isSafeInteger(opts.maxTokens) && opts.maxTokens >= 0)) throw new Error('the token budget must be a whole number of tokens');
  if (opts.providerWaitS !== undefined && !(Number.isSafeInteger(opts.providerWaitS) && opts.providerWaitS >= 0)) throw new Error('the wait for the provider must be a whole number of seconds');
  // before the controls, before anything is read: inside a checkout the tests of a workspace can load what it installed
  const isolation = isolationOf(opts.out);
  if ('refused' in isolation) throw new Error(isolation.refused);
  const under = 'caveat' in isolation ? isolation.caveat : undefined;
  if (under) opts.log?.(under);
  const scratch = join(opts.out, '.controls');
  const checked = await (opts.check ?? checkTaskSet)(opts.tasks, scratch);
  rmSync(scratch, { recursive: true, force: true });
  const bad = checked.filter((c) => !c.ok);
  if (!checked.length || bad.length) {
    const why = !checked.length ? 'no tasks in that directory' : `the set is not valid, nothing is run:\n${bad.map((c: TaskSetCheck) => `  ${basename(c.dir)}: ${c.problem ?? (c.controls?.problems ?? []).join('; ')}`).join('\n')}`;
    throw new Error(why);
  }
  const tasks: AgenticTask[] = [];
  const expect = new Map<string, TestCount | null>();
  for (const c of checked) {
    const task = await loadAgenticTask(c.dir);
    tasks.push(task);
    expect.set(task.meta.id, c.controls!.expect ?? null);
  }
  const text = read(opts.config);
  if (text === null) throw new Error(`${opts.config} is not there`);
  const provider = providerOf(text);
  if (!provider) throw new Error(`${opts.config} names no provider with an address and a model`);
  mkdirSync(opts.out, { recursive: true });
  // the arms' skills are read here to be refused early if wrong, and frozen in the plan only when stage 1 starts
  const skills = skillsOf(opts.skills), controlSkills = skillsOf(opts.controlSkills);
  const seed = settlePlan(opts.out, { seed: opts.seed, model: provider.model, tasks: fingerprint(opts.tasks), ...(opts.stage1 ? { skills, controlSkills } : {}) });
  const file = join(opts.out, RECORDS);
  const execute = opts.execute ?? driverExecutor({ driver: DRIVER, loader: LOADER, provider, skills: opts.skills ?? null, controlSkills: opts.controlSkills ?? null, expect: (t) => expect.get(t.meta.id) ?? null });
  const ctx: Ctx = { opts, tasks, seed, records: readRecords(file), file, execute, runsDone: 0, stopped: null, under, endpoint: opts.endpoint ?? (opts.execute ? undefined : provider.baseUrl), waits: [] };
  if (opts.stage1 && !opts.stage0) return stageOne(ctx, null);
  const first = await stageZero(ctx);
  if (!opts.stage1 || ctx.stopped) return { ...finished(ctx), stage0: first, evaluation: null, secondCount: [] };
  // stage 0 has spoken in this same call (it is null only when stopped, which returned above): its "no" is a reading too, and is said as one
  const said = first!;
  if (said.verdict !== 'run' || said.runs === null) {
    ctx.stopped = `stage 0 said not to run: ${said.reason}`;
    return { ...finished(ctx), stage0: said, evaluation: null, secondCount: [] };
  }
  return stageOne(ctx, said);
}
