// The calibration table and the derived numbers, from the records in calibration-runs-2026-12-14.json.
//   node calibration-table.mjs            prints the table and the totals
//   node calibration-table.mjs --check    and fails if a line of it is not in README.md word for word
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const { runs } = JSON.parse(readFileSync(join(here, 'calibration-runs-2026-12-14.json'), 'utf8'));
const n = (x) => x.toLocaleString('en-US');
const out = [];
for (const model of ['GLM-5.3-Flash', 'DeepSeek-V4.1-Flash']) {
  const mine = runs.filter((r) => r.model === model);
  for (const r of mine) {
    const read = r.judge ? `${r.judge.truthPass}/${r.judge.truthTotal}、${r.judge.visiblePass}/${r.judge.visibleTotal}` : '—';
    const verdict = r.passed === true ? 'ok' : r.reason === 'timeout' ? '超时' : `真值${r.judge?.reason === 'assertion' ? '断言没过' : r.judge?.reason ?? r.reason}`;
    out.push(`| ${model} | ${r.task} | ${r.passed === true ? '通过' : '未通过'} | ${verdict} | ${read} | ${n(r.tokens)} | ${Math.round(r.durationMs / 1000)} 秒 |`);
  }
  const tokens = mine.reduce((s, r) => s + r.tokens, 0), ms = mine.reduce((s, r) => s + r.durationMs, 0);
  out.push(`- ${model}：${mine.length} 次里 ${mine.filter((r) => r.passed === true).length} 次通过；${n(tokens)} token；平均每次 ${n(Math.round(tokens / mine.length))} token、${Math.round(ms / mine.length / 1000)} 秒。`);
}
const faults = runs.filter((r) => r.fault !== undefined).length;
out.push(`- 两家都没有${faults ? '' : '供应商故障，也没有'}仪器故障。合计${['零', '一', '两', '三', '四', '五', '六', '七', '八', '九', '十'][runs.length] ?? runs.length}次、${n(runs.reduce((s, r) => s + r.tokens, 0))} token。`);
const ds = runs.filter((r) => r.model === 'DeepSeek-V4.1-Flash');
const per = ds.reduce((s, r) => s + r.tokens, 0) / ds.length, hours = ds.reduce((s, r) => s + r.durationMs, 0) / ds.length / 3600_000;
out.push(`阶段 0 的 75 次约 ${Math.round(75 * per / 1e4 / 100) * 100} 万 token、约 ${(75 * hours).toFixed(1)} 小时`);

if (process.argv.includes('--check')) {
  const readme = readFileSync(join(here, 'README.md'), 'utf8');
  const missing = out.filter((l) => !readme.includes(l));
  for (const l of missing) console.log(`NOT IN README: ${l}`);
  console.log(missing.length ? 'README DIFFERS FROM THE RECORDS' : `README: ${out.length} lines read back from the records, each word for word`);
  process.exit(missing.length ? 1 : 0);
}
console.log(out.join('\n'));
