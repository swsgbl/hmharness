// Read-only. The sessions with one call made eight times or more, and for each
// such call how many different results it had - to say why a loop the first
// measurement counted is no longer counted. What was typed is masked and cut
// into a temporary file; the counts alone are printed as JSON, and written to
// `--out` when given - to a file that is not there yet: the evidence is
// appended to, never rewritten.
//   node --import tsx .audit/selfevo/loops-census.mjs [--out <file>]
import { existsSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { analyseTrajectory, listTranscriptFiles, normalise, readTranscriptRecords, shapeMasker, sinceBoundary } from '../../../../packages/evolution/src/session-audit.ts';

const home = process.env.HMH_HOME || join(homedir(), '.hmharness');
const mask = await shapeMasker(home);
const show = (s, n) => normalise(mask(String(s ?? ''))).slice(0, n);
const since = sinceBoundary('2026-11-25');
const sha8 = (s) => createHash('sha256').update(s).digest('hex').slice(0, 8);
const lines = [], censusRows = [];
for (const file of await listTranscriptFiles(home)) {
  const rows = await readTranscriptRecords(file);
  const first = rows.find((r) => r && r.t === 'session/start');
  if (!first || Date.parse(String(first.time ?? '')) < since) continue;
  const f = analyseTrajectory(rows);
  if (f.maxRepeat < 8) continue;
  censusRows.push({ session: sha8(file), loopsTheProductCounts: f.repeatLoops, calls: [] });
  let pending = [];
  const calls = new Map();
  rows.forEach((r) => {
    if (!r || '__bad' in r) return;
    if (r.t === 'assistant' && Array.isArray(r.tool_calls)) {
      pending = r.tool_calls.map((raw) => { let a = {}; try { a = JSON.parse(String(raw?.function?.arguments || '{}')); } catch {} return { name: String(raw?.function?.name ?? ''), a }; });
      return;
    }
    if (r.t !== 'tool') return;
    const c = pending.shift();
    if (!c) return;
    const key = c.name + ':' + JSON.stringify(c.a);
    const e = calls.get(key) ?? { name: c.name, n: 0, results: new Set(), errors: 0 };
    e.n++; e.results.add(String(r.output ?? '')); if (r.isError) e.errors++;
    calls.set(key, e);
  });
  for (const [key, e] of calls) {
    if (e.n < 8) continue;
    lines.push(`session ${sha8(file)}: ${e.name} x${e.n}, ${e.results.size} different result(s), ${e.errors} ended with an error; still counted as a loop: ${f.repeatLoops}`);
    lines.push(`   call: ${show(key.slice(e.name.length + 1), 160)}`);
    // the counts alone: what was typed is not published
    censusRows[censusRows.length - 1].calls.push({ tool: e.name, times: e.n, differentResults: e.results.size, endedWithAnError: e.errors });
  }
}
const out = join(tmpdir(), 'hmh-loops.txt');
await writeFile(out, lines.length ? lines.join('\n') + '\n' : '(no session has one call made eight times or more)\n', 'utf8');
// the counts alone: what was typed is not published
const census = { since: '2026-11-25', sessionsWithACallMadeEightTimesOrMore: censusRows.length, sessionsTheProductCountsAsALoop: censusRows.filter((s) => s.loopsTheProductCounts > 0).length, sessions: censusRows };
console.log(JSON.stringify(census, null, 1));
const at = process.argv.indexOf('--out');
if (at >= 0) {
  const file = process.argv[at + 1];
  if (existsSync(file)) { console.error(`${file} is there already: the evidence is appended to, not rewritten`); process.exit(1); }
  await writeFile(file, JSON.stringify(census, null, 1) + '\n', 'utf8');
}
