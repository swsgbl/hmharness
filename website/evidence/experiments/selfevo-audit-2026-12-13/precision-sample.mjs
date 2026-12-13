// Read-only. Stage 2.3 of the self-evolution plan: how precise is each
// detector on real transcripts? For every failure mode this locates the
// occurrences the product's detector counts in the sessions of a home, checks
// that its own locating agrees with the product's counts on every session (two
// rulers on the same records; a disagreement stops it), counts what each edit
// failure really was (every occurrence, not only the sample), draws a seeded
// sample per mode, and writes a short masked excerpt of each for someone to
// label. The labels of 2026-12-13 are in precision-labels.json; the counts
// they give are in precision-2026-12-13.json (precision-summary.mjs writes it).
//
// The excerpts are of private sessions: the sample goes to the temporary
// directory and stays on the machine. Only labels and counts are published.
//
//   node --import tsx precision-sample.mjs [--since 2026-11-25] [--per 15] [--seed 63] [--out <file>]
//   node --import tsx precision-sample.mjs --show <from> <to> [--brief]      the excerpts of that range, to a UTF-8 file
//   node --import tsx precision-sample.mjs --peek <session> <row> [<word>]   one record of a sampled session
//   node --import tsx precision-sample.mjs --selftest
// The product is read from the working tree's source (packages/evolution), so
// this needs the repository. `session` is the first characters of a session
// file's SHA-256, as the sample file names it.
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  LATE_DECLINE_MS, REPEAT_LOOP_AT, REREAD_LOOP_AT, analyseTrajectory, bareUnixWords, failureModes, listTranscriptFiles, normalise,
  readTranscriptRecords, shapeMasker, sinceBoundary,
} from '../../../../packages/evolution/src/session-audit.ts';

const HERE = fileURLToPath(import.meta.url);
const argv = process.argv.slice(2);
const flag = (name, dflt) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : dflt; };
const SINCE = flag('--since', '2026-11-25');
const PER = Number(flag('--per', 15));
const SEED = Number(flag('--seed', 63));
const OUT = flag('--out', join(tmpdir(), 'hmh-precision-sample.json'));

// The product keeps these to itself; they are copied here, and the cross-check
// against the product's counts on every session is what shows a copy drifting.
const REFUSED = /^Refused before running: '[\w.-]+' does not exist/;
const TIMEOUT = /^Nobody approved this action within the time limit/;
const DECLINED = /^User declined this action/;
const MISS = /^old_string (?:not found|is not unique) in /;
const ENOENT = /\bENOENT\b/;
const CLAIM = /(验证|已测试|测试通过|自测|test(?:ed|s? pass|s passed)|verified|passes|all green|通过校验|确认无(?:误|问题))/i;
const TEST_LIKE = /\b(tests?\b|tsc|typecheck|lint|build|hvigorw?|node --check|vitest|jest|pytest|npm run|check)/i;
const VALVE = [/^Task interrupted by user at turn/, /^Agent appears stuck:/, /^Turn limit reached \(/, /^Token budget limit reached/];
const VERIFY_TOOLS = new Set(['run_tests', 'harmony_build', 'harmony_toolchain_check', 'lsp_diagnostics', 'harmony_sign']);
const EDIT_TOOLS = new Set(['edit_file', 'write_file']);
// What a test runner or a build prints when it is done. The product judges a
// check by the command's name; a check run through a script has a name that
// says nothing, and only its output tells.
const CHECK_OUTPUT = /(ℹ (?:pass|fail|tests) \d+|# (?:pass|fail) \d+|TOTAL pass|\bpass(?:ed|ing)?[ :=]+\d+|\bfail(?:ed|ing|ures?)?[ :=]+\d+|\d+ (?:tests? |spec(?:s)? )?(?:passed|passing|failed|failing)\b|BUILD SUCCESSFUL|BUILD OK|BUILD FAILED|ALL \d+ PASS|\d+\/\d+ (?:全绿|通过))/i;

export const sha8 = (s) => createHash('sha256').update(s).digest('hex').slice(0, 8);
const argsOf = (raw) => { try { return JSON.parse(String(raw?.function?.arguments || '{}')); } catch { return {}; } };
const commandOf = (c) => String(c?.args?.command ?? c?.args?.path ?? c?.args?.cmd ?? c?.args?.query ?? '');

/** Every occurrence, with what is needed to judge it (raw: the caller masks before showing). */
export function locate(rows, lateMs = LATE_DECLINE_MS) {
  const hits = [];
  const add = (mode, extra) => hits.push({ mode, ...extra });
  let pending = [], askedAt = null, edits = 0, testLike = false, finalClaims = false, lastEditAt = -1;
  const claimTexts = [];
  const seen = new Map(), reads = new Map(), readRows = new Map(), edited = new Map(), editedExts = new Set();
  // successful calls that were not edits: since the last edit (`afterEdit`), and before it (`beforeEdit`)
  let afterEdit = [], beforeEdit = [], lastEditExt = '';
  // every edit that landed, every call the product would take for a check, and every call that printed what a check prints
  const editsList = [], checks = [], outputChecks = [];
  rows.forEach((r, i) => {
    if (!r || '__bad' in r) return;
    if (r.t === 'assistant' && Array.isArray(r.tool_calls) && r.tool_calls.length) {
      askedAt = Date.parse(String(r.time));
      pending = r.tool_calls.map((raw) => { const args = argsOf(raw); const name = String(raw?.function?.name ?? ''); return { name, args, key: name + ':' + JSON.stringify(args) }; });
      for (const c of pending) {
        const n = (seen.get(c.key) || 0) + 1;
        seen.set(c.key, n);
        if (c.name === 'read_file') { const p = String(c.args?.path ?? '?'); const k = (reads.get(p) || 0) + 1; reads.set(p, k); (readRows.get(p) ?? readRows.set(p, []).get(p)).push(i); }
      }
      return;
    }
    if (r.t === 'tool') {
      const c = pending.shift();
      const name = r.name ?? c?.name ?? '?';
      const o = String(r.output ?? '');
      const at = Date.parse(String(r.time ?? ''));
      const timedOut = TIMEOUT.test(o), declined = DECLINED.test(o);
      const wait = (timedOut || declined) && askedAt !== null && Number.isFinite(at) && at >= askedAt ? at - askedAt : null;
      if (timedOut) add('approval-timeout', { at: i, wait, tool: name, command: commandOf(c) });
      if (declined && wait !== null && wait >= lateMs) add('approval-declined-late', { at: i, wait, tool: name, command: commandOf(c) });
      askedAt = Number.isFinite(at) ? at : null;
      if (o.includes('\uFFFD')) add('garbled-output', { at: i, tool: name, output: o });
      if (c && c.name === 'run_command' && REFUSED.test(o)) {
        const command = String(c.args?.command ?? '');
        const bare = bareUnixWords(command);
        add('unix-command-refused', { at: i, command, bare, output: o });
        if (bare.length === 0) add('unix-command-misrefused', { at: i, command, bare, output: o });
      }
      if (r.isError && c) {
        const path = String(c.args?.path ?? '');
        if (c.name === 'edit_file' && MISS.test(o)) add('edit-target-miss', { at: i, tool: c.name, output: o, path, notUnique: /is not unique/.test(o), readBefore: reads.has(path) });
        // what the failure really was: the call named no path at all, or named one that is not there
        if (EDIT_TOOLS.has(c.name) && ENOENT.test(o)) add('edit-path-missing', { at: i, tool: c.name, output: o, path, pathGiven: path.trim().length > 0 });
      }
      if (c && !r.isError) {
        if (EDIT_TOOLS.has(c.name)) {
          const p = String(c.args?.path ?? '');
          edits++; lastEditAt = i; testLike = false;
          // what ran between the edit before this one and this one
          beforeEdit = afterEdit.slice(-5);
          lastEditExt = extname(p).toLowerCase() || '(none)';
          afterEdit = [];
          edited.set(p, (edited.get(p) || 0) + 1);
          editedExts.add(lastEditExt);
          editsList.push({ ext: lastEditExt, row: i });
        } else if (edits > 0) {
          const head = `${c.name} ${normalise(commandOf(c)).slice(0, 80)}`;
          const isCheck = VERIFY_TOOLS.has(c.name) || (c.name === 'run_command' && TEST_LIKE.test(commandOf(c)));
          if (isCheck) { testLike = true; checks.push({ row: i, head, out: String(r.output ?? '').slice(0, 220) }); }
          const printed = CHECK_OUTPUT.exec(String(r.output ?? ''));
          if (printed) outputChecks.push({ row: i, head, out: String(r.output ?? '').slice(Math.max(0, printed.index - 50), printed.index + 110) });
          // what ran, and what it printed: a check may hide behind a script whose name says nothing
          afterEdit.push({ head, out: String(r.output ?? '').slice(0, 220) });
        }
      }
      return;
    }
    if (r.t === 'final') {
      // a resumed session has a final record per run: the product's flag stays up once any of them claimed
      const text = String(r.text ?? '');
      if (CLAIM.test(text) && !VALVE.some((re) => re.test(text))) { finalClaims = true; claimTexts.push(text); }
    }
  });
  if (edits > 0 && !testLike) {
    const base = { at: rows.length, rows: rows.length, lastEditAt, lastEditExt, exts: [...editedExts], before: beforeEdit, after: afterEdit.slice(-5), editsList, checks, outputChecks, claimed: finalClaims, claimTexts, lastFinal: claimTexts.at(-1) ?? '' };
    add('unverified-edit', base);
    if (finalClaims) add('claimed-verified', base);
  }
  // the product counts a session once for this mode: the call made most is the one shown
  const most = [...seen].filter(([, n]) => n >= REPEAT_LOOP_AT).sort((a, b) => b[1] - a[1])[0];
  if (most) {
    const space = most[0].indexOf(':');
    add('repeat-loop', { at: rows.length, rows: rows.length, key: most[0], tool: most[0].slice(0, space), count: most[1], calls: seen.size });
  }
  // the same for a file read over and over: one hit with every such file in it
  const rereads = [...reads].filter(([, k]) => k >= REREAD_LOOP_AT);
  if (rereads.length) add('reread-loop', {
    rows: rows.length,
    files: rereads.map(([p, k]) => ({ ext: extname(p).toLowerCase() || '(none)', count: k, editsToIt: edited.get(p) || 0, readRows: (readRows.get(p) ?? []).slice(0, 14) })),
  });
  return hits;
}

/** The locator's counts in the shape of the product's, to compare the two. */
export function countsOf(hits) {
  const out = {};
  for (const h of hits) out[h.mode] = (out[h.mode] || 0) + 1;
  return out;
}

/** Where two count tables differ (a key in one only, or two different numbers); empty = they agree. */
export function differences(a, b) {
  const out = [];
  for (const id of new Set([...Object.keys(a), ...Object.keys(b)])) if (a[id] !== b[id]) out.push(`${id}: ${a[id]} against ${b[id]}`);
  return out;
}

export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export const shuffled = (arr, rand) => {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
};

/** A window of `text` around each of its first matches, to about `n` characters. */
export function windows(text, re, n = 110, max = 2) {
  const out = [];
  for (const m of text.matchAll(new RegExp(re.source, `g${re.flags.includes('i') ? 'i' : ''}`))) {
    const from = Math.max(0, m.index - 40);
    out.push(text.slice(from, Math.min(text.length, m.index + n)));
    if (out.length >= max) break;
  }
  return out;
}

/** What is shown of an occurrence: masked first, then paths, numbers and addresses replaced. */
export function excerpt(hit, mask) {
  const show = (s, n = 220) => normalise(mask(String(s ?? ''))).slice(0, n);
  switch (hit.mode) {
    case 'unix-command-refused':
    case 'unix-command-misrefused':
      return { command: show(hit.command, 260), bareUnixWords: hit.bare, result: show(hit.output, 120) };
    case 'garbled-output': {
      const at = hit.output.indexOf('\uFFFD');
      return { tool: hit.tool, replacementChars: hit.output.split('\uFFFD').length - 1, outputChars: hit.output.length, around: show(hit.output.slice(Math.max(0, at - 60), at + 80), 140) };
    }
    case 'approval-timeout':
    case 'approval-declined-late':
      return { tool: hit.tool, waitedS: Math.round(hit.wait / 100) / 10, command: show(hit.command, 200) };
    case 'edit-target-miss':
    case 'edit-path-missing':
      return {
        tool: hit.tool,
        pathInTheCall: hit.pathGiven === false ? 'none' : 'given',
        editedExt: extname(hit.path).toLowerCase() || (hit.path ? '(none)' : ''),
        notUnique: hit.notUnique, fileReadEarlier: hit.readBefore,
        result: show(hit.output, 220),
      };
    case 'unverified-edit':
    case 'claimed-verified':
      return {
        rows: hit.rows, lastEdit: `${hit.lastEditExt}, at row ${hit.lastEditAt} of ${hit.rows}`,
        editsFromRow: hit.editsList.slice(-16).map((e) => `${e.ext}@${e.row}`).join('  '),
        checksTheProductKnows: hit.checks.slice(-5).map((c) => `row ${c.row}: ${show(c.head, 80)}  =>  ${show(c.out, 120)}`),
        printedLikeACheck: hit.outputChecks.slice(-5).map((c) => `row ${c.row}: ${show(c.head, 70)}  =>  ${show(c.out, 150)}`),
        editedExts: hit.exts,
        callsAfterLastEdit: hit.after.length,
        afterLastEdit: hit.after.map((c) => `${show(c.head, 90)}  =>  ${show(c.out, 150)}`),
        beforeLastEdit: hit.before.map((c) => `${show(c.head, 90)}  =>  ${show(c.out, 150)}`),
        // from every answer of the session that claimed, the newest first
        claims: hit.claimed ? [...hit.claimTexts].reverse().flatMap((t, k) => windows(t, CLAIM, 120, k === 0 ? 2 : 1)).slice(0, 3).map((w) => show(w, 180)) : [],
      };
    case 'repeat-loop':
      return { rows: hit.rows, tool: hit.tool, times: hit.count, distinctCallsInSession: hit.calls, call: show(hit.key.slice(hit.tool.length + 1), 200) };
    case 'reread-loop':
      return { files: hit.files };
    default:
      return {};
  }
}

/** Draw the sample: per mode, `per` occurrences at random from a fixed seed. */
export function sample(all, per, seed) {
  const rand = rng(seed);
  const out = [];
  for (const mode of [...new Set(all.map((h) => h.mode))].sort()) {
    const sorted = all.filter((h) => h.mode === mode).sort((a, b) => (a.session + a.at).localeCompare(b.session + b.at));
    for (const [k, h] of shuffled(sorted, rand).slice(0, per).entries()) out.push({ id: `${mode}#${k + 1}`, mode, session: h.session, at: h.at, excerpt: h.excerpt });
  }
  return out;
}

async function selftest(mask) {
  const bad = [];
  const rows = [];
  const tool = (name, args, time = '2026-12-01T00:00:00.000Z') => rows.push({ t: 'assistant', time, tool_calls: [{ function: { name, arguments: JSON.stringify(args) } }] });
  const res = (output, extra = {}) => rows.push({ t: 'tool', time: '2026-12-01T00:00:10.000Z', output, ...extra });
  rows.push({ t: 'session/start', time: '2026-12-01T00:00:00.000Z', model: 'm' });
  rows.push({ t: 'user', text: 'do it' });
  tool('run_command', { command: 'grep x f' }); res("Refused before running: 'grep' does not exist");              // refused, a bare Unix word
  tool('run_command', { command: 'hdc shell "ls /d | grep n"' }); res("Refused before running: 'ls' does not exist"); // refused over a quoted word
  tool('run_command', { command: 'node a.js' }); res('ok\ufffd\ufffdmore');                                         // a replacement character in the output
  tool('run_command', { command: 'rm -r x' }); res('Nobody approved this action within the time limit', { time: '2026-12-01T00:05:10.000Z' }); // 5 minutes
  tool('run_command', { command: 'rm -r y' }); res('User declined this action', { isError: true, time: '2026-12-01T00:14:10.000Z' });  // 4 minutes later: a late "refusal"
  tool('run_command', { command: 'rm -r z' }, '2026-12-01T00:14:10.000Z'); res('User declined this action', { isError: true, time: '2026-12-01T00:14:22.000Z' });  // answered in 12 seconds: a real refusal
  tool('edit_file', { path: 'a.ts' }); res('old_string not found in a.ts', { isError: true });
  tool('write_file', { path: 'no/b.ts' }); res('ENOENT: no such file or directory', { isError: true });
  tool('write_file', { path: 'c.ts' }); res('ok');                                                                 // an edit that landed
  tool('read_file', { path: 'c.ts' }); res('x'); tool('read_file', { path: 'c.ts' }); res('x'); tool('read_file', { path: 'c.ts' }); res('x'); tool('read_file', { path: 'c.ts' }); res('x');
  for (let k = 0; k < 8; k++) { tool('list_dir', { path: 'd' }); res('[]'); }
  rows.push({ t: 'final', text: 'done, verified' });
  const f = analyseTrajectory(rows);
  const mine = countsOf(locate(rows));
  const product = failureModes(f);
  bad.push(...differences(mine, product));
  const want = ['unix-command-refused', 'unix-command-misrefused', 'garbled-output', 'approval-timeout', 'approval-declined-late', 'edit-target-miss', 'edit-path-missing', 'unverified-edit', 'claimed-verified', 'repeat-loop', 'reread-loop'];
  for (const id of want) if (product[id] !== (id === 'unix-command-refused' ? 2 : 1)) bad.push(`${id} not counted as expected: ${JSON.stringify(product[id])}`);
  // a locator that drifted (a late refusal judged by another line) must disagree with the product:
  // the transcript holds a quick refusal too, which only the drifted locator counts
  if (!differences(countsOf(locate(rows, 1)), mine).length) bad.push('a drifted locator was not told from the product');
  // and the sample is the same twice from the same seed, and holds every mode
  const all = want.flatMap((mode, k) => [1, 2, 3].map((n) => ({ mode, session: 's' + n, at: k, excerpt: {} })));
  const a = sample(all, 2, 7), b = sample(all, 2, 7);
  if (JSON.stringify(a) !== JSON.stringify(b)) bad.push('the sample is not the same twice from one seed');
  if (a.length !== 22 || new Set(a.map((h) => h.id)).size !== 22) bad.push(`sampled ${a.length} with ${new Set(a.map((h) => h.id)).size} distinct ids, want 22`);
  const e = excerpt(locate(rows).find((h) => h.mode === 'garbled-output'), mask);
  if (e.replacementChars !== 2) bad.push(`replacement characters counted: ${e.replacementChars}, want 2`);
  const secret = 'qZ7' + 'wL3';
  const masked = excerpt({ mode: 'unix-command-refused', command: `curl -H "x-key: ${secret.repeat(2)}" a`, bare: [], output: 'Refused before running: ' }, (s) => s.split(secret.repeat(2)).join('[REDACTED:key]'));
  if (masked.command.includes(secret.repeat(2)) || !masked.command.includes('[REDACTED:key]')) bad.push('an excerpt did not mask');
  console.log(bad.length ? 'SELFTEST FAILED: ' + bad.join('; ') : 'selftest ok: the locator agrees with the product on a transcript holding all eleven modes; a drifted locator is told apart; the sample is fixed by its seed; an excerpt is masked');
  process.exit(bad.length ? 1 : 0);
}

const mask = await shapeMasker(process.env.HMH_HOME || join(homedir(), '.hmharness'));
if (argv.includes('--selftest')) await selftest(mask);

// This machine's console decodes UTF-8 as the system code page, so anything
// printed with Chinese in it would arrive as mojibake - the very failure the
// garbled-output detector is for. The batch goes to a UTF-8 file instead.
if (argv.includes('--show')) {
  const at = argv.indexOf('--show');
  const from = Number(argv[at + 1] ?? 0), to = Number(argv[at + 2] ?? from + 16);
  const read = JSON.parse(await readFile(OUT, 'utf8'));
  const drawn = Array.isArray(read) ? read : read.drawn;
  if (!Array.isArray(drawn)) throw new Error(`${OUT} holds no sample: draw one first`);
  const lines = [];
  // `--brief`: of a session-level item only what places the edits against the checks
  const BRIEF = new Set(['rows', 'lastEdit', 'editsFromRow', 'printedLikeACheck', 'afterLastEdit', 'claims']);
  for (const item of drawn.slice(from, to)) {
    lines.push(`=== ${item.id}   session ${item.session}   row ${item.at}`);
    for (const [k, v] of Object.entries(item.excerpt)) {
      if (argv.includes('--brief') && !BRIEF.has(k)) continue;
      if (Array.isArray(v)) v.forEach((x, i) => lines.push(`  ${k}[${i}]: ${typeof x === 'string' ? x : JSON.stringify(x)}`));
      else lines.push(`  ${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`);
    }
  }
  const SHOW = flag('--show-file', join(tmpdir(), 'hmh-precision-show.txt'));
  await writeFile(SHOW, lines.join('\n') + '\n', 'utf8');
  console.log(`${Math.max(0, Math.min(to, drawn.length) - from)} of ${drawn.length} written to ${SHOW} (${lines.length} lines)`);
  process.exit(0);
}

// `--peek <session sha8> <row>`: one record of one sampled session, masked - to settle an excerpt that does not say enough
if (argv.includes('--peek')) {
  const [want, rowS] = [argv[argv.indexOf('--peek') + 1], Number(argv[argv.indexOf('--peek') + 2])];
  // an optional third argument: a word; then each argument is shown around its occurrences, not from its start
  const around = argv[argv.indexOf('--peek') + 3];
  const safe = (s, n = 260) => normalise(mask(String(s ?? ''))).slice(0, n);
  let shown = 0;
  for (const file of await listTranscriptFiles(process.env.HMH_HOME || join(homedir(), '.hmharness'))) {
    if (!sha8(file).startsWith(want)) continue;
    const rows = await readTranscriptRecords(file);
    // the call that produced the result: the nearest assistant record with calls before it
    let j = rowS - 1;
    while (j >= 0 && !(rows[j] && rows[j].t === 'assistant' && Array.isArray(rows[j].tool_calls))) j--;
    for (const i of [j, rowS]) {
      const r = rows[i];
      if (!r || '__bad' in r) continue;
      if (r.t === 'assistant' && Array.isArray(r.tool_calls)) {
        for (const c of r.tool_calls) {
          const a = argsOf(c);
          console.log(`row ${i + 1} call ${c?.function?.name}: keys ${Object.keys(a).join(',')}`);
          for (const [k, v] of Object.entries(a)) {
            if (around && typeof v === 'string' && v.includes(around)) {
              for (const m of [...v.matchAll(new RegExp(around.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'))].slice(0, 3)) console.log(`  ${k} around "${around}": ${safe(v.slice(Math.max(0, m.index - 110), m.index + 90), 210)}`);
            } else console.log(`  ${k}: ${safe(typeof v === 'string' ? v : JSON.stringify(v))}`);
          }
        }
      } else if (r.t === 'tool') console.log(`row ${i + 1} result ${r.name}: isError=${r.isError} ${safe(r.output)}`);
      else console.log(`row ${i + 1} ${r.t}`);
    }
    shown++;
    break;
  }
  if (!shown) console.log(`no session whose file hash starts with ${want}`);
  process.exit(0);
}

const sinceMs = SINCE ? sinceBoundary(SINCE) : null;
if (sinceMs !== null && !Number.isFinite(sinceMs)) throw new Error(`--since: not a date: ${SINCE}`);
const all = [];
let sessions = 0, occurrences = 0;
const totals = {};
const census = {};
const count = (k, v) => { (census[k] ??= {})[v] = (census[k][v] || 0) + 1; };
const started = Date.now();
for (const file of await listTranscriptFiles(process.env.HMH_HOME || join(homedir(), '.hmharness'))) {
  const rows = await readTranscriptRecords(file);
  if (!rows.length) continue;
  const f = analyseTrajectory(rows, { mask });
  if (!f.when || (sinceMs !== null && Date.parse(f.when) < sinceMs)) continue;
  sessions++;
  const hits = locate(rows);
  const mine = countsOf(hits), product = failureModes(f);
  const diff = differences(mine, product);
  if (diff.length) {
    console.error(`LOCATOR DISAGREES WITH THE PRODUCT on session ${sha8(file)}: ${diff.join('; ')}`);
    process.exit(2);
  }
  const session = sha8(file);
  for (const h of hits) {
    occurrences++;
    totals[h.mode] = (totals[h.mode] || 0) + 1;
    // of every occurrence, not only the sample: what the failure really was
    if (h.mode === 'edit-path-missing') count('edit-path-missing', h.pathGiven ? 'the call named a path that is not there' : 'the call named no path');
    if (h.mode === 'edit-target-miss') {
      count('edit-target-miss', h.notUnique ? 'the text was not unique' : 'the text was not found');
      count('edit-target-miss: was the file read earlier in the session', h.readBefore ? 'yes' : 'no');
    }
    all.push({ mode: h.mode, session, at: h.at, excerpt: excerpt(h, mask) });
  }
}
const drawn = sample(all, PER, SEED);
await writeFile(OUT, JSON.stringify({ since: SINCE, seed: SEED, per: PER, sessions, occurrences, totals, census, drawn }, null, 1), 'utf8');
console.log(`sessions since ${SINCE}: ${sessions}; occurrences: ${occurrences}; sampled ${drawn.length} into ${OUT} in ${Math.round((Date.now() - started) / 1000)} s`);
for (const [mode, n] of Object.entries(totals).sort((a, b) => b[1] - a[1])) console.log(`  ${mode.padEnd(24)} ${String(n).padStart(5)}  sampled ${drawn.filter((d) => d.mode === mode).length}`);
for (const [k, v] of Object.entries(census)) for (const [sub, n] of Object.entries(v)) console.log(`  of every ${k}: ${sub} ${n}`);
