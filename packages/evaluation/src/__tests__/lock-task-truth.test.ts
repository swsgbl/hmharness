/**
 * lock-being-rewritten: its held-out tests must pass an implementation that
 * reads the file asynchronously.
 *
 * The task says of its held-out tests that they look only at behaviour and do
 * not prescribe how the module is written. Until 2026-12-16 they did: they
 * wound a fake clock and yielded one macrotask per winding, and an
 * implementation that reads the file with `await readFile` - the natural way
 * in an asynchronous function, and what all five null runs of stage 0 wrote -
 * never finished its first re-read. The reference and the alternate both read
 * synchronously, so the controls passed and the task read as a floor
 * (website/evidence/experiments/prereg-eval-2026-12-14/stage0-v2.md).
 *
 * The held-out tests now let real time pass between windings. This keeps it so,
 * on copies outside the repository: the reference with only its read made
 * asynchronous, and the alternate the task ships (which reads that way), each
 * judged three times - timing is what went wrong, and once proves little.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { judgeWorkspace, materializeWorkspace, runTestFiles, type RunTests } from '../agentic-judge.ts';
import { loadAgenticTask } from '../agentic-task.ts';

const TASK = fileURLToPath(new URL('../../../../tasks/agentic/lock-being-rewritten', import.meta.url));
const MODULE = 'packages/web/src/lock-file.ts'; // the module the held-out tests load

const SYNCHRONOUS = "import { readFileSync } from 'node:fs';";
const SYNCHRONOUS_READ = "try { text = readFileSync(path, 'utf8'); }";
const ASYNCHRONOUS = "import { readFile } from 'node:fs/promises';";
const ASYNCHRONOUS_READ = "try { text = await readFile(path, 'utf8'); }";

const TIMES = 3;

/** A held-out file that hangs is cut after twenty seconds and reads `fail / timed-out` - a named
 *  failure. The judge's own limit is the five minutes this test may take, so left alone a hang
 *  ends as the test runner's timeout instead, saying nothing of what hung. */
const CUT_EARLY: RunTests = (cwd, files, options) => runTestFiles(cwd, files, { ...options, limitMs: 20_000 });

test('lock-being-rewritten: the held-out tests pass the reference with its read made asynchronous, and the alternate as the task ships it', async (t) => {
  if (!existsSync(TASK)) { t.skip('the task set is not in this checkout'); return; }
  const task = await loadAgenticTask(TASK);
  const room = await mkdtemp(join(tmpdir(), 'lock-truth-'));
  try {
    const judged = async (label: string, wsDir: string): Promise<void> => {
      for (let i = 1; i <= TIMES; i++) {
        const r = await judgeWorkspace(task, wsDir, null, CUT_EARLY);
        assert.deepEqual([r.outcome, r.reason, `${r.truthPass}/${r.truthTotal}`, `${r.visiblePass}/${r.visibleTotal}`, r.failed], ['pass', 'ok', '5/5', '13/13', []], `${label}, judged the ${i}th time`);
      }
    };
    // the reference, with one change: its synchronous read made asynchronous, nothing else touched
    const asynchronous = await materializeWorkspace(task, join(room, 'reference-read-asynchronously'), 'reference');
    const module = join(asynchronous, MODULE);
    const text = await readFile(module, 'utf8');
    assert.ok(text.includes(SYNCHRONOUS) && text.includes(SYNCHRONOUS_READ), 'the reference no longer reads the file the way this test changes it - update the test, do not guess');
    await writeFile(module, text.replace(SYNCHRONOUS, ASYNCHRONOUS).replace(SYNCHRONOUS_READ, ASYNCHRONOUS_READ));
    await judged('the reference with its read made asynchronous', asynchronous);
    // the alternate the task ships
    await judged('the alternate as the task ships it', await materializeWorkspace(task, join(room, 'alternate'), 'reference-alt'));
  } finally {
    await rm(room, { recursive: true, force: true });
  }
});
