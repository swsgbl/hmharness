/**
 * A repeat read is answered from the loop's ring only while its first result is
 * in the conversation (loop.ts). The ring is a breaker for a model that
 * re-verifies; once a pass of the second context manager has evicted the result,
 * the repeat is a read again, and the store gives it back. With the legacy prune
 * there is no store: the call is run anew. On a real run under a small window
 * (2026-12-17) the ring answered 12 such reads with its note and a head, and the
 * model spent a turn on a recall after each.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { runLoop } from '../loop.ts';
import { ContextManager } from '../context-manager.ts';
import { Registry } from '../registry.ts';
import type { ChatMessage, Tool } from '../types.ts';

const BUDGET = 30_000;
const SIZE = 12_000;
const fakeProvider = { name: 'fake', baseUrl: 'http://fake', model: 'fake-m', apiKey: 'k' } as never;
const SYSTEM = 'SYSTEM PROMPT: you are a careful agent.';
const TASK = 'read the files and tell me what they hold';
const START: ChatMessage[] = [{ role: 'system', content: SYSTEM }, { role: 'user', content: TASK }];

/** Scripted chat: each step its calls, or a final answer. */
function scriptedChat(script: Array<Array<{ name: string; args: string }> | { text: string }>) {
  let i = 0;
  return async () => {
    const step = script[Math.min(i, script.length - 1)];
    const n = i;
    i++;
    const calls = Array.isArray(step) ? step.map((c, j) => ({ id: `call_${n}_${j}`, type: 'function' as const, function: { name: c.name, arguments: c.args } })) : undefined;
    return { message: { role: 'assistant' as const, content: calls ? null : (step as { text: string }).text, ...(calls ? { tool_calls: calls } : {}) }, usage: { prompt_tokens: 1, completion_tokens: 1 } };
  };
}

/** A read-only tool over files of `size` chars, each filled with its own number; a `stat` tool with a small output, to let turns pass. */
function files(size = SIZE): { tools: Tool[]; reads: (n: number) => number } {
  const calls = new Map<number, number>();
  const read: Tool = {
    name: 'read_file', description: 'read a file', readOnly: true,
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    async execute(args: { path: string }) { const n = Number(args.path.replace(/\D/g, '')); calls.set(n, (calls.get(n) ?? 0) + 1); return { output: `FILE ${n}: ` + String(n).repeat(size) }; },
  };
  const stat: Tool = {
    name: 'stat', description: 'a small read', readOnly: true,
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    async execute(args: { path: string }) { return { output: `STAT ${args.path}` }; },
  };
  return { tools: [read, stat], reads: (n) => calls.get(n) ?? 0 };
}
const file = (n: number) => ({ name: 'read_file', args: JSON.stringify({ path: `src/file${n}.ts` }) });
const stat = (n: number) => ({ name: 'stat', args: JSON.stringify({ path: `s${n}` }) });
const outputs = (messages: ChatMessage[]): string[] => messages.filter((m) => m.role === 'tool' && m.name === 'read_file').map((m) => String(m.content));
const whole = (n: number): string => `FILE ${n}: ` + String(n).repeat(SIZE);

test('with the second context manager: a repeat read whose first result a pass evicted gets its content back from the store - the tool is not run again', async () => {
  const { tools, reads } = files();
  const reg = new Registry();
  for (const t of tools) reg.register(t);
  const writes: string[] = [];
  const manager = new ContextManager({ handoffMinEvictedChars: 0 }, async () => { writes.push('w'); return 'HANDOFF: the first files were read'; });
  const chat = scriptedChat([[file(1), file(4)], [file(2)], [file(1)], { text: 'done' }]);
  const passes: Array<{ evicted: number[]; writes: number }> = [];
  const r = await runLoop({ provider: fakeProvider, registry: reg, messages: START, ctx: { cwd: '.', home: '.' }, chatImpl: chat as never, maxContextChars: BUDGET, contextManager: manager, events: { onCompaction: (e) => passes.push({ evicted: e.evicted, writes: e.writes }) } });
  assert.equal(r.reason, 'final', 'the run ended on the answer');
  // the third request is over the budget: file 1 goes and a handoff is written; the repeat brings its content back, and the fourth request is over again - as a recall would make it - and a second pass follows
  assert.deepEqual(passes.map((p) => [p.evicted, p.writes]), [[[1], 1], [[2], 1]], 'two passes, a file each, a write each');
  assert.deepEqual(writes.length, 2);
  assert.deepEqual([reads(1), reads(2), reads(4)], [1, 1, 1], 'nothing was read twice: the repeat was answered, not run');
  const out = outputs(r.messages);
  assert.deepEqual(out.slice(0, 3), [whole(1), whole(4), whole(2)], 'the three reads are in the thread as they came');
  assert.equal(out[3], `[you already ran read_file with these exact arguments at turn 1; its result was removed from the conversation to fit the window — here it is again, from the store]\n${whole(1)}`, 'the repeat got the whole of file 1 back, with a note saying where it was');
});

test('while the first result is still in the conversation the ring answers as it did: its note and the head, and the tool is not run', async () => {
  const { tools, reads } = files();
  const reg = new Registry();
  for (const t of tools) reg.register(t);
  const writes: string[] = [];
  const manager = new ContextManager({ handoffMinEvictedChars: 0 }, async () => { writes.push('w'); return 'HANDOFF'; });
  const chat = scriptedChat([[file(1), file(4)], [file(2)], [file(1)], { text: 'done' }]);
  const r = await runLoop({ provider: fakeProvider, registry: reg, messages: START, ctx: { cwd: '.', home: '.' }, chatImpl: chat as never, maxContextChars: 200_000, contextManager: manager });
  assert.deepEqual([writes.length, reads(1)], [0, 1], 'no pass, and one read of file 1');
  const again = outputs(r.messages)[3]!;
  assert.match(again, /^\[you already ran read_file with these exact arguments at turn 1; re-running identical calls wastes time — here is what it returned\]\nFILE 1: 1{40}/);
  assert.ok(again.length < 1_000, 'a head, not the file: ' + again.length + ' chars');
});

test('with the legacy prune there is no store: a repeat read whose result was pruned to its headstone is run again, and gets the whole of it', async () => {
  const { tools, reads } = files();
  const reg = new Registry();
  for (const t of tools) reg.register(t);
  // four small turns after the reads: file 1's result is then outside the eight messages the prune protects
  const chat = scriptedChat([[file(1), file(4)], [file(2)], [stat(1)], [stat(2)], [stat(3)], [stat(4)], [file(1)], { text: 'done' }]);
  const r = await runLoop({ provider: fakeProvider, registry: reg, messages: START, ctx: { cwd: '.', home: '.' }, chatImpl: chat as never, maxContextChars: BUDGET });
  assert.equal(r.reason, 'final', 'the run ended on the answer');
  const out = outputs(r.messages);
  assert.equal(out.length, 4, 'three reads, and the repeat: ' + out.length);
  assert.equal(reads(1), 2, 'file 1 was read again for real');
  assert.equal(out[3], whole(1), 'the whole of it, not a note and a head');
});

test('a result the store let go, to stay small: nothing holds it, and the repeat is run again', async () => {
  // files of 30,000 chars come into the thread as 15,000 and a note; their wholes go into the store as they
  // arrive (2026-12-17), three of them fill the least a store may be told to keep (90,000 of 100,000), and the rest go from it
  const { tools, reads } = files(30_000);
  const reg = new Registry();
  for (const t of tools) reg.register(t);
  const manager = new ContextManager({ handoffMinEvictedChars: 0, storeMaxChars: 100_000 }, async () => 'HANDOFF');
  const chat = scriptedChat([[file(1)], [file(2)], [file(3)], [file(4)], [file(5)], [file(6)], [file(7)], [file(8)], [file(1)], { text: 'done' }]);
  const r = await runLoop({ provider: fakeProvider, registry: reg, messages: START, ctx: { cwd: '.', home: '.' }, chatImpl: chat as never, maxContextChars: BUDGET, contextManager: manager });
  assert.equal(r.reason, 'final', 'the run ended on the answer');
  assert.equal(manager.held, 3, 'the store keeps three of them whole: 90,000 of the 100,000 it may hold');
  assert.equal(reads(1), 2, 'file 1 was read again: the store no longer held it');
  // a fresh window took the early reads out of the thread, so the repeat is compared with what a read of file 1 brings: its first 15,000 chars and the note of a cut
  assert.match(String(outputs(r.messages).at(-1)), /^FILE 1: 1{14992}\n\.\.\.\[15008 of 30008 chars cut to fit the window; the rest: recall_context with id \d+, offset 15000\]$/, 'the repeat brought what a read of file 1 brings, not a note: the first 15,000 chars and the note of a cut');
});

test('the manager says of a message whether a pass evicted it: what recall says while the store holds it, null once the store let it go, and undefined for one that never went', async () => {
  const m = new ContextManager({ handoffMinEvictedChars: 0, storeMaxChars: 100_000 }, async () => 'HANDOFF');
  // fourteen reads of 10,000 chars under a budget that keeps one or two of them: the rest go, more than the store of 100,000 holds (nine), and the oldest go from it too
  const reads = Array.from({ length: 14 }, (_, i): ChatMessage[] => [
    { role: 'assistant', content: null, tool_calls: [{ id: `c${i}`, type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: `src/file${i}.ts` }) } }] },
    { role: 'tool', tool_call_id: `c${i}`, name: 'read_file', content: `FILE ${i}: ` + String(i % 10).repeat(10_000) },
  ]);
  const messages: ChatMessage[] = [...START, ...reads.flat()];
  const r = await m.step({ messages, budgetChars: 25_000 });
  const went = r.event?.evicted.length ?? 0;
  assert.ok(went >= 12, 'at least twelve went: ' + went);
  const results = messages.filter((x) => x.role === 'tool');
  const gone = results.slice(0, went - 9);
  const held = results.slice(went - 9, went);
  assert.deepEqual([gone.length, held.length], [went - 9, 9]);
  assert.deepEqual(gone.map((x) => m.outOfView(x)), gone.map(() => null), 'the ones the store let go: null');
  assert.deepEqual(held.map((x) => m.outOfView(x) === x.content), held.map(() => true), 'the nine it holds: their whole content, as recall_context would say it');
  assert.deepEqual([m.outOfView(messages[1]!), m.outOfView(results[went]!), m.outOfView(results[13]!)], [undefined, undefined, undefined], 'the task, and the results still in the view: never evicted');
});
