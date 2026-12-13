// Read-only. Task-level outcomes as the product itself recorded them
// (runs/<id>/summary.json): success, reason, error shapes, turns, tokens.
// Counts, field names and normalised error templates only.
//   node website/evidence/experiments/selfevo-audit-2026-12-13/run-records.mjs [--since 2026-11-25] [--errors]
import { join } from 'node:path';
import { readdirSync, readFileSync } from 'node:fs';
import { home, out, clip, safe, selfTest } from './lib.mjs';

const badInstr = selfTest();
if (badInstr.length) { out('instrument selftest FAILED: ' + badInstr.join('; ')); process.exit(2); }
const opt = (name, d) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : d; };
const SINCE = opt('--since', '2026-11-25');

const root = join(home, 'runs');
const runs = [];
let unreadable = 0;
for (const d of readdirSync(root, { withFileTypes: true })) {
  if (!d.isDirectory()) continue;
  let s;
  try { s = JSON.parse(readFileSync(join(root, d.name, 'summary.json'), 'utf8')); } catch { unreadable++; continue; }
  runs.push(s);
}
const keyUnion = (list, pick) => { const u = {}; for (const r of list) { const o = pick(r); if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) { const t = v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v; u[`${k}:${t}`] = (u[`${k}:${t}`] || 0) + 1; } } return u; };
const fmt = (u) => Object.entries(u).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}(${v})`).join(' ');

out(`run records: ${runs.length} (${unreadable} without a readable summary)`);
out(`outcome fields: ${fmt(keyUnion(runs, (r) => r.outcome))}`);
out(`metrics fields: ${fmt(keyUnion(runs, (r) => r.metrics))}`);
const vocab = (field, pick) => { const h = {}; for (const r of runs) { let v = pick(r); if (v && typeof v === 'object') v = v.type ?? v.kind ?? v.code ?? JSON.stringify(v); const k = clip(String(v ?? ''), 90) || '(empty)'; h[k] = (h[k] || 0) + 1; } return h; };

const fmtNum = (a) => { a = a.filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((x, y) => x - y); if (!a.length) return '(none)'; const q = (f) => a[Math.min(a.length - 1, Math.floor(f * a.length))]; return `n=${a.length} p50=${q(0.5)} p90=${q(0.9)} p99=${q(0.99)} max=${a.at(-1)}`; };

for (const [label, set] of [['ALL', runs], [`since ${SINCE}`, runs.filter((r) => String(r.startedAt || '') >= SINCE)]]) {
  if (!set.length) continue;
  out(`\n=== ${label}: ${set.length} runs`);
  const isOk = (r) => r.outcome?.success === true;
  const succ = set.filter(isOk).length;
  out(`outcome.success true ${succ} (${(succ / set.length * 100).toFixed(1)}%), false ${set.filter((r) => r.outcome?.success === false).length}, missing ${set.length - succ - set.filter((r) => r.outcome?.success === false).length}`);
  const rh = {}; for (const r of set) { const k = `${String(r.outcome?.reason ?? '(none)')} / success=${String(r.outcome?.success)}`; rh[k] = (rh[k] || 0) + 1; }
  out(`outcome.reason / success: ${Object.entries(rh).sort((a, b) => b[1] - a[1]).slice(0, 16).map(([k, v]) => `${k}=${v}`).join(' | ')}`);
  const byDay = {}; for (const r of set) { const d = String(r.startedAt || '').slice(0, 10); byDay[d] ??= { n: 0, ok: 0 }; byDay[d].n++; if (isOk(r)) byDay[d].ok++; }
  if (label !== 'ALL') out('per day (runs/ok): ' + Object.keys(byDay).sort().map((d) => `${d.slice(5)}:${byDay[d].n}/${byDay[d].ok}`).join(' '));
  const mh = vocab('model', (r) => r.model);
  out(`model: ${Object.entries(mh).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([k, v]) => `${k}=${v}`).join(' | ')}`);
  for (const part of ['successful', 'unsuccessful']) {
    const s = set.filter((r) => (part === 'successful') === isOk(r));
    out(`  ${part} (${s.length}): turns ${fmtNum(s.map((r) => r.metrics?.turns))} | toolUses ${fmtNum(s.map((r) => r.metrics?.toolUses))} | promptTokens ${fmtNum(s.map((r) => r.metrics?.promptTokens))} | completionTokens ${fmtNum(s.map((r) => r.metrics?.completionTokens))}`);
    const dur = s.map((r) => (Date.parse(r.finishedAt) - Date.parse(r.startedAt)) / 1000).filter((v) => Number.isFinite(v) && v >= 0);
    if (dur.length) { const q = (f) => dur[Math.min(dur.length - 1, Math.floor(f * dur.length))]; out(`    wall seconds: p50=${q(0.5).toFixed(0)} p90=${q(0.9).toFixed(0)} max=${q(1).toFixed(0)}`); }
  }
}

if (process.argv.includes('--errors')) {
  const tpl = {};
  for (const r of runs.filter((x) => String(x.startedAt || '') >= SINCE && x.outcome?.success !== true)) {
    let e = String(r.outcome?.error ?? '');
    if (!e) continue;
    e = safe(e).replace(/https?:\/\/\S+/g, '<url>').replace(/[A-Za-z]:[\\/][^\s"'`]+/g, '<path>').replace(/\b\d+(\.\d+)?\b/g, 'N').replace(/\s+/g, ' ').trim();
    tpl[clip(e, 150)] = (tpl[clip(e, 150)] || 0) + 1;
  }
  out(`\nfailure error templates since ${SINCE} (${Object.keys(tpl).length} distinct):`);
  for (const [k, v] of Object.entries(tpl).sort((a, b) => b[1] - a[1]).slice(0, 30)) out(`  ${String(v).padStart(5)}  ${k}`);
  // run directories with no readable summary: started, never recorded an outcome
  const lost = {};
  for (const d of readdirSync(root, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    let st; try { st = readFileSync(join(root, d.name, 'trajectory.jsonl'), 'utf8'); } catch { st = null; }
    let ok = true; try { JSON.parse(readFileSync(join(root, d.name, 'summary.json'), 'utf8')); } catch { ok = false; }
    if (ok) continue;
    const m = d.name.match(/^run_(\d{8})/);
    const day = m ? `${m[1].slice(0, 4)}-${m[1].slice(4, 6)}-${m[1].slice(6, 8)}` : 'other';
    lost[day] ??= { n: 0, withTrajectory: 0 };
    lost[day].n++; if (st !== null) lost[day].withTrajectory++;
  }
  out(`run directories without a readable summary.json, by day (count / of which a trajectory file exists):`);
  out('  ' + Object.keys(lost).sort().slice(-30).map((d) => `${d.slice(5)}:${lost[d].n}/${lost[d].withTrajectory}`).join(' '));
}
