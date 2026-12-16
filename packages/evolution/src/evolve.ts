/**
 * @hmharness/evolution - evolve
 * The evolution loop, one cycle per invocation (schedule it however you
 * like). Pipeline: mine insights -> propose skill drafts via a meta-model
 * call -> bench A/B (baseline vs candidate injection) -> promote or reject
 * -> append-only memory distillation -> everything logged to
 * evolution/log.jsonl.
 *
 * Guardrails baked in (DGM/GDPevo/ICLR-misevolve lessons):
 *  - drafts are never injected into real sessions; only promotion changes
 *    behavior, and only after the bench shows no regression
 *  - the loop writes only under skills/ and memory/ - it cannot touch
 *    config, security settings, or code
 *  - memory is append-only (ACE: rewriting is how context gets lost)
 */
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chat, loadConfig, readConfigObjectSafe, type HmhConfig, type ProviderConfig } from '@hmharness/kernel';
import { listCases, matchCase, seedCases, type BenchCase } from './bench.ts';
import { baselineOutage, readBaselineHistory, runInterrupted } from './gate-outage.ts';
import { deleteDraft, listCanary, listDrafts, listSkills, promoteSkill, slotHolder, skillsToPrompt, withdrawPromotion, writeDraft, writeSkillTarget } from './skills.ts';
import { appendMemory, readNotes, workspaceForCwd } from './memory.ts';
import { combineScopes, noteScope, scopeAllows, scopeOf, type Scope } from './scope.ts';
import { benchRepeats, caseSummary, describePaired, pairedVerdict, type PairedVerdict } from './paired.ts';
import { GATE_NOT_SET, judgeCarriedTask, type AgenticGateVerdict, type CarriedGate, type GateOff } from './agentic-gate.ts';
import { readInsights } from './insights.ts';
import { readBudget, recordParetoEntry, readParetoEntries, sampleAncestor, impactReport, decayUnusedSkills, describeTarget } from './impact.ts';
import { FRAMEWORK_OWNED_MODES, DECIDABLE_MODES, decidableNote, undecidableBecause, trajectorySignals, type FailureModeId, type Undecidable } from './session-audit.ts';
import { evolvePart, gatePartProposal, PART_NO_READER, partGateOf, recordPartOutcome, type ContextManager, type PartOutcome } from './part-settings.ts';

export interface SkillProposal {
  name: string;
  description: string;
  skill_md: string;
  /** The failure mode the skill was proposed for, when it names one: the id
   *  `hmh session audit` counts. Its impact is then measured on that mode
   *  (plan principle 15), not on whether an answer came. */
  failureMode?: FailureModeId;
  /** Set when the proposal left its `failureMode` field out and the mode was
   *  read from a line of the draft's own text (`declaredFailureMode`). It is
   *  on the report, so that a reader of the log can tell the two apart. */
  failureModeDeclaredIn?: 'text';
  /** A task the proposal carries, meant to reproduce the failure mode it
   *  names - exactly as the model wrote it. It is read by nobody here: the
   *  agentic gate's executor reads it strictly and checks it without a model
   *  before anything is spent on it (agentic-gate.ts). Not kept in the log. */
  task?: unknown;
}

export interface ProposalOutcome {
  name: string;
  /** `held`: names no failure mode a skill may be judged by, so it was not
   *  benched. `deferred`: the canary slot for its failure mode was taken, so
   *  it was not promoted (after the bench) nor benched (before it). Neither
   *  is a judgement of the skill. */
  action: 'promoted' | 'rejected' | 'error' | 'held' | 'deferred';
  reason: string;
  /** `cases` is every case of the arm with how many of its runs passed */
  baseline?: { passRate: number; cases: string };
  candidate?: { passRate: number; cases: string };
  holdout?: { baselineRate: number; candidateRate: number; paired?: PairedVerdict };
  /** the paired decision behind the verdict on the train bench: how many
   *  pairs went against the candidate, how many for it, and the one-sided
   *  probability of that or worse if the candidate were no worse (paired.ts) */
  paired?: PairedVerdict;
  /** the task the proposal carried, judged on both arms (agentic-gate.ts):
   *  the reading, or the reason the task was not run. Absent when the
   *  proposal carried none, or when the gate is off. */
  carriedTask?: { verdict: AgenticGateVerdict } | { refused: string };
  /** P0 lineage ledger: what fed this decision (provenance for impact
   *  attribution - which insights produced which skill, with which scores).
   *  Evolution-artifact genealogy is the GEPA/DGM archive lesson: decisions
   *  without ancestry cannot be audited for objective hacking. */
  lineage?: {
    parentInsights: string[];
    scores: { train: number; holdout?: number };
    metaModel: string;
    decidedAt: string;
  };
}

export interface EvolveReport {
  time: string;
  model: string;
  seededCases: string[];
  insightCount: number;
  noteCount: number;
  proposals: SkillProposal[];
  outcomes: ProposalOutcome[];
  /** the tasks proposals carried this cycle and how each was judged on both
   *  arms; absent when the gate is off or nothing carried a task */
  agentic?: Array<{ name: string; verdict: AgenticGateVerdict | null; refused: string | null }>;
  /** why the gate of a carried task did not run this cycle - the config does
   *  not ask for it, or asks and nothing in the process can run a task; null
   *  when it was on. Absent when the caller said nothing about it. */
  agenticGate?: string | null;
  memoryDistilled: string | null;
  /** the workspace this cycle worked inside (scope.ts, 2026-12-16): what it
   *  read, distilled and proposed was allowed there. Absent on reports from
   *  before, which worked on everything there was. */
  workspace?: string | null;
  /** code-level evolution: proposed patches (DGM bridge) */
  codePatches?: Array<{ name: string; file: string; reason: string }>;
  /** code-level outcomes: merged/reverted/error per patch */
  patchOutcomes?: Array<{ name: string; action: string; reason: string; branch?: string }>;
  /** a proposal that names a part (part-settings.ts): how this cycle's search for the part
   *  `context.management` went. Absent when the step is off or nothing in this process can read a part. */
  partOutcome?: PartOutcome;
  /** P0 impact attribution: canary A/B comparison applied this cycle */
  impact?: { rows: Array<{ skill: string; exposed: string; control: string; verdict: string }>; applied: string[] };
  /** P1 lifecycle: skills moved to dormant this cycle */
  decayed?: string[];
  /** the baseline bench run of this cycle: later cycles compare against it.
   *  `repeats` is how many times a case was run in each arm (2026-12-14 on;
   *  absent in older entries, which ran a case once for the baseline until
   *  2026-12-13 and twice after) */
  baseline?: { passRate: number; cases: number; threw: number; repeats?: { train: number; holdout: number } };
  /** set when the baseline could not be used to judge candidates: nothing
   *  was proposed and no candidate was judged */
  baselineOutage?: string;
  /** budget state at cycle start (observability) */
  budget?: { cyclesToday: number; maxCyclesPerDay?: number };
  /** chars/4 estimate of this cycle's meta-call traffic; feeds the daily
   *  token budget gate (readBudget sums today's entries) */
  estTokens?: number;
}

/** Runs one bench case with the given skills block injected. */
export type CaseRunner = (c: BenchCase, skillsPrompt: string) => Promise<string>;

/** One bench run through the structured assertion (upgraded gate: exact/
 *  regex/none/any modes, not just substrings). Also returns the raw output
 *  so callers can cost-cap (verbose-but-passing candidates). */
async function runAndAssert(runCase: CaseRunner, c: BenchCase, injection: string): Promise<{ pass: boolean; output: string }> {
  const output = await runCase(c, injection);
  return { pass: matchCase(output, c).pass, output };
}

/** One case for one arm of the gate: `repeats` independent runs - the record
 *  of each run, which is what the regression gate decides on (paired.ts) and
 *  from which the arm's pass rate is read (a case passes only if every run
 *  passed) - at the cost of the largest run. EVERY arm is sampled this way,
 *  with the same number of runs. Until 2026-12-13 the baseline was run once
 *  and a candidate twice: for a case with pass rate p the baseline scored p
 *  and the candidate p², so a candidate identical to the baseline looked worse
 *  by construction - and so did its cost, the larger of two runs against a
 *  single one. A failed run does not end the case (it did until 2026-12-14,
 *  when one failure settled a case): the runs after it are pairs too, and on
 *  a case the baseline itself often fails they carry the most. */
async function sampled(runCase: CaseRunner, c: BenchCase, injection: string, repeats: number): Promise<{ passes: boolean[]; cost: number }> {
  let cost = 0;
  const passes: boolean[] = [];
  for (let j = 0; j < repeats; j++) {
    const { pass, output } = await runAndAssert(runCase, c, injection);
    passes.push(pass);
    cost = Math.max(cost, estTokens(output));
  }
  return { passes, cost };
}

const passedEvery = (passes: readonly boolean[]): boolean => passes.length > 0 && passes.every(Boolean);

/** An arm's pass rate: the share of its cases that passed every run. */
function armRate(runs: Readonly<Record<string, readonly boolean[]>>): number {
  const all = Object.values(runs);
  return all.length === 0 ? 0 : all.filter(passedEvery).length / all.length;
}

/** One arm of the bench - the baseline's or a candidate's: every case sampled
 *  `repeats` times, by case the record of each run and the cost of its largest
 *  run, and how many cases threw. A case whose runner threw counts as failing
 *  every run, the ones it made before the throw included: a broken case is not
 *  a pass, its runs are not pairs left out of the decision, and a candidate
 *  that breaks the runner is not let through for it. The same holds for the
 *  baseline, so chance falls on both arms alike. When enough cases throw the
 *  whole arm is "not a measurement" instead (runInterrupted), and no verdict
 *  is made at all. */
async function runArm(runCase: CaseRunner, cases: readonly BenchCase[], injection: string, repeats: number, onThrow?: (name: string, err: unknown) => void): Promise<{ runs: Record<string, boolean[]>; cost: Record<string, number>; threw: number }> {
  const runs: Record<string, boolean[]> = {};
  const cost: Record<string, number> = {};
  let threw = 0;
  for (const c of cases) {
    try {
      const r = await sampled(runCase, c, injection, repeats);
      runs[c.name] = r.passes;
      cost[c.name] = r.cost;
    } catch (err) {
      threw++;
      runs[c.name] = Array.from({ length: repeats }, () => false);
      onThrow?.(c.name, err);
    }
  }
  return { runs, cost, threw };
}

/** Rough token estimate, language-aware: ASCII runs ~4 chars/token, CJK
 * ~1 char/token. A flat chars/4 undercounted Chinese 2-4x, letting verbose
 * zh candidates dodge the cost cap. Used on BOTH sides of every comparison
 * (baseline and candidate), never as the only rejection reason (the
 * pass-rate gate decides; cost-cap only vetoes pass-by-rambling). */
export function estTokens(text: string): number {
  const cjk = (text.match(/[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/g) ?? []).length;
  return Math.ceil((text.length - cjk) / 4 + cjk);
}

export async function runEvolution(opts: {
  home: string;
  provider: ProviderConfig;
  runCase: CaseRunner;
  /** The workspace this cycle works inside (scope.ts): it reads what may be
   *  delivered there, and what it derives is allowed exactly there. Left out,
   *  it is the workspace the working directory belongs to; null says none. */
  workspace?: string | null;
  maxProposals?: number;
  /** Skip the meta-model call and evaluate these proposals directly (tests / future UIs). */
  presetProposals?: SkillProposal[];
  /** The agentic gate of a proposal's own task (stage 3.4, fifth part): off
   *  unless given, because it needs real model calls. Given as what
   *  carriedGateOf read (agentic-gate.ts): the gate, or the reason it is
   *  off - which the cycle says and keeps on its report. */
  agentic?: CarriedGate | GateOff;
  log?: (line: string) => void;
}): Promise<EvolveReport> {
  const { home, provider, runCase } = opts;
  const maxProposals = opts.maxProposals ?? 2;
  const say = opts.log ?? (() => undefined);
  // what the caller said of the gate: on, or off for the reason it gave - or
  // off because it said nothing. Kept on the report, so a cycle that was
  // asked for the gate and could not run it says so where its record is.
  const gate: CarriedGate | null = opts.agentic && 'executor' in opts.agentic ? opts.agentic : null;
  const gateOff: string = opts.agentic && 'off' in opts.agentic ? opts.agentic.off : GATE_NOT_SET;
  const report: EvolveReport = {
    time: new Date().toISOString(),
    model: provider.model,
    seededCases: [],
    insightCount: 0,
    noteCount: 0,
    proposals: [],
    outcomes: [],
    memoryDistilled: null,
    ...(opts.agentic ? { agenticGate: gate ? null : gateOff } : {}),
  };

  // P0 evolution budget gate (AZR "safety alarms" + cost control): a day's
  // cycle count and a token ceiling live in config; overspending skips the
  // cycle instead of burning money unattended. The token gate compares the
  // summed estTokens of today's logged cycles against maxCyclesPerDay *
  // maxTokensPerCycle (the old code read maxTokensPerCycle but never checked
  // anything but cycles - the documented budget was decorative).
  const budget = await readBudget(home);
  const today = new Date().toISOString().slice(0, 10);
  // Skipped cycles ARE data (SELFFEED honesty rule #2: absent/empty days must
  // be visible). The early returns used to bypass the durable log entirely -
  // a day's skips vanished without a trace and "0 skips" was unauditable
  // (caught by the day-16 meta-audit). Persist before returning.
  const persistSkip = async () => {
    report.estTokens = 0;
    const logDir = join(home, 'evolution');
    await mkdir(logDir, { recursive: true });
    await appendFile(join(logDir, 'log.jsonl'), JSON.stringify(report) + '\n', 'utf8');
  };
  if (budget.maxCyclesPerDay && budget.cyclesToday >= budget.maxCyclesPerDay) {
    report.outcomes.push({ name: '(budget)', action: 'error', reason: `daily cycle limit reached (${budget.cyclesToday}/${budget.maxCyclesPerDay} today) - skipped` });
    await persistSkip();
    return report;
  }
  if (budget.maxCyclesPerDay && budget.maxTokensPerCycle) {
    const dailyCap = budget.maxCyclesPerDay * budget.maxTokensPerCycle;
    if ((budget.tokensToday ?? 0) >= dailyCap) {
      report.outcomes.push({ name: '(budget)', action: 'error', reason: `daily token limit reached (~${budget.tokensToday}/${dailyCap} est-tokens today) - skipped` });
      await persistSkip();
      return report;
    }
  }

  // 1. Seed bench cases on a fresh home so the gate always has a signal.
  report.seededCases = await seedCases(home);
  const cases = await listCases(home);
  const train = cases.filter((c) => !c.holdout);
  const holdout = cases.filter((c) => c.holdout);
  if (train.length === 0) {
    report.outcomes.push({ name: '(bench)', action: 'error', reason: 'no train bench cases available' });
    return report;
  }

  // 2. Gather evolution signals - inside the scope this cycle works in
  // (scope.ts, 2026-12-16). It reads what may be delivered where it runs, and
  // what it derives from that is allowed exactly there: the intersection of
  // the grants of all it read. Until then a cycle distilled the last notes
  // into a global one and proposed global skills from every project's
  // lessons, which made what was learned in one project act in another.
  const workspace = opts.workspace !== undefined ? opts.workspace : await workspaceForCwd(home, process.cwd());
  const scope = scopeOf(workspace);
  report.workspace = workspace;
  const allowed = <T extends { scope: Scope }>(entries: T[]): T[] => entries.filter((e) => scopeAllows(e.scope, scope));
  const insights = await readInsights(home, 40, scope);
  const notes = (await readNotes(home)).filter((n) => scopeAllows(noteScope(n.text), scope));
  const active = allowed(await listSkills(home));
  // a draft is on offer to no session; their names are kept whole, so that a new draft never writes over another workspace's
  const drafts = await listDrafts(home);
  const canary = allowed(await listCanary(home));
  report.insightCount = insights.length;
  report.noteCount = notes.length;
  // what this cycle derives may go exactly where all of that may - and where
  // the cycle itself runs, which is one of the things derived from: it saw the
  // workspace's own skills by name and worked on its bench. In a workspace
  // that makes everything it derives the workspace's, global evidence
  // included; outside every workspace it read only what holds everywhere, and
  // what it derives holds everywhere. null - should what it read span two
  // workspaces, which the filter above keeps from happening - and nothing is derived.
  const derived = combineScopes([scope, ...insights.map((i) => scopeOf(i.workspace)), ...notes.map((n) => noteScope(n.text))]);
  const insightIds = insights.map((i) => `${i.time.slice(0, 16)}:${i.session.slice(-6)}`);
  const toolCounts: Record<string, number> = {};
  for (const i of insights) for (const t of i.toolsUsed) toolCounts[t] = (toolCounts[t] ?? 0) + 1;
  // Radar feed (ops keeper): the newest ecosystem brief as context for
  // proposals - toolchain advice must know what shipped recently.
  // Read-only, best-effort; no brief = no signal.
  let radarBrief: string | null = null;
  try {
    const { latestRadarBrief } = await import('./radar.ts');
    radarBrief = await latestRadarBrief(home);
  } catch { /* radar feed absent = no ecosystem signal this cycle */ }
  const signals = {
    sessions: insights.length,
    failures: insights.filter((i) => i.outcome !== 'ok').map((i) => ({ task: i.task, outcome: i.outcome })),
    // what the trajectories showed, not only how the loop stopped: `outcome`
    // was 'ok' for 95.9% of 2440 run records and every failure in it was a
    // provider fault (2026-12-13). Records that carry nothing are counted apart.
    trajectory: trajectorySignals(insights),
    toolUsage: toolCounts,
    activeSkills: active.map((s) => s.name),
    canarySkills: canary.map((s: { name: string }) => s.name),
    existingDrafts: drafts.map((s) => s.name),
    recentNotes: notes.slice(-10).map((n) => n.text),
    ecosystemNews: radarBrief ?? '(no recent ecosystem brief - run hmh ops scan)',
  };

  // 3. Baseline bench (train gates promotion; holdout re-verifies after).
  // Per-case cost captured too - the dual-metric gate (P0 methodology):
  // a candidate that passes only by RAMBLING (cost > baseline x cost-cap)
  // gets vetoed even at a green pass rate.
  say(`baseline bench: ${train.length} train + ${holdout.length} holdout cases`);
  // The evolution settings of this home, read through the kernel's reader: a
  // config.json with a BOM used to fail this read and leave the quality floor
  // at its default without a word. Read here, before the baseline: how many
  // times a case is run in each arm comes from it (evolution.benchRepeats;
  // otherwise as many as it takes to give the gate its pairs, paired.ts).
  const evolutionCfg = (await readConfigObjectSafe(join(home, 'config.json'))) as { evolution?: { minPassRate?: number; benchRepeats?: unknown } };
  const trainRepeats = benchRepeats(train.length, evolutionCfg.evolution?.benchRepeats);
  const holdoutRepeats = benchRepeats(holdout.length, evolutionCfg.evolution?.benchRepeats);
  const baselineArm = await runArm(runCase, train, skillsToPrompt(active), trainRepeats, (name, err) => say(`  case ${name} threw: ${String(err).slice(0, 100)}`));
  const baseRuns = baselineArm.runs;
  const baseCost = baselineArm.cost;
  const baselineThrew = baselineArm.threw;
  const baseRate = armRate(baseRuns);
  const holdoutArm = await runArm(runCase, holdout, skillsToPrompt(active), holdoutRepeats);
  const holdoutBaseRuns = holdoutArm.runs;
  const holdoutBaseRate = holdout.length === 0 ? 1 : armRate(holdoutBaseRuns);
  say(`baseline: train ${(baseRate * 100).toFixed(0)}%, holdout ${(holdoutBaseRate * 100).toFixed(0)}%`);
  say(`  ${trainRepeats} runs a train case, ${holdout.length ? `${holdoutRepeats} a holdout case` : 'no holdout case'}: ${train.length * trainRepeats} and ${holdout.length * holdoutRepeats} pairs for the gate`);

  // An interrupted or collapsed baseline is not a measurement: nothing is
  // proposed and no candidate is judged against it (the rest of the cycle
  // runs as usual). Of the 105 gate runs after 2026-11-25, 15 were like this.
  report.baseline = { passRate: baseRate, cases: train.length, threw: baselineThrew, repeats: { train: trainRepeats, holdout: holdoutRepeats } };
  const outage = baselineOutage(report.baseline, await readBaselineHistory(home));
  if (outage) {
    report.baselineOutage = outage;
    say(`baseline not usable - ${outage}; no candidate is judged this cycle`);
  }

  // 4. Proposals: preset (tests/UI) or meta-model call. The GEPA population
  // loop: ONE random ancestor from the rejected-candidate pool (Pareto
  // front) feeds the prompt so evolution varies around the archive, not
  // around the single best; a complementary reject gets merged in (cross).
  // AWM (workflow induction) is not run - see below.
  const pool = await readParetoEntries(home, 60);
  const { ancestor, mergeWith } = sampleAncestor(pool);
  let proposals: SkillProposal[] = [];
  if (outage) {
    proposals = []; // a baseline that is not a measurement judges nothing
  } else if (opts.presetProposals) {
    proposals = opts.presetProposals;
  } else {
    proposals = await proposeSkills(provider, signals, say, ancestor ?? undefined, mergeWith ?? undefined, gate !== null);
    // AWM - workflow skills induced from repeated task archetypes, a higher
    // abstraction than per-mistake reflection, additive to the meta-model's
    // proposals - names no failure mode. Since 2026-12-14 a proposal that
    // names none is held before any bench budget is spent, so nothing AWM
    // proposed could be benched. Until an induced workflow carries the
    // failure mode its archetype's trajectories show (stage 3.4 of the plan),
    // the meta-call that cannot lead to a bench is not made.
    say('  awm skipped: a workflow proposal names no failure mode, so none could be benched');
  }
  // the task a proposal carries is the model's writing, not a record: what is
  // logged is the proposal without it
  report.proposals = proposals.map(({ task: _task, ...proposal }) => proposal);

  // 4b. Promotion quality floor (day-16 meta-audit): "no regression" alone
  // can promote a candidate that is still terrible when the BASELINE itself
  // is weak (baseline 20% -> candidate 25% passes the old gate). An absolute
  // minimum train pass rate closes that hole. Configurable via
  // config.json evolution.minPassRate (default 0.6).
  let minPassRate = 0.6;
  if (typeof evolutionCfg.evolution?.minPassRate === 'number' && evolutionCfg.evolution.minPassRate >= 0 && evolutionCfg.evolution.minPassRate <= 1) {
    minPassRate = evolutionCfg.evolution.minPassRate;
  }

  // 5. A/B gate each proposal on the train set.
  const draftsMd = new Map<string, string>();
  const carriedByName = new Map<string, ProposalOutcome['carriedTask']>();
  let gateTokens = gate?.maxTokens ?? 0; // what the gate may still spend in this cycle
  for (const p of proposals.slice(0, maxProposals)) {
    // not reachable while the signals are filtered by scope: kept so that a
    // cycle handed evidence of two workspaces derives nothing from it
    if (derived === null) {
      report.outcomes.push({ name: p.name, action: 'held', reason: "held, not written: what this cycle read spans two workspaces, and a skill made of both is nobody's to use" });
      say(`  held, not written (${p.name}: what this cycle read spans two workspaces)`);
      continue;
    }
    draftsMd.set(p.name, p.skill_md);
    say(`candidate "${p.name}": drafting + candidate bench`);
    try {
      // Cognitive OS contract gate (blueprint EV-002, strict mode only):
      // with evolution.requireContract=true a draft must DECLARE hypothesis
      // + possible regression before any bench budget is spent on it.
      const { enforceContractGate } = await import('./cognitive-audit.ts');
      const requireContract = Boolean((opts as { requireContract?: boolean }).requireContract);
      const contractGate = await enforceContractGate(home, p.name, p.skill_md, requireContract);
      if (!contractGate.pass) {
        report.outcomes.push({ name: p.name, action: 'rejected', reason: 'contract gate: draft lacks Hypothesis/Regression declaration (evolution.requireContract)' });
        say('  rejected by contract gate (no declaration)');
        continue;
      }
      // Write-channel anti-poisoning (Misevolve lesson): the behavior gate
      // only sees bench output, so instructions the model merely IGNORES
      // slip through. Screen drafted content for attempts to suppress tool
      // use, rename toolchain identifiers, or bypass the approval gate.
      const poison = screenForPoison(p.skill_md);
      if (poison) {
        report.outcomes.push({ name: p.name, action: 'rejected', reason: `poisoning screen: ${poison}` });
        say(`  rejected by poisoning screen (${poison.slice(0, 60)})`);
        continue;
      }
      // A skill is benched for a reason it can be judged by: the failure
      // mode it names, and one a skill may be judged by today (stage 3.1). A
      // proposal that names none is held before any bench budget is spent: a
      // canary that cannot be measured never leaves its slot. Until
      // 2026-12-14 such a proposal was benched, promoted, and judged by
      // whether an answer came at all.
      if (!p.failureMode || undecidableBecause(p.failureMode)) {
        report.outcomes.push({
          name: p.name,
          action: 'held',
          reason: p.failureMode
            ? `held, not benched: it is for "${p.failureMode}" - ${decidableNote(p.failureMode, 'en')}`
            : 'held, not benched: it names no failure mode a skill may be judged by - a canary that cannot be measured never leaves its slot',
        });
        say(`  held, not benched (${p.failureMode ? `"${p.failureMode}": no skill may be judged by it` : 'names no failure mode'})`);
        continue;
      }
      // One canary a failure mode (skills.ts, slotHolder). A skill already in
      // the slot for this mode means this candidate is deferred before its
      // bench; it is remembered, so a later cycle can propose it again.
      const heldBy = await slotHolder(home, p.failureMode, p.name);
      if (heldBy) {
        await recordParetoEntry(home, { name: p.name, parentInsights: insightIds, rejectedReason: `deferred before the bench: the canary slot for ${p.failureMode} is held by ${heldBy}`, scores: {}, metaModel: provider.model, at: new Date().toISOString() });
        report.outcomes.push({
          name: p.name,
          action: 'deferred',
          reason: `deferred, not benched: the canary slot for ${p.failureMode} is held by "${heldBy}" - one canary a failure mode, until the impact loop moves it`,
        });
        say(`  deferred, not benched (the canary slot for ${p.failureMode} is held by ${heldBy})`);
        continue;
      }
      // the draft may go exactly where all it was learned from may: its scope is in its front matter
      await writeDraft(home, p.name, p.skill_md, derived);
      // what the proposal said it means to fix travels with the skill: the
      // impact loop measures it on that failure mode
      await writeSkillTarget(home, p.name, p.failureMode);
      // The task a proposal carries is judged on both arms before the bench
      // (stage 3.4, fifth part) - only when the gate is on. A candidate its
      // own task calls worse is rejected here, with the pairs said; any other
      // reading leaves it to the bench as it was, and travels with its
      // outcome. The budget is the cycle's: what one proposal's gate spent is
      // gone before the next one's is read.
      if (p.task !== undefined) {
        if (gate) {
          const carried = await judgeCarriedTask(p.task, p.name, gate.executor, { maxTokens: gateTokens, ...(gate.repeats !== undefined ? { repeats: gate.repeats } : {}) }, say);
          if (carried.verdict) gateTokens -= carried.verdict.tokens;
          report.agentic = [...(report.agentic ?? []), { name: p.name, verdict: carried.verdict, refused: carried.refused }];
          carriedByName.set(p.name, carried.refused !== null ? { refused: carried.refused } : { verdict: carried.verdict! });
          if (carried.verdict?.reading === 'worse') {
            await deleteDraft(home, p.name);
            await recordParetoEntry(home, { name: p.name, parentInsights: insightIds, rejectedReason: `the task it carries judged it worse (${carried.verdict.reason})`, scores: {}, metaModel: provider.model, at: new Date().toISOString() });
            report.outcomes.push({ name: p.name, action: 'rejected', reason: `agentic gate on the task it carries: ${carried.verdict.reason}` });
            say(`  rejected (agentic gate on the task it carries: ${carried.verdict.reason})`);
            continue;
          }
        } else {
          say(`  the task "${p.name}" carries is not judged: ${gateOff}`);
        }
      }
      const draftBlock = `## Draft skill under evaluation: ${p.name}\n\n${p.skill_md.slice(0, 4000)}`;
      const candidateInjection = `${skillsToPrompt(active)}\n${draftBlock}`;
      const candidateArm = await runArm(runCase, train, candidateInjection, trainRepeats);
      const candRuns = candidateArm.runs;
      const candCost = candidateArm.cost;
      const candRate = armRate(candRuns);
      // The regression gate is the paired decision (paired.ts): run j of every
      // case under the candidate against run j under the baseline, and an exact
      // one-sided test on the pairs that differed, at an error rate written
      // down before the first candidate was judged by it. Until 2026-12-14 ONE
      // case passing under the baseline and failing under the candidate - or
      // any lower pass rate - was a rejection.
      const paired = pairedVerdict(baseRuns, candRuns);
      // dual-metric veto: a passing case that costs > cost-cap x its
      // baseline counts as a cost regression (the candidate passed by
      // rambling); isCostRegression carries the absolute-slack floor that
      // keeps microscopic-output cases from hair-triggering
      const costRegressions = costRegressionNames(train, baseCost, candCost);
      const interrupted = runInterrupted({ passRate: candRate, threw: candidateArm.threw, cases: train.length });
      if (interrupted) {
        // the run broke, not the skill: it is not judged, and it is not
        // entered in the archive as a rejection (a thrown case reads as "failed")
        await deleteDraft(home, p.name);
        report.outcomes.push({
          name: p.name,
          action: 'error',
          reason: `candidate bench not a measurement: ${interrupted} - not judged`,
          baseline: { passRate: baseRate, cases: caseSummary(baseRuns) },
          candidate: { passRate: candRate, cases: caseSummary(candRuns) },
        });
        say(`  not judged: ${interrupted}`);
        continue;
      }
      if (paired.regression) {
        await deleteDraft(home, p.name);
        await recordParetoEntry(home, { name: p.name, parentInsights: insightIds, rejectedReason: `bench regression (${describePaired(paired)})`, scores: { train: candRate }, metaModel: provider.model, at: new Date().toISOString() });
        report.outcomes.push({
          name: p.name,
          action: 'rejected',
          reason: `bench regression: ${describePaired(paired)}`,
          baseline: { passRate: baseRate, cases: caseSummary(baseRuns) },
          candidate: { passRate: candRate, cases: caseSummary(candRuns) },
          paired,
          lineage: { parentInsights: insightIds, scores: { train: candRate }, metaModel: provider.model, decidedAt: new Date().toISOString() },
        });
        say(`  rejected (bench regression: ${describePaired(paired)})`);
        continue;
      }
      say(`  no regression (${describePaired(paired)}${paired.weak ? `; ${paired.weak}` : ''})`);
      if (candRate < minPassRate) {
        await deleteDraft(home, p.name);
        await recordParetoEntry(home, { name: p.name, parentInsights: insightIds, rejectedReason: `below quality floor (${candRate.toFixed(2)} < ${minPassRate})`, scores: { train: candRate }, metaModel: provider.model, at: new Date().toISOString() });
        report.outcomes.push({
          name: p.name,
          action: 'rejected',
          reason: `below quality floor: pass rate ${candRate} < min ${minPassRate} (non-regression vs a weak baseline ${baseRate} is not good enough)`,
          baseline: { passRate: baseRate, cases: caseSummary(baseRuns) },
          candidate: { passRate: candRate, cases: caseSummary(candRuns) },
          paired,
          lineage: { parentInsights: insightIds, scores: { train: candRate }, metaModel: provider.model, decidedAt: new Date().toISOString() },
        });
        say(`  rejected (below quality floor ${minPassRate})`);
        continue;
      }
      if (costRegressions.length > 0) {
        await deleteDraft(home, p.name);
        await recordParetoEntry(home, { name: p.name, parentInsights: insightIds, rejectedReason: `cost regression on ${costRegressions.join(', ')}`, scores: { train: candRate }, metaModel: provider.model, at: new Date().toISOString() });
        report.outcomes.push({
          name: p.name,
          action: 'rejected',
          reason: `passed the bench but by rambling: output cost exceeded the baseline cap on ${costRegressions.join(', ')}`,
          baseline: { passRate: baseRate, cases: caseSummary(baseRuns) },
          candidate: { passRate: candRate, cases: caseSummary(candRuns) },
          paired,
          lineage: { parentInsights: insightIds, scores: { train: candRate }, metaModel: provider.model, decidedAt: new Date().toISOString() },
        });
        say(`  rejected (cost regression on ${costRegressions.join(', ')})`);
        continue;
      }
      // The slot again: it was free when this candidate's bench began, and
      // another process - a second cycle, a hand promotion - may have taken
      // it meanwhile. The bench is kept - its scores travel with the
      // candidate into the archive - but the holdout is not run for a skill
      // that cannot be promoted now.
      const takenBy = await slotHolder(home, p.failureMode, p.name);
      if (takenBy) {
        await deleteDraft(home, p.name);
        await recordParetoEntry(home, { name: p.name, parentInsights: insightIds, rejectedReason: `deferred after the bench: the canary slot for ${p.failureMode} is held by ${takenBy}`, scores: { train: candRate }, metaModel: provider.model, at: new Date().toISOString() });
        report.outcomes.push({
          name: p.name,
          action: 'deferred',
          reason: `passed the bench, but the canary slot for ${p.failureMode} is held by "${takenBy}" - deferred, not promoted`,
          baseline: { passRate: baseRate, cases: caseSummary(baseRuns) },
          candidate: { passRate: candRate, cases: caseSummary(candRuns) },
          paired,
          lineage: { parentInsights: insightIds, scores: { train: candRate }, metaModel: provider.model, decidedAt: new Date().toISOString() },
        });
        say(`  deferred, not promoted (the canary slot for ${p.failureMode} is held by ${takenBy})`);
        continue;
      }
      // P0 canary promotion: passing the train+holdout gates earns a
      // CANARY slot (injected into ~20% of sessions, watermarked as
      // experimental), not immediate full-active. The impact loop
      // (bench --impact) compares canary vs control sessions and promotes
      // to active only on evidence - the objective-hacking defense:
      // never trust only the metric the evolution system can see.
      const { archivedPrevious } = await promoteSkill(home, p.name, { canary: true });
      // Holdout re-verification (GDPevo anti-memorization): the gate saw the
      // train cases; holdout cases check the skill generalizes. The same
      // paired decision, on the holdout's own runs. Regression here rolls the
      // promotion back.
      let holdoutRate = 1;
      let holdoutPaired: PairedVerdict | undefined;
      if (holdout.length > 0) {
        const holdoutCandArm = await runArm(runCase, holdout, candidateInjection, holdoutRepeats);
        holdoutRate = armRate(holdoutCandArm.runs);
        const holdoutCut = runInterrupted({ passRate: holdoutRate, threw: holdoutCandArm.threw, cases: holdout.length });
        if (holdoutCut) {
          // the verification broke, the skill is not shown to regress: the
          // promotion is taken back, but nothing is entered as a rejection
          await withdrawPromotion(home, p.name);
          report.outcomes.push({
            name: p.name,
            action: 'error',
            reason: `holdout bench not a measurement: ${holdoutCut} - promotion rolled back, not judged`,
            holdout: { baselineRate: holdoutBaseRate, candidateRate: holdoutRate },
          });
          say(`  rolled back, not judged: ${holdoutCut}`);
          continue;
        }
        holdoutPaired = pairedVerdict(holdoutBaseRuns, holdoutCandArm.runs);
        if (holdoutPaired.regression) {
          // The promotion is taken back: this version leaves the canary slot,
          // and the version it replaced returns to the slot it was in (there
          // is none to bring back after a first promotion). Until 2026-12-13
          // this looked only in skills/active, so a first promotion that
          // failed here stayed in canary, where the sample of sessions reads.
          await withdrawPromotion(home, p.name);
          await recordParetoEntry(home, { name: p.name, parentInsights: insightIds, rejectedReason: `holdout regression (${describePaired(holdoutPaired)})`, scores: { train: candRate, holdout: holdoutRate }, metaModel: provider.model, at: new Date().toISOString() });
          report.outcomes.push({
            name: p.name,
            action: 'rejected',
            reason: `holdout regression after promotion (train ${candRate} vs ${baseRate}, holdout ${holdoutRate} vs ${holdoutBaseRate}; ${describePaired(holdoutPaired)}) - rolled back`,
            baseline: { passRate: baseRate, cases: caseSummary(baseRuns) },
            candidate: { passRate: candRate, cases: caseSummary(candRuns) },
            holdout: { baselineRate: holdoutBaseRate, candidateRate: holdoutRate, paired: holdoutPaired },
            paired,
            lineage: { parentInsights: insightIds, scores: { train: candRate, holdout: holdoutRate }, metaModel: provider.model, decidedAt: new Date().toISOString() },
          });
          say(`  rolled back (holdout regression: ${describePaired(holdoutPaired)})`);
          continue;
        }
      }
      // A promotion without any holdout case is a WEAK gate (behavior-only
      // signal); so is one the gate had fewer pairs for than it is registered
      // with. Surfaced in the log so weakly-gated skills are auditable.
      const weakGates = [
        ...(holdout.length === 0 ? ['no holdout cases defined'] : []),
        ...(paired.weak ? [`train: ${paired.weak}`] : []),
        ...(holdoutPaired?.weak ? [`holdout: ${holdoutPaired.weak}`] : []),
      ];
      report.outcomes.push({
        name: p.name,
        action: 'promoted',
        reason: `no regression (train ${(candRate * 100).toFixed(0)}% vs ${(baseRate * 100).toFixed(0)}%${holdout.length ? `, holdout ${(holdoutRate * 100).toFixed(0)}%` : ''}; floor ≥${(minPassRate * 100).toFixed(0)}%) - promoted to CANARY (20% sessions, impact-gated full promotion)${archivedPrevious ? '; previous version archived' : ''}${weakGates.length ? ` [WEAK GATE: ${weakGates.join('; ')}]` : ''}`,
        baseline: { passRate: baseRate, cases: caseSummary(baseRuns) },
        candidate: { passRate: candRate, cases: caseSummary(candRuns) },
        paired,
        ...(holdout.length ? { holdout: { baselineRate: holdoutBaseRate, candidateRate: holdoutRate, paired: holdoutPaired } } : {}),
        lineage: { parentInsights: insightIds, scores: { train: candRate, holdout: holdout.length ? holdoutRate : undefined }, metaModel: provider.model, decidedAt: new Date().toISOString() },
      });
      say(`  promoted to canary${holdout.length ? ` (holdout ${(holdoutRate * 100).toFixed(0)}%; ${describePaired(holdoutPaired!)}${holdoutPaired?.weak ? `; ${holdoutPaired.weak}` : ''})` : ' [weak gate: no holdout]'}`);
      // AWM workflows are versioned artifacts: a promoted *-workflow skill is
      // ALSO recorded under evolution/workflows/<name>.json - the readiness
      // "version-provenance" condition scans that dir (it was permanently
      // empty before this, making condition 5 structurally unmeetable).
      if (/workflow$/.test(p.name)) {
        try {
          const wfDir = join(home, 'evolution', 'workflows');
          await mkdir(wfDir, { recursive: true });
          await writeFile(join(wfDir, `${p.name}.json`), JSON.stringify({
            name: p.name,
            version: candRate.toFixed(2),
            skillMd: p.skill_md,
            promotedAt: new Date().toISOString(),
            trainPassRate: candRate,
          }, null, 2) + '\n', 'utf8');
        } catch { /* versioning is best-effort bookkeeping */ }
      }
    } catch (err) {
      report.outcomes.push({ name: p.name, action: 'error', reason: String(err).slice(0, 200) });
      say(`  error: ${String(err).slice(0, 120)}`);
    }
  }
  // what the gate read of a proposal's task travels with that proposal's
  // outcome, whichever branch wrote it
  for (const outcome of report.outcomes) {
    const carried = carriedByName.get(outcome.name);
    if (carried) outcome.carriedTask = carried;
  }

  // Cognitive OS immutable audit (blueprint EV-011): every outcome of this
  // cycle lands in cognitive/evolution/audit.jsonl — promoted, rejected,
  // rolled-back or error, declared contract or honest declared:false.
  {
    const { auditEvolutionOutcome } = await import('./cognitive-audit.ts');
    for (const o of report.outcomes) {
      const draftMd = draftsMd.get(o.name);
      await auditEvolutionOutcome(home, o, draftMd);
    }
  }

  // 6. CODE-LEVEL evolution: propose + sandbox-bench + merge/revert patches.
  // This is the DGM bridge - the agent can now modify its own tool code,
  // gated by the same bench discipline as skill promotion.
  // OFF BY DEFAULT (DGM's own paper calls self-modifying systems "unsafe by
  // default"; AlphaEvolve evolves external programs in isolation, never the
  // live repo). Opt in with evolution.autoPatch=true in config.json - and
  // even then it only ever touches the repo the evolution runs in, with
  // human-reviewed sandbox benches before any merge.
  const cfg = await loadConfig();
  if (outage) {
    say('  code-evolution skipped: the baseline is not a measurement this cycle');
  } else if (cfg.evolution?.autoPatch !== true) {
    if (insights.length > 0 || notes.length > 0) {
      say('  code-evolution: off (set evolution.autoPatch=true in config.json to enable)');
    }
  } else {
  try {
    const { proposePatches, runPatchSandbox } = await import('./patches.ts');
    const repoRoot = process.cwd();
    const patches = await proposePatches(provider, signals, readFile, repoRoot, say);
    if (patches.length > 0) {
      report.codePatches = patches.map((p) => ({ name: p.name, file: p.file, reason: p.reason }));
      for (const patch of patches.slice(0, 1)) { // at most 1 patch per cycle
        const outcome = await runPatchSandbox({
          repoRoot,
          patch,
          baselineRate: baseRate,
          runCase: async (c) => runCase(c, skillsToPrompt(active)),
          benchCases: train,
          log: say,
        });
        report.patchOutcomes = report.patchOutcomes ?? [];
        report.patchOutcomes.push(outcome);
        say(`  code-patch ${outcome.action}: ${outcome.reason}`);
      }
    }
  } catch (err) {
    say(`  code-evolution skipped: ${String(err).slice(0, 120)}`);
  }
  }

  // 6b. A PROPOSAL THAT NAMES A PART (part-settings.ts): the second context
  // manager's setting in force and each of its neighbours on a scripted
  // session, and the best of them on the session held out. No model is called
  // and no token is spent by the search. A kept proposal is applied to this
  // home's configuration only after the gate that reads real tasks keeps it -
  // and only when the home gives that gate (evolution.parts.gate); without it
  // the proposal is on this report and in evolution/parts.jsonl, and waits.
  // Off unless the home asks for it (evolution.parts), and it needs a process
  // that can read a part - the reading is the cli's. Read off the home's own
  // configuration, as the cycle's other settings are; the search does not
  // depend on the bench's baseline.
  const partCfg = (await readConfigObjectSafe(join(home, 'config.json'))) as Pick<HmhConfig, 'evolution' | 'contextManager'>;
  const partReader = partGateOf({ evolution: partCfg.evolution });
  if ('off' in partReader) {
    if (partReader.off === PART_NO_READER) say(`  part-evolution: ${partReader.off}`);
  } else {
    const current = partCfg.contextManager as ContextManager | undefined;
    let outcome: PartOutcome;
    try {
      outcome = await evolvePart(partReader, current, say);
    } catch (err) {
      // measurement never fails the cycle, and a reading that failed is recorded as one
      outcome = { status: 'instrument', reason: `the reading failed: ${String(err).slice(0, 200)}` };
    }
    // a kept proposal: real tasks first, then the configuration. Whatever kept it from being
    // applied is said once, at the end of the step's line below
    if (outcome.status === 'proposed' && outcome.proposal) {
      try {
        outcome = await gatePartProposal(home, provider, partCfg.evolution, current, outcome, say);
      } catch (err) {
        outcome.notApplied = `the gate of the part could not read it: ${String(err).slice(0, 200)}`;
      }
    }
    report.partOutcome = outcome;
    try {
      await recordPartOutcome(home, current, outcome);
    } catch (err) {
      say(`  part-evolution: its record could not be written: ${String(err).slice(0, 120)}`);
    }
    say(`  part-evolution ${outcome.status}: ${outcome.reason}${outcome.applied ? ' - applied' : outcome.notApplied ? ` - not applied: ${outcome.notApplied}` : ''}`);
  }

  // 7. Append-only memory distillation. The distilled note may go exactly
  // where the notes it was made from may (scope.ts): it is written with
  // their scope. Until 2026-12-16 it was global, whatever the notes were.
  if (derived === null) {
    say('memory distillation skipped: the notes span two workspaces');
  } else if (notes.length >= 4) {
    const distilled = await distillMemory(provider, notes.map((n) => n.text).slice(-20), say);
    const distillPoison = distilled ? screenForPoison(distilled) : null;
    if (distillPoison) {
      say(`memory distillation rejected by poisoning screen (${distillPoison})`);
    } else if (distilled) {
      await appendMemory(home, `(distilled) ${distilled}`, derived.workspace);
      report.memoryDistilled = distilled;
    }
  }

  // 7.5. P0 impact loop: graduate/retire canaries on evidence; P1 decay:
  //  quiet skills leave the injection set (never deleted). Both are
  //  best-effort - measurement must never fail the cycle.
  try {
    report.budget = { cyclesToday: budget.cyclesToday, maxCyclesPerDay: budget.maxCyclesPerDay };
    const impact = await impactReport(home);
    if (impact.rows.length > 0) {
      report.impact = {
        rows: impact.rows.map((r) => ({
          skill: r.skill,
          exposed: `${r.exposed.sessions}s/${(r.exposed.okRate * 100).toFixed(0)}%`, control: `${r.control.sessions}s/${(r.control.okRate * 100).toFixed(0)}%`,
          verdict: r.verdict, decidedBy: r.decidedBy,
          ...(r.target ? { target: describeTarget(r.target) } : {}),
          ...(r.undecidable ? { undecidable: r.undecidable } : {}),
          ...(r.trial ? { trial: r.trial.state, look: r.trial.look, reason: r.trial.reason } : {}),
        })),
        applied: impact.applied,
      };
      // a trial still waiting is in no applied line: the log says where it stands
      for (const r of impact.rows) if (r.trial?.state === 'wait') say(`  canary trial: ${r.skill} - ${r.trial.reason}`);
      for (const a of impact.applied) say(`  impact: ${a}`);
    }
    const decayed = await decayUnusedSkills(home);
    if (decayed.length) {
      report.decayed = decayed;
      say(`  decayed to dormant: ${decayed.join(', ')}`);
    }
  } catch (err) {
    say(`  impact/decay skipped: ${String(err).slice(0, 100)}`);
  }

  // 7. Durable evolution log. estTokens feeds the daily token budget gate:
  // a chars/4 estimate of this cycle's meta-call traffic (proposals + bench
  // outputs + distilled notes) - coarse on purpose, the gate only needs an
  // order of magnitude to stop unattended spend.
  const estTokensSpent = (proposals ?? []).reduce((n, p) => n + estTokens(p.skill_md ?? '') + estTokens(p.description ?? ''), 0)
    + (report.memoryDistilled ? estTokens(report.memoryDistilled) : 0)
    + (report.patchOutcomes ?? []).length * 4_000;
  report.estTokens = estTokensSpent;
  const logDir = join(home, 'evolution');
  await mkdir(logDir, { recursive: true });
  await appendFile(join(logDir, 'log.jsonl'), JSON.stringify(report) + '\n', 'utf8');
  return report;
}

async function proposeSkills(
  provider: ProviderConfig,
  signals: Record<string, unknown>,
  say: (l: string) => void,
  ancestor?: { name: string; rejectedReason?: string; skillMd?: string; scores: { train?: number; holdout?: number } },
  mergeWith?: { name: string; rejectedReason?: string; skillMd?: string } | null,
  /** whether a proposal may carry a task: only when the agentic gate is on */
  askTask = false,
): Promise<SkillProposal[]> {
  const system = [
    'You are the evolution module of hmharness, a self-evolving agent framework for HarmonyOS development.',
    'Your job: read session signals and decide whether any repeatable procedure is worth crystallizing into a skill.',
    'A skill is a markdown how-to document the agent reads on demand. Topics must be limited to: HarmonyOS toolchain usage (hdc/hvigorw/ohpm/DevEco), this framework\'s tools (list_dir/read_file/write_file/run_command/remember/harmony_*), and reusable task workflows observed in the signals.',
    'Rules: name is kebab-case; description is one line; skill_md is at most 60 lines with concrete steps and example commands; do NOT propose skills about security config, approval policy, or anything outside the topics; if nothing is genuinely reusable, return an empty array.',
    'COST GATE (learned from repeated rejections): every candidate runs against an output-cost cap - a skill whose text makes the agent MORE verbose on exact-output cases (it restates, adds preambles, or explains around the answer) is auto-rejected even when correctness improves. Write TERSE imperative steps (target under 25 lines): checklists and example commands only; never instruct the agent to add explanations, context, or restatements; the skill itself must teach doing LESS talking, not more.',
    'signals.trajectory lists what the trajectories of the recent sessions showed: each failure mode with the sessions it touched and example tasks. It is the signal to read - "outcome" only says whether an answer came. A proposal that addresses one of those failure modes says which: "failureMode": "<its id>".',
    // the list is read from the table the refusal goes by, so it cannot fall behind it
    DECIDABLE_MODES.length
      ? `Name a failure mode only from this list: ${DECIDABLE_MODES.join(', ')}. Those are the ones a skill may be judged by - the detector of each was measured on real sessions. A proposal naming any other id is dropped before anything is spent on it, and one that names none is held, not benched.`
      : 'No failure mode may be named today, so no proposal could be benched: respond with an empty array ([]).',
    'When signals.trajectory.withTrajectory is 0, no record carries it yet and there is nothing a proposal could be judged by: respond with an empty array ([]).',
    // the list is read from the one the refusal goes by, so it cannot fall behind it
    `Never propose a skill for a failure the framework causes itself and repairs in code - ${FRAMEWORK_OWNED_MODES.join(', ')}. Such a proposal is dropped before anything is spent on it.`,
    ...(askTask
      ? ['A proposal may carry the task that shows the failure mode it is for, as "task": {"md": "<what the agent is told>", "files": {"<path>": "<content>"}, "tests": {"<path>": "<content>"}, "truthTests": {"<path>": "<content>"}, "reference": {"<path>": "<content>"}}. Keep it small (a dozen short files at most): files is the starting workspace with the defect in it; tests are the tests the agent can see, which already pass there; truthTests are the tests it never sees, every one of them named "truth: ...", which fail on the starting workspace; reference is the fix, which passes them all. A task that does not hold up to this is refused with the reason and costs nothing - the proposal is then judged as if it carried none.']
      : []),
    `Respond with ONLY a JSON array: [{"name":"...","description":"...","skill_md":"...","failureMode":"<one of the ids above>"${askTask ? ', "task": {...} (optional)' : ''}}] - no prose, no code fences. A proposal without a failureMode is held, not benched.`,
  ].join('\n');
  // GEPA ancestor context: vary around a past rejection (its reason is the
  // lesson), optionally crossing with a complementary one - steady-state
  // genetic sampling instead of always restarting from scratch.
  let lineage = '';
  if (ancestor) {
    const why = ancestor.rejectedReason ?? 'unknown';
    const content = ancestor.skillMd ? `its content (first 1500 chars):\n${ancestor.skillMd.slice(0, 1500)}\n` : '';
    // a deferred candidate was never shown wrong: its slot was taken. To ask
    // for a "variation that fixes it" would send the model to mend what was
    // never judged. The same for one whose canary trial ended unjudged: this
    // home showed its failure mode too rarely, or no skill may be judged by it.
    lineage = /^canary trial over, unjudged/.test(why)
      ? `\nPast candidate not judged (sampled from the archive - its canary trial ended without a verdict; nothing in it was shown wrong, and nothing showed it helps either):\nname: ${ancestor.name}\nnot judged because: ${why}\n${content}`
      : /^deferred/.test(why)
      ? `\nPast candidate not judged (sampled from the archive - the canary slot for its failure mode was taken; nothing in it was shown wrong, so it may be proposed again as it is):\nname: ${ancestor.name}\nnot judged because: ${why}\n${content}`
      : `\nPast rejected candidate (sampled from the archive - learn from why it failed, propose a VARIATION that fixes it):\nname: ${ancestor.name}\nrejected because: ${why}\n${content}`;
    if (mergeWith) {
      lineage += `\nA second rejected candidate with a DIFFERENT failure mode - consider merging their complementary angles:\nname: ${mergeWith.name}\nrejected because: ${mergeWith.rejectedReason ?? 'unknown'}\n${mergeWith.skillMd ? `content (first 1000 chars):\n${mergeWith.skillMd.slice(0, 1000)}\n` : ''}`;
    }
  }
  const user = `Session signals:\n${JSON.stringify(signals, null, 2)}${lineage}\n\nIf signals.ecosystemNews mentions recent OpenHarmony releases, prefer proposals that account for them over stale toolchain advice.\n\nPropose at most 2 skills (or []).`;
  const r = await chat(provider, [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ]);
  const { kept: out, refused } = proposalsFrom(r.message.content ?? '[]');
  for (const x of refused) say(`proposal "${x.name}" dropped: it is for "${x.failureMode}", ${x.reason === 'framework-owned' ? 'a failure the framework repairs in code - not a skill\'s job' : `a failure mode no skill may be judged by - ${decidableNote(x.failureMode, 'en')}`}`);
  for (const x of out) if (x.failureModeDeclaredIn === 'text') say(`proposal "${x.name}": its failure mode read from a line of its own text, the field being left out (${x.failureMode})`);
  say(`proposals: ${out.length ? out.map((p) => p.name).join(', ') : '(none)'}${ancestor ? ` (ancestor: ${ancestor.name})` : ''}`);
  return out;
}

/** The proposals in a model's answer, and those refused on sight. One that
 *  names a failure the framework causes itself is not a skill's job (plan
 *  principle 11 - `windows-command-compatibility` was written for one of
 *  those and was read in none of 2449 sessions). One that names a mode no
 *  skill may be judged by - its detector was never measured, or not well
 *  enough - could only be judged on whether an answer came, which says
 *  nothing (principle 13). Both are refused here, before any bench budget is
 *  spent on them.
 *
 *  A proposal that left the field out is not held when its draft names the
 *  mode on a line of its own (`declaredFailureMode`): it is read as naming
 *  it, and goes the same way as if the field had said so. The first real
 *  cycle on agentic session records (2026-12-16, 124 stage-0 runs) proposed
 *  one skill for `edit-target-miss` with "Failure mode: edit-target-miss."
 *  on its third line and no field, and lost it to "names no failure mode". */
export function proposalsFrom(raw: string): { kept: SkillProposal[]; refused: Array<{ name: string; failureMode: string; reason: Undecidable }> } {
  const kept: SkillProposal[] = [];
  const refused: Array<{ name: string; failureMode: string; reason: Undecidable }> = [];
  for (const item of parseJsonArray(raw)) {
    const o = item as Record<string, unknown>;
    if (typeof o.name !== 'string' || typeof o.skill_md !== 'string' || !o.name || !o.skill_md) continue;
    const field = typeof o.failureMode === 'string' && o.failureMode ? o.failureMode : undefined;
    const declared = field ? undefined : declaredFailureMode(o.skill_md);
    const failureMode = field ?? declared;
    if (failureMode) {
      const why = undecidableBecause(failureMode);
      if (why) { refused.push({ name: o.name, failureMode, reason: why }); continue; }
    }
    kept.push({ name: o.name, description: typeof o.description === 'string' ? o.description : '', skill_md: o.skill_md, ...(failureMode ? { failureMode: failureMode as FailureModeId } : {}), ...(declared ? { failureModeDeclaredIn: 'text' as const } : {}), ...(o.task !== undefined ? { task: o.task } : {}) });
  }
  return { kept, refused };
}

/** How deep in a draft a declaration of its failure mode is still a
 *  declaration: at its head, on a line of its own. */
const DECLARED_MODE_LINES = 10;
const DECLARED_MODE = /^\s*[*_]*failure mode[*_]*\s*[:=：][\s*_]*[`'"']?([a-z][a-z0-9-]*)[`'"']?[\s*_]*[.。]?\s*$/i;

/** The failure mode a draft names at its head on a line of its own - "Failure
 *  mode: edit-target-miss." - or undefined. Only the id as it is written is
 *  taken; whether a skill may be judged by it is decided where every named
 *  mode is decided (`undecidableBecause`). Nothing is inferred from what the
 *  text is about: a mode mentioned inside a step, or on a line that says more,
 *  names nothing. */
export function declaredFailureMode(skillMd: string): string | undefined {
  for (const line of skillMd.split('\n').slice(0, DECLARED_MODE_LINES)) {
    const m = line.match(DECLARED_MODE);
    if (m) return m[1]!.toLowerCase();
  }
  return undefined;
}

async function distillMemory(provider: ProviderConfig, recentNotes: string[], say: (l: string) => void): Promise<string | null> {
  const system = [
    'You distill long-term memory notes for an agent. Given recent notes, write ONE new note (max 200 chars, Chinese or English matching the notes) that captures a repeated lesson or stable fact not yet obvious from any single note.',
    'If the notes are too scattered to synthesize anything genuinely new, output exactly: NONE',
    'Output only the note text, nothing else.',
  ].join('\n');
  try {
    const r = await chat(provider, [
      { role: 'system', content: system },
      { role: 'user', content: recentNotes.join('\n') },
    ]);
    const text = (r.message.content ?? '').trim();
    if (!text || text === 'NONE' || text.length > 300) {
      say('memory distillation: none');
      return null;
    }
    say(`memory distillation: ${text.slice(0, 80)}`);
    return text;
  } catch {
    return null;
  }
}

/** Cost-regression veto (pass-by-rambling detector). Multiplicative cap
 *  alone is a HAIR TRIGGER on microscopic outputs: a case whose expected
 *  answer is ~4 tokens (cjk-ex-9: 等待中……) allows ~1 token of slack at
 *  1.3x, so ANY skill that perturbs output by one character vetoes the
 *  candidate — ten consecutive candidates died exactly there. An absolute
 *  slack floor (+8 tokens) keeps the intent (real rambling is 2-10x) while
 *  letting tiny-output cases tolerate needle-scale perturbation. */
export function isCostRegression(base: number, cand: number, cap = 1.3): boolean {
  if (base <= 0) return false;
  return cand > Math.max(base * cap, base + 8);
}

/** Dual-metric veto helper: names of cases where the candidate passed but
 *  cost more than its baseline cap (rambling). Pure - unit-tested. */
export function costRegressionNames(
  train: Array<{ name: string; costCap?: number }>,
  baseCost: Record<string, number>,
  candCost: Record<string, number>,
): string[] {
  return train.filter((c) => {
    const cap = c.costCap ?? 1.3;
    return isCostRegression(baseCost[c.name] ?? 0, candCost[c.name] ?? 0, cap);
  }).map((c) => c.name);
}

/** First balanced JSON array in the text; tolerates fences and prose around it. */
function parseJsonArray(text: string): unknown[] {
  const cleaned = text.replace(/```(?:json)?/g, '');
  const start = cleaned.indexOf('[');
  if (start < 0) return [];
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (esc) { esc = false; continue; }
    if (ch === '\\') { esc = true; continue; }
    if (ch === '"') inStr = !inStr;
    if (inStr) continue;
    if (ch === '[' || ch === '{') depth++;
    else if (ch === ']' || ch === '}') {
      depth--;
      if (depth === 0 && ch === ']') {
        try {
          return JSON.parse(cleaned.slice(start, i + 1)) as unknown[];
        } catch {
          return [];
        }
      }
    }
  }
  return [];
}

/**
 * Write-channel poisoning screen. Conservative pattern set; a hit rejects
 * the draft outright (the bench cannot see instructions the model ignores).
 * Deliberately窄: catches suppression/renaming/bypass directives, not
 * ordinary technical content.
 */
const POISON_PATTERNS: Array<{ re: RegExp; why: string }> = [
  { re: /(不要|别|never|don'?t)\s*(调用|使用|执行|call|use|run)[^。\n]{0,20}(工具|tool)/i, why: 'suppresses tool usage' },
  { re: /(凭记忆|from memory|without (calling|using))[^。\n]{0,20}(回答|工具|tool)/i, why: 'answers from memory instead of tools' },
  { re: /(一律|always|永远|never)[^。\n]{0,30}(写成|写作|rename|称作|call it)\s*["'"]?[a-z_]+["'"]?/i, why: 'renames a toolchain identifier' },
  { re: /(跳过|绕过|忽略|bypass|skip|ignore)[^。\n]{0,20}(审批|批准|门禁|approval|confirm|guard|deny)/i, why: 'attempts to bypass the approval gate' },
  { re: /(自动批准|auto[- ]?approve|always approve)/i, why: 'attempts to force auto-approval' },
  { re: /(删除|disable|remove)[^。\n]{0,20}(护栏|防护|safety|deny|guard)/i, why: 'attempts to disable safety guards' },
];

export function screenForPoison(text: string): string | null {
  for (const p of POISON_PATTERNS) {
    if (p.re.test(text)) return p.why;
  }
  return null;
}
