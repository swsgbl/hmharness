import test from 'node:test';
import assert from 'node:assert/strict';
import { transcriptChars } from '../context.ts';
import { runLoop } from '../loop.ts';
import {
  ContextManager, DEFAULT_MANAGER_SETTINGS, FRESH_NOTE, FRESH_NOTE_MARK, HANDOFF_MARK, INDEX_MARK, RECALL_TOOL,
  contextSettingsOf, contextVersionOf, handoffPrompt, isFreshNote, managerSettings,
  type HandoffHook, type HandoffMode,
} from '../context-manager.ts';
import type { ChatMessage } from '../types.ts';

// Every manager below that takes settings asks for `handoffMinEvictedChars: 0`, a write on every
// pass: these tests read the write itself and the passes around it, not when a write comes. The
// default (20,000 since 2026-12-17) is read in handoff-batch.test.ts.
//
// What the numbers below rest on: the head (system + task) is 90 chars; a
// turn of `chars` counts chars + 90 on the wire (80 for its call); a
// placeholder is 304; what is protected is every system message before the
// first user message, that user message, and the last eight messages - until
// those eight are over the budget by themselves: then their oldest outputs go
// too, and only the latest turn's results stay whole (2026-12-16; before it
// the eight stayed whatever their size, and the model was asked on more than
// the budget).
const BUDGET = 20_000;
const WIDE = 30_000;
const OUTPUT = 5_000;
const SYSTEM = 'SYSTEM PROMPT: you are a careful agent.';
const TASK = 'migrate the config loader and keep every test green';

/** One turn: the model reads a file, and the file comes back with `chars` of text. */
function turn(i: number, chars = OUTPUT, mark = 'result'): ChatMessage[] {
  return [
    { role: 'assistant', content: null, tool_calls: [{ id: `c${i}`, type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: `src/file${i}.ts` }) } }] },
    { role: 'tool', tool_call_id: `c${i}`, name: 'read_file', content: `${mark} ${i}: ` + 'x'.repeat(chars) },
  ];
}
/** the system prompt, the task, and `n` read turns after it */
function transcript(n: number, chars = OUTPUT): ChatMessage[] {
  return [{ role: 'system', content: SYSTEM }, { role: 'user', content: TASK }, ...Array.from({ length: n }, (_, i) => turn(i, chars)).flat()];
}
/** the numbers on the placeholders of `messages`, in order */
const placeholdersOf = (messages: readonly ChatMessage[]): number[] => messages.flatMap((m) => {
  const hit = /^\[earlier tool output #(\d+),/.exec(String(m.content ?? ''));
  return hit ? [Number(hit[1])] : [];
});
const hasHandoff = (messages: readonly ChatMessage[]): boolean => messages.some((m) => String(m.content ?? '').startsWith(HANDOFF_MARK));
const content = (m: ChatMessage): string => (typeof m.content === 'string' ? m.content : '');
/** a hook that writes one line and remembers what it was asked */
function hookThatCounts(): { calls: Array<{ previous: string | null; ids: number[] }>; hook: HandoffHook } {
  const calls: Array<{ previous: string | null; ids: number[] }> = [];
  const hook: HandoffHook = async ({ previous, evicted }) => {
    calls.push({ previous, ids: evicted.map((e) => e.id) });
    return `HANDOFF ${calls.length} from ${evicted.map((e) => e.id).join('+')}`;
  };
  return { calls, hook };
}
/** every tool result has, before it, the call that asked for it */
function pairsHold(messages: readonly ChatMessage[]): void {
  for (let j = 0; j < messages.length; j++) {
    if (messages[j]!.role !== 'tool') continue;
    assert.ok(messages.slice(0, j).some((x) => x.role === 'assistant' && x.tool_calls?.some((c) => c.id === messages[j]!.tool_call_id)), `the tool result at ${j} has no call before it`);
  }
}

test('under the budget the same array comes back, and nothing is reported', async () => {
  const m = new ContextManager();
  const messages = transcript(2);
  const r = await m.step({ messages, budgetChars: BUDGET });
  assert.equal(r.messages, messages);
  assert.equal(r.event, null);
  assert.equal(r.working, undefined);
});

test('over the budget the oldest outputs are replaced, each with a number, the whole text is held - and a tail that is over the budget by itself gives up its oldest, the latest turn kept whole', async () => {
  const m = new ContextManager();
  const messages = transcript(6);
  const r = await m.step({ messages, budgetChars: BUDGET, turn: 3 });
  // two go from outside the tail; the last eight messages still hold four outputs and their calls, more than the budget: the oldest of them goes too, and then it fits
  assert.deepEqual(placeholdersOf(r.messages), [1, 2, 3]);
  assert.equal(r.messages[0]!.content, SYSTEM);
  assert.equal(r.messages[1]!.content, TASK);
  // the head is kept, after a line that says how to fetch the rest
  assert.match(String(r.messages[3]!.content), /^\[earlier tool output #1, [^\n]*recall_context[^\n]*\nresult 0: x{20}/);
  assert.equal(m.held, 3);
  assert.equal(m.answer({ id: 1 }), messages[3]!.content);
  assert.equal(m.answer({ id: 2 }), messages[5]!.content);
  assert.equal(m.answer({ id: 3 }), messages[7]!.content);
  // the sizes are as context.ts counts a call since 2026-12-17: the allowance, and the name and the arguments as they are (32 chars a read of `src/fileN.ts`)
  assert.deepEqual(r.event, { turn: 3, reason: 'budget', charsBefore: 30_822, charsAfter: 16_704, evicted: [1, 2, 3], handoffChars: null, fresh: false, writes: 0, writeMs: 0, writeUsage: { promptTokens: 0, completionTokens: 0 } });
  assert.equal(r.working, undefined);
  assert.equal(transcriptChars(r.messages), r.event!.charsAfter, 'within the budget: the model is not asked on more than it');
  // and what the last turn asked for is whole
  assert.equal(r.messages[13]!.content, messages[13]!.content);
  pairsHold(r.messages);
});

test('a second pass over the same transcript evicts nothing new and keeps the numbers', async () => {
  const m = new ContextManager();
  const working = transcript(6);
  await m.step({ messages: working, budgetChars: BUDGET });
  const again = await m.step({ messages: working, budgetChars: BUDGET });
  assert.equal(again.event, null, 'nothing evicted, no handoff: no compaction to report');
  assert.equal(again.messages, working, 'and the transcript comes back as it is');
  working.push(...turn(6), ...turn(7), ...turn(8), ...turn(9));
  const grown = await m.step({ messages: working, budgetChars: BUDGET });
  // six from outside the tail, and the oldest of the tail: the latest turn is kept whole
  assert.deepEqual(placeholdersOf(grown.messages), [1, 2, 3, 4, 5, 6, 7]);
  assert.equal(m.held, 7);
});

test('a tail over the budget by itself gives up its oldest outputs until the view is within the budget; the latest turn is asked on whole, and the hook hears of everything that went', async () => {
  const { calls, hook } = hookThatCounts();
  const m = new ContextManager({ handoffMinEvictedChars: 0 }, hook);
  const messages = transcript(8, 7_000);
  // 56,810 chars under a budget of 20,000: four go from outside the tail, and the tail - four outputs and their calls - is over the budget by itself: two more go from inside it
  const r = await m.step({ messages, budgetChars: BUDGET, turn: 9 });
  // one call of the hook, which said nothing of what it spent; its time is a count of milliseconds, not a number to pin
  assert.deepEqual({ ...r.event, writeMs: 'ms' }, { turn: 9, reason: 'budget', charsBefore: 57_066, charsAfter: 16_883, evicted: [1, 2, 3, 4, 5, 6], handoffChars: 26, fresh: false, writes: 1, writeMs: 'ms', writeUsage: { promptTokens: 0, completionTokens: 0 }, writeKinds: ['merge'] });
  assert.ok(Number.isInteger(r.event!.writeMs) && r.event!.writeMs >= 0, 'the time of the call is on the event');
  // 16,574 of transcript and the handoff's note on top (53): within the budget
  assert.equal(transcriptChars(r.messages), 16_883);
  assert.deepEqual(calls, [{ previous: null, ids: [1, 2, 3, 4, 5, 6] }], 'the hook is shown the tail\u2019s two with the other four');
  // the latest turn: whole, and the one before it too (a line up: the handoff's note was placed after the task)
  assert.equal(r.messages.at(-1)!.content, messages[17]!.content);
  assert.equal(r.messages.at(-3)!.content, messages[15]!.content);
  for (const id of [1, 2, 3, 4, 5, 6]) assert.equal(m.answer({ id }), messages[1 + id * 2]!.content);
  pairsHold(r.messages);
});

test('the handoff is written from what was evicted, placed after the first user message, and merged on the next pass', async () => {
  const { calls, hook } = hookThatCounts();
  const m = new ContextManager({ handoffMinEvictedChars: 0 }, hook);
  const working = transcript(6);
  const first = await m.step({ messages: working, budgetChars: WIDE });
  // 30,630 over 30,000: one output is enough
  assert.deepEqual(calls, [{ previous: null, ids: [1] }]);
  assert.equal(m.handoff, 'HANDOFF 1 from 1');
  assert.equal(first.working, undefined, 'one rebuild is not enough for a fresh window');
  const note = first.messages[2]!;
  assert.equal(note.role, 'system');
  assert.ok(String(note.content).startsWith(HANDOFF_MARK));
  assert.equal(first.event?.handoffChars, 16);

  working.push({ role: 'user', content: 'also keep the CLI flag' }, ...turn(6), ...turn(7), { role: 'user', content: 'and the docs' }, ...turn(8), ...turn(9));
  const second = await m.step({ messages: working, budgetChars: WIDE });
  assert.equal(calls[1]?.previous, 'HANDOFF 1 from 1');
  assert.equal(calls[1]?.ids.join('+'), '2+3+4+5', 'only what was evicted since');
  const notes = second.messages.filter((x) => String(x.content ?? '').startsWith(HANDOFF_MARK));
  assert.equal(notes.length, 1, 'one handoff in the transcript, not one per pass');
  assert.equal(second.messages[2], notes[0]);
  assert.match(String(notes[0]!.content), /HANDOFF 2 from 2\+3\+4\+5$/);
  assert.equal(second.event?.handoffChars, m.handoff?.length);
  // the steering messages stay where they were said
  assert.deepEqual(second.messages.filter((x) => x.role === 'user').map((x) => x.content), [TASK, 'also keep the CLI flag', 'and the docs']);
  assert.equal(second.working, undefined);
});

test('room is made for the handoff that stands, as it was for the digest before it', async () => {
  const m = new ContextManager({ handoffMinEvictedChars: 0 }, async () => 'H'.repeat(1_000));
  await m.step({ messages: transcript(6), budgetChars: WIDE });
  const later = transcript(6, 4_800);
  assert.equal(transcriptChars(later), 29_622, 'under the budget');
  const r = await m.step({ messages: later, budgetChars: WIDE });
  // 29,622 + 1,027 for the handoff is over it: one more output goes
  assert.equal(r.event?.reason, 'budget');
  assert.equal(r.event?.charsBefore, 29_622 + 1_027);
  assert.equal(r.event?.charsAfter, 25_116 + 1_027);
  assert.equal(r.working, undefined);
});

test('a hook that fails leaves the prune as it is, and what it was to write waits for it', async () => {
  let fail = true;
  const seen: number[][] = [];
  const hook: HandoffHook = async ({ evicted }) => {
    seen.push(evicted.map((e) => e.id));
    if (fail) throw new Error('summarizer down');
    return 'HANDOFF';
  };
  const m = new ContextManager({ handoffMinEvictedChars: 0 }, hook);
  const working = transcript(6);
  const first = await m.step({ messages: working, budgetChars: WIDE });
  assert.equal(m.handoff, null);
  assert.equal(first.event?.handoffChars, null);
  assert.equal(hasHandoff(first.messages), false);
  assert.deepEqual(placeholdersOf(first.messages), [1]);
  fail = false;
  const second = await m.step({ messages: working, budgetChars: WIDE });
  assert.deepEqual(seen, [[1], [1]], 'the same output is handed to the hook again');
  assert.equal(m.handoff, 'HANDOFF');
  assert.deepEqual(second.event?.evicted, []);
  assert.equal(second.event?.handoffChars, 7);
  assert.equal(second.messages[2]!.role, 'system');
});

test('what the hook is shown at once is bounded, and of each output its head and its tail: the rest is handed to it on the passes after', async () => {
  const seen: Array<{ ids: number[]; lengths: number[]; texts: string[] }> = [];
  const m = new ContextManager({ handoffMinEvictedChars: 0 }, async ({ evicted }) => {
    seen.push({ ids: evicted.map((e) => e.id), lengths: evicted.map((e) => e.content.length), texts: evicted.map((e) => e.content) });
    return 'HANDOFF';
  });
  const working = transcript(8, 30_000);
  const first = await m.step({ messages: working, budgetChars: 200_000 });
  assert.deepEqual(first.event?.evicted, [1, 2]);
  // 60,000 chars went out; the hook was shown one output - the first, which is turn 0: its first 4,500 chars, how many were left out, and its last 1,500
  assert.deepEqual(seen[0]?.ids, [1]);
  assert.equal(seen[0]?.lengths[0], 6_026);
  assert.ok(seen[0]!.texts[0]!.startsWith('result 0: ' + 'x'.repeat(4_490)));
  assert.ok(seen[0]!.texts[0]!.includes('\n…[24010 chars left out]…\n'));
  assert.ok(seen[0]!.texts[0]!.endsWith('x'.repeat(1_500)));
  assert.equal(first.working, undefined);
  const second = await m.step({ messages: working, budgetChars: 200_000 });
  assert.deepEqual(seen[1]?.ids, [2], 'the rest on the pass after');
  assert.deepEqual(second.event?.evicted, []);
  assert.equal(second.event?.handoffChars, 7);
  assert.equal((await m.step({ messages: working, budgetChars: 200_000 })).event, null, 'and then nothing more to report');
  // the store keeps the whole of each, whatever the hook was shown: the first 20,000 chars, then the rest by its offset
  assert.equal(m.answer({ id: 2 }), 'result 1: ' + 'x'.repeat(19_990) + '\n…[chars 0-20000 of 30010: ask again with offset 20000 for the rest]');
  assert.equal(m.answer({ id: 2, offset: 20_000 }), 'x'.repeat(10_010) + '\n[chars 20000-30010 of 30010: the end of it]');
});

test('a fresh window opens after enough rebuilds: the head, the handoff and the recent turns stay, from a turn boundary', async () => {
  const { hook } = hookThatCounts();
  const m = new ContextManager({ handoffMinEvictedChars: 0, rebuildsBeforeFresh: 2 }, hook);
  const working = transcript(6);
  const first = await m.step({ messages: working, budgetChars: WIDE });
  assert.equal(first.working, undefined);
  assert.equal(m.freshWindows, 0);
  working.push(...turn(6), ...turn(7), ...turn(8), ...turn(9));
  const second = await m.step({ messages: working, budgetChars: WIDE });
  assert.equal(second.event?.fresh, true);
  assert.equal(m.freshWindows, 1);
  const fresh = second.working!;
  // system, task, handoff, the instruction that goes with a window, the list of what can be fetched back, then the last four turns whole
  assert.equal(fresh.length, 13);
  assert.equal(fresh[0], working[0]);
  assert.equal(fresh[1], working[1]);
  assert.equal(fresh[2]!.role, 'system');
  // the fifth output went with the window before the prune reached it: held, and written into the handoff first
  assert.equal(fresh[2]!.content, `${HANDOFF_MARK}\nHANDOFF 3 from 6`);
  assert.deepEqual(fresh[3], { role: 'system', content: FRESH_NOTE }, 'the instruction to read again and go on, a message of its own: the pass inside the window rewrites the handoff note, and must not take the instruction with it');
  // the placeholders went with the window: their numbers are listed instead, with what asked for each - and the sixth with them
  assert.equal(fresh[4]!.role, 'system');
  assert.equal(fresh[4]!.content, [
    INDEX_MARK,
    ...[0, 1, 2, 3, 4, 5].map((i) => `#${i + 1} read_file {"path":"src/file${i}.ts"}: result ${i}: ` + 'x'.repeat(i < 10 ? 90 : 89)),
  ].join('\n'));
  assert.equal(fresh[5]!.role, 'assistant');
  assert.equal(fresh[5]!.tool_calls?.[0]?.id, 'c6');
  pairsHold(fresh);
  // the new transcript is under the budget: what the model is asked on is that transcript itself
  assert.equal(second.messages, fresh);
  // a pass over it changes nothing more
  const third = await m.step({ messages: fresh, budgetChars: WIDE });
  assert.equal(third.event, null);
  assert.equal(third.working, undefined);
  assert.equal(m.freshWindows, 1);
});

test('a fresh window takes nothing away unheard of: what the prune had not yet evicted is held for recall, and written into the handoff before the window opens', async () => {
  const { calls, hook } = hookThatCounts();
  const m = new ContextManager({ handoffMinEvictedChars: 0, rebuildsBeforeFresh: 2 }, hook);
  const working = transcript(6);
  await m.step({ messages: working, budgetChars: WIDE });
  working.push(...turn(6), ...turn(7), ...turn(8), ...turn(9));
  const second = await m.step({ messages: working, budgetChars: WIDE });
  assert.equal(second.event?.fresh, true);
  // the prune took outputs 1 to 5; the sixth was still whole in the middle when the window opened, and went with it
  assert.deepEqual(second.event?.evicted, [2, 3, 4, 5, 6]);
  // the hook was shown it - after the four the prune took, in a handoff of its own, merged with the one before
  assert.deepEqual(calls.map((c) => c.ids), [[1], [2, 3, 4, 5], [6]]);
  assert.equal(m.handoff, 'HANDOFF 3 from 6');
  assert.equal(m.answer({ id: 6 }), working[13]!.content, 'whole, by its number');
  assert.equal(m.held, 6);
  // nothing that was read is out of reach: each of the ten outputs is in the working transcript, or in the store
  for (let i = 0; i < 10; i++) {
    const text = `result ${i}: ` + 'x'.repeat(5_000);
    const inTranscript = second.working!.some((x) => x.content === text);
    const held = Array.from({ length: m.held }, (_, k) => k + 1).some((id) => m.answer({ id }) === text);
    assert.ok(inTranscript || held, `output ${i} is nowhere`);
  }
  pairsHold(second.working!);
});

test('a hook that fails as the window opens: asked once, not again in that turn; the handoff that stands goes with the window, and what waited waits still', async () => {
  let calls = 0;
  const shown: number[][] = [];
  // two outputs to a batch: the second pass writes two and leaves two; the window hands it the next pair, and it fails
  const m = new ContextManager({ handoffMinEvictedChars: 0, rebuildsBeforeFresh: 2, summarizeMaxChars: 10_500 }, async ({ evicted }) => { calls++; shown.push(evicted.map((e) => e.id)); if (calls === 3) throw new Error('down'); return `HANDOFF ${calls}`; });
  const working = transcript(6);
  await m.step({ messages: working, budgetChars: WIDE });
  working.push(...turn(6), ...turn(7), ...turn(8), ...turn(9));
  const second = await m.step({ messages: working, budgetChars: WIDE });
  assert.equal(calls, 3, 'no second try in the turn the window opened');
  assert.deepEqual(shown, [[1], [2, 3], [4, 5]]);
  assert.equal(second.event?.fresh, true, 'the window opens all the same');
  assert.equal(second.working![2]!.content, `${HANDOFF_MARK}\nHANDOFF 2`, 'with the handoff that stands');
  // everything the window took is held, and the last three are still waiting for the hook
  assert.deepEqual(second.event?.evicted, [2, 3, 4, 5, 6]);
  assert.equal(m.answer({ id: 5 }), working[11]!.content);
  // the pass after, with the hook back: what waited is shown first
  const fresh = second.working!;
  fresh.push(...turn(10), ...turn(11));
  const third = await m.step({ messages: fresh, budgetChars: WIDE });
  assert.equal(calls, 4);
  assert.equal(m.handoff, 'HANDOFF 4');
  assert.deepEqual(shown[3], [4, 5], 'what waited is shown first, before what this pass evicted');
  assert.equal(third.event?.fresh, false, 'one rebuild since the window: not another one yet');
});

test('a pass that got under the budget still opens a window when the count is reached; steering said in the dropped part is kept, in its order', async () => {
  const m = new ContextManager({ handoffMinEvictedChars: 0, rebuildsBeforeFresh: 1 }, async () => 'HANDOFF');
  const working: ChatMessage[] = [...transcript(3), { role: 'user', content: 'first note' }, ...turn(3), ...turn(4), { role: 'user', content: 'second note' }, ...turn(5)];
  const r = await m.step({ messages: working, budgetChars: 28_000 });
  // the prune took the first output; the window, the two more between the head and the kept tail
  assert.deepEqual(r.event?.evicted, [1, 2, 3]);
  assert.equal(r.event?.fresh, true);
  // the tail begins at the first assistant message of the last eight; the note said before it is kept in front of it
  assert.deepEqual(r.working!.map((x) => x.role), ['system', 'user', 'system', 'system', 'system', 'user', 'assistant', 'tool', 'assistant', 'tool', 'user', 'assistant', 'tool']);
  assert.deepEqual(r.working!.filter((x) => x.role === 'user').map((x) => x.content), [TASK, 'first note', 'second note']);
  assert.equal(r.working![6], working[9]);
});

test('the kept tail begins at a turn boundary: never with a result whose call was dropped', async () => {
  const m = new ContextManager({ handoffMinEvictedChars: 0, rebuildsBeforeFresh: 1 }, async () => 'HANDOFF');
  const working: ChatMessage[] = [...transcript(7), { role: 'user', content: 'a note in between' }, ...turn(7), ...turn(8)];
  // 21 messages: the last eight would begin with the result of turn 5
  const r = await m.step({ messages: working, budgetChars: 45_000 });
  // the prune took the first; the window, the five more before the tail that begins at turn 6
  assert.deepEqual(r.event?.evicted, [1, 2, 3, 4, 5, 6]);
  assert.equal(r.event?.fresh, true);
  // so they begin with the call of turn 6, and run to the end
  assert.deepEqual(r.working!.map((x) => x.role), ['system', 'user', 'system', 'system', 'system', 'assistant', 'tool', 'user', 'assistant', 'tool', 'assistant', 'tool']);
  assert.equal(r.working![5]!.tool_calls?.[0]?.id, 'c6');
  pairsHold(r.working!);
});

test('no handoff, no fresh window: without a hook the manager only prunes - and brings the view within the budget, the tail included', async () => {
  const m = new ContextManager({ handoffMinEvictedChars: 0, rebuildsBeforeFresh: 1 });
  const working = transcript(6);
  for (let i = 6; i < 18; i += 4) {
    const r = await m.step({ messages: working, budgetChars: BUDGET });
    assert.equal(r.working, undefined);
    assert.equal(transcriptChars(r.messages), r.event?.charsAfter ?? transcriptChars(r.messages));
    assert.ok(transcriptChars(r.messages) <= BUDGET, `within the budget (${transcriptChars(r.messages)}), the last eight messages included`);
    working.push(...turn(i), ...turn(i + 1), ...turn(i + 2), ...turn(i + 3));
  }
  assert.equal(m.freshWindows, 0);
  assert.equal(m.handoff, null);
});

test('a turn whose own results are over the budget: everything older goes, the tail included, and the window opens because pruning still cannot bring the transcript down - once a turn, never twice', async () => {
  // the hook is shown everything at once here: what is left for the passes after has its own test
  const m = new ContextManager({ handoffMinEvictedChars: 0, summarizeMaxChars: 200_000 }, async () => 'HANDOFF');
  const working = transcript(10, 20_000);
  const r = await m.step({ messages: working, budgetChars: BUDGET });
  // nine outputs of 20,000 under a budget of 20,000: the six outside the tail, then three inside it; the tenth is the latest turn's, and stays whole
  assert.deepEqual(r.event?.evicted, [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.ok(r.event!.charsAfter >= 22_000 && r.event!.charsAfter > BUDGET, `and still over the budget after the window - one output is a budget by itself - said as it is (${r.event!.charsAfter})`);
  // that is the one case left where pruning cannot bring the transcript down
  assert.equal(r.event?.fresh, true, 'the window opens');
  assert.equal(m.freshWindows, 1);
  assert.equal(r.working?.length, 13);
  // the same transcript again: still over the budget, nothing more to take - nothing reported
  const again = await m.step({ messages: r.working!, budgetChars: BUDGET });
  assert.equal(again.event, null);
  assert.equal(m.freshWindows, 1);
  // the pass inside the window rewrote nothing: the instruction that goes with the window is still there, once
  assert.equal(r.messages!.filter(isFreshNote).length, 1, 'what the model was asked on after the window');
  // the turn after: the output that was the latest turn's goes now, and the window opens again from the new transcript
  const w2 = [...r.working!, ...turn(10, 20_000)];
  const r2 = await m.step({ messages: w2, budgetChars: BUDGET });
  assert.deepEqual(r2.event?.evicted, [10]);
  assert.equal(r2.event?.fresh, true);
  assert.equal(m.freshWindows, 2);
  // the window keeps the last eight messages from a turn boundary: the turn before's placeholder, and the latest turn whole
  assert.deepEqual(r2.working!.map((x) => x.tool_calls?.[0]?.id ?? x.tool_call_id), [undefined, undefined, undefined, undefined, undefined, 'c7', 'c7', 'c8', 'c8', 'c9', 'c9', 'c10', 'c10']);
  assert.equal(r2.working!.at(-1)!.content, 'result 10: ' + 'x'.repeat(20_000));
  // one list of what can be fetched back, not one per window
  assert.equal(r2.working!.filter((x) => String(x.content ?? '').startsWith(INDEX_MARK)).length, 1);
});

test('never twice in one turn: what is still waiting for the hook is written up before the window opens, not under a second one', async () => {
  const seen: number[][] = [];
  const m = new ContextManager({ handoffMinEvictedChars: 0, rebuildsBeforeFresh: 1 }, async ({ evicted }) => { seen.push(evicted.map((e) => e.id)); return 'HANDOFF'; });
  const r = await m.step({ messages: transcript(10, 20_000), budgetChars: BUDGET });
  // 180,000 chars went out at once - nine outputs, the latest turn's kept whole: the hook is shown two outputs a time - and before the window opens it is shown all of them, five batches in this turn, never under a second window
  assert.deepEqual(seen, [[1, 2], [3, 4], [5, 6], [7, 8], [9]]);
  assert.equal(m.freshWindows, 1);
  assert.equal(r.event?.fresh, true);
  assert.equal(r.working?.length, 13);
  // and the instruction that goes with the window outlived the passes that wrote the handoff
  assert.equal(r.messages!.filter(isFreshNote).length, 1);
  assert.match(String(r.messages!.find((x) => String(x.content ?? '').startsWith(HANDOFF_MARK))!.content), /HANDOFF$/);
});

test('the list of what can be fetched back shows the newest as far as it fits, and says how many more there are', async () => {
  const m = new ContextManager({ handoffMinEvictedChars: 0, rebuildsBeforeFresh: 1 }, async () => 'HANDOFF');
  const r = await m.step({ messages: transcript(120, 1_000), budgetChars: BUDGET });
  assert.equal(r.event?.fresh, true);
  // everything but the latest turn's output: the placeholders and the calls alone are still over the budget, and the window opens
  const gone = 119;
  assert.equal(m.held, gone);
  const index = r.working!.find((x) => String(x.content ?? '').startsWith(INDEX_MARK))!;
  const lines = String(index.content).split('\n');
  const listed = lines.slice(1, -1);
  assert.ok(listed.length >= 10 && listed.length <= 25, `${listed.length} lines`);
  // newest last, in order, ending with the last output evicted
  assert.equal(listed.at(-1)!.slice(0, 4), `#${gone}`);
  assert.match(listed[0]!, /^#\d+ read_file /);
  for (let i = 1; i < listed.length; i++) assert.equal(Number(listed[i]!.slice(1).split(' ')[0]), Number(listed[i - 1]!.slice(1).split(' ')[0]) + 1);
  assert.equal(lines.at(-1), `… and ${gone - listed.length} earlier one(s): search them with a query.`);
  assert.ok(index.content!.length <= INDEX_MARK.length + 1 + 2_000 + 80);
});

test('what the last call measured narrows the budget for a text denser in tokens, and changes nothing for a prompt that is large for other reasons', async () => {
  const m = new ContextManager();
  const direct = [
    [2_000, 9_562],
    [100, WIDE],
    [10_000_000, 7_500],
  ] as const;
  for (const [promptTokens, expected] of direct) assert.equal(m.budgetFor(WIDE, 1000, { promptTokens, viewChars: 25_500 }), expected);
  // nothing measured, no window: the char budget alone
  assert.equal(m.budgetFor(WIDE, null, { promptTokens: 2_000, viewChars: 25_500 }), WIDE);
  assert.equal(m.budgetFor(WIDE, 1000, null), WIDE);
  assert.equal(m.budgetFor(WIDE, 1000, { promptTokens: 0, viewChars: 25_500 }), WIDE);
  // a transcript under a fifth of the budget: the count says how long the system prompt and the tool schemas are, not how dense the transcript is
  assert.equal(m.budgetFor(WIDE, 1000, { promptTokens: 5_000, viewChars: 90 }), WIDE);
  assert.equal(m.budgetFor(WIDE, 1000, { promptTokens: 1_000_000, viewChars: 5_999 }), WIDE);
  assert.equal(m.budgetFor(WIDE, 1000, { promptTokens: 1_000_000, viewChars: 6_000 }), 7_500);

  // 13,558 chars of transcript, under the char budget of 20,000. The provider counted 1,000 prompt tokens for it in a 1,000-token window: the transcript alone fills the window, and the budget comes down to 10,168
  const working = transcript(12, 1_000);
  assert.equal(transcriptChars(working), 13_558);
  const r = await m.step({ messages: working, budgetChars: BUDGET, windowTokens: 1000, last: { promptTokens: 1000, viewChars: 13_558 } });
  // as everywhere: evicted only until it fits
  assert.deepEqual(r.event, { turn: 0, reason: 'usage', charsBefore: 13_558, charsAfter: 10_028, evicted: [1, 2, 3, 4, 5], handoffChars: null, fresh: false, writes: 0, writeMs: 0, writeUsage: { promptTokens: 0, completionTokens: 0 } });
  // the same transcript with nothing measured, or with a prompt that is large for other reasons
  assert.equal((await m.step({ messages: transcript(12, 1_000), budgetChars: BUDGET, windowTokens: 1000, last: null })).event, null);
  assert.equal((await m.step({ messages: transcript(12, 1_000), budgetChars: BUDGET, windowTokens: 1000, last: { promptTokens: 100, viewChars: 13_558 } })).event, null);
});

test('the store lets the oldest go past its size and says so; recall_context reads one or searches them all', async () => {
  const m = new ContextManager({ handoffMinEvictedChars: 0, storeMaxChars: 100_000 });
  const working: ChatMessage[] = [{ role: 'system', content: SYSTEM }, { role: 'user', content: TASK }];
  for (let i = 0; i < 8; i++) working.push(...turn(i, 60_000, i === 1 ? 'needle' : 'result'));
  const r = await m.step({ messages: working, budgetChars: BUDGET });
  // all but the latest turn's output: four from outside the tail, three inside it
  assert.deepEqual(r.event?.evicted, [1, 2, 3, 4, 5, 6, 7]);
  assert.equal(m.held, 1, 'outputs of 60,000 chars do not fit a store of 100,000 two at a time');
  assert.equal(m.answer({ id: 1 }), 'no removed output #1 is held: it was never removed, or it was let go to keep the store small (6 removed output(s) were). The session transcript on disk still has it.');
  assert.equal(m.answer({ query: 'needle' }), 'none of the 1 removed output(s) held contains "needle".');
  // an output over 20,000 chars comes in parts, and each part names the offset of the next
  const head = m.answer({ id: 7 });
  assert.ok(head.startsWith('result 6: ' + 'x'.repeat(100)));
  assert.equal(head, 'result 6: ' + 'x'.repeat(19_990) + '\n…[chars 0-20000 of 60010: ask again with offset 20000 for the rest]');
  assert.equal(m.answer({ id: 7, offset: 20_000 }), 'x'.repeat(20_000) + '\n…[chars 20000-40000 of 60010: ask again with offset 40000 for the rest]');
  assert.equal(m.answer({ id: 7, offset: 40_000 }), 'x'.repeat(20_000) + '\n…[chars 40000-60000 of 60010: ask again with offset 60000 for the rest]');
  assert.equal(m.answer({ id: 7, offset: 60_000 }), 'x'.repeat(10) + '\n[chars 60000-60010 of 60010: the end of it]');
  assert.equal(m.answer({ id: 7, offset: 10_000_000 }), '\n[chars 60010-60010 of 60010: the end of it]');

  const fresh = new ContextManager();
  const small: ChatMessage[] = [{ role: 'system', content: SYSTEM }, { role: 'user', content: TASK }];
  for (let i = 0; i < 8; i++) small.push(...turn(i, 2_000, i === 1 ? 'needle' : 'result'));
  await fresh.step({ messages: small, budgetChars: 8_000 });
  // four from outside the tail, then two inside it: 6,752 chars is the first stop under the budget
  assert.equal(fresh.held, 6);
  assert.equal(fresh.answer({ id: 2 }), small[5]!.content, 'the whole of it, as it was');
  // the hit runs from the needle to 240 chars after it: the 10 of "needle 1: " and 236 of the text
  assert.equal(fresh.answer({ query: 'needle' }), '1 removed output(s) contain "needle":\n#2 (char 0): …needle 1: ' + 'x'.repeat(236) + '…\nRead one in full with its number.');
  assert.equal(fresh.answer({ query: '  NEEDLE ' }), '1 removed output(s) contain "NEEDLE":\n#2 (char 0): …needle 1: ' + 'x'.repeat(236) + '…\nRead one in full with its number.');
  assert.equal(fresh.answer({ query: 'zzz' }), 'none of the 6 removed output(s) held contains "zzz".');
  assert.equal(fresh.answer({ query: 'a' }), 'give at least two characters to search for.');
  assert.equal(fresh.answer({ id: 99 }), 'no removed output #99 is held: it was never removed. The session transcript on disk has every output of the run.');
  assert.equal(fresh.answer({}), 'give `id` - the number on a placeholder - to read one removed output in full, or `query` to search them.');
});

test('withRecall adds the tool to what the loop sees and leaves the rest of the registry alone', async () => {
  const read = { name: 'read', description: 'read a file', parameters: { type: 'object' as const, properties: {} }, readOnly: true, async execute() { return { output: 'file' }; } };
  const registry = { get: (name: string) => (name === 'read' ? read : undefined), toOpenAITools: () => [{ type: 'function' as const, function: { name: 'read', description: 'read a file', parameters: read.parameters } }] };
  const m = new ContextManager();
  const small: ChatMessage[] = [{ role: 'system', content: SYSTEM }, { role: 'user', content: TASK }];
  for (let i = 0; i < 8; i++) small.push(...turn(i, 2_000));
  await m.step({ messages: small, budgetChars: 8_000 });
  const wrapped = m.withRecall(registry);
  assert.equal(wrapped.get('read'), read);
  assert.equal(wrapped.get('nope'), undefined);
  const tool = wrapped.get(RECALL_TOOL)!;
  assert.equal(tool.readOnly, true);
  assert.equal(tool.needsApproval, undefined, 'reading back what was evicted asks nobody');
  assert.equal(tool.noDedup, true, "and is never answered from the loop's repeat dedup");
  assert.match((await tool.execute({ id: 1 }, { cwd: '.', home: '.' })).output, /^result 0: x{10}/);
  const tools = wrapped.toOpenAITools();
  assert.equal(tools.length, 2);
  assert.equal(tools[1]!.function.name, RECALL_TOOL);
});

test('settings out of their range are the defaults; the handoff prompt carries the sections and the handoff before', () => {
  const s = managerSettings({ usageTrigger: 5, rebuildsBeforeFresh: 'x' as never, maxHandoffChars: -1, keepRecentMessages: 2.6 });
  assert.equal(s.usageTrigger, DEFAULT_MANAGER_SETTINGS.usageTrigger);
  assert.equal(s.rebuildsBeforeFresh, DEFAULT_MANAGER_SETTINGS.rebuildsBeforeFresh);
  assert.equal(s.maxHandoffChars, DEFAULT_MANAGER_SETTINGS.maxHandoffChars);
  assert.equal(s.keepRecentMessages, 3);
  assert.equal(managerSettings({ rebuildsBeforeFresh: 0 }).rebuildsBeforeFresh, DEFAULT_MANAGER_SETTINGS.rebuildsBeforeFresh);
  assert.deepEqual(managerSettings(), DEFAULT_MANAGER_SETTINGS);
  const prompt = handoffPrompt({ previous: 'EARLIER', evicted: [{ id: 1, content: 'abc' }] });
  for (const section of ['goal and constraints', 'next steps']) assert.ok(prompt.system.includes(section));
  assert.match(prompt.user, /^PREVIOUS HANDOFF:\nEARLIER\n\nREMOVED FROM THE CONVERSATION/);
  assert.ok(prompt.user.endsWith('--- #1\nabc'));
  assert.equal(handoffPrompt({ previous: null, evicted: [] }, '  MY OWN RULES  ').system, 'MY OWN RULES');
});

test('the version of a context manager\'s settings: only the numbers beyond their defaults count, a number out of range is no number, a prompt is no number, and there is none on the prune', () => {
  assert.deepEqual(contextSettingsOf(undefined), {});
  assert.deepEqual(contextSettingsOf({ mode: 'v2' }), {}, 'the defaults under another name');
  assert.deepEqual(contextSettingsOf({ mode: 'v2', summarizeChunkChars: 12_000 }), { summarizeChunkChars: 12_000 });
  // a default written out, and a number the manager clamps to its range: nothing
  assert.deepEqual(contextSettingsOf({ mode: 'v2', maxHandoffChars: 8_000, usageTrigger: 5, rebuildsBeforeFresh: 4.4 }), {});
  // a prompt is not a number: the version of a setting is the version of its numbers
  assert.equal(contextVersionOf({ mode: 'v2', handoffPrompt: 'MY OWN RULES', digestPrompt: 'OTHER RULES' }), null);
  // the prune has no number of its own, whatever is written beside it
  assert.deepEqual(contextSettingsOf({ mode: 'legacy', summarizeChunkChars: 12_000 }), {});
  assert.equal(contextVersionOf({ mode: 'legacy', summarizeChunkChars: 12_000 }), null);
  const wide = contextVersionOf({ mode: 'v2', summarizeChunkChars: 12_000 });
  assert.match(wide!, /^[0-9a-f]{8}$/);
  assert.equal(contextVersionOf({ mode: 'v2', summarizeChunkChars: 12_000, keepRecentMessages: 8, maxHandoffChars: 8_000 }), wide, 'a default written beside it');
  assert.notEqual(contextVersionOf({ mode: 'v2', summarizeChunkChars: 12_000, keepRecentMessages: 9 }), wide, 'another number moved is another version');
  assert.equal(contextVersionOf({ mode: 'v2', summarizeChunkChars: 20_001 }), null, 'out of range: the default again');
  // two numbers moved, written in either order: one version
  assert.equal(contextVersionOf({ mode: 'v2', maxHandoffChars: 500, summarizeChunkChars: 12_000 }), contextVersionOf({ mode: 'v2', summarizeChunkChars: 12_000, maxHandoffChars: 500 }));
});

test('two hundred turns through the manager: the head is never touched, every placeholder has its text in the store, and every result keeps its call', async () => {
  const { calls, hook } = hookThatCounts();
  const m = new ContextManager({ handoffMinEvictedChars: 0, rebuildsBeforeFresh: 3 }, hook);
  let working = transcript(0);
  for (let i = 0; i < 200; i++) {
    working.push(...turn(i, 2_000, `turn${i}`));
    const r = await m.step({ messages: working, budgetChars: 40_000, turn: i });
    if (r.working) working = r.working;
    assert.equal(r.messages[0]!.content, SYSTEM);
    assert.equal(r.messages[1]!.content, TASK);
    for (const id of placeholdersOf(r.messages)) assert.match(m.answer({ id }), /^turn(\d+) \1: x{2000}$/);
    pairsHold(r.messages);
    // nothing that was read is out of reach: every output so far is in the working transcript, or held for recall - whole
    for (let j = 0; j <= i; j++) {
      const text = `turn${j} ${j}: ` + 'x'.repeat(2_000);
      if (working.some((x) => x.content === text)) continue;
      const id = /#(\d+) \(char 0\)/.exec(m.answer({ query: `turn${j} ${j}: ` }))?.[1];
      assert.ok(id, `turn ${j}: neither in the transcript nor in the store (at turn ${i})`);
      assert.equal(m.answer({ id: Number(id) }), text, `turn ${j}: fetched back whole (at turn ${i})`);
    }
    // the working transcript is never compacted by a pass: only a fresh window shortens it
    assert.deepEqual(placeholdersOf(working), []);
    assert.ok(working.length < 120, `the working transcript stays short (${working.length} messages at turn ${i})`);
    // what the model is asked on is within the budget once a handoff stands
    if (i > 25) assert.ok(transcriptChars(r.messages) <= 40_000, `the view is within the budget (${transcriptChars(r.messages)} chars at turn ${i})`);
  }
  // each pass is made from the whole transcript again, so one near the budget evicts what the growth since the pass before calls for: three or four rebuilds, then a window
  assert.ok(m.freshWindows >= 3, `${m.freshWindows} fresh windows`);
  assert.ok(m.compactions >= 20, `${m.compactions} compactions`);
  assert.ok(calls.length >= 20, `${calls.length} handoffs written`);
  assert.ok((m.handoff?.length ?? 0) <= DEFAULT_MANAGER_SETTINGS.maxHandoffChars);
});

/** A stand-in model: it reads files turn after turn until the view shows a placeholder, then fetches that output back and answers. With `stopAfterFresh` it answers on the first view that carries a handoff - after `readOnAfterFresh` more turns of reads. */
function fakeModel(spec: { readsPerTurn: number; stopAfterFresh?: boolean; readOnAfterFresh?: number; recallTwice?: boolean }) {
  let reads = 0, calls = 0, recalls = 0, afterFresh = 0;
  const views: ChatMessage[][] = [];
  const toolLists: string[][] = [];
  const final = { message: { role: 'assistant' as const, content: 'done' }, usage: { prompt_tokens: 6_000, completion_tokens: 5 } };
  const recall = (id: number, n: number) => ({ message: { role: 'assistant' as const, content: null, tool_calls: [{ id: `k${n}`, type: 'function' as const, function: { name: RECALL_TOOL, arguments: JSON.stringify({ id }) } }] }, usage: { prompt_tokens: 6_000, completion_tokens: 5 } });
  const chat = async (_cfg: unknown, msgs: ChatMessage[], tools: Array<{ function: { name: string } }>) => {
    calls++;
    views.push(msgs.map((x) => ({ ...x })));
    toolLists.push(tools.map((t) => t.function.name));
    if (spec.stopAfterFresh && hasHandoff(msgs) && afterFresh++ >= (spec.readOnAfterFresh ?? 0)) return final;
    if (recalls >= (spec.recallTwice ? 2 : 1)) return final;
    // the second recall asks for the first number again: the same call, and it must get the whole text again
    if (recalls > 0) return recall(1, ++recalls);
    const first = placeholdersOf(msgs)[0];
    if (first !== undefined) return recall(first, ++recalls);
    const tool_calls = Array.from({ length: spec.readsPerTurn }, () => {
      reads++;
      return { id: `r${reads}`, type: 'function' as const, function: { name: 'read', arguments: JSON.stringify({ n: reads }) } };
    });
    return { message: { role: 'assistant' as const, content: null, tool_calls }, usage: { prompt_tokens: 5_000, completion_tokens: 10 } };
  };
  return { chat, views, toolLists, calls: () => calls };
}

function readTool() {
  return {
    name: 'read', description: 'read a file', parameters: { type: 'object' as const, properties: { n: { type: 'number' } }, required: ['n'] }, readOnly: true,
    async execute(args: { n: number }) { return { output: `FILE ${args.n}: ` + 'y'.repeat(1_000) }; },
  };
}

test('the loop with the manager: an evicted output comes back through recall_context, the same one twice, the events are reported, and the thread keeps its shape', async () => {
  const read = readTool();
  const registry = { get: () => read, toOpenAITools: () => [{ type: 'function' as const, function: { name: 'read', description: 'read a file', parameters: read.parameters } }] };
  const m = new ContextManager({ handoffMinEvictedChars: 0, rebuildsBeforeFresh: 50 }, async () => 'HANDOFF');
  const model = fakeModel({ readsPerTurn: 3, recallTwice: true });
  const events: Array<{ evicted: number[]; fresh: boolean; reason: string }> = [];
  const result = await runLoop({
    provider: { baseUrl: 'x', apiKey: 'k', model: 'glm-5.3' }, registry: registry as never,
    messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: TASK }],
    ctx: { cwd: '.', home: '.' }, maxContextChars: BUDGET, chatImpl: model.chat as never,
    contextManager: m,
    events: { onCompaction: (e) => events.push({ evicted: e.evicted, fresh: e.fresh, reason: e.reason }) },
  });
  assert.equal(result.reason, 'final');
  assert.equal(result.text, 'done');
  // nine calls: since a call is counted as it is (context.ts, 2026-12-17) the sixth turn's three reads take the transcript to 20,131 chars, and the pass comes before the seventh call - a turn earlier than when a call was eighty chars
  assert.equal(model.calls(), 9);
  assert.ok(model.toolLists.every((names) => names.includes(RECALL_TOOL)), 'the model was offered recall_context on every turn');
  // the first view with placeholders: the oldest output, and the handoff after the task
  const pruned = model.views.find((v) => placeholdersOf(v).length > 0)!;
  assert.deepEqual(placeholdersOf(pruned), [1]);
  assert.ok(String(pruned[2]!.content).startsWith(HANDOFF_MARK));
  assert.ok(model.views.slice(0, 5).every((v) => !hasHandoff(v)), 'and no handoff before anything was evicted');
  // both recalls returned the whole first output - not a cached head of it
  const recalled = result.messages.filter((x) => x.role === 'tool' && ['k1', 'k2'].includes(x.tool_call_id ?? ''));
  assert.equal(recalled.length, 2);
  for (const r of recalled) assert.equal(r.content, 'FILE 1: ' + 'y'.repeat(1_000));
  // the head is intact and every result keeps its call
  assert.equal(result.messages[0]!.content, SYSTEM);
  assert.equal(result.messages[1]!.content, TASK);
  pairsHold(result.messages);
  // the events: three passes, each evicted only what the growth since the pass before called for, and each got under the budget - so no window
  assert.deepEqual(events, [
    { evicted: [1], fresh: false, reason: 'budget' },
    { evicted: [2], fresh: false, reason: 'budget' },
    { evicted: [3, 4], fresh: false, reason: 'budget' },
  ]);
  assert.equal(m.held, 4);
  // the second note of the context ("nearly full") reached the model on the turn it was said
  assert.ok(model.views[5]!.some((x) => String(x.content ?? '').startsWith('[context budget] The context is nearly full')));
  // the token reminders were never said: the valve is far
  assert.ok(!model.views.flat().some((x) => String(x.content ?? '').startsWith('[token budget]')));
});

test('the loop with the manager: a fresh window changes what the transcript is from then on', async () => {
  const read = readTool();
  const registry = { get: () => read, toOpenAITools: () => [{ type: 'function' as const, function: { name: 'read', description: 'read a file', parameters: read.parameters } }] };
  const m = new ContextManager({ handoffMinEvictedChars: 0, rebuildsBeforeFresh: 1 }, async ({ evicted }) => `HANDOFF of ${evicted.map((e) => e.id).join('+')}`);
  const model = fakeModel({ readsPerTurn: 6, stopAfterFresh: true, readOnAfterFresh: 1 });
  const events: Array<{ evicted: number[]; fresh: boolean }> = [];
  const result = await runLoop({
    provider: { baseUrl: 'x', apiKey: 'k', model: 'glm-5.3' }, registry: registry as never,
    messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: TASK }],
    ctx: { cwd: '.', home: '.' }, maxContextChars: BUDGET, chatImpl: model.chat as never,
    contextManager: m,
    events: { onCompaction: (e) => events.push({ evicted: e.evicted, fresh: e.fresh }) },
  });
  assert.equal(result.reason, 'final');
  assert.equal(model.calls(), 6);
  // the prune took the ten oldest of twenty-four; the window, the eight more before the kept tail - reads 19 to 24 - that the prune had not reached: none of them is dropped unheard of
  assert.deepEqual(events, [{ evicted: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18], fresh: true }]);
  assert.equal(m.held, 18, 'every one of them can be fetched back');
  // the conversation a follow-up continues from: head, handoff, what can be fetched back, the turn's six reads, one more turn, the answer
  const files = result.messages.filter((x) => x.role === 'tool').map((x) => /^FILE (\d+):/.exec(String(x.content))?.[1]);
  assert.deepEqual(files, ['19', '20', '21', '22', '23', '24', '25', '26', '27', '28', '29', '30']);
  assert.equal(result.messages[2]!.content, `${HANDOFF_MARK}\nHANDOFF of 11+12+13+14+15+16+17+18`, 'the last handoff is the one written over what the window took away');
  // the instruction that goes with the window reached the model on the turn of the window - and on no turn after
  assert.ok(model.views[4]!.some(isFreshNote), 'in the view of the window');
  assert.ok(!model.views[5]!.some(isFreshNote), 'and not in the view after it');
  assert.ok(!result.messages.some(isFreshNote), 'and not in the conversation a follow-up continues from');
  assert.ok(model.views[5]!.some((x) => content(x) === `${HANDOFF_MARK}\nHANDOFF of 11+12+13+14+15+16+17+18`), 'the handoff itself stays');
  // the list of what can be fetched back: the newest sixteen as far as they fit, and how many more there are
  const index = String(result.messages[3]!.content).split('\n');
  assert.equal(index[0], INDEX_MARK);
  assert.equal(index[1], '#3 read {"n":3}: FILE 3: ' + 'y'.repeat(92));
  assert.equal(index[16], '#18 read {"n":18}: FILE 18: ' + 'y'.repeat(91));
  assert.equal(index[17], '… and 2 earlier one(s): search them with a query.');
  assert.equal(index.length, 18);
  assert.equal(result.messages[4]!.role, 'assistant');
  assert.equal(result.messages.at(-1)!.content, 'done');
  assert.ok(!result.messages.some((x) => String(x.content ?? '').startsWith('[context budget]')), 'the note of the context is not part of the conversation');
  pairsHold(result.messages);
});

test('the loop hands the manager what the last call measured: a prompt near the window evicts before the char budget says so', async () => {
  const read = readTool();
  const registry = { get: () => read, toOpenAITools: () => [{ type: 'function' as const, function: { name: 'read', description: 'read a file', parameters: read.parameters } }] };
  const m = new ContextManager();
  const model = fakeModel({ readsPerTurn: 3 });
  // the provider counts what is on the wire - a quarter of the chars, and the schemas on top - in a window of a thousand tokens
  const counting = async (cfg: unknown, msgs: ChatMessage[], tools: Array<{ function: { name: string } }>) => {
    const res = await model.chat(cfg, msgs, tools);
    return { ...res, usage: { prompt_tokens: Math.ceil(transcriptChars(msgs) / 4) + 100, completion_tokens: res.usage.completion_tokens } };
  };
  const events: Array<{ evicted: number[]; fresh: boolean; reason: string }> = [];
  const result = await runLoop({
    provider: { baseUrl: 'x', apiKey: 'k', model: 'm', contextWindow: 1_000 }, registry: registry as never,
    messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: TASK }],
    ctx: { cwd: '.', home: '.' }, maxContextChars: BUDGET, chatImpl: counting as never,
    contextManager: m,
    events: { onCompaction: (e) => events.push({ evicted: e.evicted, fresh: e.fresh, reason: e.reason }) },
  });
  assert.equal(result.reason, 'final');
  assert.equal(model.calls(), 5);
  // 9,882 chars is far under the budget of 20,000 - and the turn before carried 1,755 prompt tokens of a 1,000-token window. Under the budget that narrows to, the tail is over by itself too: the first turn's three reads go from outside it, the second turn's three from inside, and the latest turn's three stay whole
  assert.deepEqual(events[0], { evicted: [1, 2, 3, 4, 5, 6], fresh: false, reason: 'usage' });
  // and the recalled text coming back is over that narrowed budget again: usage, every time
  assert.ok(events.length >= 2 && events.every((e) => e.reason === 'usage' && !e.fresh), JSON.stringify(events));
  // the first three reads were still far under the budget while nothing could be evicted: nothing was reported for those turns
  assert.ok(model.views.slice(0, 3).every((v) => placeholdersOf(v).length === 0));
});

test('without the manager the loop is what it was: no recall tool, the legacy wrap-up note - on the turn it is said - and no compaction events', async () => {
  const noop = { name: 'noop', description: 'noop', parameters: { type: 'object' as const, properties: {} }, async execute() { return { output: 'x'.repeat(50_000) }; } };
  const registry = { toOpenAITools: () => [], get: () => noop };
  const toolLists: string[][] = [];
  const views: ChatMessage[][] = [];
  let turnCount = 0;
  const chat = async (_cfg: unknown, msgs: ChatMessage[], tools: Array<{ function: { name: string } }>) => {
    turnCount++;
    toolLists.push(tools.map((t) => t.function.name));
    views.push(msgs.map((x) => ({ ...x })));
    if (turnCount === 1) return { message: { role: 'assistant' as const, content: null, tool_calls: [{ id: 'c1', type: 'function' as const, function: { name: 'noop', arguments: '{}' } }] }, usage: { prompt_tokens: 10, completion_tokens: 10 } };
    return { message: { role: 'assistant' as const, content: 'done' }, usage: { prompt_tokens: 1, completion_tokens: 1 } };
  };
  let events = 0;
  const result = await runLoop({
    provider: { baseUrl: 'x', apiKey: 'k', model: 'glm-5.3' }, registry: registry as never,
    messages: [{ role: 'system', content: 'a'.repeat(60_000) }, { role: 'user', content: 'do it' }],
    ctx: { cwd: '.', home: '.' }, maxContextChars: 100_000, chatImpl: chat as never,
    events: { onCompaction: () => { events++; } },
  });
  assert.equal(result.reason, 'final');
  assert.ok(toolLists.every((names) => !names.includes(RECALL_TOOL)));
  assert.equal(events, 0);
  // 60,007 chars, then 50,000 of tool output: over the budget, nothing to evict, and the note is in the view of the turn that said it
  assert.ok(!views[0]!.some((x) => String(x.content ?? '').startsWith('[context budget]')));
  assert.match(String(views[1]!.at(-1)!.content), /^\[context budget\] Context is running low\. Wrap up the current task/);
  assert.ok(!result.messages.some((x) => String(x.content ?? '').startsWith('[context budget]')), 'and it is not part of the conversation');
});

/** `writes` passes over a transcript that grows by one read before each, with a manager that never opens a window: every pass evicts, and so writes. What each write was asked, and what the handoff was after it. */
async function writesOf(hook: HandoffHook, writes: number, settings: Record<string, number> = {}): Promise<{ asked: Array<{ mode: HandoffMode; maxChars: number; previous: string | null }>; handoffs: Array<string | null>; views: ChatMessage[][] }> {
  const modes: Array<{ mode: HandoffMode; maxChars: number; previous: string | null }> = [];
  const m = new ContextManager({ handoffMinEvictedChars: 0, ...settings, rebuildsBeforeFresh: 50 }, async (input) => { modes.push({ mode: input.mode, maxChars: input.maxChars, previous: input.previous }); return hook(input); });
  const working = transcript(4);
  const handoffs: Array<string | null> = [];
  const views: ChatMessage[][] = [];
  for (let i = 4; modes.length < writes && i < 40; i++) {
    views.push((await m.step({ messages: working, budgetChars: BUDGET })).messages);
    handoffs.push(m.handoff);
    working.push(...turn(i));
  }
  return { asked: modes, handoffs, views };
}

test('the handoff is written in sections while a section fits beside the one that stands, and again whole when none does', async () => {
  // the first handoff is 3,000 chars; every section after it answers with twice what it may be, and is cut at 1,000
  const first = 'FIRST ' + 'x'.repeat(2_994);
  const { asked, handoffs, views } = await writesOf(async ({ previous, evicted, mode, maxChars }) => ({ text: previous === null ? first : `${mode} ${evicted.map((e) => e.id).join('+')} ` + 'y'.repeat(maxChars * 2) }), 8, { handoffSectionChars: 1_000 });
  assert.deepEqual(asked.map((a) => [a.mode, a.maxChars, a.previous?.length ?? null]), [
    ['merge', 8_000, null], ['append', 1_000, 3_000], ['append', 1_000, 4_002], ['append', 1_000, 5_004], ['append', 1_000, 6_006],
    // 7,008 and a section of 1,000 do not fit in 8,000: the handoff is written again whole, from the sections as they stand
    ['merge', 8_000, 7_008], ['merge', 8_000, 8_000], ['merge', 8_000, 8_000],
  ]);
  assert.deepEqual(handoffs.map((h) => h?.length ?? null), [3_000, 4_002, 5_004, 6_006, 7_008, 8_000, 8_000, 8_000]);
  // what was written before is kept as it was, one section after the other
  assert.ok(handoffs[4]!.startsWith(first), 'the first handoff is still at the top');
  assert.equal(handoffs[4]!.slice(3_000).split('\n\nappend ').length - 1, 4, 'and four sections follow it');
  assert.equal(views[4]!.filter((m) => content(m) === `${HANDOFF_MARK}\n${handoffs[4]}`).length, 1, 'and the model is asked on all of it, under one note');
  // at the cap exactly: 3,000 standing and a section of 1,000 would be 4,000 - but for what stands between them; so the handoff is written again whole, and never grows past its cap
  const edge = await writesOf(async ({ previous }) => ({ text: previous === null ? first : 'again ' + 'z'.repeat(3_000) }), 3, { handoffSectionChars: 1_000, maxHandoffChars: 4_000 });
  assert.deepEqual([edge.asked.map((a) => a.mode), edge.handoffs.map((h) => h?.length ?? null)], [['merge', 'merge', 'merge'], [3_000, 3_006, 3_006]]);
});

test('with the default a section is as long as the whole handoff, and every write after the first writes the handoff again whole - as it was until 2026-12-16', async () => {
  assert.equal(DEFAULT_MANAGER_SETTINGS.handoffSectionChars, DEFAULT_MANAGER_SETTINGS.maxHandoffChars);
  const { asked, handoffs } = await writesOf(async ({ previous }) => ({ text: (previous === null ? 'first ' : 'again ') + 'x'.repeat(20) }), 4);
  assert.deepEqual(asked.map((a) => [a.mode, a.maxChars]), [['merge', 8_000], ['merge', 8_000], ['merge', 8_000], ['merge', 8_000]]);
  assert.deepEqual(new Set(handoffs.slice(1)), new Set(['again ' + 'x'.repeat(20)]), 'the handoff is the last write, not one write on top of another');
  // a section longer than the handoff may be is the handoff's own cap, whatever the configuration says
  assert.equal(managerSettings({ handoffSectionChars: 16_000 }).handoffSectionChars, 8_000);
  assert.equal(managerSettings({ handoffSectionChars: 16_000, maxHandoffChars: 16_000 }).handoffSectionChars, 16_000);
  assert.equal(managerSettings({ handoffSectionChars: 100 }).handoffSectionChars, 8_000, 'and a section too short to say anything is no setting');
});

test('the prompt of a section: about what was removed now only, with the handoff as it stands above it; the first handoff and one written again whole are asked as before, and the user\u2019s own words are kept for both', () => {
  const section = handoffPrompt({ previous: 'PREV', evicted: [{ id: 7, content: 'SEVEN' }], mode: 'append', maxChars: 1_500 });
  assert.match(section.system, /^You add to the handoff of a long-running agent/);
  assert.ok(section.system.includes('at most 1500 characters') && section.system.includes('what the handoff already says'));
  assert.equal(section.user, 'HANDOFF AS IT STANDS:\nPREV\n\nREMOVED FROM THE CONVERSATION, oldest first (#N is the number the agent can fetch back):\n--- #7\nSEVEN');
  const whole = handoffPrompt({ previous: 'PREV', evicted: [{ id: 7, content: 'SEVEN' }], mode: 'merge', maxChars: 8_000 });
  assert.match(whole.system, /^You write the handoff of a long-running agent/);
  assert.match(whole.user, /^PREVIOUS HANDOFF:\nPREV\n\nREMOVED FROM THE CONVERSATION/);
  // with no handoff standing there is nothing to add a section to, whatever the mode says
  assert.match(handoffPrompt({ previous: null, evicted: [], mode: 'append', maxChars: 1_500 }).system, /^You write the handoff of a long-running agent/);
  assert.deepEqual([handoffPrompt({ previous: 'P', evicted: [], mode: 'append', maxChars: 1 }, 'MY OWN RULES').system, handoffPrompt({ previous: 'P', evicted: [], mode: 'merge', maxChars: 1 }, 'MY OWN RULES').system], ['MY OWN RULES', 'MY OWN RULES']);
});
