/**
 * The merge prompt of the handoff states the cap, and a pass says what the cap took off a write
 * (context-manager.ts, `handoffPrompt`, `writeHandoff`). Until 2026-12-17 the merge prompt said nothing
 * of `maxChars` - only the append prompt did - and the text was cut to the cap after the write. On the
 * third real reading a cap of 4,000 changed nothing in how long the model wrote (1,726 to 2,025
 * completion tokens a write, against 1,921 to 2,375 under 8,000): the cap cut the back of every handoff
 * off after the write.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { ContextManager, DEFAULT_MANAGER_SETTINGS, handoffPrompt } from '../context-manager.ts';
import type { ChatMessage } from '../types.ts';

const reads = (n: number, size: number): ChatMessage[] => Array.from({ length: n }, (_, i): ChatMessage[] => [
  { role: 'assistant', content: null, tool_calls: [{ id: `c${i}`, type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: `f${i}` }) } }] },
  { role: 'tool', tool_call_id: `c${i}`, name: 'read_file', content: String(i).repeat(size) },
]).flat();
const messages = (n: number): ChatMessage[] => [{ role: 'system', content: 'SYSTEM PROMPT' }, { role: 'user', content: 'read' }, ...reads(n, 12_000)];

test('the merge prompt states the cap - the number the hook is given, the default when none is - and what to leave out when all would not fit; a prompt of the user\'s own is not touched', () => {
  const merge = handoffPrompt({ previous: null, evicted: [], mode: 'merge', maxChars: 4_000 }).system;
  assert.match(merge, /The handoff may be at most 4000 characters in all; a longer one is cut there\./, 'the cap, and that a longer one is cut');
  assert.match(merge, /If all of it would not fit, write first what the next instance cannot do without - what is open, the decisions and their reasons, the names - and leave the rest out: an output left out can be fetched back by its number\./, 'what comes first, and where the rest is');
  assert.doesNotMatch(merge, /do not shorten it into fewer words/, 'the rule that stood against a cap is gone: what is kept is kept in full');
  assert.match(merge, /what you keep, keep in full/);
  assert.match(handoffPrompt({ previous: 'a handoff stands', evicted: [] }).system, new RegExp(`The handoff may be at most ${DEFAULT_MANAGER_SETTINGS.maxHandoffChars} characters in all`), 'no cap given: the default is stated');
  assert.equal(handoffPrompt({ previous: null, evicted: [], mode: 'merge', maxChars: 4_000 }, 'MY OWN PROMPT').system, 'MY OWN PROMPT', 'the user\'s own words as they are');
  assert.match(handoffPrompt({ previous: 'a handoff stands', evicted: [], mode: 'append', maxChars: 4_000 }).system, /at most 4000 characters in all/, 'the append prompt states its cap, as it did');
});

test('a write that ran past the cap is cut there, and the pass says by how much', async () => {
  const text = 'L'.repeat(6_000);
  const manager = new ContextManager({ maxHandoffChars: 4_000, handoffMinEvictedChars: 0 }, async () => text);
  const r = await manager.step({ messages: messages(4), budgetChars: 30_000 });
  assert.ok(r.event, 'a pass was made');
  assert.equal(r.event.writes, 1, 'one write');
  assert.equal(manager.handoff, 'L'.repeat(4_000), 'the handoff is the cap long');
  assert.equal(r.event.handoffCutChars, 2_000, 'the pass says the cap took 2,000 chars off what was written');
  assert.equal(r.event.handoffChars, 4_000);
});

test("a write within the cap says nothing of a cut: the event is shaped as it was", async () => {
  const manager = new ContextManager({ maxHandoffChars: 4_000, handoffMinEvictedChars: 0 }, async () => 'L'.repeat(3_000));
  const r = await manager.step({ messages: messages(4), budgetChars: 30_000 });
  assert.ok(r.event, 'a pass was made');
  assert.equal(r.event.writes, 1);
  assert.equal(manager.handoff, 'L'.repeat(3_000), 'whole');
  assert.equal('handoffCutChars' in r.event, false, 'no field when no write ran past the cap');
});
