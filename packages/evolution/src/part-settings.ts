/**
 * @hmharness/evolution - a proposal that names a part
 *
 * The design's improvement E, fourth step (docs/research/long-horizon-context-and-goals-2026-12-15.md,
 * section E): an evolution cycle may propose a change to one part of the harness, and what it
 * proposes is the part's whole setting - never code, never a budget, never how approval is asked.
 *
 * What is proposed is read off a setting's neighbours: each numeric setting of the second
 * context manager at twice and at half its value, kept to the range the manager reads. No
 * model writes a proposal. A mechanism's setting is better searched than guessed, and the
 * search costs no tokens.
 *
 * Two sessions, as the design asks (section E, four): the workshop to tune on, the session
 * held out to judge. A neighbour that keeps more facts than the setting in force on the
 * workshop is a candidate. It is read on the held-out session against the setting in force,
 * and is kept as a proposal only if it keeps at least as much at every probe and more at one.
 * What it costs is recorded beside and is not judged here: cost in real tasks is the
 * agentic gate's to read.
 *
 * This step proposed and recorded, and wrote nothing to a home's configuration,
 * until the gate that reads real tasks was there (agentic-gate.ts, the gate of
 * a part): a home that gives that gate (evolution.parts.gate) has a kept
 * proposal read on its tasks under both settings, and applied only if the gate
 * keeps it. What was in force before is recorded, and comes back.
 *
 * The reading itself is @hmharness/agent's - it runs the runner - and this package must
 * not depend on that one. A process that can read a part says so here once at its start
 * (registerPartReader), as with the agentic gate's runner.
 */
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { changeConfigFile, contextSettingsOf, contextVersionOf, DEFAULT_MANAGER_SETTINGS, managerSettings, readConfigObjectSafe, type HmhConfig, type ManagerSettings, type ProviderConfig } from '@hmharness/kernel';
import { judgePartSetting, partTaskGateOf, type PartGateReading, type PartGateVerdict } from './agentic-gate.ts';

export type ContextManager = NonNullable<HmhConfig['contextManager']>;
export type SettingKey = keyof ManagerSettings;

/** What one row of a reading says, as this package reads it (a @hmharness/agent ReadingRow). */
export interface ReadRow {
  name: string;
  /** the run reached its last probe */
  complete: boolean;
  right: number;
  asked: number;
  probes: readonly { asked: number; right: number }[];
  largestRequestChars: number;
  sideRequestChars: number;
}

/** Who reads a part's setting on a scripted session: the cli's, through @hmharness/agent. */
export interface PartReader {
  /** the session's control: perfect, or the instrument is broken and nothing read on that session is a reading */
  control(session: PartSession): Promise<ReadRow>;
  setting(settings: ContextManager | undefined, session: PartSession): Promise<ReadRow>;
}

/** The two sessions a search uses, as the design asks: one to tune on, one held out to judge. */
export type PartSession = 'workshop' | 'held-out';
const TUNING: PartSession = 'workshop';
const HELD_OUT: PartSession = 'held-out';

/** A proposal for one part: the part, its whole setting as it would stand, and the one setting it moves. */
export interface PartProposal {
  part: 'context.management';
  settings: ContextManager;
  /** eight hex signs of the numeric settings beyond their defaults (the kernel's contextVersionOf) */
  version: string;
  change: { key: SettingKey; from: number; to: number };
}

export type HeldOutReading = 'better' | 'no worse' | 'worse';

export interface PartOutcome {
  /** `nothing to tune`: the run is not on the second context manager, or its setting has no neighbour that is another setting. `instrument`: a control did not read in full, or a run stopped before its last probe - nothing read beside it is a reading. */
  status: 'nothing to tune' | 'none better on the workshop' | 'proposed' | 'not better on the held-out session' | 'instrument';
  reason: string;
  /** the setting in force: its version, and how it read */
  incumbent?: { version: string | null; workshop?: ReadRow; heldOut?: ReadRow };
  /** how many neighbours were read on the workshop */
  read?: number;
  /** the candidate: the neighbour that kept most on the workshop */
  proposal?: PartProposal;
  workshop?: ReadRow;
  heldOut?: { reading: HeldOutReading; reason: string; candidate: ReadRow };
  /** how the gate of the part read a kept proposal on real tasks: the verdict, or why it did not read (`off`, `refused`) */
  gate?: PartGateVerdict | { off: string } | { refused: string };
  /** the proposal was applied to the home's configuration: what was in force before and is after */
  applied?: PartApplied;
  /** why the proposal was not applied, when it was not: no gate was asked for, the set was not run, the gate did not keep it, or the setting in force moved since the search */
  notApplied?: string;
}

/** What was applied to a home's configuration, and what was in force before: one line of evolution/parts-applied.jsonl. */
export interface PartApplied {
  at: string;
  part: 'context.management';
  change: PartProposal['change'];
  /** the setting as it stood before, and as it stands after: the numbers beyond their defaults, and the version of each */
  before: { settings: Partial<ManagerSettings>; version: string | null };
  after: { settings: Partial<ManagerSettings>; version: string | null };
  /** how the gate read it before it was applied */
  gate: { tasks: string; reading: PartGateReading; reason: string };
}

/** An application taken back: one line of evolution/parts-applied.jsonl, after the one it undoes. */
export interface PartUndo {
  at: string;
  kind: 'undo';
  /** when the application it takes back was made */
  appliedAt: string;
  before: PartApplied['before'];
  after: PartApplied['after'];
}

const APPLIED = ['evolution', 'parts-applied.jsonl'] as const;

const versionOf = (raw: Record<string, unknown>): string | null => contextVersionOf((raw.contextManager ?? undefined) as ContextManager | undefined);
const moved = (inForce: string | null, read: string | null): string => `the setting in force (settings ${inForce}) is no longer the one the search read (settings ${read}): nothing was changed`;

/** Apply a kept proposal to a home's configuration: the one number it moves, and nothing else in the file. The setting in the file must still be the one the search read - read in the same breath as the write is, so that a configuration changed since is left alone and said so. */
export async function applyPartSetting(home: string, proposal: PartProposal, incumbentVersion: string | null, gate: PartGateVerdict): Promise<PartApplied | { problem: string }> {
  const file = join(home, 'config.json');
  let applied: PartApplied | { problem: string } | null = null;
  await changeConfigFile(file, (raw) => {
    const current = raw.contextManager as ContextManager | undefined;
    if (contextVersionOf(current) !== incumbentVersion) {
      applied = { problem: moved(contextVersionOf(current), incumbentVersion) };
      return;
    }
    const next = { mode: 'v2', ...current, [proposal.change.key]: proposal.change.to } as ContextManager;
    const before = { settings: contextSettingsOf(current), version: contextVersionOf(current) };
    const after = { settings: contextSettingsOf(next), version: contextVersionOf(next) };
    raw.contextManager = next;
    applied = { at: new Date().toISOString(), part: 'context.management', change: proposal.change, before, after, gate: { tasks: gate.tasks, reading: gate.reading, reason: gate.reason } };
  });
  const done = applied as PartApplied | { problem: string } | null;
  if (!done || 'problem' in done) return done ?? { problem: 'nothing was changed' };
  await mkdir(join(home, 'evolution'), { recursive: true });
  await appendFile(join(home, ...APPLIED), JSON.stringify(done) + '\n', 'utf8');
  return done;
}

const appliedLines = async (home: string): Promise<Array<PartApplied | PartUndo>> => {
  const text = await readFile(join(home, ...APPLIED), 'utf8').catch(() => '');
  return text.split(/\r?\n/).filter((l) => l.trim()).map((l) => { try { return JSON.parse(l) as PartApplied | PartUndo; } catch { return null; } }).filter((x): x is PartApplied | PartUndo => x !== null && typeof x === 'object' && 'before' in x && 'after' in x);
};

/** Why a setting was not taken back: none was ever applied, the newest was already, or the setting in force was changed since by hand. `inForce` and `applied` are the versions on the last count. */
export interface PartUndoRefused {
  problem: string;
  kind: 'none' | 'twice' | 'changed';
  at?: string;
  inForce?: string | null;
  applied?: string | null;
}

const isApplied = (l: PartApplied | PartUndo): l is PartApplied => !('kind' in l);

/** Take back the last application to a part: the number it moved is as it was, and a line says so. Only when the setting in force is the one that was applied - one changed since by hand is left alone and said so - and not twice. */
export async function undoPartSetting(home: string): Promise<{ undone: PartApplied; now: PartApplied['before'] } | PartUndoRefused> {
  const lines = await appliedLines(home);
  // the newest application that no line after it took back: applications are undone one by one, newest first
  const newest = [...lines].reverse().find(isApplied);
  const takenBack = new Set(lines.filter((l): l is PartUndo => 'kind' in l).map((l) => l.appliedAt));
  const last = [...lines].reverse().find((l): l is PartApplied => isApplied(l) && !takenBack.has(l.at));
  if (!last) return newest
    ? { problem: `the setting applied at ${newest.at} was already taken back`, kind: 'twice', at: newest.at }
    : { problem: 'no setting of a part was ever applied here', kind: 'none' };
  const file = join(home, 'config.json');
  const inForce = versionOf(await readConfigObjectSafe(file));
  if (inForce !== last.after.version) return { problem: `the setting in force (settings ${inForce}) is not the one applied last (settings ${last.after.version}): nothing was changed`, kind: 'changed', inForce, applied: last.after.version };
  let now: PartApplied['before'] | null = null;
  let undone: PartUndo | null = null;
  await changeConfigFile(file, (raw) => {
    const current = (raw.contextManager ?? { mode: 'v2' }) as ContextManager;
    for (const key of Object.keys(last.after.settings) as SettingKey[]) {
      // a setting is a number or a switch: written back as the value it was, under its own name
      if (key in last.before.settings) (current as unknown as Record<SettingKey, number | boolean>)[key] = last.before.settings[key]!;
      else delete current[key];
    }
    raw.contextManager = current;
    now = { settings: contextSettingsOf(current), version: contextVersionOf(current) };
    undone = { at: new Date().toISOString(), kind: 'undo', appliedAt: last.at, before: last.after, after: now };
  });
  await mkdir(join(home, 'evolution'), { recursive: true });
  await appendFile(join(home, ...APPLIED), JSON.stringify(undone) + '\n', 'utf8');
  return { undone: last, now: now! };
}

/** After a search proposes: the proposal is read on the tasks the home names, under itself and under the setting in force, and is applied to the home's configuration only if that gate keeps it. Without the gate the proposal stays a proposal. The gate says what it read as it goes, a task at a time; why a proposal was not applied is said once, at the end of the step's one line (evolve.ts) - and a gate that throws leaves it unapplied, and never fails the cycle. */
export async function gatePartProposal(home: string, provider: ProviderConfig, evolution: HmhConfig['evolution'], current: ContextManager | undefined, outcome: PartOutcome, say: (line: string) => void): Promise<PartOutcome> {
  const proposal = outcome.proposal!;
  const gate = partTaskGateOf({ evolution }, home, provider, { context: { evolved: proposal.settings, control: current } });
  if ('off' in gate) {
    outcome.gate = { off: gate.off };
    outcome.notApplied = `${gate.off} - the proposal waits`;
    return outcome;
  }
  const judged = await judgePartSetting(gate, say);
  if ('refused' in judged) {
    // why it is not run is on the line the gate has just said
    outcome.gate = { refused: judged.refused };
    outcome.notApplied = 'the gate of the part is not run';
    return outcome;
  }
  outcome.gate = judged;
  if (judged.reading !== 'kept') {
    outcome.notApplied = `the gate of the part did not keep it: ${judged.reading}`;
    return outcome;
  }
  const applied = await applyPartSetting(home, proposal, outcome.incumbent?.version ?? null, judged);
  if ('problem' in applied) {
    outcome.notApplied = applied.problem;
  } else {
    outcome.applied = applied;
    say(`  part-evolution applied: ${proposal.change.key} ${proposal.change.from} -> ${proposal.change.to} (settings ${applied.before.version ?? 'the defaults'} -> settings ${applied.after.version}); hmh evolve --undo-part takes it back`);
  }
  return outcome;
}

const proposalOf = (settings: ContextManager, change: PartProposal['change']): PartProposal => ({ part: 'context.management', settings, version: contextVersionOf(settings) ?? '', change });

/** The neighbours of a setting: each numeric setting of the second context manager at twice and at half the value in force, kept to the range the manager reads (a value out of it is the default under another name), never the value it has, and never twice the same value. A switch (`handoffRoll`) has no twice and no half: it is not proposed here, and is asked for by a reading of its own. Nothing on the prune: its only setting is a prompt, and a prompt is not read on a scripted session. */
export function neighbours(current: ContextManager | undefined): PartProposal[] {
  if (current?.mode !== 'v2') return [];
  const inForce = managerSettings(current);
  const out: PartProposal[] = [];
  for (const key of Object.keys(DEFAULT_MANAGER_SETTINGS) as SettingKey[]) {
    const value = inForce[key];
    if (typeof value !== 'number') continue;
    const seen = new Set<number>();
    for (const raw of [value * 2, value / 2]) {
      const settings: ContextManager = { ...current, [key]: raw };
      const to = managerSettings(settings)[key];
      if (typeof to !== 'number' || to === value || seen.has(to)) continue;
      seen.add(to);
      out.push(proposalOf(settings, { key, from: value, to }));
    }
  }
  return out;
}

const probesOf = (row: ReadRow): string => row.probes.map((p) => `${p.right}/${p.asked}`).join(' ');

/** How a candidate reads against the setting in force on one session: `worse` when it keeps less at any probe; `better` when it keeps more at some probe and less at none; `no worse` when the same at every probe. Both runs must have reached their last probe, and both readings be of one session - else there is no reading, and `null` says why. */
export function judgeSetting(incumbent: ReadRow, candidate: ReadRow): { reading: HeldOutReading; reason: string } | { reading: null; reason: string } {
  for (const [name, row] of [['the setting in force', incumbent], ['the candidate', candidate]] as const) {
    if (!row.complete) return { reading: null, reason: `${name} stopped before its last probe - not the reading of a whole session` };
  }
  if (candidate.probes.length !== incumbent.probes.length || candidate.probes.some((p, i) => p.asked !== incumbent.probes[i]!.asked)) return { reading: null, reason: 'the two readings are not of one session' };
  const lost = candidate.probes.filter((p, i) => p.right < incumbent.probes[i]!.right).length;
  if (lost) return { reading: 'worse', reason: `less at ${lost} of ${candidate.probes.length} probes: the candidate ${probesOf(candidate)} against ${probesOf(incumbent)}` };
  if (candidate.probes.some((p, i) => p.right > incumbent.probes[i]!.right)) return { reading: 'better', reason: `more at some probe and less at none: the candidate ${probesOf(candidate)} against ${probesOf(incumbent)}` };
  return { reading: 'no worse', reason: `the same at every probe: ${probesOf(candidate)}` };
}

/** A control as it must be: run to its last probe and right on every fact asked. */
const controlPerfect = (control: ReadRow): string | null => (control.complete ? (control.right === control.asked ? null : `the control kept ${control.right} of ${control.asked} facts`) : 'the control stopped before its last probe');

/** One cycle's search for the part `context.management`: the setting in force and its neighbours on the workshop; the best of them against the setting in force on the session held out. */
export async function evolvePart(reader: PartReader, current: ContextManager | undefined, say: (line: string) => void = () => undefined): Promise<PartOutcome> {
  if (current?.mode !== 'v2') {
    return { status: 'nothing to tune', reason: 'the run is on the prune, whose only setting is a prompt - and what a prompt makes a real model write is not read on a scripted session' };
  }
  const near = neighbours(current);
  if (!near.length) return { status: 'nothing to tune', reason: 'no numeric setting of the second context manager has a neighbour that is another setting' };
  // the instrument on itself, once before anything is read on a session
  const controlBroken = controlPerfect(await reader.control(TUNING));
  if (controlBroken) return { status: 'instrument', reason: `on the workshop, ${controlBroken} - nothing read on that session is a reading` };
  const version = contextVersionOf(current);
  const inForce = await reader.setting(current, TUNING);
  if (!inForce.complete) return { status: 'instrument', reason: 'on the workshop, the setting in force stopped before its last probe - nothing read beside it is a reading', incumbent: { version } };
  const better: Array<{ proposal: PartProposal; row: ReadRow }> = [];
  for (const proposal of near) {
    const row = await reader.setting(proposal.settings, TUNING);
    const judged = judgeSetting(inForce, row);
    if (judged.reading === 'better') better.push({ proposal, row });
    say(`  part ${proposal.change.key} ${proposal.change.from} -> ${proposal.change.to}: ${judged.reading ?? 'no reading'} on the workshop (${judged.reason})`);
  }
  const read = near.length;
  if (!better.length) {
    return { status: 'none better on the workshop', reason: `${read} neighbours read; none keeps more than the setting in force (${inForce.right}/${inForce.asked})`, incumbent: { version, workshop: inForce }, read };
  }
  // the candidate is the neighbour that kept most on the workshop
  better.sort((a, b) => b.row.right - a.row.right);
  const { proposal, row } = better[0]!;
  say(`  part candidate: ${proposal.change.key} ${proposal.change.from} -> ${proposal.change.to} (version ${proposal.version}); read on the session held out`);
  const heldControlBroken = controlPerfect(await reader.control(HELD_OUT));
  if (heldControlBroken) {
    return { status: 'instrument', reason: `on the held-out session, ${heldControlBroken} - nothing read on that session is a reading`, incumbent: { version, workshop: inForce }, proposal, workshop: row, read };
  }
  const incumbentHeldOut = await reader.setting(current, HELD_OUT);
  const candidate = await reader.setting(proposal.settings, HELD_OUT);
  const judged = judgeSetting(incumbentHeldOut, candidate);
  if (judged.reading === null) return { status: 'instrument', reason: `on the held-out session, ${judged.reason}`, incumbent: { version, workshop: inForce, heldOut: incumbentHeldOut }, proposal, workshop: row, read };
  return {
    status: judged.reading === 'better' ? 'proposed' : 'not better on the held-out session',
    reason: judged.reading === 'better'
      ? `keeps more on the session held out: ${judged.reason} - a proposal; whether it is applied is for the gate that reads real tasks to say`
      : `kept more on the workshop and ${judged.reading === 'worse' ? 'less' : 'no more'} on the session held out: ${judged.reason}`,
    incumbent: { version, workshop: inForce, heldOut: incumbentHeldOut },
    proposal,
    workshop: row,
    heldOut: { reading: judged.reading, reason: judged.reason, candidate },
    read,
  };
}

/** What is kept of a row in a cycle's record: the counts and the cost, not the whole row. */
const brief = (row: ReadRow | undefined) => (row ? { right: row.right, asked: row.asked, probes: probesOf(row), complete: row.complete, largestRequestChars: row.largestRequestChars, sideRequestChars: row.sideRequestChars } : undefined);

/** One line in <home>/evolution/parts.jsonl for a cycle's search: what was in force, what was proposed, how each read. Append-only. */
export async function recordPartOutcome(home: string, current: ContextManager | undefined, outcome: PartOutcome): Promise<void> {
  const dir = join(home, 'evolution');
  await mkdir(dir, { recursive: true });
  const line = {
    at: new Date().toISOString(),
    part: 'context.management',
    status: outcome.status,
    reason: outcome.reason,
    incumbent: { settings: contextSettingsOf(current), version: contextVersionOf(current) },
    read: outcome.read,
    workshop: { inForce: brief(outcome.incumbent?.workshop), candidate: brief(outcome.workshop) },
    heldOut: outcome.heldOut ? { reading: outcome.heldOut.reading, inForce: brief(outcome.incumbent?.heldOut), candidate: brief(outcome.heldOut.candidate) } : undefined,
    proposal: outcome.proposal ? { version: outcome.proposal.version, change: outcome.proposal.change, settings: contextSettingsOf(outcome.proposal.settings) } : undefined,
    // how the gate of the part read a kept proposal - which tasks were in play and how many pairs it was read on - and whether it reached the configuration
    gate: outcome.gate ? ('reading' in outcome.gate ? { tasks: outcome.gate.tasks, reading: outcome.gate.reading, reason: outcome.gate.reason, tokens: outcome.gate.tokens, costRatio: Number(outcome.gate.costRatio.toFixed(3)), compactions: outcome.gate.compactions, inPlay: outcome.gate.inPlay, notInPlay: outcome.gate.notInPlay, pairs: outcome.gate.pairs, each: outcome.gate.each.map((v) => ({ task: v.task, reading: v.reading, tokens: v.tokens })) } : outcome.gate) : undefined,
    applied: outcome.applied ? { at: outcome.applied.at, before: outcome.applied.before.version, after: outcome.applied.after.version } : undefined,
    notApplied: outcome.notApplied,
  };
  await appendFile(join(dir, 'parts.jsonl'), JSON.stringify(line) + '\n', 'utf8');
}

let withReader: PartReader | null = null;
/** Who in this process can read a part, said once at its start. Null clears it, for the tests. */
export function registerPartReader(reader: PartReader | null): void {
  withReader = reader;
}
export const PART_NOT_SET = 'part evolution is off (evolution.parts is not set)';
export const PART_NO_READER = "evolution.parts is set, but nothing in this process can read a part: the reading is the cli's";

/** The reader a cycle is given: on, or off and why - the config does not ask for it, or asks and nothing in this process can read a part. The step is asked for by `true` or by the gate's settings. */
export function partGateOf(cfg: Pick<HmhConfig, 'evolution'>): PartReader | { off: string } {
  const on = cfg.evolution?.parts;
  if (on !== true && (typeof on !== 'object' || on === null)) return { off: PART_NOT_SET };
  return withReader ?? { off: PART_NO_READER };
}
