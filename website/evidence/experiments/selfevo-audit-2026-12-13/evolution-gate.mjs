// Read-only. The gate's decisions with their numbers: for every outcome that
// carries a baseline and a candidate bench run, how many cases flipped, and
// what the baseline itself scored. Split into before / after the gate repair
// of 2026-11-25 (v0.23.51). Counts only.
//   node website/evidence/experiments/selfevo-audit-2026-12-13/evolution-gate.mjs [--since 2026-11-25] [--names]
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { home, out, clip, selfTest } from './lib.mjs';

const badInstr = selfTest();
if (badInstr.length) { out('instrument selftest FAILED: ' + badInstr.join('; ')); process.exit(2); }
const opt = (name, d) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : d; };
const SINCE = opt('--since', '2026-11-25');

const rows = readFileSync(join(home, 'evolution', 'log.jsonl'), 'utf8').split('\n').filter((l) => l.trim()).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
const count = (cases) => { const pass = (String(cases || '').match(/:pass\b/g) || []).length; const fail = (String(cases || '').match(/:FAIL\b/g) || []).length; return { pass, fail, n: pass + fail }; };
const byCase = (cases) => { const m = new Map(); for (const part of String(cases || '').split(/\s+/)) { const i = part.lastIndexOf(':'); if (i > 0) m.set(part.slice(0, i), part.slice(i + 1)); } return m; };

const periods = { before: [], after: [] };
const nameSeen = new Map();
const caseFlip = new Map();
for (const r of rows) {
  const period = String(r.time || '') >= SINCE ? 'after' : 'before';
  for (const o of Array.isArray(r.outcomes) ? r.outcomes : []) {
    if (!o || typeof o !== 'object') continue;
    const rec = { time: r.time, name: o.name, action: o.action, reason: String(o.reason || '') };
    if (o.baseline && o.candidate) {
      const b = count(o.baseline.cases), c = count(o.candidate.cases);
      const bm = byCase(o.baseline.cases), cm = byCase(o.candidate.cases);
      let down = 0, up = 0;
      for (const [k, v] of bm) { const w = cm.get(k); if (w === undefined) continue; if (v === 'pass' && w === 'FAIL') { down++; if (period === 'after') caseFlip.set(k, (caseFlip.get(k) || 0) + 1); } else if (v === 'FAIL' && w === 'pass') up++; }
      Object.assign(rec, { bPass: b.pass, bFail: b.fail, cPass: c.pass, cFail: c.fail, n: b.n, down, up, bRate: o.baseline.passRate, cRate: o.candidate.passRate, holdout: o.holdout ? JSON.stringify(o.holdout).length : 0 });
    }
    periods[period].push(rec);
    if (period === 'after') nameSeen.set(String(o.name), (nameSeen.get(String(o.name)) || 0) + 1);
  }
}

for (const period of ['before', 'after']) {
  const a = periods[period];
  if (!a.length) continue;
  const actions = {}, withRuns = a.filter((x) => x.n);
  for (const x of a) actions[x.action] = (actions[x.action] || 0) + 1;
  out(`\n=== ${period} ${SINCE}: ${a.length} outcome records, actions ${JSON.stringify(actions)}; with baseline+candidate runs: ${withRuns.length}`);
  if (!withRuns.length) continue;
  const rates = withRuns.map((x) => x.bRate).sort((p, q) => p - q);
  const q = (arr, f) => arr[Math.min(arr.length - 1, Math.floor(f * arr.length))];
  const perfect = withRuns.filter((x) => x.bFail === 0).length;
  out(`baseline pass rate over ${rates.length} runs: min ${(rates[0] * 100).toFixed(1)}%  median ${(q(rates, 0.5) * 100).toFixed(1)}%  max ${(rates.at(-1) * 100).toFixed(1)}%; baselines with every case passing: ${perfect} (${(perfect / rates.length * 100).toFixed(1)}%)`);
  const sizes = [...new Set(withRuns.map((x) => x.n))].sort((p, r) => p - r);
  out(`cases per run (distinct values): ${sizes.join(', ')}`);
  for (const action of Object.keys(actions)) {
    const s = withRuns.filter((x) => x.action === action);
    if (!s.length) continue;
    const downs = s.map((x) => x.down).sort((p, r) => p - r), ups = s.map((x) => x.up).sort((p, r) => p - r);
    const better = s.filter((x) => x.cPass > x.bPass).length, same = s.filter((x) => x.cPass === x.bPass).length, worse = s.filter((x) => x.cPass < x.bPass).length;
    const zeroDown = s.filter((x) => x.down === 0).length;
  if (period === 'after' && action === 'rejected') {
    const why = {};
    for (const x of s) why[x.down === 0 ? 'lost no case: ' + clip(x.reason, 150) : clip(x.reason, 60)] = (why[x.down === 0 ? 'lost no case: ' + clip(x.reason, 150) : clip(x.reason, 60)] || 0) + 1;
    for (const [k, v] of Object.entries(why).sort((a, b) => b[1] - a[1])) out(`      ${String(v).padStart(4)}  ${k}`);
  }
    out(`  ${action.padEnd(9)} n=${String(s.length).padStart(3)} | cases lost (pass->FAIL): median ${q(downs, 0.5)}, max ${downs.at(-1)}, zero: ${zeroDown} | cases gained (FAIL->pass): median ${q(ups, 0.5)}, max ${ups.at(-1)} | candidate vs baseline: better ${better}, same ${same}, worse ${worse} | mean net cases ${(s.reduce((t, x) => t + x.cPass - x.bPass, 0) / s.length).toFixed(2)}`);
  }
  // under the zero-regression rule, what would a re-run of the BASELINE itself have needed?
  const meanFail = withRuns.reduce((t, x) => t + x.bFail, 0) / withRuns.reduce((t, x) => t + x.n, 0);
  const meanPassed = withRuns.reduce((t, x) => t + x.bPass, 0) / withRuns.length;
  out(`mean per-case failure rate in the baseline runs: ${(meanFail * 100).toFixed(1)}%; mean cases passing in a baseline run: ${meanPassed.toFixed(1)}`);
  out(`if cases flipped independently at that rate, a rerun that changes nothing would keep every one of them green with probability ${(Math.pow(1 - meanFail, meanPassed) * 100).toFixed(2)}%`);
}

if (process.argv.includes('--cases')) {
  // per-case history across every gate run since SINCE: the two arms of the
  // same test, sampled 1x (baseline) and 2-of-2 (candidate)
  const hist = new Map();
  let runs = 0, blackouts = 0;
  for (const r of rows) {
    if (String(r.time || '') < SINCE) continue;
    for (const o of Array.isArray(r.outcomes) ? r.outcomes : []) {
      if (!o?.baseline?.cases || !o?.candidate?.cases) continue;
      const bm = byCase(o.baseline.cases), cm = byCase(o.candidate.cases);
      let down = 0, up = 0;
      for (const [k, v] of bm) { const w = cm.get(k); if (v === 'pass' && w === 'FAIL') down++; else if (v === 'FAIL' && w === 'pass') up++; }
      // a run that lost or gained most of its cases is an outage (provider
      // errors), not a measurement of the candidate: counted, then left out
      if (down > 40 || up > 40) { blackouts++; continue; }
      runs++;
      for (const [k, v] of bm) {
        const h = hist.get(k) ?? { base: 0, cand: 0, trig: 0, n: 0 };
        h.n++;
        if (v === 'pass') h.base++;
        if (cm.get(k) === 'pass') h.cand++;
        if (v === 'pass' && cm.get(k) === 'FAIL') h.trig++;
        hist.set(k, h);
      }
    }
  }
  let pNoTrig = 1, sumTrig = 0;
  const table = [...hist].map(([k, h]) => { const pb = h.base / h.n, pc = h.cand / h.n, pt = h.trig / h.n; pNoTrig *= 1 - pt; sumTrig += pt; return { k, ...h, pb, pc, pt, sq: pb * pb }; }).sort((a, b) => b.pt - a.pt);
  out(`gate runs since ${SINCE} used: ${runs} (${blackouts} outage runs left out); cases: ${table.length}`);
  out(`a candidate that changed nothing would be expected to lose ${sumTrig.toFixed(2)} cases per run, and would lose none with probability ${(pNoTrig * 100).toFixed(2)}%`);
  const stable = table.filter((t) => t.pb === 1 && t.pc === 1).length;
  const unstable = table.filter((t) => t.pt > 0).length;
  out(`cases that always passed in both arms: ${stable}; cases that ever turned on a candidate: ${unstable}; the five most trigger-prone account for ${table.slice(0, 5).reduce((s, t) => s + t.pt, 0).toFixed(2)} of the ${sumTrig.toFixed(2)}`);
  out(`mean single-run pass rate p over cases: ${(table.reduce((s, t) => s + t.pb, 0) / table.length).toFixed(4)}; mean candidate pass rate: ${(table.reduce((s, t) => s + t.pc, 0) / table.length).toFixed(4)}; p squared would be: ${(table.reduce((s, t) => s + t.sq, 0) / table.length).toFixed(4)} (equal arms would give the same number as the candidate column)`);
  out('cases that ever turned on a candidate (base pass / cand pass / turned, out of n):');
  for (const t of table.filter((x) => x.pt > 0).slice(0, 22)) out(`  ${clip(t.k, 34).padEnd(34)} base ${String(t.base).padStart(3)}/${t.n}  cand ${String(t.cand).padStart(3)}/${t.n}  turned ${String(t.trig).padStart(3)}`);
  process.exit(0);
}

if (process.argv.includes('--names')) {
  out(`\n=== after ${SINCE}: ${[...nameSeen.values()].reduce((t, n) => t + n, 0)} outcomes over ${nameSeen.size} distinct skill names; names seen more than once: ${[...nameSeen.values()].filter((n) => n > 1).length}`);
  for (const [k, v] of [...nameSeen].sort((a, b) => b[1] - a[1]).slice(0, 40)) out(`  ${String(v).padStart(3)}  ${clip(k, 80)}`);
  out(`cases most often lost by a candidate (pass in baseline, FAIL in candidate), after ${SINCE}:`);
  for (const [k, v] of [...caseFlip].sort((a, b) => b[1] - a[1]).slice(0, 25)) out(`  ${String(v).padStart(4)}  ${clip(k, 60)}`);
}
