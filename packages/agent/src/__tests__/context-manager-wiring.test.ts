/**
 * The second context manager through the whole runner (2026-12-15).
 *
 * The kernel tests pin what the manager and the loop do. These run it through
 * `runAgentTask` with a scripted model, so the wiring is seen too: the config
 * switch, the handoff written by the chat route, the recall tool on offer,
 * and the compaction on the run's record. And that with the switch off nothing
 * of it is there.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runAgentTask } from '../runner.ts';
import { shortHash } from '../parts.ts';
import { baseTools } from '../tools.ts';
import { FRESH_NOTE_MARK, HANDOFF_MARK, INDEX_MARK, RECALL_TOOL, isFreshNote } from '@hmharness/kernel';
import { Registry, defaultConfig, type ChatMessage, type CompactionEvent, type Tool, type HmhConfig, type ProviderConfig } from '@hmharness/kernel';

/** every read is told apart by its number - and by its arguments, or the loop's repeat dedup would answer the second with a head of the first */
const big: Tool = {
  name: 'big', description: 'a large read', readOnly: true,
  parameters: { type: 'object', properties: { n: { type: 'number' } }, required: ['n'] },
  async execute(args: { n: number }) { return { output: `BIG ${args.n} ` + 'x'.repeat(12_000) }; },
};
const read = (n: number): string => `BIG ${n} ` + 'x'.repeat(12_000);

type Step = { text: string } | { call: string; args: Record<string, unknown> };
interface Scripted {
  url: string;
  /** the main-loop requests (tools on offer) */
  seen: ChatMessage[][];
  /** the tools on offer on each main-loop request, by name */
  offered: string[][];
  /** the side calls (no tools on offer): the handoff, the digest, whatever else asks */
  side: ChatMessage[][];
  close(): Promise<void>;
}

/** A model that follows a script for main-loop requests, one step per request, and answers every side call: a handoff text when asked for a handoff, "ok" otherwise. Every request is recorded. */
async function scriptedModel(steps: Step[], handoff = 'HANDOFF: the first read is done'): Promise<Scripted> {
  const seen: ChatMessage[][] = [];
  const offered: string[][] = [];
  const side: ChatMessage[][] = [];
  const queue = [...steps];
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
    if (!(parsed.tools ?? []).length) {
      side.push(messages);
      // a handoff is asked for in the kernel's words; a merge - one stands already - is asked with the one before on top, so the words are not at the start
      const askedForHandoff = messages.some((m) => m.role === 'user' && String(m.content ?? '').includes('REMOVED FROM THE CONVERSATION'));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: askedForHandoff ? handoff : 'ok' }, finish_reason: 'stop' }] }));
      return;
    }
    seen.push(messages);
    offered.push((parsed.tools ?? []).map((t) => t.function.name));
    const step = queue.shift() ?? { text: null };
    const toolCall = 'call' in step ? [{ id: 'call_' + seen.length, type: 'function' as const, function: { name: step.call, arguments: JSON.stringify(step.args ?? {}) } }] : undefined;
    const text = toolCall ? null : (step as { text: string | null }).text;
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
    seen,
    offered,
    side,
    close: () => new Promise<void>((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); }),
  };
}

/** A second manager asked to write on every pass: these tests read the write itself and the wiring around it, not when a write comes. The default waits for 20,000 chars of evicted output (2026-12-17); the last test of the file reads it through the runner. */
const everyPass = (contextManager: HmhConfig['contextManager']): HmhConfig['contextManager'] => (contextManager?.mode === 'v2' ? { handoffMinEvictedChars: 0, ...contextManager } : contextManager);
const cfgFor = (baseUrl: string, contextManager: HmhConfig['contextManager']): HmhConfig => ({ ...defaultConfig(), provider: { baseUrl, apiKey: 'k', model: 'm', timeoutMs: 20_000 } as ProviderConfig, maxContextChars: 30_000, contextManager: everyPass(contextManager) });
const reg = (): Registry => { const r = new Registry(); for (const t of baseTools) r.register(t); r.register(big); return r; };
/** five large reads, one a turn: the first of them goes on the third request, one more on each after */
const reads = (n: number): Step[] => Array.from({ length: n }, (_, i) => ({ call: 'big', args: { n: i + 1 } }));
const content = (m: ChatMessage): string => (typeof m.content === 'string' ? m.content : '');
const handoffRequests = (side: ChatMessage[][]): ChatMessage[][] => side.filter((ms) => ms.some((m) => m.role === 'user' && content(m).includes('REMOVED FROM THE CONVERSATION')));
const sum = (ns: number[]): number => ns.reduce((a, b) => a + b, 0);

async function withTempHome<T>(fn: (home: string) => Promise<T>): Promise<T> {
  const home = await mkdtemp(join(tmpdir(), 'hmh-cm-'));
  const prev = process.env.HMH_HOME;
  process.env.HMH_HOME = home;
  try { return await fn(home); } finally {
    if (prev === undefined) delete process.env.HMH_HOME; else process.env.HMH_HOME = prev;
    await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
}

/** The run's record under the home, as events. */
async function trajectoryEvents(home: string): Promise<Array<{ type: string; payload: Record<string, unknown> }>> {
  const runDir = join(home, 'runs');
  const text = (await Promise.all((await readdir(runDir)).map((id) => readFile(join(runDir, id, 'trajectory.jsonl'), 'utf8')))).join('\n');
  return text.split('\n').filter(Boolean).map((l) => JSON.parse(l) as { type: string; payload: Record<string, unknown> });
}

test('runner with contextManager v2: the handoff is written by the chat route, recall_context is on offer, the evicted output comes back whole, and the compaction is on the record', async () => {
  await withTempHome(async (home) => {
    const model = await scriptedModel([...reads(5), { call: RECALL_TOOL, args: { id: 1 } }, { text: 'done' }]);
    try {
      const r = await runAgentTask({ task: 'read the big things', registry: reg(), cfg: cfgFor(model.url, { mode: 'v2' }), yes: true, events: {} });
      assert.equal(r.reason, 'final', 'the task finished; text=' + JSON.stringify(r.text));
      assert.equal(r.text, 'done');
      assert.equal(model.seen.length, 7, 'five reads, one recall, one answer');
      assert.ok(model.offered.every((names) => names.includes(RECALL_TOOL) && names.includes('big')), 'the recall tool is on offer on every turn, next to the others');
      const first = read(1);
      // the handoff: side calls to the chat route, asked in the kernel's words, shown what was evicted
      const asked = handoffRequests(model.side);
      assert.ok(asked.length >= 1, 'the handoff hook was called');
      assert.match(content(asked[0]![0]!), /^You write the handoff of a long-running agent/);
      assert.ok(content(asked[0]![0]!).includes('goal and constraints'));
      assert.match(content(asked[0]![1]!), /^REMOVED FROM THE CONVERSATION, oldest first/);
      // the store keeps the whole output; the hook is shown its head and its tail - the error at the end of a long output is what a handoff must not miss
      assert.ok(asked[0]![1]!.content!.endsWith('--- #1\n' + first.slice(0, 4_500) + '\n…[6006 chars left out]…\n' + first.slice(-1_500)), 'the first output, head and tail, not only a head of it');
      // from the third request on, one read goes a turn - the tail gives up its oldest now that it is over the budget by itself (2026-12-16) - and the fourth rebuild opens a fresh window: the sixth request is asked on the handoff, the list of what can be fetched back, and the last eight messages, the placeholders in them included
      const sixth = model.seen[5]!;
      assert.ok(sixth.some((m) => content(m) === `${HANDOFF_MARK}\nHANDOFF: the first read is done`), 'the handoff the model wrote is in the view');
      assert.ok(sixth.some((m) => content(m).startsWith(FRESH_NOTE_MARK)), 'with the instruction to read again and go on - a message of its own, so the pass inside the window leaves it standing');
      const index = sixth.find((m) => content(m).startsWith(INDEX_MARK))!;
      assert.ok(content(index).includes(`#1 big {"n":1}: ${first.slice(0, 100)}`), 'the first output, by its number, with what asked for it and its first line');
      assert.match(content(index).split('\n').filter(Boolean).at(-1)!, /^#4 big /, 'the newest of the four that went is listed last');
      assert.deepEqual(sixth.filter((m) => content(m).startsWith('[earlier tool output')).length, 3, 'the three placeholders inside the last eight messages stay; the first went with the window');
      assert.ok(content(sixth.at(-1)!).startsWith('BIG 5 '), 'and the latest read is whole');
      // the seventh request carries what the recall returned: the whole first output, back next to the reads kept
      assert.ok(model.seen[6]!.some((m) => m.role === 'tool' && content(m) === first), 'the first output is back in full');
      // the run's record says what happened: four passes, a read each, the view within the budget after every one - the window on the fourth - and one more pass on the seventh request, where the recalled text is over the budget again
      const events = (await trajectoryEvents(home)).filter((e) => e.type === 'context.compacted');
      assert.deepEqual(events.map((e) => [e.payload.turn, e.payload.reason, e.payload.evicted, e.payload.fresh]), [[3, 'budget', 1, false], [4, 'budget', 1, false], [5, 'budget', 1, false], [6, 'budget', 1, true], [7, 'budget', 1, false]]);
      assert.equal(events[0]!.payload.handoffChars, 'HANDOFF: the first read is done'.length);
      // the thread a follow-up continues from: the head, the handoff, and the recalled text
      assert.ok(r.messages[0]!.role === 'system');
      assert.ok(r.messages.some((m) => content(m).startsWith(HANDOFF_MARK)));
      assert.ok(r.messages.some((m) => m.role === 'tool' && content(m) === first), 'and it is in the thread a follow-up continues from');
      assert.ok(!r.messages.some(isFreshNote), 'the instruction of the window is not carried into the thread');
    } finally { await model.close(); }
  });
});

/** the chat loop on one model and a second one routed for `context`: the writes of the context manager */
const routedFor = (chatUrl: string, writerUrl: string, contextManager: HmhConfig['contextManager']): HmhConfig => ({
  ...defaultConfig(),
  provider: { baseUrl: chatUrl, apiKey: 'k', model: 'm', timeoutMs: 20_000 } as ProviderConfig,
  providers: { quick: { baseUrl: writerUrl, apiKey: 'k', model: 'small', timeoutMs: 20_000 } as ProviderConfig },
  routing: { context: 'quick' },
  maxContextChars: 30_000,
  contextManager: everyPass(contextManager),
});

test('the writes of the context manager - the handoff of the second manager, the digest of the prune - are made by the provider routed for `context` when the home named one, and the chat loop is asked nothing of them', async () => {
  await withTempHome(async (home) => {
    // the second manager: every pass writes a handoff
    const chat = await scriptedModel([...reads(5), { text: 'done' }]);
    const writer = await scriptedModel([]);
    try {
      const r = await runAgentTask({ task: 'read the big things', registry: reg(), cfg: routedFor(chat.url, writer.url, { mode: 'v2' }), yes: true, events: {} });
      assert.equal(r.reason, 'final', 'the task finished; text=' + JSON.stringify(r.text));
      assert.equal(r.text, 'done');
      assert.equal(chat.seen.length, 6, 'five reads and an answer, every one asked of the chat route');
      assert.equal(chat.side.length, 0, 'and it was asked nothing on the side: no handoff');
      const passes = (await trajectoryEvents(home)).filter((e) => e.type === 'context.compacted');
      assert.ok(passes.length >= 1, 'the manager passed over the transcript');
      assert.equal(handoffRequests(writer.side).length, passes.length, 'and every pass asked the provider routed for context to write the handoff');
      assert.equal(writer.seen.length, 0, 'which was asked nothing of the main loop');
      assert.ok(passes.every((e) => e.payload.handoffChars === 'HANDOFF: the first read is done'.length), 'and what it wrote is the handoff in the view');
    } finally { await chat.close(); await writer.close(); }
  });
  // the prune: the digest
  const chat = await scriptedModel([...reads(5), { text: 'done' }]);
  const writer = await scriptedModel([]);
  try {
    const r = await runAgentTask({ task: 'read the big things', registry: reg(), cfg: routedFor(chat.url, writer.url, undefined), yes: true, events: {} });
    assert.equal(r.reason, 'final', 'the task finished; text=' + JSON.stringify(r.text));
    assert.equal(chat.seen.length, 6);
    assert.equal(chat.side.length, 0, 'the chat route was asked nothing on the side: no digest');
    assert.ok(writer.side.length >= 1, 'the digest was asked of the provider routed for context');
    assert.equal(writer.seen.length, 0);
  } finally { await chat.close(); await writer.close(); }
});

test('a compaction is told to the caller as it happens - once for every pass of the manager, with what went and how large the view was and became - and nothing is told on the legacy prune', async () => {
  await withTempHome(async (home) => {
    const model = await scriptedModel([...reads(5), { text: 'done' }]);
    try {
      const told: CompactionEvent[] = [];
      await runAgentTask({ task: 'read the big things', registry: reg(), cfg: cfgFor(model.url, { mode: 'v2' }), yes: true, events: { onCompaction: (e) => told.push(e) } });
      const passes = handoffRequests(model.side).length;
      assert.ok(passes >= 1, 'the manager passed over the transcript');
      assert.equal(told.length, passes, 'one telling for every pass: the hook was asked on each');
      assert.equal((await trajectoryEvents(home)).filter((e) => e.type === 'context.compacted').length, told.length, 'and the caller is told what the record keeps');
      for (const e of told) {
        assert.deepEqual([typeof e.turn, e.reason, typeof e.charsBefore, typeof e.charsAfter, e.charsBefore > e.charsAfter, typeof e.fresh], ['number', 'budget', 'number', 'number', true, 'boolean']);
        assert.ok(e.evicted.length >= 1, 'what went is said: the ids of the outputs evicted');
      }
    } finally { await model.close(); }
    const plain = await scriptedModel([...reads(5), { text: 'done' }]);
    try {
      const told: CompactionEvent[] = [];
      await runAgentTask({ task: 'read the big things', registry: reg(), cfg: cfgFor(plain.url, undefined), yes: true, events: { onCompaction: (e) => told.push(e) } });
      assert.deepEqual(told, [], 'the legacy prune and its digest are no compaction of the manager: an instrument counting these counts 0');
    } finally { await plain.close(); }
  });
});

test('runner: the handoff hook is asked in the user\'s own words when the config gives them', async () => {
  await withTempHome(async () => {
    const model = await scriptedModel([...reads(5), { text: 'done' }]);
    try {
      await runAgentTask({ task: 'read the big things', registry: reg(), cfg: cfgFor(model.url, { mode: 'v2', handoffPrompt: 'MY OWN HANDOFF RULES', rebuildsBeforeFresh: 50 }), yes: true, events: {} });
      const asked = handoffRequests(model.side);
      // a read goes on each of four turns now that the tail gives up its oldest, and each is written up in the user's words
      assert.equal(asked.length, 4);
      for (const a of asked) assert.equal(content(a[0]!), 'MY OWN HANDOFF RULES', 'the system prompt is the one from the config, nothing added');
      assert.match(content(asked[0]![1]!), /^REMOVED FROM THE CONVERSATION/);
      assert.match(content(asked[1]![1]!), /^PREVIOUS HANDOFF:\nHANDOFF: the first read is done\n\nREMOVED FROM THE CONVERSATION/, 'the second is asked to merge with the one before');
    } finally { await model.close(); }
  });
});

test('runner without contextManager: the rolling digest rolls - each digest request after the first carries the one before, and shows only what was evicted since', async () => {
  await withTempHome(async () => {
    const model = await scriptedModel([...reads(8), { text: 'done' }]);
    try {
      await runAgentTask({ task: 'read the big things', registry: reg(), cfg: cfgFor(model.url, undefined), yes: true, events: {} });
      const digests = model.side.filter((ms) => content(ms[0]!).startsWith('You compress evicted agent transcript content'));
      assert.ok(digests.length >= 2, `${digests.length} digest requests`);
      assert.ok(!content(digests[0]![1]!).startsWith('PREVIOUS DIGEST'), 'the first has nothing to merge');
      // which reads each request was shown
      const shown = digests.map((ms) => [...content(ms[1]!).matchAll(/^BIG (\d+) /gm)].map((m) => Number(m[1])));
      digests.slice(1).forEach((ms, i) => {
        assert.ok(content(ms[1]!).startsWith('PREVIOUS DIGEST'), `request ${i + 2} carries the digest before it`);
        for (const n of shown[i + 1]!) assert.ok(!shown.slice(0, i + 1).flat().includes(n), `read ${n} was shown twice`);
      });
      assert.ok(shown.flat().length >= 2, 'several reads reached the digest, each once');
      // the last view carries one digest, the latest
      const last = model.seen.at(-1)!;
      const notes = last.filter((m) => content(m).startsWith('[rolling digest'));
      assert.equal(notes.length, 1);
    } finally { await model.close(); }
  });
});

test('runner without contextManager: no recall tool, no handoff - the prune and its digest, as before', async () => {
  await withTempHome(async (home) => {
    const model = await scriptedModel([...reads(5), { text: 'done' }]);
    try {
      await runAgentTask({ task: 'read the big things', registry: reg(), cfg: cfgFor(model.url, undefined), yes: true, events: {} });
      assert.equal(model.seen.length, 6);
      assert.ok(model.offered.every((names) => !names.includes(RECALL_TOOL)), 'no recall tool is offered');
      assert.equal(handoffRequests(model.side).length, 0, 'no handoff is asked for');
      assert.ok(model.side.some((ms) => ms.some((m) => content(m).includes('NEWLY EVICTED CONTENT'))), 'the rolling digest is, as before');
      // the sixth request: the first read is a headstone, in the legacy words
      const sixth = model.seen[5]!;
      assert.ok(sixth.some((m) => content(m).startsWith('[earlier tool output, pruned to fit budget')), 'the legacy headstone');
      assert.ok(!sixth.some((m) => content(m).startsWith(HANDOFF_MARK)));
      assert.equal((await trajectoryEvents(home)).filter((e) => e.type === 'context.compacted').length, 0);
    } finally { await model.close(); }
  });
});

test('runner with contextManager mode legacy: the same as without it', async () => {
  await withTempHome(async (home) => {
    const model = await scriptedModel([...reads(5), { text: 'done' }]);
    try {
      await runAgentTask({ task: 'read the big things', registry: reg(), cfg: cfgFor(model.url, { mode: 'legacy' }), yes: true, events: {} });
      assert.equal(handoffRequests(model.side).length, 0);
      assert.ok(model.seen[5]!.some((m) => content(m).startsWith('[earlier tool output, pruned to fit budget')));
      assert.equal((await trajectoryEvents(home)).filter((e) => e.type === 'context.compacted').length, 0);
    } finally { await model.close(); }
  });
});

test("runner: the rolling digest is written by the prompt the configuration gives, and the run's start record names it", async () => {
  await withTempHome(async (home) => {
    const model = await scriptedModel([...reads(5), { text: 'done' }]);
    try {
      await runAgentTask({ task: 'read the big things', registry: reg(), cfg: cfgFor(model.url, { digestPrompt: 'MY OWN DIGEST RULES' }), yes: true, events: {} });
      const asked = model.side.filter((ms) => content(ms[0]!) === 'MY OWN DIGEST RULES');
      assert.ok(asked.length >= 1, `the digest was asked by the prompt from the config (${asked.length} time(s))`);
      assert.ok(!model.side.some((ms) => content(ms[0]!).startsWith('You compress evicted agent transcript content')), 'and never by the default one');
      // the run's start record says which prompt wrote the digest: the setting, as a short hash
      const started = (await trajectoryEvents(home)).find((e) => e.type === 'run.started');
      assert.equal((started!.payload.parts as Record<string, string>).summary, `rolling-digest (config: digest prompt ${shortHash('MY OWN DIGEST RULES')})`);
    } finally { await model.close(); }
  });
});

test('runner: with room for a section the handoff grows one section at a time - each ask after the first carries the handoff as it stands, and the model is asked on every section', async () => {
  await withTempHome(async () => {
    const model = await scriptedModel([...reads(5), { text: 'done' }]);
    try {
      await runAgentTask({ task: 'read the big things', registry: reg(), cfg: cfgFor(model.url, { mode: 'v2', handoffSectionChars: 500 }), yes: true, events: {} });
      const asked = handoffRequests(model.side);
      const handoff = 'HANDOFF: the first read is done';
      assert.ok(asked.length >= 3, `${asked.length} handoff requests`);
      assert.match(content(asked[0]![1]!), /^REMOVED FROM THE CONVERSATION, oldest first/, 'the first is asked for the handoff itself');
      // every ask after it: the handoff as it stands, then what was removed now
      assert.ok(content(asked[1]![1]!).startsWith(`HANDOFF AS IT STANDS:\n${handoff}\n\nREMOVED FROM THE CONVERSATION, oldest first`), 'the second: one section standing');
      assert.ok(content(asked[2]![1]!).startsWith(`HANDOFF AS IT STANDS:\n${handoff}\n\n${handoff}\n\nREMOVED FROM THE CONVERSATION, oldest first`), 'the third: two');
      // and what the model is asked on is the handoff with its sections, under one note
      const viewsWith = (sections: number): number => model.seen.filter((ms) => ms.some((m) => content(m) === `${HANDOFF_MARK}\n${Array(sections).fill(handoff).join('\n\n')}`)).length;
      assert.ok(viewsWith(2) >= 1 && viewsWith(3) >= 1, `the model was asked on a handoff of two sections (${viewsWith(2)} views) and of three (${viewsWith(3)} views)`);
    } finally { await model.close(); }
  });
});

test("runner: with the roll on and room beside the base only, the handoff rolls - each ask carries the base apart, the sections since it and what was removed now - and the pass and the record say how each write was made", async () => {
  await withTempHome(async (home) => {
    const handoff = 'HANDOFF: the first read is done';
    const model = await scriptedModel([...reads(9), { text: 'done' }]);
    try {
      // a section is 500 and the cap 600: beside a base of 31 chars three such sections fit (97 + 2 + 500), a fourth does not (130 + 2 + 500) - so the handoff rolls whenever three stand since the base
      const passes: CompactionEvent[] = [];
      await runAgentTask({ task: 'read the big things', registry: reg(), cfg: cfgFor(model.url, { mode: 'v2', maxHandoffChars: 600, handoffSectionChars: 500, handoffRoll: true }), yes: true, events: { onCompaction: (e) => passes.push(e) } });
      const words = handoffRequests(model.side).map((ms) => content(ms[1]!));
      assert.match(words[0]!, /^REMOVED FROM THE CONVERSATION/, 'the first write is the handoff itself');
      assert.ok(!words.slice(1).some((w) => w.startsWith('PREVIOUS HANDOFF:')), 'and it is never written again whole: ' + words.length + ' writes');
      const rolls = words.filter((w) => w.startsWith('THE BASE OF THE HANDOFF'));
      assert.ok(rolls.length >= 2, `${rolls.length} rolls of ${words.length} writes`);
      for (const w of rolls) {
        const parts = /^THE BASE OF THE HANDOFF \(kept as it is - do not write it again\):\n([\s\S]*?)\n\nSECTIONS ADDED SINCE THE BASE \(your section takes their place\):\n([\s\S]*?)\n\nREMOVED FROM THE CONVERSATION/.exec(w);
        assert.ok(parts, 'the base, then the sections since it, then what was removed now');
        assert.deepEqual([parts![1], parts![2]!.split('\n\n').length], [handoff, 3], 'the base is the first handoff as it was written, and three sections stood since it');
      }
      // a section is asked with one, two or three parts standing - never four: there the write rolls
      const standing = words.filter((w) => w.startsWith('HANDOFF AS IT STANDS:')).map((w) => w.slice(0, w.indexOf('REMOVED FROM')).split(handoff).length - 1);
      assert.ok(standing.length >= 1 && standing.every((n) => n >= 1 && n <= 3), `the parts standing when a section was asked: ${standing.join(',')}`);
      // the pass says how each of its writes was made, and the record says what the passes said
      const kinds = words.map((w) => (w.startsWith('THE BASE OF THE HANDOFF') ? 'roll' : w.startsWith('HANDOFF AS IT STANDS:') ? 'append' : 'merge'));
      assert.deepEqual(passes.flatMap((p) => p.writeKinds ?? []), kinds);
      const recorded = (await trajectoryEvents(home)).filter((e) => e.type === 'context.compacted');
      assert.deepEqual(recorded.flatMap((e) => (e.payload.writeKinds as string[] | undefined) ?? []), kinds, 'the record says of each write how it was made');
    } finally { await model.close(); }
  });
});

test("what the run spends on its context management is in its usage, and told apart - a handoff and a digest alike (until 2026-12-16 neither was in any run's usage)", async () => {
  await withTempHome(async (home) => {
    // the scripted model reports no usage, so every call is estimated from its wire text, over four - the loop's own calls and the writes alike
    const chars = (ms: ChatMessage[]): number => ms.reduce((n, m) => n + content(m).length, 0);
    const over = (n: number): number => Math.ceil(n / 4);
    const handoff = 'HANDOFF: the first read is done';
    const model = await scriptedModel([...reads(5), { text: 'done' }]);
    try {
      const passes: CompactionEvent[] = [];
      const r = await runAgentTask({ task: 'read the big things', registry: reg(), cfg: cfgFor(model.url, { mode: 'v2' }), yes: true, events: { onCompaction: (e) => passes.push(e) } });
      const writes = handoffRequests(model.side);
      assert.ok(writes.length >= 1, 'a handoff was written');
      const written = { promptTokens: writes.reduce((n, ms) => n + over(chars(ms)), 0), completionTokens: writes.length * over(handoff.length) };
      assert.deepEqual(r.contextUsage, written, 'every call that wrote a handoff, by the estimate the loop gives its own calls');
      const replies = model.seen.map((ms, i) => (i < 5 ? JSON.stringify({ n: i + 1 }) : 'done'));
      const own = { promptTokens: model.seen.reduce((n, ms) => n + over(chars(ms)), 0), completionTokens: replies.reduce((n, s) => n + over(s.length), 0) };
      assert.deepEqual(r.usage, { promptTokens: own.promptTokens + written.promptTokens, completionTokens: own.completionTokens + written.completionTokens }, "the run's usage is every call of it: the loop's own and the handoffs");
      // each pass says what its writes cost, and the passes together say what the run says; the run's record keeps the same
      assert.ok(passes.length >= 1 && passes.every((p) => p.writes >= 1 && Number.isInteger(p.writeMs) && p.writeMs >= 0), 'every pass wrote, and says how long it took');
      assert.equal(sum(passes.map((p) => p.writes)), writes.length, 'a call of the hook a write, over all the passes');
      assert.deepEqual(passes.reduce((n, p) => ({ promptTokens: n.promptTokens + p.writeUsage.promptTokens, completionTokens: n.completionTokens + p.writeUsage.completionTokens }), { promptTokens: 0, completionTokens: 0 }), written);
      const recorded = (await trajectoryEvents(home)).filter((e) => e.type === 'context.compacted');
      assert.deepEqual(recorded.map((e) => [e.payload.turn, e.payload.writes, e.payload.writeMs, e.payload.writeUsage]), passes.map((p) => [p.turn, p.writes, p.writeMs, p.writeUsage]), "the record says of each pass what the pass said");
    } finally { await model.close(); }
    const plain = await scriptedModel([...reads(5), { text: 'done' }]);
    try {
      const r = await runAgentTask({ task: 'read the big things', registry: reg(), cfg: cfgFor(plain.url, undefined), yes: true, events: {} });
      const digests = plain.side.filter((ms) => content(ms[0]!).startsWith('You compress evicted agent transcript content'));
      assert.ok(digests.length >= 1, 'a digest was written');
      assert.deepEqual(r.contextUsage, { promptTokens: digests.reduce((n, ms) => n + over(chars(ms)), 0), completionTokens: digests.length * over('ok'.length) }, 'counted the same way');
    } finally { await plain.close(); }
  });
});

test("runner with the second manager as a home gets it that names the mode only: a handoff is written once 20,000 chars of evicted output wait - a pass that evicted one read writes nothing, and the next writes over both", async () => {
  await withTempHome(async () => {
    const model = await scriptedModel([...reads(5), { text: 'done' }]);
    try {
      const cfg: HmhConfig = { ...defaultConfig(), provider: { baseUrl: model.url, apiKey: 'k', model: 'm', timeoutMs: 20_000 } as ProviderConfig, maxContextChars: 30_000, contextManager: { mode: 'v2' } };
      const passes: CompactionEvent[] = [];
      const r = await runAgentTask({ task: 'read the big things', registry: reg(), cfg, yes: true, events: { onCompaction: (e) => passes.push(e) } });
      assert.equal(r.reason, 'final', 'the task finished; text=' + JSON.stringify(r.text));
      assert.ok(passes.length >= 3, 'the manager passed over the transcript: ' + passes.length);
      // the first pass takes one read of 12,000 out: under the 20,000 a write waits for, and the view is within its budget again
      assert.deepEqual([passes[0]!.evicted.length, passes[0]!.writes], [1, 0], 'the first pass wrote nothing');
      const writes = handoffRequests(model.side);
      assert.ok(writes.length < passes.length && writes.length > 0, `fewer writes than passes: ${writes.length} against ${passes.length}`);
      assert.ok(writes[0]!.some((m) => m.role === 'user' && content(m).includes('--- #1') && content(m).includes('--- #2')), 'the write that came was shown both the reads that had waited');
      assert.equal(passes.reduce((n, p) => n + p.writes, 0), writes.length, 'a call of the hook a write');
    } finally { await model.close(); }
  });
});

test("runner with the second manager as a home: every write is asked with its cap stated, and a handoff that ran past the cap is cut there - the pass and the record say by how much", async () => {
  await withTempHome(async (home) => {
    const text = 'HANDOFF: ' + 'h'.repeat(5_000);
    const model = await scriptedModel([...reads(5), { text: 'done' }], text);
    try {
      const passes: CompactionEvent[] = [];
      await runAgentTask({ task: 'read the big things', registry: reg(), cfg: cfgFor(model.url, { mode: 'v2', maxHandoffChars: 2_000 }), yes: true, events: { onCompaction: (e) => passes.push(e) } });
      const wrote = passes.filter((p) => p.writes > 0);
      assert.ok(wrote.length >= 1, 'a handoff was written');
      assert.ok(handoffRequests(model.side).every((ms) => content(ms[0]!).includes('The handoff may be at most 2000 characters in all; a longer one is cut there.')), 'every write was asked with its cap stated');
      assert.ok(wrote.every((p) => p.handoffCutChars === text.length - 2_000), `each write ran ${text.length - 2_000} past its cap, and the pass says so: ${JSON.stringify(wrote.map((p) => p.handoffCutChars))}`);
      const recorded = (await trajectoryEvents(home)).filter((e) => e.type === 'context.compacted' && Number(e.payload.writes) > 0);
      assert.deepEqual(recorded.map((e) => e.payload.handoffCutChars), wrote.map((p) => p.handoffCutChars), 'the record says of each pass what the pass said');
    } finally { await model.close(); }
  });
});

test("the record says how long each tool result was: a head is kept, and the whole length rides along", async () => {
  await withTempHome(async (home) => {
    const model = await scriptedModel([...reads(3), { text: 'done' }]);
    try {
      await runAgentTask({ task: 'read the big things', registry: reg(), cfg: cfgFor(model.url, undefined), yes: true, events: {} });
      const done = (await trajectoryEvents(home)).filter((e) => e.type === 'tool.completed');
      assert.deepEqual(done.map((e) => e.payload.name), ['big', 'big', 'big'], 'three reads');
      assert.ok(done.every((e) => typeof e.payload.preview === 'string' && (e.payload.preview as string).length <= 160), 'the record keeps a head of each');
      assert.deepEqual(done.map((e) => e.payload.chars), [12_006, 12_006, 12_006], 'and the whole length of each');
    } finally { await model.close(); }
  });
});
