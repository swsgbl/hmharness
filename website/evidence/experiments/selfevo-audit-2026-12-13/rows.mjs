// Read-only probe: the tool results of one session between two rows - what ran
// and what it printed, masked. To settle an excerpt that does not say enough
// (a check whose output went to a file leaves nothing for a rule to read).
//   node --import tsx .audit/selfevo/rows.mjs <session sha8 prefix> <from row> <to row>
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { listTranscriptFiles, readTranscriptRecords, shapeMasker, normalise } from '../../../../packages/evolution/src/session-audit.ts';

const [want, fromS, toS] = process.argv.slice(2);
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
    if (i < Number(fromS) || i > Number(toS)) return;
    if (r.t === 'tool') {
      const c = pending.shift();
      const o = String(r.output ?? '');
      lines.push(`row ${i} ${r.name ?? c?.name ?? '?'} isError=${r.isError === true} outChars ${o.length}`);
      lines.push(`   cmd: ${normalise(mask(String(c?.a?.command ?? c?.a?.path ?? c?.a?.file_path ?? ''))).slice(0, 150)}`);
      lines.push(`   out: ${normalise(mask(o)).slice(0, 110)}`);
    } else if (r.t === 'final') lines.push(`row ${i} FINAL ${normalise(mask(String(r.text ?? ''))).slice(0, 80)}`);
  });
  break;
}
const out = join(tmpdir(), 'hmh-rows.txt');
await writeFile(out, lines.join('\n') + '\n', 'utf8');
console.log(`${lines.length} lines written to ${out}`);
