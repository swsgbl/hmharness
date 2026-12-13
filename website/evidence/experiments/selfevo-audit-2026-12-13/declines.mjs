// Read-only. Actions that ended in "User declined this action" since a date:
// which sessions, which tools and commands, and what the session's other
// approvals looked like (granted at once, or nobody there to answer).
//   node website/evidence/experiments/selfevo-audit-2026-12-13/declines.mjs [--since 2026-11-25]
import { readFileSync } from 'node:fs';
import { listSessions, out, clip, selfTest } from './lib.mjs';

const badInstr = selfTest();
if (badInstr.length) { out('instrument selftest FAILED: ' + badInstr.join('; ')); process.exit(2); }
const i = process.argv.indexOf('--since');
const SINCE = i >= 0 ? process.argv[i + 1] : '2026-11-25';
const light = (s) => String(s ?? '').replace(/https?:\/\/\S+/g, '<url>').replace(/[A-Za-z]:[\\/][^\s"'`|]+/g, '<path>').replace(/\s+/g, ' ').trim();
const firstWord = (cmd) => { const m = String(cmd ?? '').trim().match(/^(?:cd\s+(?:\/d\s+)?\S+\s*&&\s*)*([^\s&|;]+)/); return m ? m[1].replace(/^.*[\\/]/, '').toLowerCase() : '?'; };

const per = [];
const byTool = {}, byWord = {}, byKind = {};
let totalDeclined = 0, waitedMin = 0;
for (const s of listSessions()) {
  if (s.mtimeMs < Date.parse(SINCE)) continue;
  let recs;
  try { recs = readFileSync(s.file, 'utf8').split('\n').filter((l) => l.trim()).map((l) => { try { return JSON.parse(l); } catch { return null; } }); } catch { continue; }
  const start = recs.find((r) => r?.t === 'session/start');
  if (!(start?.time >= SINCE)) continue;
  let batch = [], idx = 0, t0 = null;
  let approvals = 0, grants = 0, declines = 0, declWaitMs = 0;
  const declinedCalls = [];
  for (const r of recs) {
    if (!r) continue;
    if (r.t === 'assistant') { batch = Array.isArray(r.tool_calls) ? r.tool_calls : []; idx = 0; t0 = Date.parse(r.time); }
    else if (r.t === 'approval') { approvals++; if (r.granted) grants++; else declines++; }
    else if (r.t === 'tool') {
      const c = batch[idx++] ?? {};
      if (String(r.output ?? '').startsWith('User declined this action')) {
        let a = {}; try { a = JSON.parse(c.function?.arguments || '{}'); } catch { /* empty */ }
        const wait = t0 !== null ? Date.parse(r.time) - t0 : 0;
        if (Number.isFinite(wait) && wait > 0) { waitedMin += wait / 60000; declWaitMs += wait; }
        const w = r.name === 'run_command' ? firstWord(a.command) : '-';
        byTool[r.name] = (byTool[r.name] || 0) + 1;
        byWord[`${r.name} ${w}`.trim()] = (byWord[`${r.name} ${w}`.trim()] || 0) + 1;
        declinedCalls.push(`${(wait / 60000).toFixed(1)}min ${r.name} ${clip(light(a.command ?? a.path ?? ''), 90)}`);
      }
      t0 = null;
    }
  }
  if (declinedCalls.length) {
    const first = String(recs.find((r) => r?.t === 'user')?.text ?? '');
    const kind = /^【新会话/.test(first) ? 'brief' : 'other';
    byKind[kind] = (byKind[kind] || 0) + 1;
    totalDeclined += declinedCalls.length;
    per.push({ when: start.time.slice(5, 16), kind, model: start.model, approvals, grants, declines, declWaitMin: declWaitMs / 60000, calls: declinedCalls, users: recs.filter((r) => r?.t === 'user').length, toolCalls: recs.filter((r) => r?.t === 'tool').length });
  }
}
const top = (m, n) => Object.entries(m).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `${k}=${v}`).join(' | ');
out(`since ${SINCE}: ${per.length} sessions with a declined action (${JSON.stringify(byKind)}); ${totalDeclined} tool results "User declined this action"; time spent waiting on them ${waitedMin.toFixed(0)} min`);
out(`declined by tool: ${top(byTool, 8)}`);
out(`declined by tool + command word: ${top(byWord, 16)}`);
out('per session (when, kind, model, approval prompts / granted / declined, minutes waited on declines, user msgs, tool results):');
for (const p of per.sort((a, b) => b.declWaitMin - a.declWaitMin).slice(0, 24)) out(`  ${p.when} ${p.kind.padEnd(5)} ${String(p.model).padEnd(10)} approvals ${String(p.approvals).padStart(5)} granted ${String(p.grants).padStart(5)} declined ${String(p.declines).padStart(3)} | waited ${p.declWaitMin.toFixed(1).padStart(5)} min | users ${p.users} tools ${p.toolCalls} | e.g. ${p.calls[0]}`);
const mixed = per.filter((p) => p.grants > 0 && p.declines > 0).length;
out(`sessions where some approvals were granted and others declined: ${mixed}; sessions where every approval was declined: ${per.filter((p) => p.grants === 0).length}; sessions with no approval records at all but declined results: ${per.filter((p) => p.approvals === 0).length}`);
