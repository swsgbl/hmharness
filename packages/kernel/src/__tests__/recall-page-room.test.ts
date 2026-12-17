/**
 * A page of `recall_context` fits the room one tool result has in the transcript (context-manager.ts,
 * `answer` and `withRecall`; loop.ts). Until 2026-12-17 a page was 20,000 chars and a last line naming
 * the offset of the next page: under the window of the real readings (budget 40,000, cap 20,000) every
 * full page came in over the cap, and the line the cap cut was the one saying where the next page
 * starts. The loop now tells the manager the cap, and a page and its line stay within it. A page the
 * ring brings back from the store leaves room for the ring's note.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { runLoop } from '../loop.ts';
import { ContextManager, RECALL_MAX_CHARS, RECALL_TOOL } from '../context-manager.ts';
import { Registry } from '../registry.ts';
import type { ChatMessage, Tool } from '../types.ts';

const BUDGET = 40_000;
const CAP = 20_000;
const WHOLE = 'A'.repeat(30_000) + 'B'.repeat(30_000);
const HUGE = 'H'.repeat(70_000);
const fakeProvider = { name: 'fake', baseUrl: 'http://fake', model: 'fake-m', apiKey: 'k' } as never;
const START: ChatMessage[] = [{ role: 'system', content: 'SYSTEM PROMPT: you are a careful agent.' }, { role: 'user', content: 'read the big file' }];
const rest = (from: number, end: number, of = WHOLE.length) => `\n…[chars ${from}-${end} of ${of}: ask again with offset ${end} for the rest]`;
const CUT_NOTE = 'chars cut to fit the window';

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

/** A read-only tool: `whole` is 60,000 chars, `huge` 70,000, every other file 12,000 chars of its own letter. */
function library(): { tool: Tool } {
  const tool: Tool = {
    name: 'read_file', description: 'read a file', readOnly: true,
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    async execute(args: { path: string }) { return { output: args.path === 'whole' ? WHOLE : args.path === 'huge' ? HUGE : args.path.toUpperCase().repeat(12_000) }; },
  };
  return { tool };
}
const file = (path: string) => ({ name: 'read_file', args: JSON.stringify({ path }) });
const recall = (id: number, offset?: number) => ({ name: RECALL_TOOL, args: JSON.stringify(offset === undefined ? { id } : { id, offset }) });
const outputs = (messages: ChatMessage[]): string[] => messages.filter((m) => m.role === 'tool').map((m) => String(m.content));
/** The page a recall returned: its chars, and the offset its last line names. */
const split = (page: string): { size: number; next: number | null } => {
  const at = page.lastIndexOf('\n…[chars ');
  if (at < 0) return { size: page.length, next: null };
  const m = /ask again with offset (\d+) for the rest\]$/.exec(page);
  return { size: at, next: m ? Number(m[1]) : null };
};

test('the manager sizes a page to the room it is given: the page and its last line together stay within it, the page as large as fits, never under a thousand', () => {
  const manager = new ContextManager({});
  manager.hold({ role: 'tool', tool_call_id: 'c', name: 'read_file', content: '' }, WHOLE);
  assert.equal(manager.answer({ id: 1 }), WHOLE.slice(0, RECALL_MAX_CHARS) + rest(0, RECALL_MAX_CHARS), 'no room told: 20,000 chars and the line, as before');
  assert.equal(manager.answer({ id: 1 }, null), WHOLE.slice(0, RECALL_MAX_CHARS) + rest(0, RECALL_MAX_CHARS), 'no room at all: the same');
  for (const room of [CAP, 5_000]) {
    const page = manager.answer({ id: 1 }, room);
    const { size } = split(page);
    assert.ok(page.length <= room, `${room}: ${page.length}`);
    assert.ok(size + 1 + rest(size + 1, size + 1).length > room, `${room}: one char more would not fit (${size})`);
    assert.equal(page, WHOLE.slice(0, size) + rest(0, size), `${room}: the chars from the offset, and the line`);
    // a page from further in has a longer line (more digits in its numbers), and so is a few chars shorter; the next page starts where the line said
    const later = manager.answer({ id: 1, offset: 40_000 }, room);
    const from = split(later);
    assert.equal(later, WHOLE.slice(40_000, 40_000 + from.size) + rest(40_000, 40_000 + from.size), `${room}: the page from 40,000`);
    assert.equal(from.next, 40_000 + from.size, `${room}: the next page starts where the line said`);
    assert.ok(from.size <= size && size - from.size < 10, `${room}: shorter by the line's extra digits only`);
  }
  const least = manager.answer({ id: 1 }, 500);
  assert.equal(split(least).size, 1_000, 'a room under a thousand chars still gets a thousand: the line may be cut then');
  assert.equal(manager.answer({ id: 1, offset: 59_000 }, CAP), WHOLE.slice(59_000) + `\n[chars 59000-60000 of 60000: the end of it]`, 'the end of it: no line to make room for');
});

test('under the window of the readings a full page of a recall comes in whole, its last line naming the next offset', async () => {
  const { tool } = library();
  const manager = new ContextManager({}, async () => 'HANDOFF');
  // the whole (cut at the cap), the first page of it, then the page the first one's last line named
  const chat = scriptedChat([[file('whole')], [recall(1)], { text: 'done' }]);
  const first = await runLoop({ provider: fakeProvider, registry: new Registry().register(tool), messages: START, ctx: { cwd: '.', home: '.' }, chatImpl: chat as never, maxContextChars: BUDGET, contextManager: manager });
  const page = outputs(first.messages)[1]!;
  const { size, next } = split(page);
  assert.ok(page.length <= CAP, `the page and its line: ${page.length}`);
  assert.ok(page.endsWith(rest(0, size)), 'whole, with the line that says where the next page starts');
  assert.ok(next !== null && next === size, `the line names the offset ${size}`);
  const again = scriptedChat([[file('whole')], [recall(1)], [recall(1, next!)], { text: 'done' }]);
  const second = await runLoop({ provider: fakeProvider, registry: new Registry().register(tool), messages: START, ctx: { cwd: '.', home: '.' }, chatImpl: again as never, maxContextChars: BUDGET, contextManager: new ContextManager({}, async () => 'HANDOFF') });
  const out = outputs(second.messages);
  const second_ = split(out[2]!);
  assert.equal(out[2], WHOLE.slice(next!, next! + second_.size) + rest(next!, next! + second_.size), 'the next page starts there');
  assert.ok(second_.size <= size && size - second_.size < 10, `as large as the first, less the extra digits of its line (${second_.size} against ${size})`);
  assert.ok(out.slice(1).every((o) => !o.includes(CUT_NOTE)), 'no page came in cut');
  assert.equal(manager.held, 1, 'only the whole was ever stored: no recall result was cut and put in the store');
});

test('a page the ring brings back from the store leaves room for its note: it comes in whole too', async () => {
  const { tool } = library();
  const manager = new ContextManager({}, async () => 'HANDOFF');
  // the whole, then two files that bring a pass, which takes the cut message out; then read it again
  const chat = scriptedChat([[file('whole')], [file('x')], [file('y')], [file('whole')], { text: 'done' }]);
  const evicted: number[] = [];
  const r = await runLoop({ provider: fakeProvider, registry: new Registry().register(tool), messages: START, ctx: { cwd: '.', home: '.' }, chatImpl: chat as never, maxContextChars: BUDGET, contextManager: manager, events: { onCompaction: (e: { evicted: number[] }) => { evicted.push(...e.evicted); } } as never });
  assert.equal(r.reason, 'final', 'the run ended on the answer');
  const back = outputs(r.messages)[3]!;
  assert.ok(back.startsWith(`[you already ran read_file with these exact arguments at turn 1; its result was removed from the conversation to fit the window — here it is again, from the store]\n${'A'.repeat(100)}`), 'the ring answered from the store');
  const { size, next } = split(back.slice(back.indexOf('\n') + 1));
  assert.ok(back.length <= CAP && back.length > CAP - 100, `the note, the page and its line: ${back.length}`);
  assert.equal(next, size, `the line names the offset ${size}`);
  assert.ok(!back.includes(CUT_NOTE), 'not cut, so not put into the store a second time');
  assert.equal(manager.held, new Set(evicted).size, 'the store holds what the passes took out, the whole among them - and nothing of the page the ring brought back');
  assert.ok(manager.answer({ id: 1 }).startsWith('A'.repeat(100)), 'and the whole is still there, under its first number');
});

test('at the legacy budget a page is 20,000 chars and its line, as before', async () => {
  const { tool } = library();
  const manager = new ContextManager({}, async () => 'HANDOFF');
  // a file of 70,000 is cut at 60,000; the rest is fetched in the pages of before
  const chat = scriptedChat([[file('huge')], [recall(1, 60_000)], [recall(1)], { text: 'done' }]);
  const r = await runLoop({ provider: fakeProvider, registry: new Registry().register(tool), messages: START, ctx: { cwd: '.', home: '.' }, chatImpl: chat as never, maxContextChars: 160_000, contextManager: manager });
  const out = outputs(r.messages);
  assert.equal(out[1], HUGE.slice(60_000) + `\n[chars 60000-70000 of 70000: the end of it]`, 'the end of it');
  assert.equal(out[2], HUGE.slice(0, RECALL_MAX_CHARS) + rest(0, RECALL_MAX_CHARS, HUGE.length), 'a full page: 20,000 chars and the line, the cap of 60,000 leaving room for nothing to shrink');
});
