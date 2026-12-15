/**
 * @hmharness/evolution - insights
 * Automatic insight capture: every finished session appends a compact
 * record (task / outcome / tool usage) to insights/insights.jsonl. This is
 * the raw feed the future evolution loop mines for skill and prompt
 * improvements - the DGM lesson: evolution needs an archive plus a signal.
 */
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { FailureModeId } from './session-audit.ts';
import { scopeAllows, scopeOf, type Scope } from './scope.ts';

export interface Insight {
  time: string;
  session: string;
  task: string;
  /** How the task's agent loop stopped. `ok` = the model produced a final
   *  answer. The rest mirror the kernel's `LoopResult.reason` (2026-11-25;
   *  before that the agent re-derived a two-valued 'ok' | 'turn-budget' from
   *  the turn count, so a loop stopped by the token valve or an interrupt
   *  was logged as a success). 'turn-budget' is kept because it is what
   *  historical records on disk contain.
   *  NOTE: `ok` is "finished with an answer", not "the answer is correct" -
   *  correctness is not observable from inside the loop. */
  outcome: 'ok' | 'turn-budget' | 'error' | 'turn-valve' | 'token-valve' | 'idle' | 'interrupted';
  /** What the session's own trajectory showed (2026-12-13, stage 2 of the
   *  self-evolution plan): how many times each failure mode occurred, by the
   *  id `hmh session audit` counts (`edit-target-miss: 3`). `outcome` only
   *  says whether an answer came - it was `ok` for 95.9% of 2440 run records,
   *  and every failure in it was a provider fault. `{}` says the session was
   *  looked at and had nothing to report; an absent field says the record was
   *  written before anyone looked. */
  failureModes?: Partial<Record<FailureModeId, number>>;
  turns: number;
  toolUses: number;
  toolsUsed: string[];
  /** P0 impact attribution: skills (incl. canaries) injected into this
   *  session's system prompt - the join key for canary A/B comparison. */
  skillsInjected?: string[];
  /** The workspace (project) this session ran in, where one was registered
   *  for it: the insight's scope (scope.ts). It is delivered in that
   *  workspace only. Plan C (2026-09-27) delivered such an insight
   *  everywhere, stamped with its origin for the model to weigh; since
   *  2026-12-16 what was learned in one project does not act in another. */
  workspace?: string;
}

/**
 * Secret redaction for everything that leaves the machine (insights feed the
 * PUBLIC evidence page). Users paste API keys into task text ("新增 provider,
 * sk-… 给 hmharness") and the audit trail must never publish them. Cover the
 * shapes seen in the wild: OpenAI-style sk-, VolcEngine ark-<uuid>-<hex>,
 * GitHub ghp_/npm_ tokens. GitHub Push Protection caught this class once
 * (GH013, VolcEngine Ark) - it must be caught here first.
 *
 * Shapes alone were not enough (2026-12-05): eight credentials were published
 * from 2026-09-07 on, and three had a shape no pattern knew. The exact values
 * configured on the machine are redacted too - see `configuredSecrets`.
 */
const SECRET_PATTERNS: Array<{ re: RegExp; label: string }> = [
  { re: /sk-[A-Za-z0-9]{20,}/g, label: 'sk-[REDACTED]' },
  { re: /ark-[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}-[0-9a-fA-F]{4,}/g, label: 'ark-[REDACTED]' },
  { re: /gh[pousr]_[A-Za-z0-9]{20,}/g, label: 'ghp_[REDACTED]' },
  { re: /npm_[A-Za-z0-9]{20,}/g, label: 'npm_[REDACTED]' },
  // the three published shapes no pattern knew, plus the one other the
  // publish preflight already looked for in dist/
  { re: /\b[0-9a-f]{32}\.[A-Za-z0-9]{16}\b/g, label: 'zhipu-[REDACTED]' },
  { re: /\bfreellmapi-[A-Za-z0-9-]{16,}/g, label: 'freellmapi-[REDACTED]' },
  { re: /\bnvapi-[A-Za-z0-9_-]{20,}/g, label: 'nvapi-[REDACTED]' },
  // AMD Radeon Cloud (2026-12-14): "rc-" and a long run of hexadecimal digits -
  // a short one is how a release candidate is named
  { re: /\brc-[0-9a-f]{32,}/g, label: 'rc-[REDACTED]' },
];
const CONFIGURED_LABEL = '[REDACTED:key]';
/** A field that holds a credential. Tested against the field's own name and
 *  against exact container names (a `credentials` / `secrets` object), never
 *  against a name that merely contains the word, like `keymap` or `tokenizer`. */
const CREDENTIAL_FIELD = /(key|token|secret|passw|auth|credential)/i;
const CREDENTIAL_CONTAINER = /^(credentials?|secrets?|tokens?|api_?keys?)$/i;
/** Names that look like a credential but hold a path or an address. */
const NOT_A_CREDENTIAL_NAME = /(key|token|secret|passw|auth|credential).*(_SOCK|_SOCKET|_PATH|_FILE|_DIR|_URL|_ADDR|_PORT)$/i;

/**
 * Every credential configured on this machine: string values sitting under a
 * credential-named field anywhere in a config object (any depth), and
 * environment variables with a credential-like name. Exact values, so a key
 * of a shape no pattern knows is still found. Longest first.
 */
export function configuredSecrets(config: unknown, env: Record<string, string | undefined> = process.env): string[] {
  const out = new Set<string>();
  // long enough to be a key, no whitespace, letters and digits, not a path:
  // the placeholders local providers use ('ollama', 'not-needed') stay out
  const take = (v: unknown): void => {
    if (typeof v !== 'string') return;
    const s = v.trim();
    const pathLike = /^[/\\]|\\/.test(s);
    if (s.length >= 12 && !pathLike && !/\s/.test(s) && /[A-Za-z]/.test(s) && /\d/.test(s)) out.add(s);
  };
  const walk = (node: unknown, path: string[]): void => {
    if (typeof node === 'string') {
      const leaf = path[path.length - 1] ?? '';
      const named = (CREDENTIAL_FIELD.test(leaf) && !NOT_A_CREDENTIAL_NAME.test(leaf)) || path.some((p) => CREDENTIAL_CONTAINER.test(p));
      if (named) take(node);
      return;
    }
    if (node && typeof node === 'object') {
      for (const [k, v] of Object.entries(node)) walk(v, [...path, k]);
    }
  };
  walk(config, []);
  for (const [k, v] of Object.entries(env)) {
    if (CREDENTIAL_FIELD.test(k) && !NOT_A_CREDENTIAL_NAME.test(k)) take(v);
  }
  return [...out].sort((a, b) => b.length - a.length);
}

/** The credentials configured in `<home>/config.json` and the environment. A
 *  config that is absent or unreadable yields the environment alone: redaction
 *  degrades to fewer known values, never to none. */
export async function loadConfiguredSecrets(home: string): Promise<string[]> {
  let config: unknown = {};
  try { config = JSON.parse(await readFile(join(home, 'config.json'), 'utf8')); } catch { config = {}; }
  return configuredSecrets(config);
}

/** `text` with every configured credential and every key shape replaced. */
export function redactSecrets(text: string, known: readonly string[] = []): string {
  let out = text;
  for (const k of known) if (k.length >= 12) out = out.split(k).join(CONFIGURED_LABEL);
  for (const p of SECRET_PATTERNS) out = out.replace(p.re, p.label);
  return redactKeyStarts(out, known);
}

/** The shortest start of a configured credential that is removed on its own.
 *  Text is sometimes shortened before anyone looks at it - a task to its first
 *  120 characters, a shape to its first 90 - and a key cut in the middle
 *  matches neither the whole value nor any key shape. Twelve characters is
 *  past every ordinary word and short of every key. */
export const KEY_START_MIN = 12;
/** A start is key material when a digit is among its first characters, or
 *  when it is this long: a key whose first characters happen to be all
 *  letters still goes once there are enough of them to be no word. */
export const KEY_START_LONG = 20;

const looksLikeKeyStart = (start: string): boolean =>
  !/[\\/.:\s]/.test(start) && (/\d/.test(start) || start.length >= KEY_START_LONG);

/**
 * `text` with the start of every configured credential replaced - the part of
 * a key that survives when the key was cut in the middle. Only a start that
 * cannot be ordinary text is taken: KEY_START_MIN characters or more, key
 * material by the rule above, and without a slash, a backslash, a dot or a
 * colon - those name a path, an address or a sentence, and no key here has
 * one that early (a key that does, a web token in three dot-separated parts,
 * is left to the order rule: shorten only after redacting).
 */
export function redactKeyStarts(text: string, known: readonly string[] = []): string {
  let out = text;
  for (const k of known) {
    if (k.length <= KEY_START_MIN) continue;
    const anchor = k.slice(0, 8);
    let from = 0, at;
    while ((at = out.indexOf(anchor, from)) !== -1) {
      let n = 0;
      while (n < k.length && out[at + n] === k[n]) n++;
      from = at + n;
      if (n < KEY_START_MIN || n >= k.length || !looksLikeKeyStart(k.slice(0, n))) continue;
      out = out.slice(0, at) + CONFIGURED_LABEL + out.slice(at + n);
      from = at + CONFIGURED_LABEL.length;
    }
  }
  return out;
}

/** How much of a task the archive keeps. */
export const INSIGHT_TASK_CHARS = 120;

/** The first INSIGHT_TASK_CHARS characters of a redacted task. When the cut
 *  falls inside a redaction label, the whole label is kept: a few characters
 *  over the limit read better than `[REDACTED:ke`. */
function keepTask(text: string): string {
  const kept = text.slice(0, INSIGHT_TASK_CHARS);
  if (kept.length === text.length) return kept;
  const open = kept.lastIndexOf('[');
  if (open >= 0 && kept.length - open < 20 && !kept.slice(open).includes(']')) {
    const close = text.indexOf(']', kept.length);
    if (close >= 0 && close - open < 24) return text.slice(0, close + 1);
  }
  return kept;
}

export async function recordInsight(home: string, insight: Insight): Promise<void> {
  const dir = join(home, 'insights');
  await mkdir(dir, { recursive: true });
  // redact the WHOLE task and shorten it afterwards. Shortened first (until
  // 2026-12-13, by the caller), a key that straddled the cut had lost its
  // tail before the redaction ever saw it, and the tail that was left was too
  // short for any rule to recognise: starts of configured keys were found in
  // the archive a few lines below the records that hold the whole key.
  const clean = { ...insight, task: keepTask(redactSecrets(insight.task, await loadConfiguredSecrets(home))) };
  await appendFile(join(dir, 'insights.jsonl'), JSON.stringify(clean) + '\n', 'utf8');
}

/** A record's `failureModes` as the rest of the code may use it: only a
 *  positive count under an id survives. An empty object is kept as it is - it
 *  says "this session was looked at and had nothing to report", where an
 *  absent field says the record was written before anyone looked. Anything
 *  else - an older schema, a torn write - is nothing. Used by every reader,
 *  including the ones that parse the archive themselves. */
export function readFailureModes(v: unknown): Insight['failureModes'] {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const entries = Object.entries(v as Record<string, unknown>);
  if (entries.length === 0) return {};
  const out: Record<string, number> = {};
  for (const [id, n] of entries) {
    if (typeof n === 'number' && Number.isFinite(n) && n > 0) out[id] = n;
  }
  return Object.keys(out).length ? out : undefined;
}

/** A record off disk as the rest of the code may use it. A line that parses
 *  but carries something else - an older schema without `toolsUsed`, a torn
 *  write - is put into shape HERE: it used to pass through as typed, and one
 *  such line crashed every later evolution cycle on `for (const t of
 *  i.toolsUsed)` (2026-11-26). Non-objects are dropped. */
function asInsight(raw: unknown): Insight | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const str = (v: unknown): string => (typeof v === 'string' ? v : '');
  return {
    ...o,
    time: str(o.time),
    session: str(o.session),
    task: str(o.task),
    outcome: (typeof o.outcome === 'string' ? o.outcome : 'ok') as Insight['outcome'],
    turns: typeof o.turns === 'number' ? o.turns : 0,
    toolUses: typeof o.toolUses === 'number' ? o.toolUses : 0,
    toolsUsed: Array.isArray(o.toolsUsed) ? o.toolsUsed.filter((t): t is string => typeof t === 'string') : [],
    failureModes: readFailureModes(o.failureModes),
  } as Insight;
}

/** Read recent insights as structured records (the evolve loop's raw feed).
 *  With a context, only what may be delivered there (scope.ts); the newest
 *  `limit` records are read either way, and filtered after. */
export async function readInsights(home: string, limit = 40, context?: Scope): Promise<Insight[]> {
  try {
    const text = await readFile(join(home, 'insights', 'insights.jsonl'), 'utf8');
    const lines = text.trim().split('\n').filter(Boolean).slice(-limit);
    const out: Insight[] = [];
    for (const l of lines) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(l);
      } catch {
        continue; // skip corrupt line
      }
      const insight = asInsight(parsed);
      if (insight && (!context || scopeAllows(scopeOf(insight.workspace), context))) out.push(insight);
    }
    // records written before redaction knew the configured keys may still
    // carry one: every reader of the archive - the evolve loop, the labellers,
    // the web UI - gets them with the key removed
    const known = await loadConfiguredSecrets(home);
    for (const i of out) i.task = redactSecrets(i.task, known);
    return out;
  } catch {
    return [];
  }
}

/** Summarize recent insights for the system prompt (bounded). */
export async function recentInsights(home: string, limit = 5): Promise<string> {
  try {
    const { readFile } = await import('node:fs/promises');
    const lines = (await readFile(join(home, 'insights', 'insights.jsonl'), 'utf8')).trim().split('\n').filter(Boolean);
    const last = lines.slice(-limit);
    if (last.length === 0) return '';
    // records written before redaction knew the configured keys may still
    // carry one: nothing read back from the archive leaves unredacted
    const known = await loadConfiguredSecrets(home);
    return last
      .map((l) => {
        try {
          const i = JSON.parse(l) as Insight;
          return `- [${i.outcome}] ${redactSecrets(i.task, known).slice(0, 60)} (turns ${i.turns}, tools ${i.toolsUsed.join(',') || 'none'})`;
        } catch {
          return '';
        }
      })
      .filter(Boolean)
      .join('\n');
  } catch {
    return '';
  }
}

/* ---------------- experience retrieval (2026-09-27, plan A) ----------------
 * The injection used to be "last 5 insights" - pure recency. After 300
 * tasks, a question similar to task #50 got five UNRELATED recent lessons
 * instead of that one. Industry direction (Agent KB / Agent Workflow
 * Memory, verified 2026-09-27): retrieve relevant experience per task.
 * Zero-dependency red line -> character-bigram Jaccard (works well for CJK
 * too), a small recency tiebreak, graceful fallback to recency order. */

/** Task-similarity feature set: per-WORD bigrams plus single chars as
 *  tokens (2026-09-27). Cross-word bigrams that include the space turned
 *  out to be a noise factory - 'fix' and 'xxx' shared 'x ' and unrelated
 *  natural sentences scored 0.06. Words are split on non-alphanumerics;
 *  CJK text has no spaces, so a whole Chinese clause becomes one word and
 *  keeps every character bigram. Pure. */
export function bigrams(s: string): Set<string> {
  const words = s.toLowerCase().split(/[^a-z0-9\u4e00-\u9fff]+/).filter(Boolean);
  const out = new Set<string>();
  for (const w of words) {
    if (w.length === 1) { out.add(w); continue; }
    for (let i = 0; i < w.length - 1; i++) out.add(w.slice(i, i + 2));
  }
  return out;
}

/** Jaccard similarity of two bigram sets. Pure. */
export function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const g of a) if (b.has(g)) inter++;
  return inter / (a.size + b.size - inter);
}

function formatInsight(i: Insight): string {
  return `- [${i.outcome}] ${i.task.slice(0, 60)} (turns ${i.turns}, tools ${i.toolsUsed.join(',') || 'none'})`;
}

/** Noise floor: below this similarity an insight is unrelated to the task.
 *  With per-word bigrams the highest unrelated natural-language pairs score
 *  ~0.04 (stopword overlap: 'the' contributes th/he); related tasks land at
 *  0.5+. The floor sits between the two, with margin on both sides. */
export const INSIGHT_SIM_FLOOR = 0.05;

/**
 * The K most RELEVANT insights for this task (recency as tiebreak), falling
 * back to the K most recent when nothing clears the noise floor - so the
 * prompt always carries some experience, exactly like before.
 *
 * Since 2026-12-16 only what may be delivered here is among them, the
 * fallback included: an insight learned in another workspace is filtered out
 * before anything is scored, outside every workspace too (scope.ts). Plan C
 * delivered those everywhere, stamped `[来自项目:X]` for the model to weigh.
 */
export async function retrieveInsights(home: string, task: string, opts: { topK?: number; pool?: number; workspace?: string | null } = {}): Promise<string> {
  const topK = opts.topK ?? 5;
  const pool = opts.pool ?? 500;
  const context = scopeOf(opts.workspace);
  let rows: Insight[] = [];
  try {
    const text = await readFile(join(home, 'insights', 'insights.jsonl'), 'utf8');
    rows = text.trim().split('\n').filter(Boolean)
      .map((l) => { try { return JSON.parse(l) as Insight; } catch { return null; } })
      .filter((x): x is Insight => x !== null)
      .slice(-pool)
      .filter((r) => scopeAllows(scopeOf(r.workspace), context));
    // an archive written before redaction knew the configured keys may still
    // carry one: nothing read back from it leaves unredacted
    const known = await loadConfiguredSecrets(home);
    for (const r of rows) r.task = redactSecrets(r.task, known);
  } catch {
    return ''; // no archive at all - same behaviour as recentInsights
  }
  if (rows.length === 0) return '';
  const q = bigrams(task);
  if (q.size === 0) return rows.slice(-topK).map((r) => formatInsight(r)).join('\n');
  // newest first within the pool, so idx IS the recency rank
  const newestFirst = rows.toReversed();
  const scored = newestFirst
    .map((r, idx) => ({ r, s: jaccard(q, bigrams(r.task)) + (1 - idx / (newestFirst.length + 1)) * 1e-4 }))
    .filter((x) => x.s > INSIGHT_SIM_FLOOR)
    .sort((a, b) => b.s - a.s)
    .slice(0, topK)
    .map((x) => x.r);
  if (scored.length === 0) return rows.slice(-topK).map((r) => formatInsight(r)).join('\n');
  return scored.map((r) => formatInsight(r)).join('\n');
}
