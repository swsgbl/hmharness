/**
 * What one tool result may put into the transcript (window.ts, toolResultCap; loop.ts): never more
 * than MAX_TOOL_RESULT_CHARS, and under a small window never more than half the context budget. A
 * result larger than the budget could never be evicted down to fit while it is among the last
 * messages - under a window of 32,000 tokens the first real reading (2026-12-16) ended passes at as
 * much as 54,883 chars against a budget of 40,000. At the legacy budget of 160,000 chars nothing
 * changes.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contextBudgetChars, MAX_TOOL_RESULT_CHARS, toolResultCap } from '../window.ts';
import { ContextManager } from '../context-manager.ts';
import { runLoop } from '../loop.ts';
import type { ChatMessage } from '../types.ts';

const CUT = '\n...[truncated]';

test('toolResultCap: the 60,000 of before from a budget of 120,000 up, half the budget under that, and never nothing', () => {
  assert.equal(MAX_TOOL_RESULT_CHARS, 60_000);
  assert.deepEqual([160_000, 1_000_000, 120_000, 119_999, 80_000, 40_000].map(toolResultCap), [60_000, 60_000, 60_000, 59_999, 40_000, 20_000]);
  assert.equal(toolResultCap(contextBudgetChars(32_000)), 20_000, 'the window of the first real reading: the floor budget of 40,000 chars');
  assert.deepEqual([Number.NaN, 0, -1, Number.POSITIVE_INFINITY].map(toolResultCap), [60_000, 60_000, 60_000, 60_000], 'a budget that is not a positive number caps nothing new');
});

type Seen = { content: string; told: number; passes: number[] };

/** A run: the model asks one tool for `size` chars, `reads` times, one read a turn, and is done. Every read is another call (the dedup ring would answer a repeated read with a note). What the last tool message put into the transcript, what the loop told its observer, and how the passes ended. */
async function runReads(size: number, reads: number, over: Record<string, unknown>): Promise<Seen> {
  const tool = { name: 'big', description: 'a big read', parameters: { type: 'object' as const, properties: { n: { type: 'number' } }, required: ['n'] }, readOnly: true, async execute() { return { output: 'x'.repeat(size) }; } };
  const registry = { get: () => tool, toOpenAITools: () => [{ type: 'function' as const, function: { name: 'big', description: 'a big read', parameters: tool.parameters } }] };
  let asked = 0;
  let last: string | null = null;
  let told = 0;
  const passes: number[] = [];
  const chat = async (_p: unknown, messages: ChatMessage[]) => {
    const toolMessage = messages.findLast((m) => m.role === 'tool');
    last = toolMessage ? String(toolMessage.content) : null;
    if (asked >= reads) return { message: { role: 'assistant' as const, content: 'done' } };
    asked++;
    return { message: { role: 'assistant' as const, content: null, tool_calls: [{ id: `c${asked}`, type: 'function' as const, function: { name: 'big', arguments: JSON.stringify({ n: asked }) } }] } };
  };
  await runLoop({
    provider: { baseUrl: 'x', apiKey: 'k', model: 'm' }, registry: registry as never,
    messages: [{ role: 'user', content: 'read it' }], ctx: { cwd: '.', home: '.' }, chatImpl: chat as never,
    events: { onToolResult: (_n: string, output: string) => { told = output.length; }, onCompaction: (e: { charsAfter: number }) => { passes.push(e.charsAfter); } } as never,
    ...over,
  });
  return { content: last ?? '', told, passes };
}

test('at the legacy budget a result goes into the transcript whole up to the cap, and over it cut with a mark - the 60,000 of before', async () => {
  const whole = await runReads(60_000, 1, {});
  assert.deepEqual([whole.content.length, whole.told, whole.passes], [60_000, 60_000, []]);
  const cut = await runReads(70_000, 1, {});
  assert.deepEqual([cut.content.length, cut.content.slice(-CUT.length), cut.content.slice(0, 3), cut.told], [60_000 + CUT.length, CUT, 'xxx', 70_000], 'the observer is told the whole of it');
});

test('under a small window one result is at most half the budget - named by the caller, or come of the declared window - and within the cap it is whole', async () => {
  const named = await runReads(30_000, 1, { maxContextChars: 40_000 });
  assert.deepEqual([named.content.length, named.content.slice(-CUT.length), named.told], [20_000 + CUT.length, CUT, 30_000]);
  // declared on the provider: 16,000 tokens is the floor budget, 40,000 chars
  const declared = await runReads(30_000, 1, { provider: { baseUrl: 'x', apiKey: 'k', model: 'm', contextWindow: 16_000 } });
  assert.deepEqual([declared.content.length, declared.told], [20_000 + CUT.length, 30_000]);
  const within = await runReads(20_000, 1, { maxContextChars: 40_000 });
  assert.deepEqual([within.content.length, within.content.includes(CUT)], [20_000, false]);
  // a budget that is not a positive number keeps the most there was
  const odd = await runReads(30_000, 1, { maxContextChars: Number.NaN });
  assert.equal(odd.content.length, 30_000);
  const zero = await runReads(30_000, 1, { maxContextChars: 0 });
  assert.equal(zero.content.length, 30_000);
});

test('and so a pass under a small budget can end under it: the newest result is no larger than half the budget', async () => {
  // six turns of one read of 50,000 chars, under the floor budget, with the second manager: the whole of a cut result goes into the store, and the note says how the rest is fetched
  const small = await runReads(50_000, 6, { maxContextChars: 40_000, contextManager: new ContextManager({ handoffMinEvictedChars: 0 }, async () => 'HANDOFF') });
  assert.ok(small.passes.length >= 2, `${small.passes.length} pass(es)`);
  assert.deepEqual([small.content.slice(0, 20_000), small.told], ['x'.repeat(20_000), 50_000], 'the newest one is cut at half the budget');
  assert.match(small.content.slice(20_000), /^\n\.\.\.\[30000 of 50000 chars cut to fit the window; the rest: recall_context with id \d+, offset 20000\]$/, 'and its note says how much went, and how the rest is fetched');
  assert.ok(small.passes.every((n) => n <= 40_000), `every pass ends at or under the budget: ${small.passes.join(', ')}`);
});
