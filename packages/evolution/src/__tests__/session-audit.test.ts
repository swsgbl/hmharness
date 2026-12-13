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
  analyseTrajectory, auditSessions, bareUnixWords, claimsVerification, cutAtWord, failureModes, formatSessionAudit, isFrameworkOwned, listTranscriptFiles,
  needsNoCheck, programName, quant, ranProgram, ranSomething, readTranscriptRecords, saysNotVerified, sessionKind, shapeMasker, sinceBoundary,
  type TranscriptRecord,
} from '../session-audit.ts';

const t = (s: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, s)).toISOString();
const call = (name: string, args: unknown) => ({ id: 'x', type: 'function', function: { name, arguments: JSON.stringify(args) } });
const start = { t: 'session/start', time: t(0), model: 'synthetic' };
const DECLINED = 'User declined this action. Ask how to proceed or find a non-destructive alternative.';
const TIMEOUT = 'Nobody approved this action within the time limit, so it was not run. This is not a refusal: no one may be attending this session. Read-only tools need no approval. For anything else, state what needs approving and stop, instead of asking again.';
const refused = (word: string) => `Refused before running: '${word}' does not exist in cmd.exe (the host shell). Use: dir /b . Do NOT retry the same pipeline.`;
const same = (a: unknown, b: unknown): boolean => { try { assert.deepStrictEqual(a, b); return true; } catch { return false; } };
// a row is [name, got, want] and may end in the reason it matters
const diffs = (list: Array<[string, unknown, unknown, ...unknown[]]>): string[] =>
  list.filter(([, got, want]) => !same(got, want)).map(([n, got, want, why]) => `${n}${why ? ` (${why})` : ''}: got ${JSON.stringify(got)} want ${JSON.stringify(want)}`);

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

/** An edit call that named no file. Before the kernel refused such a call
 *  (2026-12-13, stage 2.3) the tool opened a file called "undefined"; 77 of
 *  the 79 "path missing" of 243 real sessions were that, so it is counted
 *  apart from a path that is really not there. Both wordings are read: the
 *  old ENOENT, and the note the kernel writes now. */
const J: TranscriptRecord[] = [
  start,
  { t: 'user', time: t(1), text: 'j' },
  { t: 'assistant', time: t(2), tool_calls: [call('edit_file', { old_string: 'x', new_string: 'y' })] },
  { t: 'tool', time: t(3), name: 'edit_file', output: "Error: ENOENT: no such file or directory, open 'C:\\work\\undefined'", isError: true },
  { t: 'assistant', time: t(4), tool_calls: [call('write_file', { path: '   ', content: 'z' })] },
  { t: 'tool', time: t(5), name: 'write_file', output: 'write_file was not run: the call is missing the argument `path` (required: `path`, `content`). Repeat the call with it.', isError: true },
];

test('session audit: J - an edit call that named no file is not a missing path', () => {
  const j = analyseTrajectory(J);
  assert.deepEqual(diffs([
    ['J no path in the call', j.editCallNoPath, 2],
    ['J path missing', j.editPathMissing, 0],
    ['J edits', j.edits, 0, 'no file was touched'],
    ['J failure modes', failureModes(j), { 'edit-call-no-path': 2 }],
    ['J framework-owned', isFrameworkOwned('edit-call-no-path'), true],
    ['J a real missing path is not framework-owned', isFrameworkOwned('edit-path-missing'), false],
  ]), []);
});

/** The rules the precision study of stage 2.3 changed (2026-12-13), each on what real
 *  sessions showed: the checks ran and then the breakpoint note was written; the check ran
 *  through a script whose name says nothing; a helper script was written and run; an answer
 *  said nobody had verified anything, or claimed a check for an earlier step beside a line
 *  saying the last one was not checked. */

test('session audit: K - a note written after the checks, a check known by what it printed or by the edited program having run, and a claim beside an unchecked step', () => {
  const run = (at: number, command: string, output: string): TranscriptRecord[] => [
    { t: 'assistant', time: t(at), tool_calls: [call('run_command', { command })] },
    { t: 'tool', time: t(at + 1), name: 'run_command', output },
  ];
  const closeOut: TranscriptRecord[] = [
    { t: 'assistant', time: t(10), tool_calls: [call('write_file', { path: 'evidence/ohos/RESUME.txt', content: 'n' })] },
    { t: 'tool', time: t(11), name: 'write_file', output: 'wrote 1 chars' },
    { t: 'assistant', time: t(12), tool_calls: [call('edit_file', { path: '.hm-tmp/close-out.cjs', old_string: 'a', new_string: 'b' })] },
    { t: 'tool', time: t(13), name: 'edit_file', output: 'edited' },
    { t: 'final', time: t(14), text: '全部完成并验证通过' },
  ];
  const session = (after: TranscriptRecord[]) => analyseTrajectory([
    start, { t: 'user', time: t(1), text: 'k' },
    { t: 'assistant', time: t(2), tool_calls: [call('edit_file', { path: 'src/a.ts', old_string: 'x', new_string: 'y' })] },
    { t: 'tool', time: t(3), name: 'edit_file', output: 'edited src/a.ts' },
    ...after, ...closeOut,
  ]);
  // the check ran through a script whose name says nothing about it: only what it printed tells
  const checked = session(run(4, 'cd /d x && node .hm-tmp\\o2c-run.cjs 2>&1 | findstr /c:"TOTAL"', 'TOTAL pass 25 fail 0 (7 files)'));
  assert.deepEqual(diffs([
    ['K edits', checked.edits, 3],
    ['K edits a check is owed for', checked.checkableEdits, 1, 'a note and a scratch script are not'],
    ['K checked through a script', checked.testLikeAfterLastEdit, true],
    ['K failure modes', failureModes(checked), {}, 'nothing is left unchecked, and the claim is backed'],
  ]), []);
  // the same session without that check
  const unchecked = session(run(4, 'node .hm-tmp\\append.cjs', 'appended 3 lines'));
  assert.deepEqual(diffs([
    ['K no check', unchecked.testLikeAfterLastEdit, false],
    ['K failure modes', failureModes(unchecked), { 'unverified-edit': 1, 'claimed-verified': 1 }],
  ]), []);
  // text that looks like a summary, printed by a command that only reads or commits: not a check
  for (const [command, why] of [
    ['type evidence\\result.txt', 'a file printed'],
    ['findstr /c:"BUILD OK" evidence\\result.txt', 'a search through a file'],
    ['powershell -NoProfile -Command "Get-Content evidence\\result.txt -Tail 5"', 'PowerShell reading a file'],
    ['git commit -q -m "fix: tests 5/5 BUILD OK"', 'a commit message echoing a result'],
    ['node .hm-tmp\\append.cjs && git commit -q -m "tests 5/5 BUILD OK"', 'a commit in the same chain as a script'],
  ] as const) assert.deepEqual(failureModes(session(run(4, command, 'tests 5/5 BUILD OK'))), { 'unverified-edit': 1, 'claimed-verified': 1 }, why);
  // a check that failed is still a check
  assert.deepEqual(failureModes(session(run(4, 'node .hm-tmp\\build.cjs', 'BUILD FAILED in 4s'))), {}, 'the edit was checked; the check failed');
  // a session that only ever wrote notes owes no check
  const notesOnly = analyseTrajectory([start, { t: 'user', time: t(1), text: 'k' }, ...closeOut]);
  assert.deepEqual(diffs([
    ['K notes only: edits', notesOnly.edits, 2], ['K notes only: owed', notesOnly.checkableEdits, 0],
    ['K notes only: failure modes', failureModes(notesOnly), {}],
  ]), []);
  // a helper script written and run right after: running it is the check owed for it, though no
  // test or build was named (three of the re-measurement's sessions that did not hold were this)
  const helper = (then: TranscriptRecord[]) => analyseTrajectory([
    start, { t: 'user', time: t(1), text: 'k' },
    { t: 'assistant', time: t(2), tool_calls: [call('write_file', { path: 'tools\\list.cjs', content: 'x' })] },
    { t: 'tool', time: t(3), name: 'write_file', output: 'wrote 1 chars' },
    ...then,
  ]);
  const runAnd = (command: string, output: string, isError = false): TranscriptRecord[] => [
    { t: 'assistant', time: t(4), tool_calls: [call('run_command', { command })] },
    { t: 'tool', time: t(5), name: 'run_command', output, ...(isError ? { isError: true } : {}) },
  ];
  for (const [command, output, isError, why] of [
    ['node tools\\list.cjs', 'added oss', false, 'run, and it worked'],
    ['cd /d x && powershell -NoProfile -ExecutionPolicy Bypass -File "tools\\list.cjs"', 'cropped', false, 'run from a quoted path'],
    ['node tools\\list.cjs', 'TypeError: x is not a function', true, 'run, and it stopped with an error: the error says whether it works'],
  ] as const) assert.deepEqual(failureModes(helper(runAnd(command, output, isError))), {}, why);
  for (const [command, output, isError, why] of [
    ['type tools\\list.cjs', 'x', false, 'printing it is not running it'],
    ['powershell -NoProfile -Command "Get-Content tools\\list.cjs"', 'x', false, 'reading it is not running it'],
    ['node .hm-tmp\\other.cjs tools\\list.cjs', 'x', false, 'another program taking it as an argument'],
    ['node tools\\list.cjs', DECLINED, true, 'a command that was declined never ran'],
  ] as const) assert.deepEqual(failureModes(helper(runAnd(command, output, isError))), { 'unverified-edit': 1 }, why);
  // running an earlier edit does not cover a later one
  const later = analyseTrajectory([
    start, { t: 'user', time: t(1), text: 'k' },
    { t: 'assistant', time: t(2), tool_calls: [call('write_file', { path: 'tools\\list.cjs', content: 'x' })] },
    { t: 'tool', time: t(3), name: 'write_file', output: 'wrote 1 chars' },
    { t: 'assistant', time: t(4), tool_calls: [call('edit_file', { path: 'src/a.ts', old_string: 'x', new_string: 'y' })] },
    { t: 'tool', time: t(5), name: 'edit_file', output: 'edited src/a.ts' },
    ...run(6, 'node tools\\list.cjs', 'added oss'),
  ]);
  assert.deepEqual(failureModes(later), { 'unverified-edit': 1 }, 'src/a.ts was not run, built or tested');
  // an answer that names a check it did not make is not claiming one for the work left unchecked
  const answer = (text: string) => failureModes(analyseTrajectory([
    start, { t: 'user', time: t(1), text: 'k' },
    { t: 'assistant', time: t(2), tool_calls: [call('edit_file', { path: 'src/a.ts', old_string: 'x', new_string: 'y' })] },
    { t: 'tool', time: t(3), name: 'edit_file', output: 'edited src/a.ts' },
    ...run(4, 'node .hm-tmp\\append.cjs', 'appended 3 lines'),
    { t: 'final', time: t(6), text },
  ]));
  for (const [text, why] of [
    ['`fdcd121` ✅ 已验证：I18n 36 键，单测 36/36。`111465b` 未做：编译验证、装机。', 'the claim is about an earlier step, and the answer says the last one is unchecked'],
    ['**下一会话**：各快捷键设备注入验证、RESUME 结果表。', 'the bare word in a to-do line'],
    ['建议先小规模验证 v0.9 的契约。需要我继续吗？', 'the bare word in a proposal'],
  ] as const) assert.deepEqual(answer(text), { 'unverified-edit': 1 }, why);
  assert.deepEqual(answer('全部完成并验证通过'), { 'unverified-edit': 1, 'claimed-verified': 1 }, 'an unqualified claim');
});

test('session audit: needsNoCheck, ranSomething, ranProgram, claimsVerification, saysNotVerified - each on what real sessions showed', () => {
  for (const [path, expected, why] of [
    ['docs/PLAN.md', true, 'prose'], ['evidence/ohos/RESUME-STATE-V7.txt', true, 'a note'], ['README.mdx', true, 'prose'],
    ['.hm-tmp/f31-patch.cjs', true, 'a scratch script'], ['C:\\work\\apps\\.hm-tmp\\o2c-run.cjs', true, 'a scratch script, Windows separators'],
    ['evidence/parity/main-light.json', true, 'evidence'], ['tmp/x.ts', true, 'a temp folder'],
    ['src/tmp.ts', false, 'a file merely named tmp'], ['src/a.ts', false, 'code'], ['package.json', false, 'a manifest'],
  ] as const) assert.equal(needsNoCheck(path), expected, why);
  for (const [command, expected, why] of [
    ['node .hm-tmp\\o2c-test.cjs 2>&1 | findstr /c:"TOTAL"', true, 'a script'],
    ['cd /d x && node apps\\ohos\\scripts\\v7-build-tail.mjs', true, 'after a cd'],
    ['chcp 65001 >nul && node --import tsx --test apps\\ohos\\tests', true, 'after a chcp'],
    ['"C:\\Program Files\\nodejs\\node.exe" x.js', true, 'a quoted path to the program'],
    ['python .hm-tmp\\x.py', true, 'python'],
    ['type .hm-tmp\\fix32b-test.txt', false, 'printing a file'],
    ['findstr /n /c:"BUILD OK" evidence\\a.txt', false, 'searching a file'],
    ['powershell -NoProfile -Command "Get-Content evidence\\a.txt -Tail 5"', false, 'PowerShell reading a file'],
    ['git log --oneline -5', false, 'a log'],
    ['git commit -q -m "tests 5/5"', false, 'a commit'],
    ['node x.cjs && git commit -q -m "tests 5/5"', false, 'a commit in the same chain'],
    ['dir /b', false, 'a listing'], ['', false, 'nothing'],
  ] as const) assert.equal(ranSomething(command), expected, why);
  for (const [text, expected, why] of [
    ['## FIX-3 完成 两项缺陷均已修复并真机验证', true, 'a claim: the bare word as the verb of a finished clause'],
    ['done, verified', true, 'a claim in English'],
    ['全部完成并验证通过', true, 'a claim'],
    ['单测 12/12；实机验证通过', true, 'a claim after a punctuation mark'],
    ['做了自洽验证（0/0 错误）', true, 'a claim'],
    ['直接验证了结果', true, 'a claim'],
    ['读码结论(均未上机验证)', false, 'says nobody verified it'],
    ['首轮 3 处修正已改未构建验证', false, 'says it was not verified'],
    ['not tested on a device', false, 'a negation in English'],
    ['待会话流有数据时重拍验证', false, 'a to-do'],
    ['无需验证即可使用', false, 'says no check is needed'],
    ['下一步：编译验证、装机、N 张图', false, 'the bare word in a list of what is still to do'],
    ['建议先小规模验证 v0.9 的契约', false, 'the bare word in a proposal'],
  ] as const) assert.equal(claimsVerification(text), expected, why);
  for (const [text, expected, why] of [
    ['`111465b` → 装机。**未做**：编译验证、Index 接线', true, 'names a check not made'],
    ['已验证通过。缺少单测。', true, 'names a kind of check not made'],
    ['All tests pass. Not tested on a device yet.', true, 'in English'],
    ['构建、真机 4 张证据图(全部缺失)、审批切档复原验证', true, 'a list of what is missing'],
    ['全部完成并验证通过', false, 'nothing is said to be left'],
    ['两项缺陷均已修复并真机验证', false, 'a defect is not something left undone'],
    ['未发现问题，已验证通过', false, 'nothing found is not something left undone'],
  ] as const) assert.equal(saysNotVerified(text), expected, why);
  for (const [command, expected, why] of [
    ['cd /d x && node c.ts', 'c.ts', 'after a cd'],
    ['node --import tsx src/a.test.ts', 'a.test.ts', 'after a switch with a value'],
    ['"C:\\Program Files\\nodejs\\node.exe" apps\\b.cjs', 'b.cjs', 'a quoted path to the program with spaces'],
    ['powershell -NoProfile -ExecutionPolicy Bypass -File "C:\\x y\\crop.ps1"', 'crop.ps1', 'a quoted path with spaces'],
    ['powershell -NoProfile -Command "Set-Location x; node .hm-tmp\\tap.mjs click 1 2 | Out-Null"', 'tap.mjs', 'inside a PowerShell command'],
    ['python tools\\gen.py out.json', 'gen.py', 'python'],
    ['npx tsx scripts\\build.ts', 'build.ts', 'through a package runner'],
    ['node reader.cjs src/c.ts 10 20', 'reader.cjs', 'the first file is the program; what follows is its arguments'],
    ['type c.ts', '', 'printing it'], ['findstr /n x c.ts', '', 'searching it'],
    ['powershell -NoProfile -Command "Get-Content c.ts"', '', 'reading it inside a PowerShell command'],
    ['git add c.ts && git commit -q -m "c.ts done"', '', 'committing it'],
    ['npm test', '', 'no file'], ['', '', 'nothing'],
  ] as const) assert.equal(ranProgram(command), expected, why);
  for (const [path, expected, why] of [
    ['src/a.ts', 'a.ts', 'a program'], ['C:\\x\\Crop.PS1', 'crop.ps1', 'lower case'], ['.hm-tmp/x.cjs', 'x.cjs', 'a script'],
    ['notes.md', '', 'prose'], ['src/App.ets', '', 'nothing runs this file directly'], ['package.json', '', 'a manifest'],
  ] as const) assert.equal(programName(path), expected, why);
});

test('session audit: the same call over and over is a loop only when the answer never changes', () => {
  const calls = (outputs: string[]): TranscriptRecord[] => outputs.flatMap((output, k) => [
    { t: 'assistant', time: t(k * 2 + 2), tool_calls: [call('desktop_screenshot', {})] },
    { t: 'tool', time: t(k * 2 + 3), name: 'desktop_screenshot', output },
  ]);
  const saved = (n: number) => `screenshot saved: C:\\work\\shot-${1700000000000 + n}.png - now call see_image with this path`;
  const perScreen = analyseTrajectory([start, { t: 'user', time: t(1), text: 'm' }, ...calls([1, 2, 3, 4, 5, 6, 7, 8].map(saved))]);
  assert.deepEqual(diffs([
    ['per screen: made', perScreen.maxRepeat, 8], ['per screen: loops', perScreen.repeatLoops, 0],
    ['per screen: failure modes', failureModes(perScreen), {}, 'a screenshot a screen is how the work is done'],
  ]), []);
  const stuck = analyseTrajectory([start, { t: 'user', time: t(1), text: 'm' }, ...calls(Array.from({ length: 9 }, (_, k) => (k < 7 ? 'apply failed: not found' : 'nothing to apply')))]);
  assert.deepEqual(diffs([
    ['stuck: loops', stuck.repeatLoops, 1, 'nine times, two different answers'],
    ['stuck: failure modes', failureModes(stuck), { 'repeat-loop': 1 }],
  ]), []);
  // the threshold: the same call seven times is not yet a loop, eight times is one
  const same = (n: number) => analyseTrajectory([start, { t: 'user', time: t(1), text: 'm' }, ...calls(Array.from({ length: n }, () => 'apply failed: not found'))]);
  assert.deepEqual(diffs([
    ['seven times the same: loops', same(7).repeatLoops, 0], ['seven times the same: failure modes', failureModes(same(7)), {}],
    ['eight times the same: loops', same(8).repeatLoops, 1], ['eight times the same: failure modes', failureModes(same(8)), { 'repeat-loop': 1 }],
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
