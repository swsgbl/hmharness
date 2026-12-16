// What the task's text did to the agent's own work, read from lock-text-census-2026-12-16.json - the bytes each
// null run of lock-being-rewritten left behind (its lock file, the test files it wrote), in the re-run under the
// protocol's third version (the text as it was) and in the one under the fourth (the text made neutral). The
// census was made by lock-text-census.mjs; no number here is typed by hand. A clock is "wound" when a test
// enables one and turns it by hand; the words alone are a mention.
//   node lock-text-written.mjs             prints the reading
//   node lock-text-written.mjs --check     and fails if a line of it is not in lock-text.md word for word
//   node lock-text-written.mjs --selftest  how the line of a launch is made, on a census made up for the test
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const n = (x) => x.toLocaleString('en-US');

/** One launch's runs as one line: how the lock files read, which of them mention a fake clock, which of the test files the agent wrote wind one, the turns against the cap, the passes and the tokens. */
export const lineOf = (runs, label) => {
  const locks = runs.map((r) => r.lock).filter(Boolean);
  const tests = runs.flatMap((r) => r.tests);
  const ofKind = (kind) => locks.filter((l) => l.readKind === kind).length;
  const mentionOnly = tests.filter((t) => t.mentions && !t.winds).length;
  const caps = [...new Set(runs.map((r) => r.maxTurns))];
  const cap = caps.length === 1 ? String(caps[0]) : caps.join('/');
  return `${label}:${runs.length} 次里锁文件同步读 ${ofKind('sync')} 次、回调式 ${ofKind('callback')} 次、异步读(Promise)${ofKind('promise')} 次${ofKind('mixed') ? `、混着读 ${ofKind('mixed')} 次` : ''};${locks.length} 个锁文件里提到假时钟的 ${locks.filter((l) => l.mentions).length} 个;自己写的测试文件 ${tests.length} 个,拨假时钟的 ${tests.filter((t) => t.winds).length} 个${mentionOnly ? `,提到而没有拨的 ${mentionOnly} 个` : ''};轮数 ${runs.map((r) => r.turns).join('、')}(题目写的上限 ${cap});通过 ${runs.filter((r) => r.passed === true).length} 次,到了题目时间上限的 ${runs.filter((r) => r.reason === 'timeout').length} 次;token ${n(runs.reduce((s, r) => s + (typeof r.tokens === 'number' ? r.tokens : 0), 0))}。`;
};

export const read = (census) => [
  '两次重跑留下的字节,同一台仪器读(`lock-text-census.mjs`;原始读数在 `lock-text-census-2026-12-16.json`):',
  lineOf(census.third.runs, '旧题面下的重跑(第 3 版)'),
  lineOf(census.fourth.runs, '中性题面下的重跑(第 4 版,这次)'),
];

if (process.argv.includes('--selftest')) {
  let wrong = 0;
  const expect = (got, want, what) => { const ok = got === want; if (!ok) wrong++; console.log(`${ok ? 'ok  ' : 'NOT AS EXPECTED  '}${what}${ok ? '' : `: got ${got}`}`); };
  const lock = (readKind, mentions) => ({ path: 'packages/web/src/lock-file.ts', kind: 'lock', chars: 10, readKind, winds: false, mentions, realWait: false });
  const test = (winds, mentions = winds) => ({ path: 'packages/web/src/__tests__/lock-file.test.ts', kind: 'test', chars: 10, readKind: null, winds, mentions, realWait: true });
  const run = (o) => ({ run: 0, passed: true, reason: 'final', tokens: 1000, durationMs: 1, turns: 6, maxTurns: 25, toolUses: 7, timedOut: false, lock: lock('sync', false), tests: [test(false)], ...o });
  // the fifth run is a fault: not judged, so passed is null - it is neither a pass nor a run at the time limit
  const runs = [run({}), run({ passed: false, reason: 'timeout', tokens: 2500, turns: 9, lock: lock('callback', true), tests: [test(false, true)] }), run({ lock: lock('promise', true), tests: [test(true), test(false)] }), run({ lock: lock('mixed', false), tests: [] }), run({ passed: null, reason: 'fault', tokens: 0, turns: 3 })];
  expect(lineOf(runs, '一次'), '一次:5 次里锁文件同步读 2 次、回调式 1 次、异步读(Promise)1 次、混着读 1 次;5 个锁文件里提到假时钟的 2 个;自己写的测试文件 5 个,拨假时钟的 1 个,提到而没有拨的 1 个;轮数 6、9、6、6、3(题目写的上限 25);通过 3 次,到了题目时间上限的 1 次;token 5,500。', 'five runs of every kind, summed, a fault among them');
  expect(lineOf([run({}), run({ maxTurns: 30 })], '一次'), '一次:2 次里锁文件同步读 2 次、回调式 0 次、异步读(Promise)0 次;2 个锁文件里提到假时钟的 0 个;自己写的测试文件 2 个,拨假时钟的 0 个;轮数 6、6(题目写的上限 25/30);通过 2 次,到了题目时间上限的 0 次;token 2,000。', 'two caps are both named');
  expect(lineOf([run({}), run({}), run({ lock: lock('promise', false) })], '一次'), '一次:3 次里锁文件同步读 2 次、回调式 0 次、异步读(Promise)1 次;3 个锁文件里提到假时钟的 0 个;自己写的测试文件 3 个,拨假时钟的 0 个;轮数 6、6、6(题目写的上限 25);通过 3 次,到了题目时间上限的 0 次;token 3,000。', 'the kinds are counted each on its own');
  expect(lineOf([], '一次'), '一次:0 次里锁文件同步读 0 次、回调式 0 次、异步读(Promise)0 次;0 个锁文件里提到假时钟的 0 个;自己写的测试文件 0 个,拨假时钟的 0 个;轮数 (题目写的上限 );通过 0 次,到了题目时间上限的 0 次;token 0。', 'no run at all still reads as zero');
  console.log(wrong ? `SELFTEST-NOT-OK (${wrong})` : 'SELFTEST-OK');
  process.exit(wrong ? 1 : 0);
}

const lines = read(JSON.parse(readFileSync(join(here, 'lock-text-census-2026-12-16.json'), 'utf8')));
if (process.argv.includes('--check')) {
  const page = readFileSync(join(here, 'lock-text.md'), 'utf8').replace(/\r\n/g, '\n');
  const missing = lines.filter((l) => l && !page.includes(l));
  for (const l of missing) console.log(`NOT IN lock-text.md: ${l}`);
  console.log(missing.length ? 'lock-text.md DIFFERS FROM THE RECORDS (written)' : `lock-text.md: ${lines.length} line(s) of the agents' own files read back from the census, each word for word`);
  process.exit(missing.length ? 1 : 0);
}
console.log(lines.join('\n'));
