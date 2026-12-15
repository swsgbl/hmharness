// Does a home's learned things carry a scope? Counts only - never a note, an insight or a workspace path.
//   node real-home-counts.mjs <home directory>
// Reads three files and nothing else: workspaces.json, memory/memory.md, insights/insights.jsonl.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const home = process.argv[2];
if (!home) { console.error('usage: real-home-counts.mjs <home directory>'); process.exit(2); }
const read = (file) => { try { return readFileSync(join(home, file), 'utf8'); } catch { return null; } };

let registry = 'no registry';
const raw = read('workspaces.json');
if (raw !== null) {
  try {
    const j = JSON.parse(raw);
    registry = Array.isArray(j) ? `a bare array, ${j.length} workspace(s)` : `${Object.keys(j).sort().join(',')}, ${(j.items ?? j.workspaces ?? []).length} workspace(s)`;
  } catch { registry = 'unreadable'; }
}
console.log(`registry: ${registry}`);

const memory = read(join('memory', 'memory.md'));
if (memory === null) console.log('notes: no memory file');
else {
  const notes = memory.split('\n').filter((l) => /^\s*-\s*\[/.test(l));
  console.log(`notes: ${notes.length}, with a [ws:<name>] tag: ${notes.filter((l) => /\[ws:[^\]]+\]\s*$/.test(l)).length}`);
}

const archive = read(join('insights', 'insights.jsonl'));
if (archive === null) console.log('insights: no archive');
else {
  const rows = archive.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter((r) => r && typeof r === 'object');
  console.log(`insights: ${rows.length}, with a workspace field: ${rows.filter((r) => typeof r.workspace === 'string' && r.workspace).length}`);
}
