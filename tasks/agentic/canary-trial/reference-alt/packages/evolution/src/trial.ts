/**
 * The alternate solution of the task canary-trial: the same contract as the task text
 * states it, written another way - the two tails summed as exact integers (every way of
 * placing the hits, divided once at the end), and the assessment read off its steps
 * with the verdict built in one place.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/** Exposed records with a trajectory at which the trial is looked at. */
export const TRIAL_LOOKS: readonly number[] = [30, 60, 90, 120, 150];
/** A look also needs this many control records with a trajectory. */
export const TRIAL_CONTROL_MIN = 30;
/** One-sided level of the benefit test at each look. */
export const TRIAL_BENEFIT_ALPHA: readonly number[] = [0.002, 0.003, 0.004, 0.006, 0.010];
/** One-sided level of the harm test at each look. */
export const TRIAL_HARM_ALPHA: readonly number[] = [0.005, 0.005, 0.005, 0.005, 0.005];
/** Days without a new look after which this home shows the mode too rarely to judge the skill. */
export const TRIAL_LONG_STOP_DAYS = 90;

const TRIAL_FILE = 'trial.json';
const DAY_MS = 86_400_000;

export interface TrialSide {
  sessions: number;
  withMode: number;
}

export type TrialState = 'wait' | 'promote' | 'retire' | 'keep' | 'unjudged';

export interface TrialVerdict {
  state: TrialState;
  look: number;
  benefit: number;
  harm: number;
  reason: string;
}

export interface TrialLook extends TrialVerdict {
  at: string;
  exposed: TrialSide;
  control: TrialSide;
}

/** C(n, k) for 0 <= k <= n, exact: each step multiplies and divides a whole number of times. */
function ways(n: number, k: number): bigint {
  let c = 1n;
  for (let i = 1; i <= k; i++) c = (c * BigInt(n - i + 1)) / BigInt(i);
  return c;
}
const cap = (p: number): number => Math.min(1, p);

export function hyperTails(hitExposed: number, exposed: number, hitControl: number, control: number): { benefit: number; harm: number } {
  const misses = exposed + control - hitExposed - hitControl;
  let benefit = 0n;
  let harm = 0n;
  for (let shown = 0; shown <= hitExposed + hitControl; shown++) {
    // the hits that would then sit on the control side, and the misses on each side: all have to fit
    if (shown > exposed || hitExposed + hitControl - shown > control || exposed - shown > misses) continue;
    const count = ways(hitExposed + hitControl, shown) * ways(misses, exposed - shown);
    if (shown <= hitExposed) benefit += count;
    if (shown >= hitExposed) harm += count;
  }
  const all = ways(exposed + control, exposed);
  return { benefit: cap(Number(benefit) / Number(all)), harm: cap(Number(harm) / Number(all)) };
}

/** Whole days from `at` to `now`; null when `at` is null or no moment. */
export const daysAgo = (at: number | null, now: number = Date.now()): number | null =>
  typeof at === 'number' && Number.isFinite(at) ? Math.floor((now - at) / DAY_MS) : null;

const quoted = (mode: string): string => `"${mode}"`;
const line = (side: TrialSide): string => `${side.withMode}/${side.sessions} (${side.sessions ? ((side.withMode / side.sessions) * 100).toFixed(0) : 0}%)`;
const p = (value: number): string => (value < 0.001 ? '<0.001' : value.toFixed(3));

export function assessTrial(input: {
  failureMode: string;
  exposed: TrialSide;
  control: TrialSide;
  /** the looks taken so far, oldest first */
  looks: readonly TrialLook[];
  seatedDaysAgo: number | null;
  /** the moment of this run, in milliseconds; now when left out */
  now?: number;
  undecidable?: unknown;
}): { verdict: TrialVerdict; taken?: TrialLook } {
  const { exposed, control, looks } = input;
  const now = input.now ?? Date.now();
  const mode = quoted(input.failureMode);
  const seen = looks.length;
  const last = looks[looks.length - 1];
  const settled = (state: TrialState, reason: string): TrialVerdict => ({ state, look: seen, benefit: 1, harm: 1, reason });

  // nothing could judge it today: not the records, not an earlier look
  if (input.undecidable) {
    return { verdict: settled('unjudged', `no skill may be judged by ${mode} today, so no number of sessions would settle it`) };
  }
  // over is over: the last look is the answer, whatever came after it
  if (last !== undefined && (seen >= TRIAL_LOOKS.length || last.state !== 'wait')) return { verdict: last };

  const due = exposed.sessions >= TRIAL_LOOKS[seen]! && control.sessions >= TRIAL_CONTROL_MIN;
  if (!due) {
    const idle = last !== undefined ? daysAgo(Date.parse(last.at), now) : input.seatedDaysAgo;
    if (idle !== null && idle >= TRIAL_LONG_STOP_DAYS) {
      return {
        verdict: settled(
          'unjudged',
          `only ${exposed.sessions} of ${TRIAL_LOOKS[seen] ?? TRIAL_LOOKS[TRIAL_LOOKS.length - 1]} exposed records with a trajectory in ${idle} days${last !== undefined ? ` since look ${seen}` : ''}: this home shows ${mode} too rarely to judge the skill`,
        ),
      };
    }
    return {
      verdict: settled(
        'wait',
        `waits for look ${seen + 1} of ${TRIAL_LOOKS.length}: ${exposed.sessions} of ${TRIAL_LOOKS[seen]} exposed records with a trajectory${control.sessions < TRIAL_CONTROL_MIN ? `, control ${control.sessions} of ${TRIAL_CONTROL_MIN}` : ''} (${mode} exposed ${line(exposed)}, control ${line(control)})`,
      ),
    };
  }

  const tails = hyperTails(exposed.withMode, exposed.sessions, control.withMode, control.sessions);
  const where = `look ${seen + 1} of ${TRIAL_LOOKS.length}: ${mode} exposed ${line(exposed)}, control ${line(control)}`;
  const lastLook = seen === TRIAL_LOOKS.length - 1;
  const both = `one-sided p = ${p(tails.benefit)} for benefit, p = ${p(tails.harm)} for harm`;
  const state: TrialState = tails.harm <= TRIAL_HARM_ALPHA[seen]! ? 'retire' : tails.benefit <= TRIAL_BENEFIT_ALPHA[seen]! ? 'promote' : lastLook ? 'keep' : 'wait';
  const said: Record<TrialState, string> = {
    retire: `the failure mode is more frequent with it, one-sided p = ${p(tails.harm)} at ${where}`,
    promote: `the failure mode is rarer with it, one-sided p = ${p(tails.benefit)} at ${where}`,
    keep: `no effect on the failure mode was shown within the trial (${both}) at ${where}`,
    wait: `nothing crossed at ${where} (${both})`,
    unjudged: '',
  };
  const verdict: TrialVerdict = { state, look: seen + 1, benefit: tails.benefit, harm: tails.harm, reason: said[state] };
  return { verdict, taken: { ...verdict, at: new Date(now).toISOString(), exposed, control } };
}

export async function writeTrial(file: string, seatedAt: number | null, looks: readonly TrialLook[]): Promise<void> {
  await writeFile(join(file, '..', TRIAL_FILE), `${JSON.stringify({ since: seatedAt, looks })}\n`, 'utf8');
}

export async function readTrial(file: string, seatedAt: number | null): Promise<TrialLook[]> {
  let kept: unknown;
  try {
    kept = JSON.parse(await readFile(join(file, '..', TRIAL_FILE), 'utf8'));
  } catch {
    return [];
  }
  if (kept === null || typeof kept !== 'object') return [];
  const { since, looks } = kept as { since?: unknown; looks?: unknown };
  return since === seatedAt && Array.isArray(looks) ? (looks as TrialLook[]) : [];
}
