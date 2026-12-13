// Read-only. Looks for CREDENTIAL PREFIXES in the tracked files of this
// repository: a key that was cut in the middle before the redaction ran
// matches no key shape (sk- needs 20 characters after it), so every gate that
// looks for whole keys lets the first half through. Prints where the halves
// are - a shape, the length of the remainder, a fingerprint - never what they
// are. Run on 2026-12-13 (3154 tracked text files, before this script was
// added): 55 candidates, all test samples, placeholders, public paper ids and a
// gateway's name; none a key's start.
//
//   node website/evidence/experiments/selfevo-audit-2026-12-13/cut-key-shapes.mjs
//   node website/evidence/experiments/selfevo-audit-2026-12-13/cut-key-shapes.mjs --dir <dir>
//   node website/evidence/experiments/selfevo-audit-2026-12-13/cut-key-shapes.mjs --selftest
// Samples are built at run time from pieces that are not credentials.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const TEXT = new Set(['.md', '.json', '.jsonl', '.txt', '.html', '.mjs', '.cjs', '.ts', '.js', '.yml', '.yaml', '.csv', '.log', '.xml', '.toml']);
const MAX = 64 * 1024 * 1024;

// [name, regex]: the capture group is what follows the prefix, and must not be followed by more of the same alphabet
const SHAPES = [
  ['sk', /\bsk-([A-Za-z0-9]{3,19})(?![A-Za-z0-9])/g],
  ['npm', /\bnpm_([A-Za-z0-9]{3,19})(?![A-Za-z0-9])/g],
  ['gh', /\bgh[pousr]_([A-Za-z0-9]{3,19})(?![A-Za-z0-9])/g],
  ['github_pat', /\bgithub_pat_([A-Za-z0-9_]{3,39})(?![A-Za-z0-9_])/g],
  ['zhipu', /\b([0-9a-f]{8,31})\.([A-Za-z0-9]{1,15})(?![A-Za-z0-9])/g],
  ['zhipu-no-dot', /\b[0-9a-f]{32}(?![0-9a-f])/g],
  ['ark', /\bark-([0-9a-f-]{4,})(?![0-9a-f-])/g],
  ['nvapi', /\bnvapi-([A-Za-z0-9_-]{3,19})(?![A-Za-z0-9_-])/g],
  ['freellm', /\bfreellmapi-([A-Za-z0-9-]{3,15})(?![A-Za-z0-9-])/g],
  ['bearer', /\bBearer\s+([A-Za-z0-9._-]{4,19})(?![A-Za-z0-9._-])/gi],
];
const fp = (s) => createHash('sha256').update(s).digest('hex').slice(0, 10);

/** Every candidate in `files`: { file, line, name, len, fp } - never the text itself. */
function scan(files) {
  const hits = [];
  let read = 0, skippedBig = 0;
  for (const file of files) {
    let st;
    try { st = statSync(file); } catch { continue; }
    if (st.size > MAX) { skippedBig++; continue; }
    let text;
    try { text = readFileSync(file, 'utf8'); } catch { continue; }
    read++;
    for (const [name, re] of SHAPES) {
      for (const m of text.matchAll(re)) {
        const rest = m[1] ?? m[0]; // a shape without a capture group reports its whole match
        const tail = m[2] ? `.${m[2].length}` : ''; // the zhipu shape has two parts: hex before the dot, the remainder after it
        hits.push({ file, line: text.slice(0, m.index).split('\n').length, name, len: rest.length, tail, fp: fp(rest) });
      }
    }
  }
  return { hits, read, skippedBig };
}

function* walkDir(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== '.git') yield* walkDir(p); continue; }
    yield p;
  }
}

function selftest() {
  const dir = mkdtempSync(join(tmpdir(), 'prefix-scan-'));
  const piece = 'qZ7' + 'wL3';
  const bad = [];
  try {
    writeFileSync(join(dir, 'a.md'), `cut in the middle: sk-${piece.repeat(2)} and more words\n`, 'utf8');           // 12 characters after sk-: a cut key
    writeFileSync(join(dir, 'b.jsonl'), JSON.stringify({ task: `key ${'ab12'.repeat(6)}.${'Cd'}` }) + '\n', 'utf8'); // 24 hex, a dot, two characters: a cut key of the other shape
    writeFileSync(join(dir, 'c.txt'), `whole keys are the other gate's business: sk-${piece.repeat(6)} x\n`, 'utf8');   // 36 characters: not reported here
    writeFileSync(join(dir, 'd.log'), 'plain words only, a task about sk-learn modelling\n', 'utf8');                   // sk-learn is listed (4 characters) for a person to read
    writeFileSync(join(dir, 'e.bin'), `sk-${piece.repeat(2)}`, 'utf8');                                                // not a text extension: not read
    writeFileSync(join(dir, 'f.yml'), `Authorization: Bearer ${piece.repeat(2)}\n`, 'utf8');                           // the same cut behind "Bearer": no prefix shape, found by the word before it
    writeFileSync(join(dir, 'g.json'), JSON.stringify({ key: `${'ab12'.repeat(8)}.${'Cd'.repeat(8)}` }) + '\n', 'utf8'); // 32 hex, a dot, 16 characters: a whole key of the other shape, not reported here
    writeFileSync(join(dir, 'h.txt'), `authorization: bearer ${'mN8'.repeat(3)}\n`, 'utf8');                               // the word before it in lower case
    const { hits, read } = scan([...walkDir(dir)].filter((f) => TEXT.has(extname(f).toLowerCase())));
    if (read !== 7) bad.push(`read ${read} files, want 7`);
    const at = (name, file) => hits.filter((h) => h.name === name && h.file.endsWith(file)).length;
    if (at('sk', 'a.md') !== 1) bad.push(`the cut key in a.md: ${at('sk', 'a.md')} hits, want 1`);
    if (at('zhipu', 'b.jsonl') !== 1) bad.push(`the cut key in b.jsonl: ${at('zhipu', 'b.jsonl')} hits, want 1`);
    if (at('bearer', 'f.yml') !== 1) bad.push(`the cut key behind Bearer: ${at('bearer', 'f.yml')} hits, want 1`);
    if (at('bearer', 'h.txt') !== 1) bad.push(`the cut key behind bearer in lower case: ${at('bearer', 'h.txt')} hits, want 1`);
    if (at('zhipu', 'g.json') !== 0) bad.push('a whole key of the two-part shape was reported as a cut one');
    const one = (name, file) => hits.find((h) => h.name === name && h.file.endsWith(file)) ?? {};
    if (one('sk', 'a.md').len !== 12 || one('sk', 'a.md').fp !== fp(piece.repeat(2))) bad.push(`what is reported for a.md: ${one('sk', 'a.md').len} characters, not the 12 that follow sk-`);
    if (one('zhipu', 'b.jsonl').len !== 24 || one('zhipu', 'b.jsonl').tail !== '.2') bad.push(`what is reported for b.jsonl: ${one('zhipu', 'b.jsonl').len}${one('zhipu', 'b.jsonl').tail}, not 24 before the dot and 2 after`);
    if (at('sk', 'c.txt') !== 0) bad.push('a whole key was reported as a cut one');
    if (at('sk', 'd.log') !== 1) bad.push('a short remainder was not listed');
    if (hits.some((h) => h.file.endsWith('e.bin'))) bad.push('a non-text file was read');
    for (const k of ['file', 'line', 'name', 'len', 'tail', 'fp']) if (hits.some((h) => !(k in h))) bad.push(`a hit lacks ${k}`);
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
  console.log(bad.length ? 'SELFTEST FAILED: ' + bad.join('; ') : 'selftest ok: a cut key is found in each of its three shapes, a whole one is left to the whole-key gate, nothing but a fingerprint leaves');
  process.exit(bad.length ? 1 : 0);
}

if (process.argv.includes('--selftest')) selftest();
const dirFlag = process.argv.indexOf('--dir');
let files;
if (dirFlag >= 0) files = [...walkDir(process.argv[dirFlag + 1])].filter((f) => TEXT.has(extname(f).toLowerCase()));
else {
  const tracked = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 << 20 }).split('\n').filter(Boolean);
  files = tracked.filter((f) => TEXT.has(extname(f).toLowerCase())).map((f) => join(ROOT, f));
}
const { hits, read, skippedBig } = scan(files);
console.log(`files scanned ${read}${skippedBig ? `, skipped as too large ${skippedBig}` : ''}`);
const byName = {};
for (const h of hits) byName[h.name] = (byName[h.name] || 0) + 1;
console.log('candidates by shape: ' + (Object.keys(byName).length ? Object.entries(byName).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}=${v}`).join(' | ') : 'none'));
// the same remainder seen in many places is one thing: list it once with where
const seen = new Map();
for (const h of hits) {
  const k = `${h.name}:${h.fp}:${h.len}${h.tail}`;
  if (!seen.has(k)) seen.set(k, { ...h, places: [] });
  seen.get(k).places.push(`${h.file.slice(ROOT.length + 1)}:${h.line}`);
}
// `len` is how many characters follow the prefix (for the zhipu shape: before the dot, then `.n` after it)
for (const h of [...seen.values()].sort((a, b) => b.places.length - a.places.length).slice(0, 120)) {
  console.log(`  ${h.name.padEnd(13)} len ${String(h.len).padStart(2)}${h.tail}  fp ${h.fp}  x${h.places.length}  ${h.places.slice(0, 3).join(' , ')}${h.places.length > 3 ? ' …' : ''}`);
}
