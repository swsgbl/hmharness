/**
 * A rolling handoff (context-manager.ts, `handoffRoll`). Off by default: no real reading has kept
 * it yet (2026-12-17). The handoff that stands is a base - the last write made whole - and the
 * sections added after it. When no section fits beside it any more but one would beside the base,
 * a write rolls: the sections since the base and the outputs removed now are written into one
 * section that takes their place, and the base is kept as it is. The fifth real
 * reading (2026-12-17) found the appended section cheap per write and the handoff
 * growing to its cap - and from there a whole rewrite on every pass after.
 *
 * Every manager below asks for `handoffMinEvictedChars: 0`, a write on every pass, as
 * context-manager.test.ts does; there a section is 1,000 chars and the cap 8,000, unless said.
 * What the numbers rest on: the head (system + task) is 90 chars; a turn of `chars` counts chars
 * + 90 on the wire; a placeholder is 304.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ContextManager, DEFAULT_MANAGER_SETTINGS, HANDOFF_MARK, contextSettingsOf, contextVersionOf, handoffPrompt, managerSettings, type CompactionEvent, type HandoffInput, type ManagerSettings } from '../context-manager.ts';
import type { ChatMessage } from '../types.ts';

const BUDGET = 20_000;
const SYSTEM = 'SYSTEM PROMPT: you are a careful agent.';
const TASK = 'migrate the config loader and keep every test green';
/** the first handoff: 3,000 chars */
const FIRST = 'FIRST ' + 'x'.repeat(2_994);
const content = (m: ChatMessage): string => (typeof m.content === 'string' ? m.content : '');

/** One turn: the model reads a file, and the file comes back with `chars` of text. */
function turn(i: number, chars = 5_000): ChatMessage[] {
  return [
    { role: 'assistant', content: null, tool_calls: [{ id: `c${i}`, type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: `src/file${i}.ts` }) } }] },
    { role: 'tool', tool_call_id: `c${i}`, name: 'read_file', content: `result ${i}: ` + 'x'.repeat(chars) },
  ];
}
/** the system prompt, the task, and `n` read turns after it */
const transcript = (n: number): ChatMessage[] => [{ role: 'system', content: SYSTEM }, { role: 'user', content: TASK }, ...Array.from({ length: n }, (_, i) => turn(i)).flat()];
/** a writer that answers every write after the first with twice what it may be: the cap cuts it there */
const twice = ({ previous, evicted, mode, maxChars }: HandoffInput): string => (previous === null ? FIRST : `${mode} ${evicted.map((e) => e.id).join('+')} ` + 'y'.repeat(maxChars * 2));

interface Asked { mode: HandoffInput['mode']; maxChars: number; previous: string | null; base: string | null; ids: number[]; text: string; prompt: string }
interface Seen { kinds?: string[]; handoffChars: number | null; cut?: number; fresh: boolean; handoff: string | null; view: ChatMessage[]; during: string[] }

/** A manager that never opens a window unless told to, and a hook that records what each write was asked - the failed calls too - and the prompt the kernel makes of it. */
function recording(settings: Partial<ManagerSettings>, writer: (input: HandoffInput) => string): { manager: ContextManager; asked: Asked[] } {
  const asked: Asked[] = [];
  const manager = new ContextManager({ handoffMinEvictedChars: 0, rebuildsBeforeFresh: 50, ...settings }, async (input) => {
    // asked first: a call the writer fails is on the record too, with nothing written
    const at = asked.push({ mode: input.mode, maxChars: input.maxChars, previous: input.previous, base: input.base, ids: input.evicted.map((e) => e.id), text: '', prompt: handoffPrompt(input).user }) - 1;
    asked[at]!.text = writer(input);
    return asked[at]!.text;
  });
  return { manager, asked };
}
/** What one step reports, with the modes of the writes made during it. */
const seenOf = (r: { messages: ChatMessage[]; event: CompactionEvent | null }, handoff: string | null, during: string[]): Seen => ({ kinds: r.event?.writeKinds, handoffChars: r.event?.handoffChars ?? null, cut: r.event?.handoffCutChars, fresh: r.event?.fresh ?? false, handoff, view: r.messages, during });

/** `writes` passes that wrote, over a transcript that grows by one read before each step (a step under the budget writes nothing, and is not one of them): what the hook was asked on each write, and what each pass reported - the i-th write made on the i-th pass. */
async function run(writes: number, settings: Partial<ManagerSettings>, writer: (input: HandoffInput) => string = twice): Promise<{ asked: Asked[]; seen: Seen[] }> {
  const { manager, asked } = recording(settings, writer);
  const working = transcript(4);
  const seen: Seen[] = [];
  for (let i = 4; asked.length < writes && i < 60; i++) {
    const before = asked.length;
    const r = await manager.step({ messages: working, budgetChars: BUDGET });
    if (r.event) seen.push(seenOf(r, manager.handoff, asked.slice(before).map((a) => a.mode)));
    working.push(...turn(i));
  }
  return { asked, seen };
}

test('off by default, on only when it is exactly true - and a setting of the part only when on', () => {
  assert.equal(DEFAULT_MANAGER_SETTINGS.handoffRoll, false);
  assert.deepEqual([{}, { handoffRoll: true }, { handoffRoll: false }, { handoffRoll: 'true' as never }, { handoffRoll: 1 as never }, { handoffRoll: 'yes' as never }, { handoffRoll: null as never }].map((over) => managerSettings(over).handoffRoll), [false, true, false, false, false, false, false]);
  assert.deepEqual(contextSettingsOf({ mode: 'v2', handoffRoll: true }), { handoffRoll: true });
  assert.deepEqual(contextSettingsOf({ mode: 'v2', handoffRoll: false }), {}, 'off is the default: not a setting');
  assert.notEqual(contextVersionOf({ mode: 'v2', handoffRoll: true }), contextVersionOf({ mode: 'v2' }), 'a changed switch is a new version of the part');
  assert.equal(contextVersionOf({ mode: 'v2', handoffRoll: true }), contextVersionOf({ mode: 'v2', handoffRoll: true, maxHandoffChars: 8_000 }), 'and the same switch is the same version');
  assert.deepEqual(contextSettingsOf({ handoffRoll: true }), {}, 'on the prune it is nothing');
});

test('when no section fits beside the handoff any more but one would beside its base, the sections since the base and the batch are written into one section - and the handoff is never written again whole', async () => {
  const { asked, seen } = await run(12, { handoffSectionChars: 1_000, handoffRoll: true });
  assert.deepEqual(asked.map((a) => [a.mode, a.maxChars, a.previous?.length ?? null]), [
    ['merge', 8_000, null], ['append', 1_000, 3_000], ['append', 1_000, 4_002], ['append', 1_000, 5_004], ['append', 1_000, 6_006],
    // 7,008 and a section of 1,000 do not fit in 8,000: the four sections since the base - 4,006 chars, with what stands between them - are written again, with the batch, into one section
    ['roll', 1_000, 4_006], ['append', 1_000, 4_002], ['append', 1_000, 5_004], ['append', 1_000, 6_006], ['roll', 1_000, 4_006], ['append', 1_000, 4_002], ['append', 1_000, 5_004],
  ]);
  assert.deepEqual(seen.map((s) => s.handoff?.length ?? null), [3_000, 4_002, 5_004, 6_006, 7_008, 4_002, 5_004, 6_006, 7_008, 4_002, 5_004, 6_006]);
  // the base stays as it was written; after a roll one section stands where four did
  assert.ok(seen.slice(1).every((s) => s.handoff!.startsWith(FIRST)), 'the first handoff is the base of every one after');
  assert.deepEqual([4, 5].map((at) => seen[at]!.handoff!.slice(3_000).split('\n\n').length - 1), [4, 1]);
  assert.ok(seen[5]!.handoff!.startsWith(`${FIRST}\n\nroll `), 'and the section says what it was written from');
  assert.equal(seen[5]!.view.filter((m) => content(m) === `${HANDOFF_MARK}\n${seen[5]!.handoff}`).length, 1, 'the model is asked on the base and the rolled section, under one note');
  assert.ok(seen.every((s) => (s.handoff?.length ?? 0) <= DEFAULT_MANAGER_SETTINGS.maxHandoffChars), 'and never over the cap');
  // what a roll is asked: the sections since the base - not the base, which is given apart - and the batch
  assert.deepEqual(asked.map((a) => a.base), [null, ...Array<string>(11).fill(FIRST)]);
  assert.equal(asked[5]!.previous, seen[4]!.handoff!.slice(FIRST.length + 2), 'the standing handoff without its base');
  assert.match(asked[5]!.prompt, /^THE BASE OF THE HANDOFF \(kept as it is - do not write it again\):\nFIRST /);
  assert.equal((asked[5]!.prompt.match(/^append \d+(?:\+\d+)* /gm) ?? []).length, 4, 'the four sections since the base are in the prompt');
  // the pass says how each of its writes was made; and the roll ran past its section, as every write here does: the cap took the rest off, and that is said too
  assert.deepEqual(seen.map((s) => s.kinds), [['merge'], ['append'], ['append'], ['append'], ['append'], ['roll'], ['append'], ['append'], ['append'], ['roll'], ['append'], ['append']]);
  assert.deepEqual(seen.map((s) => s.cut ?? 0), [0, ...asked.slice(1).map((a) => a.text.length - 1_000)]);
  assert.deepEqual(seen.map((s) => s.handoffChars), seen.map((s) => s.handoff?.length ?? null));
});

test('under a cap that holds the base and one section, every write after that section is a roll - of the one section before it and the batch', async () => {
  const { asked, seen } = await run(5, { handoffSectionChars: 1_000, maxHandoffChars: 4_000, handoffRoll: true }, ({ previous, mode, maxChars }) => (previous === null ? FIRST.slice(0, 2_000) : `${mode} ` + 'y'.repeat(maxChars * 2)));
  assert.deepEqual(asked.map((a) => [a.mode, a.previous?.length ?? null]), [['merge', null], ['append', 2_000], ['roll', 1_000], ['roll', 1_000], ['roll', 1_000]]);
  assert.deepEqual(seen.map((s) => s.handoff?.length ?? null), [2_000, 3_002, 3_002, 3_002, 3_002]);
  assert.deepEqual(seen.map((s) => s.kinds), [['merge'], ['append'], ['roll'], ['roll'], ['roll']]);
});

test('when not even one section fits beside the base, the handoff is written again whole - as it was', async () => {
  const { asked, seen } = await run(3, { handoffSectionChars: 1_000, maxHandoffChars: 4_000, handoffRoll: true }, ({ previous }) => (previous === null ? FIRST : 'again ' + 'z'.repeat(3_000)));
  assert.deepEqual([asked.map((a) => a.mode), seen.map((s) => s.handoff?.length ?? null)], [['merge', 'merge', 'merge'], [3_000, 3_006, 3_006]]);
});

test('the prompt of a roll: the base apart, to be left as it is; the sections since it, whose place the section takes; and what was removed now', () => {
  const roll = handoffPrompt({ previous: 'S1\n\nS2', base: 'BASE', evicted: [{ id: 7, content: 'SEVEN' }], mode: 'roll', maxChars: 1_500 });
  assert.match(roll.system, /^You add to the handoff of a long-running agent/);
  assert.ok(roll.system.includes('Write ONE section') && roll.system.includes('at most 1500 characters') && roll.system.includes('what the base already says'));
  assert.equal(roll.user, 'THE BASE OF THE HANDOFF (kept as it is - do not write it again):\nBASE\n\nSECTIONS ADDED SINCE THE BASE (your section takes their place):\nS1\n\nS2\n\nREMOVED FROM THE CONVERSATION, oldest first (#N is the number the agent can fetch back):\n--- #7\nSEVEN');
  // with no base given, the sections and the batch are asked for all the same; with no length given, the setting's
  const bare = handoffPrompt({ previous: 'S1', evicted: [], mode: 'roll' });
  assert.equal(bare.user, 'SECTIONS ADDED SINCE THE BASE (your section takes their place):\nS1\n\nREMOVED FROM THE CONVERSATION, oldest first (#N is the number the agent can fetch back):\n');
  assert.ok(bare.system.includes(`at most ${DEFAULT_MANAGER_SETTINGS.handoffSectionChars} characters`));
  // with nothing standing there is nothing to take the place of, whatever the mode says
  assert.match(handoffPrompt({ previous: null, evicted: [], mode: 'roll', base: null }).system, /^You write the handoff of a long-running agent/);
  // and the user's own words are kept for a roll, as for the others
  assert.deepEqual((['merge', 'append', 'roll'] as const).map((mode) => handoffPrompt({ previous: 'P', evicted: [], mode, maxChars: 1 }, 'MY OWN RULES').system), ['MY OWN RULES', 'MY OWN RULES', 'MY OWN RULES']);
});

test('off - the default, and anything but exactly true - a full handoff is written again whole, as it was until now', async () => {
  for (const handoffRoll of [undefined, false, 'true', 1] as const) {
    const { asked, seen } = await run(6, { handoffSectionChars: 1_000, ...(handoffRoll === undefined ? {} : { handoffRoll: handoffRoll as never }) });
    assert.deepEqual(asked.map((a) => a.mode), ['merge', 'append', 'append', 'append', 'append', 'merge'], `handoffRoll: ${String(handoffRoll)}`);
    assert.deepEqual(seen.map((s) => s.handoff?.length ?? null), [3_000, 4_002, 5_004, 6_006, 7_008, 8_000], `and the handoff written again whole is the last write alone, with nothing of the sections after it: handoffRoll: ${String(handoffRoll)}`);
  }
});

test('a hook that fails on a roll changes nothing: the batch goes back, the handoff stands as it did, and the next write is the same roll again', async () => {
  let rolls = 0;
  const { asked, seen } = await run(7, { handoffSectionChars: 1_000, handoffRoll: true }, (input) => {
    if (input.mode === 'roll' && rolls++ === 0) throw new Error('the writer is down');
    return twice(input);
  });
  assert.deepEqual(seen.map((s) => s.kinds), [['merge'], ['append'], ['append'], ['append'], ['append'], ['roll'], ['roll']]);
  assert.deepEqual([seen[5]!.handoff, seen[5]!.handoffChars, seen[5]!.cut], [seen[4]!.handoff, 7_008, undefined], 'the handoff stands as it did, and nothing was cut');
  assert.equal(seen[6]!.handoff?.length, 4_002, 'the next write rolls');
  assert.deepEqual([asked[6]!.mode, asked[6]!.previous], ['roll', asked[5]!.previous], 'over the same sections since the base');
  assert.deepEqual(asked[6]!.ids.slice(0, asked[5]!.ids.length), asked[5]!.ids, 'and the batch that failed comes first, with what was evicted since after it');
});

test('a window about to open writes over everything that waits as the rule says - a roll, then sections after it, a roll again - and the pass says how each write was made, the pass inside the window included', async () => {
  // a write shows one read at a time, so passes evict more than they write up: by the sixth write - the first that finds no room for a section - a backlog waits, and the window due hands it all to the hook
  const { manager, asked } = recording({ handoffSectionChars: 1_000, handoffRoll: true, rebuildsBeforeFresh: 6, summarizeMaxChars: 6_000 }, twice);
  let working = transcript(4);
  let fresh: Seen | undefined;
  for (let i = 4; i < 60 && !fresh; i++) {
    const before = asked.length;
    const r = await manager.step({ messages: working, budgetChars: BUDGET, turn: i });
    if (r.working) working = r.working;
    if (r.event?.fresh) fresh = seenOf(r, manager.handoff, asked.slice(before).map((a) => a.mode));
    working.push(...turn(i), ...turn(i + 1));
    i++;
  }
  assert.ok(fresh, 'a window opened');
  assert.deepEqual(fresh.kinds, fresh.during, 'every call of the step is on the pass, in order');
  assert.match(fresh.during.join(' '), /^roll(( append){3} roll)*( append){0,3}$/, 'the first write finds the handoff full and rolls; three sections fit after a roll, then the next rolls');
  assert.equal(fresh.during.length > 1 && fresh.during[1], 'append', 'what waited is written up after the roll, section by section');
  assert.ok(manager.handoff!.startsWith(FIRST), 'the base is still the first handoff, whatever was written over what waited');
  assert.ok(working.some((m) => content(m).startsWith(`${HANDOFF_MARK}\n${FIRST}`)), 'and it is in the new window, at the top');
  assert.equal(fresh.handoffChars, manager.handoff!.length, 'the pass says how long the handoff stood after it');
});

test('with handoffRollAfter 1 the handoff stands at the base and one section: one section is appended, and every write after it rolls', async () => {
  const { asked, seen } = await run(6, { handoffSectionChars: 1_000, handoffRoll: true, handoffRollAfter: 1 }, twice);
  // a roll is asked over the sections since the base only: here the one section that stands
  assert.deepEqual(asked.map((a) => [a.mode, a.previous?.length ?? null]), [['merge', null], ['append', 3_000], ['roll', 1_000], ['roll', 1_000], ['roll', 1_000], ['roll', 1_000]]);
  assert.deepEqual(seen.map((s) => s.handoff?.length ?? null), [3_000, 4_002, 4_002, 4_002, 4_002, 4_002]);
  assert.ok(seen.slice(2).every((s) => s.handoff!.startsWith(`${FIRST}\n\nroll `)), 'the base, then one section that says it was rolled');
  // two: after a roll one more section fits, then the next write rolls - the handoff stands at the base and one or two sections
  const two = await run(7, { handoffSectionChars: 1_000, handoffRoll: true, handoffRollAfter: 2 }, twice);
  assert.deepEqual([two.asked.map((a) => a.mode), two.asked.map((a) => a.previous?.length ?? null), two.seen.map((s) => s.handoff?.length ?? null)], [['merge', 'append', 'append', 'roll', 'append', 'roll', 'append'], [null, 3_000, 4_002, 2_002, 4_002, 2_002, 4_002], [3_000, 4_002, 5_004, 4_002, 5_004, 4_002, 5_004]]);
});

test('handoffRollAfter is 0 by default - as many sections as fit; a number out of its range is no setting; and with the roll off it changes nothing', async () => {
  assert.equal(DEFAULT_MANAGER_SETTINGS.handoffRollAfter, 0);
  assert.deepEqual([{}, { handoffRollAfter: 1 }, { handoffRollAfter: 1.6 }, { handoffRollAfter: 8 }, { handoffRollAfter: 12 }, { handoffRollAfter: -1 }, { handoffRollAfter: 'x' as never }].map((over) => managerSettings(over).handoffRollAfter), [0, 1, 2, 8, 0, 0, 0]);
  assert.deepEqual(contextSettingsOf({ mode: 'v2', handoffRollAfter: 0 }), {}, 'zero is the default: not a setting');
  assert.deepEqual(contextSettingsOf({ mode: 'v2', handoffRollAfter: 1 }), { handoffRollAfter: 1 });
  assert.notEqual(contextVersionOf({ mode: 'v2', handoffRoll: true }), contextVersionOf({ mode: 'v2', handoffRoll: true, handoffRollAfter: 1 }), 'a changed number is a new version of the part');
  const off = await run(6, { handoffSectionChars: 1_000, handoffRollAfter: 1 }, twice);
  assert.deepEqual([off.asked.map((a) => a.mode), off.seen.map((s) => s.handoff?.length ?? null)], [['merge', 'append', 'append', 'append', 'append', 'merge'], [3_000, 4_002, 5_004, 6_006, 7_008, 8_000]], 'with the roll off the sections are appended as they fit, and the full handoff is written again whole');
});
