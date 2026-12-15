/**
 * The alternate solution of the task finetune-gate-decisions: the same contract as the
 * task text states it, written another way - the ledger read from its end by one helper,
 * the age of a row asked once in its own function, and the pairs file read in chunks
 * with a line splitter of its own instead of readline.
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';

export type LedgerRow = { status?: string; time?: string; [k: string]: unknown };
export type GateDecision = { ok: true } | { ok: false; reason: string };
export interface DpoRow { prompt: string; chosen: string; rejected: string; split?: string; source?: string }

/** Ledger statuses that mean "tried, nothing was trained". */
export const FAILED_STATUSES: readonly string[] = ['staged', 'upload-failed'];

const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 24 * MS_PER_HOUR;
const DEFAULT_RETRY_HOURS = 24;

const failedAttempt = (row: LedgerRow): boolean => FAILED_STATUSES.includes(String(row.status));

export function gateNow(): number {
  const asked = Date.parse(process.env.HMH_FINETUNE_NOW ?? '');
  return Number.isNaN(asked) ? Date.now() : asked;
}

/** How long ago a ledger row was written; null when its time is no moment or lies in the future. */
function ageOf(row: LedgerRow, now: number): number | null {
  const age = now - Date.parse(String(row.time));
  return Number.isFinite(age) && age >= 0 ? age : null;
}

/** The last row of the ledger, reading from its end, that `is` holds for. */
function lastOf(rows: LedgerRow[], is: (row: LedgerRow) => boolean): LedgerRow | undefined {
  for (let i = rows.length - 1; i >= 0; i--) if (is(rows[i]!)) return rows[i];
  return undefined;
}

export function decideFineTuneGate(
  rows: LedgerRow[],
  opts: { submit: boolean; auto: boolean | undefined; cooldownDays: number; now: number; retryHours?: number },
): GateDecision {
  if (opts.submit === false) return { ok: true };
  if (opts.auto === false) return { ok: false, reason: '自动微调已关闭（config finetune.auto=false）——本次跳过' };

  // a real submission cools down; a failed attempt is not a submission, it only waits
  const submission = lastOf(rows, (row) => !failedAttempt(row));
  if (submission) {
    const age = ageOf(submission, opts.now);
    if (age !== null && age < opts.cooldownDays * MS_PER_DAY) {
      return { ok: false, reason: `冷却中（上次提交 ${opts.cooldownDays} 天内）——本次跳过` };
    }
  }
  const failure = lastOf(rows, failedAttempt);
  if (failure) {
    const hours = opts.retryHours ?? DEFAULT_RETRY_HOURS;
    const age = ageOf(failure, opts.now);
    if (age !== null && age < hours * MS_PER_HOUR) {
      return { ok: false, reason: `上次尝试失败不满 ${hours} 小时（${String(failure.status)}）——稍后再试` };
    }
  }
  return { ok: true };
}

export function reusableUploads(rows: LedgerRow[], digest: string): { trainFile?: string; evalFile?: string | null } {
  const upload = lastOf(rows, (row) => row.pairsDigest === digest && failedAttempt(row) && typeof row.trainFile === 'string');
  if (!upload) return {};
  return { trainFile: upload.trainFile as string, evalFile: typeof upload.evalFile === 'string' ? upload.evalFile : null };
}

export function pairsDigest(trainJsonl: string, evalJsonl: string): string {
  return createHash('sha256').update(trainJsonl).update('\u0000').update(evalJsonl).digest('hex');
}

/** The lines of a file, read in chunks: a line ends at a line feed, and a return before it belongs to the end. */
async function* linesOf(file: string): AsyncGenerator<string> {
  const stream = createReadStream(file, { encoding: 'utf8' });
  let rest = '';
  for await (const chunk of stream) {
    rest += chunk;
    let cut = rest.indexOf('\n');
    while (cut !== -1) {
      yield rest.slice(0, cut).replace(/\r$/, '');
      rest = rest.slice(cut + 1);
      cut = rest.indexOf('\n');
    }
  }
  if (rest.length > 0) yield rest.replace(/\r$/, '');
}

export async function readDpoPairsHead(
  file: string,
  quota: { train: number; eval: number },
): Promise<{ train: DpoRow[]; eval: DpoRow[]; trainTotal: number; evalTotal: number; bad: number }> {
  const train: DpoRow[] = [];
  const evalRows: DpoRow[] = [];
  let trainTotal = 0;
  let evalTotal = 0;
  let bad = 0;
  for await (const line of linesOf(file)) {
    if (line.trim() === '') continue;
    let row: DpoRow;
    try {
      row = JSON.parse(line) as DpoRow;
    } catch {
      bad++;
      continue;
    }
    if (row.split === 'eval') {
      evalTotal++;
      if (evalRows.length < quota.eval) evalRows.push(row);
    } else {
      trainTotal++;
      if (train.length < quota.train) train.push(row);
    }
  }
  return { train, eval: evalRows, trainTotal, evalTotal, bad };
}

export function isFineTuneRetired(backend: { retired?: { since: string } }, now: Date = new Date()): boolean {
  if (!backend.retired) return false;
  return now.getTime() >= Date.parse(`${backend.retired.since}T00:00:00Z`);
}

export function fineTuneRetirementNotice(backend: { label: string; retired?: { since: string; source: string; quote: string } }, now: Date = new Date()): string | null {
  if (!isFineTuneRetired(backend, now) || !backend.retired) return null;
  return [
    `${backend.label}的微调服务已下线（${backend.retired.since} 起），自动微调在这个供应商上不再可用。`,
    `供应商公告（${backend.retired.source}）：${backend.retired.quote}`,
    '本机的评审标签和偏好对（evolution/dpo-pairs.jsonl）原样保留：换用仍提供微调的供应商后可以接着用。',
  ].join(' ');
}
