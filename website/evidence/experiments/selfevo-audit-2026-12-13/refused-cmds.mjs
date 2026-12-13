// Read-only. Every run_command the host-shell preflight refused since a date,
// and what each one really was.
//
//   never a host pipeline  - the Unix word sat inside double quotes: an argument
//                            of another command (hdc shell "ls /data | grep x")
//   host pipeline          - a Unix word stands bare, outside any quotes
//   translated             - of those: the ones the translator of 2026-12-13 answers
//
// The first two classes come from a scanner written here, with a method of
// its own (where does cmd's quote toggling put each word), so that it can
// disagree with the product. The third needs the product's source: run it
// from a checkout, with the loader, and say --with-product.
//
//   node refused-cmds.mjs --selftest
//   node refused-cmds.mjs [--since 2026-11-25]
//   node --import tsx refused-cmds.mjs --with-product
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { listSessions, out, clip, selfTest, tally, repoRoot } from './lib.mjs';

const UNIX = ['head', 'tail', 'grep', 'awk', 'sed', 'wc', 'cat', 'ls', 'less', 'which'];

/** True for every character of `command` that is outside double quotes, by cmd's own toggling. */
function outsideQuotes(command) {
  const outside = new Array(command.length).fill(false);
  let quoted = false;
  for (let i = 0; i < command.length; i++) {
    if (command[i] === '"') { quoted = !quoted; continue; }
    outside[i] = !quoted;
  }
  return outside;
}

/** Every Unix word of `command` that stands bare: a word of its own, outside double quotes. */
export function bareUnixWords(command) {
  const outside = outsideQuotes(command);
  const found = [];
  for (const m of command.matchAll(/(^|[\s|&;(])([A-Za-z_][\w.-]*)/g)) {
    if (outside[m.index + m[1].length] && UNIX.includes(m[2].toLowerCase())) found.push(m[2].toLowerCase());
  }
  return found;
}

// Known answers, built at runtime: a scanner that agrees with the product by
// construction would be no check, so these are written from what cmd does.
const KNOWN = [
  ['hdc -t 10.0.0.1:10178 shell "ls /data | grep node | head -5; echo ---"', []],
  ['docker exec c sh -c "ls /app 2>/dev/null | head -30"', []],
  ['powershell -NoProfile -Command "Get-Content f | Select-Object -Last 10"', []],
  ['node x.cjs "class ApiClient|constructor\\(|export class ApiError" net/ApiClient.ets', []],
  ['git log --oneline | head -5', ['head']],
  ['cd /d x && grep -n "^## " doc.md | tail -8', ['grep', 'tail']],
  ['findstr /c:"a|b" f | tail -3', ['tail']],
  ['docker exec c ls /app | tail -1', ['ls', 'tail']],
  ['echo "a" | grep b', ['grep']],
  ['echo catalog lattice', []],
  ['C:\\tools\\grep.exe -n x f', []],
  ['git log --oneline|head -5', ['head']],
  ['git log --oneline | HEAD -5', ['head']], // cmd does not care about case
];
function selfCheck() {
  const bad = [];
  for (const [command, want] of KNOWN) {
    const got = bareUnixWords(command);
    if (JSON.stringify(got) !== JSON.stringify(want)) bad.push(`${JSON.stringify(command)}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  }
  return bad;
}

const isEntryPoint = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop());
if (isEntryPoint && process.argv.includes('--selftest')) {
  const redaction = selfTest();
  const scanner = selfCheck();
  if (redaction.length || scanner.length) {
    out('SELFTEST FAILED');
    for (const b of redaction) out(`  redaction: ${b}`);
    for (const b of scanner) out(`  scanner: ${b}`);
    process.exit(1);
  }
  out(`selftest ok: ${KNOWN.length} known answers; built samples, the account name and an address are removed`);
  process.exit(0);
}
if (!isEntryPoint) process.exit(0);

const i = process.argv.indexOf('--since');
const SINCE = i >= 0 ? process.argv[i + 1] : '2026-11-25';
const withProduct = process.argv.includes('--with-product');
let product = null;
if (withProduct) {
  try { product = await import(pathToFileURL(join(repoRoot, 'packages', 'agent', 'src', 'tools.ts')).href); } catch (e) { out('the product could not be loaded (run with: node --import tsx): ' + String(e?.message ?? e).slice(0, 120)); }
}

const light = (s) => String(s ?? '').replace(/[A-Za-z]:[\\/][^\s"'`|]+/g, '<path>').replace(/\s+/g, ' ').trim();
// no prototype: the real refusals include the word `constructor`
const byWord = Object.create(null);
const verdict = {};
const translatedWords = Object.create(null);
const still = [];
const disagreements = [];
let sessions = 0, refused = 0, both = 0;
for (const s of listSessions()) {
  if (s.mtimeMs < Date.parse(SINCE)) continue;
  let rows;
  try { rows = readFileSync(s.file, 'utf8').split('\n').filter((l) => l.trim()).map((l) => { try { return JSON.parse(l); } catch { return null; } }); } catch { continue; }
  if (!(rows.find((r) => r?.t === 'session/start')?.time >= SINCE)) continue;
  sessions++;
  let batch = [], idx = 0;
  for (const r of rows) {
    if (!r) continue;
    if (r.t === 'assistant') {
      batch = Array.isArray(r.tool_calls) ? r.tool_calls.map((c) => { let a = {}; try { a = JSON.parse(c.function?.arguments || '{}'); } catch { /* empty */ } return { name: c.function?.name, a }; }) : [];
      idx = 0;
    } else if (r.t === 'tool') {
      const c = batch[idx++] ?? { name: r.name, a: {} };
      const o = String(r.output ?? '');
      if (!o.startsWith('Refused before running:')) continue;
      const cmd = String(c.a?.command ?? '');
      const word = (/'([\w.-]+)' does not exist/.exec(o)?.[1] ?? '?');
      refused++;
      byWord[word] = (byWord[word] || 0) + 1;
      // the scanner's class
      const bare = bareUnixWords(cmd);
      const cls = bare.length ? 'host pipeline' : 'never a host pipeline';
      let v = cls;
      if (product) {
        both++;
        let p = 'not refused any more';
        if (product.unixPipeOnWindows(cmd, 'win32') !== null) {
          const t = product.posixEquivOnWindows(cmd, { platform: 'win32', node: process.execPath, label: 'gbk' });
          if (t) { p = 'translated'; for (const w of t.words) translatedWords[w] = (translatedWords[w] || 0) + 1; } else { p = 'still refused'; still.push(cmd); }
        }
        verdict[`scanner: ${cls} | product: ${p}`] = (verdict[`scanner: ${cls} | product: ${p}`] || 0) + 1;
        // the two methods must agree on what was never a host pipeline
        if ((cls === 'never a host pipeline') !== (p === 'not refused any more')) disagreements.push(`${cls} | ${p} | ${clip(light(cmd), 150)}`);
      } else {
        verdict[cls] = (verdict[cls] || 0) + 1;
      }
    }
  }
}
out(`sessions ${sessions}; refused commands ${refused}`);
out(`refused word, as the refusal text names it: ${tally(byWord, 20)}`);
out(`class: ${tally(verdict, 10)}`);
if (product) {
  out(`replayed against the translator, ${both} lines: translated, by word: ${tally(translatedWords, 12)}`);
  out(`scanner and product agree on every line: ${disagreements.length === 0}`);
  for (const d of disagreements.slice(0, 20)) out(`  DISAGREE ${d}`);
  const seen = new Map();
  for (const cmd of still) { const k = clip(light(cmd), 150); seen.set(k, (seen.get(k) || 0) + 1); }
  out(`still refused, distinct lines (${seen.size}):`);
  for (const [k, v] of [...seen].sort((a, b) => b[1] - a[1]).slice(0, 30)) out(`  ${String(v).padStart(3)}  ${k}`);
}
