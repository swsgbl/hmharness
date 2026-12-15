// The room above the null arm (protocol section 4), read off the records of both rounds with the protocol's
// own code - and how much of it stands on one task. lock-being-rewritten's five null-arm runs all read the
// file asynchronously, and its held-out tests hang such an implementation (stage0-v2.md, "a task whose
// held-out tests prescribe synchronous reads"); no record is changed here. The lines say what the gate reads
// as recorded, under two other readings a reader will ask about, and what a re-run of the task could leave.
// No number typed by hand.
//   node --import tsx website/evidence/experiments/prereg-eval-2026-12-14/stage0-v2-room.mjs            the lines
//   node --import tsx website/evidence/experiments/prereg-eval-2026-12-14/stage0-v2-room.mjs --check    and fails if a line is not in stage0-v2.md word for word
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PREREG_MIN_HEADROOM, PREREG_NULL_RUNS, headroomVerdict } from '../../../../packages/evolution/src/prereg.ts';

const here = dirname(fileURLToPath(import.meta.url));
const data = JSON.parse(readFileSync(join(here, 'stage0-v2-runs-2026-12-15.json'), 'utf8'));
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

const MIN = PREREG_MIN_HEADROOM;
const TASK = 'lock-being-rewritten'; // its held-out tests hang an implementation that reads the file asynchronously
const RERUNS = PREREG_NULL_RUNS;

const all = headroomVerdict(total(readings, 'passes'), total(readings, 'runs'));
const same = data.verdict && Math.abs(data.verdict.headroom.upperBound - all.upperBound) < 1e-9 && data.verdict.headroom.enough === all.enough;
const lines = [];
lines.push(`余量:空臂合并通过 ${n(total(readings, 'passes'))} 次、有判定 ${n(total(readings, 'runs'))} 次(${pct(all.passRate, 2)}%),单侧 80% 置信上界 ${all.upperBound.toFixed(4)},余量 ${pct(all.headroom)} 个点${same ? '——与结论文件里的逐位一致' : '——与结论文件里的不一致'}。`);

const middle = readings.filter((t) => t.passes > 0 && t.passes < t.runs);
const m = headroomVerdict(total(middle, 'passes'), total(middle, 'runs'));
lines.push(`只看中间的 ${middle.length} 道:合并通过 ${n(total(middle, 'passes'))} 次、有判定 ${n(total(middle, 'runs'))} 次(${pct(m.passRate)}%),同一个算法,余量 ${pct(m.headroom)} 个点。协议不这么算——余量按全部的运行合并,天花板和地板都在里面(第 4 节);这一行只是给读者看天花板把它压低了多少,规矩不变。`);

// the same records, the task's runs that the judge cut at its time limit counted as passes
const cut = judged.filter((r) => r.task === TASK && r.judge?.reason === 'timed-out' && r.passed !== true).length;
const asPass = headroomVerdict(total(readings, 'passes') + cut, total(readings, 'runs'));
lines.push(`${TASK} 判为「判定超时」的 ${cut} 次运行若算通过:通过 ${n(total(readings, 'passes') + cut)} 次、有判定 ${n(total(readings, 'runs'))} 次(${pct(asPass.passRate, 2)}%),余量 ${pct(asPass.headroom)} 个点,${asPass.enough ? '够' : '不到'} ${pct(MIN, 0)} 个点。`);

// the same records, the task left out whole
const rest = readings.filter((t) => t.task !== TASK);
const without = headroomVerdict(total(rest, 'passes'), total(rest, 'runs'));
lines.push(`${TASK} 整道拿掉:通过 ${n(total(rest, 'passes'))} 次、有判定 ${n(total(rest, 'runs'))} 次(${pct(without.passRate, 2)}%),余量 ${pct(without.headroom)} 个点,${without.enough ? '够' : '不到'} ${pct(MIN, 0)} 个点——${without.enough ? '高出' : '低'} ${pct(Math.abs(without.headroom - MIN), 1)} 个点。`);

// the task re-run on a held-out test that does not hang an asynchronous read: its five old runs void, five new ones
let most = -1;
for (let k = 0; k <= RERUNS; k++) if (headroomVerdict(total(rest, 'passes') + k, total(rest, 'runs') + RERUNS).enough) most = k;
const atMost = headroomVerdict(total(rest, 'passes') + most, total(rest, 'runs') + RERUNS);
const oneMore = headroomVerdict(total(rest, 'passes') + most + 1, total(rest, 'runs') + RERUNS);
lines.push(`这道题修好之后空臂再跑 ${RERUNS} 次、旧的 ${readings.find((t) => t.task === TASK)?.runs ?? 0} 条作废:空臂至多通过 ${most} 次,${readings.length} 道合并的余量才够 ${pct(MIN, 0)} 个点——通过 ${most} 次是 ${pct(atMost.headroom)} 个点,${most + 1} 次是 ${pct(oneMore.headroom)} 个点。`);

if (process.argv.includes('--check')) {
  const page = readFileSync(join(here, 'stage0-v2.md'), 'utf8');
  const missing = lines.filter((l) => !page.includes(l));
  for (const l of missing) console.log(`NOT IN stage0-v2.md: ${l}`);
  console.log(missing.length ? 'stage0-v2.md DIFFERS FROM THE RECORDS (room)' : `stage0-v2.md: ${lines.length} room lines read back from the records, each word for word`);
  process.exit(missing.length ? 1 : 0);
}
console.log(lines.join('\n'));
