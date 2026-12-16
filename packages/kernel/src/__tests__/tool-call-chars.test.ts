/**
 * What a tool call costs a transcript, and what a pass does with a large one (context.ts, and the
 * second context manager). Until 2026-12-17 a call was 80 chars whatever it held: on the first real
 * reading the arguments were 29 to 49 percent of all that the tools put into a transcript -
 * edit_file and write_file - 6,000 to 16,000 chars a run, and no pass saw any of it. A call is
 * counted as it is now, and a call of an earlier turn is cut to its head in the view when a pass
 * needs the room.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CALL_ARGUMENT_KEEP_CHARS, compactMessages, compactWithEvictions, shortArguments, TOOL_CALL_OVERHEAD_CHARS, transcriptChars } from '../context.ts';
import { ContextManager } from '../context-manager.ts';
import type { ChatMessage } from '../types.ts';

const call = (id: string, name: string, args: Record<string, unknown>): ChatMessage => ({ role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
const result = (id: string, content: string): ChatMessage => ({ role: 'tool', tool_call_id: id, content });
const argumentsOf = (m: ChatMessage, at = 0): string => String(m.tool_calls?.[at]?.function.arguments);
/** A long string whose head is not its tail: the keep, then filler. */
const LONG = 'h'.repeat(CALL_ARGUMENT_KEEP_CHARS) + 'x'.repeat(5_000 - CALL_ARGUMENT_KEEP_CHARS);
const CUT_HEAD = 'h'.repeat(CALL_ARGUMENT_KEEP_CHARS) + `…[${5_000 - CALL_ARGUMENT_KEEP_CHARS} chars left out]`;

test('a call is counted as it is: the allowance of before, its name and its arguments', () => {
  assert.equal(TOOL_CALL_OVERHEAD_CHARS, 80);
  const small = call('c1', 'read_file', { path: 'src/a.ts' });
  assert.equal(transcriptChars([small]), TOOL_CALL_OVERHEAD_CHARS + 'read_file'.length + JSON.stringify({ path: 'src/a.ts' }).length);
  const big = call('c2', 'write_file', { path: 'a.txt', content: LONG });
  assert.equal(transcriptChars([big]), TOOL_CALL_OVERHEAD_CHARS + 'write_file'.length + argumentsOf(big).length, 'what was written is in the transcript as it was written, not as eighty chars');
  assert.equal(transcriptChars([{ role: 'user', content: 'abc' }, call('c', 'n', {})]), 3 + TOOL_CALL_OVERHEAD_CHARS + 1 + 2, 'content and calls of one transcript are told apart: a call with nothing to ask is the allowance, its name and an empty object');
  assert.equal(transcriptChars([{ role: 'tool', tool_call_id: 't', content: 'abc' }]), 3);
});

test('shortArguments: every long string keeps its head and says how much went; a short one, another kind of value, and what does not parse as an object stay as they are', () => {
  assert.equal(CALL_ARGUMENT_KEEP_CHARS, 400);
  const cut = shortArguments(JSON.stringify({ path: 'a.txt', content: 'a'.repeat(CALL_ARGUMENT_KEEP_CHARS) + 'y'.repeat(600), n: 5, list: ['z'.repeat(600)] }));
  assert.deepEqual(Object.keys(JSON.parse(cut)), ['path', 'content', 'n', 'list'], 'a whole object still, with its keys in their order');
  assert.equal(JSON.parse(cut).path, 'a.txt');
  assert.equal(JSON.parse(cut).content, 'a'.repeat(CALL_ARGUMENT_KEEP_CHARS) + `…[${1_000 - CALL_ARGUMENT_KEEP_CHARS} chars left out]`, 'the head is kept, and the tail goes');
  assert.deepEqual([JSON.parse(cut).n, JSON.parse(cut).list], [5, ['z'.repeat(600)]], 'a number is not cut, and a string inside a list is left alone: the cut is of the top level only');
  const atTheLine = JSON.stringify({ content: 'y'.repeat(CALL_ARGUMENT_KEEP_CHARS) });
  assert.equal(shortArguments(atTheLine), atTheLine, 'a string of exactly the keep is not cut');
  for (const whole of ['not json', '[1,2]', '"a string"', 'null', '5', '']) assert.equal(shortArguments(whole), whole);
});

test('the legacy prune: over the budget by an old call alone, the call is cut to its head and no output is touched', () => {
  // the opening, a turn whose write asked for 5,000 chars and got a line back, and seven small messages: over a budget of 3,000 by the call alone, and every output inside the tail
  const messages: ChatMessage[] = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'task' }, call('w', 'write_file', { path: 'a.txt', content: LONG }), result('w', 'wrote a.txt'), ...Array.from({ length: 7 }, (_, i) => (i % 2 ? result(`r${i}`, 'ok') : call(`r${i}`, 'read', { path: 'b' })))];
  assert.ok(transcriptChars(messages) > 3_000);
  const out = compactMessages(messages, 3_000);
  assert.equal(JSON.parse(argumentsOf(out[2]!)).content, CUT_HEAD, 'the old call keeps the head of what it asked');
  assert.equal(JSON.parse(argumentsOf(messages[2]!)).content.length, 5_000, 'the transcript itself is whole');
  assert.equal(out[3]!.content, 'wrote a.txt', 'the output after it is where it was');
  assert.equal(argumentsOf(out[4]!), argumentsOf(messages[4]!), 'a call with nothing long to ask is not touched');
  assert.ok(transcriptChars(out) <= 3_000, `${transcriptChars(out)}`);
  const withEvictions = compactWithEvictions(messages, 3_000);
  assert.deepEqual([withEvictions.evictedChars, argumentsOf(withEvictions.messages[2]!)], [0, argumentsOf(out[2]!)], 'and nothing of it is evicted output: the summariser is shown none of it');
  // under the budget nothing is touched
  assert.equal(compactMessages(messages, 100_000), messages);
  // the latest turn's call is never cut, whatever its size: the prune leaves the tail whole
  const latestHeavy: ChatMessage[] = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'task' }, call('w', 'write_file', { path: 'a.txt', content: LONG }), result('w', 'wrote')];
  assert.equal(argumentsOf(compactMessages(latestHeavy, 3_000)[2]!), argumentsOf(latestHeavy[2]!));
  const withEvictionsHeavy = compactWithEvictions(latestHeavy, 3_000);
  assert.deepEqual([argumentsOf(withEvictionsHeavy.messages[2]!), withEvictionsHeavy.evictedChars], [argumentsOf(latestHeavy[2]!), 0], 'and the same from the prune that reports what it evicted');
});

test('the second manager: a pass over a transcript that an earlier turn made heavy by its call alone cuts that call, writes nothing, and says so; the latest turn is never cut', async () => {
  // an old short call first, to be passed over; then the heavy one, with a small result; then the latest turn
  const messages: ChatMessage[] = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'task' }, call('r0', 'read_file', { path: 'b' }), result('r0', 'ok'), call('w', 'write_file', { path: 'a.txt', content: LONG }), result('w', 'wrote a.txt'), call('r', 'read_file', { path: 'a.txt' }), result('r', 'the file')];
  const step = await new ContextManager({ handoffMinEvictedChars: 0 }, async () => 'HANDOFF').step({ messages, budgetChars: 3_000 });
  assert.deepEqual([step.event?.turn, step.event?.reason, step.event?.shortenedCalls, step.event?.evicted, step.event?.handoffChars, step.event?.fresh, step.event?.writes], [0, 'budget', 1, [], null, false, 0]);
  assert.ok(step.event!.charsAfter <= 3_000, `${step.event!.charsAfter}`);
  assert.equal(JSON.parse(argumentsOf(step.messages[4]!)).content, CUT_HEAD);
  assert.equal(JSON.parse(argumentsOf(messages[4]!)).content.length, 5_000, 'the transcript itself is whole');
  assert.deepEqual([argumentsOf(step.messages[2]!), argumentsOf(step.messages[6]!), step.messages[7]!.content, step.messages[5]!.content], [argumentsOf(messages[2]!), argumentsOf(messages[6]!), 'the file', 'wrote a.txt'], 'the short old call, the latest turn - its call and its result - and the small output after the heavy call are as they were');
  // when the latest turn is heavy too, the old call is cut and the view stays over the budget: said as it is, and nothing is written for it
  const twoHeavy: ChatMessage[] = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'task' }, call('w', 'write_file', { path: 'a.txt', content: LONG }), result('w', 'wrote'), call('v', 'write_file', { path: 'b.txt', content: 'z'.repeat(5_000) }), result('v', 'wrote')];
  const over = await new ContextManager({ handoffMinEvictedChars: 0 }, async () => 'HANDOFF').step({ messages: twoHeavy, budgetChars: 3_000 });
  assert.deepEqual([over.event?.shortenedCalls, over.event?.evicted, over.event?.writes, argumentsOf(over.messages[2]!) === argumentsOf(twoHeavy[2]!), argumentsOf(over.messages[4]!) === argumentsOf(twoHeavy[4]!)], [1, [], 0, false, true], 'the old call cut, the latest one whole');
  assert.ok(over.event!.charsAfter > 3_000, 'and over the budget still');
  // when the latest turn is the only heavy one there is nothing a pass can do, and it does nothing: no event, the transcript as it was
  const heavy: ChatMessage[] = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'task' }, call('w', 'write_file', { path: 'a.txt', content: LONG }), result('w', 'wrote')];
  const stuck = await new ContextManager({ handoffMinEvictedChars: 0 }, async () => 'HANDOFF').step({ messages: heavy, budgetChars: 3_000 });
  assert.deepEqual([stuck.event, stuck.messages], [null, heavy]);
});
