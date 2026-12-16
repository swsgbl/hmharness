import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compactMessages, compactWithDigest, compactWithEvictions, transcriptChars, createDigestState, DIGEST_BATCH_CHARS, DEFAULT_CONTEXT_CHARS, DIGEST_MARK } from '../context.ts';
import { contextWindowFor, contextBudgetChars, adaptiveContextChars } from '../window.ts';
import { runLoop } from '../loop.ts';
import type { ChatMessage } from '../types.ts';

const mk = (role: ChatMessage['role'], content: string): ChatMessage => ({ role, content });

test('compactMessages: no-op under budget', () => {
  const msgs = [mk('system', 'sys'), mk('user', 'task')];
  const out = compactMessages(msgs, 1000);
  assert.equal(out.length, 2);
  assert.equal(out[0].content, 'sys');
});

test('compactMessages: prunes oldest tool outputs, protects opening and tail', () => {
  const msgs: ChatMessage[] = [
    mk('system', 'sys'),
    mk('user', 'task'),
    mk('assistant', 'call'),
    ...Array.from({ length: 30 }, (_, i) => mk('tool', 'x'.repeat(1000) + i)),
    mk('assistant', 'tail-answer'),
  ];
  const out = compactMessages(msgs, 8000);
  assert.equal(out[0].content, 'sys');
  assert.equal(out[1].content, 'task');
  assert.equal(out[out.length - 1].content, 'tail-answer');
  const pruned = out.filter((m) => (m.content ?? '').includes('pruned to fit budget')).length;
  // tools at idx 3..25 (23 of them) pruned; the last 8 messages (7 tools + tail) stay protected
  assert.equal(pruned, 23);
  assert.ok(transcriptChars(out) < transcriptChars(msgs));
});

test('default budget is sane', () => {
  assert.ok(DEFAULT_CONTEXT_CHARS >= 50_000);
});

import { resolveProvider, type HmhConfig } from '../types.ts';

/* -------- model-aware context engineering (window registry + budgets) -------- */

test('contextWindowFor: explicit config wins, registry matches, unknown is null', () => {
  assert.deepEqual(contextWindowFor({ model: 'whatever', contextWindow: 300_000 }), { windowTokens: 300_000, source: 'config' });
  assert.equal(contextWindowFor({ model: 'glm-5.3' }).windowTokens, 131_072);
  assert.equal(contextWindowFor({ model: 'deepseek-chat' }).windowTokens, 128_000);
  assert.equal(contextWindowFor({ model: 'claude-sonnet-4-5' }).windowTokens, 200_000);
  assert.equal(contextWindowFor({ model: 'qwen3-max' }).windowTokens, 131_072);
  assert.deepEqual(contextWindowFor({ model: 'totally-unknown-model' }), { windowTokens: null, source: 'unknown' });
});

test('contextBudgetChars: 128K window keeps the legacy default; scales up, clamped both ends', () => {
  assert.equal(contextBudgetChars(null), 160_000, 'unknown model -> legacy fixed budget, behaviour unchanged');
  assert.equal(contextBudgetChars(131_072), Math.round(131_072 * 2.5 * 0.5), 'glm-class window scales');
  assert.equal(contextBudgetChars(200_000), 250_000);
  assert.equal(contextBudgetChars(1_000_000), 1_000_000, 'capped even on 1M windows');
  assert.equal(contextBudgetChars(8_000), 40_000, 'small windows never go below the floor');
});

test('adaptiveContextChars: provider -> budget in one call', () => {
  assert.equal(adaptiveContextChars({ model: 'glm-5.3' }), Math.round(131_072 * 1.25));
  assert.equal(adaptiveContextChars({ model: 'mystery' }), 160_000);
  assert.equal(adaptiveContextChars({ model: 'mystery', contextWindow: 200_000 }), 250_000);
});

test('adaptiveMaxTurns: scales with window, floor 25, cap 80', async () => {
  const { adaptiveMaxTurns } = await import('../window.ts');
  // unknown model -> legacy budget 160K -> 40 turns
  assert.equal(adaptiveMaxTurns({ model: 'mystery' }), 40);
  // glm-class 131K window -> 163K budget -> 40 turns
  assert.equal(adaptiveMaxTurns({ model: 'glm-5.3' }), 40);
  // claude 200K -> 250K budget -> 62 turns
  assert.equal(adaptiveMaxTurns({ model: 'claude-sonnet' }), 62);
  // gemini 1M -> 1M budget (capped) -> 80 turns
  assert.equal(adaptiveMaxTurns({ model: 'gemini-pro' }), 80);
  // small window 8K -> 40K budget (floor) -> 25 turns minimum
  assert.equal(adaptiveMaxTurns({ model: 'tiny', contextWindow: 8_000 }), 25);
});

/* -------- rolling digest -------- */

test('compactWithDigest: evicted content becomes a persistent digest note; second pass MERGES it', async () => {
  const msgs: ChatMessage[] = [
    mk('system', 'sys'),
    mk('user', 'task'),
    ...Array.from({ length: 30 }, (_, i) => mk('tool', 'build log ' + i + ': ' + 'x'.repeat(1000))),
    mk('assistant', 'tail-answer'),
  ];
  const seen: Array<{ previousDigest: string | null; evicted: string[] }> = [];
  const summarize = async (input: { previousDigest: string | null; evicted: string[] }) => {
    seen.push(input);
    return input.previousDigest ? 'merged digest v2' : 'digest v1';
  };
  const first = await compactWithDigest(msgs, 8000, summarize);
  // digest note exists, right after the first user message, inside the protected head
  const digestIdx = first.findIndex((m) => m.role === 'system' && (m.content ?? '').startsWith(DIGEST_MARK));
  assert.ok(digestIdx === 2, 'digest sits directly after system+user');
  assert.match(first[digestIdx].content ?? '', /digest v1/);
  assert.ok(seen[0].evicted.length > 0 && seen[0].evicted[0].includes('build log 0'), 'evicted text reached the summarizer');
  assert.equal(seen[0].previousDigest, null);

  // second compaction pass over a GROWN transcript (the realistic case: the
  // conversation keeps going after a compaction): previous digest is merged,
  // the note is replaced, not duplicated
  const grown: ChatMessage[] = [
    ...first,
    ...Array.from({ length: 15 }, (_, i) => mk('tool', 'second wave ' + i + ': ' + 'y'.repeat(1000))),
    mk('assistant', 'tail-2'),
  ];
  const second = await compactWithDigest(grown, 8000, summarize);
  const digests = second.filter((m) => (m.content ?? '').startsWith(DIGEST_MARK));
  assert.equal(digests.length, 1, 'exactly one digest note - replaced, not appended');
  assert.match(digests[0].content ?? '', /digest v2/);
  assert.equal(seen[1].previousDigest, 'digest v1', 'previous digest was passed back for merging');
});

test('compactWithDigest: summarizer failure degrades to the deterministic prune', async () => {
  const msgs: ChatMessage[] = [
    mk('system', 'sys'),
    mk('user', 'task'),
    ...Array.from({ length: 30 }, () => mk('tool', 'y'.repeat(1000))),
    mk('assistant', 'tail'),
  ];
  const out = await compactWithDigest(msgs, 8000, async () => { throw new Error('summarizer down'); });
  const baseline = compactWithEvictions(msgs, 8000).messages;
  assert.deepEqual(out, baseline, 'no digest, identical to legacy behaviour');
  assert.equal(out.filter((m) => (m.content ?? '').startsWith(DIGEST_MARK)).length, 0);
});

test('compactWithDigest: under budget = no-op, summarizer never called', async () => {
  let calls = 0;
  const out = await compactWithDigest([mk('system', 's'), mk('user', 'hi')], 10_000, async () => { calls++; return 'x'; });
  assert.equal(calls, 0);
  assert.equal(out.length, 2);
});

/* -------- the digest that rolls from a state kept between passes (2026-12-16) --------
   The loop prunes the full transcript again on every turn and never feeds the
   compacted view back, so the second pass of the test above - a merge over the
   compacted transcript - was a shape the loop never had. These have it. */

type Seen = { previousDigest: string | null; evicted: string[] };
const recording = (): { seen: Seen[]; summarize: (input: Seen) => Promise<string> } => {
  const seen: Seen[] = [];
  return { seen, summarize: async (input) => { seen.push(input); return `digest ${seen.length}`; } };
};
/** how many outputs the prune to `budget` replaces */
const evictedBy = (messages: ChatMessage[], budget: number): number => {
  const { messages: pruned } = compactWithEvictions(messages, budget);
  return pruned.filter((m, i) => m.content !== messages[i]!.content).length;
};
const outputs = (from: number, count: number, mark: string, chars = 1_000): ChatMessage[] => Array.from({ length: count }, (_, i) => mk('tool', `${mark} ${from + i}: ` + 'x'.repeat(chars)));
const digestText = (messages: readonly ChatMessage[]): string[] => messages.filter((m) => String(m.content ?? '').startsWith(DIGEST_MARK)).map((m) => String(m.content).slice(DIGEST_MARK.length + 1));
const BUDGET = 14_000;

test('the digest rolls from a state kept between passes: the summariser is shown the digest it wrote before, and only what was evicted since', async () => {
  const { seen, summarize } = recording();
  const state = createDigestState();
  const working: ChatMessage[] = [mk('system', 'sys'), mk('user', 'task'), ...outputs(0, 20, 'log')];
  const first = await compactWithDigest(working, BUDGET, summarize, state);
  assert.equal(seen.length, 1);
  assert.equal(seen[0]!.previousDigest, null);
  assert.equal(seen[0]!.evicted.length, evictedBy(working, BUDGET));
  assert.deepEqual(digestText(first), ['digest 1']);
  // the loop's shape: the full transcript again, grown, never the compacted view
  working.push(...outputs(20, 6, 'log'));
  const second = await compactWithDigest(working, BUDGET, summarize, state);
  assert.equal(seen.length, 2);
  assert.equal(seen[1]!.previousDigest, 'digest 1', 'the digest it wrote before is what it merges');
  assert.equal(seen[1]!.evicted.length, evictedBy(working, BUDGET) - seen[0]!.evicted.length, 'and only what was evicted since');
  for (const text of seen[1]!.evicted) assert.ok(!seen[0]!.evicted.includes(text), 'nothing is shown twice');
  assert.deepEqual(digestText(second), ['digest 2']);
  // a pass that evicts nothing new asks nothing, and the digest that stands is in the view still
  const third = await compactWithDigest(working, BUDGET, summarize, state);
  assert.equal(seen.length, 2);
  assert.deepEqual(digestText(third), ['digest 2']);
});

test('without a state a pass knows only its transcript: every pruned output is taken as newly evicted, and nothing is merged', async () => {
  const { seen, summarize } = recording();
  const working: ChatMessage[] = [mk('system', 'sys'), mk('user', 'task'), ...outputs(0, 20, 'log')];
  await compactWithDigest(working, BUDGET, summarize);
  await compactWithDigest(working, BUDGET, summarize);
  assert.equal(seen[1]!.previousDigest, null);
  assert.deepEqual(seen[1]!.evicted, seen[0]!.evicted, 'the same outputs all over again - what the loop did on every turn until it kept a state');
});

test('what was evicted is shown a batch at a time: the rest waits for the passes after, and is merged then', async () => {
  const { seen, summarize } = recording();
  const state = createDigestState();
  const working: ChatMessage[] = [mk('system', 'sys'), mk('user', 'task'), ...outputs(0, 30, 'big', 4_000)];
  // twenty-two outputs go at once (the last eight stay), 4,000 chars each on the summariser's side: five to a batch
  const first = await compactWithDigest(working, 10_000, summarize, state);
  assert.deepEqual(seen[0]!.evicted.map((t) => t.slice(0, 5)), ['big 0', 'big 1', 'big 2', 'big 3', 'big 4']);
  assert.equal(seen[0]!.evicted.length * 4_000 <= DIGEST_BATCH_CHARS, true);
  assert.equal(state.waiting.length, 17, 'the rest waits');
  assert.deepEqual(digestText(first), ['digest 1']);
  // the same transcript again: nothing new was evicted, and the summariser is shown the next batch
  const second = await compactWithDigest(working, 10_000, summarize, state);
  assert.equal(seen.length, 2);
  assert.equal(seen[1]!.previousDigest, 'digest 1');
  assert.deepEqual(seen[1]!.evicted.map((t) => t.slice(0, 5)), ['big 5', 'big 6', 'big 7', 'big 8', 'big 9']);
  assert.deepEqual(digestText(second), ['digest 2']);
  assert.equal(state.waiting.length, 12);
});

test('a summariser that fails loses nothing: the next pass hands it the same outputs, with the digest that stands', async () => {
  let failing = true;
  const seen: Seen[] = [];
  const summarize = async (input: Seen): Promise<string> => { seen.push(input); if (failing) throw new Error('down'); return `digest ${seen.length}`; };
  const state = createDigestState();
  const working: ChatMessage[] = [mk('system', 'sys'), mk('user', 'task'), ...outputs(0, 20, 'log')];
  const first = await compactWithDigest(working, BUDGET, summarize, state);
  assert.deepEqual(digestText(first), [], 'the prune, as it is');
  failing = false;
  working.push(...outputs(20, 2, 'log'));
  const second = await compactWithDigest(working, BUDGET, summarize, state);
  assert.deepEqual(seen[1]!.evicted.slice(0, seen[0]!.evicted.length), seen[0]!.evicted, 'what it was to write comes first');
  assert.deepEqual(digestText(second), ['digest 2']);
  // a digest that stands is kept when a later pass fails
  failing = true;
  working.push(...outputs(22, 8, 'log'));
  const third = await compactWithDigest(working, BUDGET, summarize, state);
  assert.deepEqual(digestText(third), ['digest 2']);
});

test('a summariser that says nothing leaves the digest that stands', async () => {
  const { summarize } = recording();
  const state = createDigestState();
  const working: ChatMessage[] = [mk('system', 'sys'), mk('user', 'task'), ...outputs(0, 20, 'log')];
  await compactWithDigest(working, BUDGET, summarize, state);
  working.push(...outputs(20, 8, 'log'));
  const later = await compactWithDigest(working, BUDGET, async () => '', state);
  assert.deepEqual(digestText(later), ['digest 1']);
});

test('a transcript under the budget still carries the digest that stands', async () => {
  const { seen, summarize } = recording();
  const state = createDigestState();
  await compactWithDigest([mk('system', 'sys'), mk('user', 'task'), ...outputs(0, 20, 'log')], BUDGET, summarize, state);
  const small = await compactWithDigest([mk('system', 'sys'), mk('user', 'task'), ...outputs(0, 2, 'log')], BUDGET, summarize, state);
  assert.deepEqual(digestText(small), ['digest 1']);
  assert.equal(seen.length, 1, 'nothing new was evicted: the summariser was not asked');
});

test('runLoop: the digest rolls from turn to turn - the summariser merges from the second pass on, and the model is asked on the latest digest', async () => {
  const read = {
    name: 'read', description: 'read a file', parameters: { type: 'object' as const, properties: { n: { type: 'number' } }, required: ['n'] }, readOnly: true,
    async execute(args: { n: number }) { return { output: `FILE ${args.n}: ` + 'y'.repeat(1_500) }; },
  };
  const registry = { get: () => read, toOpenAITools: () => [{ type: 'function' as const, function: { name: 'read', description: 'read a file', parameters: read.parameters } }] };
  let reads = 0;
  const views: ChatMessage[][] = [];
  const chat = async (_p: unknown, messages: ChatMessage[]) => {
    views.push(messages.map((x) => ({ ...x })));
    if (reads >= 24) return { message: { role: 'assistant' as const, content: 'done' } };
    const tool_calls = Array.from({ length: 4 }, () => { reads++; return { id: `r${reads}`, type: 'function' as const, function: { name: 'read', arguments: JSON.stringify({ n: reads }) } }; });
    return { message: { role: 'assistant' as const, content: null, tool_calls } };
  };
  const seen: Array<{ previousDigest: string | null; files: string[] }> = [];
  await runLoop({
    provider: { baseUrl: 'x', apiKey: 'k', model: 'm' }, registry: registry as never,
    messages: [mk('system', 'sys'), mk('user', 'task')],
    ctx: { cwd: '.', home: '.' }, maxContextChars: 6_000, chatImpl: chat as never,
    summarizeContext: async (input) => { seen.push({ previousDigest: input.previousDigest, files: input.evicted.map((t) => /^FILE (\d+)/.exec(t)?.[1]!) }); return `digest ${seen.length}`; },
  });
  // four reads a turn, over the budget from the second turn: a pass a turn from the third, over what the turns before left evictable
  assert.equal(seen.length, 5, `${JSON.stringify(seen.map((s) => s.files))}`);
  assert.equal(seen[0]!.previousDigest, null);
  seen.forEach((s, i) => {
    if (i === 0) return;
    assert.equal(s.previousDigest, `digest ${i}`, 'merged with the digest before');
    for (const f of s.files) assert.ok(!seen.slice(0, i).some((t) => t.files.includes(f)), `FILE ${f} was shown twice`);
  });
  // every view from the first pass on carries one digest, the latest
  const withDigest = views.filter((v) => digestText(v).length > 0);
  assert.ok(withDigest.length >= 3);
  for (const v of withDigest) assert.equal(digestText(v).length, 1);
  assert.deepEqual(withDigest.map((v) => digestText(v)[0]), withDigest.map((_, i) => `digest ${i + 1}`));
});

test('runLoop: adaptive glm budget + rolling digest reach the model call', async () => {
  const seen: ChatMessage[][] = [];
  const chatImpl = (async (_p: unknown, messages: ChatMessage[]) => {
    seen.push(messages);
    return { message: { role: 'assistant' as const, content: 'done' } };
  }) as unknown as typeof import('../provider.ts')['chat'];
  const registry = { toOpenAITools: () => [] } as never;
  const messages: ChatMessage[] = [
    mk('system', 'sys'),
    mk('user', 'big task'),
    ...Array.from({ length: 30 }, () => mk('tool', 'z'.repeat(8000))),
    mk('assistant', 'tail'),
  ]; // ~240k chars -> over the glm-class adaptive budget (163_840)
  await runLoop({
    provider: { baseUrl: 'http://x', apiKey: 'k', model: 'glm-5.3' },
    registry,
    messages,
    ctx: { cwd: '.', home: '.' },
    chatImpl,
    summarizeContext: async () => 'SUMMARY-OF-EVICTED',
  });
  assert.ok(seen.length >= 1);
  assert.ok(seen[0].some((m) => (m.content ?? '').startsWith(DIGEST_MARK)), 'model received the digest note');
  assert.ok(seen[0].some((m) => m.content === 'SUMMARY-OF-EVICTED' || (m.content ?? '').includes('SUMMARY-OF-EVICTED')));
});

test('resolveProvider: routing wins, falls back to legacy fields', () => {
  const base: HmhConfig = {
    provider: { baseUrl: 'http://legacy', apiKey: 'k', model: 'm' },
    vision: { baseUrl: 'http://legacy-v', apiKey: 'k', model: 'v' },
    maxTurns: 1,
  };
  assert.equal(resolveProvider(base, 'chat').baseUrl, 'http://legacy');
  assert.equal(resolveProvider(base, 'vision').baseUrl, 'http://legacy-v');
  const routed: HmhConfig = {
    ...base,
    providers: {
      strong: { baseUrl: 'http://strong', apiKey: 'k', model: 's' },
      eye: { baseUrl: 'http://eye', apiKey: 'k', model: 'e' },
    },
    routing: { chat: 'strong', vision: 'eye' },
  };
  assert.equal(resolveProvider(routed, 'chat').baseUrl, 'http://strong');
  assert.equal(resolveProvider(routed, 'vision').baseUrl, 'http://eye');
  assert.equal(resolveProvider(routed, 'evolve').baseUrl, 'http://strong'); // evolve/bench inherit the chat route
  assert.equal(resolveProvider(routed, 'bench').baseUrl, 'http://strong');
});

test('resolveProvider for the writes of the context manager: routed by name, else the chat route, else the provider - as for every purpose', () => {
  const base: HmhConfig = { provider: { baseUrl: 'http://legacy', apiKey: 'k', model: 'm' }, maxTurns: 1 };
  assert.equal(resolveProvider(base, 'context').baseUrl, 'http://legacy', 'no routing at all: the provider, as for chat');
  const routed: HmhConfig = {
    ...base,
    providers: { strong: { baseUrl: 'http://strong', apiKey: 'k', model: 's' }, quick: { baseUrl: 'http://quick', apiKey: 'k', model: 'q' } },
    routing: { chat: 'strong' },
  };
  assert.equal(resolveProvider(routed, 'context').baseUrl, 'http://strong', 'no route of its own: the chat route writes the handoff and the digest, as it did before the route existed');
  const own: HmhConfig = { ...routed, routing: { chat: 'strong', context: 'quick' } };
  assert.equal(resolveProvider(own, 'context').baseUrl, 'http://quick');
  assert.equal(resolveProvider(own, 'chat').baseUrl, 'http://strong', 'and the chat loop is where it was');
  // a name that is not among the providers stands as named: the chat route is not asked in its place, the provider is - as it is for every purpose
  assert.equal(resolveProvider({ ...routed, routing: { chat: 'strong', context: 'nowhere' } }, 'context').baseUrl, 'http://legacy');
  assert.equal(resolveProvider({ ...routed, routing: { chat: 'strong', evolve: 'nowhere' } }, 'evolve').baseUrl, 'http://legacy');
});
