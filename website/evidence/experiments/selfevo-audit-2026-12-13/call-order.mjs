// Read-only. The order of the tool calls of one session, run-length coded by
// call (name + arguments): where the same call comes right after its own result
// and where other calls sit in between. To read what a loop looks like in the
// raw material before saying what a loop is. Arguments are not printed.
//   node --import tsx .audit/selfevo/call-order.mjs <session sha8 prefix> [from row] [to row]
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { listTranscriptFiles, readTranscriptRecords } from '../../../../packages/evolution/src/session-audit.ts';

const [want, fromS = '0', toS = '99999'] = process.argv.slice(2);
const home = process.env.HMH_HOME || join(homedir(), '.hmharness');
const sha8 = (s) => createHash('sha256').update(s).digest('hex').slice(0, 8);
const lines = [];
for (const file of await listTranscriptFiles(home)) {
  if (!sha8(file).startsWith(want)) continue;
  const rows = await readTranscriptRecords(file);
  let pending = [];
  const ids = new Map();
  const idOf = (c) => { const k = c.name + ':' + JSON.stringify(c.a); if (!ids.has(k)) ids.set(k, String.fromCharCode(65 + ids.size % 26) + (ids.size >= 26 ? Math.floor(ids.size / 26) : '')); return ids.get(k); };
  let last = '', run = 0, lastRow = 0;
  const flush = () => { if (run) lines.push(`${lastRow - run + 1}-${lastRow}: ${last} x${run}`); };
  rows.forEach((r, i) => {
    if (!r || '__bad' in r) return;
    if (r.t === 'assistant' && Array.isArray(r.tool_calls)) pending = r.tool_calls.map((raw) => { let a = {}; try { a = JSON.parse(String(raw?.function?.arguments || '{}')); } catch {} return { name: String(raw?.function?.name ?? ''), a }; });
    if (r.t === 'tool') {
      const c = pending.shift();
      if (!c || i < Number(fromS) || i > Number(toS)) return;
      const label = `${c.name}#${idOf(c)}${r.isError ? '!' : ''}`;
      if (label === last) run++; else { flush(); last = label; run = 1; }
      lastRow = i;
    }
  });
  flush();
  break;
}
const out = join(tmpdir(), 'hmh-call-order.txt');
await writeFile(out, lines.join('\n') + '\n', 'utf8');
console.log(`${lines.length} runs written to ${out}`);
