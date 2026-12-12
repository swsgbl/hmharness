// Mutation run for the transcript detectors: break one line at a time and
// require the known-answer checks to notice. A mutant that still passes every
// check means the checks are not testing that behaviour.
//   node website/evidence/experiments/selfevo-audit-2026-12-13/det-mutate.mjs
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pathToFileURL } from 'node:url';
import { runChecks } from './det-checks.mjs';
import * as orig from './traj-features.mjs';

const SRC = join(dirname(fileURLToPath(import.meta.url)), 'traj-features.mjs');
const src = readFileSync(SRC, 'utf8');
const DROP = ';';
const MUT = [
  ['dedup hit not counted', "if (o.startsWith('[you already ran')) f.dedup++;", DROP],
  ['garbled output not counted', "if (o.includes('\uFFFD')) f.mojibake++;", DROP],
  ['gate refusal not counted', "if (o.startsWith('[action gate]')) f.gate++;", DROP],
  ['truncation looked for at the start', "if (o.endsWith('...[truncated]')) f.truncated++;", "if (o.startsWith('...[truncated]')) f.truncated++;"],
  ['declined result not counted', "if (o.startsWith('User declined this action')) f.declined++;", DROP],
  ['declined approval not counted', "if (r.t === 'approval') { f.approvals++; if (r.granted === false) f.approvalsDeclined++; continue; }", "if (r.t === 'approval') { f.approvals++; continue; }"],
  ['edits not recognised', 'if (c && EDIT_TOOLS.has(c.name)) {', 'if (c && EDIT_TOOLS.has(c.name) && false) {'],
  ['a plain command after the edit ignored', "if (c.name === 'run_command' || VERIFY_TOOLS.has(c.name)) f.cmdAfterLastEdit = true;", "if (VERIFY_TOOLS.has(c.name)) f.cmdAfterLastEdit = true;"],
  ['test-like commands not recognised', 'const TEST_LIKE = /\\b(tests?\\b|tsc|typecheck|lint|build|hvigorw?|node --check|vitest|jest|pytest|npm run|check)/i;', 'const TEST_LIKE = /nevermatchesxyz/i;'],
  ['verify tool after the edit ignored', 'if (VERIFY_TOOLS.has(c.name)) f.verifyAfterLastEdit = true;', DROP],
  // two deliberate breaks are left out as EQUIVALENT (behaviour does not change,
  // so a survival would say nothing about the checks): dropping `f.edits > 0`
  // (every edit resets the flags, so a check before the first edit cannot
  // leak), and dropping `&& !hit` on the claim (no valve ending of the product
  // contains a verification word).
  ['valve endings read as done', "f.end = hit ? hit[0] : 'done';", "f.end = 'done';"],
  ['second occurrence of a call not a repeat', 'if (n > 1) { f.repeats++;', 'if (n > 2) { f.repeats++;'],
  ['longest repeat not tracked', 'if (n > f.maxRepeat) f.maxRepeat = n;', DROP],
  ['most re-read file not tracked', 'if (k > f.maxReread) f.maxReread = k;', DROP],
  ['errors not tallied', 'if (r.isError) { f.errByTool[name]', "if (r.isError && name === 'nope') { f.errByTool[name]"],
  ['weak-model note not counted', "if (INJECT.test(String(r.text ?? ''))) f.guardNotes++;", DROP],
  ['tool result paired with the wrong call', 'const c = pending.shift();', 'const c = pending[0];'],
  ['slow bar moved to ten minutes', 'if (ms !== null && ms > 60_000) f.slow.push({ ms, head: batchHead }); batchStart = null; }', 'if (ms !== null && ms > 600_000) f.slow.push({ ms, head: batchHead }); batchStart = null; }'],
  ['calls not counted', 'f.calls++;', DROP],
  ['brief kind never matches', '/^【新会话/.test(firstUser)', '/^【新會話/.test(firstUser)'],
  ['paths left in error shapes', ".replace(/[A-Za-z]:[\\\\/][^\\s\"'`|]+/g, '<path>')", ''],
  ['reads not tracked', "if (c.name === 'read_file') { const p = String(c.args?.path ?? '?');", "if (c.name === 'read_fileX') { const p = String(c.args?.path ?? '?');"],
  ['user messages not counted', 'f.users++;', DROP],
  ['verification words not recognised', 'const CLAIM = /(验证|已测试|测试通过|自测|test(?:ed|s? pass|s passed)|verified|passes|all green|通过校验|确认无(?:误|问题))/i;', 'const CLAIM = /(nevermatches)/i;'],
  ['stuck ending not recognised', "['idle', /^Agent appears stuck:/],", "['idle', /^Agent appears stuckX:/],"],
  ['no ending ever matched', 'const hit = VALVE.find(([, re]) => re.test(text));', 'const hit = undefined;'],
  ['batch timing never taken', 'if (batchStart !== null && Number.isFinite(batchStart) && r.time) {', 'if (false) {'],
  ['verification state kept across a later edit', 'f.cmdAfterLastEdit = false; f.verifyAfterLastEdit = false; f.testLikeAfterLastEdit = false; }', '}'],
  ['first user message not kept', "if (!f.firstUser) f.firstUser = String(r.text ?? '');", DROP],
];

const base = runChecks(orig.analyse, orig.kindOf);
if (base.length) { console.log('the unmodified detectors already fail: ' + base.join('; ')); process.exit(2); }
const dir = mkdtempSync(join(tmpdir(), 'det-mut-'));
const rows = [];
try {
  for (const [label, from, to] of MUT) {
    const n = src.split(from).length - 1;
    if (n !== 1) { rows.push([label, `NOT APPLIED (${n} occurrences)`]); continue; }
    const file = join(dir, 'm.mjs');
    writeFileSync(file, src.replace(from, to));
    let mod;
    try { mod = await import(pathToFileURL(file).href + '?v=' + rows.length); } catch (e) { rows.push([label, 'UNLOADABLE: ' + String(e.message).slice(0, 60)]); continue; }
    const bad = runChecks(mod.analyse, mod.kindOf);
    rows.push([label, bad.length ? `killed (${bad.length}: ${bad[0].slice(0, 70)})` : 'SURVIVED']);
  }
} finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
for (const [l, r] of rows) console.log(`  ${r.padEnd(104)} ${l}`);
const weak = rows.filter(([, r]) => !r.startsWith('killed'));
console.log(weak.length ? `MUTATION RUN WEAK: ${weak.length} of ${rows.length} not killed` : `mutation run ok: all ${rows.length} mutants killed by the known-answer checks`);
process.exit(weak.length ? 1 : 0);
