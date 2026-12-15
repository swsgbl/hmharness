// Stage 1's size and cost, read off stage 0's records (protocol §10: "after stage 0 has run, work the
// example scale out once more with the measured median tokens and publish it"). No number typed by hand.
//   node stage0-cost.mjs [dir]      (default: the directory this file sits in)
// Reads stage0-runs-2026-12-14.json only.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = process.argv[2] ?? dirname(fileURLToPath(import.meta.url));
const data = JSON.parse(readFileSync(join(here, 'stage0-runs-2026-12-14.json'), 'utf8'));
const all = data.runs;
const judged = all.filter((r) => r.stage === 0 && r.arm === 'control' && r.passed != null);
const faults = all.filter((r) => r.stage === 0 && r.arm === 'control' && r.fault !== undefined);
const tokens = (rs) => rs.reduce((s, r) => s + (typeof r.tokens === 'number' ? r.tokens : 0), 0);
const n = (x) => Math.round(x).toLocaleString('en-US');
const median = (xs) => { const a = [...xs].sort((x, y) => x - y); const m = a.length >> 1; return a.length ? (a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2) : null; };
if (!judged.length) { console.log('no judged run on record yet'); process.exit(0); }
const med = median(judged.map((r) => r.tokens));
// everything stage 0 spent, over the runs that were judged: what one judged run really cost, faults and void attempts included
const perJudged = tokens(all) / judged.length;
const faultShare = faults.length / judged.length;
const providerFaults = faults.filter((r) => r.fault !== 'instrument').length;
const lines = [];
lines.push(`阶段 0 实测:有判定的运行 ${judged.length} 次,每次中位 ${n(med)} token;连同故障与作废的尝试,一共花了 ${n(tokens(all))} token,摊到每次有判定的运行是 ${n(perJudged)} token;故障 ${faults.length} 次(供应商 ${providerFaults} 次、仪器 ${faults.length - providerFaults} 次;每 ${faultShare ? (1 / faultShare).toFixed(1) : '∞'} 次有判定的运行有 1 次)。`);
// the example scale of §10: 15 tasks, 4 runs each arm, 120 runs in stage 1
lines.push(`协议第 10 节的示例规模(阶段 1 每题每臂 4 次、15 道题、120 次运行)按实测重算:中位 ${n(med * 120)} token,按摊算 ${n(perJudged * 120)} token。`);
// time: what the records kept, and the wall clock from the plan file to the verdict file
const hours = (ms) => (ms / 3.6e6).toFixed(1);
const ran = all.reduce((s, r) => s + (typeof r.durationMs === 'number' ? r.durationMs : 0), 0);
const wall = data.endedAt && data.plan?.written ? Date.parse(data.endedAt) - Date.parse(data.plan.written) : null;
lines.push(`时长:记录在案的 ${all.length} 次尝试(有判定的与出故障的)合计 ${hours(ran)} 小时${wall > 0 ? `;从计划文件写下到结论文件写出,墙上时钟 ${hours(wall)} 小时(含守卫的暂停、仪器停下与重启之间的等待)` : ''}。发跑前本目录 README 的估计是 75 次约 2200 万 token、约 5.5 小时。`);
const v = data.verdict;
if (v && v.verdict === 'run' && v.runs) {
  const runs = v.kept.length * v.runs * 2;
  // the spread figure already carries what the faults and the retakes of stage 0 spent
  lines.push(`按这次结论的阶段 1:${v.kept.length} 道题、每题每臂 ${v.runs} 次,共 ${runs} 次运行;按中位 ${n(med * runs)} token,按摊算(故障与重取按阶段 0 的比例)${n(perJudged * runs)} token。`);
} else {
  lines.push(`这次结论不是「跑阶段 1」(${v ? v.verdict : '还没有结论'}),阶段 1 的规模没有算。`);
}
// the nine tasks added under protocol v2 (docs/research/prereg-eval-protocol-v2-2026-12-15.md):
// five null runs each, costed at what this stage 0 measured - per judged run, and spread over the faults
const NEW_TASKS = 9;
const NEW_RUNS = NEW_TASKS * 5;
const medMs = median(judged.map((r) => r.durationMs).filter((x) => typeof x === 'number'));
const longRuns = judged.filter((r) => typeof r.durationMs === 'number' && r.durationMs >= 1_500_000).length;
lines.push(`按同样的实测,给协议第 2 版新增的九道题的阶段 0 估一估(每道空臂 5 次,共 ${NEW_RUNS} 次):按中位 ${n(med * NEW_RUNS)} token,按摊算 ${n(perJudged * NEW_RUNS)} token;时长按每次的中位 ${(medMs / 60000).toFixed(1)} 分钟算是 ${(medMs * NEW_RUNS / 3.6e6).toFixed(1)} 小时——到了题目时间上限的运行会把它拉长(这一轮 ${longRuns} 次用到了 25 分钟以上)。`);
console.log(lines.join('\n'));
