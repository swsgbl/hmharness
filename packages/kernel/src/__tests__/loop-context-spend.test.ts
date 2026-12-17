import test from 'node:test';
import assert from 'node:assert/strict';
import { countModelCall, type TokenUsage } from '../provider.ts';
import { runLoop } from '../loop.ts';
import { ContextManager, type HandoffHook } from '../context-manager.ts';
import type { ChatMessage } from '../types.ts';

// What a run spends on its own context management - the calls that write a
// digest or a handoff - is part of what the run spends. Until 2026-12-16 those
// calls were made beside the loop and counted nowhere: the valve, its
// reminders and every reader of a run's tokens saw a smaller run than ran (on
// a real task under a small window a handoff was written on most turns).

// a glm-class window: the budget is 163,840 chars. A tool's answer reaches the
// model as 60,000 chars at most, so the budget is crossed by the third read.
const glmWindow = { baseUrl: 'x', apiKey: 'k', model: 'glm-5.3' };
const OWN = { prompt_tokens: 10, completion_tokens: 5 };
const read = (id: string): ChatMessage => ({ role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name: 'big', arguments: '{}' } }] });
/** a tool whose answer is `chars` wide */
const toolOf = (chars: number) => ({ name: 'big', description: 'big', parameters: { type: 'object' as const, properties: {} }, async execute() { return { output: 'x'.repeat(chars) }; } });
type Chat = (cfg: unknown, msgs: ChatMessage[]) => Promise<unknown>;
/** one run: a task, a model of the caller's, and the rest of the loop's options */
const runWith = (chars: number, chat: Chat, extra: Record<string, unknown>) => runLoop({
  provider: glmWindow, registry: { toOpenAITools: () => [], get: () => toolOf(chars) } as never,
  messages: [{ role: 'user', content: 'read' }], ctx: { cwd: '.', home: '.' }, chatImpl: chat as never, ...extra,
});
/** a model that calls `big` `times` times and then answers; every call of its own reported at OWN */
function modelThatReads(times: number): { chat: Chat; calls: () => number } {
  let calls = 0;
  const chat: Chat = async () => {
    calls++;
    return calls <= times ? { message: read(`c${calls}`), usage: OWN } : { message: { role: 'assistant' as const, content: 'done' }, usage: OWN };
  };
  return { chat, calls: () => calls };
}
/** a model that never answers, counting what it was asked on */
function runawayThatIsSeen(): { chat: Chat; asked: string[]; calls: () => number } {
  let calls = 0;
  const asked: string[] = [];
  const chat: Chat = async (_cfg, msgs) => {
    calls++;
    asked.push(msgs.map((m) => String(m.content ?? '')).join('\n'));
    return { message: read(`c${calls}`), usage: OWN };
  };
  return { chat, asked, calls: () => calls };
}
const SYSTEM = 'SYSTEM PROMPT: you are a careful agent.';
const TASK = 'migrate the config loader and keep every test green';
/** the system prompt, the task, and `n` read turns of 5,000 chars after it */
const transcript = (n: number, chars = 5_000): ChatMessage[] => [
  { role: 'system', content: SYSTEM }, { role: 'user', content: TASK },
  ...Array.from({ length: n }, (_, i) => [
    { role: 'assistant' as const, content: null, tool_calls: [{ id: `c${i}`, type: 'function' as const, function: { name: 'read_file', arguments: '{}' } }] },
    { role: 'tool' as const, tool_call_id: `c${i}`, name: 'read_file', content: `result ${i}: ` + 'x'.repeat(chars) },
  ]).flat(),
];
/** the numbers on the placeholders of `messages`, in order */
const placeholders = (messages: readonly ChatMessage[]): number[] => messages.flatMap((m) => {
  const hit = /^\[earlier tool output #(\d+),/.exec(String(m.content ?? ''));
  return hit ? [Number(hit[1])] : [];
});
const sum = (ns: number[]): number => ns.reduce((a, b) => a + b, 0);

test('a call is counted as the provider reported it, and as the wire text over four when the provider counted nothing', () => {
  const call = { role: 'assistant' as const, content: null, tool_calls: [{ id: 'c', type: 'function' as const, function: { name: 'read', arguments: 'abcd' } }] };
  assert.deepEqual(countModelCall({ message: call, usage: { prompt_tokens: 120, completion_tokens: 30 } }, 9_999), { promptTokens: 120, completionTokens: 30 }, 'what was reported stands, whatever the text measures');
  assert.deepEqual(countModelCall({ message: call, usage: { completion_tokens: 30 } }, 400), { promptTokens: 0, completionTokens: 30 }, 'half a report is a report');
  // 401 chars over four is 101; the reply is the four chars of the call's arguments
  assert.deepEqual(countModelCall({ message: call }, 401), { promptTokens: 101, completionTokens: 1 });
  assert.deepEqual(countModelCall({ message: call, usage: {} }, 401), { promptTokens: 101, completionTokens: 1 }, 'an empty usage block counts nothing');
  assert.deepEqual(countModelCall({ message: call, usage: { prompt_tokens: 0, completion_tokens: 0 } }, 401), { promptTokens: 101, completionTokens: 1 }, 'zeros are not a count');
  assert.deepEqual(countModelCall({ message: { role: 'assistant', content: 'hello' } }, 8), { promptTokens: 2, completionTokens: 2 });
});

test('through the second context manager: what the hook says its calls spent is in the run\'s usage, and told apart', async () => {
  const writes: number[] = [];
  const hook: HandoffHook = async ({ evicted }) => { writes.push(evicted.length); return { text: 'HANDOFF', usage: { promptTokens: 700 * evicted.length, completionTokens: 50 } }; };
  const { chat, calls } = modelThatReads(4);
  const r = await runWith(200_000, chat, { contextManager: new ContextManager({ handoffMinEvictedChars: 0 }, hook) });
  assert.equal(r.reason, 'final');
  assert.ok(writes.length >= 2, 'handoffs were written');
  assert.deepEqual(r.contextUsage, { promptTokens: 700 * sum(writes), completionTokens: 50 * writes.length });
  assert.deepEqual(r.usage, { promptTokens: 10 * calls() + 700 * sum(writes), completionTokens: 5 * calls() + 50 * writes.length }, 'the run\'s spend is its own calls and the writes, all of them, and nothing else');
});

test('a hook that says nothing about its calls leaves the count as it was', async () => {
  let writes = 0;
  const hook: HandoffHook = async () => `HANDOFF ${++writes}`;
  const { chat, calls } = modelThatReads(4);
  const r = await runWith(200_000, chat, { contextManager: new ContextManager({ handoffMinEvictedChars: 0 }, hook) });
  assert.ok(writes >= 2, 'handoffs were written all the same');
  assert.deepEqual(r.contextUsage, { promptTokens: 0, completionTokens: 0 });
  assert.deepEqual(r.usage, { promptTokens: 10 * calls(), completionTokens: 5 * calls() });
});

test('the digest is on the same count - and a digest that comes with its count is still read as its text', async () => {
  const writes: string[][] = [];
  const seen: ChatMessage[][] = [];
  const { chat } = modelThatReads(6);
  const r = await runWith(50_000, async (cfg: unknown, msgs: ChatMessage[]) => { seen.push(msgs); return chat(cfg, msgs); }, {
    summarizeContext: async ({ evicted }: { previousDigest: string | null; evicted: string[] }) => { writes.push(evicted); return { text: `digest of ${evicted.length}`, usage: { promptTokens: 300 * evicted.length, completionTokens: 20 } }; },
  });
  assert.equal(r.reason, 'final');
  assert.ok(writes.length >= 1 && writes.some((w) => w.length > 0), 'a digest was written');
  assert.deepEqual(r.contextUsage, { promptTokens: 300 * sum(writes.map((w) => w.length)), completionTokens: 20 * writes.length });
  assert.deepEqual(r.usage, { promptTokens: 10 * r.turns + 300 * sum(writes.map((w) => w.length)), completionTokens: 5 * r.turns + 20 * writes.length });
  // the view of the last call carries one digest, and it is what the hook wrote - not an object turned into text
  const notes = seen.at(-1)!.filter((m) => (m.content ?? '').startsWith('[rolling digest'));
  assert.deepEqual([notes.length, (notes[0]!.content ?? '').split('\n').at(-1)], [1, `digest of ${writes.at(-1)!.length}`]);
});

test('the valve and its reminders read it: a cap that the handoffs cross is crossed', async () => {
  // every call of the model's own costs 15, a handoff 90, and the cap is 140: nine turns of the model's own stay under it, and the fourth turn with its handoff does not
  let writes = 0;
  const hook: HandoffHook = async () => { writes++; return { text: 'HANDOFF', usage: { promptTokens: 90, completionTokens: 0 } }; };
  const counted = runawayThatIsSeen();
  const r = await runWith(200_000, counted.chat, { contextManager: new ContextManager({ handoffMinEvictedChars: 0 }, hook), maxTotalTokens: 140, maxTurns: 9 });
  // the first handoff is written on the fourth turn, the one after the third read
  assert.equal(writes, 1, 'one handoff, and the valve on the turn after it');
  assert.deepEqual([r.reason, r.turns, counted.calls()], ['token-valve', 4, 4]);
  assert.ok(counted.asked[3]!.includes(`Three quarters of this run's token budget is spent (135 of about 140)`), 'the reminder counts the handoff just written: ' + counted.asked[3]!.slice(-300));
  assert.ok(r.text.includes('(~150 tokens)'), 'so does the parting message: ' + r.text);
  // the same run with a hook that says nothing: the fourth turn has cost sixty, and the cap is never reached
  const silent = runawayThatIsSeen();
  const r2 = await runWith(200_000, silent.chat, { contextManager: new ContextManager({ handoffMinEvictedChars: 0 }, async () => 'HANDOFF'), maxTotalTokens: 140, maxTurns: 9 });
  assert.deepEqual([r2.reason, r2.turns, silent.calls()], ['turn-valve', 9, 9], 'nine turns at fifteen is 135, under the cap: the turn cap ends it');
  assert.ok(!silent.asked.slice(0, 8).some((t) => t.includes('[token budget]')), 'no reminder was due before the ninth turn');
  assert.ok(silent.asked[8]!.includes(`Three quarters of this run's token budget is spent (120 of about 140)`), 'and then one was: ' + silent.asked[8]!.slice(-300));
});

test('the manager tells what its hook said, call by call - and nothing when the hook said nothing', async () => {
  const batches: number[] = [];
  const m = new ContextManager({ handoffMinEvictedChars: 0 }, async ({ evicted }) => { batches.push(evicted.length); return { text: 'HANDOFF', usage: { promptTokens: 100 * evicted.length, completionTokens: 1 } }; });
  const told: TokenUsage[] = [];
  const r = await m.step({ messages: transcript(6), budgetChars: 20_000, turn: 3, onSpend: (spent) => { told.push({ ...spent }); } });
  assert.deepEqual(placeholders(r.messages), [1, 2, 3], 'three outputs went');
  assert.ok(batches.length >= 1);
  assert.deepEqual(told, batches.map((n) => ({ promptTokens: 100 * n, completionTokens: 1 })), 'each write, with what it said');
  assert.equal(told.reduce((n, t) => n + t.promptTokens, 0), 300, 'over the three outputs that went');
  const none: TokenUsage[] = [];
  await new ContextManager({ handoffMinEvictedChars: 0 }, async () => 'HANDOFF').step({ messages: transcript(6), budgetChars: 20_000, onSpend: (s) => { none.push(s); } });
  await new ContextManager({ handoffMinEvictedChars: 0 }, async () => ({ text: 'HANDOFF' })).step({ messages: transcript(6), budgetChars: 20_000, onSpend: (s) => { none.push(s); } });
  assert.deepEqual(none, []);
});

test('a write inside the pass that follows a fresh window is told too', async () => {
  // a long handoff makes the new window over the budget, and the pass inside it gives up two more outputs
  const batches: number[] = [];
  const m = new ContextManager({ handoffMinEvictedChars: 0, rebuildsBeforeFresh: 1 }, async ({ evicted }) => { batches.push(evicted.length); return { text: 'HANDOFF ' + 'h'.repeat(5_000), usage: { promptTokens: 10 * evicted.length, completionTokens: 1 } }; });
  const told: TokenUsage[] = [];
  const r = await m.step({ messages: transcript(6, 6_000), budgetChars: 20_000, turn: 1, onSpend: (s) => { told.push({ ...s }); } });
  assert.deepEqual([r.event?.fresh, r.event?.evicted, m.freshWindows], [true, [1, 2, 3, 4, 5], 1], 'the window opened on this pass, and two more outputs went inside it');
  assert.deepEqual(batches, [3, 2], 'one write before the window, one inside it');
  assert.deepEqual(told, [{ promptTokens: 30, completionTokens: 1 }, { promptTokens: 20, completionTokens: 1 }]);
});

test('every write is told as a fresh window hands the hook what is left, batch by batch', async () => {
  // eight reads of 12,000: three go before the window is due, and the four that wait are written up in two batches as it opens
  const batches: number[] = [];
  const m = new ContextManager({ handoffMinEvictedChars: 0, rebuildsBeforeFresh: 1 }, async ({ evicted }) => { batches.push(evicted.length); return { text: 'HANDOFF', usage: { promptTokens: 10 * evicted.length, completionTokens: 1 } }; });
  const told: TokenUsage[] = [];
  const r = await m.step({ messages: transcript(8, 12_000), budgetChars: 20_000, turn: 1, onSpend: (s) => { told.push({ ...s }); } });
  assert.deepEqual([r.event?.fresh, r.event?.evicted], [true, [1, 2, 3, 4, 5, 6, 7]]);
  assert.deepEqual(batches, [3, 3, 1]);
  assert.deepEqual(told, [{ promptTokens: 30, completionTokens: 1 }, { promptTokens: 30, completionTokens: 1 }, { promptTokens: 10, completionTokens: 1 }]);
});

test('a pass says what its writes cost - how many calls, how long, and what they spent - with the pass inside a fresh window included', async () => {
  const batches: number[] = [];
  const m = new ContextManager({ handoffMinEvictedChars: 0, rebuildsBeforeFresh: 1 }, async ({ evicted }) => {
    batches.push(evicted.length);
    await new Promise((done) => setTimeout(done, 20));
    return { text: 'HANDOFF ' + 'h'.repeat(5_000), usage: { promptTokens: 10 * evicted.length, completionTokens: 1 } };
  });
  const r = await m.step({ messages: transcript(6, 6_000), budgetChars: 20_000, turn: 1 });
  // one write before the window, one inside it: a long handoff makes the new window over the budget
  assert.deepEqual(batches, [3, 2]);
  assert.deepEqual([r.event?.fresh, r.event?.writes, r.event?.writeUsage], [true, 2, { promptTokens: 50, completionTokens: 2 }]);
  // how each was made: both whole - the handoff before the second fills the cap, so no section fits beside it - the one inside the window after the one before it
  assert.deepEqual(r.event?.writeKinds, ['merge', 'merge']);
  assert.ok(r.event!.writeMs >= 35, `two calls of twenty milliseconds are on the event: ${r.event!.writeMs}`);
});

test('a call of the hook that fails is counted, with its time, and spends nothing as far as the run knows', async () => {
  const m = new ContextManager({ handoffMinEvictedChars: 0 }, async () => { await new Promise((done) => setTimeout(done, 20)); throw new Error('the writer is down'); });
  const r = await m.step({ messages: transcript(6), budgetChars: 20_000, turn: 3 });
  assert.deepEqual([r.event?.fresh, r.event?.writes, r.event?.writeUsage, r.event?.handoffChars], [false, 1, { promptTokens: 0, completionTokens: 0 }, null]);
  assert.deepEqual([r.event?.writeKinds, 'handoffCutChars' in r.event!], [['merge'], false], 'the failed call is on the event as a write, with how it was made; nothing was written, so nothing was cut');
  assert.ok(r.event!.writeMs >= 15, `the time of the failed call is on the event: ${r.event!.writeMs}`);
  assert.equal(m.held, 3, 'what was to be written is held still');
});
