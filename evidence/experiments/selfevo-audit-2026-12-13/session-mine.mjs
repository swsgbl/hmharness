// Read-only. Failure-mode mining of real session transcripts.
//   node website/evidence/experiments/selfevo-audit-2026-12-13/session-mine.mjs --selftest        the detectors on a synthetic transcript
//   node website/evidence/experiments/selfevo-audit-2026-12-13/session-mine.mjs [--since 2026-11-25] [--xcheck]
// Prints counts and short redacted shapes only.
import { readFileSync } from 'node:fs';
import { home, listSessions, readJsonl, out, clip, selfTest } from './lib.mjs';
import { analyse, kindOf, top, quant } from './traj-features.mjs';
import { runChecks } from './det-checks.mjs';

const opt = (name, d) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : d; };

if (process.argv.includes('--selftest')) {
  const bad = runChecks(analyse, kindOf);
  out(bad.length ? 'SELFTEST FAILED: ' + bad.join('; ') : 'selftest ok: detectors on two synthetic transcripts');
  process.exit(bad.length ? 1 : 0);
}
const badInstr = selfTest();
if (badInstr.length) { out('instrument selftest FAILED: ' + badInstr.join('; ')); process.exit(2); }
const SINCE = opt('--since', '2026-11-25');
const XCHECK = process.argv.includes('--xcheck');

const all = [];
const raw = { dedup: 0, trunc: 0, gate: 0 };
for (const s of listSessions()) {
  if (s.mtimeMs < Date.parse(SINCE)) continue;
  let text;
  try { text = readFileSync(s.file, 'utf8'); } catch { continue; }
  const rows = text.split('\n').filter((l) => l.trim()).map((l) => { try { return JSON.parse(l); } catch { return { __bad: true }; } });
  const f = analyse(rows);
  if (f.when && f.when < SINCE) continue;
  f.kind = kindOf(f.firstUser);
  f.turns = rows.filter((r) => r && r.t === 'assistant').length;
  all.push(f);
  if (XCHECK) { raw.dedup += text.split('[you already ran').length - 1; raw.trunc += text.split('...[truncated]').length - 1; raw.gate += text.split('[action gate]').length - 1; }
}

const sum = (k) => all.reduce((t, f) => t + f[k], 0);
const kinds = {}; for (const f of all) kinds[f.kind] = (kinds[f.kind] || 0) + 1;
out(`sessions since ${SINCE}: ${all.length}; by kind ${JSON.stringify(kinds)}; user messages total ${sum('users')}`);
const ends = {}; for (const f of all) ends[`${f.end} (${f.kind})`] = (ends[`${f.end} (${f.kind})`] || 0) + 1;
out(`how sessions end: ${Object.entries(ends).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}=${v}`).join(' | ')}`);
for (const kind of Object.keys(kinds)) {
  const s = all.filter((f) => f.kind === kind);
  const users = s.map((f) => f.users), turns = s.map((f) => f.turns), calls = s.map((f) => f.calls);
  out(`  ${kind}: turns p50 ${quant(turns, 0.5)} p90 ${quant(turns, 0.9)} max ${quant(turns, 1)} | tool calls p50 ${quant(calls, 0.5)} p90 ${quant(calls, 0.9)} max ${quant(calls, 1)} | user messages p50 ${quant(users, 0.5)} max ${quant(users, 1)}`);
}
const byTool = {}, errByTool = {};
for (const f of all) for (const [k, v] of Object.entries(f.byTool)) byTool[k] = (byTool[k] || 0) + v;
for (const f of all) for (const [k, v] of Object.entries(f.errByTool)) errByTool[k] = (errByTool[k] || 0) + v;
const totalCalls = Object.values(byTool).reduce((t, v) => t + v, 0), totalErr = Object.values(errByTool).reduce((t, v) => t + v, 0);
out(`\ntool calls ${totalCalls}, errors ${totalErr} (${(totalErr / totalCalls * 100).toFixed(1)}%):`);
out('  ' + top(byTool, 22).map(([k, v]) => `${k}=${v}${errByTool[k] ? ` (err ${errByTool[k]}, ${(errByTool[k] / v * 100).toFixed(0)}%)` : ''}`).join(' | '));
const errs = {}; for (const f of all) for (const e of f.errors) errs[e] = (errs[e] || 0) + 1;
out(`error shapes (${Object.keys(errs).length} distinct):`);
for (const [k, v] of top(errs, 24)) out(`  ${String(v).padStart(5)}  ${k}`);
out(`\nharness events: dedup hits ${sum('dedup')} | action-gate refusals ${sum('gate')} | declined by user ${sum('declined')} | truncated tool outputs ${sum('truncated')} | approval prompts ${sum('approvals')} (declined ${sum('approvalsDeclined')}) | weak-model notes ${sum('guardNotes')} | tool outputs with U+FFFD ${sum('mojibake')} in ${all.filter((f) => f.mojibake > 0).length} sessions`);
out(`dedup hits in ${all.filter((f) => f.dedup > 0).length} sessions; truncated outputs in ${all.filter((f) => f.truncated > 0).length} sessions; gate refusals in ${all.filter((f) => f.gate > 0).length} sessions`);

const rep = all.filter((f) => f.repeats >= 5);
out(`\nexact repeats (same tool + same arguments again): ${sum('repeats')} over ${all.length} sessions; sessions with >=5: ${rep.length}; sessions where a single call was made >=8 times: ${all.filter((f) => f.maxRepeat >= 8).length}; max times one call repeated: ${quant(all.map((f) => f.maxRepeat), 1)}`);
const shapes = {}; for (const f of all) for (const [k, v] of f.repeatShapes) shapes[k] = (shapes[k] || 0) + v;
out('most repeated call shapes:');
for (const [k, v] of top(shapes, 14)) out(`  ${String(v).padStart(5)}  ${k}`);
const rr = all.filter((f) => f.maxReread >= 4);
out(`same file read >=4 times in a session: ${rr.length} sessions; max reads of one file: ${quant(all.map((f) => f.maxReread), 1)}`);
const rshapes = {}; for (const f of all) for (const [k, v] of f.rereadShapes) rshapes[k] = (rshapes[k] || 0) + v;
out('most re-read files: ' + top(rshapes, 10).map(([k, v]) => `${k} (${v})`).join(' | '));

const ms = all.flatMap((f) => f.batchMs).filter((x) => x >= 0);
const slow = all.flatMap((f) => f.slow).sort((a, b) => b.ms - a.ms);
out(`\ntool batches ${ms.length}: seconds p50 ${(quant(ms, 0.5) / 1000).toFixed(1)} p90 ${(quant(ms, 0.9) / 1000).toFixed(1)} p99 ${(quant(ms, 0.99) / 1000).toFixed(0)} max ${(quant(ms, 1) / 1000).toFixed(0)} | over 5 min: ${ms.filter((x) => x > 300_000).length} | over 15 min: ${ms.filter((x) => x > 900_000).length}`);
out('slowest batches (what was run):');
for (const s of slow.slice(0, 12)) out(`  ${(s.ms / 60000).toFixed(1).padStart(6)} min  ${clip(s.head, 110)}`);

const withEdits = all.filter((f) => f.edits > 0);
const noCmd = withEdits.filter((f) => !f.cmdAfterLastEdit), noTest = withEdits.filter((f) => !f.testLikeAfterLastEdit);
out(`\nsessions that edited or wrote a file: ${withEdits.length} | no command of any kind after the last edit: ${noCmd.length} (${(noCmd.length / withEdits.length * 100).toFixed(0)}%) | no test-like command or build/diagnostics tool after the last edit: ${noTest.length} (${(noTest.length / withEdits.length * 100).toFixed(0)}%) | of those, final answer says it verified: ${noTest.filter((f) => f.finalClaims).length}`);
out(`brief kind: ${withEdits.filter((f) => f.kind === 'brief').length} with edits, ${withEdits.filter((f) => f.kind === 'brief' && !f.testLikeAfterLastEdit).length} without a test-like check | other kind: ${withEdits.filter((f) => f.kind !== 'brief').length} with edits, ${withEdits.filter((f) => f.kind !== 'brief' && !f.testLikeAfterLastEdit).length} without`);

if (XCHECK) out(`\ncross-check by raw byte search: "[you already ran" ${raw.dedup} vs parsed ${sum('dedup')} | "...[truncated]" ${raw.trunc} vs parsed ${sum('truncated')} | "[action gate]" ${raw.gate} vs parsed ${sum('gate')}`);
