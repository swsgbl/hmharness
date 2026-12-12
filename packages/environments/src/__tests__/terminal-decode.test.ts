import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runShell } from '../terminal.ts';

// the console code page the adapter reads with, fixed for this file whatever the machine's is
process.env.HMH_CONSOLE_ENCODING = '936';
const dir = mkdtempSync(join(tmpdir(), 'terminal-decode-'));
test.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
const shell = (script: string) => runShell(`node -e "${script}"`, dir, 20_000);
const GBK = 'Buffer.from([0xd6,0xd0,0xce,0xc4])'; // "中文" in the console code page 936

test('runShell: a quoted argument is an argument, not part of the code', async () => {
  // passed to cmd as an ordinary spawn argument this line was quoted a second time:
  // node evaluated the STRING "console.log(1)", printed nothing and exited 0
  const r = await shell('console.log(1)');
  assert.equal(r.code, 0);
  assert.equal(r.stdout.trim(), '1');
});

test('runShell: quotes keep a sentence with spaces in one argument', async () => {
  const r = await runShell(`node -e "console.log(JSON.stringify(process.argv.slice(1)))" "a b" c`, dir, 20_000);
  assert.equal(r.stdout.trim(), '["a b","c"]');
});

test('runShell: output that is UTF-8 comes back as it is', async () => {
  const r = await shell("console.log('中文 done')");
  assert.equal(r.code, 0);
  assert.equal(r.stdout.trim(), '中文 done');
});

test('runShell: bytes of the console code page are read with it, on both streams', async () => {
  const r = await shell(`process.stdout.write(${GBK});process.stderr.write(${GBK})`);
  assert.equal(r.stdout, '中文');
  assert.equal(r.stderr, '中文');
});

test('runShell: UTF-8 and console text in one output each keep their reading', async () => {
  const r = await shell(`process.stdout.write(${GBK});process.stdout.write(' 已完成')`);
  assert.equal(r.stdout, '中文 已完成');
});

test('runShell: a character written in two pieces survives', async () => {
  const r = await shell("const b=Buffer.from('中');process.stdout.write(b.subarray(0,1));setTimeout(()=>{process.stdout.write(b.subarray(1));process.stdout.write(Buffer.from([13,10]))},80)");
  assert.equal(r.stdout, '中\r\n');
});

test('runShell: a failing command reports its exit code and what it said', async () => {
  const r = await runShell('node -e "console.error(1);process.exit(3)"', dir, 20_000);
  assert.equal(r.code, 3);
  assert.equal(r.stderr.trim(), '1');
});
