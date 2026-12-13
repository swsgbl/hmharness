/**
 * @hmharness/evolution - trial
 * A canary's trial: the decision that takes a skill out of the canary slot,
 * with its error rate written down before the first canary was judged by it
 * (stage 3.2 of the self-evolution plan, 2026-12-14, third part).
 *
 * A skill reaches canary after it passes the bench, named for a failure mode.
 * Whether it helps is read from the sessions it was injected into: how often
 * that mode occurs there, against the other sessions, among the records that
 * say what their trajectory showed. The old rule read that comparison as "ten
 * points apart, eight records on a side" at every look, and looked every
 * cycle: no error rate, and the more looks the more mistakes. A skill that
 * showed nothing was "kept" - and kept for good: in one real home 13 of 16
 * canaries had sat for about ninety days, none with a verdict. With one
 * canary a failure mode, a skill that never leaves blocks the mode.
 *
 * Written down here, before any canary was judged by it:
 * - TRIAL_LOOKS: the trial is looked at when the skill's exposed records with
 *   a trajectory reach 30, 60, 90, 120 and 150. Five looks at the most, and
 *   the fifth ends the trial whatever it says.
 * - A look is taken once. The impact loop runs every few sessions, so
 *   between two looks it would otherwise read the same test many times at
 *   the same level. Every look taken is kept beside the skill (trial.json),
 *   and a run of the loop between looks decides nothing. A look that ends
 *   the trial ends it for good.
 * - At a look, two exact one-sided tests on the 2x2 table (exposed or
 *   control, mode occurred or not): is the mode rarer with the skill, is it
 *   more frequent. The level of each at each look is written in
 *   TRIAL_BENEFIT_ALPHA and TRIAL_HARM_ALPHA; their sums, 2.5% each, bound
 *   the probability of a wrong promotion and of a wrong retirement over the
 *   whole trial, however the looks are correlated. Measured by simulation
 *   with the loop looking after every record (canary-trial-sim.mjs, 20,000
 *   trials a cell): with a skill that changes nothing, a wrong promotion in
 *   1.1%-1.3% of the trials, a wrong retirement in 1.0%-1.1%. The same tests
 *   with nothing kept of the looks were wrong about twice as often (1.6%-2.3%
 *   and 2.1%-2.2%, 5,000 trials), and how often would then depend on how
 *   often the loop runs. The rule this replaces - ten points apart, read
 *   after every record - promoted such a skill in 43%-49% of the trials and
 *   retired it in 41%-47%. The benefit side spends most of its level on the
 *   last looks, where there is the most to see; harm is stopped as early as
 *   it shows.
 * - When the fifth look passes with neither line crossed, the trial is over:
 *   no effect was shown within it, and the skill leaves the slot for the next
 *   candidate. That end bounds harm too: a harmful skill the tests miss is in
 *   20% of the sessions for at most 150 exposed records, not for good.
 * - TRIAL_LONG_STOP_DAYS: this many days without a new look (from the day it
 *   was seated, or from its last look), and this home shows the mode too
 *   rarely to judge the skill. The trial is over all the same, unjudged: a
 *   stop that decides nothing cannot add a wrong verdict.
 * - What the trial cannot do: see a small effect. Measured, with the mode in
 *   30 of 100 sessions without the skill: one that takes it down by 20
 *   points is promoted in every trial, by 15 points in 94 of 100, by 10
 *   points in 57 of 100, by 5 points in 13 of 100; one that makes the mode 10
 *   points more frequent is retired in 42 of 100. A skill with a small true
 *   effect mostly ends its trial as "no effect shown" and gives up the slot;
 *   a variation of it may try again.
 */

import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Undecidable } from './session-audit.ts';

/** Exposed records with a trajectory at which the trial is looked at. */
export const TRIAL_LOOKS: readonly number[] = [30, 60, 90, 120, 150];
/** A look also needs this many control records with a trajectory. */
export const TRIAL_CONTROL_MIN = 30;
/** One-sided level of the benefit test at each look: 0.025 in total. */
export const TRIAL_BENEFIT_ALPHA: readonly number[] = [0.002, 0.003, 0.004, 0.006, 0.010];
/** One-sided level of the harm test at each look: 0.025 in total. */
export const TRIAL_HARM_ALPHA: readonly number[] = [0.005, 0.005, 0.005, 0.005, 0.005];
/** Days without a new look after which this home shows the mode too rarely to judge the skill. */
export const TRIAL_LONG_STOP_DAYS = 90;

const TRIAL_FILE = 'trial.json';

/** One side of the comparison: how many records say what their session showed, and in how many of them the mode occurred. */
export interface TrialSide {
  sessions: number;
  withMode: number;
}

export type TrialState = 'wait' | 'promote' | 'retire' | 'keep' | 'unjudged';

export interface TrialVerdict {
  /** `wait`: the trial goes on. `promote`, `retire`: a line was crossed.
   *  `keep`: the trial is over, no effect shown. `unjudged`: over, and
   *  nothing here could have judged it. */
  state: TrialState;
  /** how many looks were taken before this one; the look's own number when one is taken */
  look: number;
  /** one-sided: the mode is this much rarer with the skill or rarer still, if it changed nothing; 1 between looks */
  benefit: number;
  /** one-sided: the mode is this much more frequent with the skill or more; 1 between looks */
  harm: number;
  reason: string;
}

/** A look, as it was taken. Kept beside the skill so that it is not taken again. */
export interface TrialLook extends TrialVerdict {
  at: string;
  exposed: TrialSide;
  control: TrialSide;
}

/** The two one-sided tails of the exact test for a 2x2 table: `exposed`
 *  records of which `hitExposed` showed the mode, `control` records of which
 *  `hitControl`. `benefit` is the probability, if the skill changed nothing,
 *  of the exposed side showing the mode this seldom or more seldom; `harm`,
 *  this often or more often. */
export function hyperTails(hitExposed: number, exposed: number, hitControl: number, control: number): { benefit: number; harm: number } {
  const total = exposed + control;
  const hits = hitExposed + hitControl;
  const logDenominator = logChoose(total, exposed);
  let benefit = 0, harm = 0;
  for (let k = Math.max(0, hits - control); k <= Math.min(hits, exposed); k++) {
    const pmf = Math.exp(logChoose(hits, k) + logChoose(total - hits, exposed - k) - logDenominator);
    if (k <= hitExposed) benefit += pmf;
    if (k >= hitExposed) harm += pmf;
  }
  return { benefit: Math.min(1, benefit), harm: Math.min(1, harm) };
}

/** ln(n!), summed once and kept: ln 1 + ln 2 + ... up to the largest n asked for so far. */
const logFactorial: number[] = [0];
function logFact(n: number): number {
  while (logFactorial.length <= n) logFactorial.push(logFactorial[logFactorial.length - 1]! + Math.log(logFactorial.length));
  return logFactorial[n]!;
}

/** ln of a binomial coefficient. */
function logChoose(n: number, k: number): number {
  return logFact(n) - logFact(k) - logFact(n - k);
}

const share = (side: TrialSide): string => `${side.withMode}/${side.sessions} (${side.sessions ? ((side.withMode / side.sessions) * 100).toFixed(0) : 0}%)`;
const p3 = (p: number): string => (p < 0.001 ? '<0.001' : p.toFixed(3));
/** Whole days from `at` to `now`; null when `at` is null or no moment. */
export const daysAgo = (at: number | null, now: number = Date.now()): number | null => (at === null || !Number.isFinite(at) ? null : Math.floor((now - at) / 86400_000));

/** The looks taken in the trial that belongs to one seating of the skill. A
 *  file that is not there, does not parse, or belongs to another seating is
 *  no look: the trial then starts over, which is the careful reading. */
export async function readTrial(file: string, seatedAt: number | null): Promise<TrialLook[]> {
  try {
    const v = JSON.parse(await readFile(join(file, '..', TRIAL_FILE), 'utf8')) as { since?: unknown; looks?: unknown };
    if (v.since !== seatedAt || !Array.isArray(v.looks)) return [];
    return v.looks as TrialLook[];
  } catch {
    return [];
  }
}

export async function writeTrial(file: string, seatedAt: number | null, looks: readonly TrialLook[]): Promise<void> {
  await writeFile(join(file, '..', TRIAL_FILE), JSON.stringify({ since: seatedAt, looks }) + '\n', 'utf8');
}

/**
 * What the trial says at one run of the impact loop. A look is taken when the
 * records reach its count and it was not taken before; it is returned in
 * `taken` for the caller to keep. `seatedDaysAgo` is null when the day the
 * skill was seated is not known. Between looks nothing is decided. `now` is
 * the moment of this run: written into a look that is taken, and the moment
 * the days since the last look are counted to.
 */
export function assessTrial(input: {
  failureMode: string;
  exposed: TrialSide;
  control: TrialSide;
  /** the looks taken so far, oldest first */
  looks: readonly TrialLook[];
  seatedDaysAgo: number | null;
  /** the moment of this run, in milliseconds; now when left out */
  now?: number;
  undecidable?: Undecidable | null;
}): { verdict: TrialVerdict; taken?: TrialLook } {
  const { exposed, control, looks } = input;
  const now = input.now ?? Date.now();
  const mode = `"${input.failureMode}"`;
  const taken = looks.length;
  const last = looks.at(-1);
  if (input.undecidable) {
    return { verdict: { state: 'unjudged', look: taken, benefit: 1, harm: 1, reason: `no skill may be judged by ${mode} today, so no number of sessions would settle it` } };
  }
  // a look that ended the trial ended it for good: a skill still in its slot
  // (pinned, or one that could not be moved) is told so again, not re-read
  if (last && (taken >= TRIAL_LOOKS.length || last.state !== 'wait')) return { verdict: last };
  const atLook = exposed.sessions >= TRIAL_LOOKS[taken]! && control.sessions >= TRIAL_CONTROL_MIN;
  if (!atLook) {
    // days since the last look, or since the day it was seated
    const idle = last ? daysAgo(Date.parse(last.at), now) : input.seatedDaysAgo;
    if (idle !== null && idle >= TRIAL_LONG_STOP_DAYS) {
      return {
        verdict: {
          state: 'unjudged', look: taken, benefit: 1, harm: 1,
          reason: `only ${exposed.sessions} of ${TRIAL_LOOKS[taken]} exposed records with a trajectory in ${idle} days${last ? ` since look ${taken}` : ''}: this home shows ${mode} too rarely to judge the skill`,
        },
      };
    }
    const soFar = `${mode} exposed ${share(exposed)}, control ${share(control)}`;
    return {
      verdict: {
        state: 'wait', look: taken, benefit: 1, harm: 1,
        reason: `waits for look ${taken + 1} of ${TRIAL_LOOKS.length}: ${exposed.sessions} of ${TRIAL_LOOKS[taken]} exposed records with a trajectory${control.sessions < TRIAL_CONTROL_MIN ? `, control ${control.sessions} of ${TRIAL_CONTROL_MIN}` : ''} (${soFar})`,
      },
    };
  }
  const tails = hyperTails(exposed.withMode, exposed.sessions, control.withMode, control.sessions);
  const at = `at look ${taken + 1} of ${TRIAL_LOOKS.length}: ${mode} exposed ${share(exposed)}, control ${share(control)}`;
  let state: TrialState;
  let reason: string;
  if (tails.harm <= TRIAL_HARM_ALPHA[taken]!) {
    state = 'retire';
    reason = `the failure mode is more frequent with it, one-sided p = ${p3(tails.harm)} ${at}`;
  } else if (tails.benefit <= TRIAL_BENEFIT_ALPHA[taken]!) {
    state = 'promote';
    reason = `the failure mode is rarer with it, one-sided p = ${p3(tails.benefit)} ${at}`;
  } else if (taken === TRIAL_LOOKS.length - 1) {
    state = 'keep';
    reason = `no effect on the failure mode was shown within the trial (one-sided p = ${p3(tails.benefit)} for benefit, ${p3(tails.harm)} for harm) ${at}`;
  } else {
    state = 'wait';
    reason = `nothing crossed at look ${taken + 1} of ${TRIAL_LOOKS.length} (one-sided p = ${p3(tails.benefit)} for benefit, ${p3(tails.harm)} for harm) ${at}`;
  }
  const verdict: TrialVerdict = { state, look: taken + 1, ...tails, reason };
  return { verdict, taken: { ...verdict, at: new Date(now).toISOString(), exposed, control } };
}
