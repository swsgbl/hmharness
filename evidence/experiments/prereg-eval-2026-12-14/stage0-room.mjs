// The room above the null arm (protocol section 4), read off the records with the protocol's own code -
// and what the nine tasks of the protocol's second version would have to leave for the room over the
// twenty-four to reach thirty points. No number typed by hand.
//   node --import tsx website/evidence/experiments/prereg-eval-2026-12-14/stage0-room.mjs            the lines
//   node --import tsx website/evidence/experiments/prereg-eval-2026-12-14/stage0-room.mjs --check    and fails if a line is not in stage0.md word for word
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PREREG_MIN_HEADROOM, headroomVerdict } from '../../../../packages/evolution/src/prereg.ts';

const here = dirname(fileURLToPath(import.meta.url));
const data = JSON.parse(readFileSync(join(here, 'stage0-runs-2026-12-14.json'), 'utf8'));
const judged = (data.runs ?? []).filter((r) => r.stage === 0 && r.arm === 'control' && r.passed != null);
const by = new Map();
for (const r of judged) {
  const t = by.get(r.task) ?? { task: r.task, passes: 0, runs: 0 };
  t.runs++; if (r.passed === true) t.passes++;
  by.set(r.task, t);
}
const readings = [...by.values()].sort((a, b) => a.task.localeCompare(b.task));
const total = (rs, k) => rs.reduce((n, t) => n + t[k], 0);
const pct = (x, d = 1) => (x * 100).toFixed(d);
const n = (x) => x.toLocaleString('en-US');

// the protocol's second version: nine tasks added, five null runs each
const NEW_RUNS = 45;
const MIN = PREREG_MIN_HEADROOM;

const all = headroomVerdict(total(readings, 'passes'), total(readings, 'runs'));
const same = data.verdict && Math.abs(data.verdict.headroom.upperBound - all.upperBound) < 1e-9 && data.verdict.headroom.enough === all.enough;
const lines = [];
lines.push(`余量:空臂合并通过 ${n(total(readings, 'passes'))} 次、有判定 ${n(total(readings, 'runs'))} 次(${pct(all.passRate, 2)}%),单侧 80% 置信上界 ${all.upperBound.toFixed(4)},余量 ${pct(all.headroom)} 个点${same ? '——与结论文件里的逐位一致' : '——与结论文件里的不一致'}。`);

const middle = readings.filter((t) => t.passes > 0 && t.passes < t.runs);
const m = headroomVerdict(total(middle, 'passes'), total(middle, 'runs'));
lines.push(`只看中间的 ${middle.length} 道:合并通过 ${n(total(middle, 'passes'))} 次、有判定 ${n(total(middle, 'runs'))} 次(${pct(m.passRate)}%),同一个算法,余量 ${pct(m.headroom)} 个点。协议不这么算——余量按全部的运行合并,天花板和地板都在里面(第 4 节);这一行只是给读者看天花板把它压低了多少,规矩不变。`);

let most = -1;
for (let k = 0; k <= NEW_RUNS; k++) if (headroomVerdict(total(readings, 'passes') + k, total(readings, 'runs') + NEW_RUNS).enough) most = k;
const atMost = headroomVerdict(total(readings, 'passes') + most, total(readings, 'runs') + NEW_RUNS);
const oneMore = headroomVerdict(total(readings, 'passes') + most + 1, total(readings, 'runs') + NEW_RUNS);
lines.push(`新增的九道(空臂各 5 次,共 ${NEW_RUNS} 次)至多通过 ${most} 次(${pct(most / NEW_RUNS)}%),${readings.length + 9} 道合并的余量才够 ${pct(MIN, 0)} 个点:通过 ${most} 次是 ${pct(atMost.headroom)} 个点,${most + 1} 次是 ${pct(oneMore.headroom)} 个点。这是按这次的读数算的,旧 ${readings.length} 道的读数原样并进去(协议第 2 版第 1 节)。`);

if (process.argv.includes('--check')) {
  const page = readFileSync(join(here, 'stage0.md'), 'utf8');
  const missing = lines.filter((l) => !page.includes(l));
  for (const l of missing) console.log(`NOT IN stage0.md: ${l}`);
  console.log(missing.length ? 'stage0.md DIFFERS FROM THE RECORDS (room)' : `stage0.md: ${lines.length} room lines read back from the records, each word for word`);
  process.exit(missing.length ? 1 : 0);
}
console.log(lines.join('\n'));
