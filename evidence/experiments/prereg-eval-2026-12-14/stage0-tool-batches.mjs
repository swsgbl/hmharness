// How the model batches its tool calls, read from run transcripts (counts only; prints no task text).
// The transcripts are kept outside the repository; the counts this printed are in stage0-v2.md.
// usage: node stage0-tool-batches.mjs <runs dir with <run>/transcript.json>
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const root = process.argv[2];
if (!root) { console.error('usage: tool-batches.mjs <runs dir>'); process.exit(2); }
// a call that changes something outside its own answer
const STATE = /^(write_file|edit_file|run_command|run_shell|shell|spawn_agent|hmh_|browser_(navigate|click|type|scroll)|extension_page_act|desktop_|harmony_(install|run|build|uninstall|push|hdc))/;
const FILE_OP = /^(write_file|edit_file|read_file)$/;
const reads = new Map();
const counts = { runs: 0, unreadable: 0, batches: 0, parallel: 0, allRead: 0, mixed: 0, allState: 0, twoFileOps: 0, samePathFileOps: 0, writeThenCommand: 0, commandThenWrite: 0, twoEditsSamePath: 0 };
const names = new Map();
const pathOf = (name, args) => {
  if (!FILE_OP.test(name)) return null;
  const p = args?.path ?? args?.file ?? args?.filePath;
  return typeof p === 'string' ? p.replace(/\\/g, '/').replace(/[a-zA-Z]:/, '').toLowerCase() : null;
};
for (const dir of readdirSync(root)) {
  const file = join(root, dir, 'transcript.json');
  if (!existsSync(file)) continue;
  let messages;
  try { messages = JSON.parse(readFileSync(file, 'utf8')); } catch { counts.unreadable++; continue; }
  const list = Array.isArray(messages) ? messages : messages.messages;
  if (!Array.isArray(list)) { counts.unreadable++; continue; }
  counts.runs++;
  for (const m of list) {
    if (m.role !== 'assistant' || !Array.isArray(m.tool_calls) || m.tool_calls.length === 0) continue;
    counts.batches++;
    const calls = m.tool_calls.map((c) => {
      let args = {};
      try { args = JSON.parse(c.function?.arguments ?? '{}'); } catch { /* unreadable arguments: counted as no path */ }
      const name = c.function?.name ?? '';
      names.set(name, (names.get(name) ?? 0) + 1);
      return { name, args, path: pathOf(name, args) };
    });
    if (calls.length < 2) continue;
    counts.parallel++;
    const state = calls.filter((c) => STATE.test(c.name)).length;
    if (state === 0) counts.allRead++;
    else if (state === calls.length) counts.allState++;
    else counts.mixed++;
    const fileOps = calls.filter((c) => FILE_OP.test(c.name));
    if (fileOps.length >= 2) counts.twoFileOps++;
    const paths = fileOps.map((c) => c.path).filter(Boolean);
    if (new Set(paths).size < paths.length) counts.samePathFileOps++;
    const edits = calls.filter((c) => c.name === 'edit_file' || c.name === 'write_file').map((c) => c.path).filter(Boolean);
    if (new Set(edits).size < edits.length) counts.twoEditsSamePath++;
    const firstWrite = calls.findIndex((c) => c.name === 'edit_file' || c.name === 'write_file');
    const firstCommand = calls.findIndex((c) => /^run_command|^shell$/.test(c.name));
    if (firstWrite >= 0 && firstCommand >= 0) { if (firstWrite < firstCommand) counts.writeThenCommand++; else counts.commandThenWrite++; }
    // a file written and the tests run in one batch: the tests may read the file before the write lands
    const firstTest = calls.findIndex((c) => c.name === 'run_tests');
    if (firstWrite >= 0 && firstTest >= 0) { if (firstWrite < firstTest) counts.writeThenTests = (counts.writeThenTests ?? 0) + 1; else counts.testsThenWrite = (counts.testsThenWrite ?? 0) + 1; }
    if (firstTest >= 0) counts.batchesWithTests = (counts.batchesWithTests ?? 0) + 1;
  }
}
console.log(JSON.stringify(counts));
console.log('tool names, by calls: ' + [...names.entries()].sort((a, b) => b[1] - a[1]).map(([n, k]) => `${n}=${k}`).join(' '));
