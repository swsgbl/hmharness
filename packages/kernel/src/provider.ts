/**
 * @hmharness/kernel - provider
 * OpenAI-compatible chat adapter. Works with any /v1/chat/completions
 * endpoint: zhipu GLM, OpenAI, OpenRouter, NVIDIA NIM, vLLM, Ollama, ...
 * Streaming (SSE) activates when onDelta is provided; reasoning deltas are
 * surfaced separately so frontends can show the model thinking. One retry on
 * transient 429/5xx before the stream starts; mid-stream failures surface.
 */
import type { ChatMessage, ProviderConfig } from './types.ts';
import { httpFetch, getReader, type TransportResponse } from './http-transport.ts';
import { deadlineSignal } from './deadline.ts';

export interface ChatResponse {
  message: ChatMessage;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  /** Why the model stopped, as the provider reports it: 'stop' (natural end),
   *  'length' (the output cap CUT the reply or a tool call's JSON mid-way),
   *  'content_filter', 'tool_calls', ... Absent when the provider reports none.
   *  Until 0.23.55 both parse paths dropped it, so a truncated reply reached
   *  every caller dressed as a complete one. */
  finishReason?: string;
}

/** What model calls spent, in the provider's tokens: of a run, or of the calls of one kind. */
export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
}

/** What one model call spent, counted as every call of a run is counted: what
 *  the provider reported, when it reported something; else the wire text over
 *  four. Many OpenAI-compatible gateways report no usage at all, and a count of
 *  zero is not a count. `promptChars` is the length of what was sent. */
export function countModelCall(response: ChatResponse, promptChars: number): TokenUsage {
  const reported = response.usage;
  if (reported && (reported.prompt_tokens || reported.completion_tokens)) {
    return { promptTokens: reported.prompt_tokens ?? 0, completionTokens: reported.completion_tokens ?? 0 };
  }
  const replyChars = (response.message.content?.length ?? 0)
    + (response.message.tool_calls ?? []).reduce((n, c) => n + c.function.arguments.length, 0);
  return { promptTokens: Math.ceil(promptChars / 4), completionTokens: Math.ceil(replyChars / 4) };
}

export type DeltaKind = 'text' | 'reasoning' | 'reset';

/** Transient failures worth retrying. `terminated` is undici's TypeError for
 *  a socket cut mid-body (gateway dropped a long stream, proxy reset, server
 *  restart) - the case that used to kill the whole task with a raw
 *  `TypeError: terminated` because it matched none of the old patterns. */
const TRANSIENT_RE = /abort|terminated|fetch failed|ECONN|EAI_AGAIN|ENOTFOUND|ETIMEDOUT|timeout|socket hang up|other side closed|premature close|UND_ERR|EPIPE|no response body/i;

/** Human hint for the failure classes users actually hit. */
function transientHint(msg: string): string {
  if (/terminated|socket hang up|other side closed|premature close/i.test(msg)) {
    return ' - the connection was cut mid-response (gateway dropped a long stream or a proxy reset it)';
  }
  if (/abort|timeout/i.test(msg)) return ' - the provider stopped sending data (idle/timeout)';
  if (/fetch failed|ECONN|EAI_AGAIN|ENOTFOUND|UND_ERR/i.test(msg)) return ' - the provider endpoint was unreachable (network/DNS)';
  return '';
}

/** Permanent provider-side auth/payment failures: 401 (bad key), 402
 *  (balance exhausted), 403 (forbidden). These fail EVERY subsequent task
 *  identically, so task queues must stop draining when one lands - burning
 *  the whole queue into the same 402 marks N tasks failed for one unpaid
 *  bill. Frontends keep the queued items and let the user fix the cause.
 *  Matches both throw shapes: the direct `provider: HTTP 402: ...` and the
 *  retry-exhaustion wrapper `provider: failed after N attempts (...): HTTP
 *  402 ...`; the `provider:` anchor keeps unrelated tool errors out. */
export function isProviderAuthError(msg: string): boolean {
  return /provider:[\s\S]*HTTP 40[123]\b/.test(msg);
}

/** Parse a Retry-After header into a delay in ms (MDN: exactly two legal
 *  forms - delta-seconds or HTTP-date), clamped to [0, 120s]. Returns 0 when
 *  absent/illegal (caller falls back to exponential backoff). Deliberately
 *  does NOT read x-ratelimit-reset: that header is an epoch timestamp in the
 *  wild, which naive Number() parsing turned into a ~1.7e12 ms setTimeout
 *  that overflowed and fired immediately - a retry storm. */
export function parseRetryAfterMs(raw: string | null | undefined, maxMs = 120_000): number {
  if (!raw) return 0;
  const v = raw.trim();
  if (/^\d{1,10}$/.test(v)) return Math.min(maxMs, Number(v) * 1000);
  const at = Date.parse(v);
  if (!Number.isNaN(at)) return Math.min(maxMs, Math.max(0, at - Date.now()));
  return 0;
}

export interface ChatOptions {
  timeoutMs?: number;
  /** External cancellation (web /api/interrupt, TUI Esc): pierces the
   *  in-flight fetch AND its stream reader. Without this link a hung call -
   *  e.g. a keep-alive-only SSE stream that bumps the idle guard forever -
   *  ignores the abort and holds the session busy until timeoutMs x retries
   *  (the 2026-10-26 stuck-executor field reports). A user abort is never
   *  retried: intent outranks the resilience loop. */
  signal?: AbortSignal;
  /** Streaming callback; presence switches the request to stream:true.
   *  kind 'reset' carries an empty chunk and means: the previous attempt died
   *  mid-stream and is being retried - discard what you streamed for it. */
  onDelta?(kind: DeltaKind, chunk: string): void;
  /** Retry policy for transient failures. Defaults: 6 attempts, 3s base with
   *  exponential backoff and jitter, capped at 60s per wait. */
  retry?: { attempts?: number; baseMs?: number };
}

export async function chat(
  cfg: ProviderConfig,
  messages: ChatMessage[],
  tools?: unknown[],
  opts: ChatOptions = {},
): Promise<ChatResponse> {
  const streaming = typeof opts.onDelta === 'function';
  // Native image attachments (multimodal chat, 2026-10-22): a user message
  // carrying `images` becomes OpenAI image_url content parts on the wire -
  // the model sees the actual image. `content` stays plain text everywhere
  // else (transcript/compaction/preview); the transformation is wire-only.
  const wire = messages.map((m) =>
    m.role === 'user' && m.images && m.images.length > 0
      ? {
          role: m.role,
          content: [
            ...(m.content ? [{ type: 'text', text: m.content }] : []),
            ...m.images.map((url) => ({ type: 'image_url', image_url: { url } })),
          ],
        }
      : { role: m.role, content: m.content, ...(m.tool_calls ? { tool_calls: m.tool_calls } : {}), ...(m.tool_call_id ? { tool_call_id: m.tool_call_id } : {}), ...(m.name ? { name: m.name } : {}) },
  );
  const body: Record<string, unknown> = { model: cfg.model, messages: wire };
  if (tools && tools.length > 0) body.tools = tools;
  if (streaming) {
    body.stream = true;
    body.stream_options = { include_usage: true };
  }

  // auth scheme: standard Bearer, or a custom header (some gateways such as
  // freellmapi only accept X-Api-Key). If Bearer gets a 401 we silently
  // renegotiate once with X-Api-Key - misconfigured gateways then just work.
  const mkHeaders = (scheme: 'bearer' | 'xapikey' | string) =>
    scheme === 'bearer'
      ? { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` }
      : { 'Content-Type': 'application/json', [typeof scheme === 'string' ? scheme : 'X-Api-Key']: cfg.apiKey };
  let authScheme: string = cfg.authHeader ?? 'bearer';

  let lastError = '';
  // Resilient retry: exponential backoff with jitter, up to 6 attempts
  // (Codex-style fire-and-forget: network hiccups, 429s, provider restarts,
  // and mid-stream socket cuts should NEVER kill a long-running task).
  const MAX_RETRIES = opts.retry?.attempts ?? 6;
  const BASE_MS = opts.retry?.baseMs ?? 3000;
  const external = opts.signal;
  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    // user cancellation outranks resilience: never start (or retry) after abort
    if (external?.aborted) throw new Error('provider: request aborted (external signal)');
    // A backoff waits BETWEEN attempts only: after the last one there is
    // nothing left to wait for. It used to sleep once more anyway - up to 62 s
    // of nothing before the caller heard the failure (measured 2026-11-27: a
    // call to an unreachable endpoint took 158.7 s where the policy sums to
    // about 95 s).
    const moreAttempts = attempt + 1 < MAX_RETRIES;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? cfg.timeoutMs ?? 120_000);
    // the external signal links into this attempt's controller so the abort
    // pierces the in-flight fetch and its stream reader, not just turn
    // boundaries (a hung stream otherwise outlives the idle guard)
    const onExternalAbort = () => ctrl.abort();
    if (external) external.addEventListener('abort', onExternalAbort, { once: true });
    // Did this attempt stream anything to the UI before dying? A mid-stream
    // cut leaves partial deltas on screen; retrying would duplicate them, so
    // clients are told to drop the partial block first (DeltaKind 'reset').
    let emitted = false;
    const emit: typeof opts.onDelta = streaming
      ? (kind, chunk) => { if (kind !== 'reset') emitted = true; opts.onDelta!(kind, chunk); }
      : undefined;
    try {
      // httpFetch: native fetch, or the node:http fallback when fetch is
      // unusable (jitless board builds compile out WebAssembly and undici
      // dies with "fetch failed WebAssembly is not defined" on every call)
      const res = await httpFetch(endpoint(cfg.baseUrl), {
        method: 'POST',
        headers: mkHeaders(authScheme),
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      if (res.status === 429) {
        // Retry-After per RFC/MDN has two legal forms: delta-seconds ("120")
        // or HTTP-date ("Wed, 21 Oct 2015 07:28:00 GMT"). See
        // parseRetryAfterMs for why x-ratelimit-reset is deliberately ignored.
        const delay = parseRetryAfterMs(res.headers.get('retry-after')) || Math.min(30_000, 2000 * Math.pow(2, attempt));
        lastError = `HTTP 429 (rate limited): ${(await res.text()).slice(0, 200)}`;
        if (moreAttempts) await sleep(delay + Math.random() * 1000); // jitter
        continue;
      }
      if (res.status >= 500) {
        const delay = Math.min(30_000, 2000 * Math.pow(2, attempt));
        lastError = `HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`;
        if (moreAttempts) await sleep(delay + Math.random() * 1000);
        continue;
      }
      if (res.status === 401 && !cfg.authHeader && authScheme === 'bearer' && cfg.apiKey) {
        authScheme = 'X-Api-Key';
        lastError = 'renegotiating auth: Bearer rejected, retrying with X-Api-Key';
        continue;
      }
      if (!res.ok) {
        throw new Error(`provider: HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
      }
      if (streaming) {
        clearTimeout(timer);
        return await consumeStream(res, emit!);
      }
      const data = (await res.json()) as any;
      const choice = data.choices?.[0];
      if (!choice) throw new Error('provider: response had no choices');
      return {
        message: {
          role: 'assistant',
          content: choice.message?.content ?? null,
          ...(choice.message?.tool_calls ? { tool_calls: choice.message.tool_calls } : {}),
        },
        usage: data.usage,
        ...(choice.finish_reason ? { finishReason: String(choice.finish_reason) } : {}),
      };
    } catch (err) {
      lastError = String(err);
      // the caller cancelled: fail now, never retry (a follow-up attempt
      // would only hang the session again against the user's intent)
      if (external?.aborted) throw new Error(`provider: request aborted (external signal): ${lastError.slice(0, 120)}`);
      // transient (network, timeout, connection reset, mid-stream cut): retry
      if (TRANSIENT_RE.test(lastError)) {
        // the attempt already painted partial text: tell clients to drop it so
        // the retry does not append a second copy of the same answer
        if (emitted) opts.onDelta?.('reset', '');
        const delay = Math.min(60_000, BASE_MS * Math.pow(2, attempt));
        if (moreAttempts) await sleep(delay + Math.random() * Math.min(2000, BASE_MS));
        continue;
      }
      throw err; // permanent error (bad JSON, logic error): don't retry
    } finally {
      if (external) external.removeEventListener('abort', onExternalAbort);
      clearTimeout(timer);
    }
  }
  throw new Error(`provider: failed after ${MAX_RETRIES} attempts (${cfg.baseUrl}): ${lastError}${transientHint(lastError)}`);
}

/** Assemble a ChatResponse from an SSE stream, emitting deltas as they land. */
async function consumeStream(
  res: TransportResponse,
  onDelta: (kind: DeltaKind, chunk: string) => void,
): Promise<ChatResponse> {
  // getReader: the fetch body's own reader, or the node-stream adapter -
  // identical shape either way, so this pump never knows the transport
  const reader = getReader(res);
  const decoder = new TextDecoder();
  let buf = '';
  let text = '';
  let reasoning = '';
  let usage: ChatResponse['usage'];
  let finishReason: string | undefined;
  // tool_calls accumulate across deltas, keyed by their index in the stream.
  const calls = new Map<number, { id: string; type: 'function'; function: { name: string; arguments: string } }>();
  // Idle guard rather than a total cap: generation length is unbounded.
  const idleCtrl = new AbortController();
  let idleTimer = setTimeout(() => idleCtrl.abort(), 180_000);
  const bumpIdle = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => idleCtrl.abort(), 180_000);
  };
  const idlePromise = new Promise<never>((_, reject) => {
    idleCtrl.signal.addEventListener('abort', () => reject(new Error('provider: stream idle timeout')), { once: true });
  });
  const pump = async (): Promise<void> => {
    for (;;) {
      const { done, value } = await Promise.race([reader.read(), idlePromise]);
      if (done) return;
      bumpIdle();
      buf += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (!data || data === '[DONE]') continue;
        let chunk: any;
        try {
          chunk = JSON.parse(data);
        } catch {
          continue; // keep-alive comment or malformed line
        }
        if (chunk.usage) usage = chunk.usage;
        // the reason rides the LAST choice - usually one whose delta is empty,
        // so it has to be read before the empty-delta skip below
        const reason = chunk.choices?.[0]?.finish_reason;
        if (reason) finishReason = String(reason);
        const delta = chunk.choices?.[0]?.delta;
        if (!delta) continue;
        if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
          reasoning += delta.reasoning_content;
          onDelta('reasoning', delta.reasoning_content);
        } else if (typeof delta.reasoning === 'string' && delta.reasoning) {
          reasoning += delta.reasoning;
          onDelta('reasoning', delta.reasoning);
        }
        if (typeof delta.content === 'string' && delta.content) {
          text += delta.content;
          onDelta('text', delta.content);
        }
        if (Array.isArray(delta.tool_calls)) {
          for (const tc of delta.tool_calls) {
            const idx = tc.index ?? 0;
            const cur = calls.get(idx) ?? { id: '', type: 'function' as const, function: { name: '', arguments: '' } };
            if (tc.id) cur.id = tc.id;
            if (tc.function?.name) cur.function.name += tc.function.name;
            if (tc.function?.arguments) cur.function.arguments += tc.function.arguments;
            calls.set(idx, cur);
          }
        }
      }
    }
  };
  try {
    await pump();
  } finally {
    clearTimeout(idleTimer);
    // Cancel the body rather than releaseLock(): when the idle guard won the
    // race, reader.read() is still outstanding and releaseLock() throws
    // "Cannot release a readable stream reader..." - which would REPLACE the
    // real error (a mid-stream cut / idle timeout) with a meaningless one.
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  const ordered = [...calls.entries()].sort((a, b) => a[0] - b[0]).map(([, c]) => c);
  return {
    message: {
      role: 'assistant',
      content: text || null,
      ...(ordered.length > 0 ? { tool_calls: ordered } : {}),
    },
    usage,
    ...(finishReason ? { finishReason } : {}),
  };
}

/** Accept bases with any /vN suffix (v1 OpenAI convention, v4 zhipu coding
 *  plan: open.bigmodel.cn/api/coding/paas/v4) or none at all. */
export function endpoint(baseUrl: string): string {
  const b = baseUrl.replace(/\/+$/, '');
  return /\/v\d+$/.test(b) ? `${b}/chat/completions` : `${b}/v1/chat/completions`;
}

/**
 * Single multimodal call: text prompt + one image (data URL). Used by the
 * see_image tool; deliberately separate from chat() so the streaming path
 * stays boring. Non-streaming, one retry, hard timeout.
 */
export async function chatVision(
  cfg: ProviderConfig,
  prompt: string,
  imageDataUrl: string,
  opts: { timeoutMs?: number; maxTokens?: number } = {},
): Promise<string> {
  const body = {
    model: cfg.model,
    max_tokens: opts.maxTokens ?? 800,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: prompt },
          { type: 'image_url', image_url: { url: imageDataUrl } },
        ],
      },
    ],
  };
  let lastError = '';
  // same auth negotiation as chat(): explicit header, Bearer, then X-Api-Key
  let vAuth: string = cfg.authHeader ?? 'bearer';
  for (let attempt = 0; attempt < 2; attempt++) {
    // one deadline per attempt, nothing to clear in a finally; a timeout now
    // surfaces as TimeoutError ("...aborted due to timeout") instead of AbortError
    const signal = deadlineSignal(opts.timeoutMs ?? cfg.timeoutMs ?? 120_000);
    try {
      const vHeaders = vAuth === 'bearer'
        ? { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` }
        : { 'Content-Type': 'application/json', [vAuth]: cfg.apiKey };
      const res = await httpFetch(endpoint(cfg.baseUrl), {
        method: 'POST',
        headers: vHeaders,
        body: JSON.stringify(body),
        signal,
      });
      if (res.status === 401 && !cfg.authHeader && vAuth === 'bearer' && cfg.apiKey) {
        vAuth = 'X-Api-Key';
        attempt--;
        continue;
      }
      if (res.status === 429 || res.status >= 500) {
        lastError = `HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`;
        if (attempt + 1 < 2) await sleep(1500 * (attempt + 1));
        continue;
      }
      if (!res.ok) throw new Error(`provider: HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
      const data = (await res.json()) as any;
      const text = data.choices?.[0]?.message?.content;
      if (typeof text !== 'string') throw new Error('provider: vision response had no content');
      return text;
    } catch (err) {
      lastError = String(err);
      if (!/abort|fetch failed|ECONN|timeout/i.test(lastError)) throw err;
      if (attempt + 1 < 2) await sleep(1500 * (attempt + 1));
    }
  }
  throw new Error(`provider: vision call failed after retry (${cfg.baseUrl}): ${lastError}`);
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
