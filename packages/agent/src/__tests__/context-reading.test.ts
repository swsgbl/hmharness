/**
 * The reading of context management on scripted sessions (2026-12-16, the design's
 * improvement E3). The sessions are run for real - a stand-in model on the chat
 * route, the whole runner, no real model - so what is pinned here is what the
 * reading says of the harness as it is.
 *
 * The tuning session is the published reading (website/evidence/experiments/
 * context-reading-2026-12-16): its counts of what is remembered are pinned as
 * they were published, by inequalities where a longer system prompt could move
 * the moment of a pruning. The held-out session is held out from tuning, not
 * from these tests: they say that it leaves room above and below the defaults,
 * that it tells a setting that sees more from one that keeps less. The workshop
 * is where a part's setting is tuned: room above the defaults. And the reading
 * inherits nothing: no row is given what another left, and an instruction file
 * above the reading's home changes nothing.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { askedOf, readContextManagement, readPartControl, readPartSetting, readingText, readingVerdict, sideCallKind, READING_ROWS, READING_SESSIONS, type ReadingReport, type ReadingRow, type ReadingRowSpec } from '../context-reading.ts';
import { DIGEST_ASK } from '../runner.ts';
import { handoffPrompt } from '@hmharness/kernel';
import { shortHash } from '../parts.ts';

/** the last probe of a row */
const last = (r: ReadingRow): { asked: number; right: number; missing: readonly number[] } => r.probes.at(-1)!;
const row = (report: ReadingReport, session: string, name: string): ReadingRow => {
  const found = report.sessions.find((s) => s.name === session)?.rows.find((r) => r.name === name);
  assert.ok(found, `the row ${session}/${name} was read`);
  return found;
};

const wide: ReadingRowSpec = { name: 'wide', contextManager: { mode: 'v2', summarizeChunkChars: 20_000 } };
const wider: ReadingRowSpec = { name: 'wider', contextManager: { mode: 'v2', summarizeChunkChars: 12_000 } };
const narrow: ReadingRowSpec = { name: 'narrow', contextManager: { mode: 'v2', maxHandoffChars: 500 } };
const ownDigest: ReadingRowSpec = { name: 'own-digest-prompt', contextManager: { digestPrompt: 'MY OWN DIGEST RULES' } };
const ownHandoff: ReadingRowSpec = { name: 'own-handoff-prompt', contextManager: { mode: 'v2', handoffPrompt: 'MY OWN HANDOFF RULES' } };
/** The handoff written in sections: a section of at most 2,000 chars is added while one fits beside the handoff that stands */
const sections: ReadingRowSpec = { name: 'sections', contextManager: { mode: 'v2', handoffSectionChars: 2_000 } };

/** The held-out session, read once for the tests that read it: the four rows of the catalogue and five more. */
const heldOut = await readContextManagement({ sessions: ['held-out'], rows: [...READING_ROWS, wide, narrow, ownDigest, ownHandoff, sections] });
/** The workshop, read once: the four rows of the catalogue, the wider hook and the sections. */
const workshop = await readContextManagement({ sessions: ['workshop'], rows: [...READING_ROWS, wider, sections] });

test('the tuning session is the published reading: the control right on all fifty, v2 one short at its first probe since the handoff waits for enough (2026-12-17), the prune lowest, the digest between', async () => {
  const report = await readContextManagement({ sessions: ['tuning'] });
  assert.equal(report.sessions.length, 1);
  const s = report.sessions[0]!;
  assert.equal(s.heldOut, false, 'a proposal may be tuned on it');
  assert.deepEqual([s.turns, s.facts, s.budgetChars, s.outputChars], [200, 20, 60_000, 1471]);
  assert.deepEqual([...s.probes], [50, 100, 150, 200]);
  const control = row(report, 'tuning', 'control'), prune = row(report, 'tuning', 'prune'), digest = row(report, 'tuning', 'default'), v2 = row(report, 'tuning', 'v2');
  // the instrument on itself: nothing pruned, every NOTE right
  assert.equal(control.complete, true);
  assert.deepEqual(control.probes.map((p) => [p.asked, p.right]), [[5, 5], [10, 10], [15, 15], [20, 20]]);
  assert.equal(control.sideCalls.digest + control.sideCalls.handoff, 0, 'nothing was pruned, so no summary was asked for');
  assert.ok(control.largestRequestChars > s.budgetChars * 5, 'and the control is asked on the whole session');
  // the prune alone keeps what a headstone keeps: a NOTE in the first line of an output
  assert.ok(prune.right < digest.right, `the prune reads ${prune.right}, the digest ${digest.right}`);
  // the prune keeps what a headstone keeps: the six NOTEs in the first line of an output, and nothing
  // still in the transcript at the last probe (the kernel keeps its last eight messages, and no NOTE
  // arrived in the last three turns) - six, as the published reading has it
  assert.equal(last(prune).right, 6, `the prune at the last probe: ${last(prune).right}`);
  // the rolling digest holds every NOTE up to the second probe, and loses the oldest to its 120 words after
  assert.deepEqual(digest.probes.slice(0, 2).map((p) => p.right), [5, 10]);
  assert.ok(last(digest).right < 20 && last(digest).right >= 12, `some of the twenty are lost, not most: ${last(digest).right}`);
  assert.ok(digest.right >= 36, `the digest rolls: ${digest.right} of 50 (26 before it rolled, 42 after)`);
  assert.ok(digest.sideCalls.digest > 0 && digest.sideCalls.handoff === 0, 'the digest was asked for, and no handoff');
  // the second context manager loses one fact on this session, and only for a probe: since 2026-12-17 a
  // handoff is written once 20,000 chars of evicted output wait (on a real reading that halved the writes
  // and shortened the runs); fact 2 was evicted shortly before the first probe and no handoff spoke of it
  // yet - 4 of 5 there, and every one right after. Until that day it wrote on every pass and read 50
  assert.deepEqual(v2.probes.map((p) => [p.asked, p.right]), [[5, 4], [10, 10], [15, 15], [20, 20]]);
  assert.ok(v2.sideCalls.handoff > 0 && v2.sideCalls.digest === 0);
  assert.ok(v2.largestRequestChars < digest.largestRequestChars, 'and asks on less');
  for (const r of s.rows) {
    assert.deepEqual([r.reason, r.mainRequests, r.sideCalls.other, r.complete], ['final', 205, 0, true], r.name);
    // the built-in prompt, the tool schemas and the task: about 19,000 chars today. An instruction file inherited
    // from above the reading's home would be seen here (the published reading carried one: 8,600 chars more)
    assert.ok(r.firstRequestChars < 24_000, `${r.name}: the first request is the prompt and the task (${r.firstRequestChars} chars) - nothing of a home, no inherited instructions`);
  }
  assert.equal(s.controlPerfect, true);
  assert.equal(report.valid, true);
});

test('the held-out session: another embedding, length and budget, held out; its control runs to the last probe; the three ways of the part read apart, each missing what its mechanism is not shown', async () => {
  const s = heldOut.sessions[0]!;
  assert.equal(s.heldOut, true);
  assert.deepEqual([s.turns, s.facts, s.budgetChars], [320, 30, 90_000]);
  assert.deepEqual([...s.probes], [71, 149, 233, 320]);
  assert.deepEqual(READING_SESSIONS.map((x) => [x.name, x.heldOut, x.turns, x.facts]), [['tuning', false, 200, 20], ['workshop', false, 240, 24], ['held-out', true, 320, 30]]);
  const control = row(heldOut, 'held-out', 'control'), prune = row(heldOut, 'held-out', 'prune'), digest = row(heldOut, 'held-out', 'default'), v2 = row(heldOut, 'held-out', 'v2');
  // the control's requests are the largest of any session: the kernel's token valve would stop it before its last probe
  assert.equal(control.complete, true, 'no valve in reach');
  assert.deepEqual(control.probes.map((p) => [p.asked, p.right]), [[6, 6], [13, 13], [22, 22], [30, 30]]);
  // a fact's place in its output is by its number: 1, 5, 9, ... are buried deep in a row; 3, 7, 11, ... at its tail
  const buried = (k: number): boolean => k % 4 === 1;
  const tail = (k: number): boolean => k % 4 === 3;
  // room below and above the defaults. v2 reads 52 to 54 of 71: its newest buried fact sits at an edge, and a
  // prompt a few chars longer or shorter moves it (seen while the reading was made machine-independent) - so the
  // reading is read here by its pattern, and not by that one fact. Since 2026-12-17 (a handoff written once
  // 20,000 chars wait, not on every pass) it reads 54: the newest buried fact is kept, and one more at the
  // second probe; before it read 52
  assert.deepEqual([prune.right, digest.right], [18, 35]);
  assert.ok(v2.right >= 52 && v2.right <= 54, `v2 reads ${v2.right} of 71`);
  assert.ok(prune.probes.every((p, i) => p.right <= digest.probes[i]!.right && digest.probes[i]!.right <= v2.probes[i]!.right), `at every probe prune <= digest <= v2: ${[prune, digest, v2].map((r) => r.probes.map((p) => p.right).join('/')).join(' against ')}`);
  assert.ok(last(v2).right < 30, 'and room above: v2 loses some at the last probe');
  // the handoff's hook is shown the head and the tail of a long output: the buried facts are the ones it never
  // sees - all but the newest, which the last probe may still find recent enough to be kept whole
  assert.ok(last(v2).missing.length >= 7 && last(v2).missing.every(buried), `what v2 misses at the last probe: ${last(v2).missing}`);
  // the digest is shown the first 4,000 chars of an evicted output: neither the buried nor the tail
  assert.ok(last(digest).missing.length >= 14 && last(digest).missing.every((k) => buried(k) || tail(k)), `what the digest misses: ${last(digest).missing}`);
  // the prune keeps what a headstone keeps: the seven facts in the first rows of a small output, and nothing
  // else - no fact arrived in the last turns, and everything older is a headstone
  assert.equal(last(prune).right, 7, `the prune at the last probe: ${last(prune).right}`);
  // the cost: the prune's transcript grows with the session, past its budget; the fresh windows keep v2 near it
  assert.ok(digest.largestRequestChars > s.budgetChars * 1.5, `the legacy path's largest request is ${digest.largestRequestChars} at a budget of ${s.budgetChars}`);
  assert.ok(v2.largestRequestChars < digest.largestRequestChars / 1.5);
  for (const r of s.rows) {
    assert.deepEqual([r.reason, r.sideCalls.other, r.complete], ['final', 0, true], r.name);
  }
  assert.equal(s.controlPerfect, true);
  assert.equal(heldOut.valid, true);
});

test('the workshop: a second session to tune on, not held out, with room above the defaults - the second context manager loses some of its facts where it loses none on the tuning session, and a wider hook keeps them all', () => {
  const s = workshop.sessions[0]!;
  assert.deepEqual([s.heldOut, s.turns, s.facts, s.budgetChars], [false, 240, 24, 75_000]);
  assert.deepEqual([...s.probes], [61, 127, 191, 240]);
  const control = row(workshop, 'workshop', 'control'), prune = row(workshop, 'workshop', 'prune'), digest = row(workshop, 'workshop', 'default'), v2 = row(workshop, 'workshop', 'v2'), wider = row(workshop, 'workshop', 'wider');
  // the instrument on itself
  assert.equal(control.complete, true);
  assert.deepEqual(control.probes.map((p) => [p.asked, p.right]), [[5, 5], [12, 12], [18, 18], [24, 24]]);
  assert.equal(s.controlPerfect, true);
  // the three ways read apart, as on the other sessions
  assert.ok(last(prune).right < last(digest).right && last(digest).right < last(v2).right,
    `at the last probe: prune ${last(prune).right}, digest ${last(digest).right}, v2 ${last(v2).right} of ${last(v2).asked}`);
  // the room above the default that the tuning session has none of: v2 loses some - a buried fact and never
  // another - and a neighbour keeps all (44 of 59, probes 4/5 9/12 13/18 18/24, on 2026-12-16)
  assert.deepEqual([prune.right, digest.right], [15, 30]);
  assert.ok(v2.right >= 40 && v2.right < 59, `v2 reads ${v2.right} of 59`);
  assert.ok(last(v2).missing.length >= 4 && last(v2).missing.every((k) => k % 4 === 1), `what v2 misses at the last probe: ${last(v2).missing}`);
  assert.deepEqual([wider.right, wider.asked, last(wider).missing], [59, 59, []]);
  assert.ok(wider.sideRequestChars > v2.sideRequestChars, `and the wider hook is asked on more: ${wider.sideRequestChars} against ${v2.sideRequestChars}`);
  for (const r of s.rows) {
    assert.deepEqual([r.reason, r.sideCalls.other, r.complete], ['final', 0, true], r.name);
  }
  assert.equal(workshop.valid, true);
});

test('a handoff written in sections keeps what the merged one keeps on the scripted sessions, probe by probe; and every ask is still a handoff to the instrument', async () => {
  // until 2026-12-17 the sections kept one fact more on the session held out (53 against 52): with a handoff
  // written once enough waits, the merged one keeps that fact too, and the two read alike
  const v2 = row(heldOut, 'held-out', 'v2'), cut = row(heldOut, 'held-out', 'sections');
  assert.deepEqual([cut.complete, cut.sideCalls.other, cut.sideCalls.handoff > 0, cut.right, cut.asked, cut.probes.map((p) => `${p.right}/${p.asked}`)], [true, 0, true, 54, 71, ['4/6', '10/13', '17/22', '23/30']]);
  assert.equal(v2.right, 54, 'the same as the handoff merged');
  assert.deepEqual(v2.probes.map((p) => `${p.right}/${p.asked}`), ['4/6', '10/13', '17/22', '23/30']);
  const shop = row(workshop, 'workshop', 'sections');
  assert.deepEqual([shop.right, shop.asked, shop.probes.map((p) => `${p.right}/${p.asked}`), shop.sideCalls.other], [44, 59, ['4/5', '9/12', '13/18', '18/24'], 0], 'the same as the merged one, probe by probe');
  const tuning = await readContextManagement({ sessions: ['tuning'], rows: [READING_ROWS[0]!, READING_ROWS[3]!, sections] });
  assert.deepEqual([row(tuning, 'tuning', 'control').right, row(tuning, 'tuning', 'v2').right, row(tuning, 'tuning', 'sections').right, row(tuning, 'tuning', 'sections').sideCalls.other], [50, 49, 49, 0]);
  // what a section is asked: about what was removed now only - the handoff as it stands above it is not asked again
  const stands = handoffPrompt({ previous: 'EARLIER', evicted: [], mode: 'append', maxChars: 100 }).user.split('\n', 1)[0];
  const ask = 'REMOVED FROM THE CONVERSATION, oldest first (#N is the number the agent can fetch back):\n--- #3\nNOTE 3';
  assert.equal(askedOf(`${stands}\nNOTE 2\n\n${ask}`), ask, 'a section is asked about what was removed now, not about the handoff as it stands');
  assert.equal(askedOf(`PREVIOUS HANDOFF:\nNOTE 2\n\n${ask}`), `PREVIOUS HANDOFF:\nNOTE 2\n\n${ask}`, 'a handoff written again whole is asked about all of it');
  assert.equal(askedOf(`some other ask\nNOTE 9`), `some other ask\nNOTE 9`);
  // what a roll is asked about: the sections since the base - they are written again - and what was removed now; the base is context, as the handoff as it stands is for a section
  const rolled = handoffPrompt({ previous: 'SINCE 2', base: 'BASE NOTE 2', evicted: [{ id: 3, content: 'NOTE 3' }], mode: 'roll', maxChars: 100 }).user;
  assert.deepEqual([sideCallKind(rolled), askedOf(rolled)], ['handoff', rolled.slice(rolled.indexOf('SECTIONS ADDED SINCE THE BASE'))]);
  assert.ok(askedOf(rolled).includes('SINCE 2') && askedOf(rolled).includes('NOTE 3') && !askedOf(rolled).includes('BASE NOTE 2'), 'the section since the base and the output removed now are asked about, the base is not');
});

test('a part is read one setting at a time: the reading of a setting on a session is the row the catalogue read, to a char, and a control reads in full', async () => {
  const v2 = row(workshop, 'workshop', 'v2');
  const setting = await readPartSetting({ mode: 'v2' }, 'workshop');
  assert.equal(setting.name, 'setting');
  const { name: _name, ...read } = setting;
  const { name: _catalogueName, ...catalogue } = v2;
  assert.deepEqual(read, catalogue, 'the same session, the same setting: the same reading, char counts and all');
  // a setting with a number of its own reads as the catalogue read it under that number
  const moved = await readPartSetting({ mode: 'v2', summarizeChunkChars: 12_000 }, 'workshop');
  assert.deepEqual([moved.right, moved.asked, moved.complete, moved.largestRequestChars], [59, 59, true, row(workshop, 'workshop', 'wider').largestRequestChars]);
  // on a session not held out or on one held out, the control is the instrument on itself
  const control = await readPartControl('workshop');
  assert.deepEqual([control.name, control.control, control.right, control.asked, control.complete], ['control', true, 59, 59, true]);
  const held = await readPartControl('held-out');
  assert.deepEqual([held.right, held.asked, held.complete], [71, 71, true]);
});

test('no row is given what another left: a row read after four others is the row read alone in a home, to a char', async () => {
  // a run leaves an insight in its home, and a run there afterwards is given it; the reading's rows have a home each
  const alone = await readContextManagement({ sessions: ['workshop'], rows: [READING_ROWS[3]!] });
  assert.equal(alone.valid, false, 'no control beside it: not a reading that stands - but the row is the row');
  assert.deepEqual(row(alone, 'workshop', 'v2'), row(workshop, 'workshop', 'v2'));
});

test('the same on every machine: the prompt names two paths - the run\'s home and the machine\'s - and a reading has both at a length of its own; the machine is told its own again, as is the process', async () => {
  // the home-directory variable the platform's os.homedir() reads first
  const name = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
  const machineHome = process.platform === 'win32' ? 'C:\\Users\\somebody-with-a-much-longer-name' : '/home/somebody-with-a-much-longer-name';
  const prev = process.env[name];
  const prevHome = process.env.HMH_HOME;
  const root = await mkdtemp(join(tmpdir(), 'hmh-reading-paths-'));
  try {
    process.env[name] = machineHome;
    const under = async (dir: string): Promise<ReadingRow> => row(await readContextManagement({ sessions: ['workshop'], rows: [READING_ROWS[3]!], scratchDir: dir }), 'workshop', 'v2');
    // on a machine whose home directory has another length than the one the catalogue was read on: the same reading
    assert.deepEqual(await under(tmpdir()), row(workshop, 'workshop', 'v2'), 'to a char');
    // and under two parents of one depth and other lengths: the home made under the longer is shorter by as many chars
    await mkdir(join(root, 'x'), { recursive: true });
    await mkdir(join(root, 'a-much-longer-name-for-a-directory'), { recursive: true });
    const short = await under(join(root, 'x'));
    assert.deepEqual(await under(join(root, 'a-much-longer-name-for-a-directory')), short, 'to a char');
    assert.equal(process.env[name], machineHome, 'and the machine is told its own home again');
    assert.equal(process.env.HMH_HOME, prevHome, 'as the process is told its home again');
  } finally {
    if (prev === undefined) delete process.env[name]; else process.env[name] = prev;
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('the reading tells a setting that sees more from one that keeps less, and a prompt of the configuration\'s own does not blind it', () => {
  const v2 = row(heldOut, 'held-out', 'v2'), digest = row(heldOut, 'held-out', 'default');
  // more of a long output shown to the hook: the buried facts come back - at the price of a longer request to the hook
  const wide = row(heldOut, 'held-out', 'wide');
  assert.deepEqual([wide.right, wide.asked, last(wide).missing], [71, 71, []]);
  assert.ok(wide.sideRequestChars > v2.sideRequestChars, `the hook is shown more: ${wide.sideRequestChars} against ${v2.sideRequestChars} chars`);
  // a handoff cut at 500 chars keeps less than half of what the default handoff keeps
  const narrow = row(heldOut, 'held-out', 'narrow');
  assert.ok(narrow.right < v2.right / 2, `a 500-char handoff reads ${narrow.right}, the default ${v2.right}`);
  assert.ok(last(narrow).right < 10);
  // a digest request is known by the code's words, whatever prompt carries it; the summariser never reads the prompt
  const ownDigest = row(heldOut, 'held-out', 'own-digest-prompt');
  assert.ok(ownDigest.sideCalls.digest > 0, 'the digest was asked');
  assert.equal(ownDigest.sideCalls.other, 0);
  assert.ok(Math.abs(ownDigest.right - digest.right) <= 4, `the reading is the reading: ${ownDigest.right} against ${digest.right}`);
  assert.equal(ownDigest.parts.summary, `rolling-digest (config: digest prompt ${shortHash('MY OWN DIGEST RULES')})`);
  const ownHandoff = row(heldOut, 'held-out', 'own-handoff-prompt');
  assert.ok(ownHandoff.sideCalls.handoff > 0, 'the handoff was asked');
  assert.equal(ownHandoff.sideCalls.other, 0);
  assert.ok(Math.abs(ownHandoff.right - v2.right) <= 4, `the reading is the reading: ${ownHandoff.right} against ${v2.right}`);
  assert.equal(ownHandoff.parts.summary, `handoff (config: handoff prompt ${shortHash('MY OWN HANDOFF RULES')})`);
  // the row says which harness ran: the second manager when the configuration names it
  assert.deepEqual(digest.parts.context, 'prune');
  assert.deepEqual(v2.parts.context, 'v2 (config)');
  assert.equal(heldOut.misread, 0);
});

test('the reading inherits nothing: an instruction file above its home changes not a char of the first request', async () => {
  const one = [READING_ROWS[2]!];
  // the prompt names the run's own paths, so two homes are compared at one depth under one root:
  // an instruction file sits above the one and above the other there is none
  const root = await mkdtemp(join(tmpdir(), 'hmh-reading-inherit-'));
  try {
    await mkdir(join(root, 'has', 'deep'), { recursive: true });
    await mkdir(join(root, 'non', 'deep'), { recursive: true });
    const plain = await readContextManagement({ sessions: ['tuning'], rows: one, scratchDir: join(root, 'non', 'deep') });
    await writeFile(join(root, 'has', 'AGENTS.md'), `RULES OF THIS MACHINE\n${'follow these words in everything. '.repeat(200)}`);
    const below = await readContextManagement({ sessions: ['tuning'], rows: one, scratchDir: join(root, 'has', 'deep') });
    const [a, b] = [row(below, 'tuning', 'default'), row(plain, 'tuning', 'default')];
    assert.equal(a.firstRequestChars, b.firstRequestChars, 'the first request under an instruction file is the first request without one');
    assert.deepEqual(a.probes, b.probes);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('a session that is no session is refused before anything runs; a reading with no control does not stand', async () => {
  await assert.rejects(readContextManagement({ sessions: ['acceptance' as never] }), /no session named "acceptance"/);
  const noControl = await readContextManagement({ sessions: ['tuning'], rows: [READING_ROWS[2]!] });
  assert.equal(noControl.sessions[0]!.controlPerfect, false);
  assert.equal(noControl.valid, false, 'no control, no reading');
});

const fakeRow = (name: string, over: Partial<ReadingRow> = {}): ReadingRow => ({
  name, summariser: 'ideal', control: false, complete: true, parts: {}, right: 1, asked: 2,
  probes: [{ turn: 50, asked: 2, right: 1, missing: [2] }], turns: 205, reason: 'final',
  mainRequests: 205, mainRequestChars: 1, largestRequestChars: 2, firstRequestChars: 1,
  sideCalls: { digest: 0, handoff: 0, other: 0 }, sideRequestChars: 0, ...over,
});
const fakeSession = (rows: ReadingRow[], controlPerfect = true): ReadingReport['sessions'][number] => ({ ...READING_SESSIONS[0]!, rows, controlPerfect });
const fakeReport = (sessions: ReadingReport['sessions'], over: Partial<ReadingReport> = {}): ReadingReport => ({ what: 'a report made by hand', sessions, misread: 0, notExercised: [], valid: true, ...over });

test('the text says what the instrument says of itself: a reading that stands, a control that did not read in full, a call it could not name, a row never reached, a run a valve stopped', () => {
  const good = readingText(fakeReport([fakeSession([fakeRow('control', { control: true })])]));
  assert.match(good, /骨架读数 · context\.management/);
  assert.match(good, /会话 tuning:200 轮、20 条要记住的事实、预算 60,000 字 —— 调参可以用它/);
  assert.match(good, /读数成立/);
  assert.doesNotMatch(good, /读数不成立/);
  const held = readingText(fakeReport([{ ...READING_SESSIONS.find((x) => x.heldOut)!, rows: [], controlPerfect: true }]));
  assert.match(held, /会话 held-out:320 轮、30 条要记住的事实、预算 90,000 字 —— 留出:只用来验收,调参只用 tuning 和 workshop/);
  const broken = readingText(fakeReport([fakeSession([fakeRow('control', { control: true, complete: false, probes: [] })], false)], { valid: false }));
  assert.match(broken, /对照没有读满 —— 仪器自己坏了,这一段不算读数/);
  assert.match(broken, /读数不成立/);
  const misread = readingText(fakeReport([fakeSession([fakeRow('v2', { sideCalls: { digest: 0, handoff: 0, other: 2 } })])], { misread: 2, valid: false }));
  assert.match(misread, /有 2 次旁路调用既不是交接也不是摘要/);
  const unreached = readingText(fakeReport([fakeSession([fakeRow('v2')])], { notExercised: ['tuning/v2'], valid: false }));
  assert.match(unreached, /tuning\/v2:预算一次都没够着/);
  const stopped = readingText(fakeReport([fakeSession([fakeRow('default', { complete: false, reason: 'token-valve' }), fakeRow('prune', { summariser: 'nothing' })])]));
  assert.match(stopped, /运行停在 token-valve,没到最后一个探针/);
  assert.match(stopped, /摘要器答空,只剩裁剪/);
  const english = readingText(fakeReport([fakeSession([fakeRow('control', { control: true, right: 50, asked: 50 })])]), 'en');
  assert.match(english, /skeleton reading · context\.management/);
  assert.match(english, /right 50 of 50 asked/);
  assert.match(english, /the reading stands/);
});

test('a side call is known by the code\'s words in its user text and by nothing else: the handoff, the digest, and anything else is a call the instrument cannot name', () => {
  const handoff = handoffPrompt({ previous: 'the handoff before', evicted: [{ id: 3, content: 'row 1: id=1' }] }).user;
  assert.equal(sideCallKind(handoff), 'handoff');
  assert.equal(sideCallKind(`whatever a configuration made of the prompt\n\n${DIGEST_ASK}:\nrow 1: id=1`), 'digest');
  // a summary the instrument knows nothing of: said so, not guessed at
  assert.equal(sideCallKind('You distill agent failure lessons. Given a task and its tool errors, output ONE actionable note.'), 'other');
  assert.equal(sideCallKind(''), 'other');
});

test('the verdict of a reading: every unnamed side call is counted and voids it; a row its session never reached is named and voids it; a control that is not perfect voids it', () => {
  const named = (digest: number, handoff: number, other = 0) => ({ digest, handoff, other });
  const perfect = readingVerdict([fakeSession([fakeRow('control', { control: true }), fakeRow('v2', { contextManager: { mode: 'v2' }, sideCalls: named(0, 3) })])]);
  assert.deepEqual(perfect, { misread: 0, notExercised: [], valid: true });
  const unnamedCalls = readingVerdict([fakeSession([fakeRow('default', { sideCalls: named(5, 0, 2) })])]);
  assert.deepEqual(unnamedCalls, { misread: 2, notExercised: [], valid: false });
  // the second version asked for no handoff, the default path for no digest: their session never reached them
  const neverReached = readingVerdict([fakeSession([fakeRow('v2', { contextManager: { mode: 'v2' }, sideCalls: named(0, 0) }), fakeRow('default', { sideCalls: named(0, 0) })])]);
  assert.deepEqual(neverReached.notExercised, ['tuning/v2', 'tuning/default']);
  assert.equal(neverReached.valid, false);
  // the control and the prune are never asked, so they cannot be unreached
  assert.equal(readingVerdict([fakeSession([fakeRow('control', { control: true }), fakeRow('prune', { summariser: 'nothing' })])]).valid, true);
  assert.equal(readingVerdict([fakeSession([fakeRow('control', { control: true })], false)]).valid, false);
});
