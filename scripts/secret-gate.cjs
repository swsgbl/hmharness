'use strict';
/**
 * Secret gate (scripts/secret-gate.cjs)
 * Fails when the tree holds a credential, a person's own folder in a path, or
 * an entry at its root that is not the repository's. Three detectors of
 * credentials, in the order that
 * reflects what actually leaked (2026-12-05: eight credentials in the public
 * repository, see website/evidence/REDACTION-2026-12-05.md):
 *   1. a credential configured on the machine it runs on (HMH_HOME/config.json
 *      and credential-named environment variables) - as its plain bytes, as
 *      its START when the key was cut in the middle (2026-12-13: text is
 *      sometimes shortened before it is redacted, and the first half of a key
 *      matches no key shape), or spelled out by a literal assembled from
 *      parts. Three of the eight had a shape no pattern knew; only this
 *      detector sees those.
 *   2. a key shape (sk-, ark-, npm_, ghp_, zhipu, freellmapi-, nvapi-, rc-)
 *   3. a literal assembled from parts that hides a token-like string - the way
 *      four real credentials were written into a test file
 * Both "assembled" detectors run on every text file, data included: a session
 * transcript can quote such code. (Widened from code files on 2026-12-05; the
 * two detectors reported nothing new in the 2844 non-code text files.)
 * And two that are not about credentials (2026-12-17, see
 * website/evidence/REDACTION-2026-12-17.md):
 *   4. a person's own folder in a path (C:\Users\<name>\, /home/<name>/) in any
 *      text file - the account behind this repository sat in 204 places of the
 *      public tree for six weeks, in raw logs, generated pages and one-off
 *      scripts with hard-coded paths. Made-up profiles the tree uses for
 *      samples are named in SAMPLE_PROFILES; any other name is a finding.
 *      A path flattened into words keeps the name bare - "users <name>
 *      hmharness", the way a goal description was tokenized into a repro
 *      pack's corpus (18 places, the same day's second look). It is judged
 *      by the folder that follows it (FLAT_PROFILE).
 *   5. an entry at the repository's root that is not one of ROOT_ENTRIES - a
 *      desktop screenshot, automation scripts, temporary homes and a
 *      downloaded package were swept in by `git add -A` between 2026-09-25 and
 *      2026-11-01, and stayed public for six weeks. Read from the index, so
 *      it is caught once staged, before a push; untracked files are not
 *      judged by it.
 * Scanned: every file git knows (tracked and untracked but not ignored), text,
 * up to 8 MB. Reported: path, line, detector and a sha256 fingerprint - never
 * the value.
 *   node scripts/secret-gate.cjs [--root DIR] [--under a,b] [--no-config] [--quiet] [--root-allow a,b]
 * exit 0 = clean, 1 = finding(s), 2 = could not run. Runs in CI, in the publish
 * preflight, in the unit suite and from the pre-push hook.
 */
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');

const REPO = path.resolve(__dirname, '..');
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_REPORT = 40;
const SKIP_DIRS = new Set(['.git', 'node_modules']);

const SHAPES = [
  { name: 'sk- key', label: 'sk-[REDACTED]', re: /\bsk-[A-Za-z0-9]{20,}/g },
  { name: 'ark key', label: 'ark-[REDACTED]', re: /\bark-[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}-[0-9a-fA-F]{4,}/g },
  { name: 'github token', label: 'ghp_[REDACTED]', re: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{40,})/g },
  { name: 'npm token', label: 'npm_[REDACTED]', re: /\bnpm_[A-Za-z0-9]{20,}/g },
  { name: 'zhipu key', label: 'zhipu-[REDACTED]', re: /\b[0-9a-f]{32}\.[A-Za-z0-9]{16}\b/g },
  { name: 'freellmapi key', label: 'freellmapi-[REDACTED]', re: /\bfreellmapi-[A-Za-z0-9-]{16,}/g },
  { name: 'nvidia key', label: 'nvapi-[REDACTED]', re: /\bnvapi-[A-Za-z0-9_-]{20,}/g },
  // AMD Radeon Cloud (2026-12-14): "rc-" and a run of hexadecimal digits. Only a long
  // run counts - "rc-1234" is how a release candidate is named.
  { name: 'amd key', label: 'rc-[REDACTED]', re: /\brc-[0-9a-f]{32,}/g },
];
// ['npm', 'aB3...'].join('_'): two or three quoted pieces, one of them a long
// mixed letter/digit run. Samples that are meant as samples build their pieces
// with .repeat() or a concatenation and do not match.
const ASSEMBLED = /\[\s*(['"])([A-Za-z0-9_-]{1,16})\1\s*,\s*(['"])((?=[A-Za-z0-9._-]*[0-9])(?=[A-Za-z0-9._-]*[A-Za-z])[A-Za-z0-9._-]{20,})\3(?:\s*,\s*(['"])[A-Za-z0-9._-]{1,24}\5)?\s*\]\s*\.\s*join\(\s*(['"])`?[^'`"]{0,3}\6\s*\)/g;

// a person's own folder as a path segment: after Users\ or Users/ (one or two slashes - JSON doubles
// them), or after /home/; the segment starts with a letter, a digit or one of _.$% and stops at a separator
// or at punctuation that closes round it in prose - "(C:\Users\alice)" names alice, not "alice)"
const PROFILE_PATH = /(?:[A-Za-z]:[\\/]+Users[\\/]+|\/home\/)((?=[A-Za-z0-9_.$%])[^\s"'`<>|*/\\;()[\],]+)/g;
// the same after a tokenizer put a space where the separators were: "users <name> hmharness". The name is
// told from prose ("users can request") by the folder after it. Only the Windows lead word is judged: "home
// <name> hmharness" is also how prose says "the home of hmharness", and cannot be told from a unix path.
const FLAT_PROFILE = /\busers ([A-Za-z0-9_.$%-]{1,40}) (?=(?:\.?hmharness|appdata|desktop|documents|downloads|pictures|ssh|gitconfig|npmrc|claude|zcode|cache|config)\b)/gi;
// the profiles made up for samples that the tree holds. A test that needs a path under a profile takes
// one of these, or adds its own here - never the name of the account it is written on. `public` is
// the folder every Windows has (C:\Users\Public), nobody's own.
const SAMPLE_PROFILES = new Set([
  '%username%', '${name}', '${placeholder}', 'user', 'alice', 'bob', 'carol.w', 'reading', 'u', 'x', 'public',
  '.hmharness', '.local', '.config', 'dsh-pack', 'somebody-with-a-much-longer-name', 'leftover.txt',
]);
// what may stand at the root of the repository. Anything else in the index there is a finding: the
// root is where a session's leftovers land, and `git add -A` takes them all.
const ROOT_ENTRIES = new Set([
  '.gitattributes', '.github', '.gitignore', 'AGENTS.md', 'CHANGELOG.md', 'CONTRIBUTING.md', 'LICENSE', 'README.en.md', 'README.md',
  'acp-pkg', 'crowd', 'docs', 'package-lock.json', 'package.json', 'packages', 'scripts', 'tasks', 'tsconfig.json', 'website',
]);

const CREDENTIAL_FIELD = /(key|token|secret|passw|auth|credential)/i;
const CREDENTIAL_CONTAINER = /^(credentials?|secrets?|tokens?|api_?keys?)$/i;
const NOT_A_CREDENTIAL_NAME = /(key|token|secret|passw|auth|credential).*(_SOCK|_SOCKET|_PATH|_FILE|_DIR|_URL|_ADDR|_PORT)$/i;

const fp = (s) => createHash('sha256').update(s).digest('hex').slice(0, 12);

/**
 * Every credential configured on this machine: string values under a
 * credential-named field anywhere in a config object, and credential-named
 * environment variables. The same rule as `configuredSecrets` in
 * @hmharness/evolution - a unit test keeps the two equal.
 */
function configuredSecrets(config, env = process.env) {
  const out = new Set();
  const take = (v) => {
    if (typeof v !== 'string') return;
    const s = v.trim();
    const pathLike = /^[/\\]|\\/.test(s);
    if (s.length >= 12 && !pathLike && !/\s/.test(s) && /[A-Za-z]/.test(s) && /\d/.test(s)) out.add(s);
  };
  const walk = (node, trail) => {
    if (typeof node === 'string') {
      const leaf = trail[trail.length - 1] ?? '';
      const named = (CREDENTIAL_FIELD.test(leaf) && !NOT_A_CREDENTIAL_NAME.test(leaf)) || trail.some((p) => CREDENTIAL_CONTAINER.test(p));
      if (named) take(node);
      return;
    }
    if (node && typeof node === 'object') {
      for (const [k, v] of Object.entries(node)) walk(v, [...trail, k]);
    }
  };
  walk(config, []);
  for (const [k, v] of Object.entries(env)) {
    if (CREDENTIAL_FIELD.test(k) && !NOT_A_CREDENTIAL_NAME.test(k)) take(v);
  }
  return [...out].sort((a, b) => b.length - a.length);
}

function localConfig(home = process.env.HMH_HOME || path.join(os.homedir(), '.hmharness')) {
  try { return JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8')); } catch { return {}; }
}

/** every file git knows under `root` (tracked, and untracked but not ignored) */
function listFiles(root) {
  try {
    const out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] });
    return out.toString('utf8').split('\0').filter(Boolean).map((f) => f.replaceAll('\\', '/'));
  } catch {
    const out = [];
    const walk = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(path.join(dir, e.name)); }
        else if (e.isFile()) out.push(path.relative(root, path.join(dir, e.name)).split(path.sep).join('/'));
      }
    };
    walk(root);
    return out.sort();
  }
}

function lineStarts(text) {
  const starts = [0];
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  return starts;
}
function lineOf(starts, at) {
  let lo = 0, hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= at) lo = mid; else hi = mid - 1;
  }
  return lo + 1;
}

const KEY_START_MIN = 12;
const KEY_START_LONG = 20;
const looksLikeKeyStart = (start) => !/[\\/.:\s]/.test(start) && (/\d/.test(start) || start.length >= KEY_START_LONG);

/**
 * Where `key` starts in `text` and stops before its end: { at, n } for each.
 * Text is sometimes shortened before anyone looks at it - a task to its first
 * 120 characters, a shape to its first 90 - and a key cut in the middle
 * matches neither the whole value nor any key shape (2026-12-13: such starts
 * were in the local archive, a few lines below the records holding the whole
 * key). Only a start that cannot be ordinary text counts: KEY_START_MIN
 * characters or more, with a digit among them or KEY_START_LONG long, and
 * without a slash, a backslash, a dot or a colon - those name a path, an
 * address or a sentence. The same rule as `redactKeyStarts` in
 * @hmharness/evolution - a unit test keeps the two equal.
 */
function keyStarts(text, key) {
  const out = [];
  if (key.length <= KEY_START_MIN) return out;
  const anchor = key.slice(0, 8);
  let from = 0, at;
  while ((at = text.indexOf(anchor, from)) !== -1) {
    let n = 0;
    while (n < key.length && text[at + n] === key[n]) n++;
    // past what was compared: the anchor can sit again inside a longer match (a value made of a repeated piece)
    from = at + n;
    if (n < KEY_START_MIN || n >= key.length || !looksLikeKeyStart(key.slice(0, n))) continue;
    out.push({ at, n });
  }
  return out;
}

/** findings in one text: { line, detector, len, fp }, at most 3 per value */
function scanText(text, known) {
  const out = [];
  const starts = lineStarts(text);
  const add = (at, detector, value) => out.push({ line: lineOf(starts, at), detector, len: value.length, fp: fp(value) });
  for (const k of known) {
    let at = text.indexOf(k), n = 0;
    while (at >= 0 && n < 3) { add(at, 'configured key', k); n++; at = text.indexOf(k, at + k.length); }
    let c = 0;
    for (const s of keyStarts(text, k)) { if (c++ < 3) add(s.at, 'configured key, cut short', k); }
    // found as its plain bytes already, or too short to spell out: not reported a second time
    if (n || k.replace(/[^A-Za-z0-9]/g, '').length < 16) continue;
    // the credential's own letters and digits with nothing but punctuation
    // between them (its separators are dropped on both sides)
    const spelled = new RegExp(k.replace(/[^A-Za-z0-9]/g, '').split('').map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^A-Za-z0-9]*'), 'g');
    let s = 0;
    for (const m of text.matchAll(spelled)) { if (s++ < 3) add(m.index, 'configured key assembled from parts', k); }
  }
  for (const s of SHAPES) {
    let n = 0;
    for (const m of text.matchAll(s.re)) { if (n++ < 3) add(m.index, s.name, m[0]); }
  }
  let n = 0;
  for (const m of text.matchAll(ASSEMBLED)) { if (n++ < 3) add(m.index, 'token-like literal assembled from parts', m[4]); }
  // a profile path that is not one of the made-up samples; the fingerprint is of the segment, never printed
  let p = 0;
  for (const m of text.matchAll(PROFILE_PATH)) {
    if (SAMPLE_PROFILES.has(m[1].toLowerCase())) continue;
    if (p++ < 3) add(m.index, 'a profile folder in a path that is no sample', m[1]);
  }
  for (const m of text.matchAll(FLAT_PROFILE)) {
    if (SAMPLE_PROFILES.has(m[1].toLowerCase())) continue;
    if (p++ < 3) add(m.index, 'a profile folder in a path that lost its separators', m[1]);
  }
  return out;
}

/**
 * The entries at the root of the index under `root`, or null where there is no index (the rule reads
 * what is staged and tracked, so it says nothing of a folder that is not a repository).
 */
function rootEntries(root) {
  let out;
  try {
    out = execFileSync('git', ['ls-files', '-z', '--cached'], { cwd: root, maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch { return null; }
  const entries = new Set();
  for (const f of out.toString('utf8').split('\0').filter(Boolean)) entries.add(f.replaceAll('\\', '/').split('/')[0]);
  return [...entries];
}

/**
 * `text` with every configured credential and every key shape removed - the
 * replacement the evidence exporters make on the way out of the home. The
 * evidence exporters are CommonJS and cannot import the TypeScript package,
 * so this is the copy they use; a unit test in @hmharness/evolution keeps the
 * two equal.
 */
function redact(text, known = []) {
  let out = text;
  for (const k of known) if (k.length >= 12) out = out.split(k).join('[REDACTED:key]');
  for (const s of SHAPES) out = out.replace(s.re, s.label);
  for (const k of known) {
    // the starts the whole-value pass cannot have seen; from the end, so the positions before them stay valid
    for (const s of keyStarts(out, k).reverse()) out = out.slice(0, s.at) + '[REDACTED:key]' + out.slice(s.at + s.n);
  }
  return out;
}

function main(argv = process.argv.slice(2)) {
  const opt = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
  const root = path.resolve(opt('--root') ?? REPO);
  const under = opt('--under') ? opt('--under').split(',').map((s) => s.trim()).filter(Boolean) : null;
  const quiet = argv.includes('--quiet');
  const useConfig = !argv.includes('--no-config') && !process.env.SECRET_GATE_NO_CONFIG;
  const known = useConfig ? configuredSecrets(localConfig(), process.env) : [];
  if (!fs.existsSync(root)) { console.error('secret gate: root does not exist: ' + root); return 2; }
  const files = listFiles(root).filter((rel) => !under || under.some((u) => rel === u.replace(/\/$/, '') || rel.startsWith(u.replace(/\/$/, '') + '/')));
  const findings = [];
  // what stands at the root comes first, it is what a `git add -A` sweeps in: this repository's own
  // list, or the one a test names; not under --under, where the caller scans a part of the tree
  const named = opt('--root-allow');
  if (!under && (root === REPO || named !== undefined)) {
    const allowed = new Set((named ?? [...ROOT_ENTRIES].join(',')).split(',').map((s) => s.trim()).filter(Boolean));
    for (const entry of rootEntries(root) ?? []) {
      if (!allowed.has(entry)) findings.push({ rel: entry, line: 0, detector: "an entry at the root that is not the repository's", len: entry.length, fp: fp(entry) });
    }
  }
  let scanned = 0, skipped = 0;
  for (const rel of files) {
    const file = path.join(root, rel);
    let st;
    try { st = fs.statSync(file); } catch { continue; }
    // git lists an untracked nested repository, or a worktree's directory, as
    // ONE entry that is a directory: not a file to read (2026-12-05: reading it
    // failed with EISDIR and the whole gate could not run)
    if (!st.isFile()) continue;
    if (st.size > MAX_BYTES) { skipped++; continue; }
    const body = fs.readFileSync(file);
    if (body.subarray(0, 8000).includes(0)) continue;
    scanned++;
    for (const f of scanText(body.toString('utf8'), known)) findings.push({ rel, ...f });
  }
  if (!quiet) findings.slice(0, MAX_REPORT).forEach((f) => console.log(`${f.rel}:${f.line} [${f.detector}] len=${f.len} fp=${f.fp}`));
  if (findings.length > MAX_REPORT) console.log(`... ${findings.length - MAX_REPORT} more not printed`);
  const hitFiles = new Set(findings.map((f) => f.rel)).size;
  if (findings.length) console.log(`SECRET GATE FAILED: ${findings.length} finding(s) in ${hitFiles} file(s) (${scanned} text file(s) scanned, ${known.length} configured credential(s) known)`);
  else console.log(`secret gate ok: ${scanned} text file(s) scanned, ${known.length} configured credential(s) known${skipped ? `, ${skipped} larger than 8 MB not scanned` : ''}`);
  return findings.length ? 1 : 0;
}

module.exports = { SHAPES, ASSEMBLED, PROFILE_PATH, FLAT_PROFILE, SAMPLE_PROFILES, ROOT_ENTRIES, configuredSecrets, localConfig, redact, scanText, keyStarts, KEY_START_MIN, KEY_START_LONG, listFiles, rootEntries, main };
if (require.main === module) {
  let code;
  try { code = main(); } catch (e) { console.error('secret gate could not run: ' + String(e && e.message ? e.message : e)); code = 2; }
  process.exitCode = code;
}
