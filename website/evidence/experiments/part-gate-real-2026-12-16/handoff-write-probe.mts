/**
 * Where the time of a handoff write goes (2026-12-16).
 *
 * The first real reading under a small window showed the passes that write a handoff taking one to
 * seven minutes each, and 71 to 80 percent of three runs' wall time. This probe asks the same model
 * one handoff question five ways and measures - time to the first token, time in all, how many
 * characters of hidden reasoning, how many of handoff - so that what makes the write slow is read,
 * not guessed. No task is run and nothing is written anywhere but this log: the evicted text is the
 * first 20,000 characters of a source file of this repository, the previous handoff is made up here.
 * Numbers only are printed; the key is read from the providers file and never printed.
 *
 *   node --import tsx .audit/selfevo/handoff-write-probe.mts <providers.json> <provider> <model>
 */
import { readFileSync } from 'node:fs';
import { handoffPrompt } from '../../packages/kernel/src/context-manager.ts';

const [providersFile, providerName, model] = process.argv.slice(2);
if (!providersFile || !providerName || !model) {
  console.error('usage: handoff-write-probe.mts <providers.json> <provider> <model>');
  process.exit(2);
}
const named = (JSON.parse(readFileSync(providersFile, 'utf8')) as Record<string, { baseUrl: string; apiKey: string }>)[providerName];
if (!named) { console.error(`no provider named ${providerName} in the file`); process.exit(2); }

const evicted = readFileSync('packages/kernel/src/loop.ts', 'utf8').slice(0, 20_000);
const lines: string[] = [];
for (let i = 0; lines.join('\n').length < 8_000; i++) {
  lines.push(`- Item ${i}: the probe in microvm.ts reads the same value twice; decided to keep the first read because the second can be stale; verified by a unit test that is not written yet.`);
}
const previous = lines.join('\n').slice(0, 8_000);

const MERGE = handoffPrompt({ previous, evicted: [{ id: 12, content: evicted }] });
const APPEND_SYSTEM = 'You add one section to the handoff of a long-running agent: what a fresh instance needs in order to continue the work without reading the whole transcript again. Write only about the outputs listed below - what they establish, what is still open - as short bullets, at most 1,200 characters in all. Keep names exactly as they appear. Do not repeat what an earlier section says. Write nothing else.';
const APPEND = { system: APPEND_SYSTEM, user: `OUTPUTS REMOVED FROM THE CONVERSATION, oldest first (#N is the number the agent can fetch back):\n--- #12\n${evicted}` };

const base = (baseUrl: string): string => (/\/v\d+$/.test(baseUrl.replace(/\/+$/, '')) ? `${baseUrl.replace(/\/+$/, '')}/chat/completions` : `${baseUrl.replace(/\/+$/, '')}/v1/chat/completions`);

async function ask(messages: Array<{ role: string; content: string }>, extra: Record<string, unknown>): Promise<Record<string, unknown>> {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10 * 60_000);
  let ttft: number | null = null;
  let reasoning = 0, content = 0;
  let finish: string | null = null;
  let usage: unknown = null;
  let status = 0;
  try {
    const res = await fetch(base(named.baseUrl), {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${named.apiKey}` },
      body: JSON.stringify({ model, messages, stream: true, stream_options: { include_usage: true }, ...extra }),
      signal: controller.signal,
    });
    status = res.status;
    if (!res.ok) {
      const text = await res.text();
      return { status, error: text.replace(/\s+/g, ' ').slice(0, 160), ms: Date.now() - started };
    }
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (ttft === null) ttft = Date.now() - started;
      buffer += decoder.decode(value, { stream: true });
      let at: number;
      while ((at = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, at).trim();
        buffer = buffer.slice(at + 1);
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (payload === '[DONE]') continue;
        try {
          const chunk = JSON.parse(payload) as { choices?: Array<{ delta?: { reasoning_content?: string; reasoning?: string; content?: string }; finish_reason?: string | null }>; usage?: unknown };
          const delta = chunk.choices?.[0]?.delta;
          if (typeof delta?.reasoning_content === 'string') reasoning += delta.reasoning_content.length;
          if (typeof delta?.reasoning === 'string') reasoning += delta.reasoning.length;
          if (typeof delta?.content === 'string') content += delta.content.length;
          if (chunk.choices?.[0]?.finish_reason) finish = chunk.choices[0].finish_reason;
          if (chunk.usage) usage = chunk.usage;
        } catch { /* not JSON: ignored */ }
      }
    }
  } catch (err) {
    return { status, error: `request failed: ${err instanceof Error ? err.name : 'error'}`, ms: Date.now() - started, ttftMs: ttft, reasoningChars: reasoning, contentChars: content };
  } finally { clearTimeout(timer); }
  return { status, ttftMs: ttft, ms: Date.now() - started, reasoningChars: reasoning, contentChars: content, finish, usage };
}

const say = (name: string, r: Record<string, unknown>): void => console.log(JSON.stringify({ name, ...r }));

console.log(JSON.stringify({ model, evictedChars: evicted.length, previousHandoffChars: previous.length, mergePromptChars: MERGE.system.length + MERGE.user.length, appendPromptChars: APPEND.system.length + APPEND.user.length }));
say('A the handoff as written today (merge with the previous one)', await ask([{ role: 'system', content: MERGE.system }, { role: 'user', content: MERGE.user }], {}));
say('A again', await ask([{ role: 'system', content: MERGE.system }, { role: 'user', content: MERGE.user }], {}));
say('B the same, thinking disabled in the request (DeepSeek convention)', await ask([{ role: 'system', content: MERGE.system }, { role: 'user', content: MERGE.user }], { thinking: { type: 'disabled' } }));
say('C the same, reasoning effort low', await ask([{ role: 'system', content: MERGE.system }, { role: 'user', content: MERGE.user }], { reasoning_effort: 'low' }));
say('D a section about the new output only, at most 1,200 characters', await ask([{ role: 'system', content: APPEND.system }, { role: 'user', content: APPEND.user }], {}));
say('E the section, thinking disabled', await ask([{ role: 'system', content: APPEND.system }, { role: 'user', content: APPEND.user }], { thinking: { type: 'disabled' } }));
