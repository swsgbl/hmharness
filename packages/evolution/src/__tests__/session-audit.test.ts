/**
 * Session audit (2026-12-13, stage 2 of the self-evolution plan): the
 * transcript detectors on synthetic transcripts whose features are known by
 * construction - the known-answer checks the audit of 2026-12-13 was
 * validated with, now run with the product's tests - plus the detectors that
 * are new in the product. Nothing here reads a real home: the audit runs on
 * transcripts this file writes into a temporary directory, and every sample
 * that must be redacted is built at run time from pieces that are not
 * credentials.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import {
  analyseTrajectory, auditSessions, bareUnixWords, cutAtWord, failureModes, formatSessionAudit, listTranscriptFiles,
  quant, readTranscriptRecords, sessionKind, shapeMasker, sinceBoundary,
  type TranscriptRecord,
} from '../session-audit.ts';

const t = (s: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, s)).toISOString();
const call = (name: string, args: unknown) => ({ id: 'x', type: 'function', function: { name, arguments: JSON.stringify(args) } });
const start = { t: 'session/start', time: t(0), model: 'synthetic' };
const DECLINED = 'User declined this action. Ask how to proceed or find a non-destructive alternative.';
const TIMEOUT = 'Nobody approved this action within the time limit, so it was not run. This is not a refusal: no one may be attending this session. Read-only tools need no approval. For anything else, state what needs approving and stop, instead of asking again.';
const refused = (word: string) => `Refused before running: '${word}' does not exist in cmd.exe (the host shell). Use: dir /b . Do NOT retry the same pipeline.`;
const same = (a: unknown, b: unknown): boolean => { try { assert.deepStrictEqual(a, b); return true; } catch { return false; } };
const diffs = (list: Array<[string, unknown, unknown]>): string[] =>
  list.filter(([, got, want]) => !same(got, want)).map(([n, got, want]) => `${n}: got ${JSON.stringify(got)} want ${JSON.stringify(want)}`);

const A: TranscriptRecord[] = [
  start,
  { t: 'user', time: t(1), text: 'fix the tests' },
  { t: 'assistant', time: t(2), tool_calls: [call('run_command', { command: 'npm test' }), call('run_command', { command: 'npm test' }), call('run_command', { command: 'npm test' }), call('read_file', { path: 'src/a.ts' }), call('read_file', { path: 'src/a.ts' }), call('read_file', { path: 'src/a.ts' }), call('read_file', { path: 'src/a.ts' }), call('write_file', { path: 'src/b.ts', content: 'x' })] },
  { t: 'tool', time: t(30), name: 'run_command', output: 'Error: 1 test failed at C:\\work\\src\\a.ts:12', isError: true },
  { t: 'tool', time: t(31), name: 'run_command', output: '[you already ran run_command with these exact arguments at turn 3; re-running identical calls wastes time — here is what it returned]\nok' },
  { t: 'tool', time: t(200), name: 'run_command', output: 'z'.repeat(30) + '...[truncated]' },
  { t: 'tool', time: t(201), name: 'read_file', output: '[action gate] not now', isError: true },
  { t: 'tool', time: t(202), name: 'read_file', output: 'content \uFFFD' },
  { t: 'tool', time: t(203), name: 'read_file', output: 'content' },
  { t: 'tool', time: t(204), name: 'read_file', output: 'content' },
  { t: 'tool', time: t(205), name: 'write_file', output: 'written' },
  { t: 'final', time: t(210), text: '已修完并验证通过', turns: 2, toolUses: 8 },
];
const B: TranscriptRecord[] = [
  start,
  { t: 'user', time: t(1), text: 'go' },
  { t: 'user', time: t(1), text: '[intent only] note' },
  { t: 'approval', time: t(2), tool: 'run_command', granted: false },
  { t: 'assistant', time: t(2), tool_calls: [call('write_file', { path: 'c.ts', content: 'y' }), call('run_command', { command: 'rm -rf x' })] },
  { t: 'tool', time: t(3), name: 'write_file', output: 'written' },
  { t: 'tool', time: t(3), name: 'run_command', output: DECLINED, isError: true },
  { t: 'assistant', time: t(4), tool_calls: [call('run_command', { command: 'npm test' })] },
  { t: 'tool', time: t(9), name: 'run_command', output: 'all tests passed' },
  { t: 'final', time: t(10), text: 'Agent appears stuck: 15 consecutive turns with no successful tool calls. The session is preserved.' },
];
// a check that ran BEFORE the last edit must not count as verification of it
const C: TranscriptRecord[] = [
  start,
  { t: 'user', time: t(1), text: 'c' },
  { t: 'assistant', time: t(2), tool_calls: [call('run_command', { command: 'npm test' })] },
  { t: 'tool', time: t(3), name: 'run_command', output: 'all tests passed' },
  { t: 'assistant', time: t(4), tool_calls: [call('write_file', { path: 'd.ts', content: 'z' })] },
  { t: 'tool', time: t(5), name: 'write_file', output: 'written' },
  { t: 'final', time: t(6), text: 'done' },
];
// a real verification tool AFTER the edit is the positive case
const D: TranscriptRecord[] = [
  start,
  { t: 'user', time: t(1), text: 'd' },
  { t: 'assistant', time: t(2), tool_calls: [call('run_tests', {})] },
  { t: 'tool', time: t(3), name: 'run_tests', output: 'ok' },
  { t: 'assistant', time: t(4), tool_calls: [call('edit_file', { path: 'e.ts', old: 'a', new: 'b' })] },
  { t: 'tool', time: t(5), name: 'edit_file', output: 'edited' },
  { t: 'assistant', time: t(6), tool_calls: [call('run_tests', {})] },
  { t: 'tool', time: t(7), name: 'run_tests', output: '3 passed' },
  { t: 'final', time: t(8), text: 'done' },
];
// a check between two edits verifies the first edit, not the second
const E: TranscriptRecord[] = [
  start,
  { t: 'user', time: t(1), text: 'e' },
  { t: 'assistant', time: t(2), tool_calls: [call('write_file', { path: 'f.ts', content: '1' })] },
  { t: 'tool', time: t(3), name: 'write_file', output: 'written' },
  { t: 'assistant', time: t(4), tool_calls: [call('run_command', { command: 'npm test' })] },
  { t: 'tool', time: t(5), name: 'run_command', output: 'all tests passed' },
  { t: 'assistant', time: t(6), tool_calls: [call('write_file', { path: 'g.ts', content: '2' })] },
  { t: 'tool', time: t(7), name: 'write_file', output: 'written' },
  { t: 'final', time: t(8), text: 'done, all tests passed' },
];
// two host commands refused over a QUOTED word (never a host pipeline) and one over a bare one:
// two of one kind and one of the other, so a detector that confuses them cannot land on the right counts
const F: TranscriptRecord[] = [
  start,
  { t: 'user', time: t(1), text: 'f' },
  { t: 'assistant', time: t(2), tool_calls: [call('run_command', { command: 'hdc shell "ls /data | grep node | head -5"' })] },
  { t: 'tool', time: t(3), name: 'run_command', output: refused('ls') },
  { t: 'assistant', time: t(4), tool_calls: [call('run_command', { command: 'git log --oneline | head -5' })] },
  { t: 'tool', time: t(5), name: 'run_command', output: refused('head') },
  { t: 'assistant', time: t(6), tool_calls: [call('run_command', { command: 'docker exec c sh -c "ls /app 2>/dev/null | head -30"' })] },
  { t: 'tool', time: t(7), name: 'run_command', output: refused('ls') },
  { t: 'assistant', time: t(8), tool_calls: [call('run_command', { command: 'dir' })] },
  { t: 'tool', time: t(9), name: 'run_command', output: 'a.ts' },
  { t: 'final', time: t(10), text: 'done' },
];
// approvals: a refusal that comes after five minutes is the old limit in disguise;
// the same batch's later call is measured from the previous result, not from the batch's start
const G: TranscriptRecord[] = [
  start,
  { t: 'user', time: t(1), text: 'g' },
  { t: 'assistant', time: t(2), tool_calls: [call('run_command', { command: 'node a.js' }), call('run_command', { command: 'node b.js' }), call('run_command', { command: 'node c.js' })] },
  { t: 'tool', time: t(12), name: 'run_command', output: 'a ok' },
  { t: 'tool', time: t(312), name: 'run_command', output: DECLINED, isError: true },
  { t: 'tool', time: t(317), name: 'run_command', output: DECLINED, isError: true },
  { t: 'approval', time: t(317), tool: 'run_command', granted: false },
  { t: 'assistant', time: t(320), tool_calls: [call('run_command', { command: 'node d.js' })] },
  { t: 'tool', time: t(351), name: 'run_command', output: TIMEOUT },
  { t: 'assistant', time: t(400), tool_calls: [call('run_command', { command: 'node e.js' })] },
  { t: 'tool', time: t(700), name: 'run_command', output: TIMEOUT },
  { t: 'final', time: t(710), text: 'done' },
];
// edits that failed: the text was not there, or the file was not
const H: TranscriptRecord[] = [
  start,
  { t: 'user', time: t(1), text: 'h' },
  { t: 'assistant', time: t(2), tool_calls: [call('edit_file', { path: 'src/a.ts', old_string: 'x', new_string: 'y' })] },
  { t: 'tool', time: t(3), name: 'edit_file', output: 'old_string not found in C:\\work\\src\\a.ts - read the file first to find the exact text', isError: true },
  { t: 'assistant', time: t(4), tool_calls: [call('edit_file', { path: 'src/b.ts', old_string: 'x', new_string: 'y' })] },
  { t: 'tool', time: t(5), name: 'edit_file', output: 'old_string is not unique in C:\\work\\src\\b.ts (found at offset 3 and 9) - make it more specific by including surrounding context', isError: true },
  { t: 'assistant', time: t(6), tool_calls: [call('edit_file', { path: 'src/c.ts', old_string: 'x', new_string: 'y' })] },
  { t: 'tool', time: t(7), name: 'edit_file', output: "Error: ENOENT: no such file or directory, open 'C:\\work\\src\\c.ts'", isError: true },
  { t: 'assistant', time: t(8), tool_calls: [call('write_file', { path: 'src/d.ts', content: 'z' })] },
  { t: 'tool', time: t(9), name: 'write_file', output: 'written' },
  { t: 'final', time: t(10), text: 'done' },
];
// an edit that failed after a check does not undo the check: no file changed
const I: TranscriptRecord[] = [
  start,
  { t: 'user', time: t(1), text: 'i' },
  { t: 'assistant', time: t(2), tool_calls: [call('edit_file', { path: 'i.ts', old_string: 'a', new_string: 'b' })] },
  { t: 'tool', time: t(3), name: 'edit_file', output: 'edited i.ts: replaced 1 chars with 1 chars at offset 4' },
  { t: 'assistant', time: t(4), tool_calls: [call('run_command', { command: 'npm test' })] },
  { t: 'tool', time: t(5), name: 'run_command', output: 'all tests passed' },
  { t: 'assistant', time: t(6), tool_calls: [call('edit_file', { path: 'j.ts', old_string: 'q', new_string: 'r' })] },
  { t: 'tool', time: t(7), name: 'edit_file', output: 'old_string not found in j.ts - read the file first to find the exact text', isError: true },
  { t: 'final', time: t(8), text: 'done' },
];

test('session audit: A - repeats, re-reads, a repeat notice, a gate refusal, a cut output, a garbled output, an error shape', () => {
  const a = analyseTrajectory(A);
  assert.deepEqual(diffs([
    ['A calls', a.calls, 8], ['A repeats', a.repeats, 5], ['A maxRepeat', a.maxRepeat, 4], ['A dedup hit', a.dedup, 1], ['A gate refusal', a.gate, 1], ['A truncated', a.truncated, 1], ['A garbled output', a.mojibake, 1],
    ['A errors run_command', a.errByTool.run_command, 1], ['A errors read_file', a.errByTool.read_file, 1], ['A edits', a.edits, 1], ['A maxReread', a.maxReread, 4], ['A end', a.end, 'done'],
    ['A final claims verification', a.finalClaims, true], ['A command after last edit', a.cmdAfterLastEdit, false], ['A test-like after last edit', a.testLikeAfterLastEdit, false],
    ['A error template hides the path', /^run_command: Error: N test failed at <path>$/.test(a.errors[0]), true],
    ['A slow batch kept', a.slow.length, 1], ['A user messages', a.users, 1], ['A first user', a.firstUser, 'fix the tests'],
    ['A by tool', a.byTool, { run_command: 3, read_file: 4, write_file: 1 }],
    ['A failure modes', failureModes(a), { 'garbled-output': 1, 'unverified-edit': 1, 'claimed-verified': 1, 'reread-loop': 1 }],
  ]), []);
});

test('session audit: B - a declined action, an approval record, a weak-model note, a stuck ending', () => {
  const b = analyseTrajectory(B);
  assert.deepEqual(diffs([
    ['B end', b.end, 'idle'], ['B test-like after last edit', b.testLikeAfterLastEdit, true], ['B command after last edit', b.cmdAfterLastEdit, true], ['B verify-tool after last edit', b.verifyAfterLastEdit, false],
    ['B approvals', b.approvals, 1], ['B approval declined', b.approvalsDeclined, 1], ['B declined tool result', b.declined, 1], ['B final not counted as a claim', b.finalClaims, false],
    ['B weak-model note', b.guardNotes, 1], ['B no slow batch', b.slow.length, 0], ['B calls', b.calls, 3], ['B user messages', b.users, 2],
    ['B the declined action waited nothing', b.approvalWaits, [{ ms: 0, kind: 'declined' }]],
    ['B failure modes', failureModes(b), {}],
  ]), []);
});

test('session audit: C, D, E - what counts as a check of the last edit', () => {
  const c = analyseTrajectory(C), d = analyseTrajectory(D), e = analyseTrajectory(E);
  assert.deepEqual(diffs([
    ['C edits', c.edits, 1], ['C command after last edit', c.cmdAfterLastEdit, false], ['C test-like after last edit', c.testLikeAfterLastEdit, false],
    ['C failure modes', failureModes(c), { 'unverified-edit': 1 }],
    ['D verify tool after last edit', d.verifyAfterLastEdit, true], ['D test-like after last edit', d.testLikeAfterLastEdit, true], ['D edits', d.edits, 1],
    ['D failure modes', failureModes(d), {}],
    ['E edits', e.edits, 2], ['E verify tool after last edit', e.verifyAfterLastEdit, false], ['E test-like after last edit', e.testLikeAfterLastEdit, false], ['E command after last edit', e.cmdAfterLastEdit, false], ['E final claims verification', e.finalClaims, true],
    ['E failure modes', failureModes(e), { 'unverified-edit': 1, 'claimed-verified': 1 }],
  ]), []);
});

test('session audit: F - a host command refused before running, and when it never was a host pipeline', () => {
  const f = analyseTrajectory(F);
  assert.deepEqual(diffs([
    ['F refused', f.unixRefused, 3], ['F of those quoted', f.unixMisrefused, 2],
    ['F failure modes', failureModes(f), { 'unix-command-refused': 3, 'unix-command-misrefused': 2 }],
    ['F refusals are not errors', f.errors.length, 0],
  ]), []);
});

test('session audit: G - how long each unapproved action waited, and which wording its result carried', () => {
  const g = analyseTrajectory(G);
  assert.deepEqual(diffs([
    ['G waits', g.approvalWaits, [
      { ms: 300_000, kind: 'declined' }, { ms: 5_000, kind: 'declined' }, { ms: 31_000, kind: 'timeout' }, { ms: 300_000, kind: 'timeout' },
    ]],
    ['G a timeout is not a refusal', g.declined, 2],
    ['G failure modes', failureModes(g), { 'approval-timeout': 2, 'approval-declined-late': 1 }],
  ]), []);
});

test('session audit: H, I - an edit that failed is not an edit', () => {
  const h = analyseTrajectory(H), i = analyseTrajectory(I);
  assert.deepEqual(diffs([
    ['H target missed', h.editTargetMiss, 2], ['H path missing', h.editPathMissing, 1], ['H edits', h.edits, 1],
    ['H failure modes', failureModes(h), { 'edit-target-miss': 2, 'edit-path-missing': 1, 'unverified-edit': 1 }],
    ['I edits', i.edits, 1], ['I test-like after last edit', i.testLikeAfterLastEdit, true],
    ['I failure modes', failureModes(i), { 'edit-target-miss': 1 }],
  ]), []);
});

test('session audit: loops, and a tool named like an object property', () => {
  const rows: TranscriptRecord[] = [
    start,
    { t: 'user', time: t(1), text: '【新会话 · x】 do it' },
    { t: 'assistant', time: t(2), tool_calls: Array.from({ length: 9 }, () => call('constructor', { q: 'toString' })) },
    ...Array.from({ length: 9 }, (_, k) => ({ t: 'tool', time: t(3), name: '__proto__', output: 'ok' })),
    { t: 'assistant', time: t(4), tool_calls: [call('read_file', { path: 'one/file/with/along/name.ts' })] },
    { t: 'tool', time: t(5), name: 'read_file', output: 'x' },
    { t: 'assistant', time: t(6), tool_calls: [call('read_file', { path: 'one/file/with/along/name.ts' })] },
    { t: 'tool', time: t(7), name: 'read_file', output: 'x' },
    { t: 'assistant', time: t(8), tool_calls: [call('read_file', { path: 'one/file/with/along/name.ts' })] },
    { t: 'tool', time: t(9), name: 'read_file', output: 'x' },
    { t: 'assistant', time: t(10), tool_calls: [call('read_file', { path: 'one/file/with/along/name.ts' })] },
    { t: 'tool', time: t(11), name: 'read_file', output: 'x' },
    { t: 'final', time: t(12), text: 'done' },
  ];
  const f = analyseTrajectory([...rows, { __bad: true } as never, null as never]);
  assert.deepEqual(diffs([
    ['loop maxRepeat', f.maxRepeat, 9], ['loop repeats', f.repeats, 11],
    ['loop byTool keeps a property name as a key', [Object.hasOwn(f.byTool, 'constructor'), f.byTool.constructor, Object.hasOwn(f.errByTool, '__proto__')], [true, 9, false]],
    ['loop maxReread', f.maxReread, 4],
    ['loop failure modes', failureModes(f), { 'repeat-loop': 1, 'reread-loop': 1 }],
    ['loop bad records skipped', [f.calls, f.users], [13, 1]],
  ]), []);
  assert.deepEqual([sessionKind('【新会话 · x】 y'), sessionKind('hello'), sessionKind('')], ['brief', 'other', 'none']);
});

test('session audit: the Unix-word scanner on commands written from what cmd does', () => {
  const KNOWN: Array<[string, string[]]> = [
    ['hdc -t 10.0.0.1:10178 shell "ls /data | grep node | head -5; echo ---"', []],
    ['docker exec c sh -c "ls /app 2>/dev/null | head -30"', []],
    ['powershell -NoProfile -Command "Get-Content f | Select-Object -Last 10"', []],
    ['node x.cjs "class ApiClient|constructor\\(|export class ApiError" net/ApiClient.ets', []],
    ['git log --oneline | head -5', ['head']],
    ['cd /d x && grep -n "^## " doc.md | tail -8', ['grep', 'tail']],
    ['findstr /c:"a|b" f | tail -3', ['tail']],
    ['docker exec c ls /app | tail -1', ['ls', 'tail']],
    ['echo "a" | grep b', ['grep']],
    ['echo catalog lattice', []],
    ['C:\\tools\\grep.exe -n x f', []],
    ['git log --oneline|head -5', ['head']],
    ['git log --oneline | HEAD -5', ['head']], // cmd does not care about case
  ];
  const bad = KNOWN.filter(([command, want]) => JSON.stringify(bareUnixWords(command)) !== JSON.stringify(want))
    .map(([command, want]) => `${JSON.stringify(command)}: got ${JSON.stringify(bareUnixWords(command))}, want ${JSON.stringify(want)}`);
  assert.deepEqual(bad, []);
});

test('session audit: quantiles, the since boundary, and where a shape is cut', () => {
  // the smallest value whose rank is at least q: of ten values the 90th percentile is the tenth, the median the sixth
  assert.deepEqual([quant([], 0.5), quant([3, 1, 2], 0.5), quant([3, 1, 2], 0), quant([3, 1, 2], 1), quant([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.9), quant([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.5)], [0, 2, 1, 3, 10, 6]);
  // a run without whitespace is never split: the cut falls where the previous run ended
  assert.deepEqual([cutAtWord('short', 90), cutAtWord('aaa bbb ccc ddd', 9), cutAtWord('aaa bbb ccc ddd', 11), cutAtWord('aaaaaaaaaaaa bbb', 8), cutAtWord('x'.repeat(200), 90)], ['short', 'aaa bbb', 'aaa bbb ccc', 'aaaaaaaa', 'x'.repeat(90)]);
  assert.equal(sinceBoundary('2026-12-10'), new Date(2026, 11, 10).getTime(), 'a bare date is local midnight');
  assert.equal(sinceBoundary('2026-12-10T00:00:00Z'), Date.UTC(2026, 11, 10), 'a date and time is read as written');
  assert.ok(Number.isNaN(sinceBoundary('not a date')), 'what is not a date stays not a date');
});

/* ------------------------------ on a home ------------------------------ */

async function put(home: string, rel: string, rows: Array<unknown>): Promise<string> {
  const file = join(home, 'sessions', ...rel.split('/'));
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
  return file;
}
const at = (ms: number) => new Date(ms).toISOString();

test('session audit: the audit of a home - which sessions count, and what a report holds', async () => {
  const home = await mkdtemp(join(tmpdir(), 'hmh-session-audit-'));
  const midnight = new Date(2026, 11, 10).getTime();
  try {
    await mkdir(join(home, 'sessions'), { recursive: true });
    const marker = 'zq-marker-no-report-may-quote-this';
    const newer = await put(home, '2026/12/10/2026-12-10T00-00-01-aaaaaa.jsonl', [
      { ...start, time: at(midnight + 1_000) }, { t: 'user', time: at(midnight + 2_000), text: '【新会话 · a】 go' },
      { t: 'assistant', time: at(midnight + 3_000), tool_calls: [call('run_command', { command: `git log | head -5 ${marker}` })] },
      { t: 'tool', time: at(midnight + 4_000), name: 'run_command', output: refused('head') },
      { t: 'final', time: at(midnight + 5_000), text: 'done' },
    ]);
    await put(home, '2026/12/09/2026-12-09T23-59-59-bbbbbb.jsonl', [
      { ...start, time: at(midnight - 1_000) },
      { t: 'assistant', time: at(midnight - 500), tool_calls: [call('run_command', { command: 'dir' })] },
      { t: 'tool', time: at(midnight - 400), name: 'run_command', output: refused('ls') },
    ]);
    const archived = await put(home, 'archive/2026-12-10T00-00-02-cccccc.jsonl', [
      { ...start, time: at(midnight + 2_000) }, { t: 'user', time: at(midnight + 2_500), text: 'hello' },
      { t: 'assistant', time: at(midnight + 3_000), tool_calls: [call('run_command', { command: 'dir' })] },
      { t: 'tool', time: at(midnight + 303_000), name: 'run_command', output: TIMEOUT },
    ]);
    // written as absolute times: where they fall does not depend on the machine's zone
    const beforeNoon = await put(home, '2026/12/10/2026-12-10T11-00-00-111111.jsonl', [
      { ...start, time: '2026-12-10T11:00:00Z' }, { t: 'user', time: '2026-12-10T11:00:00Z', text: 'x' },
      { t: 'assistant', time: '2026-12-10T11:00:01Z', tool_calls: [call('run_command', { command: 'dir' })] },
      { t: 'tool', time: '2026-12-10T11:00:02Z', name: 'run_command', output: 'ok' },
    ]);
    const afterNoon = await put(home, '2026/12/10/2026-12-10T13-00-00-222222.jsonl', [
      { ...start, time: '2026-12-10T13:00:00Z' }, { t: 'user', time: '2026-12-10T13:00:00Z', text: 'x' },
      { t: 'assistant', time: '2026-12-10T13:00:01Z', tool_calls: [call('run_command', { command: 'dir' })] },
      { t: 'tool', time: '2026-12-10T13:00:02Z', name: 'run_command', output: 'ok' },
    ]);
    const corrupt = join(home, 'sessions', '2026', '12', '10', '2026-12-10T00-00-03-dddddd.jsonl');
    await mkdir(dirname(corrupt), { recursive: true });
    await writeFile(corrupt, '{not json\n{also not\n', 'utf8');
    const empty = join(home, 'sessions', '2026', '12', '10', '2026-12-10T00-00-04-eeeeee.jsonl');
    await writeFile(empty, '', 'utf8');
    await writeFile(join(home, 'sessions', '2026', '12', '10', 'notes.txt'), 'not a transcript', 'utf8');

    assert.deepEqual((await listTranscriptFiles(home)).map((f) => f.slice(home.length + 1).replace(/\\/g, '/')).sort(), [
      'sessions/2026/12/09/2026-12-09T23-59-59-bbbbbb.jsonl', 'sessions/2026/12/10/2026-12-10T00-00-01-aaaaaa.jsonl',
      'sessions/2026/12/10/2026-12-10T00-00-03-dddddd.jsonl', 'sessions/2026/12/10/2026-12-10T00-00-04-eeeeee.jsonl',
      'sessions/2026/12/10/2026-12-10T11-00-00-111111.jsonl', 'sessions/2026/12/10/2026-12-10T13-00-00-222222.jsonl',
      'sessions/archive/2026-12-10T00-00-02-cccccc.jsonl',
    ].sort(), 'every transcript under sessions, dated or archived; nothing else');
    assert.deepEqual(await readTranscriptRecords(corrupt), [{ __bad: true }, { __bad: true }], 'a line that does not parse becomes a bad record');
    assert.deepEqual(await readTranscriptRecords(join(home, 'nope.jsonl')), [], 'an unreadable file has no records');

    const ids = (list: Array<{ id: string }>) => list.map((s) => s.id).sort();
    const all = await auditSessions(home);
    assert.deepEqual(ids(all.sessions), ['2026-12-09T23-59-59-bbbbbb', '2026-12-10T00-00-01-aaaaaa', '2026-12-10T00-00-02-cccccc', '2026-12-10T11-00-00-111111', '2026-12-10T13-00-00-222222']);
    assert.equal(all.skipped, 1, 'the corrupt file; the empty one is nothing to read');
    assert.equal(all.calls, 5);
    assert.deepEqual(all.byKind, { brief: 1, other: 3, none: 1 });
    assert.deepEqual(all.approval, { timeouts: 1, timeoutWaitMs: 300_000, laterTimeouts: 0, laterTimeoutMaxMs: 0, laterTimeoutsOverLimit: 0, declined: 0, declinedWaitMs: 0 });
    assert.equal(all.since, null);

    // a bare date is local midnight: the session a second before is out, the archived one is in
    const since = await auditSessions(home, { since: '2026-12-10' });
    assert.equal(since.since, new Date(midnight).toISOString());
    assert.deepEqual(ids(since.sessions), ['2026-12-10T00-00-01-aaaaaa', '2026-12-10T00-00-02-cccccc', '2026-12-10T11-00-00-111111', '2026-12-10T13-00-00-222222']);
    const byId = new Map(since.sessions.map((s) => [s.id, s]));
    assert.deepEqual([byId.get('2026-12-10T00-00-01-aaaaaa')?.modes, byId.get('2026-12-10T00-00-02-cccccc')?.modes], [{ 'unix-command-refused': 1 }, { 'approval-timeout': 1 }]);
    assert.deepEqual([byId.get('2026-12-10T00-00-01-aaaaaa')?.end, byId.get('2026-12-10T00-00-01-aaaaaa')?.kind, byId.get('2026-12-10T00-00-02-cccccc')?.end, byId.get('2026-12-10T00-00-02-cccccc')?.kind], ['done', 'brief', 'no-final', 'other']);
    assert.deepEqual(byId.get('2026-12-10T11-00-00-111111')?.modes, {}, 'a session with nothing wrong has no modes');
    assert.equal(since.skipped, 1, 'an unreadable file is reported whatever the range');
    // a date and time is read as written - not as the local midnight of that day
    const noon = await auditSessions(home, { since: '2026-12-10T12:00:00Z' });
    assert.deepEqual(ids(noon.sessions), ['2026-12-10T13-00-00-222222']);
    assert.equal(noon.since, '2026-12-10T12:00:00.000Z');
    await assert.rejects(auditSessions(home, { since: 'yesterday' }), /--since: not a date: yesterday/);

    // the report without shapes quotes nothing that was run
    for (const r of [all, since, noon]) {
      const text = JSON.stringify(r);
      assert.ok(!text.includes(marker) && !text.includes('git log') && !text.includes('hello') && !text.includes('【新会话'), 'no command, no task text');
      assert.equal(r.shapes, undefined);
    }
    assert.ok(newer.length > 0 && archived.length > 0 && beforeNoon.length > 0 && afterNoon.length > 0);

    const zh = formatSessionAudit(since, 'zh'), en = formatSessionAudit(since, 'en');
    for (const line of ['会话审计：自', '主机命令被拒', '审批无人应答', 'unix-command-misrefused:', '改了没验证']) assert.ok(zh.includes(line), `zh report holds "${line}"`);
    for (const line of ['Session audit:', 'host command refused', 'approval nobody answered', 'unix-command-misrefused:', 'edited without a check']) assert.ok(en.includes(line), `en report holds "${line}"`);
    assert.match(zh, /主机命令被拒\s+1\s+1\s+25\.0%/);
    assert.match(en, /approval nobody answered\s+1\s+1\s+25\.0%/);
    assert.match(zh, /同一会话第二次起 0 次，最长 0 秒，超过 30 秒的 0 次/);
    for (const m of ['unix-command-refused', 'approval-timeout', 'unverified-edit']) {
      assert.ok(zh.includes(`${m}:`) && en.includes(`${m}:`), 'every mode is named by its id in both languages');
    }
    assert.ok(!zh.includes(marker) && !en.includes(marker));
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('session audit: shapes quote what was run only with every credential, address and the account name removed', async () => {
  const home = await mkdtemp(join(tmpdir(), 'hmh-session-audit-mask-'));
  try {
    const piece = 'qZ7' + 'wL3';
    const configured = piece.repeat(6);            // 36 characters, letters and digits: no shape knows it
    // a key with a run of digits standing on their own: normalise would replace that run with N,
    // and the exact value would no longer be there to find - so the mask runs first
    const digitRun = 'qZ7-' + '123456789012' + '-wL3';
    const sk = 'sk-' + 'Qz7wL3'.repeat(6);            // not the configured sample with a prefix: the shape rule must find it on its own
    const hex32 = 'e' + 'f0123456789abcde'.repeat(2); // 33 characters of hex, letters and digits
    const tok = 'Zq7' + 'Lm4' + 'Tp9' + 'Xw2'.repeat(6);
    const mail = 'someone' + '@example' + '.org';
    await writeFile(join(home, 'config.json'), JSON.stringify({ v: 1, providers: { demo: { apiKey: configured }, digit: { apiKey: digitRun } } }), 'utf8');
    const marker = 'plain-words-stay';
    const when = new Date(2026, 11, 10, 9, 0, 0).toISOString();
    await put(home, '2026/12/10/2026-12-10T09-00-00-ffffff.jsonl', [
      { ...start, time: when, id: '2026-12-10T09-00-00-ffffff' }, { t: 'user', time: when, text: 'u' },
      { t: 'assistant', time: when, tool_calls: [call('run_command', { command: `tool --key ${configured} --other ${sk} ${hex32} ${tok} ${mail} ${marker}` })] },
      { t: 'tool', time: when, name: 'run_command', output: `failed for ${configured} and ${sk} at ${hex32}`, isError: true },
      { t: 'assistant', time: when, tool_calls: [call('run_command', { command: `tool --key ${configured} --other ${sk} ${hex32} ${tok} ${mail} ${marker}` })] },
      { t: 'tool', time: when, name: 'run_command', output: `failed for ${configured} and ${sk} at ${hex32}`, isError: true },
      { t: 'assistant', time: when, tool_calls: [call('run_command', { command: `node slow.js ${tok}` })] },
      { t: 'tool', time: new Date(Date.parse(when) + 120_000).toISOString(), name: 'run_command', output: 'ok' },
      { t: 'final', time: new Date(Date.parse(when) + 121_000).toISOString(), text: 'done' },
    ]);
    // the same key where the old order leaked it: shortened to 90 characters BEFORE the
    // redaction, the cut fell 11 characters into the key - too short a remainder for the
    // shape - and those 11 characters reached the report
    const crossing = 'x'.repeat(75) + ' ' + sk + ' end';
    assert.ok(crossing.slice(90).startsWith(sk.slice(14)) && crossing.slice(76, 90) === sk.slice(0, 14), 'precondition: the 90-character cut falls inside the key');
    await put(home, '2026/12/10/2026-12-10T09-30-00-eeeeee.jsonl', [
      { ...start, time: when, id: '2026-12-10T09-30-00-eeeeee' }, { t: 'user', time: when, text: 'u' },
      { t: 'assistant', time: when, tool_calls: [call('run_command', { command: crossing })] },
      { t: 'tool', time: when, name: 'run_command', output: 'ok' },
      { t: 'assistant', time: when, tool_calls: [call('run_command', { command: crossing })] },
      { t: 'tool', time: when, name: 'run_command', output: 'ok' },
      { t: 'final', time: when, text: 'done' },
    ]);
    const digits = `tool --k ${digitRun} end`;
    await put(home, '2026/12/10/2026-12-10T10-00-00-dddddd.jsonl', [
      { ...start, time: when, id: '2026-12-10T10-00-00-dddddd' }, { t: 'user', time: when, text: 'u' },
      { t: 'assistant', time: when, tool_calls: [call('run_command', { command: digits })] },
      { t: 'tool', time: when, name: 'run_command', output: 'ok' },
      { t: 'assistant', time: when, tool_calls: [call('run_command', { command: digits })] },
      { t: 'tool', time: when, name: 'run_command', output: 'ok' },
      { t: 'final', time: when, text: 'done' },
    ]);
    const report = await auditSessions(home, { since: '2026-12-10', shapes: true });
    assert.ok(report.shapes, 'shapes are collected when asked for');
    assert.ok(report.shapes.repeats.some(([k, v]) => k === 'run_command tool --k [REDACTED:key] end' && v === 1), 'masked before normalise can scatter a run of digits: ' + JSON.stringify(report.shapes.repeats));
    assert.ok(!JSON.stringify(report.shapes).includes('qZ7-'), 'the letters around the digits of a configured key reached the report');
    assert.ok(report.shapes.repeats.some(([k, v]) => k === `run_command ${'x'.repeat(75)} sk-[REDACTED]` && v === 1), 'masked whole, then shortened where a run ends: ' + JSON.stringify(report.shapes.repeats));
    assert.ok(!JSON.stringify(report.shapes).includes(sk.slice(4, 15)), 'the start of the key reached the report');
    const text = JSON.stringify(report.shapes);
    for (const [name, sample] of [['configured key', configured], ['sk shape', sk], ['hex', hex32], ['opaque token', tok], ['mail address', mail]] as const) {
      assert.ok(!text.includes(sample), `${name} does not reach the report`);
    }
    for (const label of ['[REDACTED:key]', 'sk-[REDACTED]', '<hex>', '<tok>', '<email>']) assert.ok(text.includes(label), `${label} is written in its place`);
    assert.ok(text.includes(marker), 'ordinary words stay');
    assert.deepEqual(report.shapes.repeats[0], [`run_command tool --key [REDACTED:key] --other sk-[REDACTED] <hex> <tok> <email> ${marker}`, 1]);
    assert.deepEqual(report.shapes.slowest, [{ ms: 120_000, head: 'node slow.js <tok>' }]);
    assert.equal(report.shapes.errors.length, 1);

    const mask = await shapeMasker(home);
    let account = '';
    try { account = String(userInfo().username ?? '').trim(); } catch { account = ''; }
    if (account.length >= 3 && !/\s/.test(account)) assert.equal(mask(`home of ${account} and ${account.toUpperCase()}`), 'home of <user> and <user>', 'the account name goes, in any case');
    assert.equal(mask(`a.b.c@example.net x`), '<email> x');
    assert.equal(mask('203.0.113.20'), '203.0.113.20', 'the masker itself leaves an address (this one is reserved for documentation, RFC 5737): normalise has already replaced numbers in every shape');
    const masked = formatSessionAudit(report, 'zh');
    assert.ok(!masked.includes(configured) && !masked.includes(sk) && masked.includes('报错的样子'));
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
