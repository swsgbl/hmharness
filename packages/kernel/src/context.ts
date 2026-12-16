/**
 * @hmharness/kernel - context
 * Char-budget context compaction. Long agent runs are dominated by stale
 * tool output; when the transcript exceeds its budget we replace the oldest
 * tool results (never the system prompt, never the task itself, never the
 * recent tail) with a tombstone. Deterministic baseline, no model call.
 *
 * Rolling digest (model-aware context engineering, part 3): with a
 * `summarize` hook, evicted content is first distilled into a persistent
 * "[rolling digest]" system note that survives future compactions and
 * merges with prior digests - the conversation's past shrinks semantically
 * instead of being dropped. Without the hook, behaviour is byte-identical
 * to the legacy prune.
 */
import type { TokenUsage } from './provider.ts';
import type { ChatMessage } from './types.ts';

/** What a call that writes a digest or a handoff gives back: its text, and - when the caller counted the call (`countModelCall`) - what it spent. A plain string says nothing was counted. */
export type ContextWrite = string | { text: string; usage?: TokenUsage };

/** The text of what was written through such a hook. */
export const textOf = (written: ContextWrite): string => (typeof written === 'string' ? written : written.text);

export const DEFAULT_CONTEXT_CHARS = 160_000;

export function transcriptChars(messages: ChatMessage[]): number {
  return messages.reduce((n, m) => n + (m.content?.length ?? 0) + (m.tool_calls?.length ?? 0) * 80, 0);
}

/** Messages too old to prune - keep the opening (system+task) and the tail. */
export function protectedRange(messages: ChatMessage[]): Set<number> {
  const keep = new Set<number>();
  // system + first user message always survive
  for (let i = 0; i < messages.length; i++) {
    if (messages[i].role === 'system') keep.add(i);
    if (messages[i].role === 'user') {
      keep.add(i);
      break;
    }
  }
  for (let i = Math.max(0, messages.length - 8); i < messages.length; i++) keep.add(i);
  return keep;
}

/** A pruned tool result keeps its HEAD - the first line(s) of a command
 *  output usually contain the finding ("Inno @ 722596", "z-ai provider
 *  found"). A zero-information "[context pruned]" tombstone forces the model
 *  to re-derive facts it already had, which is the #1 driver of the
 *  re-verification loop observed in long sessions (2026-10-07 export:
 *  108 tool calls, 20+ re-verification turns on facts the model already
 *  knew). The headstone carries enough signal to say "I already know this"
 *  without carrying the full dump. */
export const HEADSTONE_CHARS = 200;
function headstone(original: string): string {
  const head = original.slice(0, HEADSTONE_CHARS).replace(/\s+$/, '');
  return `[earlier tool output, pruned to fit budget — head preserved]\n${head}${original.length > HEADSTONE_CHARS ? '\n…' : ''}`;
}

export const DIGEST_MARK = '[rolling digest of earlier context]';

function findDigest(messages: ChatMessage[]): number {
  return messages.findIndex((m) => m.role === 'system' && typeof m.content === 'string' && m.content.startsWith(DIGEST_MARK));
}

export function compactMessages(messages: ChatMessage[], budget = DEFAULT_CONTEXT_CHARS): ChatMessage[] {
  if (transcriptChars(messages) <= budget) return messages;
  const keep = protectedRange(messages);
  const out = messages.map((m) => ({ ...m }));
  for (let i = 0; i < out.length && transcriptChars(out) > budget; i++) {
    if (keep.has(i) || out[i].role !== 'tool') continue;
    out[i] = { ...out[i], content: headstone(String(out[i].content ?? '')) };
  }
  return out;
}

export interface CompactResult {
  messages: ChatMessage[];
  /** Chars of tool output actually evicted this pass (0 = no compaction). */
  evictedChars: number;
}

/** Deterministic prune + tombstone; reports what was evicted so callers can
 *  feed it to a summarizer. */
export function compactWithEvictions(messages: ChatMessage[], budget = DEFAULT_CONTEXT_CHARS): CompactResult {
  if (transcriptChars(messages) <= budget) return { messages, evictedChars: 0 };
  const keep = protectedRange(messages);
  const out = messages.map((m) => ({ ...m }));
  let evicted = 0;
  for (let i = 0; i < out.length && transcriptChars(out) > budget; i++) {
    if (keep.has(i) || out[i].role !== 'tool') continue;
    evicted += out[i].content?.length ?? 0;
    out[i] = { ...out[i], content: headstone(String(out[i].content ?? '')) };
  }
  return { messages: out, evictedChars: evicted };
}

/** The most of what was evicted the summariser is shown on one pass, separators included; the rest waits for the passes after. The runner's digest prompt cuts what it is given at the same number, so nothing it is shown is lost there. */
export const DIGEST_BATCH_CHARS = 24_000;
const EVICTED_CUT = 4_000;
const BATCH_SEP = '\n---\n';

/**
 * What the rolling digest remembers between passes: the digest as it stands,
 * the outputs already taken as evicted, and those of them the summariser has
 * not been shown yet. The loop prunes the full transcript again on every turn,
 * so the transcript says nothing of what was handed over before - this does.
 */
export interface DigestState {
  /** the digest as it stands; null until the summariser has written one */
  body: string | null;
  /** the tool outputs already taken as evicted, by the message object */
  known: WeakSet<object>;
  /** evicted and not yet shown to the summariser, oldest first */
  waiting: string[];
}

export const createDigestState = (): DigestState => ({ body: null, known: new WeakSet(), waiting: [] });

/**
 * Compact with a rolling digest. The digest is ONE system note placed right
 * after the first user message (inside the protected head), so it survives
 * every future compaction. Each pass shows the summariser what was evicted
 * since the pass before - at most `DIGEST_BATCH_CHARS` of it, the rest on the
 * passes after - and the digest it wrote before, and merges the two. Summarizer
 * failures degrade silently to the deterministic prune (the digest stops
 * growing, and what it was to write waits for the next pass).
 *
 * `state` is what the digest remembers between passes. The loop keeps one from
 * turn to turn. Without one a pass knows only the transcript it is given: a
 * digest note already in it is the one merged, and every pruned output is
 * taken as newly evicted. Until 2026-12-16 the loop kept none, and the digest
 * never rolled: each turn the summariser was asked again, with no digest to
 * merge and with the same oldest slice of everything pruned so far.
 */
export async function compactWithDigest(
  messages: ChatMessage[],
  budget: number,
  summarize: (input: { previousDigest: string | null; evicted: string[] }) => Promise<ContextWrite>,
  state: DigestState = createDigestState(),
  /** told what each call of the summarizer spent, when the summarizer said: the loop counts it in the run's usage. Until 2026-12-16 a run's usage said nothing of these calls. */
  onSpend?: (spent: TokenUsage) => void,
): Promise<ChatMessage[]> {
  if (transcriptChars(messages) <= budget && state.body === null && !state.waiting.length) return messages;
  const { messages: pruned } = compactWithEvictions(messages, budget);
  const digestIdx = findDigest(pruned);
  // a digest that came in with the transcript is the one to merge when the state has none of its own
  const standing = state.body ?? (digestIdx >= 0 ? (pruned[digestIdx].content ?? '').slice(DIGEST_MARK.length).trim() : null);
  for (let i = 0; i < pruned.length; i++) {
    if (pruned[i].role !== 'tool' || !String(pruned[i].content ?? '').includes('pruned to fit budget')) continue;
    const original = messages[i];
    if (!original || original.content === pruned[i].content || state.known.has(original)) continue;
    state.known.add(original);
    state.waiting.push(String(original.content).slice(0, EVICTED_CUT));
  }
  const shown: string[] = [];
  let chars = 0;
  while (state.waiting.length && (shown.length === 0 || chars + BATCH_SEP.length + state.waiting[0]!.length <= DIGEST_BATCH_CHARS)) {
    const next = state.waiting.shift()!;
    chars += next.length + (shown.length ? BATCH_SEP.length : 0);
    shown.push(next);
  }
  let body = standing;
  if (shown.length) {
    try {
      const result = await summarize({ previousDigest: standing, evicted: shown });
      if (onSpend && typeof result !== 'string' && result.usage) onSpend(result.usage);
      const written = textOf(result).trim().slice(0, 12_000);
      // a summariser that says nothing leaves the digest that stands
      if (written) body = written;
    } catch {
      state.waiting.unshift(...shown); // summarizer down -> keep deterministic result; what it was to write waits for the next pass
    }
  }
  state.body = body;
  if (body === null) return pruned;
  const note: ChatMessage = { role: 'system', content: `${DIGEST_MARK}\n${body}` };
  if (digestIdx >= 0) {
    return pruned.map((m, i) => (i === digestIdx ? note : m));
  }
  // insert after the first user message (protected head)
  const firstUser = pruned.findIndex((m) => m.role === 'user');
  const at = firstUser >= 0 ? firstUser + 1 : pruned.length;
  return [...pruned.slice(0, at), note, ...pruned.slice(at)];
}
