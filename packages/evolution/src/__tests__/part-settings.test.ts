/**
 * A proposal that names a part (2026-12-16, the design's improvement E, fourth
 * step): the second context manager's setting in force and each of its
 * neighbours on the session a part is tuned on, and the best of them on the
 * session held out. The reading is a stand-in's here - the real one runs the
 * runner, and is the cli's - so what is pinned is the search: what counts as a
 * neighbour, what a reading must be to be a reading, which neighbour is the
 * candidate, what is a proposal, what is only recorded, and where the step
 * stands in a cycle.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { contextVersionOf, managerSettings, type HmhConfig } from '@hmharness/kernel';
import { PART_GATE_NO_RUNNER, registerAgenticRunner, type AgenticRunner, type AgenticRunOutcome, type GateArms } from '../agentic-gate.ts';
import { evolvePart, judgeSetting, neighbours, PART_NOT_SET, PART_NO_READER, partGateOf, recordPartOutcome, registerPartReader, type ContextManager, type PartReader, type PartSession, type ReadRow } from '../part-settings.ts';
import { runEvolution } from '../evolve.ts';
import { appendMemory } from '../memory.ts';

const ASKED = [5, 12, 18, 24];

/** A reading by hand: right at each probe as given, complete unless said otherwise. */
const read = (probes: number[], asked: number[] = ASKED, over: Partial<ReadRow> = {}): ReadRow => ({
  name: 'setting', complete: true, right: probes.reduce((a, b) => a + b, 0), asked: asked.reduce((a, b) => a + b, 0),
  probes: probes.map((right, i) => ({ asked: asked[i]!, right })), largestRequestChars: 1_000, sideRequestChars: 2_000, ...over,
});

/** The brief of a row, as a record keeps it. */
const brief = (row: ReadRow) => ({ right: row.right, asked: row.asked, probes: row.probes.map((p) => `${p.right}/${p.asked}`).join(' '), complete: row.complete, largestRequestChars: row.largestRequestChars, sideRequestChars: row.sideRequestChars });

/** A stand-in for the reading of a part: a setting is known by its summarizeChunkChars, and reads as given on a session or as the setting in force. What it was asked is kept, in order. */
function standIn(reads: Partial<Record<`${PartSession}:${string}`, ReadRow>> = {}, controls: Partial<Record<PartSession, ReadRow>> = {}) {
  const calls: string[] = [];
  const reader: PartReader = {
    control: async (session) => { calls.push(`control ${session}`); return controls[session] ?? read(ASKED); },
    setting: async (settings, session) => {
      const name = String(settings?.summarizeChunkChars ?? 'default');
      calls.push(`setting ${name} ${session}`);
      return reads[`${session}:${name}`] ?? read(ASKED);
    },
  };
  return { reader, calls };
}

test('the neighbours of a setting: each numeric setting of the second context manager at twice and at half, kept to its range, never the value in force and never twice the same value; none on the prune', () => {
  assert.deepEqual(neighbours(undefined), []);
  assert.deepEqual(neighbours({ mode: 'legacy', summarizeChunkChars: 12_000 }), [], 'the prune has no number of its own, whatever is written beside it');
  const near = neighbours({ mode: 'v2' });
  // nine settings, twice and half each; the usage trigger at 0.75 has no double inside its range (1.5 is the default again), and a section twice the handoff's own cap is that cap again. The chars a write waits for joined on 2026-12-17, when its default left zero: at zero its double and its half were the value in force
  assert.equal(near.length, 16);
  assert.deepEqual(Object.fromEntries(near.map((n) => [`${n.change.key}:${n.change.to}`, n.change.from])), {
    'maxHandoffChars:16000': 8_000, 'maxHandoffChars:4000': 8_000,
    'handoffSectionChars:4000': 8_000,
    'handoffMinEvictedChars:40000': 20_000, 'handoffMinEvictedChars:10000': 20_000,
    'rebuildsBeforeFresh:8': 4, 'rebuildsBeforeFresh:2': 4,
    'usageTrigger:0.375': 0.75,
    'keepRecentMessages:16': 8, 'keepRecentMessages:4': 8,
    'storeMaxChars:4000000': 2_000_000, 'storeMaxChars:1000000': 2_000_000,
    'summarizeChunkChars:12000': 6_000, 'summarizeChunkChars:3000': 6_000,
    'summarizeMaxChars:96000': 48_000, 'summarizeMaxChars:24000': 48_000,
  });
  // every neighbour is a whole setting - the other numbers as they are - and has a version of its own
  const versions = new Set<string>();
  for (const n of near) {
    assert.equal(n.part, 'context.management');
    assert.equal(n.settings.mode, 'v2');
    assert.equal(managerSettings(n.settings)[n.change.key], n.change.to);
    assert.equal(n.version, contextVersionOf(n.settings));
    versions.add(n.version);
  }
  assert.equal(versions.size, 16);
  // around a setting already moved: the way back is a neighbour, and twice is out of range - which is the way back again, read once
  const around = neighbours({ mode: 'v2', summarizeChunkChars: 12_000 }).filter((n) => n.change.key === 'summarizeChunkChars');
  assert.deepEqual(around.map((n) => n.change), [{ key: 'summarizeChunkChars', from: 12_000, to: 6_000 }]);
  // a number written out of range is the default, and its neighbours are the default's
  assert.deepEqual(neighbours({ mode: 'v2', summarizeChunkChars: 99_999 }).map((n) => n.change), near.map((n) => n.change));
  // the switch is no number: it has no twice and no half, and is no neighbour - off or on; on, every neighbour keeps it on, and is a version of its own beside the same neighbour of a setting that has it off
  assert.ok(near.every((n) => n.change.key !== 'handoffRoll' && typeof n.change.to === 'number' && typeof n.change.from === 'number'));
  const switched = neighbours({ mode: 'v2', handoffRoll: true });
  assert.deepEqual(switched.map((n) => n.change), near.map((n) => n.change));
  assert.ok(switched.every((n, i) => n.settings.handoffRoll === true && n.version !== near[i]!.version));
  // handoffRollAfter is a number like the others: from 1 its double is a neighbour and its half rounds back to itself; from 0 neither double nor half is a move
  assert.deepEqual(neighbours({ mode: 'v2', handoffRoll: true, handoffRollAfter: 1 }).filter((n) => n.change.key === 'handoffRollAfter').map((n) => n.change), [{ key: 'handoffRollAfter', from: 1, to: 2 }]);
  assert.deepEqual(neighbours({ mode: 'v2', handoffRollAfter: 0 }).filter((n) => n.change.key === 'handoffRollAfter'), []);
});

test('how a candidate reads against the setting in force: worse when less at any probe, better with more at some and less at none, no worse at equality - and no reading from a run that stopped, or from two that are not one session', () => {
  const inForce = read(ASKED);
  assert.equal(judgeSetting(inForce, read(ASKED)).reading, 'no worse');
  assert.equal(judgeSetting(inForce, read([5, 13, 18, 24])).reading, 'better');
  assert.equal(judgeSetting(inForce, read([6, 12, 18, 24])).reading, 'better');
  assert.equal(judgeSetting(inForce, read([6, 11, 18, 24])).reading, 'worse', 'more at one probe and less at another is worse');
  assert.equal(judgeSetting(inForce, read([5, 12, 18, 23])).reading, 'worse');
  const lost = judgeSetting(inForce, read([6, 11, 17, 24]));
  assert.equal(lost.reading, 'worse');
  assert.match(lost.reason, /less at 2 of 4 probes: the candidate 6\/5 11\/12 17\/18 24\/24 against 5\/5 12\/12 18\/18 24\/24/);
  // no reading
  assert.equal(judgeSetting(inForce, read(ASKED, ASKED, { complete: false })).reading, null);
  assert.match(judgeSetting(read(ASKED, ASKED, { complete: false }), inForce).reason, /the setting in force stopped before its last probe/);
  assert.match(judgeSetting(inForce, read(ASKED, ASKED, { complete: false })).reason, /the candidate stopped before its last probe/);
  assert.equal(judgeSetting(read([5, 12, 18], [5, 12, 18]), inForce).reading, null, 'a session of three probes and one of four are not one session');
  assert.equal(judgeSetting(inForce, read([5, 12, 18, 24], [6, 12, 18, 24])).reading, null, 'the same count of probes, other questions');
});

test('a search that proposes: the workshop control first, the setting in force and every neighbour on the workshop, the best neighbour on the session held out against the setting in force', async () => {
  const { reader, calls } = standIn({ 'workshop:12000': read([5, 14, 20, 26]), 'workshop:3000': read([5, 13, 19, 25]), 'held-out:12000': read([5, 13, 19, 25]) });
  const said: string[] = [];
  const outcome = await evolvePart(reader, { mode: 'v2', handoffPrompt: 'MY OWN RULES' }, (line) => said.push(line));
  assert.equal(outcome.status, 'proposed');
  // the candidate is the neighbour that kept most on the workshop, and the proposal is a whole setting with its other words as they are
  assert.deepEqual(outcome.proposal?.change, { key: 'summarizeChunkChars', from: 6_000, to: 12_000 });
  assert.equal(outcome.proposal?.settings.handoffPrompt, 'MY OWN RULES');
  assert.equal(outcome.proposal?.version, contextVersionOf({ mode: 'v2', summarizeChunkChars: 12_000 }));
  assert.equal(outcome.read, 16);
  assert.deepEqual([outcome.incumbent?.version, outcome.heldOut?.reading], [null, 'better']);
  assert.deepEqual([outcome.workshop?.probes.map((p) => p.right), outcome.heldOut?.candidate.probes.map((p) => p.right)], [[5, 14, 20, 26], [5, 13, 19, 25]]);
  assert.match(outcome.reason, /keeps more on the session held out: more at some probe and less at none.*a proposal; whether it is applied is for the gate that reads real tasks to say/);
  // the order of a search: the workshop in full before the session held out is touched
  assert.deepEqual(calls.slice(0, 2), ['control workshop', 'setting default workshop']);
  assert.equal(calls.slice(0, 18).filter((c) => c.endsWith('workshop')).length, 18, 'a control, the setting in force and sixteen neighbours');
  assert.deepEqual(calls.slice(18), ['control held-out', 'setting default held-out', 'setting 12000 held-out']);
  assert.equal(said.filter((l) => l.includes(' on the workshop (')).length, 16, 'every neighbour read is said with how it read');
  assert.ok(said.some((l) => l.includes('part candidate: summarizeChunkChars 6000 -> 12000')), said.join('\n'));
});

test('the candidate is the neighbour that kept most on the workshop, not the first that kept more', async () => {
  // twice the chunk is read before half of it; half of it keeps more
  const { reader, calls } = standIn({ 'workshop:12000': read([5, 13, 19, 25]), 'workshop:3000': read([5, 14, 20, 26]) });
  const outcome = await evolvePart(reader, { mode: 'v2' });
  assert.equal(outcome.status, 'not better on the held-out session');
  assert.deepEqual(outcome.proposal?.change, { key: 'summarizeChunkChars', from: 6_000, to: 3_000 });
  assert.deepEqual(calls.slice(-2), ['setting default held-out', 'setting 3000 held-out'], 'only the best is read on the session held out');
});

test('a neighbour that kept more on the workshop and no more on the session held out is no proposal; it is said with how it read, and its cost is not judged here', async () => {
  const same = await evolvePart(standIn({ 'workshop:12000': read([5, 13, 19, 25]) }).reader, { mode: 'v2' });
  assert.equal(same.status, 'not better on the held-out session');
  assert.equal(same.heldOut?.reading, 'no worse');
  assert.equal(same.proposal?.change.to, 12_000, 'the candidate is still said');
  assert.match(same.reason, /kept more on the workshop and no more on the session held out/);
  const less = await evolvePart(standIn({ 'workshop:12000': read([5, 13, 19, 25]), 'held-out:12000': read([5, 11, 19, 25]) }).reader, { mode: 'v2' });
  assert.equal(less.status, 'not better on the held-out session');
  assert.equal(less.heldOut?.reading, 'worse');
  assert.match(less.reason, /kept more on the workshop and less on the session held out/);
});

test('none better on the workshop: the session held out is not read, and there is no candidate', async () => {
  const { reader, calls } = standIn({ 'workshop:12000': read([5, 11, 19, 25]), 'workshop:3000': read(ASKED) });
  const outcome = await evolvePart(reader, { mode: 'v2' });
  assert.equal(outcome.status, 'none better on the workshop');
  assert.deepEqual([outcome.proposal, outcome.heldOut], [undefined, undefined]);
  assert.equal(outcome.read, 16);
  assert.match(outcome.reason, /16 neighbours read; none keeps more than the setting in force \(59\/59\)/);
  assert.deepEqual(outcome.incumbent?.workshop?.probes.map((p) => p.right), ASKED);
  assert.ok(calls.every((c) => c.endsWith('workshop')), 'the held-out session is read only for a candidate');
});

test('nothing to tune: on the prune, whatever is written beside it - and then nothing is read', async () => {
  for (const current of [undefined, { mode: 'legacy', summarizeChunkChars: 12_000 }] as Array<ContextManager | undefined>) {
    const { reader, calls } = standIn();
    const outcome = await evolvePart(reader, current);
    assert.equal(outcome.status, 'nothing to tune');
    assert.match(outcome.reason, /the run is on the prune/);
    assert.deepEqual(calls, []);
  }
});

test('the instrument on itself: a control that did not read in full, or a run of the setting in force that stopped, makes the outcome the instrument\'s - and nothing beside it is read; a neighbour that stopped is no candidate, and no more than that', async () => {
  const stopped = read(ASKED, ASKED, { complete: false });
  // the control of the workshop
  const controlStopped = standIn({}, { workshop: stopped });
  const a = await evolvePart(controlStopped.reader, { mode: 'v2' });
  assert.deepEqual([a.status, a.proposal, a.read], ['instrument', undefined, undefined]);
  assert.match(a.reason, /^on the workshop, the control stopped before its last probe - nothing read on that session is a reading$/);
  assert.deepEqual(controlStopped.calls, ['control workshop']);
  const controlShort = standIn({}, { workshop: read([5, 12, 18, 23]) });
  const b = await evolvePart(controlShort.reader, { mode: 'v2' });
  assert.equal(b.status, 'instrument');
  assert.match(b.reason, /^on the workshop, the control kept 58 of 59 facts/);
  assert.deepEqual(controlShort.calls, ['control workshop']);
  // the setting in force on the workshop
  const inForceStopped = standIn({ 'workshop:default': stopped });
  const c = await evolvePart(inForceStopped.reader, { mode: 'v2' });
  assert.equal(c.status, 'instrument');
  assert.match(c.reason, /^on the workshop, the setting in force stopped before its last probe/);
  assert.deepEqual(inForceStopped.calls, ['control workshop', 'setting default workshop']);
  // a neighbour that stopped is passed over: the search goes on
  const neighbourStopped = standIn({ 'workshop:12000': stopped, 'workshop:3000': read([5, 13, 19, 25]) });
  const d = await evolvePart(neighbourStopped.reader, { mode: 'v2' });
  assert.equal(d.status, 'not better on the held-out session');
  assert.equal(d.proposal?.change.to, 3_000);
  assert.equal(neighbourStopped.calls.filter((c) => c.endsWith('workshop')).length, 18, 'it was read once, as every neighbour');
  // the control of the held-out session: the candidate is said with how it read on the workshop, and nothing on that session is a reading
  const heldControl = standIn({ 'workshop:12000': read([5, 14, 20, 26]) }, { 'held-out': stopped });
  const e = await evolvePart(heldControl.reader, { mode: 'v2' });
  assert.deepEqual([e.status, e.heldOut, e.proposal?.change.to], ['instrument', undefined, 12_000]);
  assert.match(e.reason, /^on the held-out session, the control stopped before its last probe/);
  assert.deepEqual(e.incumbent?.heldOut, undefined);
  assert.deepEqual(heldControl.calls.slice(-1), ['control held-out']);
  // two readings of the held-out session that are not one session
  const otherSession = standIn({ 'workshop:12000': read([5, 14, 20, 26]), 'held-out:12000': read([5, 13, 19, 25], [6, 12, 18, 24]) });
  const f = await evolvePart(otherSession.reader, { mode: 'v2' });
  assert.equal(f.status, 'instrument');
  assert.match(f.reason, /^on the held-out session, the two readings are not of one session$/);
  assert.equal(f.incumbent?.heldOut?.right, 59, 'the setting in force was read there, and is said');
});

test('a search is recorded as one line in evolution/parts.jsonl - what was in force, what was proposed, how each read - append-only, and the home\'s configuration is not touched', async () => {
  const home = await mkdtemp(join(tmpdir(), 'hmh-partrecord-'));
  try {
    await writeFile(join(home, 'config.json'), '{"contextManager":{"mode":"v2"}}', 'utf8');
    const outcome = await evolvePart(standIn({ 'workshop:12000': read([5, 14, 20, 26]), 'held-out:12000': read([5, 13, 19, 25]) }).reader, { mode: 'v2' });
    await recordPartOutcome(home, { mode: 'v2' }, outcome);
    const lines = (await readFile(join(home, 'evolution', 'parts.jsonl'), 'utf8')).trim().split('\n');
    assert.equal(lines.length, 1);
    const line = JSON.parse(lines[0]!) as Record<string, unknown>;
    assert.deepEqual(Object.keys(line).sort(), ['at', 'heldOut', 'incumbent', 'part', 'proposal', 'read', 'reason', 'status', 'workshop'].sort());
    assert.deepEqual([line.part, line.status, line.read], ['context.management', 'proposed', 16]);
    assert.deepEqual(line.incumbent, { settings: {}, version: null });
    assert.deepEqual(line.proposal, { version: contextVersionOf({ mode: 'v2', summarizeChunkChars: 12_000 }), change: { key: 'summarizeChunkChars', from: 6_000, to: 12_000 }, settings: { summarizeChunkChars: 12_000 } });
    assert.deepEqual(line.workshop, { inForce: brief(read(ASKED)), candidate: brief(read([5, 14, 20, 26])) });
    assert.deepEqual(line.heldOut, { reading: 'better', inForce: brief(read(ASKED)), candidate: brief(read([5, 13, 19, 25])) });
    assert.ok(Math.abs(Date.parse(String(line.at)) - Date.now()) < 60_000, 'said when');
    // append-only: the next cycle's line comes after, and a search that found nothing is recorded too
    await recordPartOutcome(home, { mode: 'v2' }, { status: 'none better on the workshop', reason: 'none', read: 13 });
    await recordPartOutcome(home, undefined, { status: 'nothing to tune', reason: 'the prune' });
    const all = (await readFile(join(home, 'evolution', 'parts.jsonl'), 'utf8')).trim().split('\n');
    assert.deepEqual(all.map((l) => (JSON.parse(l) as { status: string }).status), ['proposed', 'none better on the workshop', 'nothing to tune']);
    assert.equal((JSON.parse(all[2]!) as { proposal?: unknown }).proposal, undefined);
    assert.equal(await readFile(join(home, 'config.json'), 'utf8'), '{"contextManager":{"mode":"v2"}}', 'a record applies nothing');
  } finally { await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test('who can read a part is said once at a process\'s start: off unless the home asks for it, off and said when it asks and nothing can, the reader when both', () => {
  registerPartReader(null);
  assert.deepEqual(partGateOf({ evolution: { parts: false } }), { off: PART_NOT_SET });
  assert.deepEqual(partGateOf({}), { off: PART_NOT_SET });
  assert.deepEqual(partGateOf({ evolution: { parts: true } }), { off: PART_NO_READER });
  const { reader } = standIn();
  registerPartReader(reader);
  assert.equal(partGateOf({ evolution: { parts: true } }), reader);
  assert.deepEqual(partGateOf({ evolution: {} }), { off: PART_NOT_SET });
  registerPartReader(null);
});

/** A loopback stand-in for the model: the distillation gets a note, anything else an empty list. */
async function withModel<T>(fn: (provider: never) => Promise<T>): Promise<T> {
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString()));
    req.on('end', () => {
      const system = String(((JSON.parse(body) as { messages: Array<{ content: unknown }> }).messages[0]?.content) ?? '');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: system.startsWith('You distill long-term memory notes') ? 'a distilled lesson' : '[]' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  try { return await fn({ name: 'loopback', baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, model: 'm', apiKey: 'k' } as never); } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

/** A home with a bench of two cases and no evidence: a cycle over it reaches its last steps with nothing of the skills to propose. The step of a part is asked for as given: `true` to search, a gate to apply. */
async function home(parts: NonNullable<HmhConfig['evolution']>['parts'], contextManager?: ContextManager): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'hmh-partcycle-'));
  await mkdir(join(dir, 'bench', 'cases'), { recursive: true });
  for (const name of ['t1', 't2']) await writeFile(join(dir, 'bench', 'cases', `${name}.task`), `say OK${name.slice(1)}\nexpect: OK${name.slice(1)}\n`, 'utf8');
  await writeFile(join(dir, 'config.json'), JSON.stringify({ evolution: { minPassRate: 0.4, ...(parts === undefined ? {} : { parts }) }, ...(contextManager ? { contextManager } : {}) }), 'utf8');
  await mkdir(join(dir, 'insights'), { recursive: true });
  await writeFile(join(dir, 'insights', 'insights.jsonl'), '', 'utf8');
  return dir;
}

async function cleanup(home: string): Promise<void> { await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }

interface Cycle { report: Awaited<ReturnType<typeof runEvolution>>; said: string[]; config: string; parts: string | null; applied: string | null }

/** One cycle over the home, with the reading a stand-in's and the tasks a stand-in runs - or neither, where the test asks for a process where nothing can read a part or run a task. What the cycle said, its configuration after, and its records of parts are kept. */
async function cycle(dir: string, reader: PartReader | null, runner: AgenticRunner | null = null): Promise<Cycle> {
  const said: string[] = [];
  registerPartReader(reader);
  registerAgenticRunner(runner);
  try {
    const report = await withModel((provider) => runEvolution({ home: dir, provider, runCase: async () => 'nope', log: (line) => said.push(line) }));
    const parts = await readFile(join(dir, 'evolution', 'parts.jsonl'), 'utf8').catch(() => null);
    const applied = await readFile(join(dir, 'evolution', 'parts-applied.jsonl'), 'utf8').catch(() => null);
    return { report, said, config: await readFile(join(dir, 'config.json'), 'utf8'), parts, applied };
  } finally { registerPartReader(null); registerAgenticRunner(null); }
}

test('in a cycle: asked for and readable, the search runs once, after the bench and before distillation; its proposal is on the report, in the cycle\'s log and in evolution/parts.jsonl - and the configuration is as it was', { timeout: 60_000 }, async () => {
  const dir = await home(true, { mode: 'v2' });
  try {
    // enough notes for the step after the search to have something to distill
    for (let i = 0; i < 4; i++) await appendMemory(dir, `a lesson of this home ${i}`, null);
    const before = await readFile(join(dir, 'config.json'), 'utf8');
    const { reader, calls } = standIn({ 'workshop:12000': read([5, 14, 20, 26]), 'held-out:12000': read([5, 13, 19, 25]) });
    const { report, said, config, parts } = await cycle(dir, reader);
    assert.equal(report.partOutcome?.status, 'proposed');
    assert.deepEqual(report.partOutcome?.proposal?.change, { key: 'summarizeChunkChars', from: 6_000, to: 12_000 });
    assert.deepEqual(calls.slice(0, 2), ['control workshop', 'setting default workshop']);
    assert.equal(calls.filter((c) => c.endsWith('workshop')).length, 18, 'one search in a cycle');
    assert.equal(config, before, 'a proposal is applied nowhere in this step');
    const lines = parts!.trim().split('\n');
    assert.equal(lines.length, 1);
    assert.deepEqual((JSON.parse(lines[0]!) as { status: string }).status, 'proposed');
    const log = (await readFile(join(dir, 'evolution', 'log.jsonl'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l) as { partOutcome?: { status: string }; memoryDistilled?: string });
    assert.equal(log.at(-1)?.partOutcome?.status, 'proposed', 'the cycle\'s own record keeps it');
    // said once: after what the bench and the proposals said, and before distillation - which still runs
    const at = said.findIndex((l) => l.startsWith('  part-evolution proposed:'));
    const baseline = said.findIndex((l) => l.startsWith('baseline: train'));
    const proposals = said.findIndex((l) => l.startsWith('proposals: '));
    const distilled = said.findIndex((l) => l.startsWith('memory distillation: '));
    assert.ok(baseline > 0 && proposals > baseline, said.join('\n'));
    assert.ok(at > proposals, `after the bench and the proposals:\n${said.join('\n')}`);
    assert.ok(distilled > at, `and before distillation:\n${said.join('\n')}`);
    assert.equal(report.memoryDistilled, 'a distilled lesson');
    assert.equal(said.filter((l) => l.startsWith('  part-evolution ')).length, 1);
  } finally { await cleanup(dir); }
});

test('in a cycle: off unless asked - nothing is read and nothing recorded; asked and nothing can read: said and not recorded; on the prune: recorded as nothing to tune, nothing read', { timeout: 60_000 }, async () => {
  const dir = await home(undefined, { mode: 'v2' });
  try {
    const { reader, calls } = standIn();
    const off = await cycle(dir, reader);
    assert.deepEqual([off.report.partOutcome, off.parts], [undefined, null]);
    assert.deepEqual(calls, []);
    assert.ok(!off.said.some((l) => l.includes('part-evolution')), saidOf(off.said));
    // asked for, in a process where nothing can read a part
    await writeFile(join(dir, 'config.json'), JSON.stringify({ evolution: { minPassRate: 0.4, parts: true }, contextManager: { mode: 'v2' } }), 'utf8');
    const silent = await cycle(dir, null);
    assert.deepEqual([silent.report.partOutcome, silent.parts], [undefined, null]);
    assert.ok(silent.said.some((l) => l === `  part-evolution: ${PART_NO_READER}`), saidOf(silent.said));
    // on the prune
    await writeFile(join(dir, 'config.json'), JSON.stringify({ evolution: { minPassRate: 0.4, parts: true } }), 'utf8');
    const pruned = await cycle(dir, standIn().reader);
    assert.equal(pruned.report.partOutcome?.status, 'nothing to tune');
    assert.equal(pruned.parts?.trim().split('\n').length, 1);
  } finally { await cleanup(dir); }
});

test('in a cycle: a reading that throws is the instrument\'s failure, recorded as one - and the cycle goes on to its end', { timeout: 60_000 }, async () => {
  const dir = await home(true, { mode: 'v2' });
  try {
    const said: string[] = [];
    registerPartReader({ control: async () => { throw new Error('the runner would not start'); }, setting: async () => { throw new Error('never asked'); } });
    try {
      const report = await withModel((provider) => runEvolution({ home: dir, provider, runCase: async () => 'nope', log: (line) => said.push(line) }));
      assert.equal(report.partOutcome?.status, 'instrument');
      assert.match(report.partOutcome?.reason ?? '', /^the reading failed: Error: the runner would not start$/);
      assert.equal(report.memoryDistilled, null, 'the notes were too few to distill, and the cycle reached that step');
      assert.ok(said.some((l) => l.startsWith('  part-evolution instrument: the reading failed')), saidOf(said));
      const lines = (await readFile(join(dir, 'evolution', 'parts.jsonl'), 'utf8')).trim().split('\n');
      assert.equal((JSON.parse(lines[0]!) as { status: string }).status, 'instrument');
    } finally { registerPartReader(null); }
  } finally { await cleanup(dir); }
});

const saidOf = (said: string[]): string => said.filter((l) => l.includes('part-evolution')).join('\n');

/* ------------------------------ the gate of a part, in the cycle ------------------------------ */

const SET = ['t1', 't2'].map((id) => ({ id, dir: join('/nowhere', id), expect: { truth: 1, visible: 1 } }));
const PASS: AgenticRunOutcome = { passed: true, tokens: 100, fault: null, reason: 'final', compactions: 1 };
const GATE = { gate: { tasks: '/nowhere/set', maxTokens: 1_000_000, repeats: 2 } };
/** The same gate, asked to apply on few pairs: two tasks of two pairs are four, and the gate is registered for sixty. */
const GATE_APPLYING_FEW = { gate: { tasks: '/nowhere/set', maxTokens: 1_000_000, repeats: 2, applyOnFewPairs: true } };
const WIDE = contextVersionOf({ mode: 'v2', summarizeChunkChars: 12_000 });

/** A runner for the gate of a part: two tasks, ready, every run answered as said; what it was asked - the home and the arms - is kept. */
function runnerOf(answer: (task: string, arm: 'evolved' | 'control') => AgenticRunOutcome) {
  const asked: Array<[string, GateArms | undefined]> = [];
  const runner: AgenticRunner = (home, _provider, arms) => {
    asked.push([home, arms]);
    return { prepare: async () => ({ problem: 'a carried task is not made ready here' }), tasks: async () => ({ ready: SET }), run: async ({ task, arm }) => answer(task.id, arm) };
  };
  return { runner, asked };
}

test('in a cycle with the gate of the part given, and asked to apply on few pairs: a kept proposal is read on real tasks and applied - the one number in the configuration, a record of before and after - and the gate was asked with both settings', { timeout: 60_000 }, async () => {
  const dir = await home(GATE_APPLYING_FEW, { mode: 'v2' });
  try {
    const before = JSON.parse(await readFile(join(dir, 'config.json'), 'utf8')) as Record<string, unknown>;
    const { reader } = standIn({ 'workshop:12000': read([5, 14, 20, 26]), 'held-out:12000': read([5, 13, 19, 25]) });
    const { runner, asked } = runnerOf(() => PASS);
    const { report, said, config, parts, applied } = await cycle(dir, reader, runner);
    const outcome = report.partOutcome!;
    assert.equal(outcome.status, 'proposed');
    assert.ok(outcome.gate && 'reading' in outcome.gate, 'the gate read it');
    assert.deepEqual([outcome.gate.reading, outcome.applied?.change.to, outcome.notApplied], ['kept', 12_000, undefined]);
    // the configuration: the one number, and every other word of it as it was
    const after = JSON.parse(config) as Record<string, unknown>;
    assert.deepEqual(after.contextManager, { mode: 'v2', summarizeChunkChars: 12_000 });
    assert.deepEqual(Object.keys(after).sort(), Object.keys(before).sort());
    assert.deepEqual([after.provider, after.evolution], [before.provider, before.evolution]);
    // the gate was asked once, with the home and the two settings
    assert.deepEqual(asked, [[dir, { context: { evolved: { mode: 'v2', summarizeChunkChars: 12_000 }, control: { mode: 'v2' } } }]]);
    // the records: what was applied, with what was in force before and is after; and the cycle's own line keeps both
    const lines = applied!.trim().split('\n').map((l) => JSON.parse(l) as Record<string, any>);
    assert.deepEqual([lines.length, lines[0]!.change, lines[0]!.before, lines[0]!.after, lines[0]!.gate.reading], [1, { key: 'summarizeChunkChars', from: 6_000, to: 12_000 }, { settings: {}, version: null }, { settings: { summarizeChunkChars: 12_000 }, version: WIDE }, 'kept']);
    const line = JSON.parse(parts!.trim()) as Record<string, any>;
    assert.deepEqual([line.status, line.gate.reading, line.gate.compactions, line.applied.before, line.applied.after, line.notApplied], ['proposed', 'kept', { evolved: 4, control: 4 }, null, WIDE, undefined]);
    // the record says how few the pairs were, that the home asked - and that two tasks in play can never make the 60
    assert.deepEqual([line.gate.inPlay, line.gate.notInPlay, line.gate.pairs], [['t1', 't2'], [], 4]);
    assert.match(String(lines[0]!.gate.reason), /; kept on 4 pairs, under the 60 the gate is registered for, as the home asked/);
    assert.ok(String(lines[0]!.gate.reason).endsWith('; with 2 task(s) in play the directory can make at most 12 pairs (6 a task at the most): never the 60 the gate is registered for, whatever the repeats - only tasks under which the part is in play, added to the directory, change that; evolution.parts.gate.applyOnFewPairs applies a proposal on the pairs there are'));
    // said: the gate's reading, the application, and the end of the step
    assert.ok(said.some((l) => l.startsWith('  the gate of the part: kept - ')), saidOf(said));
    assert.ok(said.some((l) => l.startsWith('  part-evolution applied: summarizeChunkChars 6000 -> 12000 (settings the defaults -> settings ') && l.endsWith('); hmh evolve --undo-part takes it back')), saidOf(said));
    assert.ok(said.at(-1)!.startsWith('  part-evolution proposed: ') && said.at(-1)!.endsWith(' - applied'), said.at(-1));
  } finally { await cleanup(dir); }
});

test('in a cycle: a proposal the gate reads worse, or not in play, or too dear, or not read on enough pairs, is not applied - and the configuration is as it was', { timeout: 90_000 }, async () => {
  const dir = await home(GATE, { mode: 'v2' });
  try {
    const asItWas = await readFile(join(dir, 'config.json'), 'utf8');
    const { reader } = standIn({ 'workshop:12000': read([5, 14, 20, 26]), 'held-out:12000': read([5, 13, 19, 25]) });
    const worse = await cycle(dir, reader, runnerOf((_task, arm) => (arm === 'evolved' ? { ...PASS, passed: false } : PASS)).runner);
    assert.deepEqual([worse.report.partOutcome?.gate && 'reading' in worse.report.partOutcome.gate ? worse.report.partOutcome.gate.reading : null, worse.report.partOutcome?.notApplied, worse.applied, worse.config === asItWas], ['worse', 'the gate of the part did not keep it: worse', null, true]);
    const idle = await cycle(dir, reader, runnerOf(() => ({ ...PASS, compactions: 0 })).runner);
    assert.deepEqual([idle.report.partOutcome?.notApplied, idle.applied], ['the gate of the part did not keep it: not exercised', null]);
    const dear = await cycle(dir, reader, runnerOf((_task, arm) => (arm === 'evolved' ? { ...PASS, tokens: 400 } : PASS)).runner);
    assert.deepEqual([dear.report.partOutcome?.notApplied, dear.applied, dear.config === asItWas], ['the gate of the part did not keep it: cost regression', null, true]);
    // level on both tasks - what a kept proposal looks like - on four pairs: read, and not applied, the gate being registered for sixty
    const few = await cycle(dir, reader, runnerOf(() => PASS).runner);
    const onFew = few.report.partOutcome?.gate && 'reading' in few.report.partOutcome.gate ? few.report.partOutcome.gate : null;
    assert.deepEqual([onFew?.reading, onFew?.pairs, few.report.partOutcome?.notApplied, few.applied, few.config === asItWas], ['too few pairs', 4, 'the gate of the part did not keep it: too few pairs', null, true]);
    assert.ok(few.said.some((l) => l.startsWith('  the gate of the part: too few pairs - not worse on 2 task(s) in play, but only 4 pairs over them: ')), few.said.filter((l) => l.includes('the gate of the part')).join('\n'));
    // each is on the cycle's own record
    const lines = (await readFile(join(dir, 'evolution', 'parts.jsonl'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l) as { gate: { reading: string; inPlay?: string[]; notInPlay?: string[]; pairs?: number } });
    assert.deepEqual(lines.map((l) => l.gate.reading), ['worse', 'not exercised', 'cost regression', 'too few pairs']);
    assert.deepEqual([lines[3]!.gate.inPlay, lines[3]!.gate.notInPlay, lines[3]!.gate.pairs], [['t1', 't2'], [], 4], 'the record says what was in play and how many pairs it was read on');
  } finally { await cleanup(dir); }
});

test('in a cycle with the gate given and nothing that can run a task: the proposal waits unapplied, and the step\'s one line says why', { timeout: 60_000 }, async () => {
  const dir = await home(GATE, { mode: 'v2' });
  try {
    const { reader } = standIn({ 'workshop:12000': read([5, 14, 20, 26]), 'held-out:12000': read([5, 13, 19, 25]) });
    const { report, said, config, applied } = await cycle(dir, reader, null);
    assert.deepEqual([report.partOutcome?.gate, report.partOutcome?.applied, report.partOutcome?.notApplied, applied], [{ off: PART_GATE_NO_RUNNER }, undefined, `${PART_GATE_NO_RUNNER} - the proposal waits`, null]);
    assert.equal(JSON.parse(config).contextManager.summarizeChunkChars, undefined, 'the configuration is as it was');
    // said once: the step's line ends with why it was not applied
    assert.ok(said.at(-1)!.startsWith('  part-evolution proposed: keeps more') && said.at(-1)!.endsWith(` - not applied: ${PART_GATE_NO_RUNNER} - the proposal waits`), said.at(-1));
    assert.equal(said.filter((l) => l.includes('part-evolution')).length, 1, saidOf(said));
  } finally { await cleanup(dir); }
});

test('in a cycle: a gate that throws, or a set it will not run, leaves the proposal unapplied - the gate says what it read, and the step\'s line ends with why - and the cycle goes on to its end', { timeout: 90_000 }, async () => {
  const dir = await home(GATE, { mode: 'v2' });
  try {
    const asItWas = await readFile(join(dir, 'config.json'), 'utf8');
    const { reader } = standIn({ 'workshop:12000': read([5, 14, 20, 26]), 'held-out:12000': read([5, 13, 19, 25]) });
    const broken: AgenticRunner = () => ({ prepare: async () => ({ problem: 'not here' }), tasks: async () => { throw new Error('the set could not be read'); }, run: async () => PASS });
    const threw = await cycle(dir, reader, broken);
    assert.deepEqual([threw.report.partOutcome?.status, threw.report.partOutcome?.gate, threw.report.partOutcome?.notApplied, threw.report.partOutcome?.applied, threw.applied, threw.config === asItWas], ['proposed', undefined, 'the gate of the part could not read it: Error: the set could not be read', undefined, null, true]);
    assert.equal(threw.said.filter((l) => l.includes('part-evolution')).length, 1, saidOf(threw.said));
    assert.ok(threw.said.at(-1)!.endsWith(' - not applied: the gate of the part could not read it: Error: the set could not be read'), threw.said.at(-1));
    // a set the controls refuse: the gate says why it is not run, once, and the step's line says that it was not
    const why = '1 of 2 task(s) in /nowhere/set did not clear their controls: t2: the starting workspace already passes';
    const refusing: AgenticRunner = () => ({ prepare: async () => ({ problem: 'not here' }), tasks: async () => ({ problem: why }), run: async () => PASS });
    const refused = await cycle(dir, reader, refusing);
    assert.deepEqual([refused.report.partOutcome?.gate, refused.report.partOutcome?.notApplied, refused.applied, refused.config === asItWas], [{ refused: why }, 'the gate of the part is not run', null, true]);
    const gateLines = refused.said.filter((l) => l.includes('part-evolution') || l.includes('the gate of the part'));
    assert.deepEqual([gateLines.length, gateLines[0]], [2, `  the gate of the part is not run: ${why}`]);
    assert.ok(gateLines[1]!.startsWith('  part-evolution proposed: ') && gateLines[1]!.endsWith(' - not applied: the gate of the part is not run'), gateLines[1]);
  } finally { await cleanup(dir); }
});
