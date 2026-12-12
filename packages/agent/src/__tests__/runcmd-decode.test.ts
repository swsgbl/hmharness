import test from 'node:test';
import assert from 'node:assert/strict';
import { exec } from 'node:child_process';
import { promisify } from 'node:util';

// Only Windows has a console code page, and the console of the test process
// may be anything: the test says which one to fall back to before anything
// asks for it (the answer is resolved once per process).
const windows = process.platform === 'win32';
if (windows) process.env.HMH_CONSOLE_ENCODING = '936';
const notWindows = windows ? false : 'reads bytes of the Windows console code page';
// "中文输出" in code page 936, written as bytes by node. `chcp 936 & echo 中文输出`
// is not portable: on the first CI run of this file (an English Windows runner,
// 2026-12-13) the echoed output was '????' - cmd's own echo had lost every
// character before the tool ever read it. node writes these bytes on any machine.
const COMMAND = 'node -e "process.stdout.write(Buffer.from([214,208,206,196,202,228,179,246]))"';

test('run_command: output printed in the console code page comes back readable', { skip: notWindows }, async () => {
  // control: these bytes really are not UTF-8, so reading them as UTF-8
  // (what the tool used to do) loses the text
  const raw = await promisify(exec)(COMMAND, { encoding: 'buffer', windowsHide: true });
  assert.ok(!raw.stdout.toString('utf8').includes('中文输出'), 'the control no longer holds: this machine printed UTF-8');
  const { runCommandTool } = await import('../tools.ts');
  const r = await runCommandTool.execute({ command: COMMAND }, { cwd: process.cwd(), home: 'C:/nonexistent-home' });
  assert.equal(r.isError, undefined);
  assert.ok(!r.output.includes('\ufffd'), r.output);
  assert.ok(r.output.includes('中文输出'), r.output);
});

test('run_command: a failing command still reports what it printed before failing', async () => {
  const { runCommandTool } = await import('../tools.ts');
  const r = await runCommandTool.execute({ command: `node -e "console.log('before-failure');process.exit(3)"` }, { cwd: process.cwd(), home: 'C:/nonexistent-home' });
  assert.equal(r.isError, true);
  assert.match(r.output, /before-failure/);
});

test('run_command: an empty stderr adds no section', async () => {
  const { runCommandTool } = await import('../tools.ts');
  const r = await runCommandTool.execute({ command: `node -e "console.log('plain-line')"` }, { cwd: process.cwd(), home: 'C:/nonexistent-home' });
  assert.equal(r.output, 'plain-line');
});
