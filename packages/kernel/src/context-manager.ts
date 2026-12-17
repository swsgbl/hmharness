/**
 * @hmharness/kernel - context-manager (context management, second version)
 *
 * The legacy prune (context.ts) keeps the head of each evicted tool output
 * and nothing else; with a summarize hook the evicted text is distilled, 120
 * words at a time, into one rolling digest. Two things go missing on a long
 * run: the original of what was evicted (the model goes and reads the file
 * again - 20+ turns of a 2026-10-07 session were re-verification), and the
 * state a 120-word digest has no room for.
 *
 * This module adds, all of it opt-in (HmhConfig.contextManager.mode === 'v2'):
 * - recall: every evicted tool output gets a number, its placeholder names
 *   it, and the loop serves `recall_context` from a store - nothing evicted is
 *   lost while the run lasts
 * - a structured handoff: fixed sections, a cap of its own, merged with the
 *   one before instead of rewritten - or, when a section fits beside the one
 *   that stands (`handoffSectionChars`), one section more about what was
 *   evicted since, and the handoff before kept as it is
 * - a rolling handoff (`handoffRoll`; off by default, until a real reading
 *   keeps it): when one more section would not fit beside the handoff that
 *   stands but would beside its base - the last write made whole - the
 *   sections added since the base and the outputs removed now are written
 *   into one section, and the base stays as it is. Only when not even that
 *   fits is the handoff written again whole. The fifth real reading (2026-12-17)
 *   found the appended section cheap per write and the handoff growing to its
 *   cap - and from there a whole rewrite on every pass: the roll keeps the
 *   cheap write and bounds what is rewritten
 * - a handoff written over what was evicted once enough of it waits
 *   (`handoffMinEvictedChars`; 20,000 by default, 0 for a write on every
 *   pass) - and always over everything that waits when a window is about
 *   to open
 * - a trigger on the usage the provider reports: the transcript's chars say
 *   nothing about the system prompt, the tool schemas and what was injected
 * - a fresh window after several rebuilds, or when pruning could not bring
 *   the transcript under its budget: the placeholders go, the handoff and the
 *   recent turns stay; what the window takes away and the prune had not
 *   reached yet is held for recall, and written into the handoff first
 * - a tail that is over the budget by itself is evicted inside, the oldest
 *   output first and the latest turn's results kept whole: until 2026-12-16
 *   the last eight messages were left whole, whatever their size, and the
 *   model was asked on a view several times its budget
 * - an event per compaction, for the session log
 *
 * Nothing here calls a model: the handoff text comes from the hook given. No
 * hook, or a hook that fails, leaves the deterministic prune - and what was
 * waiting for the hook waits still.
 */
import { createHash } from 'node:crypto';
import { HEADSTONE_CHARS, protectedRange, shortenCalls, textOf, transcriptChars, type ContextWrite } from './context.ts';
import type { RegistryLike } from './loop-types.ts';
import type { TokenUsage } from './provider.ts';
import type { ChatMessage, HmhConfig, Tool } from './types.ts';

/** What the last model call measured: the prompt tokens the provider counted, and the chars of the transcript view it was asked on. */
export interface LastUsage { promptTokens: number; viewChars: number }

export const RECALL_TOOL = 'recall_context';
export const HANDOFF_MARK = '[handoff: the work so far]';
/** Said once, with the window it belongs to: the loop takes it out of the transcript after the first model call (a standing order to read everything again would cost a re-verification every turn). */
export const FRESH_NOTE_MARK = '[handoff: just written]';
export const FRESH_NOTE = `${FRESH_NOTE_MARK}\nThe conversation was just compacted into the handoff above. Before acting, read again any file or command you were in the middle of, then continue with the next steps.`;
/** A fresh window takes the placeholders away, and with them the numbers: this note says what the store still holds. */
export const INDEX_MARK = '[removed outputs you can fetch back with recall_context]';
const INDEX_MAX_CHARS = 2_000;

/** The sections of a handoff, in the order they are written. */
export const HANDOFF_SECTIONS = [
  'goal and constraints',
  'progress, with how each step was verified',
  'decisions, each with its reason',
  'files, identifiers and commands that worked',
  'errors met and their fixes',
  'open questions',
  'next steps',
] as const;

export interface ManagerSettings {
  /** The most a handoff may be, in chars */
  maxHandoffChars: number;
  /** The most one appended section of a handoff is, in chars. While a section of this length fits beside the handoff that stands (`maxHandoffChars`), a write adds one about what was evicted since and keeps the handoff before as it is; when none fits, the handoff is written again whole. The default is the handoff's own cap: then no second section ever fits, and every write after the first is a merge - as it was until 2026-12-16, when a real run under a small window spent most of its time rewriting a full handoff on every pass. */
  handoffSectionChars: number;
  /** Whether the handoff rolls when no section fits beside it any more. The handoff that stands is a base - the last write made whole - and the sections added after it. With this on, a write that could not append one more section rolls instead: the sections added since the base and the outputs removed now are written into one section, of `handoffSectionChars` at most, and the base is kept as it is; the handoff is written again whole only when a section would not fit beside the base either. Off by default: no real reading has kept it yet - the sixth (2026-12-17) and the seventh (2026-12-18). What the two found: the roll writes short and keeps the handoff under its cap, and what decides the handoff's length is the first write, the base. A short base, and the handoff stands shorter than one rewritten whole; a long one, and no section fits beside it until a whole write happens to come out small - then the handoff sits at the base and a section, longer than one rewritten whole. */
  handoffRoll: boolean;
  /** With `handoffRoll` on, a write rolls once this many sections stand since the base - the one after them is not appended but written, with the batch, into the section that takes their place - so the handoff stands at the base and at most this many sections. 0 (the default): as many sections as fit beside the base, and a roll comes only when one more would not - the sixth real reading (2026-12-17) then found the handoff standing at the base and one or two sections, 13% longer on average than one rewritten whole. At 1 the seventh (2026-12-18) found the same from the other side: a first handoff of 3,391 chars left the handoff at the base and one section, 0.74 of the default's mean; one of 7,267 left no room beside the base, the whole writes went on, and the handoff then sat at 7,600 to 7,912 - 1.16 of the default's mean. Nothing changes while `handoffRoll` is off. */
  handoffRollAfter: number;
  /** A handoff is written over what was evicted only once at least this many chars of evicted output wait; 20,000 by default (2026-12-17, on a real reading: with it the handoff writes took 1,181,716 against 1,426,867 ms on one pair and 387,499 against 650,689 on the other, and the runs were shorter; 0, a write on every pass, as it was until then). On a real run under a small window a pass came on almost every turn - 18 in 25 - and writing the handoffs took 21.5 of its 26.6 minutes. What waits is in the store all the same, and can be fetched back; a window that is about to open writes over everything that waits, whatever this says. */
  handoffMinEvictedChars: number;
  /** A fresh window opens after the handoff has been rebuilt this many times */
  rebuildsBeforeFresh: number;
  /** The share of the model's window at which the usage the provider reports starts a compaction */
  usageTrigger: number;
  /** Messages kept after a fresh window, from a turn boundary */
  keepRecentMessages: number;
  /** The most the store of evicted outputs holds, in chars; the oldest go first */
  storeMaxChars: number;
  /** The most of one evicted output the hook is shown: its head, and its tail */
  summarizeChunkChars: number;
  /** The most the hook is shown at once, over all outputs */
  summarizeMaxChars: number;
}

export const DEFAULT_MANAGER_SETTINGS: Readonly<ManagerSettings> = {
  maxHandoffChars: 8_000,
  handoffSectionChars: 8_000,
  handoffRoll: false,
  handoffRollAfter: 0,
  handoffMinEvictedChars: 20_000,
  rebuildsBeforeFresh: 4,
  usageTrigger: 0.75,
  keepRecentMessages: 8,
  storeMaxChars: 2_000_000,
  summarizeChunkChars: 6_000,
  summarizeMaxChars: 48_000,
};

/** One `recall_context` call returns at most this many chars of an output. */
export const RECALL_MAX_CHARS = 20_000;
/** And at least this many, whatever room one tool result has: a page never shrinks under it to fit. */
const MIN_PAGE_CHARS = 1_000;
/** What stands between two sections of a handoff. */
const SECTION_GAP = '\n\n';
const SEARCH_HITS = 10;

/** The settings in force: a number is used only when it is finite and in
 *  its own range; anything else - absent, a string, out of range - is the default. The one switch is on only when it is exactly true. */
export function managerSettings(over: Partial<ManagerSettings> = {}): ManagerSettings {
  const inRange = <K extends keyof ManagerSettings>(key: K, low: number, high: number): ManagerSettings[K] => {
    const v = over[key];
    return typeof v === 'number' && Number.isFinite(v) && v >= low && v <= high ? v : DEFAULT_MANAGER_SETTINGS[key];
  };
  const maxHandoffChars = inRange('maxHandoffChars', 500, 60_000);
  return {
    maxHandoffChars,
    // a section longer than the whole handoff may be is no section: it is the handoff's own cap
    handoffSectionChars: Math.min(inRange('handoffSectionChars', 250, 60_000), maxHandoffChars),
    handoffRoll: over.handoffRoll === true,
    handoffRollAfter: Math.round(inRange('handoffRollAfter', 0, 8)),
    handoffMinEvictedChars: Math.round(inRange('handoffMinEvictedChars', 0, 500_000)),
    rebuildsBeforeFresh: Math.round(inRange('rebuildsBeforeFresh', 1, 50)),
    usageTrigger: inRange('usageTrigger', 0.3, 0.95),
    keepRecentMessages: Math.round(inRange('keepRecentMessages', 2, 40)),
    storeMaxChars: inRange('storeMaxChars', 100_000, 20_000_000),
    summarizeChunkChars: inRange('summarizeChunkChars', 500, 20_000),
    summarizeMaxChars: inRange('summarizeMaxChars', 1_000, 200_000),
  };
}

/** The second manager's settings as a configuration has them beyond their defaults, by name and in a fixed order: the setting of the part `context.management`, as content. A switch is a setting only when it is on. Nothing on the prune - its only setting is a prompt, and a prompt names itself. A value the manager would read as a default - absent, out of range, or the default itself - is not a setting. */
export function contextSettingsOf(cm: HmhConfig['contextManager'] | undefined): Partial<ManagerSettings> {
  if (cm?.mode !== 'v2') return {};
  const resolved = managerSettings(cm);
  const out: Partial<ManagerSettings> = {};
  for (const key of Object.keys(DEFAULT_MANAGER_SETTINGS) as Array<keyof ManagerSettings>) {
    if (resolved[key] !== DEFAULT_MANAGER_SETTINGS[key]) (out as Partial<Record<keyof ManagerSettings, number | boolean>>)[key] = resolved[key];
  }
  return out;
}

/** Eight hex signs of those settings: the part's version. The same setting is always the same name, and a changed setting is a new one. Null at the defaults, and on the prune. */
export function contextVersionOf(cm: HmhConfig['contextManager'] | undefined): string | null {
  const settings = contextSettingsOf(cm);
  const lines = Object.keys(settings).map((key) => `${key}=${JSON.stringify(settings[key as keyof ManagerSettings])}`);
  return lines.length ? createHash('sha256').update(lines.join('\n')).digest('hex').slice(0, 8) : null;
}

export interface EvictedOutput { id: number; content: string }

/** How one write of the handoff is made. `merge`: the handoff is written again whole, from the one before and what was evicted since. `append`: the one before is kept as it is, and one section is added about what was evicted since. `roll` (`handoffRoll`): the handoff is a base - the last write made whole - and the sections added after it; no section fits beside it any more, but one would beside the base: the sections added since the base and what was evicted now are written into one section that takes their place, and the base is kept as it is. */
export type HandoffMode = 'append' | 'merge' | 'roll';

/** What a write of the handoff is asked: the handoff before (null until one stands) - on a roll, the sections added since the base, which the write takes the place of - the base of a roll, what was evicted and not yet written up, how the write is made, and the most it may be - a longer text is cut there. */
export interface HandoffInput { previous: string | null; evicted: EvictedOutput[]; mode: HandoffMode; maxChars: number; base: string | null }

/** Writes the handoff from the one before and what was evicted since. A rejected promise leaves the prune as it is. A hook that says what its call spent has it counted in the run's usage (`ContextManager.step`, `onSpend`). */
export type HandoffHook = (input: HandoffInput) => Promise<ContextWrite>;

export interface CompactionEvent {
  turn: number;
  /** 'budget': the transcript was over its chars. 'usage': it was not, and the count the provider reported said the whole prompt was near the window. */
  reason: 'budget' | 'usage';
  /** Chars of what the model is asked on, before and after; the handoff is counted */
  charsBefore: number;
  charsAfter: number;
  /** the outputs evicted on this pass, oldest first */
  evicted: number[];
  /** calls of earlier turns whose arguments were cut to their head on this pass; absent when there were none */
  shortenedCalls?: number;
  /** the handoff after this pass; null when there is none */
  handoffChars: number | null;
  /** a fresh window was opened */
  fresh: boolean;
  /** What the calls of the hook cost on this pass: how many were made, how long they took together, and what they spent as the hook said it (nothing, or a hook that said nothing: zero). A pass that wrote nothing reports zeros. On the pass that opens a fresh window the pass inside it is included. Until 2026-12-16 a pass said nothing of this, and a run under a small window - a handoff written on most turns, one to three minutes each - read as if the model were what was slow. */
  writes: number;
  writeMs: number;
  writeUsage: TokenUsage;
  /** Chars the cap (`maxChars`) took off what the hook wrote on this pass: the write ran past the cap it was given, and the back of it is gone. Absent when no write did. Until 2026-12-17 the merge prompt did not state the cap, and on the third real reading every write under a cap of 4,000 ran past it - the model wrote as long as under 8,000 (1,726 to 2,025 completion tokens a write) and the cap cut after the write. */
  handoffCutChars?: number;
  /** How each call of the hook on this pass was made - `merge`, `append` or `roll` - in order; absent when there was none. The count alone could not tell a handoff written again whole from one more section, and a run that rewrote a full handoff on most of its turns read like any other (the two real readings of 2026-12-17). On the pass that opens a fresh window the writes of the pass inside it follow. */
  writeKinds?: HandoffMode[];
}

/** What a pass's writes cost, as the event says it. */
type WriteCost = Pick<CompactionEvent, 'writes' | 'writeMs' | 'writeUsage'> & { handoffCutChars: number; kinds: HandoffMode[] };
const noWrites = (): WriteCost => ({ writes: 0, writeMs: 0, writeUsage: { promptTokens: 0, completionTokens: 0 }, handoffCutChars: 0, kinds: [] });
const addUsage = (into: TokenUsage, spent: TokenUsage): void => {
  into.promptTokens += spent.promptTokens;
  into.completionTokens += spent.completionTokens;
};
/** The cost of a pass, with the cost of the pass inside a fresh window it opened. */
const plus = (outer: WriteCost, inner: WriteCost | undefined): WriteCost => (inner ? { writes: outer.writes + inner.writes, writeMs: outer.writeMs + inner.writeMs, writeUsage: { promptTokens: outer.writeUsage.promptTokens + inner.writeUsage.promptTokens, completionTokens: outer.writeUsage.completionTokens + inner.writeUsage.completionTokens }, handoffCutChars: outer.handoffCutChars + inner.handoffCutChars, kinds: [...outer.kinds, ...inner.kinds] } : outer);
/** The cost as an event carries it: the chars the cap cut and how each write was made only when there were any. */
const costOf = (cost: WriteCost): Pick<CompactionEvent, 'writes' | 'writeMs' | 'writeUsage'> & { handoffCutChars?: number; writeKinds?: HandoffMode[] } => ({ writes: cost.writes, writeMs: cost.writeMs, writeUsage: cost.writeUsage, ...(cost.handoffCutChars ? { handoffCutChars: cost.handoffCutChars } : {}), ...(cost.kinds.length ? { writeKinds: cost.kinds } : {}) });

export interface StepResult {
  /** What the model is asked on: the transcript with its placeholders and the handoff */
  messages: ChatMessage[];
  /** Set when a fresh window was opened: what the working transcript is from now on. */
  working?: ChatMessage[];
  event: CompactionEvent | null;
}

/** The prompt of the handoff hook. `system` may be replaced by the user's own (HmhConfig.contextManager.handoffPrompt). */
export function handoffPrompt(input: { previous: string | null; evicted: EvictedOutput[]; mode?: HandoffMode; maxChars?: number; base?: string | null }, system?: string): { system: string; user: string } {
  const removed = `REMOVED FROM THE CONVERSATION, oldest first (#N is the number the agent can fetch back):\n${input.evicted.map((e) => `--- #${e.id}\n${e.content}`).join('\n')}`;
  // one section more: about this batch only, and short - the handoff before is kept as it is, so nothing of it is written again
  if (input.mode === 'append' && input.previous !== null) {
    return {
      system: system?.trim() || `You add to the handoff of a long-running agent: what a fresh instance needs in order to continue the work without reading the whole transcript again. A handoff already stands, below. Write one more section about only the outputs removed now - what they establish, what is still open - as short bullets, at most ${input.maxChars ?? DEFAULT_MANAGER_SETTINGS.handoffSectionChars} characters in all. Keep names exactly as they appear (paths, identifiers, commands, versions, numbers); say what is done and how it was verified, apart from what was only attempted; keep a decision only together with its reason; leave out raw listings, repetition, what the handoff already says, and anything the next instance can read again from a file that still exists. Write nothing else.`,
      user: `HANDOFF AS IT STANDS:\n${input.previous}\n\n${removed}`,
    };
  }
  // a roll: the sections added since the base are written again, with this batch, into one section that takes their place - the base is shown so that nothing of it is said again, and is not written
  if (input.mode === 'roll' && input.previous !== null) {
    return {
      system: system?.trim() || `You add to the handoff of a long-running agent: what a fresh instance needs in order to continue the work without reading the whole transcript again. The handoff has two parts: a base, written once and kept as it is, and sections added since. Write ONE section that takes the place of those sections: carry forward what in them a fresh instance still needs, and add what the outputs removed now establish and what is still open - as short bullets, at most ${input.maxChars ?? DEFAULT_MANAGER_SETTINGS.handoffSectionChars} characters in all. Keep names exactly as they appear (paths, identifiers, commands, versions, numbers); say what is done and how it was verified, apart from what was only attempted; keep a decision only together with its reason, and say when a later one replaces an earlier; leave out raw listings, repetition, what the base already says, and anything the next instance can read again from a file that still exists. Write nothing else.`,
      user: (input.base ? `THE BASE OF THE HANDOFF (kept as it is - do not write it again):\n${input.base}\n\n` : '') + `SECTIONS ADDED SINCE THE BASE (your section takes their place):\n${input.previous}\n\n${removed}`,
    };
  }
  return {
    // the cap is stated: until 2026-12-17 it was not, and on the third real reading a cap of 4,000 changed nothing in how long the model wrote - it wrote as under 8,000 and the cap cut the back of it off after the write
    system: system?.trim() || `You write the handoff of a long-running agent: what a fresh instance needs in order to continue the work without reading the whole transcript again. Write these sections, in this order, each as short bullets:\n${HANDOFF_SECTIONS.map((s) => `- ${s}`).join('\n')}\nRules: keep names exactly as they appear (paths, identifiers, commands, versions, numbers); say what is done and how it was verified, apart from what was only attempted; keep a decision only together with its reason; leave out raw listings, repetition and anything the next instance can read again from a file that still exists. When a previous handoff is given, merge: keep what is still true, change what changed, leave out what is obsolete - what you keep, keep in full. The handoff may be at most ${input.maxChars ?? DEFAULT_MANAGER_SETTINGS.maxHandoffChars} characters in all; a longer one is cut there. If all of it would not fit, write first what the next instance cannot do without - what is open, the decisions and their reasons, the names - and leave the rest out: an output left out can be fetched back by its number. Write nothing else.`,
    user: (input.previous ? `PREVIOUS HANDOFF:\n${input.previous}\n\n` : '') + removed,
  };
}

const isHandoff = (m: ChatMessage): boolean => m.role === 'system' && typeof m.content === 'string' && m.content.startsWith(HANDOFF_MARK);

/** The instruction that rode in with a fresh window, and that the loop takes out again after the first model call. */
export const isFreshNote = (m: ChatMessage): boolean => m.role === 'system' && typeof m.content === 'string' && m.content.startsWith(FRESH_NOTE_MARK);

/** What replaces an evicted tool output: its head, and the number that fetches the rest back. */
export function placeholder(id: number, original: string): string {
  const head = original.slice(0, HEADSTONE_CHARS).replace(/\s+$/, '');
  return `[earlier tool output #${id}, pruned to fit budget - head kept; the whole of it: recall_context with id ${id}]\n${head}${original.length > HEADSTONE_CHARS ? '\n…' : ''}`;
}

/** Where the kept tail of a fresh window begins: the assistant message at or after `start`, so that no tool result is kept without the call that asked for it. */
function tailBoundary(messages: readonly ChatMessage[], start: number): number {
  for (let i = Math.max(0, start); i < messages.length; i++) if (messages[i].role === 'assistant') return i;
  return Math.max(0, start);
}

/** What asked for the tool output at `i`: the tool's name and its arguments, short. */
function callLabel(messages: readonly ChatMessage[], i: number): string {
  const id = messages[i]!.tool_call_id;
  for (let j = i - 1; j >= 0; j--) {
    const call = messages[j]!.tool_calls?.find((c) => c.id === id);
    if (call) return `${call.function.name} ${call.function.arguments}`.slice(0, 120);
  }
  return String(messages[i]!.name ?? 'tool');
}

const firstLine = (content: string): string => content.split('\n', 1)[0]!.replace(/\s+/g, ' ').slice(0, 100);

export class ContextManager {
  readonly settings: ManagerSettings;
  private readonly hook: HandoffHook | null;
  /** The number of an evicted output, by the message object it came from (the working transcript keeps its objects). */
  private readonly ids = new WeakMap<ChatMessage, number>();
  private readonly store = new Map<number, { content: string; label: string }>();
  private storeChars = 0;
  private dropped = 0;
  private nextId = 1;
  /** Evicted, and not yet handed to the hook */
  private waiting: EvictedOutput[] = [];
  /** Results that came into the transcript cut by the loop's cap, their whole in the store since: no handoff has been told of one yet */
  private readonly untold = new WeakSet<ChatMessage>();
  /** The most one tool result may put into the transcript, told by the loop with its registry (`withRecall`); null until told, and a page is `RECALL_MAX_CHARS` then */
  private resultRoom: number | null = null;
  private rebuildsSinceFresh = 0;
  /** The handoff's base: the last write made whole; null until the hook has written one */
  private base: string | null = null;
  /** The sections added since the base, oldest first: those appended, and after a roll the one that took their place */
  private sections: string[] = [];
  /** The handoff as it stands: its base, then the sections since; null until the hook has written one */
  get handoff(): string | null { return this.base === null ? null : [this.base, ...this.sections].join(SECTION_GAP); }
  rebuilds = 0;
  freshWindows = 0;
  compactions = 0;
  /** the outputs in the store, by number */
  get held(): number { return this.store.size; }

  constructor(settings: Partial<ManagerSettings> = {}, hook: HandoffHook | null = null) {
    this.settings = managerSettings(settings);
    this.hook = hook;
  }

  /** The transcript's budget for this turn: the char budget, narrowed by what the last call measured. `viewChars / promptTokens` is how many transcript chars went into one prompt token, counted at most (the prompt holds the tool schemas and the system prompt too). The transcript may keep at most the trigger's share of the window at that rate - so a text denser in tokens than the budget assumes (CJK against a 2.5 chars/token guess) is evicted earlier, and a prompt that is large for other reasons changes nothing. Never below a quarter of the char budget. */
  budgetFor(budgetChars: number, windowTokens: number | null | undefined, last: LastUsage | null | undefined): number {
    // A transcript under a fifth of the budget says more about the system prompt and the tool schemas than about its own density - and at a char a token it is still under a quarter of the window.
    if (!windowTokens || !last || !(last.promptTokens > 0) || !(last.viewChars > 0) || last.viewChars * 5 < budgetChars) return budgetChars;
    const fromUsage = Math.floor(windowTokens * this.settings.usageTrigger * (last.viewChars / last.promptTokens));
    return Math.min(budgetChars, Math.max(Math.floor(budgetChars / 4), fromUsage));
  }

  private remember(id: number, content: string, label: string): void {
    this.store.set(id, { content, label });
    this.storeChars += content.length;
    while (this.storeChars > this.settings.storeMaxChars && this.store.size > 1) {
      const oldest = this.store.keys().next().value;
      if (oldest === undefined) break;
      this.storeChars -= this.store.get(oldest)!.content.length;
      this.store.delete(oldest);
      this.dropped++;
    }
  }

  /** Whether a tool message of the working transcript is out of the view because a pass evicted it. It is, and the store still holds it: what `recall_context` says of it. It is, and the store let it go: null. It never was: undefined - a result that came in cut has a number in the store from the start, and is in the view until a pass takes it out. The loop asks this before it answers a repeat read from its ring - a result that is out of the view is no re-verification but a read again. */
  outOfView(message: ChatMessage, headroom = 0): string | null | undefined {
    if (this.untold.has(message)) return undefined;
    const id = this.ids.get(message);
    if (id === undefined) return undefined;
    if (!this.store.has(id)) return null;
    // the loop puts its own note before the page (`headroom` chars): the page leaves room for it
    return this.answer({ id }, this.resultRoom === null ? null : Math.max(0, this.resultRoom - headroom));
  }

  /** A tool result that comes into the transcript cut by the loop's cap: its whole goes into the store now, under the number the cut message names and `recall_context` fetches by; the pass or the fresh window that takes that message out tells the hook of the whole and does not store the cut copy again. The number it will be fetched by. */
  hold(message: ChatMessage, whole: string): number {
    const id = this.nextId++;
    this.ids.set(message, id);
    this.remember(id, whole, String(message.name ?? 'tool'));
    this.untold.add(message);
    return id;
  }

  /** A result that came in cut and no pass has taken out yet: what the hook is to be shown - the whole the store holds, or the cut copy if the store let the whole go - and from now on it is one of the told. null for any other message. */
  private takeCut(message: ChatMessage): EvictedOutput | null {
    if (!this.untold.delete(message)) return null;
    const id = this.ids.get(message)!;
    const held = this.store.get(id);
    return { id, content: held ? held.content : String(message.content ?? '') };
  }

  /** What `recall_context` says. Read-only: it reads the store and nothing else. `room` is how many chars the answer may take - the room one tool result has in the transcript; a page and its last line together stay within it. */
  answer(args: Record<string, unknown>, room: number | null = this.resultRoom): string {
    const { id, query, offset } = args;
    if (typeof id === 'number' && Number.isInteger(id)) {
      const held = this.store.get(id);
      if (!held) return this.dropped
        ? `no removed output #${id} is held: it was never removed, or it was let go to keep the store small (${this.dropped} removed output(s) were). The session transcript on disk still has it.`
        : `no removed output #${id} is held: it was never removed. The session transcript on disk has every output of the run.`;
      const total = held.content.length;
      const from = typeof offset === 'number' && Number.isInteger(offset) && offset > 0 ? Math.min(offset, total) : 0;
      let size = RECALL_MAX_CHARS;
      let page = this.page(held.content, from, size, total);
      // The last line says where the next page starts. A page the loop's cap would cut loses that line, and the model asks once more to learn it - until 2026-12-17 a page was 20,000 chars and that line, and under the window of the real readings (cap 20,000) every full page was cut by its own line.
      for (let tries = 0; room && page.length > room && size > MIN_PAGE_CHARS && tries < 8; tries++) {
        size = Math.max(MIN_PAGE_CHARS, size - (page.length - room));
        page = this.page(held.content, from, size, total);
      }
      return page;
    }
    if (typeof query === 'string' && query.trim()) {
      const needle = query.trim().toLowerCase();
      if (needle.length < 2) return 'give at least two characters to search for.';
      const hits: string[] = [];
      for (const [heldId, held] of this.store) {
        const at = held.content.toLowerCase().indexOf(needle);
        if (at < 0) continue;
        const from = Math.max(0, at - 160), to = Math.min(held.content.length, at + needle.length + 240);
        hits.push(`#${heldId} (char ${at}): …${held.content.slice(from, to)}…`);
        if (hits.length >= SEARCH_HITS) break;
      }
      return hits.length
        ? `${hits.length} removed output(s) contain "${query.trim()}"${hits.length === SEARCH_HITS ? ' (the first ten)' : ''}:\n${hits.join('\n')}\nRead one in full with its number.`
        : `none of the ${this.store.size} removed output(s) held contains "${query.trim()}".`;
    }
    return 'give `id` - the number on a placeholder - to read one removed output in full, or `query` to search them.';
  }

  /** The recall tool, as the loop registers it. */
  recallTool(): Tool {
    return {
      name: RECALL_TOOL,
      description: 'Fetch back tool output that was removed from the conversation to fit the context window. Each removed output keeps a placeholder that names it (#N). Use `id` to read one - a long output comes in parts that fit the window, and a cut-off answer names the `offset` that asks for the rest - or `query` to search all of them. Reading costs nothing but the text returned.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'number', description: 'the number on the placeholder' },
          offset: { type: 'number', description: 'where to start reading, in chars: 0 when left out; a cut-off answer names the offset for the rest' },
          query: { type: 'string', description: 'words to search for, as they appeared in the output' },
        },
        required: [],
      },
      readOnly: true,
      // fetching the same output back again must return all of it, never a cached head
      noDedup: true,
      execute: async (args) => ({ output: this.answer(args) }),
    };
  }

  /** A page of a stored output from `from`, up to `size` chars, and its last line. */
  private page(content: string, from: number, size: number, total: number): string {
    const cut = content.slice(from, from + size);
    if (total <= size) return cut;
    const end = from + cut.length;
    return end < total
      ? `${cut}\n…[chars ${from}-${end} of ${total}: ask again with offset ${end} for the rest]`
      : `${cut}\n[chars ${from}-${end} of ${total}: the end of it]`;
  }

  /** The registry as the loop sees it with the recall tool added; nothing else of it changes. `resultRoom` is the most one tool result may put into the transcript, as the loop knows it: a page of a recall stays within it, its last line included. */
  withRecall(registry: RegistryLike, resultRoom?: number): RegistryLike {
    this.resultRoom = typeof resultRoom === 'number' && Number.isFinite(resultRoom) && resultRoom > 0 ? resultRoom : null;
    const tool = this.recallTool();
    return {
      get: (name) => (name === RECALL_TOOL ? tool : registry.get(name)),
      toOpenAITools: () => [...registry.toOpenAITools(), { type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.parameters } }],
    };
  }

  /** One turn's compaction. `messages` is the working transcript, whole; what comes back is what the model is asked on - and, when a fresh window opened, what the working transcript is from then on. `onSpend` is told what each call of the hook spent, when the hook said: the loop counts it in the run's usage. */
  step(input: { messages: ChatMessage[]; budgetChars: number; windowTokens?: number | null; last?: LastUsage | null; turn?: number; onSpend?: (spent: TokenUsage) => void }): Promise<StepResult> {
    return this.compact(input, true);
  }

  /** `mayOpenFresh` is false on the pass that follows a fresh window: a tail that is large by itself must not open window after window without end. */
  private async compact(input: { messages: ChatMessage[]; budgetChars: number; windowTokens?: number | null; last?: LastUsage | null; turn?: number; onSpend?: (spent: TokenUsage) => void }, mayOpenFresh: boolean): Promise<StepResult> {
    const turn = input.turn ?? 0;
    // The handoff rides on top of the transcript's budget, as the rolling digest does: room is made for the one that stands, and the hook of this pass may add to it.
    const reserve = this.noteChars();
    const before = transcriptChars(input.messages) + reserve;
    const budget = this.budgetFor(input.budgetChars, input.windowTokens, input.last ?? null);
    if (before <= budget) return { messages: input.messages, event: null };
    const reason: CompactionEvent['reason'] = budget < input.budgetChars ? 'usage' : 'budget';
    const rebuildsBefore = this.rebuilds;
    // what the writes of this pass cost, as far as this pass goes: a pass inside a fresh window has its own, added when the event is made
    const cost = noWrites();

    const { messages } = input;
    const keep = protectedRange(messages);
    const out = messages.map((m) => ({ ...m }));
    const evicted: number[] = [];
    const over = (): boolean => transcriptChars(out) + reserve > budget;
    // One output leaves the transcript: held in the store, shown to the hook when the handoff is next written, and replaced by what fetches it back
    const evict = (i: number): void => {
      const m = messages[i];
      let id = this.ids.get(m);
      if (id === undefined) {
        id = this.nextId++;
        this.ids.set(m, id);
        const content = String(m.content ?? '');
        this.remember(id, content, callLabel(messages, i));
        this.waiting.push({ id, content });
        evicted.push(id);
      } else {
        // a result that came in cut: its whole has been in the store since, and this is the first pass to take the message out
        const cut = this.takeCut(m);
        if (cut) {
          this.waiting.push(cut);
          evicted.push(cut.id);
        }
      }
      out[i] = { ...m, content: placeholder(id, String(m.content ?? '')) };
    };
    // What may go first: a tool output outside the tail that context.ts keeps whole - the opening, and the last eight messages
    for (let i = 0; i < out.length && over(); i++) {
      if (keep.has(i) || messages[i].role !== 'tool') continue;
      evict(i);
    }
    // Still over the budget: the tail is over it by itself - several large reads with their calls, and little else. The oldest outputs in it go the same way, until the view is within the budget. What stays whole is the latest turn: its results are what the model is about to be asked on for the first time, and a result replaced before it was ever shown would only be asked for again - read, pruned, recalled, pruned. A turn whose own results are over the budget stays over it, then, and is said as it is. Until 2026-12-16 the whole tail was left whole, whatever its size: nothing was evicted, no handoff was written, no window opened, and the model was asked on a view three times its budget (a run of two large reads: 129,899 chars against 40,000, under a window declared at 8,000 tokens).
    let latest = -1;
    for (let i = 0; i < messages.length; i++) if (messages[i].role === 'assistant' && messages[i].tool_calls?.length) latest = i;
    // Still over: what the calls of earlier turns asked for, and before any output of the tail goes - it costs nothing, no call of the hook. A call's arguments are counted as they are (context.ts), and a large one is weight no pass could move until 2026-12-17 - it is no tool output. A call of an earlier turn keeps the head of each of its strings and a note of how much went: the model wrote it, and the result of the call is where it was. The latest turn's calls stay whole, as its results do.
    const shortenedCalls = shortenCalls(out, (i) => i < latest, over);
    for (let i = 0; i < latest && over(); i++) {
      // an output whose placeholder is not shorter than it is left where it is: evicting it would make room for nothing, and write a handoff to say so
      const text = String(messages[i].content ?? '');
      if (messages[i].role !== 'tool' || text.length <= placeholder(999_999, text).length) continue;
      evict(i);
    }

    // still over after every eviction: a window may have to open, and it opens only on a handoff - so this write is over everything that waits
    const handoffChars = await this.writeHandoff(cost, input.onSpend, over());
    this.placeHandoff(out);

    // a fresh window: only on a handoff, only at the top of a pass, and never twice in one turn.
    // It opens by count, or when pruning could not bring the transcript under its budget - what is left is the kept tail and the placeholders, and only a fresh window takes the placeholders away. The handoff itself is not counted: it rides on top.
    const couldNotFit = transcriptChars(out) - this.noteChars() > budget;
    // A window is opened by a pass that changed something: over a transcript that cannot come down, a pass that took nothing new would open the same window again, every turn.
    const changed = evicted.length > 0 || shortenedCalls > 0 || this.rebuilds !== rebuildsBefore;
    if (mayOpenFresh && this.handoff !== null && changed && (this.rebuildsSinceFresh >= this.settings.rebuildsBeforeFresh || couldNotFit)) {
      // the head: every leading system message and the first user message
      let headEnd = messages.findIndex((m) => m.role === 'user');
      if (headEnd < 0) for (headEnd = -1; headEnd + 1 < messages.length && messages[headEnd + 1]!.role === 'system'; headEnd++) { /* the leading system messages */ }
      const tailStart = tailBoundary(messages, messages.length - this.settings.keepRecentMessages);
      // What the window takes away and the prune had not yet evicted is evicted now: held in the store, and written into the handoff before the window opens. Until 2026-12-16 it was simply dropped - not held, never shown to the hook, and the handoff knew nothing of the work nearest the hand.
      for (let i = headEnd + 1; i < tailStart; i++) {
        const m = messages[i]!;
        if (m.role !== 'tool') continue;
        // a result that came in cut has been in the store since it arrived: it is told to the hook now, as the others are stored now
        const cut = this.takeCut(m);
        if (cut) {
          this.waiting.push(cut);
          evicted.push(cut.id);
          continue;
        }
        if (this.ids.has(m)) continue;
        const id = this.nextId++;
        this.ids.set(m, id);
        const content = String(m.content ?? '');
        this.remember(id, content, callLabel(messages, i));
        this.waiting.push({ id, content });
        evicted.push(id);
      }
      // and the handoff is written over everything that waits: the placeholders go with the window, so what is not written now would reach the handoff turns later, or never
      while (this.waiting.length) {
        const before = this.waiting.length;
        await this.writeHandoff(cost, input.onSpend, true);
        if (this.waiting.length === before) break; // the hook failed: it waits still
      }
      const steering = messages.slice(headEnd + 1, tailStart).filter((m) => m.role === 'user');
      // the handoff, the instruction that goes with a fresh window (said once: the loop takes it out after the first call), and the list of what can be fetched back - the placeholders went with the window, and with them the numbers
      const kept: ChatMessage[] = [
        ...messages.slice(0, headEnd + 1),
        { role: 'system', content: `${HANDOFF_MARK}\n${this.handoff}` },
        { role: 'system', content: FRESH_NOTE },
      ];
      const index = this.indexNote();
      if (index) kept.push(index);
      const working = [...kept, ...steering, ...messages.slice(tailStart)];
      this.rebuildsSinceFresh = 0;
      this.freshWindows++;
      // the new transcript is compacted on at once, so the model is never asked on more than the budget
      const inner = await this.compact({ messages: working, budgetChars: budget, turn, onSpend: input.onSpend }, false);
      return {
        messages: inner.messages,
        working,
        event: { turn, reason, charsBefore: before, charsAfter: transcriptChars(inner.messages), evicted: [...evicted, ...(inner.event?.evicted ?? [])], handoffChars: this.handoff?.length ?? null, fresh: true, ...(shortenedCalls + (inner.event?.shortenedCalls ?? 0) ? { shortenedCalls: shortenedCalls + (inner.event?.shortenedCalls ?? 0) } : {}), ...costOf(plus(cost, inner.event ? { ...inner.event, handoffCutChars: inner.event.handoffCutChars ?? 0, kinds: inner.event.writeKinds ?? [] } : undefined)) },
      };
    }

    // A pass that took nothing and wrote no handoff is no compaction: nothing to report - in a transcript that cannot come down, that would be a line in the log every turn.
    if (!changed) return { messages: this.handoff === null ? input.messages : out, event: null };
    this.compactions++;
    return {
      messages: out,
      event: { turn, reason, charsBefore: before, charsAfter: transcriptChars(out), evicted, handoffChars, fresh: false, ...(shortenedCalls ? { shortenedCalls } : {}), ...costOf(cost) },
    };
  }

  /** What the hook is shown of one output: its head, and its tail - the error at the end of a long command output is the part a handoff must not miss. */
  private forHook(content: string): string {
    const max = this.settings.summarizeChunkChars;
    if (content.length <= max) return content;
    const tail = Math.floor(max / 4);
    return `${content.slice(0, max - tail)}\n…[${content.length - max} chars left out]…\n${content.slice(content.length - tail)}`;
  }

  /** Hands the hook what has been evicted and not yet written up, within what it is shown at once - unless less than `handoffMinEvictedChars` waits, when it waits still; `all` writes over everything that waits whatever the setting says, as a window about to open does. A hook that fails puts it back. What the hook says its call spent is told to `onSpend`, when the loop gave one, and to `cost` with the call's time. */
  private async writeHandoff(cost: WriteCost, onSpend: ((spent: TokenUsage) => void) | undefined, all: boolean): Promise<number | null> {
    if (!this.hook || !this.waiting.length) return this.handoff?.length ?? null;
    // not enough waits for a write yet: it waits still, in the store, and can be fetched back
    if (!all && this.waiting.reduce((n, e) => n + e.content.length, 0) < this.settings.handoffMinEvictedChars) return this.handoff?.length ?? null;
    const batch: EvictedOutput[] = [];
    let shown = 0;
    while (this.waiting.length && (batch.length === 0 || shown + this.waiting[0]!.content.length <= this.settings.summarizeMaxChars)) {
      const next = this.waiting.shift()!;
      batch.push(next);
      shown += next.content.length;
    }
    try {
      // How this write is made. With no handoff standing, the handoff is written again whole. Else one section is added about this batch when it fits beside the one that stands, and the handoff before is kept as it is. When none fits - or, with `handoffRollAfter` set, once that many sections stand since the base - and `handoffRoll` is on, a section may still fit beside the base - the last write made whole: the sections added since the base and this batch are written into one section that takes their place, and the base is kept. Only when not even that fits is the handoff written again whole. Until 2026-12-16 every write was a merge, and a real run under a small window spent most of its time rewriting a full handoff on every pass; after it, the appended section was cheap per write and the handoff grew to its cap, and from there every pass was a whole rewrite again (the fifth real reading, 2026-12-17).
      const standing = this.handoff;
      const section = this.settings.handoffSectionChars;
      const fits = (whole: string | null): boolean => whole !== null && whole.length + SECTION_GAP.length + section <= this.settings.maxHandoffChars;
      // with the roll on and `handoffRollAfter` set, sections are appended only up to that many since the base: the write after them rolls
      const roomForOneMore = !this.settings.handoffRoll || this.settings.handoffRollAfter === 0 || this.sections.length < this.settings.handoffRollAfter;
      const append = fits(standing) && roomForOneMore;
      const roll = !append && this.settings.handoffRoll && this.sections.length > 0 && fits(this.base);
      const mode: HandoffMode = roll ? 'roll' : append ? 'append' : 'merge';
      const maxChars = mode === 'merge' ? this.settings.maxHandoffChars : section;
      // every call counts, the failed ones too: their time was spent all the same
      const started = Date.now();
      const written = await this.hook({ previous: roll ? this.sections.join(SECTION_GAP) : standing, evicted: batch.map((e) => ({ id: e.id, content: this.forHook(e.content) })), mode, maxChars, base: this.base }).finally(() => { cost.writes++; cost.kinds.push(mode); cost.writeMs += Date.now() - started; });
      if (typeof written !== 'string' && written.usage) {
        addUsage(cost.writeUsage, written.usage);
        onSpend?.(written.usage);
      }
      const text = textOf(written).trim();
      // the cap is a backstop, now that the prompt states it: what it took off is said in the event
      if (text.length > maxChars) cost.handoffCutChars += text.length - maxChars;
      const body = text.slice(0, maxChars);
      if (body) {
        // written again whole: it is the base, and nothing stands after it; a roll: one section in place of those since the base; an append: one more of them
        if (mode === 'merge') { this.base = body; this.sections = []; }
        else if (mode === 'roll') this.sections = [body];
        else this.sections.push(body);
        this.rebuildsSinceFresh++;
        this.rebuilds++;
      }
    } catch {
      this.waiting.unshift(...batch);
    }
    return this.handoff?.length ?? null;
  }

  /** What the store still holds, newest last, as far as fits: number, what asked for it, and its first line. */
  private indexNote(): ChatMessage | null {
    const held = [...this.store];
    const lines: string[] = [];
    let shown = 0;
    for (let i = held.length - 1; i >= 0; i--) {
      const line = `#${held[i]![0]} ${held[i]![1].label}: ${firstLine(held[i]![1].content)}`;
      if (shown + line.length > INDEX_MAX_CHARS) break;
      lines.unshift(line);
      shown += line.length;
    }
    if (!lines.length) return null;
    const earlier = held.length - lines.length;
    return { role: 'system', content: `${INDEX_MARK}\n${lines.join('\n')}${earlier ? `\n… and ${earlier} earlier one(s): search them with a query.` : ''}` };
  }

  /** The chars the handoff takes in the transcript: its mark, a newline and the handoff. Zero without one. */
  private noteChars(): number {
    return this.handoff === null ? 0 : HANDOFF_MARK.length + 1 + this.handoff.length;
  }

  /** Puts the handoff into the compacted transcript: in the place of the one already there, or right after the first user message. */
  private placeHandoff(out: ChatMessage[]): void {
    if (this.handoff === null) return;
    const note: ChatMessage = { role: 'system', content: `${HANDOFF_MARK}\n${this.handoff}` };
    const at = out.findIndex(isHandoff);
    if (at >= 0) { out[at] = note; return; }
    const firstUser = out.findIndex((m) => m.role === 'user');
    out.splice(firstUser >= 0 ? firstUser + 1 : out.length, 0, note);
  }
}
