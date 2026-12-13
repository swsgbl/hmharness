// Read-only probe: where was one named file written, and which later commands
// name it. For a file the excerpt already shows (editsOwedPaths); the name is
// passed on the command line and matched as a plain substring.
//   node --import tsx .audit/selfevo/file-rows.mjs <session sha8 prefix> <file name>
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { listTranscriptFiles, readTranscriptRecords, shapeMasker, normalise } from '../../../../packages/evolution/src/session-audit.ts';

const [want, needle] = process.argv.slice(2);
const home = process.env.HMH_HOME || join(homedir(), '.hmharness');
const mask = await shapeMasker(home);
const sha8 = (s) => createHash('sha256').update(s).digest('hex').slice(0, 8);
const lines = [];
for (const file of await listTranscriptFiles(home)) {
  if (!sha8(file).startsWith(want)) continue;
  const rows = await readTranscriptRecords(file);
  let pending = [];
  rows.forEach((r, i) => {
    if (!r || '__bad' in r) return;
    if (r.t === 'assistant' && Array.isArray(r.tool_calls)) pending = r.tool_calls.map((c) => { let a = {}; try { a = JSON.parse(String(c?.function?.arguments || '{}')); } catch {} return { name: String(c?.function?.name ?? ''), a }; });
    if (r.t !== 'tool') return;
    const c = pending.shift();
    const name = r.name ?? c?.name ?? '?';
    const path = String(c?.a?.path ?? c?.a?.file_path ?? '');
    const text = String(c?.a?.command ?? '');
    if (path.includes(needle)) lines.push(`row ${i} ${name} to the file - ${r.isError === true ? 'ended with an error' : 'ended without error'}`);
    else if (text.toLowerCase().includes(needle.toLowerCase())) {
      const first = text.toLowerCase().indexOf(needle.toLowerCase());
      lines.push(`row ${i} ${name} names it: …${normalise(mask(text.slice(Math.max(0, first - 60), first + needle.length + 20))).replace(/\s+/g, ' ')}… - ${r.isError === true ? 'ended with an error' : 'ended without error'}`);
    }
  });
  break;
}
const out = join(tmpdir(), 'hmh-file-rows.txt');
await writeFile(out, lines.length ? lines.join('\n') + '\n' : '(nothing)\n', 'utf8');
console.log(`${lines.length} lines written to ${out}`);
