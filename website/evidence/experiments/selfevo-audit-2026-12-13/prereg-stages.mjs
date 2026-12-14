// The numbers of the addendum of stage 3.4 (2026-12-14): what stage 0 says
// when every task's null reading is the same, and what a whole evaluation
// reads like on records that are written down. An illustration, not a run -
// no stage 0 has run. Computed with the product's own code
// (packages/evolution/src/prereg-run.ts), under a fixed seed, so the same
// lines come back every time; the lines the README quotes are built here and
// looked for there as text.
//
//   node --import tsx $D/prereg-stages.mts            # the table and the example; the README's lines checked
//   node --import tsx $D/prereg-stages.mts --selftest
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { readEvaluation, reconcile, stage0 } from '../../../../packages/evolution/src/prereg-run.ts';
import { PREREG_NULL_RUNS, PREREG_POWER } from '../../../../packages/evolution/src/prereg.ts';

const E = import.meta.dirname;
/** The example: twelve tasks, five stage 0 runs each, the null passing two. */
const EXAMPLE_TASKS = 12;
const SEED = 5;

const pct1 = (x) => `${(x * 100).toFixed(1)}%`;

/** Stage 0 on task sets where every task reads k of PREREG_NULL_RUNS. */
export function stageTable() {
  const rows = [];
  for (const tasks of [10, 12, 15]) {
    for (let k = 1; k < PREREG_NULL_RUNS; k++) {
      const s = stage0(Array.from({ length: tasks }, (_, i) => ({ task: `t${i}`, passes: k, runs: PREREG_NULL_RUNS })));
      rows.push({ tasks, k, passRate: s.headroom.passRate, headroom: s.headroom.headroom, verdict: s.verdict, runs: s.runs });
    }
  }
  return rows;
}

const rowLine = (r) => `| ${r.tasks} | ${r.k}/${PREREG_NULL_RUNS} | ${Math.round(r.passRate * 100)}% | ${r.verdict === 'run' ? `跑，每题每臂 ${r.runs} 次` : `不跑（余量下界 ${(r.headroom * 100).toFixed(1)} 个点）`} |`;

/** A written-down evaluation: `runs` pairs on every task; the first `better` tasks have
 *  one pair go the evolved arm's way and nothing goes against it; a run that passed
 *  cost the evolved arm 100 tokens and the control arm 200. */
export function exampleRecords(tasks, runs, better) {
  return Array.from({ length: tasks }, (_, i) => Array.from({ length: runs }, (_, j) => [
    { task: `t${i}`, run: j, arm: 'evolved', passed: true, tokens: 100 },
    { task: `t${i}`, run: j, arm: 'control', passed: !(i < better && j === 0), tokens: i < better && j === 0 ? 999 : 200 },
  ]).flat()).flat();
}

export function example() {
  const readings = Array.from({ length: EXAMPLE_TASKS }, (_, i) => ({ task: `t${i}`, passes: 2, runs: PREREG_NULL_RUNS }));
  const first = stage0(readings);
  const runs = exampleRecords(EXAMPLE_TASKS, first.runs, 7);
  const report = readEvaluation({ stage0: readings, runs, seed: SEED });
  return { first, runs, report, again: reconcile(report, runs) };
}

/** The lines of the addendum that hold a number, as the files have them. */
export function linesOfTheAddendum() {
  const rows = stageTable();
  const { first, report, again } = example();
  const e = report.effect, c = report.cost;
  return {
    rows, first, report, again,
    lines: [
      ...rows.map(rowLine),
      `示例记录（写定的，不是跑出来的）：${EXAMPLE_TASKS} 道题，阶段 0 读数都是 2/5 → 每题每臂 ${first.runs} 次；7 对偏向进化臂、0 对相反 → 判定 ${report.primary.verdict}，p = ${report.primary.benefit.toFixed(4)}`,
      `通过率：进化臂 ${pct1(e.evolvedRate)}，空臂 ${pct1(e.controlRate)}，差 ${pct1(e.difference)}，按任务整群重抽的 95% 区间 ${e.interval.low.toFixed(3)}–${e.interval.high.toFixed(3)}`,
      `成功运行的中位 token：进化臂 ${c.evolvedMedian}，空臂 ${c.controlMedian}，比值 ${c.ratio.toFixed(1)}`,
      `第二遍点数：${again.length ? '对不上' : '与报告一致'}`,
    ],
  };
}

export function missingLines(readme, lines) {
  return lines.filter((line) => !readme.includes(line));
}

if (process.argv.includes('--selftest')) {
  const bad = [];
  const { lines, rows, report, again, first } = linesOfTheAddendum();
  const readme = readFileSync(resolve(E, 'README.md'), 'utf8');
  const missing = missingLines(readme, lines);
  if (missing.length) bad.push(...missing.map((l) => `README does not have: ${l}`));
  const at = (start) => lines.findIndex((l) => l.startsWith(start));
  const power = (name, i, move) => {
    const moved = move(lines[i]);
    const changed = readme.replace(lines[i], moved);
    if (i < 0 || moved === lines[i] || changed === readme) bad.push(`the selftest does not move ${name}: ${lines[i]}`);
    else if (!missingLines(changed, [lines[i]]).length) bad.push(`a moved number is not seen in ${name}`);
  };
  const i0 = at('| 10 | 1/5');
  power('a row of the table', i0, (l) => l.replace(`每题每臂 ${rows[0].runs} 次`, `每题每臂 ${rows[0].runs + 1} 次`));
  power('the runs of the example', at('示例记录'), (l) => l.replace(`每题每臂 ${first.runs} 次`, `每题每臂 ${first.runs + 1} 次`));
  power('the p of the example', at('示例记录'), (l) => l.replace(/p = [\d.]+/, (m) => `p = ${(parseFloat(m.slice(4)) + 0.01).toFixed(4)}`));
  power('the difference', at('通过率：'), (l) => l.replace(/差 [\d.]+%/, (m) => `差 ${(parseFloat(m.slice(2)) + 1).toFixed(1)}%`));
  power('the interval', at('通过率：'), (l) => l.replace(/区间 [\d.]+–[\d.]+/, '区间 0.000–1.000'));
  power('the cost ratio', at('成功运行的中位 token'), (l) => l.replace(/比值 [\d.]+/, (m) => `比值 ${(parseFloat(m.slice(3)) * 2).toFixed(1)}`));
  power('the second count', at('第二遍点数'), (l) => l.replace('与报告一致', '对不上'));
  // the instrument must see what it is for
  if (!(rows.length === 12 && rows.filter((r) => r.verdict === 'run').length === 9 && rows.filter((r) => r.verdict === 'no-room').length === 3)) bad.push('the table is not three task counts by four readings, with the 4/5 rows refused for room');
  const falling = rows.filter((r) => r.verdict === 'run');
  if (!(falling[0].runs > falling.at(-1).runs)) bad.push('the sample size does not fall as the null passes more');
  if (!(report.primary.verdict === 'better' && again.length === 0)) bad.push('the example does not read as better with a second count that agrees');
  // a negative control: three pairs the evolved arm's way do not decide anything
  const fewer = exampleRecords(EXAMPLE_TASKS, first.runs, 3);
  const readings = Array.from({ length: EXAMPLE_TASKS }, (_, i) => ({ task: `t${i}`, passes: 2, runs: PREREG_NULL_RUNS }));
  if (readEvaluation({ stage0: readings, runs: fewer, seed: SEED }).primary.verdict !== 'nothing-shown') bad.push('three better pairs still read as better');
  if (reconcile({ ...report, primary: { ...report.primary, better: 8 } }, exampleRecords(EXAMPLE_TASKS, first.runs, 7)).length === 0) bad.push('a moved count reconciles');
  console.log(bad.length ? bad.join('\n') : `selftest ok: every check sees a number that moved, the table is as the rule has it, the example reads as better with a second count that agrees, and all ${lines.length} lines are in the README`);
  process.exit(bad.length ? 1 : 0);
}

{
  const { lines, report } = linesOfTheAddendum();
  for (const l of lines) console.log(l);
  console.log(`power wanted ${PREREG_POWER * 100}%; seed ${SEED}; the effect's interval and the cost's stand on ${report.effect.pairs} pairs`);
  const missing = missingLines(readFileSync(resolve(E, 'README.md'), 'utf8'), lines);
  console.log(missing.length ? missing.map((l) => `README does not have: ${l}`).join('\n') : `all ${lines.length} lines are in the README, as the product's rule has them`);
  process.exit(missing.length ? 1 : 0);
}
