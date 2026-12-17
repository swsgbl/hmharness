// The four rows of each scripted session of the context-management skeleton, short: name, right/asked,
// and the side calls (handoffs written). For comparing one default with another.
//   node bench-rows.mjs <bench --json output file> [...]
import { readFileSync } from 'node:fs';

for (const file of process.argv.slice(2)) {
  const text = readFileSync(file, 'utf8');
  const at = text.indexOf('{');
  let j;
  try { j = JSON.parse(text.slice(at)); } catch { console.log(`${file}: could not parse - ${text.slice(0, 200).replace(/\s+/g, ' ')}`); continue; }
  for (const s of j.sessions ?? []) {
    for (const r of s.rows ?? []) {
      const side = r.sideCalls ?? {};
      console.log(`${s.name.padEnd(9)} ${String(r.name).padEnd(22)} ${String(r.right).padStart(3)}/${r.asked}  handoffs ${side.handoff ?? '-'} digests ${side.digest ?? '-'} other ${side.other ?? '-'}  compactions ${r.compactions ?? '-'}  largest ${r.largestRequestChars}`);
    }
  }
}
