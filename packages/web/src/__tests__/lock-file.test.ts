import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseLockClaim, readLockFile } from '../lock-file.ts';

// A desktop-host claim is rewritten in place (truncated, then written), so for
// an instant the lock file is empty. The host used to read that as "no claim"
// and start - a second host on the same home. CI run 49049776069 caught the
// instant from the other side: a test read the lock right after the host
// printed its ready line (which comes before the rewrite) and got "".

const claim = { pid: 4242, port: 47891 };
const tempLock = () => {
  const dir = mkdtempSync(join(tmpdir(), 'hmh-lock-'));
  return { lock: join(dir, 'desktop-host.lock'), done: () => rmSync(dir, { recursive: true, force: true }) };
};
/** One read in a child process with a limit. A read that waits for good must
 *  fail a test, never hang the run - so the reads that could do that are not
 *  made in this process. */
const readInChild = (lock: string, attempts: number, gapMs = 20) =>
  new Promise<{ text: string; killed: boolean }>((resolve) => {
    const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e',
      `import { readLockFile } from ${JSON.stringify(new URL('../lock-file.ts', import.meta.url).href)}; console.log(JSON.stringify(await readLockFile(process.argv[1], Number(process.argv[2]), Number(process.argv[3]))));`,
      lock, String(attempts), String(gapMs)], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let text = '';
    child.stdout.on('data', (d: Buffer) => { text += d.toString(); });
    const timer = setTimeout(() => { child.kill(); resolve({ text: text.trim(), killed: true }); }, 10_000);
    child.on('exit', () => { clearTimeout(timer); resolve({ text: text.trim(), killed: false }); });
  });

test('lock file: a claim that is being rewritten (empty, or cut short) is not read as "no claim"', async () => {
  const { lock, done } = tempLock();
  try {
    writeFileSync(lock, ''); // truncated, not yet written
    const reading = readLockFile(lock);
    setTimeout(() => writeFileSync(lock, JSON.stringify(claim) + '\n'), 5); // the rewrite completes
    assert.deepEqual(await reading, claim, 'the read waited for the claim instead of calling the home free');
  } finally {
    done();
  }
});

test('lock file: one read alone calls an unfinished claim nothing (what the host did before), and a file that never becomes one is called nothing after the wait, not never', { timeout: 60_000 }, async () => {
  const { lock, done } = tempLock();
  try {
    writeFileSync(lock, '');
    assert.deepEqual(await readInChild(lock, 1), { text: 'null', killed: false }, 'one read of an empty file: nothing');
    writeFileSync(lock, JSON.stringify(claim).slice(0, 12)); // cut short
    assert.deepEqual(await readInChild(lock, 1), { text: 'null', killed: false }, 'one read of a claim cut short: nothing');
    writeFileSync(lock, 'not a claim');
    assert.deepEqual(await readInChild(lock, 5, 5), { text: 'null', killed: false }, 'a file that never becomes a claim: nothing, after the wait');
  } finally {
    done();
  }
});

test('lock file: no file at all is no claim', async () => {
  const { lock, done } = tempLock();
  try {
    assert.equal(await readLockFile(lock), null);
  } finally {
    done();
  }
});

test('lock file: what counts as a claim', () => {
  assert.deepEqual(parseLockClaim('{"pid":4242,"port":47891}\n'), claim);
  assert.deepEqual(parseLockClaim('  {"pid":"x"}  '), { pid: 'x' }, 'the fields are the caller\u2019s to check');
  for (const text of ['', '   ', '{"pid":4242,"por', 'null', '[]', 'not a claim']) {
    assert.equal(parseLockClaim(text), undefined, JSON.stringify(text));
  }
});
