// What the tools returned in a run, call by call: the tool, its argument, and the length of what came
// back (as the run's trace keeps it) - with a mark for a repeat answered by the loop's ring and for an
// output that was cut. Counts and lengths only, no text.
//   node trace-sizes.mjs <gate run dir> [...]
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

for (const dir of process.argv.slice(2)) {
  const name = dir.replace(/[\\/]+$/, '').split(/[\\/]/).pop();
  console.log(`== ${name}`);
  let pending = null;
  const lens = [];
  for (const l of readFileSync(join(dir, 'trace.jsonl'), 'utf8').split('\n').filter(Boolean)) {
    let e; try { e = JSON.parse(l); } catch { continue; }
    if (e.kind === 'tool_call') { pending = e; continue; }
    if (e.kind !== 'tool_result' || !pending) continue;
    const o = typeof e.output === 'string' ? e.output : JSON.stringify(e.output ?? '');
    lens.push(o.length);
    const a = pending.args ?? {};
    const arg = a.path ?? a.id ?? (a.offset !== undefined ? `offset ${a.offset}` : '') ?? '';
    const marks = [o.startsWith('[you already ran') ? 'dedup note' : '', o.includes('truncated]') ? 'cut' : '', o.includes('chars ') && o.includes(' of ') ? 'paged' : ''].filter(Boolean).join(',');
    console.log(`  ${String(pending.name).padEnd(15)} ${String(arg).slice(0, 60).padEnd(60)} ${String(o.length).padStart(6)}${marks ? '  ' + marks : ''}`);
    pending = null;
  }
  const over = lens.filter((n) => n > 8_000).length;
  console.log(`  results ${lens.length}, together ${lens.reduce((x, y) => x + y, 0)} chars, largest ${Math.max(0, ...lens)}, over 8,000: ${over}`);
}
