/**
 * @hmharness/evolution - when a bench run is not a measurement
 *
 * The gate compares a candidate's bench run with the baseline's. When the
 * provider fails mid-run, a run says nothing about what was being measured.
 * An audit of the production log (2026-12-13) found that of the 105 gate runs
 * after 2026-11-25, 15 were interrupted that way: a baseline that passed 8.7%
 * of its cases (the regression rule cannot see a regression against that -
 * the promotion was rolled back by the holdout only afterwards), and
 * candidates written down as "bench regression" because their run broke, not
 * the skill.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export interface BenchRunHealth {
  /** share of the cases that passed */
  passRate: number;
  /** cases whose runner threw (provider failure, timeout) */
  threw: number;
  cases: number;
}

export const OUTAGE_DEFAULTS = { minThrew: 3, minHistory: 5, drop: 0.25 } as const;
type OutageOpts = { minThrew: number; minHistory: number; drop: number };

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/**
 * Why a run was interrupted, or null when it was not: at least `minThrew`
 * cases threw while it ran (every case, when the set is smaller than that).
 */
export function runInterrupted(run: BenchRunHealth, minThrew: number = OUTAGE_DEFAULTS.minThrew): string | null {
  if (run.cases <= 0) return null;
  return run.threw >= Math.min(minThrew, run.cases) ? `${run.threw} of ${run.cases} cases threw while it ran` : null;
}

/**
 * Why a BASELINE run cannot be used to judge candidates, or null when it can:
 * it was interrupted, or - once there are at least `minHistory` earlier
 * baselines to compare with - it collapsed, more than `drop` below their
 * median. Without that history a weak baseline is taken at face value (the
 * quality floor still applies to every candidate).
 */
export function baselineOutage(run: BenchRunHealth, history: readonly number[], opts: Partial<OutageOpts> = {}): string | null {
  const { minThrew, minHistory, drop }: OutageOpts = { ...OUTAGE_DEFAULTS, ...opts };
  const interrupted = runInterrupted(run, minThrew);
  if (interrupted) return interrupted;
  const earlier = history.filter((v) => Number.isFinite(v) && v >= 0 && v <= 1);
  if (earlier.length < minHistory) return null;
  const center = median(earlier) as number;
  return run.passRate < center - drop
    ? `baseline pass rate ${(run.passRate * 100).toFixed(0)}% is far below the ${earlier.length} earlier baselines (median ${(center * 100).toFixed(0)}%)`
    : null;
}

/** Pass rates of earlier cycles' baselines, oldest first, from the evolution log. */
export async function readBaselineHistory(home: string, limit = 20): Promise<number[]> {
  let text = '';
  try { text = await readFile(join(home, 'evolution', 'log.jsonl'), 'utf8'); } catch { return []; }
  const out: number[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let row: { baseline?: { passRate?: unknown }; outcomes?: Array<{ baseline?: { passRate?: unknown } }> };
    try { row = JSON.parse(line); } catch { continue; }
    // cycles since 2026-12-13 carry the baseline at the top; older rows only
    // have it on an outcome that recorded one
    const rate = row.baseline?.passRate ?? row.outcomes?.at(-1)?.baseline?.passRate;
    if (typeof rate === 'number' && Number.isFinite(rate)) out.push(rate);
  }
  return out.slice(-limit);
}
