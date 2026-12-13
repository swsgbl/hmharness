// The numbers of the addendum of stage 3.2 (2026-12-14): the bench gate's error
// rate, measured before the first real candidate is judged by the rule. The
// decision and the number of runs are the product's own code
// (packages/evolution/src/paired.ts: pairedVerdict, benchRepeats); the sampling
// follows the gate's rule in evolve.ts. All of it runs over the pass-probability
// distribution of a real bench (bench-case-pass-frequency-2026-12-14.json,
// counts only), under a fixed seed, so the same table comes back every time.
// The lines the README quotes are built here and looked for there as text.
//
// Assumptions, written down next to the numbers they produce:
// - a case's per-run pass probability is what the baseline arm's history says,
//   with one pass and one failure added (passProbabilities);
// - runs are independent of each other, and the two arms differ only through
//   the scenario;
// - no run throws: in the product an arm with enough broken cases is "not a
//   measurement" and judges nothing, which this table does not model.
//
//   node --import tsx $D/paired-gate-sim.mjs               # the table; the README's lines checked
//   node --import tsx $D/paired-gate-sim.mjs --by-pairs    # the small-bench table behind the weak-gate note
//   node --import tsx $D/paired-gate-sim.mjs --selftest
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  GETS_THROUGH, MAX_REPEATS, MIN_PAIRED_TRIALS, MIN_REPEATS, REGRESSION_ALPHA, benchRepeats, pairedVerdict,
} from '../../../../packages/evolution/src/paired.ts';

const E = import.meta.dirname;
export const DISTRIBUTION = 'bench-case-pass-frequency-2026-12-14.json';

/** Per-run pass probability of each case: the baseline arm's pass frequency with one pass and one failure added - 94 runs cannot tell 100% from 97%. */
export function passProbabilities(file = DISTRIBUTION) {
  return JSON.parse(readFileSync(resolve(E, file), 'utf8')).cases.map((c) => (c.passed + 1) / (c.runs + 2));
}

export function rng(seed) { // mulberry32
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** What the candidate does to each case's pass probability. `i` is the case's place in this bench's draw, `n` the bench size. */
export const SCENARIOS = [
  { id: 'neutral', text: 'changes nothing', effect: (p) => p },
  { id: 'minus20', text: 'every case 20 pass points harder', effect: (p) => p - 0.2 },
  { id: 'minus10', text: 'every case 10 pass points harder', effect: (p) => p - 0.1 },
  { id: 'breaks2', text: 'breaks two cases outright', effect: (p, i) => (i < 2 ? 0 : p) },
  { id: 'breaksTenth', text: 'breaks a tenth of the cases outright', effect: (p, i, n) => (i < Math.max(1, Math.round(n / 10)) ? 0 : p) },
];

/** One bench under one scenario, judged by the paired rule and by the rule it replaces (a case passing under the baseline and failing under the candidate, or a lower pass rate). `order` is a working copy of the distribution: each bench draws its cases from it by a partial shuffle. */
export function oneBench(order, cases, repeats, effect, rand) {
  const base = {}, cand = {};
  let basePass = 0, candPass = 0, anyDown = false;
  const all = (runs) => runs.length === repeats && runs.every(Boolean);
  for (let i = 0; i < cases; i++) {
    const j = i + Math.floor(rand() * (order.length - i));
    [order[i], order[j]] = [order[j], order[i]];
    const p = order[i];
    const q = Math.max(0, Math.min(1, effect(p, i, cases)));
    // the gate's rule (evolve.ts, sampled): exactly `repeats` independent runs a case, in both arms
    const b = Array.from({ length: repeats }, () => rand() < p);
    const c = Array.from({ length: repeats }, () => rand() < q);
    const name = `c${i}`;
    base[name] = b;
    cand[name] = c;
    if (all(b)) basePass++;
    if (all(c)) candPass++;
    else if (all(b)) anyDown = true;
  }
  const verdict = pairedVerdict(base, cand);
  return { regression: verdict.regression, trials: verdict.trials, old: anyDown || candPass < basePass };
}

export function measure(P, cases, repeats, scenario, sims, seed) {
  const rand = rng(seed), order = P.slice();
  let rejected = 0, oldRejected = 0, trials = 0;
  for (let s = 0; s < sims; s++) {
    const bench = oneBench(order, cases, repeats, scenario.effect, rand);
    if (bench.regression) rejected++;
    if (bench.old) oldRejected++;
    trials += bench.trials;
  }
  return { id: scenario.id, cases, repeats, pairs: trials / sims, rejected: rejected / sims, oldRejected: oldRejected / sims };
}

/** The gate as it is configured for each bench size: repeats from benchRepeats, so `cases` cells of `repeats` runs a cell. */
export const SIZES = [10, 15, 20, 24, 30, 45, 60, 92];
export const SIMS = 20000;
export function grid(P = passProbabilities(), sims = SIMS) {
  return SIZES.map((cases) => {
    const repeats = benchRepeats(cases);
    return { cases, repeats, cells: SCENARIOS.map((sc, si) => measure(P, cases, repeats, sc, sims, 7919 * cases + 13 * si + 101)) };
  });
}

/** For the weak-gate note and the cost note. `byPairs`: what a bench gets at a given number of pairs, at two runs a case and at the most runs a case (a case makes exactly `repeats` pairs, so pairs = cases x runs). `runsSavedByStopping`: how many runs an arm made a case when it stopped at the first failure, the mean over the distribution. */
export const PAIR_SIZES = [1, 2, 3, 4, 5, 6, 8, 9, 10, 12, 15, 20, 24, 27, 30];
export function byPairs(P = passProbabilities(), sims = SIMS) {
  const out = [];
  for (const repeats of [MIN_REPEATS, MAX_REPEATS]) {
    for (const cases of PAIR_SIZES) {
      for (const [si, sc] of SCENARIOS.slice(0, 2).entries()) out.push(measure(P, cases, repeats, sc, sims, 104729 * cases + 17 * repeats + 13 * si + 7));
    }
  }
  return out;
}
export function runsSavedByStopping(P = passProbabilities()) {
  return [MIN_REPEATS, 3, MAX_REPEATS].map((repeats) => {
    const all = P.reduce((s, p) => s + repeats, 0);
    const stopped = P.reduce((s, p) => { let runs = 0; for (let j = 0; j < repeats; j++) runs += p ** j; return s + runs; }, 0);
    return { repeats, perArm: all, stoppedPerArm: stopped, more: all / stopped - 1 };
  });
}

const pct1 = (x) => `${(x * 100).toFixed(1)}%`;
const pct0 = (x) => `${Math.round(x * 100)}%`;

const byPairRows = process.argv.includes('--by-pairs') ? byPairs() : [];
if (process.argv.includes('--by-pairs')) {
  console.log(`a neutral candidate rejected, and one 20 pass points worse on every case let through, by pairs. ${SIMS} benches a cell, the real bench's distribution`);
  console.log('  runs a case  cases  pairs  neutral rejected  lets the -20 one through');
  for (const repeats of [MIN_REPEATS, MAX_REPEATS]) {
    for (const cases of PAIR_SIZES) {
      const pick = (id) => byPairRows.find((r) => r.cases === cases && r.repeats === repeats && r.id === id);
      console.log(`  ${String(repeats).padStart(12)}  ${String(cases).padStart(5)}  ${String(cases * repeats).padStart(5)}  ${pct1(pick('neutral').rejected).padStart(16)}  ${pct0(1 - pick('minus20').rejected).padStart(26)}`);
    }
  }
  console.log('runs an arm makes without the stop at the first failure, against with it (the mean over the distribution):');
  for (const r of runsSavedByStopping()) console.log(`  ${r.repeats} runs a case: ${r.perArm.toFixed(1)} against ${r.stoppedPerArm.toFixed(1)}, ${(r.more * 100).toFixed(1)}% more`);
  process.exit(0);
}

/** The gate's own words for a small bench (paired.ts, GETS_THROUGH), as the README says them. */
const ZH = {
  'almost always': '几乎每次', 'about 9 times in 10': '十次里约 9 次', 'about 3 times in 4': '四次里约 3 次', 'about 3 times in 5': '五次里约 3 次',
  'about 2 times in 5': '五次里约 2 次', 'about 1 time in 4': '四次里约 1 次', 'about 1 time in 5': '五次里约 1 次', 'about 1 time in 8': '八次里约 1 次',
};

/** The lines of the addendum of stage 3.2 that hold a number, as the files have them. */
export function linesOfTheAddendum() {
  const P = passProbabilities();
  const dist = JSON.parse(readFileSync(resolve(E, DISTRIBUTION), 'utf8'));
  const rows = grid(P);
  const cell = (row, id) => row.cells.find((x) => x.id === id);
  const neutral = rows.map((r) => cell(r, 'neutral').rejected);
  // the first pair count of every bracket of the weak-gate note, two runs a case, the same seeds as --by-pairs
  const small = GETS_THROUGH.map(([from, text]) => {
    const cases = Math.max(2, from) / 2;
    return { from, text, ...measure(P, cases, MIN_REPEATS, SCENARIOS[1], SIMS, 104729 * cases + 17 * MIN_REPEATS + 13 + 7) };
  });
  const cost = runsSavedByStopping(P);
  return {
    rows,
    small,
    cost,
    lines: [
      `单侧错误率 ${REGRESSION_ALPHA}`,
      `每题至少 ${MIN_REPEATS} 次、至多 ${MAX_REPEATS} 次`,
      `${MIN_PAIRED_TRIALS} 组配对`,
      `${dist.cases.length} 道训练题`,
      `${dist.gateRuns.before + dist.gateRuns.from} 次门禁运行`,
      `另有 ${dist.gateRuns.outagesLeftOut} 次中断的运行不计`,
      `${dist.cases.filter((c) => c.passed === c.runs).length} 道题基准臂每次都过，${dist.cases.filter((c) => c.passed === 0).length} 道题从没过`,
      `被拒 ${pct1(Math.min(...neutral))}–${pct1(Math.max(...neutral))}`,
      ...rows.map((row) => {
        const c = Object.fromEntries(row.cells.map((x) => [x.id, x]));
        return `| ${row.cases} | ${row.repeats} | ${row.cases * row.repeats} | ${pct1(c.neutral.rejected)} | ${pct0(c.neutral.oldRejected)} | ${pct0(c.minus20.rejected)} | ${pct0(c.minus10.rejected)} | ${pct0(c.breaksTenth.rejected)} | ${pct0(c.breaks2.rejected)} |`;
      }),
      ...small.map((s) => `| ${s.from} | ${pct0(1 - s.rejected)} | ${ZH[s.text]} |`),
      ...cost.map((r) => `${r.repeats} 次时多跑 ${pct1(r.more)}`),
    ],
  };
}

/** The lines the README does not have, as they are built here. */
export function missingLines(readme, lines) {
  return lines.filter((line) => !readme.includes(line));
}

if (process.argv.includes('--selftest')) {
  const bad = [];
  const { lines, rows } = linesOfTheAddendum();
  const readme = readFileSync(resolve(E, 'README.md'), 'utf8');
  const missing = missingLines(readme, lines);
  if (missing.length) bad.push(...missing.map((l) => `README does not have: ${l}`));
  // a number that moved must not be taken for the line as the README has it: in a table row, in the
  // neutral range, in a weak-gate line
  const at = (start) => lines.findIndex((l) => l.startsWith(start));
  for (const [what, i, move] of [
    ['a table row', at('| 92 | 2 | 184 |'), (l) => l.replace('| 3.', '| 4.')],
    ['the neutral range', at('被拒 '), (l) => l.replace('1.2%', '1.3%')],
    ['a weak-gate line', at('| 12 |'), (l) => l.replace('| 92%', '| 93%')],
  ]) {
    const moved = move(lines[i]);
    const changed = readme.replace(lines[i], moved);
    if (i < 0 || moved === lines[i] || changed === readme) bad.push(`the selftest does not move ${what}: ${lines[i]}`);
    else if (!missingLines(changed, [lines[i]]).length) bad.push(`a moved number is not seen in ${what}`);
  }
  // the two rules must not agree on a harmless candidate, or the table could not tell them apart
  const real = rows.at(-1).cells.find((x) => x.id === 'neutral');
  if (!(real.rejected <= REGRESSION_ALPHA && real.oldRejected >= 0.9)) bad.push(`the rules agree on the real bench: paired ${real.rejected}, old ${real.oldRejected}`);
  // the gate's own words for a small bench: the README's table is built from the product's, not from a copy
  for (const text of new Set(GETS_THROUGH.map(([, t]) => t))) if (!(text in ZH)) bad.push(`no README wording for the gate's words "${text}"`);
  console.log(bad.length ? bad.join('\n') : `selftest ok: every check sees a number that moved, the two rules do not agree, and all ${lines.length} lines are in the README`);
  process.exit(bad.length ? 1 : 0);
}

{
  const { lines, rows, small, cost } = linesOfTheAddendum();
  console.log(`one-sided alpha ${REGRESSION_ALPHA}; ${MIN_REPEATS}-${MAX_REPEATS} runs a case, ${MIN_PAIRED_TRIALS} pairs planned; ${passProbabilities().length} cases in the distribution; ${SIMS} benches a cell`);
  console.log('  cases runs  pairs | rejected: neutral (old rule)   -20    -10   breaks a tenth   breaks 2');
  for (const row of rows) {
    const c = Object.fromEntries(row.cells.map((x) => [x.id, x]));
    console.log(`  ${String(row.cases).padStart(5)} ${String(row.repeats).padStart(4)}  ${String(row.cases * row.repeats).padStart(5)} | ${pct1(c.neutral.rejected).padStart(9)} (${pct0(c.neutral.oldRejected).padStart(4)})   ${pct0(c.minus20.rejected).padStart(4)}  ${pct0(c.minus10.rejected).padStart(4)}   ${pct0(c.breaksTenth.rejected).padStart(6)}   ${pct0(c.breaks2.rejected).padStart(6)}`);
  }
  for (const s of small) console.log(`  ${String(s.from).padStart(5)} pairs, two runs a case: one 20 pass points worse gets through ${pct0(1 - s.rejected)} - the gate says "${s.text}"`);
  for (const r of cost) console.log(`  ${r.repeats} runs a case: ${r.perArm.toFixed(1)} runs an arm against ${r.stoppedPerArm.toFixed(1)} with the stop at the first failure, ${(r.more * 100).toFixed(1)}% more`);
  const missing = missingLines(readFileSync(resolve(E, 'README.md'), 'utf8'), lines);
  console.log(missing.length ? missing.map((l) => `README does not have: ${l}`).join('\n') : `all ${lines.length} lines are in the README, as the product's rule and the distribution have them`);
  process.exit(missing.length ? 1 : 0);
}
