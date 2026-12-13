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
import { skillTarget } from './skills.ts';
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
  /** absent scores mean the candidate was never benched: deferred before its bench */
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
   *  whatever the counts, and more sessions will not change it. */
  undecidable?: Undecidable;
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

/** Records with a trajectory on each side before a failure mode decides anything. */
export const IMPACT_MIN_SESSIONS = 8;

/** The verdict for a skill that names its failure mode, from that mode's rate
 *  on both sides. Below IMPACT_MIN_SESSIONS on a side nothing is decided, and
 *  the old signal is not fallen back on: whether an answer came was true for
 *  95.9% of 2440 run records and says nothing (plan principle 13). */
export function verdictByFailureMode(exposed: ModeSide, control: ModeSide, min = IMPACT_MIN_SESSIONS): ImpactRow['verdict'] {
  if (exposed.sessions < min || control.sessions < min) return 'insufficient-data';
  if (control.rate - exposed.rate >= 0.10) return 'promote';
  if (exposed.rate - control.rate >= 0.10) return 'retire';
  return exposed.sessions >= 30 ? 'keep' : 'insufficient-data';
}

/** A skill's failure-mode comparison as one line: the mode, then each side's
 *  sessions with it out of those that carry a trajectory. */
export function describeTarget(target: NonNullable<ImpactRow['target']>): string {
  const side = (s: ModeSide): string => `${s.withMode}/${s.sessions} (${(s.rate * 100).toFixed(0)}%)`;
  return `${target.failureMode}: exposed ${side(target.exposed)}, control ${side(target.control)}`;
}

/**
 * The impact loop: for each canary skill, compare sessions where it was
 * injected (Insight.skillsInjected contains it) against sessions where it
 * was not. Promote on evidence, retire on harm, and say so honestly when
 * the data is too thin (never let a small sample auto-graduate anything).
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
    const exposed = insights.filter((i) => (i.skillsInjected ?? []).includes(skill.name));
    const control = insights.filter((i) => !(i.skillsInjected ?? []).includes(skill.name));
    const okRate = (arr: Insight[]) => arr.length ? arr.filter((i) => i.outcome === 'ok').length / arr.length : 0;
    let verdict: ImpactRow['verdict'] = 'insufficient-data';
    let target: ImpactRow['target'];
    let undecidable: Undecidable | undefined;
    // A skill that names the failure mode it was proposed for is judged on
    // that mode, and only on it. The others - written before a proposal could
    // name one - keep the rule they were promoted under.
    const failureMode = await skillTarget(skill);
    if (failureMode) {
      target = { failureMode, exposed: modeSide(exposed, failureMode), control: modeSide(control, failureMode) };
      // A failure mode no skill may be judged by decides nothing, and the old
      // signal is not fallen back on either (plan principle 13). A skill named
      // for one before this rule existed stays a canary that decides nothing.
      undecidable = undecidableBecause(failureMode) ?? undefined;
      verdict = undecidable ? 'insufficient-data' : verdictByFailureMode(target.exposed, target.control);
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
    });
  }

  // Apply the verdicts (the loop's decision, not the gate's).
  const { promoteCanary, retireCanary } = await import('./skills.ts');
  for (const row of rows) {
    if (row.verdict === 'promote') {
      if (await promoteCanary(home, row.skill)) applied.push(`promoted to active: ${row.skill}`);
    } else if (row.verdict === 'retire') {
      if (await retireCanary(home, row.skill)) applied.push(`retired to draft: ${row.skill} (harmful in canary)`);
    }
  }
  return { rows, applied };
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
