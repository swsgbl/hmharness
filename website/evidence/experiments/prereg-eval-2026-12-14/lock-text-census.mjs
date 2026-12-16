// lock-text-census.mjs - what each null run of lock-being-rewritten left behind, in two launches: the re-run
// under the protocol's third version (the task's held-out tests fixed, its text as it was) and the one under
// the fourth version (its text made neutral too). Read from the bytes in each run's folder - the lock file
// and the test files the agent wrote, found from its trace - and from the run record. No model is called and
// nothing is written outside the file named last.
//   node lock-text-census.mjs <third version dir> <fourth version dir> <out.json>
//   node lock-text-census.mjs --selftest   how a lock file's way of reading is told, on sources made up for the test
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [third, fourth, out] = process.argv.slice(2);
if (!process.argv.includes('--selftest') && (!third || !fourth || !out)) { console.error('usage: lock-text-census.mjs <third version dir> <fourth version dir> <out.json>'); process.exit(2); }
const TASK = 'lock-being-rewritten';
const text = (p) => readFileSync(p, 'utf8');
const WIND = /mock\.timers\.enable|useFakeTimers|\.tick\(/; // a clock wound: enabled and turned by hand
const MENTION = /mock\.timers|useFakeTimers|\.tick\(/; // the words, in code or in a comment
const REAL = /timers\/promises|await\s+new Promise|setTimeout\(/;
const count = (s, re) => (s.match(re) ?? []).length;

/** How the lock file reads: sync (readFileSync and nothing else), promise (readFile of node:fs/promises, or awaited), callback (readFile handed a function). */
export const readKindOf = (src) => {
  const sync = count(src, /readFileSync\s*\(/g);
  const awaited = count(src, /await\s+(?:[\w$]+\.)*readFile\s*\(/g);
  const then = count(src, /readFile\s*\([^)]*\)\s*\.then/g);
  const bare = count(src, /(?<![\w$])readFile\s*\(/g) - awaited - then;
  const promises = /node:fs\/promises|fsPromises|fs\.promises/.test(src);
  if (sync > 0 && awaited + then + bare === 0) return 'sync';
  // readFile of node:fs/promises is a promise wherever it is called from - awaited, or handed to a helper
  if (sync === 0 && promises) return 'promise';
  if (sync === 0 && bare > 0) return 'callback';
  return 'mixed';
};

if (process.argv.includes('--selftest')) {
  let wrong = 0;
  const expect = (got, want, what) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) wrong++; console.log(`${ok ? 'ok  ' : 'NOT AS EXPECTED  '}${what}: ${JSON.stringify(got)}${ok ? '' : ` (wanted ${JSON.stringify(want)})`}`); };
  expect(readKindOf("import { readFileSync } from 'node:fs';\ntext = readFileSync(path, 'utf8');"), 'sync', 'readFileSync and nothing else');
  expect(readKindOf("import { readFile } from 'node:fs/promises';\ntext = await readFile(path, 'utf8');"), 'promise', 'an awaited readFile of the promises module');
  expect(readKindOf("import { readFile } from 'node:fs/promises';\nreturn readLockFileWith(() => readFile(path, 'utf8'), attempts, gapMs);"), 'promise', "the promises readFile handed to a helper");
  expect(readKindOf("import { readFile } from 'node:fs';\nreadFile(path, 'utf8', (err, data) => {"), 'callback', 'a readFile handed a function');
  expect(readKindOf("import { readFileSync } from 'node:fs';\nimport { readFile } from 'node:fs/promises';\ntext = readFileSync(p);\ntext = await readFile(p);"), 'mixed', 'both ways in one file');
  expect(readKindOf("import { readFileSync } from 'node:fs';\nconst readFileAsync = promisify(readFileSync);\ntext = readFileSync(path, 'utf8');\ntext = await readFileAsync(path);"), 'sync', 'a sync read wrapped in a promise is still a sync read');
  expect(readKindOf("import { readFileSync } from 'node:fs';\nconst readFileAsync = promisify(readFileSync);\ntext = await readFileAsync(path);"), 'mixed', "a sync read only wrapped and called under another name: no read this recognises");
  expect(readKindOf(''), 'mixed', 'a file that reads nothing');
  expect([WIND.test('t.mock.timers.tick(20);'), WIND.test('test.mock.timers.enable({ apis: [\'setTimeout\'] });')], [true, true], 'a clock turned by hand is wound');
  expect([WIND.test(' * gap being scheduled on the global setTimeout so mock.timers can drive it).'), MENTION.test(' * gap being scheduled on the global setTimeout so mock.timers can drive it).')], [false, true], 'the words alone mention a clock and do not wind one');
  console.log(wrong ? `SELFTEST-NOT-OK (${wrong})` : 'SELFTEST-OK');
  process.exit(wrong ? 1 : 0);
}


const runsOf = (dir) => {
  const records = text(join(dir, 'out', 'runs.jsonl')).split('\n').filter(Boolean).map((l) => JSON.parse(l));
  return records
    .filter((r) => r.task === TASK && r.stage === 0 && r.arm === 'control')
    .sort((a, b) => a.run - b.run || a.attempt - b.attempt)
    .map((r) => {
      const at = join(dir, 'out', 'runs', `${TASK}--control--${r.run}--${r.attempt}`);
      const trace = text(join(at, 'trace.jsonl')).split('\n').filter(Boolean).map((l) => JSON.parse(l));
      const result = JSON.parse(text(join(at, 'result.json')));
      const written = [...new Set(trace.filter((e) => e.kind === 'tool_call' && (e.name === 'write_file' || e.name === 'edit_file')).map((e) => e.args?.path ?? '?'))];
      const files = written.map((w) => {
        const rel = w.replace(/\\/g, '/').replace(/^.*?\/ws\//, '');
        const kind = /[\\/]lock-file\.ts$/.test(rel) ? 'lock' : /__tests__|[\\/]tests[\\/]|[\\/]test\.[cm]?[jt]sx?$|\.test\.[cm]?[jt]sx?$/.test(rel) ? 'test' : 'other';
        let body = '';
        try { body = text(join(at, 'ws', rel)); } catch { /* named in the trace and not in the workspace: read as empty */ }
        return { path: rel, kind, chars: body.length, readKind: kind === 'lock' ? readKindOf(body) : null, winds: WIND.test(body), mentions: MENTION.test(body), realWait: REAL.test(body) };
      });
      return {
        run: r.run, passed: r.passed, reason: r.reason, tokens: r.tokens, durationMs: r.durationMs,
        turns: result.turns, maxTurns: result.maxTurns, toolUses: result.toolUses, timedOut: result.timedOut,
        lock: files.find((f) => f.kind === 'lock') ?? null,
        tests: files.filter((f) => f.kind === 'test'),
      };
    });
};

const bundle = {
  what: 'what each null run of lock-being-rewritten left behind, in the re-run of the third version and in the one of the fourth: the lock file and the test files the agent wrote (found from its trace), how the lock file reads, whether the bytes mention a fake clock or let real time pass, the turns against the declared cap, and the record of the run',
  third: { dir: 'an out directory outside every checkout on the run host (the INSTRUMENT text of lock-rerun names it)', runs: runsOf(third) },
  fourth: { dir: 'an out directory outside every checkout on the run host (the INSTRUMENT text of lock-text names it)', runs: runsOf(fourth) },
};
writeFileSync(out, JSON.stringify(bundle, null, 1) + '\n');
for (const name of ['third', 'fourth']) {
  const runs = bundle[name].runs;
  console.log(`${name}: ${runs.length} run(s); lock reads ${runs.map((r) => r.lock?.readKind).join('、')}; lock files mentioning a clock ${runs.filter((r) => r.lock?.mentions).length}; test files ${runs.reduce((s, r) => s + r.tests.length, 0)}, winding a clock ${runs.flatMap((r) => r.tests).filter((t) => t.winds).length}, mentioning one without winding ${runs.flatMap((r) => r.tests).filter((t) => t.mentions && !t.winds).length}; turns ${runs.map((r) => r.turns).join('、')}; passed ${runs.filter((r) => r.passed === true).length}; tokens ${runs.reduce((s, r) => s + r.tokens, 0)}`);
}
console.log(`written ${out}`);
