// Read-only. Would a check that ended in an error go unseen? The product reads
// a check from a result that is not an error, with one exception: the edited
// program run to an error is its check. A test run that exits non-zero is not
// read as a check. This counts, over the sessions of a home, the sessions the
// product flags as an unchecked edit that had a command run to an error after
// the last edit a check is owed for, and what those commands were (masked,
// cut). On 2026-12-13 none of the ten was a test or a build: all were searches,
// readers, device probes and one patch script that did not land - which is why
// an error result is not read as a check. The counts alone are printed as JSON,
// and written to `--out` when given - to a file that is not there yet: the
// evidence is appended to, never rewritten.
//   node --import tsx .audit/selfevo/failed-check-census.mjs [--out <file>]
import { existsSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import {
  analyseTrajectory, failureModes, listTranscriptFiles, needsNoCheck, normalise, ranSomething, readTranscriptRecords, shapeMasker, sinceBoundary,
} from '../../../../packages/evolution/src/session-audit.ts';

const home = process.env.HMH_HOME || join(homedir(), '.hmharness');
const mask = await shapeMasker(home);
const show = (s, n) => normalise(mask(String(s ?? ''))).slice(0, n);
const NEVER_RAN = /^Refused before running: '[\w.-]+' does not exist|^Nobody approved this action within the time limit|^User declined this action|^\[action gate\]|^\[you already ran/;
const since = sinceBoundary('2026-11-25');
const sha8 = (s) => createHash('sha256').update(s).digest('hex').slice(0, 8);
const lines = [];
let sessions = 0, flagged = 0, withFailedCheck = 0, withNeverRan = 0;
for (const file of await listTranscriptFiles(home)) {
  const rows = await readTranscriptRecords(file);
  const first = rows.find((r) => r && r.t === 'session/start');
  if (!first || Date.parse(String(first.time ?? '')) < since) continue;
  sessions++;
  const modes = failureModes(analyseTrajectory(rows));
  if (!modes['unverified-edit']) continue;
  flagged++;
  let pending = [], lastOwed = -1, failed = [], never = [];
  rows.forEach((r, i) => {
    if (!r || '__bad' in r) return;
    if (r.t === 'assistant' && Array.isArray(r.tool_calls)) {
      pending = r.tool_calls.map((raw) => { let a = {}; try { a = JSON.parse(String(raw?.function?.arguments || '{}')); } catch {} return { name: String(raw?.function?.name ?? ''), a }; });
      return;
    }
    if (r.t !== 'tool') return;
    const c = pending.shift();
    if (!c) return;
    const o = String(r.output ?? '');
    if (!r.isError && (c.name === 'edit_file' || c.name === 'write_file') && !needsNoCheck(String(c.a?.path ?? ''))) { lastOwed = i; failed = []; never = []; return; }
    if (i > lastOwed && lastOwed >= 0 && c.name === 'run_command' && r.isError) {
      if (NEVER_RAN.test(o)) never.push(i);
      else if (ranSomething(String(c.a?.command ?? ''))) failed.push({ row: i, command: show(c.a?.command, 110), output: show(o, 110) });
    }
  });
  if (never.length) withNeverRan++;
  if (failed.length) { withFailedCheck++; lines.push(`session ${sha8(file)}: ${failed.length} command(s) run to an error after the last owed edit (row ${lastOwed})`); for (const x of failed.slice(0, 3)) lines.push(`   row ${x.row}: ${x.command}\n      => ${x.output}`); }
}
const out = join(tmpdir(), 'hmh-failed-check.txt');
await writeFile(out, [`sessions ${sessions}; flagged as an unchecked edit ${flagged}; of those with a command run to an error after the last owed edit ${withFailedCheck}; with an action that never ran ${withNeverRan}`, ...lines].join('\n') + '\n', 'utf8');
// the counts alone, for publishing: no session, no command
const census = { since: '2026-11-25', sessions, flaggedAsAnUncheckedEdit: flagged, withACommandRunToAnErrorAfterTheLastOwedEdit: withFailedCheck, withAnActionThatNeverRan: withNeverRan };
console.log(JSON.stringify(census));
const at = process.argv.indexOf('--out');
if (at >= 0) {
  const file = process.argv[at + 1];
  if (existsSync(file)) { console.error(`${file} is there already: the evidence is appended to, not rewritten`); process.exit(1); }
  await writeFile(file, JSON.stringify(census, null, 1) + '\n', 'utf8');
}
