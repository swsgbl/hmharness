/**
 * A tool result over the cap keeps its tail in the store (loop.ts, `ContextManager.hold`). Until
 * 2026-12-17 a result cut to fit the window lost the rest for good: the transcript had its head and
 * "...[truncated]", and nothing could fetch the tail back. With the second context manager the whole
 * of it goes into the store first, the note says how the rest is fetched, and the pass or the fresh
 * window that takes the cut message out tells the handoff of the whole. The number the cut message
 * has in the store from the start is no eviction: while the message is in the view, the loop's ring
 * answers a repeat read of it as it did.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { runLoop } from '../loop.ts';
import { ContextManager, RECALL_TOOL, type CompactionEvent, type EvictedOutput } from '../context-manager.ts';
import { Registry } from '../registry.ts';
import type { ChatMessage, Tool } from '../types.ts';

const BUDGET = 30_000;
const CAP = 15_000;
const WHOLE = 'A'.repeat(20_000) + 'B'.repeat(20_000);
const SHORT = 'S'.repeat(12_000);
const fakeProvider = { name: 'fake', baseUrl: 'http://fake', model: 'fake-m', apiKey: 'k' } as never;
const START: ChatMessage[] = [{ role: 'system', content: 'SYSTEM PROMPT: you are a careful agent.' }, { role: 'user', content: 'read the big file' }];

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

/** A read-only tool: file `whole` is the 40,000-char whole, a path under `s` a 100-char text, every other file a 12,000-char text of its own letter. */
function library(): { tool: Tool } {
  const tool: Tool = {
    name: 'read_file', description: 'read a file', readOnly: true,
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    async execute(args: { path: string }) { return { output: args.path === 'whole' ? WHOLE : args.path.startsWith('s') ? args.path.repeat(50) : args.path.toUpperCase().repeat(12_000) }; },
  };
  return { tool };
}
const file = (path: string) => ({ name: 'read_file', args: JSON.stringify({ path }) });
/** the registry as every test gives it: with a manager the loop itself adds recall_context */
const registryWith = (tool: Tool): Registry => new Registry().register(tool);
const outputs = (messages: ChatMessage[]): string[] => messages.filter((m) => m.role === 'tool').map((m) => String(m.content));

/** A manager whose hook remembers what it was shown. */
function managerWithHook(): { manager: ContextManager; shown: Array<EvictedOutput[]> } {
  const shown: Array<EvictedOutput[]> = [];
  const manager = new ContextManager({}, async (input) => { shown.push(input.evicted.map((e) => ({ ...e }))); return 'HANDOFF'; });
  return { manager, shown };
}

test('with the second context manager a cut result keeps its tail in the store, and the note says how to fetch it', async () => {
  const { tool } = library();
  const { manager } = managerWithHook();
  const chat = scriptedChat([[file('whole')], { text: 'done' }]);
  const r = await runLoop({ provider: fakeProvider, registry: registryWith(tool), messages: START, ctx: { cwd: '.', home: '.' }, chatImpl: chat as never, maxContextChars: BUDGET, contextManager: manager });
  assert.equal(r.reason, 'final', 'the run ended on the answer');
  const [cut] = outputs(r.messages);
  assert.equal(cut, 'A'.repeat(CAP) + `\n...[${WHOLE.length - CAP} of ${WHOLE.length} chars cut to fit the window; the rest: recall_context with id 1, offset ${CAP}]`, 'the head, then a note naming the number and the offset');
  assert.equal(manager.held, 1, 'the whole of it is in the store');
  // as recall_context gives it: a page that fills the room one result has, with its last line (the room is the loop's cap, 15,000 here)
  const page = manager.answer({ id: 1, offset: CAP });
  const at = page.lastIndexOf('\n…[chars ');
  assert.ok(at > CAP - 100 && page.length <= CAP, `the page fills the room, its last line included: ${page.length}`);
  assert.equal(page, WHOLE.slice(CAP, CAP + at) + `\n…[chars ${CAP}-${CAP + at} of ${WHOLE.length}: ask again with offset ${CAP + at} for the rest]`, 'the chars from the offset the note named, then the line');
  assert.equal(manager.answer({ id: 1, offset: CAP + 20_000 }), WHOLE.slice(CAP + 20_000) + `\n[chars ${CAP + 20_000}-${WHOLE.length} of ${WHOLE.length}: the end of it]`);
});

test('the pass that takes the cut message out tells the hook of the whole - not of the cut copy - and the store does not grow', async () => {
  const { tool } = library();
  const { manager, shown } = managerWithHook();
  const passes: CompactionEvent[] = [];
  // the whole, then two files: the third request is over the budget and the cut message goes first
  const chat = scriptedChat([[file('whole')], [file('x')], [file('y')], { text: 'done' }]);
  const r = await runLoop({ provider: fakeProvider, registry: registryWith(tool), messages: START, ctx: { cwd: '.', home: '.' }, chatImpl: chat as never, maxContextChars: BUDGET, contextManager: manager, events: { onCompaction: (e) => passes.push(e) } });
  assert.equal(r.reason, 'final', 'the run ended on the answer');
  assert.equal(passes.length, 1, 'one pass');
  assert.deepEqual(passes[0]!.evicted, [1], 'the cut message went, under the number its note named');
  assert.equal(shown.length, 1, 'the hook was asked once');
  assert.deepEqual(shown[0]!.map((e) => e.id), [1]);
  assert.ok(shown[0]![0]!.content.startsWith('A'.repeat(100)) && shown[0]![0]!.content.endsWith('B'.repeat(100)), 'and was shown the whole: its head and the tail the cut copy never had');
  assert.equal(manager.held, 1, 'nothing was stored a second time');
  assert.equal(manager.answer({ id: 1, offset: CAP + 20_000 }), WHOLE.slice(CAP + 20_000) + `\n[chars ${CAP + 20_000}-${WHOLE.length} of ${WHOLE.length}: the end of it]`, 'and the tail is fetched as before');
});

test('without the second context manager the cut is as it was', async () => {
  const { tool } = library();
  const chat = scriptedChat([[file('whole')], { text: 'done' }]);
  const r = await runLoop({ provider: fakeProvider, registry: registryWith(tool), messages: START, ctx: { cwd: '.', home: '.' }, chatImpl: chat as never, maxContextChars: BUDGET });
  assert.equal(r.reason, 'final', 'the run ended on the answer');
  assert.deepEqual(outputs(r.messages), ['A'.repeat(CAP) + '\n...[truncated]']);
});

test('recall_context fetches the tail of a cut result through the loop', async () => {
  const { tool } = library();
  const { manager } = managerWithHook();
  // read the whole, then ask for the rest from the offset the note named
  const chat = scriptedChat([[file('whole')], [{ name: RECALL_TOOL, args: JSON.stringify({ id: 1, offset: CAP + 20_000 }) }], { text: 'done' }]);
  const r = await runLoop({ provider: fakeProvider, registry: registryWith(tool), messages: START, ctx: { cwd: '.', home: '.' }, chatImpl: chat as never, maxContextChars: BUDGET, contextManager: manager });
  assert.equal(r.reason, 'final', 'the run ended on the answer');
  assert.deepEqual(outputs(r.messages).slice(1), [WHOLE.slice(CAP + 20_000) + `\n[chars ${CAP + 20_000}-${WHOLE.length} of ${WHOLE.length}: the end of it]`], 'the end of it, as the tool says it');
});

const CUT_NOTE = `\n...[${WHOLE.length - CAP} of ${WHOLE.length} chars cut to fit the window; the rest: recall_context with id 1, offset ${CAP}]`;
const STORE_NOTE = '[you already ran read_file with these exact arguments at turn 1; its result was removed from the conversation to fit the window — here it is again, from the store]';

test('a full recall page fits the room one result has: with its last line it comes in whole, and the line names the next offset', async () => {
  const { tool } = library();
  const { manager } = managerWithHook();
  // the whole, then a full page of it from the offset the first note named: under this budget the page is smaller than 20,000, so that the page and its last line fit (until 2026-12-17 the page was 20,000 chars and the line, and came in cut by that line)
  const chat = scriptedChat([[file('whole')], [{ name: RECALL_TOOL, args: JSON.stringify({ id: 1, offset: CAP }) }], { text: 'done' }]);
  const r = await runLoop({ provider: fakeProvider, registry: registryWith(tool), messages: START, ctx: { cwd: '.', home: '.' }, chatImpl: chat as never, maxContextChars: BUDGET, contextManager: manager });
  assert.equal(r.reason, 'final', 'the run ended on the answer');
  const out = outputs(r.messages);
  const page = out[1]!;
  const at = page.lastIndexOf('\n…[chars ');
  assert.ok(at > CAP - 100 && page.length <= CAP, `the page is nearly as large as the cap, and with its line within it: ${page.length}`);
  assert.equal(page, WHOLE.slice(CAP, CAP + at) + `\n…[chars ${CAP}-${CAP + at} of ${WHOLE.length}: ask again with offset ${CAP + at} for the rest]`, 'the chars from the offset, and the line that says where the next page starts - whole');
});

test('a repeat read gets the ring note and a head while the cut message is in the view - a number in the store is not an eviction - and the store page once a pass took it out', async () => {
  const { tool } = library();
  const base = tool.execute!;
  let ran = 0;
  tool.execute = async (args: { path: string }) => { if (args.path === 'whole') ran++; return base(args, undefined as never); };
  const { manager } = managerWithHook();
  const passes: CompactionEvent[] = [];
  // the whole, read again at once; then two files that bring a pass, which takes the cut message out; then read a third time
  const chat = scriptedChat([[file('whole')], [file('whole')], [file('x')], [file('y')], [file('whole')], { text: 'done' }]);
  const r = await runLoop({ provider: fakeProvider, registry: registryWith(tool), messages: START, ctx: { cwd: '.', home: '.' }, chatImpl: chat as never, maxContextChars: BUDGET, contextManager: manager, events: { onCompaction: (e) => passes.push(e) } });
  assert.equal(r.reason, 'final', 'the run ended on the answer');
  const out = outputs(r.messages);
  assert.equal(out[0], 'A'.repeat(CAP) + CUT_NOTE, 'the first read: the head and the note');
  assert.equal(out[1], `[you already ran read_file with these exact arguments at turn 1; re-running identical calls wastes time — here is what it returned]\n${out[0]!.slice(0, 500)}`, 'the repeat, the cut message still in the view: the ring as it was - its note and a 500-char head, not the store page');
  assert.deepEqual(passes[0]!.evicted, [1], 'one pass took the cut message out, under the number of its note');
  assert.ok(out[4]!.startsWith(`${STORE_NOTE}\n${'A'.repeat(100)}`), 'the third read, the message out of the view: the store page, with the note that says where it came from');
  assert.ok(out[4]!.length <= CAP && out[4]!.endsWith(' for the rest]'), `the note, the page and its last line within the cap: ${out[4]!.length}`);
  assert.ok(Array.from({ length: manager.held }, (_, i) => String(manager.answer({ id: i + 1 }))).every((held) => !held.includes('here it is again, from the store')), 'the page the ring brought back fits with its note: nothing of it was cut and put into the store');
  assert.equal(ran, 1, 'the tool ran once for the whole: no repeat was run again');
});

test('a fresh window that takes a cut message out tells the hook of the whole, as a pass does', async () => {
  const { tool } = library();
  const shown: Array<EvictedOutput[]> = [];
  // a write on every pass, and a window after the first write
  const manager = new ContextManager({ rebuildsBeforeFresh: 1, handoffMinEvictedChars: 0 }, async (input) => { shown.push(input.evicted.map((e) => ({ ...e }))); return 'HANDOFF'; });
  const passes: CompactionEvent[] = [];
  // x, the whole, five small reads, then y: the pass takes x out and comes under the budget - the cut message stays; the window that opens takes it away
  const chat = scriptedChat([[file('x')], [file('whole')], ['s1', 's2', 's3', 's4', 's5'].map(file), [file('y')], { text: 'done' }]);
  const r = await runLoop({ provider: fakeProvider, registry: registryWith(tool), messages: START, ctx: { cwd: '.', home: '.' }, chatImpl: chat as never, maxContextChars: BUDGET, contextManager: manager, events: { onCompaction: (e) => passes.push(e) } });
  assert.equal(r.reason, 'final', 'the run ended on the answer');
  assert.equal(manager.freshWindows, 1, 'one fresh window');
  assert.deepEqual(passes[0]!.evicted, [2, 1], 'the pass took x out (2), and the window took the cut message (1)');
  assert.deepEqual(shown.map((s) => s.map((e) => e.id)), [[2], [1]], 'the hook was asked twice: over x, then over the whole');
  assert.ok(shown[1]![0]!.content.startsWith('A'.repeat(100)) && shown[1]![0]!.content.endsWith('B'.repeat(100)), 'and was shown the whole: its head and the tail the cut copy never had');
  assert.equal(manager.held, 2, 'x and the whole: nothing was stored a second time');
  assert.ok(outputs(r.messages).every((o) => !o.startsWith('A'.repeat(CAP))), 'the cut message went with the window');
  assert.equal(manager.answer({ id: 1, offset: CAP + 20_000 }), WHOLE.slice(CAP + 20_000) + `\n[chars ${CAP + 20_000}-${WHOLE.length} of ${WHOLE.length}: the end of it]`, 'and the tail is fetched as before');
});
