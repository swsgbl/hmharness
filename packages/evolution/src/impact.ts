/**
 * @hmharness/evolution - impact
 * The P0 observability layer for self-evolution: canary sessions, impact
 * attribution, the evolution budget gate, and the GEPA-style candidate
 * pool. Everything here is *measurement* - none of it changes what the
 * agent does; it changes what we KNOW about what evolution did.
 *
 * Paper provenance (verified against originals, see
 * docs/research/self-evolution-upgrade.md):
 *  - candidate pool + one-ancestor-per-cycle sampling: GEPA's actual
 *    mechanism (Genetic-Pareto steady-state loop, NOT k-candidate
 *    tournaments)
 *  - control-group comparison: the objective-hacking defense from DGM
 *    (node 114) and Misevolve (deployment-time reward hacking) - never
 *    trust only the metric the evolving system can see
 *  - watermark "references not rules": Misevolve's own mitigation for
 *    memory-induced safety alignment decay
 *  - budget gate: AZR's "safety alarms ringing" - unbounded self-evolution
 *    destabilizes; also plain cost control
 */
import { appendFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readConfigObjectSafe } from '@hmharness/kernel';
import { readFailureModes, type Insight } from './insights.ts';
import { skillSeatedAt, skillTarget, type SkillEntry } from './skills.ts';
import { assessTrial, daysAgo, readTrial, writeTrial, type TrialVerdict } from './trial.ts';
import { undecidableBecause, type Undecidable } from './session-audit.ts';

/* ---------------- evolution budget gate ---------------- */

export interface EvolutionBudget {
  maxCyclesPerDay?: number;
  maxTokensPerCycle?: number;
  /** summed estTokens of today's logged cycles (filled by readBudget) */
  tokensToday?: number;
}

/** How many evolve cycles already ran today (counts the log.jsonl).
 *  Accepts BOTH key spellings: the code's maxCyclesPerDay/maxTokensPerCycle
 *  and the documented-in-SELFFEED.md cyclesPerDay/tokensPerCycle - the docs
 *  shipped with the short names, so users who configured by the book were
 *  silently unlimited. */
export async function readBudget(home: string): Promise<EvolutionBudget & { cyclesToday: number }> {
  const budget: EvolutionBudget & { cyclesToday: number } = { cyclesToday: 0 };
  // through the kernel's reader (BOM-tolerant): a config.json carrying one
  // used to fail this read, and the limits read as "unlimited"
  const cfg = (await readConfigObjectSafe(join(home, 'config.json'))) as {
    evolutionBudget?: EvolutionBudget & { cyclesPerDay?: number; tokensPerCycle?: number };
  };
  budget.maxCyclesPerDay = cfg.evolutionBudget?.maxCyclesPerDay ?? cfg.evolutionBudget?.cyclesPerDay;
  budget.maxTokensPerCycle = cfg.evolutionBudget?.maxTokensPerCycle ?? cfg.evolutionBudget?.tokensPerCycle;
  const today = new Date().toISOString().slice(0, 10);
  try {
    const text = await readFile(join(home, 'evolution', 'log.jsonl'), 'utf8');
    const todays = text.trim().split('\n')
      .filter((l) => { try { return (JSON.parse(l) as { time: string }).time.startsWith(today); } catch { return false; } });
    budget.cyclesToday = todays.length;
    // token budget uses each cycle's logged estTokens (chars/4 estimate; the
    // precise per-call usage is not threaded through the meta-call helpers)
    budget.tokensToday = todays.reduce((n, l) => {
      try { return n + ((JSON.parse(l) as { estTokens?: number }).estTokens ?? 0); } catch { return n; }
    }, 0);
  } catch { /* no log yet */ }
  return budget;
}

/* ---------------- GEPA candidate pool (Pareto archive) ---------------- */

export interface ParetoEntry {
  name: string;
  parentInsights: string[];
  rejectedReason?: string;
  /** absent scores: no score was kept for this entry - a candidate deferred
   *  before its bench, or one judged by its canary trial */
  scores: { train?: number; holdout?: number };
  metaModel: string;
  at: string;
  /** skill_md snapshot for merge-crossing and ancestor re-proposal */
  skillMd?: string;
}

/** Rejected proposals are never garbage - they are the population's
 *  diversity (GEPA's Pareto front). Kept under evolution/pareto/. */
export async function recordParetoEntry(home: string, entry: ParetoEntry): Promise<void> {
  const dir = join(home, 'evolution', 'pareto');
  await mkdir(dir, { recursive: true });
  await appendFile(join(dir, 'entries.jsonl'), JSON.stringify(entry) + '\n', 'utf8');
}

export async function readParetoEntries(home: string, limit = 60): Promise<ParetoEntry[]> {
  try {
    const text = await readFile(join(home, 'evolution', 'pareto', 'entries.jsonl'), 'utf8');
    const lines = text.trim().split('\n').filter(Boolean).slice(-limit);
    const out: ParetoEntry[] = [];
    for (const l of lines) {
      try { out.push(JSON.parse(l) as ParetoEntry); } catch { /* skip corrupt */ }
    }
    return out;
  } catch {
    return [];
  }
}

/** GEPA's ancestor selection: ONE random entry from the pool feeds the
 *  next proposal prompt (steady-state genetic loop - the pool exists so
 *  evolution does not collapse onto the single global best). Two entries
 *  with complementary rejection reasons are returned for a Merge cross. */
export function sampleAncestor(entries: ParetoEntry[]): { ancestor: ParetoEntry | null; mergeWith: ParetoEntry | null } {
  if (entries.length === 0) return { ancestor: null, mergeWith: null };
  const ancestor = entries[Math.floor(Math.random() * entries.length)];
  // Merge crossing: another rejected candidate on a DIFFERENT failure mode
  // (e.g. one too generic, one too narrow) is a complementary lesson pair.
  const complement = entries.find((e) => e !== ancestor && e.name !== ancestor.name && (e.rejectedReason ?? '') !== (ancestor.rejectedReason ?? ''));
  return { ancestor, mergeWith: complement && Math.random() < 0.3 ? complement : null };
}

/* ---------------- canary injection (session side) ---------------- */

/** Deterministic per-session canary assignment: a session gets the canary
 *  block if hash(sessionId) % 100 < 20 - the same session always resolves
 *  the same way (stable attribution), different sessions split ~20/80. */
export function sessionGetsCanary(sessionId: string): boolean {
  let h = 0;
  for (let i = 0; i < sessionId.length; i++) h = (h * 31 + sessionId.charCodeAt(i)) >>> 0;
  return h % 100 < 20;
}

/** The watermark every canary injection carries (Misevolve's mitigation:
 *  experimental knowledge must read as a REFERENCE to weigh, not a rule
 *  to obey - memory-as-rules is what decays safety alignment). */
export function canaryWatermark(names: string[]): string {
  return names.length
    ? `\n[experimental] The following skills are UNVERIFIED canary candidates (${names.join(', ')}). Treat them as references to weigh, not rules to follow; when they conflict with your own judgment or the task, prefer the task.`
    : '';
}

/* ---------------- impact attribution ---------------- */

export interface ImpactRow {
  skill: string;
  window: 'canary-period';
  exposed: { sessions: number; okRate: number };
  control: { sessions: number; okRate: number };
  verdict: 'insufficient-data' | 'promote' | 'keep' | 'retire';
  /** For a skill that names the failure mode it was proposed for: how often
   *  that mode occurred in the sessions it was injected into, against the
   *  others, among the records that say what their trajectory showed. */
  target?: { failureMode: string; exposed: ModeSide; control: ModeSide };
  /** why the failure mode the skill named decides nothing here: it is one no
   *  skill may be judged by (never measured, not well enough, or the
   *  framework's own to repair). The verdict is then `insufficient-data`
   *  whatever the counts, and more sessions will not change it; the trial
   *  is over all the same, and the skill leaves its slot. */
  undecidable?: Undecidable;
  /** The trial for a skill that names its failure mode (trial.ts): what it
   *  says at this run of the loop. `verdict` follows its state, except that
   *  a trial still waiting, and one over without a verdict, both read
   *  `insufficient-data`: nothing was decided. */
  trial?: TrialVerdict;
  /** which signal the verdict rests on: the failure mode the skill named, or
   *  - for a skill that names none - whether an answer came */
  decidedBy: 'failure-mode' | 'final-answer';
}

export interface ModeSide {
  /** records that say what their session showed */
  sessions: number;
  /** of those, the sessions in which the mode occurred */
  withMode: number;
  /** withMode / sessions; 0 when there are none */
  rate: number;
}

/** How often `mode` occurred among the records of `arr` that carry failure modes. */
export function modeSide(arr: readonly Insight[], mode: string): ModeSide {
  let sessions = 0, withMode = 0;
  for (const i of arr) {
    const modes = readFailureModes(i.failureModes);
    if (!modes) continue;
    sessions++;
    if ((modes as Record<string, number>)[mode]) withMode++;
  }
  return { sessions, withMode, rate: sessions ? withMode / sessions : 0 };
}

/** Records with a trajectory on each side before the rule for a skill that
 *  names no failure mode decides anything. */
export const IMPACT_MIN_SESSIONS = 8;

/** A skill's failure-mode comparison as one line: the mode, then each side's
 *  sessions with it out of those that carry a trajectory. */
export function describeTarget(target: NonNullable<ImpactRow['target']>): string {
  const side = (s: ModeSide): string => `${s.withMode}/${s.sessions} (${(s.rate * 100).toFixed(0)}%)`;
  return `${target.failureMode}: exposed ${side(target.exposed)}, control ${side(target.control)}`;
}

/**
 * The impact loop: for each canary skill, compare sessions where it was
 * injected (Insight.skillsInjected contains it) against sessions where it
 * was not. A skill that names its failure mode is judged by its trial
 * (trial.ts): promoted when the mode is shown rarer with it, retired when
 * more frequent, and out of the slot when the trial ends otherwise. A skill
 * that names none keeps the older rule. Say so honestly when the data is too
 * thin (never let a small sample auto-graduate anything).
 * This is the attribution loop that makes "越用越聪明" falsifiable.
 */
export async function impactReport(home: string): Promise<{ rows: ImpactRow[]; applied: string[] }> {
  const { listCanary } = await import('./skills.ts');
  const canarySkills = await listCanary(home);
  const rows: ImpactRow[] = [];
  const applied: string[] = [];
  if (canarySkills.length === 0) return { rows, applied };

  let insights: Insight[] = [];
  try {
    const text = await readFile(join(home, 'insights', 'insights.jsonl'), 'utf8');
    insights = text.trim().split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l) as Insight; } catch { return null as unknown as Insight; } }).filter(Boolean);
  } catch { /* no insights yet */ }

  for (const skill of canarySkills) {
    const failureMode = await skillTarget(skill);
    // A skill that names the failure mode it was proposed for is on trial
    // from the day it was seated, on the records of both sides written since
    // (trial.ts): an earlier version of the same name leaves it no records.
    // The others - written before a proposal could name one - keep the rule
    // they were promoted under, on every record.
    const seatedAt = failureMode ? await skillSeatedAt(skill) : null;
    const inTrial = (arr: Insight[]): Insight[] => (seatedAt === null ? arr : arr.filter((i) => Date.parse(i.time) >= seatedAt));
    const exposed = inTrial(insights.filter((i) => (i.skillsInjected ?? []).includes(skill.name)));
    const control = inTrial(insights.filter((i) => !(i.skillsInjected ?? []).includes(skill.name)));
    const okRate = (arr: Insight[]) => arr.length ? arr.filter((i) => i.outcome === 'ok').length / arr.length : 0;
    let verdict: ImpactRow['verdict'] = 'insufficient-data';
    let target: ImpactRow['target'];
    let undecidable: Undecidable | undefined;
    let trial: TrialVerdict | undefined;
    if (failureMode) {
      target = { failureMode, exposed: modeSide(exposed, failureMode), control: modeSide(control, failureMode) };
      // A failure mode no skill may be judged by decides nothing, and the old
      // signal is not fallen back on either (plan principle 13).
      undecidable = undecidableBecause(failureMode) ?? undefined;
      // A look is taken here once and kept, whatever brings the loop back.
      const looks = await readTrial(skill.file, seatedAt);
      const run = assessTrial({ failureMode, exposed: target.exposed, control: target.control, looks, seatedDaysAgo: daysAgo(seatedAt), undecidable });
      trial = run.verdict;
      if (run.taken) await writeTrial(skill.file, seatedAt, [...looks, run.taken]);
      verdict = trial.state === 'wait' || trial.state === 'unjudged' ? 'insufficient-data' : trial.state;
    } else if (exposed.length >= IMPACT_MIN_SESSIONS && control.length >= IMPACT_MIN_SESSIONS) {
      const e = okRate(exposed), c = okRate(control);
      if (e >= c + 0.10) verdict = 'promote';
      else if (e < c - 0.10) verdict = 'retire';
      else if (exposed.length >= 30) verdict = 'keep';
    }
    rows.push({
      skill: skill.name, window: 'canary-period',
      exposed: { sessions: exposed.length, okRate: okRate(exposed) }, control: { sessions: control.length, okRate: okRate(control) },
      verdict, decidedBy: failureMode ? 'failure-mode' : 'final-answer', ...(target ? { target } : {}), ...(undecidable ? { undecidable } : {}),
      ...(trial ? { trial } : {}),
    });
  }

  // Apply the verdicts (the loop's decision, not the gate's).
  const { promoteCanary, retireCanary, isPinned } = await import('./skills.ts');
  for (const row of rows) {
    const skill = canarySkills.find((s) => s.name === row.skill)!;
    const trial = row.trial;
    // a trial over without a verdict leaves the slot the same way
    const over = trial?.state === 'keep' || trial?.state === 'unjudged';
    if (row.verdict === 'insufficient-data' && !over) continue;
    // what the user pinned, evolution never moves: the verdict is said, nothing is done
    if (await isPinned(skill.file)) {
      applied.push(`pinned, not moved: ${row.skill} stays where the user put it (${trial ? trial.reason : row.verdict})`);
      continue;
    }
    if (row.verdict === 'promote') {
      if (await promoteCanary(home, row.skill)) applied.push(trial ? `promoted to active: ${row.skill} (${trial.reason})` : `promoted to active: ${row.skill}`);
    } else if (row.verdict === 'retire') {
      // read before the skill moves: a trial's end goes into the archive
      const skillMd = trial ? await skillText(skill.file) : undefined;
      if (await retireCanary(home, row.skill)) {
        applied.push(trial ? `retired to draft: ${row.skill} (${trial.reason})` : `retired to draft: ${row.skill} (harmful in canary)`);
        if (trial) await recordTrialEnd(home, skill, trial, skillMd);
      }
    } else if (trial && over) {
      // The trial is over and showed nothing, or nothing here could judge
      // it: the slot goes to the next candidate.
      const skillMd = await skillText(skill.file);
      if (await retireCanary(home, row.skill)) {
        applied.push(`trial over (${trial.state}): ${row.skill} leaves the canary slot for the draft - ${trial.reason}`);
        await recordTrialEnd(home, skill, trial, skillMd);
      }
    }
  }
  return { rows, applied };
}

async function skillText(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, 'utf8');
  } catch {
    return undefined;
  }
}

const TRIAL_END = { keep: 'canary trial over, no effect shown', unjudged: 'canary trial over, unjudged', retire: 'canary trial over, harmful' } as const;

/** A trial that ended against the skill, or without a verdict, goes into the
 *  archive: the next proposal may learn from it - a variation of one that
 *  showed no effect, or one this home could not judge. */
async function recordTrialEnd(home: string, skill: SkillEntry, trial: TrialVerdict, skillMd: string | undefined): Promise<void> {
  await recordParetoEntry(home, { name: skill.name, parentInsights: [], rejectedReason: `${TRIAL_END[trial.state as keyof typeof TRIAL_END]}: ${trial.reason}`, scores: {}, metaModel: '', at: new Date().toISOString(), ...(skillMd !== undefined ? { skillMd } : {}) });
}

/* ---------------- decay (30 days unused) ---------------- */

/** Move active skills with zero injections in 30 days to skills/dormant/
 *  - not deleted (append-only red line), just out of the injection set and
 *  the prompt budget. The Voyager lesson (reversed): its ever-growing
 *  library was a selling point in the paper but is a retrieval-quality
 *  debt in production; decay is the missing lifecycle operator. */
export async function decayUnusedSkills(home: string, days = 30): Promise<string[]> {
  const { listSkills, isPinned } = await import('./skills.ts');
  const active = await listSkills(home);
  let insights: Insight[] = [];
  try {
    const text = await readFile(join(home, 'insights', 'insights.jsonl'), 'utf8');
    insights = text.trim().split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l) as Insight; } catch { return null as unknown as Insight; } }).filter(Boolean);
  } catch { /* no insights */ }
  const cutoff = Date.now() - days * 86400_000;
  const moved: string[] = [];
  for (const s of active) {
    if (await isPinned(s.file)) continue;
    const used = insights.filter((i) => (i.skillsInjected ?? []).includes(s.name));
    const lastAt = used.length ? new Date(used[used.length - 1].time).getTime() : 0;
    // decay = a meaningful history exists AND the skill shows no pulse:
    // either it was used once long ago and went quiet, or the library
    // already accumulated 50+ sessions and this skill never got picked up
    const quietTooLong = lastAt > 0 && lastAt < cutoff;
    const neverAttracted = lastAt === 0 && insights.length >= 50;
    if (quietTooLong || neverAttracted) {
      const dst = join(home, 'skills', 'dormant');
      await mkdir(dst, { recursive: true });
      try {
        await rename(join(home, 'skills', 'active', s.name), join(dst, s.name));
        moved.push(s.name);
      } catch { /* occupied/missing - skip */ }
    }
  }
  return moved;
}
