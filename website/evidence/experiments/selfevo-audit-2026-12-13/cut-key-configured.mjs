// Read-only. Are the credentials configured on THIS machine in the tracked
// files of this repository - whole, or cut in the middle? A cut key matters as
// much as a whole one: the redaction that runs on what leaves the machine used
// to match whole values and whole key shapes, so the first half of a key passed
// every gate. The values come from where the repository's own gate takes them
// (the home's config and the environment variables named like a credential;
// scripts/secret-gate.cjs), stay in memory, and are never printed: a hit is a
// file, a line, how many characters matched, and a fingerprint of the value.
//
// Run on 2026-12-13 on the tracked files (3154 text files, before these two
// scripts were added): 0 whole, 0 starts of 12 characters or more (what the
// gate counts), 1200 matches of 6-11 characters - a provider's public prefix
// (`github_pat_`, `freellmapi-`, `nvapi-`) and ordinary words.
//
//   node website/evidence/experiments/selfevo-audit-2026-12-13/cut-key-configured.mjs               tracked files
//   node website/evidence/experiments/selfevo-audit-2026-12-13/cut-key-configured.mjs --home [dir]   plus the records of a home that may be exported
//   node website/evidence/experiments/selfevo-audit-2026-12-13/cut-key-configured.mjs --selftest
// Samples are built at run time from pieces that are not credentials.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { join, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const TEXT = new Set(['.md', '.json', '.jsonl', '.txt', '.html', '.mjs', '.cjs', '.ts', '.js', '.yml', '.yaml', '.csv', '.log', '.xml', '.toml']);
const MAX = 64 * 1024 * 1024;
const fp = (s) => createHash('sha256').update(s).digest('hex').slice(0, 10);
const require = createRequire(import.meta.url);
const gate = require(join(ROOT, 'scripts', 'secret-gate.cjs'));

const MIN_HEAD = 6; // a start of fewer characters than this is a coincidence of ordinary text, and is not looked for

/** For each secret: whole occurrences, and starts of one that stop early (at least MIN_HEAD characters in). */
function find(text, secrets) {
  const found = [];
  for (const sec of secrets) {
    const head = sec.slice(0, MIN_HEAD);
    let from = 0, at;
    while ((at = text.indexOf(head, from)) !== -1) {
      let n = Math.min(MIN_HEAD, sec.length); // the head already matched
      while (n < sec.length && text[at + n] === sec[n]) n++;
      if (n === sec.length) found.push({ fp: fp(sec), of: sec.length, matched: n, whole: true, at });
      else found.push({ fp: fp(sec), of: sec.length, matched: n, whole: false, at });
      // past what was matched: the head can occur again inside a longer match
      // (a value made of a repeated piece), and that is not a second occurrence
      from = at + n;
    }
  }
  return found;
}

function scan(files, secrets) {
  const hits = [];
  let read = 0;
  for (const file of files) {
    let st;
    try { st = statSync(file); } catch { continue; }
    if (st.size > MAX) continue;
    let text;
    try { text = readFileSync(file, 'utf8'); } catch { continue; }
    read++;
    for (const h of find(text, secrets)) hits.push({ file, line: text.slice(0, h.at).split('\n').length, fp: h.fp, of: h.of, matched: h.matched, whole: h.whole });
  }
  return { hits, read };
}

function* walkDir(dir, depth = 0) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) { if (depth < 6 && e.name !== 'node_modules') yield* walkDir(p, depth + 1); continue; }
    yield p;
  }
}

/** How many whole values and how many starts; `long` is what the gate counts: a start of KEY_START_MIN characters or more. */
function tally(hits) {
  const cut = hits.filter((h) => !h.whole);
  return { whole: hits.length - cut.length, cut: cut.length, long: cut.filter((h) => h.matched >= gate.KEY_START_MIN).length };
}

function report(title, { hits, read }, secrets) {
  const whole = hits.filter((h) => h.whole), cut = hits.filter((h) => !h.whole);
  // shorter starts than the gate counts are listed for a person to read
  console.log(`${title}: files scanned ${read}, configured values ${secrets.length}; WHOLE ${whole.length}, CUT ${cut.length} (of ${gate.KEY_START_MIN}+ characters: ${tally(hits).long})`);
  // per configured value: how much of it matched, how often. A match of a few
  // characters is a coincidence of ordinary text; a long one is a key's start.
  const byFp = new Map();
  for (const h of hits) {
    if (!byFp.has(h.fp)) byFp.set(h.fp, { of: h.of, whole: 0, lengths: new Map(), files: new Set() });
    const e = byFp.get(h.fp);
    if (h.whole) e.whole++; else e.lengths.set(h.matched, (e.lengths.get(h.matched) || 0) + 1);
    e.files.add(h.file);
  }
  const rows = [...byFp.entries()].map(([f, e]) => ({ f, ...e, longest: Math.max(0, ...e.lengths.keys()) }));
  for (const { f, of, whole: w, lengths, files, longest } of rows.sort((a, b) => b.longest - a.longest || b.of - a.of)) {
    const hist = [...lengths.entries()].sort((a, b) => a[0] - b[0]).map(([len, n]) => `${len}:${n}`).join(' ');
    console.log(`  fp ${f}  of ${String(of).padStart(2)}  whole ${w}  cut ${hist || '-'}  in ${files.size} file(s), e.g. ${[...files][0]}`);
  }
  // `--detail <fp> <min>`: every place where at least <min> characters of one value matched
  const d = process.argv.indexOf('--detail');
  if (d >= 0) {
    const [want, minLen] = [process.argv[d + 1], Number(process.argv[d + 2] || 12)];
    const places = [...new Set(hits.filter((h) => h.fp === want && h.matched >= minLen).map((h) => `${h.file}:${h.line}:${h.matched}${h.whole ? ':WHOLE' : ''}`))];
    console.log(`  places where ${minLen}+ characters of fp ${want} matched (${places.length}):`);
    for (const p of places.slice(0, 60)) console.log(`    ${p}`);
  }
}

function selftest() {
  const dir = mkdtempSync(join(tmpdir(), 'cut-scan-'));
  const bad = [];
  try {
    const piece = 'qZ7' + 'wL3';
    const secret = piece.repeat(6);                  // 36 characters, letters and digits
    const other = 'Ab1' + 'cD2'.repeat(7);           // 25 characters: must not be touched
    const periodic = ('rT9' + 'uY4').repeat(6);      // 36 characters made of a repeated piece: the head occurs again inside every match
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ providers: { demo: { apiKey: secret }, two: { apiKey: other }, three: { apiKey: periodic } } }));
    writeFileSync(join(dir, 'whole.txt'), `x ${secret} y\n`, 'utf8');
    writeFileSync(join(dir, 'cut.txt'), `a task that pastes ${secret.slice(0, 17)} and goes on\n`, 'utf8');
    writeFileSync(join(dir, 'other.txt'), `${other.slice(0, 11)}\n`, 'utf8');                                // 11 characters: one below what the gate counts
    writeFileSync(join(dir, 'periodic.txt'), `${periodic.slice(0, 17)}\n`, 'utf8');
    writeFileSync(join(dir, 'twelve.txt'), `${secret.slice(0, 12)}?\n`, 'utf8');                              // 12 characters: the least the gate counts
    writeFileSync(join(dir, 'none.txt'), 'nothing here\n', 'utf8');
    writeFileSync(join(dir, 'tiny.txt'), `${secret.slice(0, 5)} only five characters: below what counts\n`);
    writeFileSync(join(dir, 'six.txt'), `${secret.slice(0, 6)}!\n`, 'utf8'); // the shortest start that counts
    const secrets = gate.configuredSecrets(gate.localConfig(dir), {});
    if (secrets.length !== 3) bad.push(`configured values read: ${secrets.length}, want 3`);
    const files = [...walkDir(dir)].filter((f) => TEXT.has(extname(f).toLowerCase()) && !f.endsWith('config.json'));
    const { hits } = scan(files, secrets);
    const at = (file, whole) => hits.filter((h) => h.file.endsWith(file) && h.whole === whole).length;
    if (at('whole.txt', true) !== 1 || at('whole.txt', false) !== 0) bad.push('a whole value is not reported as whole');
    if (at('cut.txt', false) !== 1 || at('cut.txt', true) !== 0) bad.push(`a cut value: ${at('cut.txt', false)} cut, ${at('cut.txt', true)} whole`);
    if (at('other.txt', false) !== 1) bad.push('the start of the second value was not found');
    if (at('periodic.txt', false) !== 1) bad.push(`a value made of a repeated piece: ${at('periodic.txt', false)} hits, want 1`);
    if (at('six.txt', false) !== 1) bad.push(`a start of exactly six characters: ${at('six.txt', false)} hits, want 1`);
    if (hits.some((h) => h.file.endsWith('none.txt') || h.file.endsWith('tiny.txt'))) bad.push('a file without a start of a configured value was reported');
    const cutLens = (file) => hits.filter((h) => h.file.endsWith(file) && !h.whole).map((h) => h.matched).join(',');
    if (cutLens('cut.txt') !== '17') bad.push(`how much of the cut value matched: ${cutLens('cut.txt')}, want 17`);
    if (cutLens('six.txt') !== '6') bad.push(`how much of the six-character start matched: ${cutLens('six.txt')}, want 6`);
    if (hits.some((h) => 'at' in h && h.at !== undefined)) bad.push('a position left the scan');
    const t = tally(hits);
    if (t.whole !== 1 || t.cut !== 5 || t.long !== 3) bad.push(`counted ${t.whole} whole, ${t.cut} cut, ${t.long} of ${gate.KEY_START_MIN}+ characters; want 1, 5, 3`);
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
  console.log(bad.length ? 'SELFTEST FAILED: ' + bad.join('; ') : 'selftest ok: a whole value and a cut one are both found by fingerprint and length; five characters do not count; a value made of a repeated piece is found once; what the gate counts is counted apart');
  process.exit(bad.length ? 1 : 0);
}

if (process.argv.includes('--selftest')) selftest();

const home = process.env.HMH_HOME || join(homedir(), '.hmharness');
const secrets = gate.configuredSecrets(gate.localConfig(home), process.env);
// The gate's rule is deliberately wide and so takes a few paths that sit under
// a credential-like name (a key FILE named `key`): their start is the start of
// every path in the docs, which says nothing. No key of any provider here has
// a slash in it, so values with one are left out of this scan.
const slash = secrets.filter((s) => /[/\\]/.test(s.slice(1))).length;
const keys = secrets.filter((s) => !/[/\\]/.test(s.slice(1)));
console.log(`configured values in memory: ${secrets.length}, of which ${keys.length} without a slash are scanned and ${slash} path-like ones are not (never printed; a fingerprint and a length identify each)`);
const isText = (f) => TEXT.has(extname(f).toLowerCase());
const tracked = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 << 20 }).split('\n').filter(Boolean);
const { hits, read } = scan(tracked.filter(isText).map((f) => join(ROOT, f)), keys);
for (const hit of hits) hit.file = hit.file.slice(ROOT.length + 1);
report('tracked files', { hits, read }, keys);
const homeFlag = process.argv.indexOf('--home');
if (homeFlag >= 0) {
  // `--home` alone means the configured home; a path after it means that directory
  const arg = process.argv[homeFlag + 1];
  const h = arg && !arg.startsWith('--') ? arg : home;
  // what an export of this home may publish
  const exported = ['insights', 'evolution', 'runs', 'skills', 'memory'].flatMap((d) => [...walkDir(join(h, d), 6)]).filter(isText);
  // places are named by their path under the home - the home's own path is the account's, not this report's
  const found = scan(exported, keys);
  for (const hit of found.hits) hit.file = hit.file.startsWith(h) ? '<home>' + hit.file.slice(h.length) : hit.file;
  report('records under the home (insights, evolution, runs, skills, memory)', found, keys);
}
