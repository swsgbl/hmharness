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
 * This step proposes and records. Nothing is written to a home's configuration until the
 * gate that applies a proposal to a part is there: until then a proposal that is kept waits
 * on the cycle's report and in evolution/parts.jsonl.
 *
 * The reading itself is @hmharness/agent's - it runs the runner - and this package must
 * not depend on that one. A process that can read a part says so here once at its start
 * (registerPartReader), as with the agentic gate's runner.
 */
import { appendFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { contextSettingsOf, contextVersionOf, DEFAULT_MANAGER_SETTINGS, managerSettings, type HmhConfig, type ManagerSettings } from '@hmharness/kernel';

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
}

const proposalOf = (settings: ContextManager, change: PartProposal['change']): PartProposal => ({ part: 'context.management', settings, version: contextVersionOf(settings) ?? '', change });

/** The neighbours of a setting: each numeric setting of the second context manager at twice and at half the value in force, kept to the range the manager reads (a value out of it is the default under another name), never the value it has, and never twice the same value. Nothing on the prune: its only setting is a prompt, and a prompt is not read on a scripted session. */
export function neighbours(current: ContextManager | undefined): PartProposal[] {
  if (current?.mode !== 'v2') return [];
  const inForce = managerSettings(current);
  const out: PartProposal[] = [];
  for (const key of Object.keys(DEFAULT_MANAGER_SETTINGS) as SettingKey[]) {
    const seen = new Set<number>();
    for (const raw of [inForce[key] * 2, inForce[key] / 2]) {
      const settings: ContextManager = { ...current, [key]: raw };
      const to = managerSettings(settings)[key];
      if (to === inForce[key] || seen.has(to)) continue;
      seen.add(to);
      out.push(proposalOf(settings, { key, from: inForce[key], to }));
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
      ? `keeps more on the session held out: ${judged.reason} - a proposal, not applied: the gate that reads real tasks comes first`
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

/** The reader a cycle is given: on, or off and why - the config does not ask for it, or asks and nothing in this process can read a part. */
export function partGateOf(cfg: Pick<HmhConfig, 'evolution'>): PartReader | { off: string } {
  if (cfg.evolution?.parts !== true) return { off: PART_NOT_SET };
  return withReader ?? { off: PART_NO_READER };
}
