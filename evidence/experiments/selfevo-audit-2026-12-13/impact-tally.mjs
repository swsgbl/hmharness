// Read-only. Canary impact verdicts recorded by the evolution loop: for every
// skill that was ever promoted, what did the exposed-vs-control comparison
// conclude, and how many sessions were exposed.
//   node website/evidence/experiments/selfevo-audit-2026-12-13/impact-tally.mjs
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { home, out, clip, selfTest } from './lib.mjs';

const badInstr = selfTest();
if (badInstr.length) { out('instrument selftest FAILED: ' + badInstr.join('; ')); process.exit(2); }
const rows = readFileSync(join(home, 'evolution', 'log.jsonl'), 'utf8').split('\n').filter((l) => l.trim()).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
const verdicts = {};
const latest = new Map(); // skill -> {verdict, exposedN, controlN, time}
const exposedMax = new Map();
let rowsSeen = 0, cyclesWithApplied = 0, appliedNames = {};
for (const r of rows) {
  if (!r.impact || typeof r.impact !== 'object') continue;
  for (const x of Array.isArray(r.impact.rows) ? r.impact.rows : []) {
    rowsSeen++;
    const v = String(x.verdict ?? '?');
    verdicts[v] = (verdicts[v] || 0) + 1;
    const n = (s) => Number((String(s ?? '').match(/^(\d+)/) || [])[1] || 0);
    const rec = { verdict: v, exposed: n(x.exposed), control: n(x.control), time: String(r.time ?? '').slice(0, 10) };
    const prev = latest.get(String(x.skill));
    if (!prev || rec.time >= prev.time) latest.set(String(x.skill), rec);
    exposedMax.set(String(x.skill), Math.max(exposedMax.get(String(x.skill)) || 0, rec.exposed));
  }
  if (Array.isArray(r.impact.applied) && r.impact.applied.length) { cyclesWithApplied++; for (const a of r.impact.applied) appliedNames[typeof a === 'string' ? a : String(a?.skill ?? a?.name ?? JSON.stringify(a))] = (appliedNames[typeof a === 'string' ? a : String(a?.skill ?? a?.name ?? JSON.stringify(a))] || 0) + 1; }
}
out(`impact rows ${rowsSeen} over ${latest.size} distinct skills; cycles where an impact decision was applied: ${cyclesWithApplied}; applied names: ${JSON.stringify(appliedNames)}`);
out(`verdicts over all rows: ${JSON.stringify(verdicts)}`);
const last = {};
for (const rec of latest.values()) last[rec.verdict] = (last[rec.verdict] || 0) + 1;
out(`latest verdict per skill: ${JSON.stringify(last)}`);
const big = [...latest.values()].filter((x) => x.exposed >= 8);
out(`skills whose latest comparison had at least 8 exposed sessions (the promotion rule's minimum): ${big.length} of ${latest.size}; largest exposed count: ${Math.max(0, ...exposedMax.values())}`);
out('most-exposed skills (exposed sessions ever / latest exposed-control / latest verdict):');
for (const [k, n] of [...exposedMax].sort((a, b) => b[1] - a[1]).slice(0, 14)) { const l = latest.get(k); out(`  ${String(n).padStart(5)}  ${String(l.exposed).padStart(4)}/${String(l.control).padStart(5)}  ${l.verdict.padEnd(16)} ${l.time}  ${clip(k, 60)}`); }
