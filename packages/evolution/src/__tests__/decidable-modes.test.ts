/**
 * Stage 3 of the self-evolution plan (2026-12-14): a failure mode may decide
 * a skill only after its detector was measured on real sessions and the lower
 * bound of its precision cleared the line. The table in the product is a copy
 * of the evidence's count; here the two are checked against each other, the
 * modes that may decide today are named with the reason for every other one,
 * and the rule is followed into the verdict and the audit report. (The
 * proposal side is in trajectory-signal.test.ts.) Every home is a temporary
 * directory.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { impactReport } from '../impact.ts';
import type { Insight } from '../insights.ts';
import {
  DECIDABLE_MODES, DECIDABLE_PRECISION_FLOOR, FAILURE_MODES, MEASURED, formatSessionAudit,
  decidable, decidableNote, precisionLowerBound, undecidableBecause,
  type Precision, type SessionAuditReport,
} from '../session-audit.ts';
import { listCanary, listDrafts, promoteSkill, writeDraft, writeSkillTarget } from '../skills.ts';

const EVIDENCE = 'website/evidence/experiments/selfevo-audit-2026-12-13';
const ROUNDS = ['precision-2026-12-13.json', 'precision-2026-12-13-after.json', 'precision-2026-12-13-after2.json'];
interface RoundRow { mode: string; occurrences: number; sampled: number; yes: number; no: number; unsure: number; interval95: [number, number] | null }
const rowsOf = (file: string): RoundRow[] => (JSON.parse(readFileSync(join(EVIDENCE, file), 'utf8')) as { modes: RoundRow[] }).modes;
const bound = (yes: number, sampled: number): number => precisionLowerBound({ sampled, yes, unsure: 0, source: '' });

test('the lower bound is the evidence\'s arithmetic: every interval the three rounds published', () => {
  let checked = 0;
  for (const file of ROUNDS) {
    for (const r of rowsOf(file)) {
      if (!r.sampled || !r.interval95) continue;
      const got = precisionLowerBound({ sampled: r.sampled, yes: r.yes, unsure: r.unsure, source: file });
      assert.ok(Math.abs(got - r.interval95[0]) < 1e-9, `${file} ${r.mode}: ${got} against the published ${r.interval95[0]}`);
      checked++;
    }
  }
  assert.equal(checked, 16, 'the three rounds published sixteen intervals');
});

test('known bounds - a flawless detector is at 0.796 after 15 labels, 0.806 after 16, 0.963 after 100; nothing sampled is 0', () => {
  // the four marked as published are the evidence's own; the rest come from the same arithmetic
  assert.equal(bound(15, 15).toFixed(6), '0.796111'); // published
  assert.equal(bound(14, 15).toFixed(6), '0.701829'); // published
  assert.equal(bound(9, 10).toFixed(6), '0.595844'); // published
  assert.equal(bound(2, 2).toFixed(6), '0.342372'); // published
  assert.equal(bound(1, 1).toFixed(6), '0.206543'); // published
  assert.equal(bound(16, 16).toFixed(6), '0.806387');
  assert.equal(bound(100, 100).toFixed(6), '0.963005');
  assert.equal(bound(0, 1), 0);
  assert.equal(bound(0, 0), 0);
  // what it would take to clear the line with no miss: twelve flawless labels, not eleven
  assert.ok(bound(12, 12) >= DECIDABLE_PRECISION_FLOOR && bound(11, 11) < DECIDABLE_PRECISION_FLOOR, `${bound(12, 12)} and ${bound(11, 11)}`);
});

test('the table is the evidence, digit for digit: each entry is the last round in which its rule was measured', () => {
  for (const [id, p] of Object.entries(MEASURED) as Array<[string, Precision]>) {
    const row = rowsOf(p.source).find((r) => r.mode === id);
    assert.ok(row, `${id}: ${p.source} holds it`);
    assert.deepEqual({ sampled: row.sampled, yes: row.yes, unsure: row.unsure }, { sampled: p.sampled, yes: p.yes, unsure: p.unsure }, id);
    // a later round that drew the mode again measured a changed rule: the earlier count would be stale
    for (const later of ROUNDS.slice(ROUNDS.indexOf(p.source) + 1)) assert.equal(rowsOf(later).find((r) => r.mode === id)?.sampled ?? 0, 0, `${id}: drawn again in ${later}`);
  }
  // every mode with a measurement of the rule it now has is in the table. One is measured and then left
  // with nothing to measure: `claimed-verified` reported no occurrence in the third round.
  const lastDrawn = new Set<string>();
  ROUNDS.forEach((file) => { for (const r of rowsOf(file)) if (r.sampled) lastDrawn.add(r.mode); });
  const nothingLeft = new Set(ROUNDS[2] ? rowsOf(ROUNDS[2]).filter((r) => r.occurrences === 0).map((r) => r.mode) : []);
  const expected = [...lastDrawn].filter((m) => !nothingLeft.has(m)).sort();
  assert.deepEqual(Object.keys(MEASURED).sort(), expected);
  assert.deepEqual([...nothingLeft].sort(), ['approval-timeout', 'claimed-verified'], 'the two modes with nothing left to measure in the third round');
});

test('today one failure mode may decide a skill; for every other the rule says why', () => {
  assert.equal(DECIDABLE_PRECISION_FLOOR, 0.75);
  assert.deepEqual(DECIDABLE_MODES, ['edit-target-miss']);
  const why = Object.fromEntries(FAILURE_MODES.map((m) => [m.id, undecidableBecause(m.id)]));
  assert.deepEqual(why, {
    'unix-command-refused': 'framework-owned',
    'unix-command-misrefused': 'framework-owned',
    'garbled-output': 'framework-owned',
    'approval-timeout': 'framework-owned',
    'approval-declined-late': 'framework-owned',
    'edit-target-miss': null,
    'edit-call-no-path': 'framework-owned',
    'edit-path-missing': 'below-floor',
    'unverified-edit': 'below-floor',
    'claimed-verified': 'not-measured',
    'repeat-loop': 'below-floor',
    'reread-loop': 'below-floor',
  });
  // a flawless detector that is the framework's own to repair is still not a skill's to fix
  assert.ok(bound(15, 15) >= DECIDABLE_PRECISION_FLOOR, 'precondition: the framework-owned modes measured 15 of 15');
  // an id is exact: anything the audit does not know was never measured
  assert.deepEqual([undecidableBecause('some-new-mode'), undecidableBecause(''), decidable('edit-target-miss'), decidable('Edit-Target-Miss'), decidable('edit-target-miss ')], ['not-measured', 'not-measured', true, false, false]);
});

test('the note says, in both languages, whether a failure mode may decide a skill and why not', () => {
  assert.equal(decidableNote('edit-target-miss', 'zh'), '可以拿它给技能定去留');
  assert.equal(decidableNote('edit-target-miss', 'en'), 'a skill may be named for it and judged by it');
  assert.equal(decidableNote('unverified-edit', 'zh'), '查准率量过 9/10，区间下界 60%，不到 75%，不拿它判技能');
  assert.equal(decidableNote('unverified-edit', 'en'), 'measured 9 of 10, lower bound 60%, under 75%; no skill is judged by it');
  assert.equal(decidableNote('edit-path-missing', 'en'), 'measured 2 of 2, lower bound 34%, under 75%; no skill is judged by it');
  assert.equal(decidableNote('garbled-output', 'zh'), '框架自己修，不拿它判技能');
  assert.equal(decidableNote('approval-timeout', 'en'), 'the framework repairs it in code; no skill is judged by it');
  assert.equal(decidableNote('claimed-verified', 'zh'), '还没量过查准率，不拿它判技能');
  assert.equal(decidableNote('some-new-mode', 'en'), 'its precision was never measured; no skill is judged by it');
});

const EMPTY: SessionAuditReport = {
  since: null, sessions: [], skipped: 0, calls: 0, errors: 0, toolErrors: {}, byKind: { brief: 0, other: 0, none: 0 },
  ends: {}, withEdits: 0,
  events: { dedup: 0, gate: 0, declined: 0, truncated: 0, approvals: 0, approvalsDeclined: 0 },
  approval: { timeouts: 0, timeoutWaitMs: 0, laterTimeouts: 0, laterTimeoutMaxMs: 0, laterTimeoutsOverLimit: 0, declined: 0, declinedWaitMs: 0 },
};

test('the audit report has a column that says which failure mode may decide a skill, and a reason under each that may not', () => {
  for (const [locale, first, head, yes, no] of [['zh', '失败模式', '判定', '可', '—'], ['en', 'failure mode', 'decides', 'yes', '—']] as const) {
    const lines = formatSessionAudit(EMPTY, locale).split('\n');
    // the table head is the one line that begins with the first column's name
    const heads = lines.filter((l) => l.startsWith(first));
    assert.equal(heads.length, 1, `${locale}: one table head`);
    assert.ok(heads[0]!.includes(head), `${locale}: the head names the column`);
    // one row per mode after the head: the last field is the mark
    const at = lines.indexOf(heads[0]!);
    const body = lines.slice(at + 1, at + 1 + FAILURE_MODES.length);
    assert.equal(body.length, FAILURE_MODES.length);
    const marks = body.map((l) => (l.endsWith(yes) ? yes : l.endsWith(no) ? no : `neither: …${l.slice(-12)}`));
    assert.deepEqual(marks, FAILURE_MODES.map((m) => (decidable(m.id) ? yes : no)), `${locale}: the mark follows the rule`);
    assert.equal(marks.filter((m) => m === yes).length, 1, `${locale}: one mode may decide today`);
    for (const m of FAILURE_MODES) {
      const note = lines.find((l) => l.startsWith(`  ${m.id}: `));
      assert.ok(note?.endsWith(decidableNote(m.id, locale)), `${locale} ${m.id}: ${note}`);
    }
  }
});

test('a skill named for a failure mode no skill may be judged by decides nothing, however much data there is: its trial is over at once, it leaves the slot, and the row says why', async () => {
  const home = await mkdtemp(join(tmpdir(), 'hmh-undecidable-'));
  try {
    await writeDraft(home, 'verify-after-edit', '---\nname: verify-after-edit\ndescription: run a check after the edit\n---\nsteps');
    await writeSkillTarget(home, 'verify-after-edit', 'unverified-edit');
    await promoteSkill(home, 'verify-after-edit', { canary: true });
    // written after the skill was seated: a trial reads the records since then
    const now = new Date().toISOString();
    const line = (n: number, injected: string[], modes: Insight['failureModes']): string => JSON.stringify({
      time: now, session: `s${n}`, task: `task ${n}`, outcome: 'ok', turns: 1, toolUses: 1, toolsUsed: [], skillsInjected: injected, failureModes: modes,
    } satisfies Insight);
    const rows: string[] = [];
    // 40 with the skill, 4 with the mode; 40 without, 20 with it. On the counts alone this promotes at once.
    for (let i = 0; i < 40; i++) rows.push(line(i, ['verify-after-edit'], i < 4 ? { 'unverified-edit': 1 } : {}));
    for (let i = 40; i < 80; i++) rows.push(line(i, [], i < 60 ? { 'unverified-edit': 1 } : {}));
    await mkdir(join(home, 'insights'), { recursive: true });
    await writeFile(join(home, 'insights', 'insights.jsonl'), rows.join('\n') + '\n', 'utf8');
    const { rows: report, applied } = await impactReport(home);
    const row = report[0]!;
    assert.deepEqual([row.verdict, row.decidedBy, row.undecidable, row.trial?.state], ['insufficient-data', 'failure-mode', 'below-floor', 'unjudged']);
    assert.deepEqual([row.target?.failureMode, row.target?.exposed, row.target?.control], ['unverified-edit', { sessions: 40, withMode: 4, rate: 0.1 }, { sessions: 40, withMode: 20, rate: 0.5 }], 'the counts are still shown');
    // nothing was decided - and more sessions would change nothing, so the trial is over and the slot is not held for good
    assert.deepEqual(applied, ['trial over (unjudged): verify-after-edit leaves the canary slot for the draft - no skill may be judged by "unverified-edit" today, so no number of sessions would settle it']);
    assert.deepEqual((await listCanary(home)).map((s) => s.name), [], 'it left the slot');
    assert.ok((await listDrafts(home)).some((s) => s.name === 'verify-after-edit'), 'for the draft: nothing is deleted');
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});
