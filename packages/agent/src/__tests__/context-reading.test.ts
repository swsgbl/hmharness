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
 * that it tells a setting that sees more from one that keeps less, and that an
 * instruction file above the reading's home changes nothing.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readContextManagement, readingText, readingVerdict, sideCallKind, READING_ROWS, READING_SESSIONS, type ReadingReport, type ReadingRow, type ReadingRowSpec } from '../context-reading.ts';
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
const narrow: ReadingRowSpec = { name: 'narrow', contextManager: { mode: 'v2', maxHandoffChars: 500 } };
const ownDigest: ReadingRowSpec = { name: 'own-digest-prompt', contextManager: { digestPrompt: 'MY OWN DIGEST RULES' } };
const ownHandoff: ReadingRowSpec = { name: 'own-handoff-prompt', contextManager: { mode: 'v2', handoffPrompt: 'MY OWN HANDOFF RULES' } };

/** The held-out session, read once for the tests that read it: the four rows of the catalogue and four more. */
const heldOut = await readContextManagement({ sessions: ['held-out'], rows: [...READING_ROWS, wide, narrow, ownDigest, ownHandoff] });

test('the tuning session is the published reading: the control and v2 right on all fifty, the prune lowest, the digest between', async () => {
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
  // the second context manager loses nothing on this session - which is why another session was written
  assert.equal(v2.right, 50);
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
  assert.deepEqual(READING_SESSIONS.map((x) => [x.name, x.heldOut, x.turns, x.facts]), [['tuning', false, 200, 20], ['held-out', true, 320, 30]]);
  const control = row(heldOut, 'held-out', 'control'), prune = row(heldOut, 'held-out', 'prune'), digest = row(heldOut, 'held-out', 'default'), v2 = row(heldOut, 'held-out', 'v2');
  // the control's requests are the largest of any session: the kernel's token valve would stop it before its last probe
  assert.equal(control.complete, true, 'no valve in reach');
  assert.deepEqual(control.probes.map((p) => [p.asked, p.right]), [[6, 6], [13, 13], [22, 22], [30, 30]]);
  // room below and above the defaults
  assert.ok(last(prune).right < last(digest).right && last(digest).right < last(v2).right && last(v2).right < 30,
    `at the last probe: prune ${last(prune).right}, digest ${last(digest).right}, v2 ${last(v2).right} of ${last(v2).asked}`);
  // the handoff's hook is shown the head and the tail of a long output: the buried facts are the ones it never sees
  assert.deepEqual(last(v2).missing, [1, 5, 9, 13, 17, 21, 25, 29]);
  // the digest is shown the first 4,000 chars of an evicted output: neither the buried nor the tail
  assert.deepEqual(last(digest).missing, [1, 3, 5, 7, 9, 11, 13, 15, 17, 19, 21, 23, 25, 27, 29]);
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
  const held = readingText(fakeReport([{ ...READING_SESSIONS[1]!, rows: [], controlPerfect: true }]));
  assert.match(held, /会话 held-out:320 轮、30 条要记住的事实、预算 90,000 字 —— 留出:只用来验收,调参只用 tuning/);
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
