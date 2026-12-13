// The numbers of the addendum of stage 3.2's third part (2026-12-14): the
// canary trial's error rates and what it can see, next to the rule it
// replaces. Measured with the product's own decision code
// (packages/evolution/src/trial.ts: assessTrial), under a fixed seed, so the
// same table comes back every time. The lines the README quotes are built
// here and looked for there as text.
//
// Assumptions, written down next to the numbers they produce:
// - a session record that says what its trajectory showed is exposed to the
//   canary with probability 0.2 (sessionGetsCanary's share), independently of
//   every other record;
// - in a control record the failure mode occurs with probability p0, in an
//   exposed one with p0 + delta;
// - the impact loop looks after EVERY record: the most it can ever look. It
//   runs every few sessions in fact (autoEvolveEvery, 3 by default), which
//   only moves a look a few records later;
// - no long stop: every trial here gathers its records. The long stop is a
//   rule about a home's usage, not about the test.
//
// Three rules on the same records:
// - TRIAL: the product's. Every look taken is kept, so between two looks
//   nothing is decided.
// - UNKEPT: the same decision code with nothing kept of the looks - read
//   after every record, at the level of the highest look the records have
//   reached. That is what the trial would be without its record, and it is
//   measured to show why the record is there.
// - OLD RULE: "ten points apart, eight records on a side", the rule the trial
//   replaces, read after every record; a skill that shows nothing stays.
//
//   node --import tsx $D/canary-trial-sim.mjs               # the table; the README's lines checked
//   node --import tsx $D/canary-trial-sim.mjs --selftest
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { TRIAL_BENEFIT_ALPHA, TRIAL_CONTROL_MIN, TRIAL_HARM_ALPHA, TRIAL_LOOKS, TRIAL_LONG_STOP_DAYS, assessTrial } from '../../../../packages/evolution/src/trial.ts';

const E = import.meta.dirname;
const SIMS = Number(process.env.TRIAL_SIMS) || 20000;
const UNKEPT_SIMS = Number(process.env.TRIAL_UNKEPT_SIMS) || 5000;
const EXPOSED_SHARE = 0.2;
const LAST = TRIAL_LOOKS.at(-1);
const clamp = (p) => Math.max(0, Math.min(1, p));

export function rng(seed) { // mulberry32
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** One record arrives: exposed to the canary or not, the mode occurred in it or not. */
function oneRecord(p0, pExposed, rand) {
  if (rand() < EXPOSED_SHARE) return { exposed: 1, control: 0, hitExposed: rand() < pExposed ? 1 : 0, hitControl: 0 };
  return { exposed: 0, control: 1, hitExposed: 0, hitControl: rand() < p0 ? 1 : 0 };
}

const side = (sessions, withMode) => ({ sessions, withMode });

/** One trial from seating to its end, the impact loop looking after every record. */
export function oneTrial(p0, delta, rand) {
  const pExposed = clamp(p0 + delta);
  let exposed = 0, control = 0, hitExposed = 0, hitControl = 0;
  const looks = [];
  for (;;) {
    const r = oneRecord(p0, pExposed, rand);
    exposed += r.exposed; control += r.control; hitExposed += r.hitExposed; hitControl += r.hitControl;
    const { verdict, taken } = assessTrial({ failureMode: 'm', exposed: side(exposed, hitExposed), control: side(control, hitControl), looks, seatedDaysAgo: 0 });
    if (verdict.state !== 'wait') return verdict;
    if (taken) looks.push(taken);
  }
}

const filler = () => ({ state: 'wait', look: 1, benefit: 1, harm: 1, reason: '', at: new Date().toISOString(), exposed: side(0, 0), control: side(0, 0) });

/** The same decision code with nothing kept of the looks: read after every
 *  record at the level of the highest look the records have reached. With
 *  one look less than reached in the record, the code takes "the next look"
 *  here and now - every time. */
export function unkeptTrial(p0, delta, rand) {
  const pExposed = clamp(p0 + delta);
  let exposed = 0, control = 0, hitExposed = 0, hitControl = 0;
  for (;;) {
    const r = oneRecord(p0, pExposed, rand);
    exposed += r.exposed; control += r.control; hitExposed += r.hitExposed; hitControl += r.hitControl;
    const reached = TRIAL_LOOKS.filter((n) => n <= exposed).length;
    if (reached === 0 || control < TRIAL_CONTROL_MIN) continue;
    const verdict = assessTrial({ failureMode: 'm', exposed: side(exposed, hitExposed), control: side(control, hitControl), looks: Array.from({ length: reached - 1 }, filler), seatedDaysAgo: 0 }).verdict;
    if (verdict.state !== 'wait') return verdict;
  }
}

/** The rule the trial replaces, on the same kind of records: "ten points apart, eight records on a side", read after every record up to the trial's last look. A skill that shows nothing stays in the slot. */
export function oldRule(p0, delta, rand) {
  const pExposed = clamp(p0 + delta);
  let exposed = 0, control = 0, hitExposed = 0, hitControl = 0;
  while (exposed < LAST) {
    const r = oneRecord(p0, pExposed, rand);
    exposed += r.exposed; control += r.control; hitExposed += r.hitExposed; hitControl += r.hitControl;
    if (exposed < 8 || control < 8) continue;
    const e = hitExposed / exposed, c = hitControl / control;
    if (c - e >= 0.1) return 'promote';
    if (e - c >= 0.1) return 'retire';
  }
  return 'stays';
}

const seed = (p0, delta) => 7919 + Math.round(p0 * 1000) * 17 + Math.round(delta * 1000) * 101;

export function measure(p0, delta, sims = SIMS) {
  const rand = rng(seed(p0, delta));
  const trial = { promote: 0, retire: 0, keep: 0 };
  const old = { promote: 0, retire: 0, stays: 0 };
  for (let s = 0; s < sims; s++) {
    trial[oneTrial(p0, delta, rand).state]++;
    old[oldRule(p0, delta, rand)]++;
  }
  return {
    p0, delta,
    promote: trial.promote / sims, retire: trial.retire / sims, keep: trial.keep / sims,
    oldPromote: old.promote / sims, oldRetire: old.retire / sims,
  };
}

/** The unkept reading of the same tests, with a skill that changes nothing. */
export function measureUnkept(p0, sims = UNKEPT_SIMS) {
  const rand = rng(seed(p0, 0) + 1);
  const out = { promote: 0, retire: 0, keep: 0 };
  for (let s = 0; s < sims; s++) out[unkeptTrial(p0, 0, rand).state]++;
  return { p0, promote: out.promote / sims, retire: out.retire / sims, keep: out.keep / sims };
}

const pct1 = (x) => `${(x * 100).toFixed(1)}%`;
const pct0 = (x) => `${Math.round(x * 100)}%`;
const signed = (d) => (d > 0 ? '+' : d < 0 ? '−' : '') + Math.abs(d * 100).toFixed(0);
const P0 = [0.15, 0.30];
const DELTAS = [0, -0.05, -0.10, -0.15, -0.20, 0.05, 0.10, 0.15];

export function table() {
  return P0.flatMap((p0) => DELTAS.map((delta) => measure(p0, delta)));
}

/** The lines of the addendum that hold a number, as the files have them. */
export function linesOfTheAddendum() {
  const rows = table();
  const unkept = P0.map((p0) => measureUnkept(p0));
  const at = (p0, delta) => rows.find((r) => r.p0 === p0 && Math.abs(r.delta - delta) < 1e-9);
  // a wrong promotion, a wrong retirement: only a skill that changes nothing can get one
  const none = rows.filter((r) => r.delta === 0);
  const both = (xs) => `${pct1(Math.min(...xs))}–${pct1(Math.max(...xs))}`;
  return {
    rows, unkept,
    lines: [
      `最多 ${TRIAL_LOOKS.length} 次看：${TRIAL_LOOKS.join('、')} 条实验组记录`,
      `对照组至少 ${TRIAL_CONTROL_MIN} 条`,
      `${TRIAL_LONG_STOP_DAYS} 天`,
      `合计 ${(TRIAL_BENEFIT_ALPHA.reduce((a, b) => a + b, 0) * 100).toFixed(1)}%`,
      `合计 ${(TRIAL_HARM_ALPHA.reduce((a, b) => a + b, 0) * 100).toFixed(1)}%`,
      `依次是 ${TRIAL_BENEFIT_ALPHA.join('、')}`,
      `每一看都是 ${TRIAL_HARM_ALPHA[0]}`,
      `误晋升 ${both(none.map((n) => n.promote))}，误退休 ${both(none.map((n) => n.retire))}`,
      `不记看过哪几次的话，同一套检验每来一条记录读一次：误晋升 ${both(unkept.map((u) => u.promote))}，误退休 ${both(unkept.map((u) => u.retire))}`,
      `旧规则在同样的记录上误晋升 ${both(none.map((n) => n.oldPromote))}，误退休 ${both(none.map((n) => n.oldRetire))}`,
      `降 20 个点的候选${pct0(at(0.30, -0.20).promote)}被晋升，降 15 个点 ${pct0(at(0.30, -0.15).promote)}，降 10 个点 ${pct0(at(0.30, -0.10).promote)}，降 5 个点 ${pct0(at(0.30, -0.05).promote)}`,
      `多 10 个点的${pct0(at(0.30, 0.10).retire)}被退休`,
      ...rows.map((r) => `| ${(r.p0 * 100).toFixed(0)}% | ${signed(r.delta)} | ${pct1(r.promote)} | ${pct1(r.retire)} | ${pct0(r.keep)} | ${pct1(r.oldPromote)} | ${pct1(r.oldRetire)} |`),
    ],
  };
}

export function missingLines(readme, lines) {
  return lines.filter((line) => !readme.includes(line));
}

if (process.argv.includes('--selftest')) {
  const bad = [];
  const { lines, rows, unkept } = linesOfTheAddendum();
  const readme = readFileSync(resolve(E, 'README.md'), 'utf8');
  const missing = missingLines(readme, lines);
  if (missing.length) bad.push(...missing.map((l) => `README does not have: ${l}`));
  const at = (start) => lines.findIndex((l) => l.startsWith(start));
  for (const [what, i, move] of [
    ['a table row', at('| 30% | −15 |'), (l) => l.replace('| 9', '| 8')],
    ['the wrong-promotion range', at('误晋升 '), (l) => l.replace(/[\d.]+%/, (m) => `${(parseFloat(m) + 1).toFixed(1)}%`)],
    ['the unkept range', at('不记看过哪几次的话'), (l) => l.replace(/：误晋升 [\d.]+%/, (m) => m.replace(/[\d.]+%/, (n) => `${(parseFloat(n) + 10).toFixed(1)}%`))],
    ['an old-rule figure', at('旧规则在同样的记录上'), (l) => l.replace(/[\d.]+%$/, (m) => `${(parseFloat(m) - 10).toFixed(1)}%`)],
  ]) {
    const moved = move(lines[i]);
    const changed = readme.replace(lines[i], moved);
    if (i < 0 || moved === lines[i] || changed === readme) bad.push(`the selftest does not move ${what}: ${lines[i]}`);
    else if (!missingLines(changed, [lines[i]]).length) bad.push(`a moved number is not seen in ${what}`);
  }
  // the instrument must see what it is for: under no effect the trial promotes
  // and retires almost nothing while the old rule did both about half the
  // time; the same tests with no record of the looks are wrong clearly more
  // often than the trial, on both sides and at both rates (1.3: what the
  // README calls "about twice" must at least be clearly more); a great
  // benefit is promoted
  const none = rows.filter((r) => r.delta === 0);
  const great = rows.filter((r) => r.delta === -0.20);
  const level = TRIAL_BENEFIT_ALPHA.reduce((a, b) => a + b, 0);
  if (!(none.every((r) => r.promote <= level + 0.005 && r.retire <= level + 0.005 && r.oldPromote > 0.3 && r.oldRetire > 0.3))) bad.push('the table does not tell the trial from the old rule on a harmless skill');
  for (const u of unkept) {
    const kept = none.find((r) => r.p0 === u.p0);
    if (!(u.promote > kept.promote * 1.3 && u.retire > kept.retire * 1.3)) bad.push(`the table does not show that a reading with no record gets a harmless skill wrong more often at ${(u.p0 * 100).toFixed(0)}%: the trial ${pct1(kept.promote)} / ${pct1(kept.retire)}, unkept ${pct1(u.promote)} / ${pct1(u.retire)}`);
  }
  if (!great.every((r) => r.promote >= 0.99)) bad.push('the table does not see a greatly helpful one');
  console.log(bad.length ? bad.join('\n') : `selftest ok: every check sees a number that moved, the table tells the three readings apart, and all ${lines.length} lines are in the README`);
  process.exit(bad.length ? 1 : 0);
}

{
  const { rows, unkept, lines } = linesOfTheAddendum();
  console.log(`looks at ${TRIAL_LOOKS.join('/')} exposed records; the loop looks after every record; ${SIMS} trials a cell (${UNKEPT_SIMS} for the unkept reading); the control side is exposed share ${EXPOSED_SHARE} against the rest`);
  console.log('  mode without the skill | change with it | TRIAL: promoted, retired, over with no effect | OLD RULE: promoted, retired (else it stays)');
  for (const r of rows) console.log(`  ${String((r.p0 * 100).toFixed(0) + '%').padStart(23)} | ${signed(r.delta).padStart(5)} | ${pct1(r.promote).padStart(7)}, ${pct1(r.retire).padStart(7)}, ${pct0(r.keep).padStart(6)} | ${pct1(r.oldPromote).padStart(7)}, ${pct1(r.oldRetire).padStart(7)}`);
  console.log('  UNKEPT, a skill that changes nothing: promoted, retired, over with no effect');
  for (const u of unkept) console.log(`  ${String((u.p0 * 100).toFixed(0) + '%').padStart(23)} | ${pct1(u.promote).padStart(7)}, ${pct1(u.retire).padStart(7)}, ${pct0(u.keep).padStart(6)}`);
  const missing = missingLines(readFileSync(resolve(E, 'README.md'), 'utf8'), lines);
  console.log(missing.length ? missing.map((l) => `README does not have: ${l}`).join('\n') : `all ${lines.length} lines are in the README, as the product's rule has them`);
  process.exit(missing.length ? 1 : 0);
}
