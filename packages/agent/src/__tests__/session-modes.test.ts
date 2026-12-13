/**
 * What a finished run's trajectory showed, for its insight record (2026-12-13,
 * stage 2 of the self-evolution plan). The transcripts are written here into a
 * temporary directory: nothing reads a real one.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sessionFailureModes, transcriptSize } from '../session-modes.ts';

const at = (s: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, s)).toISOString();
const call = (name: string, args: unknown) => ({ id: 'c', type: 'function', function: { name, arguments: JSON.stringify(args) } });
const MISS = 'old_string not found in a.ts - read the file first to find the exact text';

async function withDir(fn: (dir: string, file: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'hmh-session-modes-'));
  try { await fn(dir, join(dir, '2026-01-01T00-00-00-abcdef.jsonl')); } finally { await rm(dir, { recursive: true, force: true, maxRetries: 5 }); }
}
const lines = (rows: unknown[]) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n';

test('session failure modes: a run with nothing to report has none, one with something has exactly that', async () => {
  await withDir(async (dir, file) => {
    await writeFile(file, lines([
      { t: 'session/start', id: 'a', time: at(0), model: 'm' }, { t: 'user', time: at(1), text: '修一下测试' },
      { t: 'assistant', time: at(2), tool_calls: [call('run_command', { command: 'npm test' })] },
      { t: 'tool', time: at(3), name: 'run_command', output: 'all tests passed' },
      { t: 'final', time: at(4), text: '完成' },
    ]), 'utf8');
    assert.deepEqual(await sessionFailureModes(file), {}, 'the control: a clean run was looked at and reports nothing - an empty object, not an absent field');

    await writeFile(file, lines([
      { t: 'session/start', id: 'a', time: at(0), model: 'm' }, { t: 'user', time: at(1), text: '改一下' },
      { t: 'assistant', time: at(2), tool_calls: [call('edit_file', { path: 'a.ts', old_string: 'x', new_string: 'y' })] },
      { t: 'tool', time: at(3), name: 'edit_file', output: MISS, isError: true },
      { t: 'assistant', time: at(4), tool_calls: [call('edit_file', { path: 'a.ts', old_string: 'z', new_string: 'y' })] },
      { t: 'tool', time: at(5), name: 'edit_file', output: 'edited' },
      { t: 'final', time: at(6), text: '已修完并验证' },
    ]), 'utf8');
    assert.deepEqual(await sessionFailureModes(file), { 'edit-target-miss': 1, 'unverified-edit': 1, 'claimed-verified': 1 });
    assert.equal(await sessionFailureModes(join(dir, 'nope.jsonl')), undefined, 'a file that cannot be read');
    assert.equal(await transcriptSize(join(dir, 'nope.jsonl')), 0);
  });
});

test('session failure modes: a resumed session is read from where this run begins - a byte offset, in a file that holds any script', async () => {
  await withDir(async (dir, file) => {
    const earlier = [
      { t: 'session/start', id: 'a', time: at(0), model: 'm' }, { t: 'user', time: at(1), text: '第一段：先读再改' },
      { t: 'assistant', time: at(2), tool_calls: [call('edit_file', { path: 'a.ts', old_string: 'x', new_string: 'y' })] },
      { t: 'tool', time: at(3), name: 'edit_file', output: MISS, isError: true },
      { t: 'final', time: at(4), text: 'done' },
    ];
    await writeFile(file, lines(earlier), 'utf8');
    const from = await transcriptSize(file);
    assert.ok(from > 0 && Buffer.byteLength(lines(earlier), 'utf8') === from, 'precondition: the size is in bytes, and the text is not all ASCII');
    assert.deepEqual(await sessionFailureModes(file), { 'edit-target-miss': 1 }, 'the control: the file as a whole has something to report');
    await writeFile(file, lines([...earlier,
      { t: 'user', time: at(10), text: '第二段' },
      { t: 'assistant', time: at(11), tool_calls: [call('run_command', { command: 'npm test' })] },
      { t: 'tool', time: at(12), name: 'run_command', output: 'all tests passed' },
      { t: 'final', time: at(13), text: 'done' },
    ]), 'utf8');
    assert.deepEqual(await sessionFailureModes(file, from), {}, 'this run alone has nothing to report, whatever the earlier one did');
  });
});
