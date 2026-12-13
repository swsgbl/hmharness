// Read-only. Every candidate the evolution log says was "rolled back" after a
// holdout failure, whether a copy of it still sits in a slot (canary, active,
// draft), and how many sessions the impact ledger says were exposed to it
// afterwards.
//
// Until 2026-12-13 the rollback looked in skills/active only, while a
// promotion puts the candidate in the canary slot: a first promotion that
// failed the holdout stayed in canary.
//
//   node holdout-rollback.mjs --selftest
//   node holdout-rollback.mjs
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { home, out, selfTest } from './lib.mjs';

/** The slots a copy of the skill sits in. */
export function slotsOf(root, name) {
  return ['canary', 'active', 'draft'].filter((slot) => existsSync(join(root, 'skills', slot, name)));
}

/** Names of the skills in the canary slot of `root`: its directories that hold a SKILL.md. Null when the slot cannot be read. */
export function canarySkills(root) {
  const dir = join(root, 'skills', 'canary');
  try {
    return readdirSync(dir).filter((n) => existsSync(join(dir, n, 'SKILL.md')));
  } catch {
    return null;
  }
}

/** True for an outcome that says a promotion was taken back after its holdout verification failed. */
export function rolledBackAfterHoldout(outcome) {
  return /holdout (regression|bench not a measurement)/.test(String(outcome?.reason ?? ''));
}

/** Sessions the impact ledger says were exposed to the skill: its count before `since`, the sessions added from `since` on, and the latest verdict since. */
export function exposureSince(rows, name, since) {
  const leading = (v) => Number((String(v ?? '').match(/^\s*(\d+)/) || [])[1] || 0);
  let before = 0, after = 0, verdict = '';
  for (const row of rows) {
    for (const x of Array.isArray(row?.impact?.rows) ? row.impact.rows : []) {
      if (String(x?.skill ?? '') !== name) continue;
      if (String(row.time ?? '').slice(0, 10) < since) before = Math.max(before, leading(x.exposed));
      else {
        after = Math.max(after, leading(x.exposed));
        verdict = String(x.verdict ?? verdict);
      }
    }
  }
  return { before, after: Math.max(0, after - before), verdict };
}

// Known answers, written from what the evolution loop writes.
const KNOWN_OUTCOMES = [
  [{ action: 'rejected', reason: 'holdout regression after promotion (train 0.9 vs 0.9, holdout 0 vs 1) - rolled back' }, true],
  [{ action: 'error', reason: 'holdout bench not a measurement: 1 of 1 cases threw while it ran - promotion rolled back, not judged' }, true],
  [{ action: 'rejected', reason: 'bench regression on a previously passing case' }, false],
  [{ action: 'error', reason: 'candidate bench not a measurement: 3 of 4 cases threw while it ran - not judged' }, false],
  [{ action: 'rejected', reason: 'cost regression on t2' }, false],
  // a PROMOTION names the holdout too: the word alone does not make a rollback
  [{ action: 'promoted', reason: 'no regression (train 90% vs 90%, holdout 100%; floor ≥80%) - promoted to canary' }, false],
  [{}, false],
];
const LEDGER = [
  { time: '2026-12-10T01:00:00Z', impact: { rows: [{ skill: 's', exposed: '12 sessions', verdict: 'keep' }] } },
  { time: '2026-12-11T09:03:43Z', impact: { rows: [{ skill: 's', exposed: '40 sessions', verdict: 'insufficient-data' }] } },
  { time: '2026-12-12T01:00:00Z', impact: { rows: [{ skill: 's', exposed: '77 sessions', verdict: 'keep' }, { skill: 'other', exposed: '9 sessions' }] } },
];
const KNOWN_LEDGER = [
  ['s', '2026-12-11', { before: 12, after: 65, verdict: 'keep' }],
  ['s', '2026-12-13', { before: 77, after: 0, verdict: '' }],
  ['none', '2026-12-11', { before: 0, after: 0, verdict: '' }],
];

// every function the real run uses is called here on a tree whose layout is known by construction:
// a cross-check that only the real run executes once printed "0 of 0" for a slot of 14
function selfCheck() {
  const bad = [];
  for (const [outcome, want] of KNOWN_OUTCOMES) {
    if (rolledBackAfterHoldout(outcome) !== want) bad.push(`outcome ${JSON.stringify(outcome).slice(0, 60)}: want ${want}`);
  }
  for (const [name, since, want] of KNOWN_LEDGER) {
    const got = exposureSince(LEDGER, name, since);
    if (JSON.stringify(got) !== JSON.stringify(want)) bad.push(`exposureSince ${name} since ${since}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  }
  const root = mkdtempSync(join(tmpdir(), 'holdout-rollback-'));
  try {
    for (const [slot, name] of [['canary', 'a'], ['active', 'b'], ['draft', 'c']]) {
      mkdirSync(join(root, 'skills', slot, name), { recursive: true });
      writeFileSync(join(root, 'skills', slot, name, 'SKILL.md'), 'x');
    }
    // a directory without a SKILL.md is not a skill
    mkdirSync(join(root, 'skills', 'canary', 'not-a-skill'), { recursive: true });
    for (const [name, want] of [['a', ['canary']], ['b', ['active']], ['c', ['draft']], ['missing', []]]) {
      const got = slotsOf(root, name);
      if (JSON.stringify(got) !== JSON.stringify(want)) bad.push(`slotsOf ${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
    }
    const names = canarySkills(root);
    if (JSON.stringify(names) !== JSON.stringify(['a'])) bad.push(`canarySkills: got ${JSON.stringify(names)}, want ["a"]`);
    if (canarySkills(join(root, 'nowhere')) !== null) bad.push('canarySkills of a missing slot must be null, not a list');
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
  return bad;
}

const isEntryPoint = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop());
if (isEntryPoint && process.argv.includes('--selftest')) {
  const redaction = selfTest();
  const own = selfCheck();
  if (redaction.length || own.length) {
    out('SELFTEST FAILED');
    for (const b of redaction) out(`  redaction: ${b}`);
    for (const b of own) out(`  check: ${b}`);
    process.exit(1);
  }
  out(`selftest ok: ${KNOWN_OUTCOMES.length + KNOWN_LEDGER.length + 6} known answers; built samples, the account name and an address are removed`);
  process.exit(0);
}
if (!isEntryPoint) process.exit(0);

let text = '';
try { text = readFileSync(join(home, 'evolution', 'log.jsonl'), 'utf8'); } catch { out('no evolution log under this HMH_HOME'); process.exit(0); }
const rows = [];
for (const line of text.split('\n')) {
  if (!line.trim()) continue;
  try { rows.push(JSON.parse(line)); } catch { /* an unreadable row is skipped */ }
}
const findings = [];
for (const row of rows) {
  for (const o of row?.outcomes ?? []) {
    if (!rolledBackAfterHoldout(o)) continue;
    findings.push({ at: String(row.time ?? '').slice(0, 10), action: String(o.action ?? ''), name: String(o.name ?? ''), where: slotsOf(home, String(o.name ?? '')) });
  }
}
const tally = {};
for (const f of findings) {
  const k = `${f.action}: ${f.where.length ? 'still in ' + f.where.join(' + ') : 'in no slot'}`;
  tally[k] = (tally[k] || 0) + 1;
}
out(`cycles ${rows.length}; outcomes that say a promotion was taken back after a holdout failure: ${findings.length}`);
out(`where a copy sits today: ${Object.entries(tally).map(([k, v]) => `${k}=${v}`).join(' | ') || 'none'}`);
out(`by date: ${findings.map((f) => f.at).join(', ') || 'none'}`);
// cross-check, the other way round: the canary skills that the log ever "rolled back"
const names = canarySkills(home);
if (names === null) out('cross-check: the canary slot cannot be read under this HMH_HOME');
else out(`cross-check: ${names.filter((n) => findings.some((f) => f.name === n)).length} of the ${names.length} skills in the canary slot are among those outcomes`);
// and what the sample saw afterwards: the impact ledger's counts are cumulative, so the
// sessions exposed from the day of the rollback on are its count then minus its count before
for (const f of findings) {
  const e = exposureSince(rows, f.name, f.at);
  out(`sessions the ledger says were exposed to it from the day it was "rolled back" on: ${e.after} (before that day: ${e.before}); latest verdict on it since: ${e.verdict || 'none'}`);
}
