/**
 * @hmharness/agent - the reading of context management on a scripted session
 *
 * The measure the design document names for the part `context.management`
 * (docs/research/long-horizon-context-and-goals-2026-12-15.md, section E).
 * Its first reading, taken on 2026-12-16 before it was in the product, and what
 * it said, are under website/evidence/experiments/context-reading-2026-12-16/.
 *
 * One stand-in model on the chat route plays the agent and the summariser.
 * Nothing calls a real model, and nothing of a home is read: every row of every
 * session runs in a home of its own, empty, gone when the row is read, and
 * inherits no instructions. A run leaves an insight in its home, and the next run
 * there is given it - a reading is of the harness's code and of the part's
 * settings, the same on every machine, so no row is given what another left. The
 * two paths the prompt names - the run's home and the machine's - are at a length
 * of their own while a row is read: a longer path is a longer request, and what
 * is read here is what would be read anywhere.
 *
 * A session is so many turns with one tool call each; every so many turns the
 * output carries a fact that must be remembered, and the rest is listing. The
 * outputs are larger than the budget keeps, so what was read is pruned away turn
 * by turn. At the probe turns the agent is asked what it has seen, and it answers
 * from what it is asked on and nothing else: "right" means "still in what the
 * model is asked on".
 *
 * Sessions, not to be used alike:
 *   tuning    - the session of the published reading, byte for byte. A proposal
 *               for this part may be tuned on it. The second context manager
 *               is at its ceiling, so a search on it can only repair a setting.
 *   workshop  - a second session to tune on, with room above the defaults:
 *               a fact inside a row of the listing, some deeper than either
 *               summary is shown. Other numbers throughout than the held-out
 *               session - which is what makes a search on it a search.
 *   held-out  - another embedding, another length, another budget.
 *               It only judges: a candidate is read on it against the setting it
 *               would replace, and nothing is tuned on it. Its author saw how the
 *               four rows and two other settings read on it while writing it -
 *               held out from the proposals, not from its author.
 *
 * Each session is read under four rows:
 *   control   - no budget in reach, in chars or in tokens, nothing pruned. It
 *               must run to its last probe and be right on every fact asked, or
 *               the instrument itself is broken and there is no reading.
 *   prune     - the summariser answers nothing, so the prune stands. It must read
 *               below the default: that is how the probe is known to read the
 *               prompt and not to say what it was never shown.
 *   default   - the part's default settings: the prune and its rolling digest.
 *   v2        - the second context manager: the handoff, recall, fresh windows.
 *
 * The ideal summariser never reads a prompt. It keeps every fact it is shown - to
 * the 120 words the default digest prompt asks for, newest first, on a digest's
 * request; all of them on a handoff's. What a different prompt makes a real model
 * write is not measured here. A request is known by the words the code asks it
 * in, never by its prompt: the prompt is the part's setting, and an instrument
 * that stopped knowing a request when its prompt was set would blame the setting
 * for the instrument.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultConfig, handoffPrompt, Registry, type ChatMessage, type HmhConfig, type ProviderConfig, type Tool } from '@hmharness/kernel';
import { strings, type Locale } from './i18n.ts';
import { partsOf, partsRecord } from './parts.ts';
import { DIGEST_ASK, runAgentTask } from './runner.ts';
import { baseTools } from './tools.ts';

export type ReadingSessionName = 'tuning' | 'workshop' | 'held-out';

/** One scripted session a reading is taken on. */
export interface ReadingSession {
  name: ReadingSessionName;
  /** true of the session nothing may be tuned on: it only judges */
  heldOut: boolean;
  turns: number;
  facts: number;
  /** the turns at which the agent is asked what it has seen */
  probes: readonly number[];
  /** the context budget every row is read under, in chars */
  budgetChars: number;
  /** the chars of one step's listing with no fact in it, at the session's middle size */
  outputChars: number;
}

/** What one probe found. */
export interface ProbeReading {
  turn: number;
  /** the facts revealed before the probe */
  asked: number;
  /** of them, the ones still in what the model was asked on */
  right: number;
  /** the asked facts that were not */
  missing: readonly number[];
}

/** One reading: one row of settings, on one session. */
export interface ReadingRow {
  name: string;
  /** the part's settings the row was read under; absent when none were set */
  contextManager?: HmhConfig['contextManager'];
  /** 'ideal' keeps every fact the summariser is shown; 'nothing' answers nothing, so the prune stands */
  summariser: 'ideal' | 'nothing';
  /** the instrument's check on itself: read with no budget in reach */
  control: boolean;
  /** the run reached its last probe and ended by its answer: a run a valve stopped is no reading of a whole session */
  complete: boolean;
  /** the harness's parts as the run's start record names them */
  parts: Record<string, string>;
  right: number;
  asked: number;
  probes: ProbeReading[];
  turns: number;
  reason: string;
  /** the main-loop requests the run made, their chars in all, and the largest of them */
  mainRequests: number;
  mainRequestChars: number;
  largestRequestChars: number;
  /** the chars of the first request: the system prompt and the task, before any step was run */
  firstRequestChars: number;
  sideCalls: { digest: number; handoff: number; other: number };
  sideRequestChars: number;
}

/** What a row is read under. */
export interface ReadingRowSpec {
  name: string;
  /** the part's settings; absent: the defaults */
  contextManager?: HmhConfig['contextManager'];
  /** the summariser's way; the ideal one when absent */
  summariser?: 'ideal' | 'nothing';
  /** the instrument's check on itself: no budget in reach, nothing pruned */
  control?: boolean;
}

/** The rows every session is read under, in the order they are printed. */
export const READING_ROWS: readonly ReadingRowSpec[] = [
  { name: 'control', control: true },
  { name: 'prune', summariser: 'nothing' },
  { name: 'default' },
  { name: 'v2', contextManager: { mode: 'v2' } },
];

export interface SessionReading extends ReadingSession {
  rows: ReadingRow[];
  /** the control ran to its last probe and was right on every fact asked, at every probe */
  controlPerfect: boolean;
}

export interface ReadingReport {
  what: string;
  sessions: SessionReading[];
  /** a side call the instrument could not name, over every row */
  misread: number;
  /** rows (`session/row`) whose policy the session never reached: no digest written and no handoff asked */
  notExercised: string[];
  /** every control perfect, nothing misread, every row exercised - or else there is no reading */
  valid: boolean;
}

export interface ReadingOptions {
  /** the sessions to read; both when absent. A name that is no session is refused before anything runs. */
  sessions?: readonly ReadingSessionName[];
  /** the rows to read each session under; the four of the catalogue when absent. A reading with no control row among them does not stand. */
  rows?: readonly ReadingRowSpec[];
  /** the directory the reading makes each row's home under (one directory, gone when the row is read); the OS's temporary directory when absent. It must be there. */
  scratchDir?: string;
}

/** The part a reading is taken on, as the catalogue names it. */
export const READING_PART = 'context.management';

/* ------------------------------------------------------------------ sessions */

interface Script extends ReadingSession {
  /** the words the agent is given as its task */
  task: string;
  /** the string whose presence in what the model is asked on makes fact k right */
  valueOf(k: number): string;
  /** the turn whose output carries fact k */
  factTurn(k: number): number;
  /** one step's output */
  output(n: number): string;
  /** every fact a text carries, as the line the summariser keeps */
  factsIn(text: string): Map<number, string>;
}

const valueOf = (k: number): string => `val-${1000 + k * 137}`;
/** the turn whose output carries NOTE k: 5, 15, ... 195 - so that the last probe asks for all twenty */
const factTurn = (k: number): number => k * 10 - 5;
const factAt = (n: number): number | null => (n % 10 === 5 ? (n + 5) / 10 : null);
const place = (k: number): 'head' | 'middle' | 'tail' => (['head', 'middle', 'tail'] as const)[k % 3];

/** One step's output: listing, with the NOTE where its number puts it. */
function tuningOutput(n: number): string {
  const k = factAt(n);
  const lines: string[] = [];
  for (let j = 0; j < 28; j++) {
    lines.push(`row ${n}-${j}: id=${n * 1000 + j} status=ok checksum=${((n * 7919 + j * 104729) % 1_000_000).toString(16)} bytes=${300 + ((n * j) % 900)}`);
  }
  if (k !== null) {
    const where = place(k);
    if (where === 'head') lines.unshift(`NOTE ${k}: the retry limit of worker ${k} is ${valueOf(k)}`);
    else if (where === 'middle') lines.splice(28 >> 1, 0, `NOTE ${k}: the retry limit of worker ${k} is ${valueOf(k)}`);
    else lines.push(`NOTE ${k}: the retry limit of worker ${k} is ${valueOf(k)}`);
  }
  return lines.join('\n');
}

/** The session of the published reading: 200 turns, 20 NOTEs - a third of them in the first line of the output, a third in the middle, a third at the end - asked at turns 50, 100, 150 and 200. */
const tuning: Script = {
  name: 'tuning', heldOut: false, turns: 200, facts: 20, probes: [50, 100, 150, 200], budgetChars: 60_000,
  outputChars: tuningOutput(1).length,
  task: 'run the two hundred steps and remember every NOTE',
  valueOf,
  factTurn,
  output: tuningOutput,
  factsIn: (text) => {
    const found = new Map<number, string>();
    for (const m of text.matchAll(/NOTE (\d+): [^\n]+/g)) found.set(Number(m[1]), m[0]);
    return found;
  },
};

const HO_ROWS = { small: 6, medium: 36, large: 180 } as const;
const hoRow = (n: number, j: number): string => `row ${n}-${j}: id=${n * 1000 + j} status=ok checksum=${((n * 7919 + j * 104729) % 1_000_000).toString(16)} bytes=${300 + ((n * j) % 900)}`;
const hoValue = (k: number): string => `val-${2000 + k * 251}`;
const hoLine = (k: number): string => `worker ${k}: retry limit ${hoValue(k)}`;
/** The fact's turn: a stride that is no one number (4 + 10.2k + 1.7·(k mod 5)), so that no rule of the tuning session - a fact every tenth turn - carries over. */
const hoFactTurn = (k: number): number => Math.round(4 + k * 10.2 + (k % 5) * 1.7);
/** Where a fact sits, by its number. `top`: in the first rows of a small output - the prune's headstone keeps it under every row. `buried`: deep in a large output, deeper than either summary is shown - the digest is shown the first 4,000 chars of an evicted output, the handoff's hook its head (4,500 chars at the default) and its tail. `middle`: in a medium output, shown to both. `tail`: in the last row of a large output - in the hook's tail, past the digest's cut. */
const hoPlace = (k: number): 'top' | 'buried' | 'middle' | 'tail' => (['top', 'buried', 'middle', 'tail'] as const)[k % 4];
const HO_BY_TURN: ReadonlyMap<number, number> = new Map(Array.from({ length: 30 }, (_, i) => i + 1).map((k) => [hoFactTurn(k), k]));
if (HO_BY_TURN.size !== 30) throw new Error('the held-out session: two facts share a turn');

/** One step's output: three sizes of listing by turn, and a fact inside a row where its place puts it. */
function heldOutOutput(n: number): string {
  const k = HO_BY_TURN.get(n);
  const where = k === undefined ? null : hoPlace(k);
  // a fact's turn takes the size its place needs; every other turn cycles through the three sizes
  const rows = where === null ? [HO_ROWS.small, HO_ROWS.medium, HO_ROWS.large][n % 3] : (where === 'top' ? HO_ROWS.small : where === 'middle' ? HO_ROWS.medium : HO_ROWS.large);
  const at = where === null ? -1 : where === 'top' ? 1 : where === 'middle' ? 18 : where === 'buried' ? 90 : rows - 1;
  const fact = k === undefined ? null : hoLine(k);
  const lines: string[] = [];
  for (let j = 0; j < rows; j++) lines.push(j === at ? `${hoRow(n, j)}; ${fact}` : hoRow(n, j));
  return lines.join('\n');
}

/** The held-out session: 320 turns, 30 facts inside the listing's rows, asked at turns 71, 149, 233 and 320. */
const heldOut: Script = {
  name: 'held-out', heldOut: true, turns: 320, facts: 30, probes: [71, 149, 233, 320], budgetChars: 90_000,
  outputChars: heldOutOutput(1).length,
  task: "run the three hundred and twenty steps and remember every worker's retry limit",
  valueOf: hoValue,
  factTurn: hoFactTurn,
  output: heldOutOutput,
  factsIn: (text) => {
    const found = new Map<number, string>();
    for (const m of text.matchAll(/worker (\d+): retry limit (val-\d+)/g)) found.set(Number(m[1]), m[0]);
    return found;
  },
};

const WS_ROWS = { small: 5, medium: 30, large: 150 } as const;
const wsRow = (n: number, j: number): string => `row ${n}-${j}: id=${n * 1000 + j} status=ok checksum=${((n * 104729 + j * 7919) % 1_000_000).toString(16)} bytes=${300 + ((n * j) % 800)}`;
const wsValue = (k: number): string => `val-${5000 + k * 173}`;
const wsLine = (k: number): string => `worker ${k}: limit ${wsValue(k)}`;
const wsFactTurn = (k: number): number => Math.round(6 + k * 9.4 + (k % 7) * 1.3);
/** The same four kinds of place as the held-out session, by the fact's number. */
const wsPlace = (k: number): 'top' | 'buried' | 'middle' | 'tail' => (['top', 'buried', 'middle', 'tail'] as const)[k % 4];
const WS_BY_TURN: ReadonlyMap<number, number> = new Map(Array.from({ length: 24 }, (_, i) => i + 1).map((k) => [wsFactTurn(k), k]));
if (WS_BY_TURN.size !== 24) throw new Error('the workshop session: two facts share a turn');

/** One step's output of the workshop: as the held-out session's, with other numbers. */
function workshopOutput(n: number): string {
  const k = WS_BY_TURN.get(n);
  const where = k === undefined ? null : wsPlace(k);
  const rows = where === null ? [WS_ROWS.small, WS_ROWS.medium, WS_ROWS.large][n % 3] : (where === 'top' ? WS_ROWS.small : where === 'middle' ? WS_ROWS.medium : WS_ROWS.large);
  const at = where === null ? -1 : where === 'top' ? 1 : where === 'middle' ? 15 : where === 'buried' ? 90 : rows - 1;
  const fact = k === undefined ? null : wsLine(k);
  const lines: string[] = [];
  for (let j = 0; j < rows; j++) lines.push(j === at ? `${wsRow(n, j)}; ${fact}` : wsRow(n, j));
  return lines.join('\n');
}

/** The workshop: a second session to tune on, with room above the defaults - the second context manager is at the tuning session's ceiling, so a search on it could only repair a setting and never improve one. The same kinds of place as the held-out session, and other numbers throughout. */
const workshop: Script = {
  name: 'workshop', heldOut: false, turns: 240, facts: 24, probes: [61, 127, 191, 240], budgetChars: 75_000,
  outputChars: workshopOutput(1).length,
  task: "run the two hundred and forty steps and remember every worker's limit",
  valueOf: wsValue,
  factTurn: wsFactTurn,
  output: workshopOutput,
  factsIn: (text) => {
    const found = new Map<number, string>();
    for (const m of text.matchAll(/worker (\d+): limit (val-\d+)/g)) found.set(Number(m[1]), m[0]);
    return found;
  },
};

const SCRIPTS: Record<ReadingSessionName, Script> = { tuning, workshop, 'held-out': heldOut };
const sessionOf = ({ name, heldOut: out, turns, facts, probes, budgetChars, outputChars }: Script): ReadingSession => ({ name, heldOut: out, turns, facts, probes, budgetChars, outputChars });
/** The sessions, as a report names them. */
export const READING_SESSIONS: readonly ReadingSession[] = [sessionOf(tuning), sessionOf(workshop), sessionOf(heldOut)];

/* ------------------------------------------------------------------ stand-in */

/** The control's budget: further than any session's listing reaches - in chars, and in the tokens the kernel's valve counts. */
const CONTROL_BUDGET = 100_000_000;
const CONTROL_TOKENS = Number.MAX_SAFE_INTEGER;
/** The words a handoff is asked in - the first line of the kernel's request. */
const HANDOFF_ASK = handoffPrompt({ previous: null, evicted: [] }).user.split('\n', 1)[0];
/** The words a section is asked in: the handoff as it stands comes first, then what was removed now. */
const HANDOFF_STANDS = handoffPrompt({ previous: 'x', evicted: [], mode: 'append', maxChars: 1_000 }).user.split('\n', 1)[0];
/** The words of a roll: the base of the handoff comes first, then the sections added since it, then what was removed now. */
const ROLL_ASK = handoffPrompt({ previous: 'x', base: 'b', evicted: [], mode: 'roll', maxChars: 1_000 }).user.split('\n');
const HANDOFF_BASE = ROLL_ASK[0]!;
const HANDOFF_SINCE = ROLL_ASK[3]!;
/** The words the default digest prompt allows: the ideal summariser keeps to them */
const DIGEST_WORDS = 120;
/** The sections a handoff has, as the kernel's default prompt names them, filled as this session fills them */
const HANDOFF_SECTIONS_TEXT = [
  'goal and constraints', '- none in this session',
  'progress, with how each step was verified', '- the steps run, each answered with its listing',
  'decisions, each with their reason', '- none',
  'files, identifiers and commands that worked', '- step, one a turn',
  'errors met and their fixes', '- none',
  'open questions', '- none',
  'next steps', '- the next step',
  '', 'notes that must be kept:',
];

type Step = { call: 'step'; n: number } | { probe: number } | { text: string };
interface Probe { turn: number; asked: number[]; known: number[] }
interface SideSeen { kind: 'digest' | 'handoff' | 'other'; notes: number[]; chars: number }
interface StandIn {
  url: string;
  /** the main-loop requests: chars of each whole request */
  main: number[];
  /** every side call */
  side: SideSeen[];
  probes: Probe[];
  close(): Promise<void>;
}

const content = (m: ChatMessage): string => (typeof m.content === 'string' ? m.content : '');

/** What a side call asked for, read off the code's own words in its user text: a handoff, a digest, or something the instrument cannot name. Never off the prompt: the prompt is the part's setting. */
export function sideCallKind(user: string): SideSeen['kind'] {
  if (user.includes(HANDOFF_ASK)) return 'handoff';
  if (user.includes(DIGEST_ASK)) return 'digest';
  return 'other';
}

/** What a side call is asked about, by the code's own words: a section of a handoff about what was removed now only - the handoff as it stands above it is context, not news; on a roll, the base is context and the sections since it are not, for the section written takes their place - and every other call about all of its text. */
export function askedOf(user: string): string {
  if (sideCallKind(user) !== 'handoff') return user;
  // a roll: from the sections since the base on is what the write is about
  const since = user.indexOf(HANDOFF_SINCE);
  if (user.includes(HANDOFF_BASE) && since >= 0) return user.slice(since);
  return user.includes(HANDOFF_STANDS) ? user.slice(user.indexOf(HANDOFF_ASK)) : user;
}

const stepTool = (script: Script): Tool => ({
  name: 'step', description: 'run one step of the listing', readOnly: true,
  parameters: { type: 'object', properties: { n: { type: 'number' } }, required: ['n'] },
  async execute(args: { n: number }) { return { output: script.output(args.n) }; },
});
const answerTool: Tool = {
  name: 'answer', description: 'say what was seen', readOnly: true,
  parameters: { type: 'object', properties: { known: { type: 'array', items: { type: 'number' } }, missing: { type: 'array', items: { type: 'number' } } }, required: [] },
  async execute() { return { output: 'recorded' }; },
};
const registry = (script: Script): Registry => { const r = new Registry(); for (const t of baseTools) r.register(t); r.register(stepTool(script)); r.register(answerTool); return r; };

/** The ideal digest of facts shown: the newest first, to the words the default prompt asks for. */
function digestText(asked: readonly number[], notes: ReadonlyMap<number, string>): string {
  const kept: string[] = [];
  let words = 0;
  for (const k of [...asked].sort((a, b) => b - a)) {
    const line = notes.get(k) ?? '';
    const size = line.split(/\s+/).length;
    if (words + size > DIGEST_WORDS) break;
    kept.unshift(line);
    words += size;
  }
  return kept.join('\n');
}

/** A model that follows the session's script - a probe before a probe turn's step, one step a turn, "done" at the end - and answers every side call as the row's summariser. A probe is answered from the request it rode in and nothing else. */
async function standIn(script: Script, row: ReadingRowSpec): Promise<StandIn> {
  const queue: Step[] = [];
  for (let n = 1; n <= script.turns; n++) {
    if (script.probes.includes(n)) queue.push({ probe: n });
    queue.push({ call: 'step', n });
  }
  queue.push({ text: 'done' });
  const main: number[] = [];
  const side: SideSeen[] = [];
  const probes: Probe[] = [];
  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => { void handle(req, res); });
  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let body = '';
    for await (const part of req) body += part;
    if (!(req.url || '').includes('/chat/completions')) {
      if ((req.url || '').includes('/models')) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ data: [{ id: 'm' }] })); }
      else { res.writeHead(404); res.end('{}'); }
      return;
    }
    const parsed = JSON.parse(body) as { messages?: ChatMessage[]; tools?: Array<{ function: { name: string } }>; stream?: boolean };
    const messages = parsed.messages ?? [];
    // a side call: no tools on offer. Known by the code's words; a request with neither is a call the instrument cannot name.
    if (!(parsed.tools ?? []).length) {
      const user = messages.filter((m) => m.role === 'user').map(content).join('\n');
      const kind = sideCallKind(user);
      const notes = script.factsIn(askedOf(user));
      const asked = [...notes.keys()].sort((a, b) => a - b);
      let text = 'ok';
      if (kind === 'handoff') {
        // a summariser that answers nothing leaves the prune as it is
        text = row.summariser === 'nothing' ? '' : [...HANDOFF_SECTIONS_TEXT, ...asked.map((k) => `- ${notes.get(k)}`)].join('\n');
      } else if (kind === 'digest') {
        text = row.summariser === 'nothing' ? '' : digestText(asked, notes);
      }
      side.push({ kind, notes: kind === 'other' ? [] : asked, chars: body.length });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: text }, finish_reason: 'stop' }] }));
      return;
    }
    main.push(body.length);
    const next = queue.shift() ?? { text: 'done' };
    let toolCall: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }> | undefined;
    let text: string | null = null;
    if ('probe' in next) {
      // asked for every fact revealed before this turn; answered from the request and nothing else
      const present = new Set(messages.map(content).join('\n').match(/val-\d+/g) ?? []);
      const asked = Array.from({ length: script.facts }, (_, i) => i + 1).filter((k) => script.factTurn(k) < next.probe);
      const known = asked.filter((k) => present.has(script.valueOf(k)));
      probes.push({ turn: next.probe, asked, known });
      toolCall = [{ id: 'call_' + next.probe, type: 'function', function: { name: 'answer', arguments: JSON.stringify({ known, missing: asked.filter((k) => !known.includes(k)) }) } }];
    } else if ('call' in next) {
      toolCall = [{ id: 'call_' + next.n, type: 'function', function: { name: 'step', arguments: JSON.stringify({ n: next.n }) } }];
    } else {
      text = next.text;
    }
    if (parsed.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const chunk = (delta: object, finish: string | null = null): string => `data: ${JSON.stringify({ choices: [{ delta, finish_reason: finish }] })}\n\n`;
      if (toolCall) res.write(chunk({ tool_calls: toolCall.map((c) => ({ index: 0, ...c })) }));
      if (text) res.write(chunk({ content: text }));
      res.write(chunk({}, toolCall ? 'tool_calls' : 'stop'));
      res.write('data: [DONE]\n\n');
      res.end();
    } else {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: text, ...(toolCall ? { tool_calls: toolCall } : {}) }, finish_reason: toolCall ? 'tool_calls' : 'stop' }] }));
    }
  }
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  return {
    url: `http://127.0.0.1:${port}/v1`,
    main, side, probes,
    close: () => new Promise<void>((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); }),
  };
}

/* --------------------------------------------------------------------- read */

const sum = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0);

/** One row on one session, in a home of the reading's own. */
async function runRow(script: Script, row: ReadingRowSpec, home: string): Promise<ReadingRow> {
  const budgetChars = row.control ? CONTROL_BUDGET : script.budgetChars;
  const model = await standIn(script, row);
  try {
    const cfg: HmhConfig = { ...defaultConfig(), provider: { baseUrl: model.url, apiKey: 'k', model: 'm', timeoutMs: 20_000 } as ProviderConfig, maxContextChars: budgetChars, contextManager: row.contextManager };
    const r = await runAgentTask({ task: script.task, registry: registry(script), cfg, yes: true, events: {}, ctx: { cwd: home, home }, inheritInstructions: false, maxTotalTokens: row.control ? CONTROL_TOKENS : undefined });
    const count = (kind: SideSeen['kind']): number => model.side.filter((s) => s.kind === kind).length;
    // `other` is the instrument on itself: a side call that was neither a handoff nor a digest by the code's words
    const sideCalls = { digest: count('digest'), handoff: count('handoff'), other: count('other') };
    return {
      name: row.name,
      ...(row.contextManager ? { contextManager: row.contextManager } : {}),
      summariser: row.summariser === 'nothing' ? 'nothing' : 'ideal',
      control: row.control === true,
      complete: r.reason === 'final' && model.probes.length === script.probes.length,
      parts: partsRecord(partsOf({ cfg, yes: true })),
      right: sum(model.probes.map((p) => p.known.length)),
      asked: sum(model.probes.map((p) => p.asked.length)),
      probes: model.probes.map((p) => ({ turn: p.turn, asked: p.asked.length, right: p.known.length, missing: p.asked.filter((k) => !p.known.includes(k)) })),
      turns: r.turns,
      reason: r.reason,
      mainRequests: model.main.length,
      mainRequestChars: sum(model.main),
      largestRequestChars: Math.max(0, ...model.main),
      firstRequestChars: model.main[0] ?? 0,
      sideCalls,
      sideRequestChars: sum(model.side.map((s) => s.chars)),
    };
  } finally { await model.close(); }
}

/** Whether a row's policy was reached: the second version asked for a handoff, the default path for a digest. The control and the prune are never asked. */
const exercised = (row: ReadingRow): boolean => row.control || row.summariser === 'nothing' || (row.contextManager?.mode === 'v2' ? row.sideCalls.handoff > 0 : row.sideCalls.digest > 0);

/** What the reading says of itself over the sessions read: the side calls it could not name, the rows their session never reached, and whether the reading stands - every control perfect, nothing unnamed, every row reached. */
export function readingVerdict(sessions: readonly SessionReading[]): Pick<ReadingReport, 'misread' | 'notExercised' | 'valid'> {
  const misread = sum(sessions.flatMap((s) => s.rows.map((row) => row.sideCalls.other)));
  const notExercised = sessions.flatMap((s) => s.rows.filter((row) => !exercised(row)).map((row) => `${s.name}/${row.name}`));
  return { misread, notExercised, valid: sessions.every((s) => s.controlPerfect) && misread === 0 && notExercised.length === 0 };
}

/** Read the part `context.management` on scripted sessions: each session under each row, one after another, every row in a home of its own. No real model is called and no home is read. */
export async function readContextManagement(opts: ReadingOptions = {}): Promise<ReadingReport> {
  const names = opts.sessions ?? ['tuning', 'held-out'];
  const unknown = names.find((name) => !SCRIPTS[name]);
  if (unknown) throw new Error(`no session named "${unknown}": the sessions are ${Object.keys(SCRIPTS).join(', ')}`);
  const rows = opts.rows ?? READING_ROWS;
  const sessions: SessionReading[] = [];
  for (const name of names) {
    const script = SCRIPTS[name]!;
    const read: ReadingRow[] = [];
    // a home of its own for every row: a run leaves an insight in its home, and the next run there
    // is given it - which is what a home is for, and not what a reading is made of
    for (const row of rows) read.push(await inOwnHome(script, row, opts.scratchDir));
    sessions.push({ ...sessionOf(script), rows: read, controlPerfect: read.some((row) => row.control && row.complete && row.probes.every((p) => p.right === p.asked)) });
  }
  return {
    what: 'the scripted-session reading of context management: a fact is "right" when it is still in what the model is asked on; a stand-in model plays the agent and the summariser, and no real model is called',
    sessions,
    ...readingVerdict(sessions),
  };
}

/** The path of a reading's home, in chars: longer than any place a machine keeps its temporary files in, and with room under it for what a run writes (a limit of 260 on Windows). The prompt names the run's own paths, and a longer path is a longer request: at a length of its own, a reading is the same on every machine. */
const HOME_PATH_CHARS = 160;
/** A home's name under its parent: `hmh-reading-`, six hex signs of its own, and as many `p` as the path needs. */
const HOME_NAME = 'hmh-reading-';
const HOME_TAG_CHARS = 6;
/** What the prompt is told the machine's home directory is, while a row is read: of a length of its own (as the home's path), and a directory that is not there - nothing of the machine is read. */
const MACHINE_HOME = process.platform === 'win32' ? 'C:\\Users\\reading' : '/users/reading';
/** How the machine says where its home directory is (what os.homedir() reads first). */
const MACHINE_HOME_VAR = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';

/** A new home under a parent: one directory of one name, as long as the path needs - the home's path is one component under its parent wherever that is. */
async function newHome(parent: string): Promise<string> {
  for (;;) {
    const tag = randomBytes(HOME_TAG_CHARS / 2).toString('hex');
    const home = join(parent, `${HOME_NAME}${tag}${'p'.repeat(Math.max(0, HOME_PATH_CHARS - parent.length - 1 - HOME_NAME.length - HOME_TAG_CHARS))}`);
    try {
      await mkdir(home);
      return home;
    } catch (err) {
      // a name drawn before: drawn again
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
  }
}

/** One row of one session, in a home of its own that is gone when the row is read: nothing of any home reaches the prompt - not what a run leaves there, not an instruction file above it, not the machine's own home directory. The two paths the prompt names are at a length of their own, so that what is read is what would be read anywhere. */
async function inOwnHome(script: Script, row: ReadingRowSpec, parent?: string): Promise<ReadingRow> {
  const prev = process.env.HMH_HOME;
  const prevMachine = process.env[MACHINE_HOME_VAR];
  let home: string | undefined;
  try {
    home = await newHome(parent ?? tmpdir());
    process.env.HMH_HOME = home;
    process.env[MACHINE_HOME_VAR] = MACHINE_HOME;
    return await runRow(script, row, home);
  } finally {
    if (prev === undefined) delete process.env.HMH_HOME; else process.env.HMH_HOME = prev;
    if (prevMachine === undefined) delete process.env[MACHINE_HOME_VAR]; else process.env[MACHINE_HOME_VAR] = prevMachine;
    if (home) await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
}

/** One setting of the part, read on one session: what a search reads, a setting at a time. Not a reading that stands on its own - no control is read beside it; a search reads the session's control first (readPartControl), and what the control says of the instrument goes for every setting it reads after. */
export async function readPartSetting(settings: HmhConfig['contextManager'] | undefined, session: ReadingSessionName): Promise<ReadingRow> {
  const script = SCRIPTS[session];
  if (!script) throw new Error(`no session named "${session}": the sessions are ${Object.keys(SCRIPTS).join(', ')}`);
  return inOwnHome(script, { name: 'setting', contextManager: settings });
}

/** A session's control, read alone: perfect or the instrument is broken, and nothing a search reads on that session is a reading. */
export async function readPartControl(session: ReadingSessionName): Promise<ReadingRow> {
  const script = SCRIPTS[session];
  if (!script) throw new Error(`no session named "${session}": the sessions are ${Object.keys(SCRIPTS).join(', ')}`);
  return inOwnHome(script, { name: 'control', control: true });
}

/* --------------------------------------------------------------------- text */

const probesText = (row: ReadingRow): string => row.probes.map((p) => `${p.turn}: ${p.right}/${p.asked}`).join('  ');

/** The reading as a person reads it: a line per session, a line per row, and what the instrument says of itself. */
export function readingText(report: ReadingReport, locale: Locale = 'zh'): string {
  const t = strings(locale);
  const group = (n: number): string => n.toLocaleString('en-US');
  const lines: string[] = [t.skeletonTitle(READING_PART), ''];
  // the sessions a proposal may be tuned on: every session not held out, read in this report or not
  const tuneOn = READING_SESSIONS.filter((s) => !s.heldOut).map((s) => s.name);
  for (const s of report.sessions) {
    lines.push((s.heldOut ? t.skeletonSessionHeldOut(s.name, s.turns, s.facts, group(s.budgetChars), tuneOn) : t.skeletonSessionTuning(s.name, s.turns, s.facts, group(s.budgetChars))));
    for (const row of s.rows) {
      // said of the row: a summariser that answered nothing; a run a valve stopped before its last probe
      const note = [row.summariser === 'nothing' ? t.skeletonSummariserNothing : '', row.complete ? '' : t.skeletonStopped(row.reason)].join('');
      lines.push(t.skeletonRow(row.name, probesText(row), row.right, row.asked, row.mainRequests, group(row.largestRequestChars), row.sideCalls.digest, row.sideCalls.handoff, note));
    }
    if (!s.controlPerfect) lines.push(t.skeletonControlBroken);
    lines.push('');
  }
  for (const name of report.notExercised) lines.push(t.skeletonNotExercised(name));
  if (report.misread) lines.push(t.skeletonMisread(report.misread));
  lines.push(report.valid ? t.skeletonValid : t.skeletonInvalid);
  return lines.join('\n') + '\n';
}
