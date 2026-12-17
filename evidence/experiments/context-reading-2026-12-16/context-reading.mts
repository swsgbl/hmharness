// The scripted-session reading of context management (2026-12-16) - the measure the design
// document names for its improvement A (docs/research/long-horizon-context-and-goals-2026-12-15.md, section A).
//
// One stand-in model on the chat route plays the agent and the summariser; nothing calls a real model.
// The session: 200 turns, one tool call each. Every tenth turn or so the tool output carries a NOTE
// that must be remembered (20 in all - a third of them in the first line of the output, a third in
// the middle, a third at the end); the rest is listing. The outputs are larger than the budget keeps,
// so what was read is pruned away turn by turn. At turns 50, 100, 150 and 200 the agent is asked what
// it has seen, and it answers from its prompt and nothing else - so "right" means "still in what the
// model is asked on". The same session runs under each policy:
//   control          - no budget in reach: nothing is pruned, and the reading must be 50 of 50, or the
//                      instrument itself is broken (the scoring path, walked all the way)
//   prune            - the deterministic prune and its headstones (the digest answers nothing)
//   digest           - the prune and the rolling digest, the summariser keeping to the 120 words it is asked for
//   digest-uncapped  - the digest with a summariser that keeps every NOTE (the code caps it at 12,000 chars)
//   v2               - the second context manager: the handoff, recall, fresh windows
// Run from the repository root, on the sources: node --import tsx .audit/selfevo/context-reading.mts [out.json]
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runAgentTask } from '@hmharness/agent';
import { baseTools } from '../../packages/agent/src/tools.ts';
import { Registry, defaultConfig, type ChatMessage, type Tool, type HmhConfig, type ProviderConfig } from '@hmharness/kernel';

type Arm = 'control' | 'prune' | 'digest' | 'digest-uncapped' | 'v2';
const ARMS: Arm[] = ['control', 'prune', 'digest', 'digest-uncapped', 'v2'];
const budgetFor = (arm: Arm): number => (arm === 'control' ? 100_000_000 : 60_000);
const TURNS = 200;
const FACTS = 20;
const PROBES = [50, 100, 150, 200];
const ROWS = 28;

const note = (k: number): string => `NOTE ${k}: the retry limit of worker ${k} is val-${1000 + k * 137}`;
const valueOf = (k: number): string => `val-${1000 + k * 137}`;
/** the turn whose output carries NOTE k: 5, 15, ... 195 - so that the last probe asks for all twenty */
const factTurn = (k: number): number => k * 10 - 5;
const factAt = (n: number): number | null => (n % 10 === 5 ? (n + 5) / 10 : null);
const place = (k: number): 'head' | 'middle' | 'tail' => (['head', 'middle', 'tail'] as const)[k % 3]!;

/** One step's output: listing, with the NOTE where its number puts it. About 2,400 chars. */
function stepOutput(n: number): string {
  const k = factAt(n);
  const lines: string[] = [];
  for (let j = 0; j < ROWS; j++) {
    lines.push(`row ${n}-${j}: id=${n * 1000 + j} status=ok checksum=${((n * 7919 + j * 104729) % 1_000_000).toString(16)} bytes=${300 + ((n * j) % 900)}`);
  }
  if (k !== null) {
    const where = place(k);
    if (where === 'head') lines.unshift(note(k));
    else if (where === 'middle') lines.splice(ROWS >> 1, 0, note(k));
    else lines.push(note(k));
  }
  return lines.join('\n');
}

type Step = { call: 'step'; n: number } | { probe: number } | { text: string };
const script: Step[] = [];
for (let n = 1; n <= TURNS; n++) {
  if (PROBES.includes(n)) script.push({ probe: n });
  script.push({ call: 'step', n });
}
script.push({ text: 'done' });

const step: Tool = {
  name: 'step', description: 'run one step of the listing', readOnly: true,
  parameters: { type: 'object', properties: { n: { type: 'number' } }, required: ['n'] },
  async execute(args: { n: number }) { return { output: stepOutput(args.n) }; },
};
const answer: Tool = {
  name: 'answer', description: 'say what was seen', readOnly: true,
  parameters: { type: 'object', properties: { known: { type: 'array', items: { type: 'number' } }, missing: { type: 'array', items: { type: 'number' } } }, required: [] },
  async execute() { return { output: 'recorded' }; },
};

interface Probe { turn: number; asked: number[]; known: number[] }
/** What one main-loop request is asked on. */
interface View { notes: number[]; full: number; headstones: number; digest: boolean; handoff: boolean; chars: number }
interface SideSeen { kind: 'digest' | 'handoff' | 'other'; previous: boolean; notes: number[]; answered: number[]; chars: number; misread: boolean }
interface StandIn {
  url: string;
  /** the main-loop requests: chars of the whole request */
  main: number[];
  /** every side call */
  side: SideSeen[];
  views: View[];
  probes: Probe[];
  close(): Promise<void>;
}

const content = (m: ChatMessage): string => (typeof m.content === 'string' ? m.content : '');

async function standIn(arm: Arm): Promise<StandIn> {
  const queue = [...script];
  const main: number[] = [];
  const side: SideSeen[] = [];
  const views: View[] = [];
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
    // a side call: the digest, the handoff, or whatever else asks after the task.
    // A handoff request opens with the handoff before it when there is one, so it is told by its
    // own words anywhere in the request, not by what it starts with.
    if (!(parsed.tools ?? []).length) {
      const sys = content(messages[0] ?? {});
      const user = messages.filter((m) => m.role === 'user').map(content).join('\n');
      const notes = new Map<number, string>();
      for (const m of user.matchAll(/NOTE (\d+): [^\n]+/g)) notes.set(Number(m[1]), m[0]);
      const asked = [...notes.keys()].sort((a, b) => a - b);
      let kind: SideSeen['kind'] = 'other';
      let previous = false;
      let text = 'ok';
      if (arm !== 'v2' && sys.startsWith('You compress evicted agent transcript content')) {
        kind = 'digest';
        previous = user.includes('PREVIOUS DIGEST');
        // prune: the digest answers nothing, and the kernel keeps the prune as it is
        if (arm === 'prune') {
          text = '';
        } else if (arm === 'digest') {
          const kept: string[] = [];
          let words = 0;
          for (const k of [...notes.keys()].sort((a, b) => b - a)) {
            const line = notes.get(k)!;
            const size = line.split(/\s+/).length;
            if (words + size > 120) break;
            kept.unshift(line);
            words += size;
          }
          text = kept.join('\n');
        } else {
          text = asked.map((k) => notes.get(k)!).join('\n');
        }
      } else if (user.includes('REMOVED FROM THE CONVERSATION')) {
        kind = 'handoff';
        previous = user.includes('PREVIOUS HANDOFF');
        text = [
          'goal and constraints', '- none in this session',
          'progress, with how each step was verified', '- the steps run, each answered with its listing',
          'decisions, each with their reason', '- none',
          'files, identifiers and commands that worked', '- step, one a turn',
          'errors met and their fixes', '- none',
          'open questions', '- none',
          'next steps', '- the next step',
          '', 'notes that must be kept:', ...asked.map((k) => `- ${notes.get(k)}`),
        ].join('\n');
      }
      // the instrument on itself: a request that asked for a handoff or a digest and was taken for something else
      const misread = kind === 'other' && (user.includes('REMOVED FROM THE CONVERSATION') || sys.startsWith('You compress evicted agent transcript content'));
      side.push({ kind, previous, notes: kind === 'other' ? [] : asked, answered: [...text.matchAll(/NOTE (\d+):/g)].map((m) => Number(m[1])), chars: body.length, misread });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: text }, finish_reason: 'stop' }] }));
      return;
    }
    main.push(body.length);
    // what this request is asked on: the NOTEs visible in it, and the shape of the transcript
    const allNow = messages.map(content).join('\n');
    views.push({
      notes: Array.from({ length: FACTS }, (_, i) => i + 1).filter((k) => allNow.includes(valueOf(k))),
      full: messages.filter((m) => m.role === 'tool' && !content(m).startsWith('[earlier tool output')).length,
      headstones: messages.filter((m) => m.role === 'tool' && content(m).startsWith('[earlier tool output')).length,
      digest: messages.some((m) => content(m).startsWith('[rolling digest')),
      handoff: messages.some((m) => content(m).startsWith('[handoff: the work so far]')),
      // the NOTEs the handoff in this request carries
      handoffNotes: [...messages.filter((m) => content(m).startsWith('[handoff: the work so far]')).map(content).join('\n').matchAll(/NOTE (\d+):/g)].map((m) => Number(m[1])),
      chars: messages.reduce((n, m) => n + content(m).length, 0),
    });
    const next = queue.shift() ?? { text: 'done' };
    let toolCall: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }> | undefined;
    let text: string | null = null;
    if ('probe' in next) {
      // asked for every NOTE revealed before this turn; answered from the prompt and nothing else
      const all = messages.map(content).join('\n');
      const asked = Array.from({ length: FACTS }, (_, i) => i + 1).filter((k) => factTurn(k) < next.probe);
      const known = asked.filter((k) => all.includes(valueOf(k)));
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
    main, side, views, probes,
    close: () => new Promise<void>((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); }),
  };
}

const registry = (): Registry => { const r = new Registry(); for (const t of baseTools) r.register(t); r.register(step); r.register(answer); return r; };
const sum = (xs: number[]): number => xs.reduce((a, b) => a + b, 0);

/** What the summariser was shown under one name: the calls that had something to merge, and the NOTEs in the first and the last of them. */
function shown(side: SideSeen[], kind: 'digest' | 'handoff') {
  const calls = side.filter((s) => s.kind === kind);
  return {
    calls: calls.length,
    withPrevious: calls.filter((s) => s.previous).length,
    firstNotes: calls[0]?.notes ?? [],
    lastNotes: calls.at(-1)?.notes ?? [],
    mostNotes: Math.max(0, ...calls.map((s) => s.notes.length)),
    largestRequestChars: Math.max(0, ...calls.map((s) => s.chars)),
  };
}

async function run(arm: Arm, home: string): Promise<Record<string, unknown>> {
  const model = await standIn(arm);
  try {
    const contextManager: HmhConfig['contextManager'] = arm === 'v2' ? { mode: 'v2' } : undefined;
    const cfg: HmhConfig = { ...defaultConfig(), provider: { baseUrl: model.url, apiKey: 'k', model: 'm', timeoutMs: 20_000 } as ProviderConfig, maxContextChars: budgetFor(arm), contextManager };
    const r = await runAgentTask({ task: 'run the two hundred steps and remember every NOTE', registry: registry(), cfg, yes: true, events: {}, ctx: { cwd: home, home } });
    const probes = model.probes.map((p) => {
      const byPlace = { head: 0, middle: 0, tail: 0 };
      for (const k of p.known) byPlace[place(k)]++;
      return {
        turn: p.turn, asked: p.asked.length, right: p.known.length,
        rightByPlace: byPlace,
        missing: p.asked.filter((k) => !p.known.includes(k)),
      };
    });
    const other = model.side.filter((s) => s.kind === 'other');
    return {
      arm,
      budgetChars: budgetFor(arm),
      reason: r.reason,
      turns: r.turns,
      mainRequests: model.main.length,
      mainRequestChars: sum(model.main),
      largestRequestChars: Math.max(0, ...model.main),
      sideCalls: { digest: model.side.filter((s) => s.kind === 'digest').length, handoff: model.side.filter((s) => s.kind === 'handoff').length, other: other.length },
      sideRequestChars: sum(model.side.map((s) => s.chars)),
      digest: shown(model.side, 'digest'),
      handoff: shown(model.side, 'handoff'),
      // the instrument on itself: a request that asked for a handoff or a digest and was taken for something else
      misread: model.side.filter((s) => s.misread).length,
      right: probes.reduce((a, p) => a + p.right, 0),
      asked: probes.reduce((a, p) => a + p.asked, 0),
      probes,
      views: model.views,
      // every summariser call: what it was shown and what it answered
      calls: model.side.filter((s) => s.kind !== 'other').map(({ kind, previous, notes, answered, chars }) => ({ kind, previous, notes, answered, chars })),
    };
  } finally { await model.close(); }
}

const out = process.argv[2] ?? '';
const home = await mkdtemp(join(tmpdir(), 'hmh-reading-'));
process.env.HMH_HOME = home;
const results: Record<string, unknown>[] = [];
try {
  for (const arm of ARMS) results.push(await run(arm, home));
} finally {
  delete process.env.HMH_HOME;
  await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}
const report = {
  what: 'the scripted-session reading of context management: 200 turns, 20 NOTEs, asked at turns 50/100/150/200; right = still in what the model is asked on',
  outputChars: stepOutput(1).length,
  // the system prompt and the task: the first request, before any step was run
  systemChars: (results[0] as { views: View[] }).views[0]!.chars,
  noteWords: note(1).split(/\s+/).length,
  results,
};
if (out) await writeFile(out, JSON.stringify(report) + '\n');
for (const r of results) {
  const x = r as { arm: Arm; reason: string; turns: number; mainRequests: number; mainRequestChars: number; largestRequestChars: number; sideCalls: Record<string, number>; sideRequestChars: number; right: number; asked: number; digest: unknown; handoff: unknown; probes: Array<{ turn: number; asked: number; right: number; rightByPlace: Record<string, number>; missing: number[] }> };
  console.log(`${x.arm.padEnd(15)} right ${x.right}/${x.asked}  probes ${x.probes.map((p) => `${p.turn}:${p.right}/${p.asked}`).join(' ')}  byPlace ${x.probes[3]!.rightByPlace.head}/${x.probes[3]!.rightByPlace.middle}/${x.probes[3]!.rightByPlace.tail}  requests ${x.mainRequests} chars ${x.mainRequestChars} largest ${x.largestRequestChars}  side ${JSON.stringify(x.sideCalls)} ${x.sideRequestChars}  reason ${x.reason}`);
  console.log(`${''.padEnd(15)} digest ${JSON.stringify(x.digest)}`);
  console.log(`${''.padEnd(15)} handoff ${JSON.stringify(x.handoff)}`);
}
