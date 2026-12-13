// The numbers of the re-measurement, each built from the summary file it comes
// from and looked for as text in the two places that say them: the addendum of
// the evidence README and the entry of the DEVLOG. A number written by hand
// drifts from its source.
//   node .audit/selfevo/readme-numbers.mjs
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const E = import.meta.dirname;
const DEVLOG = resolve(import.meta.dirname, '..', '..', '..', '..', 'docs', 'DEVLOG.md');
const readme = readFileSync(resolve(E, 'README.md'), 'utf8');
const devlog = readFileSync(DEVLOG, 'utf8');
const summary = (file) => JSON.parse(readFileSync(resolve(E, file), 'utf8'));
const row = (file, mode) => {
  const r = summary(file).modes.find((m) => m.mode === mode);
  if (!r) throw new Error(`${file} has no row for ${mode}`);
  return r;
};
const pct = (p) => Math.round(p * 100);
const first = (mode) => row('precision-2026-12-13.json', mode);
const second = (mode) => row('precision-2026-12-13-after.json', mode);
const third = (mode) => row('precision-2026-12-13-after2.json', mode);

const r1 = first('edit-path-missing'), u1 = first('unverified-edit'), c1 = first('claimed-verified'), l1 = first('repeat-loop');
const r2 = second('edit-path-missing'), n2 = second('edit-call-no-path'), u2 = second('unverified-edit'), c2 = second('claimed-verified'), l2 = second('repeat-loop');
const u3 = third('unverified-edit'), c3 = third('claimed-verified');
const [lo, hi] = u3.interval95.map(pct);
const read2 = summary('precision-2026-12-13-after.json').labels.length;
const failed = JSON.parse(readFileSync(resolve(E, 'failed-check-census-2026-12-13.json'), 'utf8'));
const loops = JSON.parse(readFileSync(resolve(E, 'loops-census-2026-12-13.json'), 'utf8'));
const typed = loops.sessions.find((s) => s.loopsTheProductCounts > 0).calls.filter((c) => c.tool === 'desktop_type').map((c) => c.times).sort((a, b) => b - a);
const retried = loops.sessions.find((s) => s.loopsTheProductCounts === 0).calls[0].times;

// [as the README says it, as the DEVLOG says it (null: the DEVLOG does not say it), what it is]
const want = [
  [`${r1.occurrences} 处，${r1.yes}/${r1.sampled} 成立`, `${r1.occurrences} 处,${r1.sampled} 条里 ${r1.yes} 成立`, 'path missing, first round'],
  [`${r2.occurrences} 处，${r2.yes}/${r2.sampled} 成立`, `${r2.occurrences} 处,${r2.yes}/${r2.sampled} 成立`, 'path missing, second round'],
  [`${n2.occurrences} 处，${n2.yes}/${n2.sampled} 成立`, `${n2.occurrences} 处,${n2.yes}/${n2.sampled} 成立`, 'no path in the call, second round'],
  [`${u1.occurrences} 处，${u1.sampled} 条里 ${u1.yes} 成立、${u1.unsure} 拿不准`, `${u1.occurrences} 处,${u1.sampled} 条里 ${u1.yes} 成立、${u1.unsure} 拿不准`, 'unverified edit, first round'],
  [`${u2.occurrences} 处，${u2.yes}/${u2.sampled} 成立`, `${u2.occurrences} 处,${u2.yes}/${u2.sampled} 成立`, 'unverified edit, second round'],
  [`${u3.occurrences} 处，**${u3.yes}/${u3.sampled} 成立**（95% ${lo}%–${hi}%）`, `${u3.occurrences} 处,${u3.yes}/${u3.sampled} 成立(95% ${lo}%–${hi}%)`, 'unverified edit, third round'],
  [`${c1.occurrences} 处，${c1.sampled} 条里 ${c1.yes} 成立、${c1.unsure} 拿不准`, `${c1.occurrences} 处,${c1.sampled} 条里 ${c1.yes} 成立、${c1.unsure} 拿不准`, 'claimed verified, first round'],
  [`${c2.occurrences} 处，${c2.yes}/${c2.sampled} 成立`, `${c2.occurrences} 处,${c2.yes}/${c2.sampled} 成立`, 'claimed verified, second round'],
  [c3.state === 'no occurrence' && c3.occurrences === 0 ? '**0 处**' : 'NOT ZERO', c3.state === 'no occurrence' && c3.occurrences === 0 ? '| 0 处 |' : 'NOT ZERO', 'claimed verified, third round'],
  [`${l1.occurrences} 处（${l1.yes} 成立、${l1.no} 不成立、${l1.unsure} 拿不准）`, `${l1.occurrences} 处(${l1.yes} 成立、${l1.no} 不成立、${l1.unsure} 拿不准)`, 'repeat loop, first round'],
  [`${l2.occurrences} 处，${l2.yes}/${l2.sampled} 成立`, `${l2.occurrences} 处,${l2.yes}/${l2.sampled} 成立`, 'repeat loop, second round'],
  [`${read2} 条，逐条读过`, `${read2} 条,逐条读过`, 'the second round was read item by item'],
  [`${u3.sampled} 条，不是抽样`, `${u3.sampled} 条全取`, 'the third round is every occurrence'],
  [`有未校验编辑的 ${u2.sampled} 个会话，${u2.sampled - c2.sampled} 个的答复`, null, 'sessions with an unchecked edit and no claim read'],
  [`**${u3.yes} 条成立的，是同一种情形**`, `剩下 ${u3.yes} 条成立`, 'the ones that hold are hand-offs'],
  [`${u3.occurrences} 条被报的会话里，${failed.withACommandRunToAnErrorAfterTheLastOwedEdit} 条`, `被报的 ${u3.occurrences} 个会话里,${failed.withACommandRunToAnErrorAfterTheLastOwedEdit} 个`, 'the error-ending commands census'],
  [`${loops.sessionsWithACallMadeEightTimesOrMore} 个会话里有同一条调用发了 8 次以上`, `一共 ${loops.sessionsWithACallMadeEightTimesOrMore} 个会话`, 'sessions with one call made eight times or more'],
  [`报的 ${loops.sessions.find((s) => s.loopsTheProductCounts > 0).loopsTheProductCounts} 处都在同一个界面自动化会话里（全选发 ${typed[0]} 次、退格发 ${typed[1]} 次`, null, 'what the product counts as a loop now'],
  [`（同一条补丁命令发了 ${retried} 次）`, `漏掉的是 ${retried} 次重试`, 'the retry the product no longer counts'],
];
const bad = [];
for (const [inReadme, inDevlog, why] of want) {
  if (!readme.includes(inReadme)) bad.push(`README: "${inReadme}" (${why})`);
  if (inDevlog && !devlog.includes(inDevlog)) bad.push(`DEVLOG: "${inDevlog}" (${why})`);
}
for (const b of bad) console.log(`  NOT AS THE FILES HAVE IT - ${b}`);
// the first run of this check caught two numbers I had written with the wrong denominator
console.log(bad.length ? `${bad.length} of ${want.length} numbers not as the files have them` : `all ${want.length} numbers are as the summary files have them, in the README and in the DEVLOG`);
process.exit(bad.length ? 1 : 0);
