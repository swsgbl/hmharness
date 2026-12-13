// The table of the addendum of stage 3.1 (2026-12-14): which failure modes may
// decide a skill. Every cell is built from the product's table
// (packages/evolution/src/session-audit.ts) and from the three summary files,
// each bound is checked against the interval the summary published, and every
// row is looked for in the README as text. A number written by hand drifts.
//   node --import tsx $D/decidable-table.mjs
//   node --import tsx $D/decidable-table.mjs --selftest
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  DECIDABLE_PRECISION_FLOOR, FAILURE_MODES, MEASURED, precisionLowerBound, undecidableBecause,
} from '../../../../packages/evolution/src/session-audit.ts';

const E = import.meta.dirname;
const summary = (file) => JSON.parse(readFileSync(resolve(E, file), 'utf8'));
const pct = (p) => `${Math.round(p * 100)}%`;
const boundOf = (yes, sampled) => precisionLowerBound({ sampled, yes, unsure: 0, source: '' });

/** What is wrong with one row of the product's table, read against the summary it names. */
export function disagreements(mode, p, published, bound) {
  const out = [];
  if (!published) return [`${mode}: the summary it names has no row for it`];
  if (published.sampled !== p.sampled || published.yes !== p.yes || published.unsure !== p.unsure) out.push(`${mode}: the product's table and the summary disagree`);
  if (!published.interval95 || Math.abs(bound - published.interval95[0]) > 1e-9) out.push(`${mode}: the bound ${bound} is not the one the summary published`);
  return out;
}

const verdict = (id) => {
  switch (undecidableBecause(id)) {
    case null: return '**可**';
    case 'framework-owned': return '框架自己修';
    case 'not-measured': return '现在的规则没量过';
    default: return `不到 ${pct(DECIDABLE_PRECISION_FLOOR)}`;
  }
};

export function tableRows() {
  const problems = [];
  const rows = FAILURE_MODES.map((m) => {
    const p = MEASURED[m.id];
    let measured = '—', bound = '—';
    if (p) {
      const published = summary(p.source).modes.find((r) => r.mode === m.id);
      const here = precisionLowerBound(p);
      problems.push(...disagreements(m.id, p, published, here));
      measured = p.unsure ? `${p.yes}/${p.sampled}（${p.unsure} 条拿不准）` : `${p.yes}/${p.sampled}`;
      bound = pct(here);
    } else if (m.id === 'claimed-verified') {
      const third = summary('precision-2026-12-13-after2.json').modes.find((r) => r.mode === m.id);
      if (!third || third.occurrences !== 0) problems.push('claimed-verified: the third round does not say "no occurrence"');
      measured = '第三轮 0 处';
    } else if (m.id === 'approval-timeout') {
      measured = '这批数据里没有';
    }
    return `| ${m.label[0]} \`${m.id}\` | ${measured} | ${bound} | ${verdict(m.id)} |`;
  });
  return { rows, problems };
}

/** The lines of the addendum that hold a number, as the files have them. */
export function linesOfTheAddendum() {
  const { rows, problems } = tableRows();
  const may = FAILURE_MODES.filter((m) => undecidableBecause(m.id) === null).map((m) => `\`${m.id}\``);
  const publishedIntervals = ['precision-2026-12-13.json', 'precision-2026-12-13-after.json', 'precision-2026-12-13-after2.json']
    .flatMap((f) => summary(f).modes).filter((r) => r.sampled && r.interval95).length;
  // the smallest number of flawless labels whose bound clears the line, and the bound just under it
  let need = 1;
  while (boundOf(need, need) < DECIDABLE_PRECISION_FLOOR) need++;
  const u = MEASURED['unverified-edit'];
  return {
    problems,
    lines: [
      `${FAILURE_MODES.length} 种失败模式，可以进判定的是 ${may.length} 种（${may.join('、')}）`,
      `线定在 ${pct(DECIDABLE_PRECISION_FLOOR)}`,
      `15 条全成立时下界是 ${pct(boundOf(15, 15))}`,
      `14 条成立的下界是 ${pct(boundOf(14, 15))}`,
      `三份汇总里全部 ${publishedIntervals} 个区间`,
      `至少要 ${need} 条标注（${need - 1} 条的下界是 ${pct(boundOf(need - 1, need - 1))}）`,
      `成立的 ${u.yes} 条都是停在交接处的会话`,
      `\`改了没验证\` ${u.yes}/${u.sampled} 成立、下界 ${pct(precisionLowerBound(u))}`,
      ...rows,
    ],
  };
}

if (process.argv.includes('--selftest')) {
  const bad = [];
  const u = MEASURED['unverified-edit'];
  const published = summary(u.source).modes.find((r) => r.mode === 'unverified-edit');
  if (disagreements('unverified-edit', u, published, precisionLowerBound(u)).length) bad.push('the table as it is was found wrong');
  if (!disagreements('unverified-edit', { ...u, yes: u.yes + 1 }, published, precisionLowerBound(u)).some((p) => p.includes('disagree'))) bad.push('a count off by one is not seen');
  if (!disagreements('unverified-edit', u, published, precisionLowerBound(u) + 0.01).some((p) => p.includes('not the one'))) bad.push('a bound that moved is not seen');
  if (!disagreements('unverified-edit', u, undefined, precisionLowerBound(u)).some((p) => p.includes('no row'))) bad.push('a missing row is not seen');
  const { lines, problems } = linesOfTheAddendum();
  const readme = readFileSync(resolve(E, 'README.md'), 'utf8');
  if (problems.length) bad.push(...problems);
  for (const l of lines) if (!readme.includes(l)) bad.push(`README does not have: ${l}`);
  // a count that moved by one must not be taken for the line as the files have it
  const head = lines[0];
  const may = FAILURE_MODES.filter((m) => undecidableBecause(m.id) === null).length;
  const moved = readme.replace(head, head.replace(`是 ${may} 种`, `是 ${may + 1} 种`));
  if (moved === readme || moved.includes(head)) bad.push('the selftest does not move the line it means to move');
  console.log(bad.length ? bad.join('\n') : `selftest ok: every check of the table sees a count, a bound or a row that is wrong, and all ${lines.length} lines are in the README`);
  process.exit(bad.length ? 1 : 0);
}

const { lines, problems } = linesOfTheAddendum();
const readme = readFileSync(resolve(E, 'README.md'), 'utf8');
for (const l of lines) if (!readme.includes(l)) problems.push(`README does not have: ${l}`);
console.log(lines.join('\n'));
console.log(problems.length ? problems.join('\n') : `all ${lines.length} lines are in the README, as the product's table and the three summaries have them`);
process.exit(problems.length ? 1 : 0);
