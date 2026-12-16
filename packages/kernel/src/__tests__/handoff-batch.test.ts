/**
 * A handoff written over what was evicted once enough of it waits (context-manager.ts,
 * `handoffMinEvictedChars`). 20,000 by default since the third real reading (2026-12-17); 0, a write on
 * every pass, as it was until then - on a real run under a small window a pass came on almost every
 * turn (18 in 25), and writing the handoffs took 21.5 of the run's 26.6 minutes (1,595,147 ms on its
 * record). On the reading with 20,000, 9 of 14 passes and 6 of 18 wrote a handoff, where every pass
 * wrote before (18 of 18, 12 of 12).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ContextManager, DEFAULT_MANAGER_SETTINGS, managerSettings } from '../context-manager.ts';
import type { ChatMessage } from '../types.ts';

const BUDGET = 20_000;
const SYSTEM = 'SYSTEM PROMPT: you are a careful agent.';
const TASK = 'migrate the config loader and keep every test green';

/** One turn: the model reads a file, and the file comes back with `chars` of text. */
function turn(i: number, chars = 5_000): ChatMessage[] {
  return [
    { role: 'assistant', content: null, tool_calls: [{ id: `c${i}`, type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: `src/file${i}.ts` }) } }] },
    { role: 'tool', tool_call_id: `c${i}`, name: 'read_file', content: `result ${i}: ` + 'x'.repeat(chars) },
  ];
}
/** the system prompt, the task, and `n` read turns after it */
const transcript = (n: number, chars = 5_000): ChatMessage[] => [{ role: 'system', content: SYSTEM }, { role: 'user', content: TASK }, ...Array.from({ length: n }, (_, i) => turn(i, chars)).flat()];
/** a hook that writes one line and remembers what it was asked */
function hookThatCounts(): { calls: Array<{ previous: string | null; ids: number[] }>; hook: (input: { previous: string | null; evicted: Array<{ id: number }> }) => Promise<string> } {
  const calls: Array<{ previous: string | null; ids: number[] }> = [];
  const hook = async ({ previous, evicted }: { previous: string | null; evicted: Array<{ id: number }> }) => {
    calls.push({ previous, ids: evicted.map((e) => e.id) });
    return `HANDOFF ${calls.length} from ${evicted.map((e) => e.id).join('+')}`;
  };
  return { calls, hook };
}

test('the default is 20,000; the setting is read as the others are, and 0 is a write on every pass', () => {
  assert.equal(DEFAULT_MANAGER_SETTINGS.handoffMinEvictedChars, 20_000);
  assert.deepEqual(
    [{}, { handoffMinEvictedChars: 12_345.4 }, { handoffMinEvictedChars: -1 }, { handoffMinEvictedChars: 'x' as never }, { handoffMinEvictedChars: 10_000_000 }, { handoffMinEvictedChars: 0 }, { handoffMinEvictedChars: 500_000 }].map((over) => managerSettings(over).handoffMinEvictedChars),
    [20_000, 12_345, 20_000, 20_000, 20_000, 0, 500_000],
  );
});

test('by default, a pass that evicted less than 20,000 chars writes nothing - what waits is held, and can be fetched back - and the write that comes covers everything that waited', async () => {
  const { calls, hook } = hookThatCounts();
  const m = new ContextManager({}, hook as never);
  // the working transcript, as the loop keeps it: one array, a turn more after every pass
  const messages = transcript(6);
  // a first pass over six reads of 5,000 chars: three outputs go (15,030 chars), and that is under the minimum
  const first = await m.step({ messages, budgetChars: BUDGET, turn: 1 });
  assert.deepEqual([first.event?.evicted, first.event?.writes, first.event?.handoffChars, calls.length], [[1, 2, 3], 0, null, 0]);
  assert.equal(first.messages.filter((x) => String(x.content ?? '').startsWith('[earlier tool output #')).length, 3, 'the outputs are out of the view all the same');
  assert.equal(m.answer({ id: 1 }), `result 0: ` + 'x'.repeat(5_000), 'and in the store: the model can fetch back what was evicted before any handoff speaks of it');
  // a turn more, and a pass: one more output goes, and what waits is the minimum - one write, over all four
  messages.push(...turn(6));
  const second = await m.step({ messages, budgetChars: BUDGET, turn: 2 });
  assert.deepEqual([second.event?.evicted, second.event?.writes], [[4], 1]);
  assert.deepEqual(calls, [{ previous: null, ids: [1, 2, 3, 4] }]);
  assert.deepEqual([second.event?.handoffChars, m.held, m.handoff], ['HANDOFF 1 from 1+2+3+4'.length, 4, 'HANDOFF 1 from 1+2+3+4']);
  // a turn more, and a pass that evicts one: under the minimum once more - nothing written, the handoff as it stands, and what went waits
  messages.push(...turn(7));
  const third = await m.step({ messages, budgetChars: BUDGET, turn: 3 });
  assert.deepEqual([third.event?.evicted, third.event?.writes, third.event?.handoffChars, calls.length], [[5], 0, 'HANDOFF 1 from 1+2+3+4'.length, 1]);
});

test('0 asked: a write on every pass, as it was until 2026-12-17 - each over what that pass evicted', async () => {
  const { calls, hook } = hookThatCounts();
  const m = new ContextManager({ handoffMinEvictedChars: 0 }, hook as never);
  const messages = transcript(6);
  const first = await m.step({ messages, budgetChars: BUDGET, turn: 1 });
  assert.deepEqual([first.event?.evicted, first.event?.writes, first.event?.handoffChars], [[1, 2, 3], 1, 'HANDOFF 1 from 1+2+3'.length]);
  messages.push(...turn(6));
  const second = await m.step({ messages, budgetChars: BUDGET, turn: 2 });
  assert.deepEqual([second.event?.evicted, second.event?.writes], [[4], 1]);
  messages.push(...turn(7));
  const third = await m.step({ messages, budgetChars: BUDGET, turn: 3 });
  assert.deepEqual([third.event?.evicted, third.event?.writes, calls.map((c) => c.ids)], [[5], 1, [[1, 2, 3], [4], [5]]]);
});

test('exactly the minimum is enough', async () => {
  // six reads under a budget the transcript is over by two outputs (5,010 chars each): two go and it fits
  const atIt = hookThatCounts();
  const enough = await new ContextManager({ handoffMinEvictedChars: 10_020 }, atIt.hook as never).step({ messages: transcript(6), budgetChars: 24_000 });
  assert.deepEqual([enough.event?.evicted, enough.event?.writes, atIt.calls.map((c) => c.ids)], [[1, 2], 1, [[1, 2]]]);
  const overIt = hookThatCounts();
  const notYet = await new ContextManager({ handoffMinEvictedChars: 10_021 }, overIt.hook as never).step({ messages: transcript(6), budgetChars: 24_000 });
  assert.deepEqual([notYet.event?.evicted, notYet.event?.writes, overIt.calls.length], [[1, 2], 0, 0]);
});

test('a window about to open writes over everything that waits, whatever the minimum says - it opens only on a handoff', async () => {
  const { calls, hook } = hookThatCounts();
  // six reads of 20,000 chars under a budget of 20,000: the latest turn alone is over it, so no pass can bring the view under - and the minimum is past all that five outputs hold
  const m = new ContextManager({ handoffMinEvictedChars: 500_000, rebuildsBeforeFresh: 1 }, hook as never);
  const r = await m.step({ messages: transcript(6, 20_000), budgetChars: BUDGET, turn: 3 });
  assert.deepEqual([r.event?.fresh, r.event?.writes, calls.length], [true, 3, 3], 'a write over the first two that wait, then the window, then a write over each of the rest as it fits what the hook is shown at once');
  assert.deepEqual(calls.map((c) => c.ids), [[1, 2], [3, 4], [5]]);
  assert.ok(r.working, 'the window opened');
});
