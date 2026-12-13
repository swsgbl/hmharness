// The numbers of the addendum of stage 3.3 (2026-12-14): the sample size of
// the pre-registered evaluation, for an example null reading. Computed with
// the product's own code (packages/evolution/src/prereg.ts), under a fixed
// seed, so the same table comes back every time. The lines the README quotes
// are built here and looked for there as text.
//
// The example is an illustration, not a reading: no stage 0 has run. When one
// has, its own rates go on the command line and the table is recomputed
// before stage 1 starts, and that table - not this one - is the one that counts.
//
//   node --import tsx $D/prereg-power.mjs                 # the example table; the README's lines checked
//   node --import tsx $D/prereg-power.mjs <rates>         # a stage-0 reading: shrunk null pass rates, comma separated
//   node --import tsx $D/prereg-power.mjs --selftest
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PREREG_ALPHA, PREREG_DELTA, PREREG_HEADROOM_CONFIDENCE, PREREG_MAX_RUNS, PREREG_MIN_HEADROOM, PREREG_NULL_RUNS, PREREG_POWER, headroomVerdict, powerAt, runsNeeded } from '../../../../packages/evolution/src/prereg.ts';

const E = import.meta.dirname;
const SIMS = 20000;
/** The example: fifteen tasks, the null passing half of its runs on each. */
const EXAMPLE = Array.from({ length: 15 }, () => 0.5);

const pct1 = (x) => `${(x * 100).toFixed(1)}%`;
const pct0 = (x) => `${Math.round(x * 100)}%`;

export function table(rates = EXAMPLE, sims = SIMS) {
  const rows = [];
  for (let runs = 1; runs <= PREREG_MAX_RUNS; runs++) rows.push({ tasks: rates.length, runs, pairs: runs * rates.length, power: powerAt(rates, runs, PREREG_DELTA, sims) });
  return { rows, need: runsNeeded(rates, PREREG_DELTA, PREREG_POWER) };
}

/** The lines of the addendum that hold a number, as the files have them. */
export function linesOfTheAddendum() {
  const { rows, need } = table();
  const room = (passes, runs) => headroomVerdict(passes, runs);
  const a = room(45, 75), b = room(55, 75);
  return {
    rows, need, a, b,
    lines: [
      `效应定为 ${PREREG_DELTA * 100} 个百分点`,
      `单侧 ${PREREG_ALPHA}`,
      `功效目标 ${PREREG_POWER * 100}%`,
      `每题每臂至多 ${PREREG_MAX_RUNS} 次`,
      `空臂先跑 ${PREREG_NULL_RUNS} 次`,
      `余量下界不到 ${PREREG_MIN_HEADROOM * 100} 个百分点就不跑`,
      `空臂 75 次里通过 45 次（60%）：${PREREG_HEADROOM_CONFIDENCE * 100}% 置信上界 ${a.upperBound.toFixed(3)}，余量下界 ${a.headroom.toFixed(3)}，${a.enough ? '够' : '不够'}`,
      `空臂 75 次里通过 55 次（73%）：${PREREG_HEADROOM_CONFIDENCE * 100}% 置信上界 ${b.upperBound.toFixed(3)}，余量下界 ${b.headroom.toFixed(3)}，${b.enough ? '够' : '不够'}`,
      `15 道题、空臂通过率都是 50% 时，每题每臂要 ${need} 次（${need * 15} 对）才到 ${PREREG_POWER * 100}% 的功效`,
      ...rows.filter((r) => [1, 2, 3, 4, 5, 10].includes(r.runs)).map((r) => `| ${r.tasks} | 50% | ${r.runs} | ${r.pairs} | ${pct1(r.power)} |`),
    ],
  };
}

export function missingLines(readme, lines) {
  return lines.filter((line) => !readme.includes(line));
}

if (process.argv.includes('--selftest')) {
  const bad = [];
  const { lines, rows, need } = linesOfTheAddendum();
  const readme = readFileSync(resolve(E, 'README.md'), 'utf8');
  const missing = missingLines(readme, lines);
  if (missing.length) bad.push(...missing.map((l) => `README does not have: ${l}`));
  const at = (start) => lines.findIndex((l) => l.startsWith(start));
  for (const [what, i, move] of [
    ['a table row', at('| 15 | 50% | 4 |'), (l) => l.replace(`| ${need * 15} |`, `| ${need * 15 - 1} |`)],
    ['the runs needed', at('15 道题、空臂通过率都是 50% 时'), (l) => l.replace(`要 ${need} 次`, `要 ${need + 1} 次`)],
    ['a headroom bound', at('空臂 75 次里通过 45 次'), (l) => l.replace(/上界 [\d.]+/, (m) => `上界 ${(parseFloat(m.slice(3)) + 0.01).toFixed(3)}`)],
    ['a headroom verdict', at('空臂 75 次里通过 55 次'), (l) => l.replace(/，不够$/, '，够')],
  ]) {
    const moved = move(lines[i]);
    const changed = readme.replace(lines[i], moved);
    if (i < 0 || moved === lines[i] || changed === readme) bad.push(`the selftest does not move ${what}: ${lines[i]}`);
    else if (!missingLines(changed, [lines[i]]).length) bad.push(`a moved number is not seen in ${what}`);
  }
  // the instrument must see what it is for: the example must be one where a sample size exists and is the first over the target;
  // a reading with no room must find none; and power must rise from one run to the most
  const first = rows[0].power, last = rows.at(-1).power;
  if (!(need >= 1 && rows[need - 1].power >= PREREG_POWER && rows[need - 2].power < PREREG_POWER)) bad.push('the example does not have a sample size that is the first count over the target');
  if (!(last > first && last > PREREG_POWER)) bad.push(`power does not rise from ${pct1(first)} at one run to ${pct1(last)} at the most`);
  const ceiling = table(Array.from({ length: 15 }, () => 0.98));
  if (ceiling.need !== null) bad.push('a ceiling task set still finds a sample size');
  console.log(bad.length ? bad.join('\n') : `selftest ok: every check sees a number that moved, the example has a sample size that is the first over the target, a ceiling set has none, and all ${lines.length} lines are in the README`);
  process.exit(bad.length ? 1 : 0);
}

{
  const arg = process.argv.slice(2).filter((a) => a !== '--selftest')[0];
  if (arg) {
    const rates = arg.split(',').map(Number);
    if (!rates.length || rates.some((p) => !(p >= 0 && p <= 1))) { console.log('rates must be numbers from 0 to 1'); process.exit(2); }
    const { rows, need } = table(rates);
    console.log(`${rates.length} tasks; true effect ${PREREG_DELTA * 100} points on every task; one-sided ${PREREG_ALPHA}; ${SIMS} evaluations a cell`);
    for (const r of rows) console.log(`  runs ${String(r.runs).padStart(2)}  pairs ${String(r.pairs).padStart(4)}  power ${pct1(r.power)}`);
    console.log(need ? `runs needed for ${PREREG_POWER * 100}% power: ${need} (${need * rates.length} pairs)` : `no count up to ${PREREG_MAX_RUNS} reaches ${PREREG_POWER * 100}% power: this task set cannot show a ${PREREG_DELTA * 100}-point effect`);
    process.exit(0);
  }
  const { rows, need, lines } = linesOfTheAddendum();
  console.log(`example: 15 tasks, null pass rate 50% each; true effect ${PREREG_DELTA * 100} points on every task; one-sided ${PREREG_ALPHA}; ${SIMS} evaluations a cell`);
  console.log('  runs  pairs  power');
  for (const r of rows) console.log(`  ${String(r.runs).padStart(4)}  ${String(r.pairs).padStart(5)}  ${pct0(r.power)}`);
  console.log(`  runs needed for ${PREREG_POWER * 100}% power: ${need} (${need * 15} pairs)`);
  const missing = missingLines(readFileSync(resolve(E, 'README.md'), 'utf8'), lines);
  console.log(missing.length ? missing.map((l) => `README does not have: ${l}`).join('\n') : `all ${lines.length} lines are in the README, as the product's rule has them`);
  process.exit(missing.length ? 1 : 0);
}
