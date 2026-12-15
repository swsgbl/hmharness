/**
 * The alternate solution of the task baseline-outage-stop: the same contract as the task
 * text states it, written another way - the thresholds read one by one, the median off
 * a sorted copy, the log read line by line.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

/** How one bench run went. */
export interface BenchRunHealth {
  /** share of the cases that passed */
  passRate: number;
  /** cases whose runner threw (provider failure, timeout) */
  threw: number;
  cases: number;
}

export const OUTAGE_DEFAULTS = { minThrew: 3, minHistory: 5, drop: 0.25 } as const;

/** The middle of the values, or the mean of the two middle ones; null for nothing. The array given is not touched. */
export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = values.slice().sort((x, y) => x - y);
  const half = sorted.length / 2;
  return sorted.length % 2 ? sorted[Math.floor(half)] : (sorted[half - 1] + sorted[half]) / 2;
}

/** Why a run was interrupted, or null when it was not: `minThrew` cases threw, or every case of a smaller set. */
export function runInterrupted(run: BenchRunHealth, minThrew: number = OUTAGE_DEFAULTS.minThrew): string | null {
  if (run.cases < 1) return null;
  const needed = run.cases < minThrew ? run.cases : minThrew;
  return run.threw < needed ? null : `interrupted: ${run.threw} of ${run.cases} cases threw`;
}

/**
 * Why a baseline run cannot be used to judge candidates, or null when it can: it was
 * interrupted, or it collapsed - more than `drop` below the median of at least `minHistory`
 * earlier baselines. With less history than that a weak baseline is taken at face value.
 */
export function baselineOutage(
  run: BenchRunHealth,
  history: readonly number[],
  opts: Partial<{ minThrew: number; minHistory: number; drop: number }> = {},
): string | null {
  const minThrew = opts.minThrew ?? OUTAGE_DEFAULTS.minThrew;
  const minHistory = opts.minHistory ?? OUTAGE_DEFAULTS.minHistory;
  const drop = opts.drop ?? OUTAGE_DEFAULTS.drop;
  const broken = runInterrupted(run, minThrew);
  if (broken) return broken;
  const rates = history.filter((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1);
  if (rates.length < minHistory) return null;
  const centre = median(rates);
  if (centre === null || run.passRate >= centre - drop) return null;
  return `baseline pass rate ${Math.round(run.passRate * 100)}% is far below the median of ${rates.length} earlier baselines (${Math.round(centre * 100)}%)`;
}

/** Pass rates of earlier cycles' baselines, oldest first, from the evolution log; the last `limit` of them. */
export async function readBaselineHistory(home: string, limit = 20): Promise<number[]> {
  let text: string;
  try {
    text = await readFile(join(home, 'evolution', 'log.jsonl'), 'utf8');
  } catch {
    return [];
  }
  const rates: number[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let row: unknown;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof row !== 'object' || row === null) continue;
    const atTop = (row as { baseline?: { passRate?: unknown } }).baseline?.passRate;
    const onLastOutcome = (row as { outcomes?: Array<{ baseline?: { passRate?: unknown } }> }).outcomes?.at(-1)?.baseline?.passRate;
    const rate = atTop ?? onLastOutcome;
    if (typeof rate === 'number' && Number.isFinite(rate)) rates.push(rate);
  }
  return rates.slice(-limit);
}
