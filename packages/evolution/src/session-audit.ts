/**
 * @hmharness/evolution - session audit
 * Failure modes of real sessions, counted from the transcripts themselves.
 * This is the product form of the read-only audit of 2026-12-13
 * (website/evidence/experiments/selfevo-audit-2026-12-13/): the same
 * detectors and the same known-answer checks, run by `hmh session audit`.
 *
 * Why it exists: the loop's own success signal is "the model produced a final
 * answer", which held for 95.9% of 2440 run records - every one of the 101
 * failures was a provider fault and none was a failed task. A signal that is
 * almost always true cannot show an improvement. What a transcript does show
 * is how the work went: commands refused before running, output read in the
 * wrong encoding, approvals nobody answered, an edit whose target was not
 * found, a change left without a check.
 *
 * Nothing here writes. The pure part (`analyseTrajectory`, `failureModes`)
 * takes the records of one session and returns counts; the rest lists and
 * reads the transcripts under a home. A report holds counts and, per session,
 * its failure modes - no task text, no command, no path. The one part that
 * quotes what was run or returned (`shapes`, asked for explicitly) is
 * redacted before it enters the report.
 */
import { readdir, readFile, stat } from 'node:fs/promises';
import { userInfo } from 'node:os';
import { join, sep } from 'node:path';
import { loadConfiguredSecrets, readFailureModes, redactSecrets, type Insight } from './insights.ts';

/** How a session ended, read from its final record. `done` = it ended with a
 *  final answer; the next four are the loop's own valves; `no-final` = the
 *  run never wrote a final record. */
export type SessionEnd = 'done' | 'interrupted' | 'idle' | 'turn-valve' | 'token-valve' | 'no-final';
export type SessionKind = 'brief' | 'other' | 'none';
export type FailureModeId =
  | 'unix-command-refused'
  | 'unix-command-misrefused'
  | 'garbled-output'
  | 'approval-timeout'
  | 'approval-declined-late'
  | 'edit-target-miss'
  | 'edit-path-missing'
  | 'unverified-edit'
  | 'claimed-verified'
  | 'repeat-loop'
  | 'reread-loop';

/** One record of a transcript (a `.jsonl` file under `<home>/sessions`), as
 *  the kernel's Session writes it. Only the fields the detectors read are named. */
export interface TranscriptRecord {
  t: string;
  time?: string;
  text?: string | null;
  tool_calls?: unknown[];
  model?: string;
  name?: string;
  output?: string;
  isError?: boolean;
  granted?: boolean;
  /** A record carries more than the detectors read (id, cwd, turns, the tool of an approval) */
  [field: string]: unknown;
}
/** A line of a transcript that did not parse */
export interface BadRecord { __bad: true }
interface RawCall { function?: { name?: unknown; arguments?: unknown } }

const VALVE: Array<[SessionEnd, RegExp]> = [
  ['interrupted', /^Task interrupted by user at turn/],
  ['idle', /^Agent appears stuck:/],
  ['turn-valve', /^Turn limit reached \(/],
  ['token-valve', /^Token budget limit reached/],
];
const VERIFY_TOOLS = new Set(['run_tests', 'harmony_build', 'harmony_toolchain_check', 'lsp_diagnostics', 'harmony_sign']);
const TEST_LIKE = /\b(tests?\b|tsc|typecheck|lint|build|hvigorw?|node --check|vitest|jest|pytest|npm run|check)/i;
const EDIT_TOOLS = new Set(['edit_file', 'write_file']);
const CLAIM = /(验证|已测试|测试通过|自测|test(?:ed|s? pass|s passed)|verified|passes|all green|通过校验|确认无(?:误|问题))/i;
const INJECT = /^\[(?:intent only|empty reply)\]/;
/** The host shell refusing a command before anything ran (the Unix-word preflight). */
const REFUSED_BEFORE_RUNNING = /^Refused before running: '[\w.-]+' does not exist/;
/** An action nobody approved in the time limit (0.23.62 on). Until then the
 *  same event was reported as a refusal, after a five-minute wait. */
const APPROVAL_TIMEOUT = /^Nobody approved this action within the time limit/;
const DECLINED = /^User declined this action/;
const UNIX_WORDS = new Set(['head', 'tail', 'grep', 'awk', 'sed', 'wc', 'cat', 'ls', 'less', 'which']);
const EDIT_TARGET_MISS = /^old_string (?:not found|is not unique) in /;
const PATH_MISSING = /\bENOENT\b/;

/** A "refusal" that comes this late is the old five-minute limit in disguise:
 *  someone who is attending answers in seconds, or changes the task. */
export const LATE_DECLINE_MS = 240_000;
/** One exact call made this many times in a session. */
export const REPEAT_LOOP_AT = 8;
/** One file read this many times in a session. */
export const REREAD_LOOP_AT = 4;
/** A later approval wait in the same session is meant to end here (0.23.62). */
export const LATER_APPROVAL_LIMIT_MS = 30_000;

export function normalise(text: unknown): string {
  return String(text ?? '')
    .replace(/https?:\/\/\S+/g, '<url>')
    .replace(/[A-Za-z]:[\\/][^\s"'`|]+/g, '<path>')
    .replace(/\/[^\s"'`|]{12,}/g, '<path>')
    .replace(/\b\d+(\.\d+)?\b/g, 'N')
    .replace(/\s+/g, ' ')
    .trim();
}

/** True for every character of `command` that is outside double quotes, by
 *  cmd's own toggling. */
function outsideQuotes(command: string): boolean[] {
  const outside = new Array<boolean>(command.length).fill(false);
  let quoted = false;
  for (let i = 0; i < command.length; i++) {
    if (command[i] === '"') { quoted = !quoted; continue; }
    outside[i] = !quoted;
  }
  return outside;
}

/** Every Unix word of `command` that stands bare: a word of its own, outside
 *  double quotes. `hdc shell "ls /data | grep node"` has none - the Unix
 *  words there belong to the device, not to the host shell. */
export function bareUnixWords(command: string): string[] {
  const outside = outsideQuotes(command);
  const found: string[] = [];
  for (const m of command.matchAll(/(^|[\s|&;(])([A-Za-z_][\w.-]*)/g)) {
    const word = m[2].toLowerCase();
    if (outside[m.index + m[1].length] && UNIX_WORDS.has(word)) found.push(word);
  }
  return found;
}

export interface ApprovalWait {
  ms: number;
  /** `timeout` = the result said nobody approved; `declined` = it said the user declined. */
  kind: 'timeout' | 'declined';
}

export interface TrajectoryFeatures {
  calls: number;
  byTool: Record<string, number>;
  errByTool: Record<string, number>;
  /** `tool: message`, with paths, numbers and addresses replaced */
  errors: string[];
  dedup: number;
  gate: number;
  declined: number;
  truncated: number;
  approvals: number;
  approvalsDeclined: number;
  /** How long each action that was never approved waited for its result */
  approvalWaits: ApprovalWait[];
  users: number;
  guardNotes: number;
  edits: number;
  mojibake: number;
  cmdAfterLastEdit: boolean;
  verifyAfterLastEdit: boolean;
  testLikeAfterLastEdit: boolean;
  finalClaims: boolean;
  repeats: number;
  maxRepeat: number;
  repeatShapes: Map<string, number>;
  maxReread: number;
  rereadShapes: Map<string, number>;
  end: SessionEnd;
  /** Milliseconds from the start of a tool batch to each of its results */
  batchMs: number[];
  slow: Array<{ ms: number; head: string }>;
  firstUser: string;
  model: string;
  /** `session/start` time as written (ISO) */
  when: string;
  assistantText: number;
  /** A host command refused before running over a Unix word */
  unixRefused: number;
  /** Of those: the Unix word was quoted, so it never was a host pipeline */
  unixMisrefused: number;
  /** edit_file: the text to replace was not found, or not unique */
  editTargetMiss: number;
  /** edit_file / write_file: the file or its folder does not exist */
  editPathMissing: number;
}

interface Call { name: string; args: Record<string, unknown>; key: string }

const parseArgs = (c: RawCall | undefined): Record<string, unknown> => {
  try { return JSON.parse(String(c?.function?.arguments || '{}')) as Record<string, unknown>; } catch { return {}; }
};
/** `text` kept to about `n` characters. The cut falls where a run without
 *  whitespace ends, so a credential - one such run - is never split: split, its
 *  first half matches neither the whole value nor any key shape. A run that
 *  starts the text and is longer than `n` is cut where `n` is, which is safe
 *  only because a shape is masked before it is shortened (see `analyseTrajectory`). */
export function cutAtWord(text: string, n: number): string {
  if (text.length <= n) return text;
  const head = text.slice(0, n);
  // already where a run ends: nothing to drop
  if (/\s/.test(text[n])) return head;
  const last = head.lastIndexOf(' ');
  return last > 0 ? head.slice(0, last) : head;
}

const bump = (map: Map<string, number>, key: string): void => { map.set(key, (map.get(key) || 0) + 1); };

/** Count the failure modes of one session from its records. Pure: no I/O, no
 *  clock. Results are paired with their calls in order, as the loop ran them.
 *  The three places that keep what was run or returned as a short shape
 *  (`errors`, `repeatShapes`, `slow`, and `rereadShapes`) mask the whole text
 *  first and shorten it afterwards. `opts.mask` is the redaction; without one
 *  the shapes hold the text as written, cut where a run ends - then they are
 *  the caller's to keep to itself. */
export function analyseTrajectory(rows: Array<TranscriptRecord | BadRecord>, opts: { mask?: (text: string) => string } = {}): TrajectoryFeatures {
  const mask = opts.mask ?? ((text: string): string => text);
  const shape = (text: unknown, n: number): string => cutAtWord(normalise(mask(String(text ?? ''))), n);
  const headOf = (name: string, a: Record<string, unknown>): string =>
    shape(a?.command ?? a?.path ?? a?.cmd ?? a?.query ?? JSON.stringify(a ?? {}), 90);
  const f: TrajectoryFeatures = {
    calls: 0, byTool: {}, errByTool: {}, errors: [], dedup: 0, gate: 0, declined: 0, truncated: 0,
    approvals: 0, approvalsDeclined: 0, approvalWaits: [], users: 0, guardNotes: 0, edits: 0, mojibake: 0,
    cmdAfterLastEdit: false, verifyAfterLastEdit: false, testLikeAfterLastEdit: false, finalClaims: false,
    repeats: 0, maxRepeat: 0, repeatShapes: new Map(), maxReread: 0, rereadShapes: new Map(),
    end: 'no-final', batchMs: [], slow: [], firstUser: '', model: '', when: '', assistantText: 0,
    unixRefused: 0, unixMisrefused: 0, editTargetMiss: 0, editPathMissing: 0,
  };
  const byTool = new Map<string, number>();
  const errByTool = new Map<string, number>();
  const seen = new Map<string, number>();
  const reads = new Map<string, number>();
  let pending: Call[] = [];
  let batchStart: number | null = null, batchHead = '';
  // when the action waiting for approval was asked for: a batch's first call
  // waits from the model's answer, a later one from the previous result
  let askedAt: number | null = null;
  for (const r of rows) {
    if (!r || '__bad' in r) continue;
    if (r.t === 'session/start') { f.model = String(r.model ?? ''); f.when = String(r.time ?? ''); continue; }
    if (r.t === 'user') {
      f.users++;
      if (INJECT.test(String(r.text ?? ''))) f.guardNotes++;
      if (!f.firstUser) f.firstUser = String(r.text ?? '');
      continue;
    }
    if (r.t === 'assistant') {
      if (Array.isArray(r.tool_calls) && r.tool_calls.length) {
        batchStart = Date.parse(String(r.time));
        batchHead = '';
        askedAt = batchStart;
        pending = r.tool_calls.map((raw) => {
          const name = String((raw as RawCall | null)?.function?.name);
          const args = parseArgs(raw as RawCall | undefined);
          return { name, args, key: name + ':' + JSON.stringify(args) };
        });
        for (const c of pending) {
          f.calls++;
          bump(byTool, c.name);
          const n = (seen.get(c.key) || 0) + 1; seen.set(c.key, n);
          if (n > 1) { f.repeats++; if (n > f.maxRepeat) f.maxRepeat = n; bump(f.repeatShapes, `${c.name} ${headOf(c.name, c.args)}`); }
          if (c.name === 'read_file') { const p = String(c.args?.path ?? '?'); const k = (reads.get(p) || 0) + 1; reads.set(p, k); if (k > f.maxReread) f.maxReread = k; }
        }
      } else f.assistantText++;
      continue;
    }
    if (r.t === 'approval') { f.approvals++; if (r.granted === false) f.approvalsDeclined++; continue; }
    if (r.t === 'tool') {
      const c = pending.shift();
      const name = r.name ?? c?.name ?? '?';
      const o = String(r.output ?? '');
      const at = Date.parse(String(r.time ?? ''));
      if (r.isError) { bump(errByTool, name); const t = shape(o, 130); f.errors.push(`${name}: ${t}`); }
      if (o.startsWith('[you already ran')) f.dedup++;
      if (o.startsWith('[action gate]')) f.gate++;
      const timedOut = APPROVAL_TIMEOUT.test(o);
      if (DECLINED.test(o)) f.declined++;
      if (timedOut || DECLINED.test(o)) {
        if (askedAt !== null && Number.isFinite(at) && at >= askedAt) f.approvalWaits.push({ ms: at - askedAt, kind: timedOut ? 'timeout' : 'declined' });
      }
      askedAt = Number.isFinite(at) ? at : null;
      if (o.endsWith('...[truncated]')) f.truncated++;
      // U+FFFD: bytes that were not valid in the encoding the output was read as
      if (o.includes('\uFFFD')) f.mojibake++;
      if (c && c.name === 'run_command' && REFUSED_BEFORE_RUNNING.test(o)) {
        f.unixRefused++;
        if (bareUnixWords(String(c.args?.command ?? '')).length === 0) f.unixMisrefused++;
      }
      if (r.isError && c) {
        if (c.name === 'edit_file' && EDIT_TARGET_MISS.test(o)) f.editTargetMiss++;
        if (EDIT_TOOLS.has(c.name) && PATH_MISSING.test(o)) f.editPathMissing++;
      }
      if (c && !r.isError) {
        // only an edit that landed is an edit: a failed one changed no file,
        // so it must not erase a check made before it (nor need one after)
        if (EDIT_TOOLS.has(c.name)) { f.edits++; f.cmdAfterLastEdit = false; f.verifyAfterLastEdit = false; f.testLikeAfterLastEdit = false; }
        else if (f.edits > 0) {
          if (c.name === 'run_command' || VERIFY_TOOLS.has(c.name)) f.cmdAfterLastEdit = true;
          if (VERIFY_TOOLS.has(c.name) || (c.name === 'run_command' && TEST_LIKE.test(String(c.args?.command ?? '')))) f.testLikeAfterLastEdit = true;
          if (VERIFY_TOOLS.has(c.name)) f.verifyAfterLastEdit = true;
        }
      }
      if (batchStart !== null && Number.isFinite(batchStart) && r.time) {
        const ms = Date.parse(r.time) - batchStart;
        if (Number.isFinite(ms) && ms >= 0) { f.batchMs.push(ms); const h = headOf(name, c?.args ?? {}); if (h.length > batchHead.length) batchHead = h; }
      }
      continue;
    }
    if (r.t === 'final') {
      const text = String(r.text ?? '');
      const hit = VALVE.find(([, re]) => re.test(text));
      f.end = hit ? hit[0] : 'done';
      if (CLAIM.test(text) && !hit) f.finalClaims = true;
      if (batchStart !== null) { const ms = f.batchMs.length ? f.batchMs[f.batchMs.length - 1] : null; if (ms !== null && ms > 60_000) f.slow.push({ ms, head: batchHead }); batchStart = null; }
      continue;
    }
  }
  // a run that never reached a final record: the last batch's wait, if long
  if (batchStart !== null && f.batchMs.length) { const ms = f.batchMs[f.batchMs.length - 1]; if (ms > 60_000) f.slow.push({ ms, head: batchHead }); }
  for (const [p, k] of reads) if (k >= REREAD_LOOP_AT) f.rereadShapes.set(shape(p, 90), k);
  f.byTool = Object.fromEntries(byTool);
  f.errByTool = Object.fromEntries(errByTool);
  return f;
}

/** A task handed over as a complete brief (`【新会话 …】`) rather than typed by a person. */
export const sessionKind = (firstUser: string): SessionKind => (/^【新会话/.test(firstUser) ? 'brief' : firstUser ? 'other' : 'none');

/** The quantile `q` of `arr` (0 = smallest, 1 = largest); 0 when empty. */
export function quant(arr: number[], q: number): number {
  const a = [...arr].sort((x, y) => x - y);
  return a.length ? a[Math.min(a.length - 1, Math.floor(q * a.length))] : 0;
}

export interface FailureModeDef {
  id: FailureModeId;
  /** [zh, en] */
  label: [string, string];
  /** [zh, en]: what one occurrence is */
  what: [string, string];
  /** occurrences in this session; 0 = the mode is absent */
  count: (f: TrajectoryFeatures) => number;
}

/** Every failure mode the audit knows, in the order the report lists them. The
 *  ids are written into insight records and compared between groups of
 *  sessions, so they are part of a record format: add, never rename. */
export const FAILURE_MODES: readonly FailureModeDef[] = [
  { id: 'unix-command-refused', label: ['主机命令被拒', 'host command refused'], what: ['一条命令因 Unix 词汇在运行前被拒', 'a command refused before running over a Unix word'], count: (f) => f.unixRefused },
  { id: 'unix-command-misrefused', label: ['其中：引号里的词（误拒）', 'of those: a quoted word (a false refusal)'], what: ['Unix 词汇在双引号里，本来就不是主机管道', 'the Unix word sat in double quotes: never a host pipeline'], count: (f) => f.unixMisrefused },
  { id: 'garbled-output', label: ['输出乱码', 'garbled output'], what: ['工具输出里有替换字符（编码读错）', 'a tool output holding a replacement character'], count: (f) => f.mojibake },
  { id: 'approval-timeout', label: ['审批无人应答', 'approval nobody answered'], what: ['时限内没人批准，动作没有执行', 'an action not run because nobody approved it in time'], count: (f) => f.approvalWaits.filter((w) => w.kind === 'timeout').length },
  { id: 'approval-declined-late', label: ['等待很久后的"拒绝"', 'a late "refusal"'], what: [`等了 ${LATE_DECLINE_MS / 1000} 秒以上才来的"用户拒绝"`, `a "user declined" that came after ${LATE_DECLINE_MS / 1000} s or more`], count: (f) => f.approvalWaits.filter((w) => w.kind === 'declined' && w.ms >= LATE_DECLINE_MS).length },
  { id: 'edit-target-miss', label: ['要改的原文找不到', 'edit target not found'], what: ['edit_file：原文不存在或不唯一', 'edit_file: the text to replace was not found, or not unique'], count: (f) => f.editTargetMiss },
  { id: 'edit-path-missing', label: ['要改的路径不存在', 'edit path missing'], what: ['改文件时文件或目录不存在', 'the file or its folder did not exist when it was edited'], count: (f) => f.editPathMissing },
  { id: 'unverified-edit', label: ['改了没验证', 'edited without a check'], what: ['最后一次编辑之后没有测试类命令或校验工具', 'no test-like command or verification tool after the last edit'], count: (f) => (f.edits > 0 && !f.testLikeAfterLastEdit ? 1 : 0) },
  { id: 'claimed-verified', label: ['其中：答复说已验证', 'of those: the answer says verified'], what: ['没验证，最终答复却说验证过', 'no check after the edit, yet the final answer says it verified'], count: (f) => (f.edits > 0 && !f.testLikeAfterLastEdit && f.finalClaims ? 1 : 0) },
  { id: 'repeat-loop', label: ['同一调用反复发', 'the same call over and over'], what: [`一条一模一样的调用发了 ${REPEAT_LOOP_AT} 次以上`, `one identical call made ${REPEAT_LOOP_AT} times or more`], count: (f) => (f.maxRepeat >= REPEAT_LOOP_AT ? 1 : 0) },
  { id: 'reread-loop', label: ['同一文件反复读', 'the same file read over and over'], what: [`同一个文件读了 ${REREAD_LOOP_AT} 次以上`, `one file read ${REREAD_LOOP_AT} times or more`], count: (f) => (f.maxReread >= REREAD_LOOP_AT ? 1 : 0) },
];

/** The failure modes of one session with their counts; modes that did not occur are left out. */
export function failureModes(f: TrajectoryFeatures): Partial<Record<FailureModeId, number>> {
  const out: Partial<Record<FailureModeId, number>> = {};
  for (const m of FAILURE_MODES) { const n = m.count(f); if (n > 0) out[m.id] = n; }
  return out;
}

/** The failure modes the framework causes itself and repairs in code. A skill
 *  is not their remedy: one was written for exactly such a failure
 *  (`windows-command-compatibility`) and was read in none of 2449 sessions
 *  (plan principle 11). The other modes are how the work was done, which a
 *  skill can change. */
export const FRAMEWORK_OWNED_MODES: readonly FailureModeId[] = ['unix-command-refused', 'unix-command-misrefused', 'garbled-output', 'approval-timeout', 'approval-declined-late'];
export const isFrameworkOwned = (id: string): boolean => (FRAMEWORK_OWNED_MODES as readonly string[]).includes(id);

export interface FailureModeSignal {
  id: FailureModeId;
  /** sessions in which it occurred */
  sessions: number;
  occurrences: number;
  /** task texts of sessions it occurred in, a few, the newest first */
  examples: string[];
}

export interface TrajectorySignals {
  /** records that say what their session's trajectory showed */
  withTrajectory: number;
  /** records written before failure modes were recorded: about this they say nothing */
  withoutTrajectory: number;
  /** the modes that occurred, the most sessions first */
  modes: FailureModeSignal[];
}

/** What recent sessions' trajectories showed: the evolution loop's signal from
 *  the archive. Records without `failureModes` are counted apart - a loop that
 *  read only the rest would not know how little it had seen. */
export function trajectorySignals(insights: readonly Insight[], top = 6, exampleCount = 2): TrajectorySignals {
  const withTrajectory = insights.filter((i) => readFailureModes(i.failureModes)).length;
  const modes = new Map<string, FailureModeSignal>();
  // the newest record first, so the examples kept are the newest
  for (const i of [...insights].reverse()) {
    const found = readFailureModes(i.failureModes);
    if (!found) continue;
    for (const [id, n] of Object.entries(found)) {
      const mode = modes.get(id) ?? { id: id as FailureModeId, sessions: 0, occurrences: 0, examples: [] };
      mode.sessions++;
      mode.occurrences += n;
      if (mode.examples.length < exampleCount) mode.examples.push(i.task.slice(0, 100));
      modes.set(id, mode);
    }
  }
  return {
    withTrajectory,
    withoutTrajectory: insights.length - withTrajectory,
    modes: [...modes.values()].sort((a, b) => b.sessions - a.sessions || (a.id < b.id ? -1 : 1)).slice(0, top),
  };
}

/* ------------------------------- the audit ------------------------------- */

export interface SessionAuditRow {
  id: string;
  when: string;
  kind: SessionKind;
  calls: number;
  edits: number;
  end: SessionEnd;
  modes: Partial<Record<FailureModeId, number>>;
}

/** What was run and returned, as short shapes - present only when asked for
 *  (`shapes: true`), redacted before it gets here. */
export interface SessionAuditShapes {
  /** `tool: message` and how often it came back as an error (the 40 most common) */
  errors: Array<[string, number]>;
  /** `tool <arguments>` of a repeated call and how often it recurred (the 30 most common) */
  repeats: Array<[string, number]>;
  /** the 20 slowest tool batches */
  slowest: Array<{ ms: number; head: string }>;
}

export interface SessionAuditReport {
  /** The boundary as applied (ISO); null = every session */
  since: string | null;
  sessions: SessionAuditRow[];
  /** files that could not be read, or that hold no `session/start` record */
  skipped: number;
  calls: number;
  errors: number;
  toolErrors: Record<string, number>;
  byKind: Record<SessionKind, number>;
  ends: Record<string, number>;
  withEdits: number;
  /** what the harness itself said */
  events: { dedup: number; gate: number; declined: number; truncated: number; approvals: number; approvalsDeclined: number };
  approval: {
    timeouts: number;
    timeoutWaitMs: number;
    /** later timeouts in a session that already had one: how many, the longest, and how many ran past the limit */
    laterTimeouts: number;
    laterTimeoutMaxMs: number;
    laterTimeoutsOverLimit: number;
    declined: number;
    declinedWaitMs: number;
  };
  shapes?: SessionAuditShapes;
}

/** Everything a shape may show of what was run or returned, with every
 *  credential configured in the home, every key shape, mail addresses, long
 *  opaque tokens and the account name removed. (Paths, numbers and network
 *  addresses are already replaced by `normalise`.) */
export async function shapeMasker(home: string): Promise<(s: string) => string> {
  const known = await loadConfiguredSecrets(home);
  let account = '';
  try { account = String(userInfo().username ?? '').trim(); } catch { account = ''; }
  const userRe = account.length >= 3 && !/\s/.test(account) ? new RegExp(account.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi') : null;
  return (s: string): string => {
    let out = redactSecrets(s, known);
    if (userRe) out = out.replace(userRe, '<user>');
    return out
      .replace(/\b[0-9a-fA-F]{24,}\b/g, '<hex>')
      // any run of 20+ letters/digits that mixes both
      .replace(/\b(?=[A-Za-z0-9_-]*[A-Za-z])(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{20,}\b/g, '<tok>')
      .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '<email>');
  };
}

/** The records of transcript text. A line that does not parse becomes a bad
 *  record, which the detectors skip. */
export function parseTranscript(text: string): Array<TranscriptRecord | BadRecord> {
  const rows: Array<TranscriptRecord | BadRecord> = [];
  for (const l of text.split('\n')) {
    if (!l.trim()) continue;
    try { rows.push(JSON.parse(l) as TranscriptRecord); } catch { rows.push({ __bad: true }); }
  }
  return rows;
}

/** The records of one transcript file; an unreadable file has none. */
export async function readTranscriptRecords(file: string): Promise<Array<TranscriptRecord | BadRecord>> {
  let text: string;
  try { text = await readFile(file, 'utf8'); } catch { return []; }
  return parseTranscript(text);
}

/** Every `*.jsonl` under `<home>/sessions`, up to four directories deep: the
 *  dated layout, the legacy flat one, and what was archived or trashed. */
export async function listTranscriptFiles(home: string): Promise<string[]> {
  const base = join(home, 'sessions');
  const files: string[] = [];
  const walk = async (dir: string, depth: number): Promise<void> => {
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.isDirectory()) { if (depth < 4) await walk(p, depth + 1); continue; }
      if (e.name.endsWith('.jsonl')) files.push(p);
    }
  };
  await walk(base, 0);
  return files.sort((a, b) => a.slice(base.length).localeCompare(b.slice(base.length)));
}

/** `2026-11-25` = local midnight of that day; anything else is read as a date and time. */
export function sinceBoundary(since: string): number {
  if (/^\d{4}-\d{2}-\d{2}$/.test(since)) return new Date(`${since}T00:00:00`).getTime();
  return Date.parse(since);
}

const top = (map: Map<string, number>, n: number): Array<[string, number]> => [...map].sort((a, b) => b[1] - a[1]).slice(0, n);

/** Count the failure modes of every session of a home that started at or after
 *  `since`. Read-only. */
export async function auditSessions(home: string, opts: { since?: string; shapes?: boolean } = {}): Promise<SessionAuditReport> {
  const sinceMs = opts.since ? sinceBoundary(opts.since) : null;
  if (opts.since && !Number.isFinite(sinceMs)) throw new Error(`--since: not a date: ${opts.since}`);
  const report: SessionAuditReport = {
    since: sinceMs !== null && Number.isFinite(sinceMs) ? new Date(sinceMs).toISOString() : null,
    sessions: [], skipped: 0, calls: 0, errors: 0, toolErrors: {},
    byKind: { brief: 0, other: 0, none: 0 }, ends: {}, withEdits: 0,
    events: { dedup: 0, gate: 0, declined: 0, truncated: 0, approvals: 0, approvalsDeclined: 0 },
    approval: { timeouts: 0, timeoutWaitMs: 0, laterTimeouts: 0, laterTimeoutMaxMs: 0, laterTimeoutsOverLimit: 0, declined: 0, declinedWaitMs: 0 },
  };
  const toolErrors = new Map<string, number>();
  const errors = new Map<string, number>();
  const repeats = new Map<string, number>();
  const slowest: Array<{ ms: number; head: string }> = [];
  // whether or not shapes are reported: the detectors hold them either way
  const mask = await shapeMasker(home);
  for (const file of await listTranscriptFiles(home)) {
    const rows = await readTranscriptRecords(file);
    if (!rows.length) { try { if ((await stat(file)).size > 0) report.skipped++; } catch { report.skipped++; } continue; }
    const f = analyseTrajectory(rows, { mask });
    if (!f.when) { report.skipped++; continue; }
    if (sinceMs !== null && Date.parse(f.when) < sinceMs) continue;
    const kind = sessionKind(f.firstUser);
    const id = file.slice(file.lastIndexOf(sep) + 1).replace(/\.jsonl$/, '');
    const timeouts = f.approvalWaits.filter((w) => w.kind === 'timeout');
    report.sessions.push({ id, when: f.when, kind, calls: f.calls, edits: f.edits, end: f.end, modes: failureModes(f) });
    report.calls += f.calls;
    report.errors += Object.values(f.errByTool).reduce((t, n) => t + n, 0);
    for (const [k, v] of Object.entries(f.errByTool)) bump(toolErrors, k);
    report.byKind[kind]++;
    report.ends[f.end] = (report.ends[f.end] || 0) + 1;
    if (f.edits > 0) report.withEdits++;
    report.events.dedup += f.dedup; report.events.gate += f.gate; report.events.declined += f.declined;
    report.events.truncated += f.truncated; report.events.approvals += f.approvals; report.events.approvalsDeclined += f.approvalsDeclined;
    report.approval.timeouts += timeouts.length;
    report.approval.timeoutWaitMs += timeouts.reduce((t, w) => t + w.ms, 0);
    for (const w of timeouts.slice(1)) { report.approval.laterTimeouts++; if (w.ms > report.approval.laterTimeoutMaxMs) report.approval.laterTimeoutMaxMs = w.ms; if (w.ms > LATER_APPROVAL_LIMIT_MS) report.approval.laterTimeoutsOverLimit++; }
    const declined = f.approvalWaits.filter((w) => w.kind === 'declined');
    report.approval.declined += declined.length;
    report.approval.declinedWaitMs += declined.reduce((t, w) => t + w.ms, 0);
    if (opts.shapes) {
      // already masked and shortened inside the detectors
      for (const e of f.errors) bump(errors, e);
      for (const [k, v] of f.repeatShapes) bump(repeats, k);
      slowest.push(...f.slow);
    }
  }
  report.toolErrors = Object.fromEntries(toolErrors);
  if (opts.shapes) report.shapes = { errors: top(errors, 40), repeats: top(repeats, 30), slowest: slowest.sort((a, b) => b.ms - a.ms).slice(0, 20) };
  return report;
}

/* ------------------------------- the report ------------------------------- */

export type AuditLocale = 'zh' | 'en';
const pick = (pair: [string, string], locale: AuditLocale): string => pair[locale === 'zh' ? 0 : 1];
const group = (n: number): string => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const pct = (share: number): string => `${(share * 100).toFixed(1)}%`;
const minutes = (ms: number): string => (ms / 60_000).toFixed(1);
/** Display width: a CJK character takes two columns. */
export function displayWidth(s: string): number {
  let w = 0;
  for (const ch of s) w += /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/.test(ch) ? 2 : 1;
  return w;
}
const pad = (s: string, n: number): string => s + ' '.repeat(Math.max(0, n - displayWidth(s)));

/** The audit as a person reads it: one line per failure mode. */
export function formatSessionAudit(r: SessionAuditReport, locale: AuditLocale): string {
  const zh = locale === 'zh';
  const n = r.sessions.length;
  const lines: string[] = [];
  const kinds = zh ? `派发 ${r.byKind.brief} / 其它 ${r.byKind.other}` : `briefs ${r.byKind.brief} / other ${r.byKind.other}`;
  lines.push(zh
    ? `会话审计：自 ${r.since ?? '开始'} 起的 ${group(n)} 个会话（${kinds}），工具调用 ${group(r.calls)} 次，报错 ${group(r.errors)} 次（${r.calls ? pct(r.errors / r.calls) : '0.0%'}）`
    : `Session audit: ${group(n)} sessions since ${r.since ?? 'the beginning'} (${kinds}), ${group(r.calls)} tool calls, ${group(r.errors)} errors (${r.calls ? pct(r.errors / r.calls) : '0.0%'})`);
  const endList = Object.entries(r.ends).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(' | ');
  lines.push(zh ? `结束方式：${endList}` : `how they ended: ${endList}`);
  if (r.skipped) lines.push(zh ? `读不出或没有起始记录的文件：${r.skipped}` : `files unreadable or without a start record: ${r.skipped}`);

  const head = zh ? ['失败模式', '次数', '会话数', '占会话'] : ['failure mode', 'occurrences', 'sessions', 'of sessions'];
  const width = Math.max(displayWidth(head[0]), ...FAILURE_MODES.map((m) => displayWidth(pick(m.label, locale))));
  lines.push('');
  lines.push(`${pad(head[0], width)}  ${pad(head[1], 11)}${pad(head[2], 9)}${head[3]}`);
  for (const m of FAILURE_MODES) {
    let occurrences = 0, sessions = 0;
    for (const s of r.sessions) { const c = s.modes[m.id]; if (c) { occurrences += c; sessions++; } }
    lines.push(`${pad(pick(m.label, locale), width)}  ${pad(group(occurrences), 11)}${pad(group(sessions), 9)}${pct(n ? sessions / n : 0)}`);
  }
  lines.push('');
  for (const m of FAILURE_MODES) lines.push(`  ${m.id}: ${pick(m.what, locale)}`);

  const a = r.approval;
  lines.push('');
  lines.push(zh
    ? `审批：无人应答 ${a.timeouts} 次，累计等待 ${minutes(a.timeoutWaitMs)} 分钟；同一会话第二次起 ${a.laterTimeouts} 次，最长 ${(a.laterTimeoutMaxMs / 1000).toFixed(0)} 秒，超过 ${LATER_APPROVAL_LIMIT_MS / 1000} 秒的 ${a.laterTimeoutsOverLimit} 次 | 用户拒绝 ${a.declined} 次，累计等待 ${minutes(a.declinedWaitMs)} 分钟`
    : `approvals: nobody answered ${a.timeouts}, ${minutes(a.timeoutWaitMs)} minutes of waiting; later ones in the same session ${a.laterTimeouts}, the longest ${(a.laterTimeoutMaxMs / 1000).toFixed(0)} s, ${a.laterTimeoutsOverLimit} past ${LATER_APPROVAL_LIMIT_MS / 1000} s | declined by the user ${a.declined}, ${minutes(a.declinedWaitMs)} minutes`);
  const e = r.events;
  lines.push(zh
    ? `框架自己说的：重复调用提示 ${e.dedup} | 动作门拒绝 ${e.gate} | 截断的输出 ${e.truncated} | 审批提示 ${e.approvals}（其中拒绝 ${e.approvalsDeclined}）`
    : `what the harness said: repeat notices ${e.dedup} | gate refusals ${e.gate} | truncated outputs ${e.truncated} | approval prompts ${e.approvals} (${e.approvalsDeclined} declined)`);
  lines.push(zh
    ? `改过文件的会话 ${r.withEdits} 个；没有以最终答复结束的会话 ${Object.entries(r.ends).filter(([k]) => k !== 'done').reduce((t, [, v]) => t + v, 0)} 个`
    : `${r.withEdits} sessions edited a file; ${Object.entries(r.ends).filter(([k]) => k !== 'done').reduce((t, [, v]) => t + v, 0)} did not end with a final answer`);

  if (r.shapes) {
    lines.push('');
    lines.push(zh ? '报错的样子（最常见 40 种）：' : 'error shapes (the 40 most common):');
    for (const [k, v] of r.shapes.errors) lines.push(`  ${String(v).padStart(6)}  ${k}`);
    lines.push(zh ? '反复发出的调用（最常见 30 种）：' : 'repeated calls (the 30 most common):');
    for (const [k, v] of r.shapes.repeats) lines.push(`  ${String(v).padStart(6)}  ${k}`);
    lines.push(zh ? '最慢的 20 批工具调用（等了多少分钟，跑的是什么）：' : 'the 20 slowest tool batches (minutes waited, what was run):');
    for (const s of r.shapes.slowest) lines.push(`  ${(s.ms / 60_000).toFixed(1).padStart(7)}  ${s.head}`);
  }

  lines.push('');
  lines.push(zh
    ? '怎么读：按会话的起始时间筛选；次数是发生了几次，会话数是涉及多少个会话。「改了没验证」是上限——界面和文档类任务本地本没有测试可跑；没有以最终答复结束的会话也算在里面。审批的等待从动作被请求时量起，含时限之后的一点开销。'
    : 'how to read it: sessions are picked by their start time; occurrences is how many times it happened, sessions how many it touched. "edited without a check" is an upper bound - interface and document tasks have no local test to run, and a session cut off before its final answer counts too. An approval wait is measured from the moment the action was asked for, with a little overhead after the limit.');
  return lines.join('\n');
}
