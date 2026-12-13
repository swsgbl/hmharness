// Read-only. Every tool batch that took 4.5 minutes or more since a date:
// what ran, how long, and what came back.
//   node website/evidence/experiments/selfevo-audit-2026-12-13/slow-batches.mjs [--since 2026-11-25] [--min 270]
import { readFileSync } from 'node:fs';
import { listSessions, out, clip, selfTest } from './lib.mjs';

const badInstr = selfTest();
if (badInstr.length) { out('instrument selftest FAILED: ' + badInstr.join('; ')); process.exit(2); }
const opt = (name, d) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : d; };
const SINCE = opt('--since', '2026-11-25');
const MIN = Number(opt('--min', '270')) * 1000;
const light = (s) => String(s ?? '').replace(/https?:\/\/\S+/g, '<url>').replace(/[A-Za-z]:[\\/][^\s"'`|]+/g, '<path>').replace(/\s+/g, ' ').trim();

const rows = [];
for (const s of listSessions()) {
  if (s.mtimeMs < Date.parse(SINCE)) continue;
  let recs;
  try { recs = readFileSync(s.file, 'utf8').split('\n').filter((l) => l.trim()).map((l) => { try { return JSON.parse(l); } catch { return null; } }); } catch { continue; }
  if (!(recs.find((r) => r?.t === 'session/start')?.time >= SINCE)) continue;
  let batch = [], idx = 0, start = null, got = [];
  const flush = () => {
    if (start !== null && got.length) {
      const ms = Date.parse(got.at(-1).time) - start;
      if (ms >= MIN) rows.push({ ms, when: new Date(start).toISOString().slice(5, 16), calls: batch.map((c) => { let a = {}; try { a = JSON.parse(c.function?.arguments || '{}'); } catch { /* empty */ } return `${c.function?.name} ${light(a.command ?? a.path ?? a.task ?? '')}`; }), results: got });
    }
    got = [];
  };
  for (const r of recs) {
    if (!r) continue;
    if (r.t === 'assistant') {
      flush();
      batch = Array.isArray(r.tool_calls) ? r.tool_calls : [];
      idx = 0; start = Date.parse(r.time);
    } else if (r.t === 'tool' && start !== null) got.push(r);
    else if ((r.t === 'final' || r.t === 'user') && start !== null) { flush(); start = null; }
  }
  flush();
}
rows.sort((a, b) => b.ms - a.ms);
out(`${rows.length} tool batches of ${MIN / 1000} s or more since ${SINCE}`);
const shape = {};
for (const r of rows) {
  const last = r.results.at(-1);
  const o = light(last.output).replace(/\b\d+(\.\d+)?\b/g, 'N');
  const key = `${r.calls.length > 1 ? 'batch+' : ''}${last.name} | err=${Boolean(last.isError)} | ${clip(o, 110) || '(empty output)'}`;
  shape[key] = (shape[key] || 0) + 1;
}
out('result shapes:');
for (const [k, v] of Object.entries(shape).sort((a, b) => b[1] - a[1]).slice(0, 24)) out(`  ${String(v).padStart(3)}  ${k}`);
out('each batch (minutes, when, calls clipped to 150 characters):');
for (const r of rows.slice(0, 34)) out(`  ${(r.ms / 60000).toFixed(1).padStart(6)}  ${r.when}  ${r.calls.length} call(s): ${clip(r.calls.join(' ; '), 150)}`);
