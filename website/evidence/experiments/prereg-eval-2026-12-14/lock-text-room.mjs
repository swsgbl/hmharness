// The gate of the re-run of lock-being-rewritten, read with the protocol's own code off the records of
// lock-text-runs-2026-12-16.json - the reading the protocol's fourth version wrote down before the run
// (section 1), and what the run made of it. No number typed by hand.
//   node --import tsx website/evidence/experiments/prereg-eval-2026-12-14/lock-text-room.mjs            the lines
//   node --import tsx website/evidence/experiments/prereg-eval-2026-12-14/lock-text-room.mjs --check    and fails if a line is not in lock-text.md word for word
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PREREG_MIN_HEADROOM, PREREG_NULL_RUNS, headroomVerdict } from '../../../../packages/evolution/src/prereg.ts';

const here = dirname(fileURLToPath(import.meta.url));
const data = JSON.parse(readFileSync(join(here, 'lock-text-runs-2026-12-16.json'), 'utf8'));
const TASK = 'lock-being-rewritten'; // re-run as PR #93 and PR #98 fixed it; its five records of the third version are void too
const judged = (data.runs ?? []).filter((r) => r.stage === 0 && r.arm === 'control' && r.passed != null);
const carried = judged.filter((r) => r.task !== TASK);
const carriedPasses = carried.filter((r) => r.passed === true).length;
const own = judged.filter((r) => r.task === TASK);
const p = own.filter((r) => r.passed === true).length;

const MIN = PREREG_MIN_HEADROOM;
const pct = (x, d = 1) => (x * 100).toFixed(d);
const n = (x) => x.toLocaleString('en-US');

// the reading written before the run: the most passes of five that still leave the gate enough
let most = -1;
for (let k = 0; k <= PREREG_NULL_RUNS; k++) if (headroomVerdict(carriedPasses + k, carried.length + PREREG_NULL_RUNS).enough) most = k;
const atMost = headroomVerdict(carriedPasses + most, carried.length + PREREG_NULL_RUNS);
const oneMore = headroomVerdict(carriedPasses + most + 1, carried.length + PREREG_NULL_RUNS);
const lines = [];
lines.push(`门在重跑之前写下的读法(协议第 4 版第 1 节):空臂在这道题上至多通过 ${most} 次,24 道合并的余量才够 ${pct(MIN, 0)} 个点 - 通过 ${most} 次是 ${pct(atMost.headroom)} 个点,${most + 1} 次是 ${pct(oneMore.headroom)} 个点。`);

// what the run made of it
const all = headroomVerdict(carriedPasses + p, carried.length + own.length);
const h = data.verdict?.headroom;
const same = h && Math.abs(h.upperBound - all.upperBound) < 1e-9 && h.enough === all.enough;
lines.push(`这次空臂通过 ${p} 次(${own.length} 次有判定):24 道合并,通过 ${n(carriedPasses + p)} 次、有判定 ${n(carried.length + own.length)} 次(${pct(all.passRate, 2)}%),单侧 80% 置信上界 ${all.upperBound.toFixed(4)},余量 ${pct(all.headroom)} 个点 - ${all.enough ? '够' : '不到'} ${pct(MIN, 0)} 个点,与结论文件里的${same ? '逐位一致' : '不一致'}。`);
lines.push(`按写下的读法:p 是 ${p},${p <= most ? `不超过 ${most}` : `超过了 ${most}`} - 余量这道门${all.enough ? '过' : '不过'}。`);

if (process.argv.includes('--check')) {
  const page = readFileSync(join(here, 'lock-text.md'), 'utf8');
  const missing = lines.filter((l) => !page.includes(l));
  for (const l of missing) console.log(`NOT IN lock-text.md: ${l}`);
  console.log(missing.length ? 'lock-text.md DIFFERS FROM THE RECORDS (room)' : `lock-text.md: ${lines.length} room lines read back from the records, each word for word`);
  process.exit(missing.length ? 1 : 0);
}
console.log(lines.join('\n'));
