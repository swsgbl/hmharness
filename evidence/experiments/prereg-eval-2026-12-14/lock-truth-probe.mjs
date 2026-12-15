// Does lock-being-rewritten's held-out test prescribe how the file is read? The task says of itself that it
// looks only at behaviour ("不规定怎么实现"). Here the reference solution is taken twice: as it is, and with
// one change - its synchronous read made asynchronous, nothing else touched - and the task's held-out test
// is run on each a few times with the judge's own runner. A test that hangs or fails the second copy is a
// test that prescribes a synchronous read.
//   node --import tsx website/evidence/experiments/prereg-eval-2026-12-14/lock-truth-probe.mjs [times, 3 unless said]
// The outcomes vary from one run to the next (real I/O against a clock that is being wound by hand); run it
// more than once. It changes nothing in the repository: both copies are made under the system's temporary
// directory and removed afterwards.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runTestFiles, verdictFromLog } from '../../../../packages/evaluation/src/agentic-judge.ts';

const here = dirname(fileURLToPath(import.meta.url));
const taskDir = join(here, '..', '..', '..', '..', 'tasks', 'agentic', 'lock-being-rewritten');
const meta = JSON.parse(readFileSync(join(taskDir, 'task.json'), 'utf8'));
const times = Number(process.argv[2] ?? 3);
const LIMIT_MS = 8_000;
const MODULE = 'packages/web/src/lock-file.ts'; // the module the held-out test loads

const SYNCHRONOUS = "import { readFileSync } from 'node:fs';";
const SYNCHRONOUS_READ = "try { text = readFileSync(path, 'utf8'); }";
const ASYNCHRONOUS = "import { readFile } from 'node:fs/promises';";
const ASYNCHRONOUS_READ = "try { text = await readFile(path, 'utf8'); }";

const room = mkdtempSync(join(tmpdir(), 'lock-truth-probe-'));
try {
  const copies = { 'the reference as it is': join(room, 'as-is'), 'the reference with its read made asynchronous': join(room, 'async') };
  for (const dir of Object.values(copies)) {
    cpSync(join(taskDir, 'ws'), dir, { recursive: true });
    cpSync(join(taskDir, 'reference'), dir, { recursive: true });
    for (const f of meta.truthTests) cpSync(join(taskDir, 'truth', f), join(dir, f));
  }
  const module = join(copies['the reference with its read made asynchronous'], MODULE);
  const text = readFileSync(module, 'utf8');
  if (!text.includes(SYNCHRONOUS) || !text.includes(SYNCHRONOUS_READ)) throw new Error('the reference no longer reads the file the way this probe changes it - update the probe, do not guess');
  writeFileSync(module, text.replace(SYNCHRONOUS, ASYNCHRONOUS).replace(SYNCHRONOUS_READ, ASYNCHRONOUS_READ));

  for (const [what, dir] of Object.entries(copies)) {
    const outcomes = { passed: 0, cut: 0, failed: 0 };
    const seen = [];
    for (let i = 0; i < times; i++) {
      const r = await runTestFiles(dir, meta.truthTests, { limitMs: LIMIT_MS });
      if (r.timedOut) { outcomes.cut++; seen.push(`cut at ${LIMIT_MS / 1000} s, ${verdictFromLog(r.log, null, meta.truthTests).truthPass} held-out test(s) done`); continue; }
      const v = verdictFromLog(r.log, null, meta.truthTests);
      if (v.outcome === 'pass') { outcomes.passed++; seen.push(`${v.truthPass}/${v.truthTotal}`); } else { outcomes.failed++; seen.push(`${v.truthPass}/${v.truthTotal}: ${v.failed.join('; ')}`); }
    }
    console.log(`${what}, the held-out test run ${times} time(s): passed ${outcomes.passed}, cut at the limit ${outcomes.cut}, failed ${outcomes.failed} - ${seen.join(' | ')}`);
  }
} finally {
  rmSync(room, { recursive: true, force: true });
}
