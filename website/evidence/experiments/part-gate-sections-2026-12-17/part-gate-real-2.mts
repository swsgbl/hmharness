/**
 * The gate of a part on real tasks, with a real model, on a proposal named on the command line.
 * The second real reading (2026-12-17): the first one (part-gate-real.mts) read what the search
 * proposed; this one reads one setting the search would propose, without running the search.
 *
 *   node --import tsx .audit/selfevo/part-gate-real-2.mts <providers.json> <provider> <model> <tasks dir> <work dir> <maxTokens> <repeats> <window tokens|default> <setting> <from> <to>
 *
 * A fresh home is made under <work dir>/home with the one provider, the second context manager and
 * evolution.parts.gate on <tasks dir> - with applyOnFewPairs, so that a kept proposal reaches the
 * configuration and is taken back again at the end, both on the record, as in the first reading.
 * The proposal is <setting> <from> -> <to>; the arms are the setting in force ({ mode: 'v2' }) and
 * the same with that one number moved, and nothing else is run of the cycle.
 * summary.json is written under <work dir>: the outcome, what was said, one line per run with its
 * tokens, the tokens the context management spent (contextUsage) and the time its writes took
 * (handoffWriteMs) - both on the record since #110 and #111.
 * The key goes from the providers file into the home's config.json and is printed nowhere;
 * the home is not copied anywhere.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { contextVersionOf, loadConfig, managerSettings, resolveProvider, type ProviderConfig } from '@hmharness/kernel';
import { readPartControl, readPartSetting } from '@hmharness/agent';
import { gatePartProposal, recordPartOutcome, registerPartReader, undoPartSetting, type PartOutcome, type PartProposal } from '@hmharness/evolution';
import { GATE_ROOM, carriedTaskExecutor, registerCarriedRunner } from '../../packages/cli/src/agentic-gate.ts';

const [providersFile, providerName, model, tasksArg, workArg, maxTokensArg, repeatsArg, windowArg, setting, fromArg, toArg, mode] = process.argv.slice(2);
if (!providersFile || !providerName || !model || !tasksArg || !workArg || !maxTokensArg || !repeatsArg || !windowArg || !setting || !fromArg || !toArg) {
  console.error('usage: part-gate-real-2.mts <providers.json> <provider> <model> <tasks dir> <work dir> <maxTokens> <repeats> <window tokens|default> <setting> <from> <to> [probe]');
  process.exit(2);
}
const probe = mode === 'probe';
const named = (JSON.parse(readFileSync(providersFile, 'utf8')) as Record<string, { baseUrl: string; apiKey: string }>)[providerName];
if (!named) throw new Error(`no provider called ${providerName} in the providers file`);
const windowTokens = windowArg === 'default' ? undefined : Number(windowArg);
if (windowTokens !== undefined && !(Number.isSafeInteger(windowTokens) && windowTokens > 0)) throw new Error('the window is a whole number of tokens, or "default"');
const from = Number(fromArg);
const to = Number(toArg);
const tasks = resolve(tasksArg);
const work = resolve(workArg);
const home = join(work, 'home');
// a reading owns its work directory: a second reading never writes into a home that holds one
if (existsSync(home) && readdirSync(home).length > 0) throw new Error(`${home} is not empty: give every reading a work directory of its own`);
const CONTROL = { mode: 'v2' } as const;
// the candidate: the setting in force with the one number moved - and it must be that number once the manager reads it
const CANDIDATE = { ...CONTROL, [setting]: to } as PartProposal['settings'];
if (managerSettings(CANDIDATE)[setting as keyof typeof managerSettings] !== to || managerSettings(CONTROL)[setting as keyof typeof managerSettings] !== from) {
  throw new Error(`${setting} ${from} -> ${to} is not a move from one setting to another: in force ${JSON.stringify(managerSettings(CONTROL))}, candidate ${JSON.stringify(managerSettings(CANDIDATE))}`);
}
const proposal: PartProposal = { part: 'context.management', settings: CANDIDATE, version: contextVersionOf(CANDIDATE) ?? '', change: { key: setting as PartProposal['change']['key'], from, to } };
const provider: ProviderConfig = { baseUrl: named.baseUrl, apiKey: named.apiKey, model, ...(windowTokens !== undefined ? { contextWindow: windowTokens } : {}) };
const evolution = { parts: { gate: { tasks, maxTokens: Number(maxTokensArg), repeats: Number(repeatsArg), applyOnFewPairs: true } } };
mkdirSync(home, { recursive: true });
writeFileSync(join(home, 'config.json'), JSON.stringify({ provider, contextManager: CONTROL, evolution }, null, 2) + '\n', 'utf8');
process.env.HMH_HOME = home;

// as the cli registers them at its start (main.ts): the driver runs the tasks, the reading of context management reads the sessions
registerCarriedRunner();
registerPartReader({ control: readPartControl, setting: readPartSetting });

const said: string[] = [];
const say = (line: string): void => { said.push(line); console.log(line); };
const startedAt = new Date().toISOString();
const t0 = Date.now();
let outcome: PartOutcome | null = null;
let probeRun: unknown = null;
const cfg = await loadConfig();
if (probe) {
  const executor = carriedTaskExecutor(home, resolveProvider(cfg, 'chat'), { context: { evolved: CANDIDATE, control: CONTROL } });
  const set = await executor.tasks!(tasks);
  if ('problem' in set) throw new Error(set.problem);
  probeRun = { control: await executor.run({ task: set.ready[0]!, arm: 'control', attempt: 0 }), evolved: await executor.run({ task: set.ready[0]!, arm: 'evolved', attempt: 0 }) };
  console.log('probe', JSON.stringify(probeRun));
} else {
  // no search: the proposal is the one named, and the gate reads it as it reads a search's
  outcome = { status: 'proposed', reason: `the neighbour ${setting} ${from} -> ${to}, named on the command line: no search was run`, proposal, incumbent: { version: contextVersionOf(CONTROL) } };
  outcome = await gatePartProposal(home, resolveProvider(cfg, 'chat'), evolution, CONTROL, outcome, say);
  await recordPartOutcome(home, CONTROL, outcome);
  say(`  part-evolution ${outcome.status}: ${outcome.reason}${outcome.applied ? ' - applied' : outcome.notApplied ? ` - not applied: ${outcome.notApplied}` : ''}`);
}
// what the gate's runs said of themselves
const runs: Array<Record<string, unknown>> = [];
const room = join(home, ...GATE_ROOM);
const records = join(room, 'runs.jsonl');
if (existsSync(records)) {
  for (const line of readFileSync(records, 'utf8').split('\n').filter((l) => l.trim())) {
    const rec = JSON.parse(line) as { task: string; arm: string; run: number; attempt: number; passed: boolean; reason: string; tokens: number | null; durationMs: number; compactions: number; dir: string };
    const result = join(room, rec.dir, 'result.json');
    const r = existsSync(result) ? (JSON.parse(readFileSync(result, 'utf8')) as Record<string, unknown>) : {};
    runs.push({
      task: rec.task, arm: rec.arm, run: rec.run, attempt: rec.attempt, passed: rec.passed, reason: rec.reason, compactions: rec.compactions, dir: rec.dir, context: r.context ?? null, turns: r.turns ?? null, maxTurns: r.maxTurns ?? null, timedOut: r.timedOut ?? null,
      promptTokens: (r.usage as { promptTokens: number } | null)?.promptTokens ?? null, completionTokens: (r.usage as { completionTokens: number } | null)?.completionTokens ?? null,
      // since #110 and #111: what the context management spent, and how long its writes took
      contextUsage: r.contextUsage ?? null, handoffWriteMs: r.handoffWriteMs ?? null, durationMs: rec.durationMs,
    });
  }
}
const after = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')) as { contextManager: unknown };
// a kept proposal was applied to this home: taken back again, on the record
let takenBack: unknown = null;
if (outcome?.applied) {
  const back = await undoPartSetting(home);
  takenBack = 'problem' in back ? { problem: back.problem } : { change: back.undone.change, now: back.now };
  say(`  taken back: ${JSON.stringify(takenBack)}`);
}
const summary = {
  startedAt, finishedAt: new Date().toISOString(), durationMs: Date.now() - t0,
  model, provider: providerName, window: windowArg, tasks, maxTokens: Number(maxTokensArg), repeats: Number(repeatsArg), mode: probe ? 'probe' : 'gate',
  setting: { key: setting, from, to }, arms: { control: CONTROL, evolved: CANDIDATE }, applyOnFewPairs: true,
  probeRun, outcome, said, runs, contextManager: after.contextManager, takenBack,
};
writeFileSync(join(work, 'summary.json'), JSON.stringify(summary, null, 1) + '\n', 'utf8');
console.log(`summary: ${join(work, 'summary.json')} - ${runs.length} run(s), ${Math.round((Date.now() - t0) / 1000)} s`);
