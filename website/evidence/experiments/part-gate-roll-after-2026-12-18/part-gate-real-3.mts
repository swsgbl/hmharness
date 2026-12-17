/**
 * The gate of a part on real tasks, with a real model, on a candidate named on the command line.
 * The sixth real reading (2026-12-17): the rolling handoff is two settings at once - a section
 * that fits beside a standing handoff (`handoffSectionChars` 1,000) and the roll itself
 * (`handoffRoll` true) - and a switch is no number, so the second instrument (part-gate-real-2.mts,
 * one number from -> to) cannot name it. This one takes the candidate as key=value pairs, so that two
 * settings move together and a switch can be one of them.
 *
 *   node --import tsx .audit/selfevo/part-gate-real-3.mts <providers.json> <provider> <model> <tasks dir> <work dir> <maxTokens> <repeats> <window tokens|default> <candidate> [probe]
 *
 * The candidate on the command line is key=value pairs with a comma between them, a number as its
 * digits and a switch as true or false (handoffSectionChars=1000,handoffRoll=true): a Windows command
 * file eats the quotes of a JSON argument.
 *
 * A fresh home is made under <work dir>/home with the one provider, the second context manager and
 * evolution.parts.gate on <tasks dir> - with applyOnFewPairs, as before. The arms are the setting in
 * force ({ mode: 'v2' }) and the same with the candidate's settings over it; every one of them must
 * be read by the manager as given and differ from the setting in force, and one of them must be a
 * number that moves: the gate applies one number (`applyPartSetting`), and the proposal it is given
 * says that number as its change. A switch in the candidate is read by both arms, never applied: a
 * kept reading here says what the default should be, and the default is changed by a pull request.
 * summary.json is written under <work dir> with every move of the candidate, the outcome, what was
 * said, one line per run with its tokens, the tokens the context management spent (contextUsage)
 * and the time its writes took (handoffWriteMs), and - new since the roll - how each pass's writes
 * were made, as the events say (writeKinds).
 * The key goes from the providers file into the home's config.json and is printed nowhere;
 * the home is not copied anywhere.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DEFAULT_MANAGER_SETTINGS, contextVersionOf, loadConfig, managerSettings, resolveProvider, type ProviderConfig } from '@hmharness/kernel';
import { readPartControl, readPartSetting } from '@hmharness/agent';
import { gatePartProposal, recordPartOutcome, registerPartReader, undoPartSetting, type PartOutcome, type PartProposal } from '@hmharness/evolution';
import { GATE_ROOM, carriedTaskExecutor, registerCarriedRunner } from '../../packages/cli/src/agentic-gate.ts';

const [providersFile, providerName, model, tasksArg, workArg, maxTokensArg, repeatsArg, windowArg, candidateArg, mode] = process.argv.slice(2);
if (!providersFile || !providerName || !model || !tasksArg || !workArg || !maxTokensArg || !repeatsArg || !windowArg || !candidateArg) {
  console.error('usage: part-gate-real-3.mts <providers.json> <provider> <model> <tasks dir> <work dir> <maxTokens> <repeats> <window tokens|default> <candidate: key=value,...> [probe]');
  process.exit(2);
}
const probe = mode === 'probe';
const named = (JSON.parse(readFileSync(providersFile, 'utf8')) as Record<string, { baseUrl: string; apiKey: string }>)[providerName];
if (!named) throw new Error(`no provider called ${providerName} in the providers file`);
const windowTokens = windowArg === 'default' ? undefined : Number(windowArg);
if (windowTokens !== undefined && !(Number.isSafeInteger(windowTokens) && windowTokens > 0)) throw new Error('the window is a whole number of tokens, or "default"');
const tasks = resolve(tasksArg);
const work = resolve(workArg);
const home = join(work, 'home');
// a reading owns its work directory: a second reading never writes into a home that holds one
if (existsSync(home) && readdirSync(home).length > 0) throw new Error(`${home} is not empty: give every reading a work directory of its own`);
const CONTROL = { mode: 'v2' } as const;
// the candidate: the setting in force with the given settings over it - each read by the manager as given, each a move from the setting in force
const given: Record<string, unknown> = {};
for (const part of candidateArg.split(',')) {
  const eq = part.indexOf('=');
  if (eq < 0) throw new Error(`the candidate is key=value pairs, a comma between them: "${part}"`);
  const key = part.slice(0, eq).trim(), raw = part.slice(eq + 1).trim();
  if (!key || !raw) throw new Error(`the candidate is key=value pairs, a comma between them: "${part}"`);
  given[key] = raw === 'true' ? true : raw === 'false' ? false : Number(raw);
}
const CANDIDATE = { ...CONTROL, ...given } as PartProposal['settings'];
const inForce = managerSettings(CONTROL), read = managerSettings(CANDIDATE);
const moves: Array<{ key: keyof typeof DEFAULT_MANAGER_SETTINGS; from: unknown; to: unknown }> = [];
for (const key of Object.keys(given) as Array<keyof typeof DEFAULT_MANAGER_SETTINGS>) {
  if (!(key in DEFAULT_MANAGER_SETTINGS)) throw new Error(`${key} is no setting of the second context manager`);
  if (read[key] !== given[key]) throw new Error(`${key}: the manager does not read ${JSON.stringify(given[key])} as given (it reads ${JSON.stringify(read[key])})`);
  if (read[key] === inForce[key]) throw new Error(`${key}: ${JSON.stringify(given[key])} is the setting in force - no move`);
  moves.push({ key, from: inForce[key], to: read[key] });
}
// the gate applies one number: the first number that moves is the proposal's change, and the rest ride in the settings
const number = moves.find((m) => typeof m.to === 'number' && typeof m.from === 'number');
if (!number) throw new Error('a candidate needs one number that moves: a switch alone is no proposal the gate can apply');
const proposal: PartProposal = { part: 'context.management', settings: CANDIDATE, version: contextVersionOf(CANDIDATE) ?? '', change: { key: number.key as PartProposal['change']['key'], from: number.from as number, to: number.to as number } };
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
  // no search: the candidate is the one named, and the gate reads it as it reads a search's
  outcome = { status: 'proposed', reason: `the candidate ${JSON.stringify(moves)}, named on the command line: no search was run`, proposal, incumbent: { version: contextVersionOf(CONTROL) } };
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
    // how each pass's writes were made, as the run's own events say them: one list per pass with a write
    const passes: Array<{ turn: number; handoffChars: number | null; kinds: string[]; writeMs: number; cut?: number }> = [];
    const runHome = join(room, rec.dir, 'home', 'runs');
    if (existsSync(runHome)) {
      const events = readdirSync(runHome).flatMap((id) => readFileSync(join(runHome, id, 'trajectory.jsonl'), 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as { type: string; payload: Record<string, unknown> })).filter((e) => e.type === 'context.compacted');
      for (const e of events) if (Number(e.payload.writes) > 0) passes.push({ turn: Number(e.payload.turn), handoffChars: (e.payload.handoffChars as number | null) ?? null, kinds: (e.payload.writeKinds as string[] | undefined) ?? [], writeMs: Number(e.payload.writeMs), ...(e.payload.handoffCutChars ? { cut: Number(e.payload.handoffCutChars) } : {}) });
    }
    runs.push({
      task: rec.task, arm: rec.arm, run: rec.run, attempt: rec.attempt, passed: rec.passed, reason: rec.reason, compactions: rec.compactions, dir: rec.dir, context: r.context ?? null, turns: r.turns ?? null, maxTurns: r.maxTurns ?? null, timedOut: r.timedOut ?? null,
      promptTokens: (r.usage as { promptTokens: number } | null)?.promptTokens ?? null, completionTokens: (r.usage as { completionTokens: number } | null)?.completionTokens ?? null,
      // since #110 and #111: what the context management spent, and how long its writes took
      contextUsage: r.contextUsage ?? null, handoffWriteMs: r.handoffWriteMs ?? null, durationMs: rec.durationMs,
      writes: {
        merges: passes.flatMap((p) => p.kinds).filter((k) => k === 'merge').length, appends: passes.flatMap((p) => p.kinds).filter((k) => k === 'append').length, rolls: passes.flatMap((p) => p.kinds).filter((k) => k === 'roll').length,
        unsaid: passes.filter((p) => p.kinds.length === 0).length,
        handoffChars: passes.map((p) => p.handoffChars), handoffMean: passes.length ? Math.round(passes.reduce((n, p) => n + (p.handoffChars ?? 0), 0) / passes.length) : null, handoffMax: passes.length ? Math.max(0, ...passes.map((p) => p.handoffChars ?? 0)) : null,
        passes,
      },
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
  changes: moves, change: proposal.change, arms: { control: CONTROL, evolved: CANDIDATE }, applyOnFewPairs: true,
  probeRun, outcome, said, runs, contextManager: after.contextManager, takenBack,
};
writeFileSync(join(work, 'summary.json'), JSON.stringify(summary, null, 1) + '\n', 'utf8');
console.log(`summary: ${join(work, 'summary.json')} - ${runs.length} run(s), ${Math.round((Date.now() - t0) / 1000)} s`);
