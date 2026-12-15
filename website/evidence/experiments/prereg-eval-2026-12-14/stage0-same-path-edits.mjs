// When one file was edited twice in one batch, did each edit survive? Read from run transcripts, which are
// kept outside the repository: the tool is published with the counts it printed, for whoever holds the runs.
// Before PR #87 (merged 2026-12-15T16:40Z, after the launch of stage 0's second round) edits of one file did
// not wait for each other: two of them in one batch both read the file, and the one written last carried none
// of the other - both reported success. Whether an edit was lost is read off what the run itself saw next:
// the first read of that file after the batch, or the text the next edit of it asked to replace, whichever
// comes first. An edit "landed" if its new text is there; "was lost" if its old text is still there and its
// new text is not. A batch counts under someEditLost when any of its edits was lost.
//   node stage0-same-path-edits.mjs <runs dir> [<runs dir> ...]            counts only
//   node stage0-same-path-edits.mjs <runs dir> [...] --cases               and each batch not fully landed
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const norm = (p) => String(p ?? '').replace(/\\/g, '/').replace(/[a-zA-Z]:/, '').replace(/^\.\//, '').toLowerCase();
const flat = (s) => String(s ?? '').replace(/\r\n/g, '\n');
const head = (s, k) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, k);
const out = { batches: 0, withRealEdits: 0, everyEditLanded: 0, someEditLost: 0, landedAndSuperseded: 0, unknown: 0 };
for (const root of process.argv.slice(2).filter((a) => !a.startsWith('--'))) {
  for (const dir of readdirSync(root).sort()) {
    const file = join(root, dir, 'transcript.json');
    if (!existsSync(file)) continue;
    const list = JSON.parse(readFileSync(file, 'utf8'));
    const messages = Array.isArray(list) ? list : list.messages;
    const callsOf = (m) => (m.role === 'assistant' && Array.isArray(m.tool_calls) ? m.tool_calls.map((c) => { let args = {}; try { args = JSON.parse(c.function?.arguments ?? '{}'); } catch { /* as is */ } return { id: c.id, name: c.function?.name ?? '', args }; }) : []);
    for (let i = 0; i < messages.length; i++) {
      const byPath = new Map();
      for (const c of callsOf(messages[i]).filter((x) => x.name === 'edit_file')) { const p = norm(c.args?.path ?? c.args?.file); byPath.set(p, [...(byPath.get(p) ?? []), c]); }
      for (const [p, cs] of byPath) {
        if (cs.length < 2) continue;
        out.batches++;
        // the edits that change something: one whose old and new text are the same cannot be followed
        const real = cs.filter((c) => flat(c.args?.old_string) !== flat(c.args?.new_string) && String(c.args?.old_string ?? '').trim().length >= 12);
        if (!real.length) { out.unknown++; continue; }
        out.withRealEdits++;
        const verdicts = real.map((c) => {
          const oldText = flat(c.args.old_string), newText = flat(c.args.new_string);
          for (let j = i + 1; j < messages.length; j++) {
            const m = messages[j];
            if (m.role === 'tool') {
              // the call this answers: the assistant message before it that carries its id
              for (let k = j - 1; k >= 0; k--) {
                const c0 = messages[k].role === 'assistant' ? callsOf(messages[k]).find((x) => x.id === m.tool_call_id) : null;
                if (!c0) continue;
                if (c0.name === 'read_file' && norm(c0.args?.path) === p && typeof m.content === 'string') {
                  const seen = flat(m.content);
                  return seen.includes(newText) ? 'landed' : seen.includes(oldText) ? 'lost' : 'unknown';
                }
                break;
              }
            }
            for (const x of callsOf(m)) {
              if ((x.name === 'edit_file' || x.name === 'write_file') && norm(x.args?.path ?? x.args?.file) === p) {
                const asks = flat(x.name === 'edit_file' ? x.args?.old_string : x.args?.content);
                return asks.includes(newText.slice(0, 30)) ? 'landed' : asks.includes(oldText.slice(0, 30)) ? 'lost' : 'superseded';
              }
            }
          }
          return 'unknown';
        });
        const all = (v) => verdicts.every((x) => x === v), any = (v) => verdicts.some((x) => x === v);
        if (all('landed')) out.everyEditLanded++;
        else if (any('lost')) out.someEditLost++;
        else if (any('landed')) out.landedAndSuperseded++;
        else out.unknown++;
        if (!all('landed') && process.argv.includes('--cases')) console.log(`${dir}: turn ${i}, ${verdicts.join(' / ')} - ${p.slice(-46)}: ${real.map((c) => `"${head(c.args?.old_string, 40)}" -> "${head(c.args?.new_string, 40)}"`).join('  ;  ')}`);
      }
    }
  }
}
console.log(JSON.stringify(out));
