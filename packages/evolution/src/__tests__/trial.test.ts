/**
 * A canary's trial (stage 3.2 of the self-evolution plan, third part,
 * 2026-12-14). Its looks and its levels were written down before any canary
 * was judged by them (trial.ts); what they come to was measured
 * (website/evidence/experiments/selfevo-audit-2026-12-13/canary-trial-sim.mjs).
 * These tests pin the rule, and what the impact loop does with its verdicts.
 *
 * The tails are checked against exact integer arithmetic, a second way to the
 * same numbers: hand sums of binomials have been wrong before.
 *
 * Every home is a temporary directory; the model calls go to a loopback
 * stand-in.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { Insight } from '../insights.ts';
import { impactReport, readParetoEntries, recordParetoEntry } from '../impact.ts';
import { listCanary, listDrafts, listSkills, pinSkill, promoteSkill, retireCanary, skillSeatedAt, skillTarget, slotHolder, unpinSkill, writeDraft, writeSkillTarget } from '../skills.ts';
import { undecidableBecause } from '../session-audit.ts';
import { TRIAL_BENEFIT_ALPHA, TRIAL_CONTROL_MIN, TRIAL_HARM_ALPHA, TRIAL_LOOKS, TRIAL_LONG_STOP_DAYS, assessTrial, daysAgo, hyperTails, readTrial, writeTrial, type TrialLook, type TrialSide } from '../trial.ts';
import { runEvolution } from '../evolve.ts';

/** The one failure mode a skill may be judged by today (session-audit.ts), and one no skill may. */
const MODE = 'edit-target-miss';
const UNDECIDABLE = 'unverified-edit';
const NAME = 'read-before-edit';
const SKILL_MD = `# ${NAME}\nreferences not rules`;
const DAY = 86400_000;
/** A pinned moment: a day boundary in a test must not depend on how fast the test runs. */
const NOW = Date.parse('2026-12-14T12:00:00.000Z');
const side = (sessions: number, withMode: number): TrialSide => ({ sessions, withMode });
const daysAgoIso = (days: number): string => new Date(Date.now() - days * DAY).toISOString();
const close = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-12 * Math.max(1, Math.abs(a), Math.abs(b));

/** The two tails by integer arithmetic: C(n, k) summed exactly, divided once. */
function exact(hitExposed: number, exposed: number, hitControl: number, control: number): { benefit: number; harm: number } {
  const choose = (n: number, k: number): bigint => {
    let r = 1n;
    for (let i = 1; i <= k; i++) r = (r * BigInt(n - k + i)) / BigInt(i);
    return r;
  };
  const total = exposed + control, hits = hitExposed + hitControl;
  let benefit = 0n, harm = 0n;
  for (let k = Math.max(0, hits - control); k <= Math.min(hits, exposed); k++) {
    const ways = choose(hits, k) * choose(total - hits, exposed - k);
    if (k <= hitExposed) benefit += ways;
    if (k >= hitExposed) harm += ways;
  }
  const all = choose(total, exposed);
  return { benefit: Number(benefit) / Number(all), harm: Number(harm) / Number(all) };
}

/** A look that crossed nothing, as it is kept. */
const waited = (look: number, at = daysAgoIso(0)): TrialLook => ({ at, look, state: 'wait', benefit: 0.5, harm: 0.5, reason: 'nothing crossed', exposed: side(TRIAL_LOOKS[look - 1]!, 0), control: side(0, 0) });
const waits = (n: number): TrialLook[] => Array.from({ length: n }, (_, i) => waited(i + 1));

async function withHome(fn: (home: string) => Promise<void>): Promise<void> {
  const home = await mkdtemp(join(tmpdir(), 'hmh-trial-'));
  try {
    await mkdir(join(home, 'bench', 'cases'), { recursive: true });
    await writeFile(join(home, 'bench', 'cases', 't1.task'), 'say OK1\nexpect: OK1\n', 'utf8');
    await writeFile(join(home, 'bench', 'cases', 't2.task'), 'say OK2\nexpect: OK2\n', 'utf8');
    await mkdir(join(home, 'insights'), { recursive: true });
    await writeFile(join(home, 'insights', 'insights.jsonl'), '', 'utf8');
    await fn(home);
  } finally { await rm(home, { recursive: true, force: true, maxRetries: 5 }); }
}

/** Put the skill in the canary slot, named for `mode`, as if seated `daysAgo` days ago. */
async function seat(home: string, daysAgo = 0, mode: string = MODE, name = NAME): Promise<void> {
  await writeDraft(home, name, `# ${name}\nreferences not rules`);
  await writeSkillTarget(home, name, mode);
  await promoteSkill(home, name, { canary: true });
  if (daysAgo) await writeFile(join(home, 'skills', 'canary', name, 'target.json'), JSON.stringify({ failureMode: mode, since: daysAgoIso(daysAgo) }) + '\n', 'utf8');
}

interface Row { injected: string[]; modes?: Insight['failureModes']; time?: string; outcome?: Insight['outcome'] }
/** `exposed` records with the skill, `withMode` of them showing the mode; then `control` records without it, `controlWithMode` showing it. */
const split = (exposed: number, withMode: number, control: number, controlWithMode: number, time?: string): Row[] => [
  ...Array.from({ length: exposed }, (_, i): Row => ({ injected: [NAME], modes: i < withMode ? { [MODE]: 1 } : {}, ...(time ? { time } : {}) })),
  ...Array.from({ length: control }, (_, i): Row => ({ injected: [], modes: i < controlWithMode ? { [MODE]: 1 } : {}, ...(time ? { time } : {}) })),
];
/** Records written now, unless a row says when. */
async function writeRecords(home: string, rows: Row[]): Promise<void> {
  await writeFile(join(home, 'insights', 'insights.jsonl'), rows.map((r, n) => JSON.stringify({
    time: r.time ?? new Date().toISOString(), session: `s${n}`, task: `task ${n}`, outcome: r.outcome ?? 'ok', turns: 1, toolUses: 0, toolsUsed: [],
    skillsInjected: r.injected, ...(r.modes ? { failureModes: r.modes } : {}),
  } satisfies Insight)).join('\n') + '\n', 'utf8');
}

/** A loopback stand-in for the model: every call is answered with an empty proposal list. */
async function withModel(fn: (opts: { provider: never; prompts: Array<{ system: string; user: string }> }) => Promise<void>): Promise<void> {
  const prompts: Array<{ system: string; user: string }> = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString()));
    req.on('end', () => {
      const messages = (JSON.parse(body) as { messages: Array<{ content: unknown }> }).messages;
      const system = String(messages[0]?.content ?? '');
      if (system.startsWith('You are the evolution module of hmharness')) prompts.push({ system, user: String(messages[messages.length - 1]?.content ?? '') });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '[]' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  try {
    await fn({ provider: { name: 'loopback', baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, model: 'm', apiKey: 'k' } as never, prompts });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

const trialOf = (rows: Awaited<ReturnType<typeof impactReport>>['rows'], name = NAME) => rows.find((r) => r.skill === name)!.trial!;

/* ---------- the test on a 2x2 table ---------- */

test('the two tails of a 2x2 table: known answers, and the logarithmic sum against exact integer arithmetic', () => {
  // known answers, by hand. The tails count the failure mode, so a benefit
  // is the exposed side showing it seldom: every hit on the exposed side and
  // none on the other (4 and 4, 0 and 4) leaves the harm tail the one
  // arrangement there is of it, 1/C(8,4)
  const tea = hyperTails(4, 4, 0, 4);
  assert.ok(close(tea.harm, 1 / 70) && close(tea.benefit, 1), JSON.stringify(tea));
  // no hit on the exposed side and every one on the other, ten and ten: the benefit tail is 1/C(20,10)
  const none = hyperTails(0, 10, 10, 10);
  assert.ok(close(none.benefit, 1 / 184756) && close(none.harm, 1), JSON.stringify(none));
  // and the other way round
  const all = hyperTails(10, 10, 0, 10);
  assert.ok(close(all.benefit, 1) && close(all.harm, 1 / 184756), JSON.stringify(all));
  // no hit anywhere: both tails are certain
  assert.deepEqual(hyperTails(0, 30, 0, 30), { benefit: 1, harm: 1 });
  // a table in the middle: its two tails meet
  const mid = hyperTails(3, 10, 3, 10);
  assert.ok(close(mid.benefit, mid.harm));
  for (const [he, e, hc, c] of [[1, 30, 15, 30], [12, 30, 3, 30], [9, 30, 9, 30], [4, 40, 26, 40], [20, 150, 90, 600], [0, 150, 5, 600], [37, 60, 160, 240], [5, 30, 0, 120], [2, 45, 22, 45], [58, 150, 300, 600]]) {
    const got = hyperTails(he!, e!, hc!, c!), want = exact(he!, e!, hc!, c!);
    assert.ok(close(got.benefit, want.benefit) && close(got.harm, want.harm), `${he}/${e} against ${hc}/${c}: ${got.benefit} ${got.harm}, exact ${want.benefit} ${want.harm}`);
  }
  // the two tails cover the table and its middle once: each is at least its share of it
  for (const [he, e, hc, c] of [[7, 30, 40, 120], [0, 60, 0, 240], [30, 30, 30, 120], [1, 30, 3, 30]]) {
    const got = hyperTails(he!, e!, hc!, c!);
    assert.ok(got.benefit + got.harm >= 1 - 1e-12 && got.benefit >= 0 && got.harm >= 0 && got.benefit <= 1 && got.harm <= 1, JSON.stringify(got));
  }
});

/* ---------- what was written down before the first canary was judged ---------- */

test('five looks, 2.5% a side: harm is stopped at one level at every look, most of the benefit level is spent on the last looks', () => {
  assert.deepEqual([...TRIAL_LOOKS], [30, 60, 90, 120, 150]);
  assert.equal(TRIAL_CONTROL_MIN, 30);
  assert.equal(TRIAL_BENEFIT_ALPHA.length, TRIAL_LOOKS.length);
  assert.equal(TRIAL_HARM_ALPHA.length, TRIAL_LOOKS.length);
  assert.ok(close(TRIAL_BENEFIT_ALPHA.reduce((a, b) => a + b, 0), 0.025) && close(TRIAL_HARM_ALPHA.reduce((a, b) => a + b, 0), 0.025));
  assert.deepEqual([...TRIAL_HARM_ALPHA], [0.005, 0.005, 0.005, 0.005, 0.005]);
  assert.ok(TRIAL_BENEFIT_ALPHA[3]! + TRIAL_BENEFIT_ALPHA[4]! > 0.0125, 'more than half of the benefit level is on the last two looks');
  assert.equal(TRIAL_LONG_STOP_DAYS, 90);
});

test('before its first look the trial waits, and says how far it is on each side', () => {
  const ask = (exposed: TrialSide, control: TrialSide) => assessTrial({ failureMode: MODE, exposed, control, looks: [], seatedDaysAgo: 3 });
  const v = ask(side(12, 2), side(50, 10));
  assert.equal(v.taken, undefined, 'no look is taken before its count');
  assert.deepEqual([v.verdict.state, v.verdict.look, v.verdict.benefit, v.verdict.harm], ['wait', 0, 1, 1]);
  assert.equal(v.verdict.reason, 'waits for look 1 of 5: 12 of 30 exposed records with a trajectory ("edit-target-miss" exposed 2/12 (17%), control 10/50 (20%))');
  // exposed records enough, the control side short
  const w = ask(side(40, 8), side(20, 5)).verdict;
  assert.equal(w.state, 'wait');
  assert.equal(w.reason, 'waits for look 1 of 5: 40 of 30 exposed records with a trajectory, control 20 of 30 ("edit-target-miss" exposed 8/40 (20%), control 5/20 (25%))');
});

test('a look is taken once: the same records read again decide nothing, and neither do more records before the next look', () => {
  const ask = (exposed: TrialSide, control: TrialSide, looks: TrialLook[], now?: number) => assessTrial({ failureMode: MODE, exposed, control, looks, seatedDaysAgo: 0, now });
  // look 1, on records that show nothing
  const first = ask(side(30, 9), side(30, 9), [], Date.parse('2026-12-14T10:00:00.000Z'));
  assert.deepEqual([first.verdict.state, first.verdict.look, first.taken?.look, first.taken?.at, first.taken?.exposed, first.taken?.state], ['wait', 1, 1, '2026-12-14T10:00:00.000Z', side(30, 9), 'wait']);
  assert.match(first.verdict.reason, /^nothing crossed at look 1 of 5 \(one-sided p = [\d.]+ for benefit, [\d.]+ for harm\) at look 1 of 5: "edit-target-miss" exposed 9\/30 \(30%\), control 9\/30 \(30%\)$/);
  assert.ok(first.taken!.benefit > TRIAL_BENEFIT_ALPHA[0]! && first.taken!.harm > TRIAL_HARM_ALPHA[0]!, 'precondition: neither line crossed');
  // the loop comes back with the same records: no second look at the same level
  const again = ask(side(30, 9), side(30, 9), [first.taken!]);
  assert.deepEqual([again.taken, again.verdict.state, again.verdict.look], [undefined, 'wait', 1]);
  assert.match(again.verdict.reason, /^waits for look 2 of 5: 30 of 60 exposed records with a trajectory \(/);
  // with more records that would cross the line if the test were read now: still nothing, until look 2
  assert.ok(hyperTails(2, 45, 22, 45).benefit < TRIAL_BENEFIT_ALPHA[0]!, 'precondition: read now, the test would promote');
  const more = ask(side(45, 2), side(45, 22), [first.taken!]);
  assert.deepEqual([more.taken, more.verdict.state, more.verdict.look], [undefined, 'wait', 1]);
  // at look 2 it is read, with the second level
  const second = ask(side(60, 5), side(60, 27), [first.taken!], Date.parse('2026-12-14T11:00:00.000Z'));
  assert.deepEqual([second.verdict.state, second.verdict.look, second.taken?.look, second.taken?.at], ['promote', 2, 2, '2026-12-14T11:00:00.000Z']);
  assert.ok(second.verdict.benefit <= TRIAL_BENEFIT_ALPHA[1]!);
});

test('a line crossed ends the trial, harm before benefit; the fifth look ends it whatever it says; a look that ended it is not read again', () => {
  const ask = (exposed: TrialSide, control: TrialSide, looks: TrialLook[] = []) => assessTrial({ failureMode: MODE, exposed, control, looks, seatedDaysAgo: 0 });
  const harm = ask(side(30, 15), side(30, 2));
  assert.deepEqual([harm.verdict.state, harm.verdict.look, harm.taken?.state], ['retire', 1, 'retire']);
  assert.equal(harm.verdict.reason, 'the failure mode is more frequent with it, one-sided p = <0.001 at look 1 of 5: "edit-target-miss" exposed 15/30 (50%), control 2/30 (7%)');
  const good = ask(side(30, 1), side(30, 15));
  assert.deepEqual([good.verdict.state, good.verdict.look], ['promote', 1]);
  assert.equal(good.verdict.reason, 'the failure mode is rarer with it, one-sided p = <0.001 at look 1 of 5: "edit-target-miss" exposed 1/30 (3%), control 15/30 (50%)');
  // a skill that changes nothing, read at all five looks: nothing crosses, and the fifth ends the trial
  let looks: TrialLook[] = [];
  for (const [i, n] of TRIAL_LOOKS.entries()) {
    const run = ask(side(n, Math.round(n * 0.3)), side(n * 4, Math.round(n * 4 * 0.3)), looks);
    assert.deepEqual([run.taken?.look, run.taken?.exposed, run.taken?.control], [i + 1, side(n, Math.round(n * 0.3)), side(n * 4, Math.round(n * 4 * 0.3))], `look ${i + 1} is taken, on the records as they are`);
    looks = [...looks, run.taken!];
    assert.ok(run.verdict.benefit > TRIAL_BENEFIT_ALPHA[i]! && run.verdict.harm > TRIAL_HARM_ALPHA[i]!, `look ${i + 1}: neither line crossed`);
    assert.equal(run.verdict.state, i < TRIAL_LOOKS.length - 1 ? 'wait' : 'keep');
  }
  assert.match(looks.at(-1)!.reason, /^no effect on the failure mode was shown within the trial \(one-sided p = [\d.]+ for benefit, [\d.]+ for harm\) at look 5 of 5: "edit-target-miss" exposed 45\/150 \(30%\), control 180\/600 \(30%\)$/);
  // ended it did: whatever the records do now, the verdict is the one that ended it, and no look is taken
  const after = ask(side(400, 400), side(1600, 0), looks);
  assert.deepEqual([after.taken, after.verdict.state, after.verdict.look, after.verdict.reason], [undefined, 'keep', 5, looks.at(-1)!.reason]);
  // the same for a line crossed at an earlier look: a skill still in its slot is told so again, not re-read
  const ended = ask(side(400, 0), side(1600, 1600), [harm.taken!]);
  assert.deepEqual([ended.taken, ended.verdict.state, ended.verdict.reason], [undefined, 'retire', harm.verdict.reason]);
  // (and until a look ends it, the next one is taken: look 2 after a first look that waited)
  assert.equal(ask(side(60, 18), side(240, 72), waits(1)).taken?.look, 2);
});

test('the level of a look is the one written for that look', () => {
  const ask = (exposed: TrialSide, control: TrialSide, looks: TrialLook[] = []) => assessTrial({ failureMode: MODE, exposed, control, looks, seatedDaysAgo: 0 }).verdict.state;
  // benefit 0.0022: above the first look's level, below the second's
  assert.ok(0.002 < hyperTails(55, 150, 300, 600).benefit && hyperTails(55, 150, 300, 600).benefit < 0.003);
  assert.equal(ask(side(150, 55), side(600, 300)), 'wait');
  assert.equal(ask(side(150, 55), side(600, 300), waits(1)), 'promote');
  // benefit 0.0081: above every level but the last
  assert.ok(TRIAL_BENEFIT_ALPHA[3]! < hyperTails(58, 150, 300, 600).benefit && hyperTails(58, 150, 300, 600).benefit < TRIAL_BENEFIT_ALPHA[4]!);
  for (const k of [0, 1, 2, 3]) assert.equal(ask(side(150, 58), side(600, 300), waits(k!)), 'wait', `look ${k! + 1}`);
  assert.equal(ask(side(150, 58), side(600, 300), waits(4)), 'promote');
  // harm has one level at every look: at each look's own size, a table just over it retires, one just under does not
  for (const [k, n] of TRIAL_LOOKS.entries()) {
    const harm = (h: number): number => hyperTails(h, n, n, n * 4).harm;
    const over = Array.from({ length: n }, (_, h) => h).find((h) => harm(h) <= TRIAL_HARM_ALPHA[0]!)!;
    assert.ok(over > 0 && harm(over - 1) > TRIAL_HARM_ALPHA[0]!, `look ${k + 1}: a table on each side of the level (${over}, ${harm(over)}, ${harm(over - 1)})`);
    assert.equal(ask(side(n, over), side(n * 4, n), waits(k!)), 'retire', `look ${k + 1}`);
    assert.equal(ask(side(n, over - 1), side(n * 4, n), waits(k!)), k === TRIAL_LOOKS.length - 1 ? 'keep' : 'wait', `look ${k + 1}`);
  }
});

test('a failure mode no skill may be judged by ends the trial unjudged at once, whatever the records or the looks', () => {
  const undecidable = undecidableBecause(UNDECIDABLE);
  assert.ok(undecidable, 'precondition: a mode no skill may be judged by');
  const ask = (looks: TrialLook[]) => assessTrial({ failureMode: UNDECIDABLE, exposed: side(150, 0), control: side(600, 600), looks, seatedDaysAgo: 0, undecidable });
  const v = ask([]);
  assert.deepEqual([v.taken, v.verdict.state, v.verdict.reason], [undefined, 'unjudged', 'no skill may be judged by "unverified-edit" today, so no number of sessions would settle it']);
  // even a look that crossed nothing before changes nothing, and so does one that crossed a line: nothing may be judged by it
  assert.deepEqual([ask(waits(2)).taken, ask(waits(2)).verdict.state], [undefined, 'unjudged']);
  assert.equal(ask([{ ...waited(1), state: 'promote' }]).verdict.state, 'unjudged');
});

test('a home that shows the mode too rarely: after ninety days without a look the trial is over, unjudged; the days are counted from the last look', () => {
  const ask = (exposed: TrialSide, control: TrialSide, looks: TrialLook[], seatedDaysAgo: number | null) => assessTrial({ failureMode: MODE, exposed, control, looks, seatedDaysAgo, now: NOW }).verdict;
  const thin = side(12, 2), rest = side(50, 10);
  const late = ask(thin, rest, [], TRIAL_LONG_STOP_DAYS);
  assert.deepEqual([late.state, late.look], ['unjudged', 0]);
  assert.equal(late.reason, `only 12 of 30 exposed records with a trajectory in ${TRIAL_LONG_STOP_DAYS} days: this home shows "${MODE}" too rarely to judge the skill`);
  assert.equal(ask(thin, rest, [], TRIAL_LONG_STOP_DAYS - 1).state, 'wait', 'a day short of it: the trial goes on');
  assert.equal(ask(thin, rest, [], null).state, 'wait', 'a day not known: no long stop');
  // between looks: from the day of the last look, not from the day the skill was seated
  const stale = ask(side(45, 14), side(180, 54), [waited(1, new Date(NOW - TRIAL_LONG_STOP_DAYS * DAY).toISOString())], 300);
  assert.deepEqual([stale.state, stale.look], ['unjudged', 1]);
  assert.equal(stale.reason, `only 45 of 60 exposed records with a trajectory in ${TRIAL_LONG_STOP_DAYS} days since look 1: this home shows "${MODE}" too rarely to judge the skill`);
  assert.equal(ask(side(45, 14), side(180, 54), [waited(1, new Date(NOW - (TRIAL_LONG_STOP_DAYS - 1) * DAY).toISOString())], 300).state, 'wait', 'its last look is recent: the trial goes on, however long ago the skill was seated');
  // a record of the last look that says no date: no long stop from it
  assert.equal(ask(side(45, 14), side(180, 54), [waited(1, 'not a date')], null).state, 'wait');
  // the count reached: the look is taken, whatever the days
  assert.equal(ask(side(30, 0), side(120, 60), [], TRIAL_LONG_STOP_DAYS).state, 'promote');
  assert.deepEqual([daysAgo(null, NOW), daysAgo(NaN, NOW), daysAgo(NOW, NOW), daysAgo(NOW - 90 * DAY, NOW)], [null, null, 0, 90], 'no moment is no day');
  assert.deepEqual([daysAgo(NOW - 89 * DAY - 1, NOW), daysAgo(NOW - 90 * DAY + 1, NOW)], [89, 89]);
  // whole days: 89 days and a millisecond since the last look is not yet ninety, and neither is ninety days less one
  const ago = (ms: number): TrialLook => ({ ...waited(1), at: new Date(NOW - ms).toISOString() });
  assert.equal(ask(side(45, 14), side(180, 54), [ago(89 * DAY + 1)], 300).state, 'wait', '89 days and a millisecond: not yet ninety');
  assert.equal(ask(side(45, 14), side(180, 54), [ago(90 * DAY - 1)], 300).state, 'wait', 'ninety days less a millisecond: not yet ninety');
});

/* ---------- the record beside the skill ---------- */

test('the record of a trial is read back as it was written; another seating, a torn file or none is no look, and a skill seated again starts over', async () => withHome(async (home) => {
  await seat(home);
  const first = (await listCanary(home))[0]!;
  const seatedAt = await skillSeatedAt(first);
  assert.ok(seatedAt !== null && seatedAt! <= Date.now() && seatedAt! > Date.now() - 60_000, 'the day it was seated is today');
  assert.deepEqual(await readTrial(first.file, seatedAt), []);
  const look = waited(1, '2026-12-14T10:00:00.000Z');
  await writeTrial(first.file, seatedAt, [look]);
  assert.deepEqual(await readTrial(first.file, seatedAt), [look]);
  assert.deepEqual(await readTrial(first.file, seatedAt! + 1), [], "the looks of another seating are not this trial's");
  // a torn file is no look: the trial starts over, which is the careful reading
  await writeFile(join(home, 'skills', 'canary', NAME, 'trial.json'), '{"since":', 'utf8');
  assert.deepEqual(await readTrial(first.file, seatedAt), []);
  // so is one of this seating that keeps no looks, or keeps something that is not a list
  await writeFile(join(home, 'skills', 'canary', NAME, 'trial.json'), JSON.stringify({ since: seatedAt }) + '\n', 'utf8');
  assert.deepEqual(await readTrial(first.file, seatedAt), []);
  await writeFile(join(home, 'skills', 'canary', NAME, 'trial.json'), JSON.stringify({ since: seatedAt, looks: waited(1) }) + '\n', 'utf8');
  assert.deepEqual(await readTrial(first.file, seatedAt), []);
  // retired to the draft with its record, then seated again: seated today, and no look inherited
  await writeTrial(first.file, seatedAt, [look]);
  assert.equal(await retireCanary(home, NAME), true);
  const old = daysAgoIso(10);
  await writeFile(join(home, 'skills', 'draft', NAME, 'target.json'), JSON.stringify({ failureMode: MODE, since: old }) + '\n', 'utf8');
  await writeFile(join(home, 'skills', 'draft', NAME, 'trial.json'), JSON.stringify({ since: Date.parse(old), looks: [look] }) + '\n', 'utf8');
  await promoteSkill(home, NAME, { canary: true });
  const again = (await listCanary(home))[0]!;
  const againAt = await skillSeatedAt(again);
  assert.ok(againAt !== null && againAt! > Date.now() - 60_000, 'seated again today, not ten days ago');
  assert.deepEqual(await readTrial(again.file, againAt), []);
  // a skill that names no failure mode has no day and no trial
  await writeDraft(home, 'legacy', '# legacy');
  await promoteSkill(home, 'legacy', { canary: true });
  const legacy = (await listCanary(home)).find((s) => s.name === 'legacy')!;
  assert.equal(await skillSeatedAt(legacy), null);
  assert.deepEqual(await readTrial(legacy.file, null), []);
  // a day kept in a shape nobody writes is no day (2026 as a number would read as a year)
  await writeFile(join(home, 'skills', 'canary', 'legacy', 'target.json'), JSON.stringify({ failureMode: MODE, since: 2026 }), 'utf8');
  assert.equal(await skillSeatedAt(legacy), null);
  // and a pin that is not there is not removed
  assert.equal(await unpinSkill(home, 'legacy'), false, 'no pin: not a success');
}));

/* ---------- the impact loop ---------- */

test('the impact loop: a look that crosses the line promotes the skill, and the line says on what', async () => withHome(async (home) => {
  await seat(home, 1);
  await writeRecords(home, split(30, 1, 30, 15));
  const { rows, applied } = await impactReport(home);
  const row = rows.find((r) => r.skill === NAME)!;
  assert.deepEqual([row.verdict, row.decidedBy, row.trial?.state, row.trial?.look], ['promote', 'failure-mode', 'promote', 1]);
  assert.ok(close(row.trial!.benefit, exact(1, 30, 15, 30).benefit));
  assert.deepEqual([row.target?.exposed.sessions, row.target?.exposed.withMode, row.target?.control.sessions, row.target?.control.withMode], [30, 1, 30, 15]);
  assert.equal(row.trial!.reason, 'the failure mode is rarer with it, one-sided p = <0.001 at look 1 of 5: "edit-target-miss" exposed 1/30 (3%), control 15/30 (50%)');
  assert.deepEqual(applied, [`promoted to active: ${NAME} (${row.trial!.reason})`]);
  assert.deepEqual((await listCanary(home)).map((s) => s.name), []);
  const active = (await listSkills(home)).find((s) => s.name === NAME)!;
  assert.equal(await skillTarget(active), MODE, 'what it was for travelled with it');
  assert.equal((await readTrial(active.file, await skillSeatedAt(active))).length, 1, 'and so did its look');
}));

test('the impact loop: the mode more frequent with the skill retires it to the draft, and the archive says why', async () => withHome(async (home) => {
  await seat(home, 1);
  await writeRecords(home, split(30, 15, 30, 2));
  const { rows, applied } = await impactReport(home);
  const trial = trialOf(rows);
  assert.deepEqual([trial.state, trial.look], ['retire', 1]);
  assert.equal(trial.reason, 'the failure mode is more frequent with it, one-sided p = <0.001 at look 1 of 5: "edit-target-miss" exposed 15/30 (50%), control 2/30 (7%)');
  assert.deepEqual(applied, [`retired to draft: ${NAME} (${trial.reason})`]);
  assert.deepEqual((await listCanary(home)).map((s) => s.name), []);
  assert.ok((await listDrafts(home)).some((s) => s.name === NAME), 'nothing is deleted');
  assert.deepEqual((await readParetoEntries(home)).map((e) => [e.name, e.rejectedReason, e.skillMd, e.scores]), [[NAME, `canary trial over, harmful: ${trial.reason}`, SKILL_MD, {}]]);
}));

test('a trial that shows nothing is over at its fifth look: the skill leaves the slot for the next candidate, and the archive says what was shown', async () => withHome(async (home) => {
  await seat(home, 1);
  for (const [i, n] of TRIAL_LOOKS.entries()) {
    await writeRecords(home, split(n, Math.round(n * 0.3), n * 4, Math.round(n * 4 * 0.3)));
    const { rows, applied } = await impactReport(home);
    const last = i === TRIAL_LOOKS.length - 1;
    assert.deepEqual([trialOf(rows).state, trialOf(rows).look, rows.find((r) => r.skill === NAME)!.verdict], [last ? 'keep' : 'wait', i + 1, last ? 'keep' : 'insufficient-data'], `look ${i + 1}`);
    if (last) assert.deepEqual(applied, [`trial over (keep): ${NAME} leaves the canary slot for the draft - ${trialOf(rows).reason}`]);
    else assert.deepEqual(applied, []);
  }
  assert.deepEqual((await listCanary(home)).map((s) => s.name), []);
  assert.ok((await listDrafts(home)).some((s) => s.name === NAME), 'it goes to the draft, nothing deleted');
  assert.equal(await slotHolder(home, MODE, 'next-one'), null, 'the slot is free: the next candidate for the mode is not deferred');
  assert.equal((await readParetoEntries(home)).length, 1);
  assert.match((await readParetoEntries(home))[0]!.rejectedReason!, /^canary trial over, no effect shown: no effect on the failure mode was shown within the trial \(one-sided p = [\d.]+ for benefit, [\d.]+ for harm\) at look 5 of 5: "edit-target-miss" exposed 45\/150 \(30%\), control 180\/600 \(30%\)$/);
}));

test('a look taken is kept: the loop may come back as often as it likes, the same test is not read twice', async () => withHome(async (home) => {
  await seat(home, 1);
  const canary = (await listCanary(home))[0]!;
  const seatedAt = await skillSeatedAt(canary);
  const kept = async () => (await readTrial(canary.file, seatedAt)).length;
  // look 1, on records that show nothing
  await writeRecords(home, split(30, 9, 120, 36));
  assert.deepEqual([(await impactReport(home)).applied, await kept()], [[], 1]);
  // the same records again: no second look
  await writeRecords(home, split(30, 9, 120, 36));
  assert.deepEqual([trialOf((await impactReport(home)).rows).look, await kept()], [1, 1]);
  // more records that would cross the line if the test were read now: nothing until look 2
  await writeRecords(home, split(45, 2, 180, 88));
  const between = await impactReport(home);
  assert.deepEqual([trialOf(between.rows).state, trialOf(between.rows).look, between.applied, await kept()], ['wait', 1, [], 1]);
  assert.deepEqual((await listCanary(home)).map((s) => s.name), [NAME], 'still a canary');
  // look 2 is reached: read there, with the second level
  await writeRecords(home, split(60, 2, 240, 118));
  const last = await impactReport(home);
  const trial = trialOf(last.rows);
  assert.deepEqual([trial.state, trial.look], ['promote', 2]);
  assert.match(trial.reason, / at look 2 of 5: "edit-target-miss" exposed 2\/60 \(3%\), control 118\/240 \(49%\)$/);
  assert.deepEqual(last.applied, [`promoted to active: ${NAME} (${trial.reason})`]);
}));

test('records from before the day the skill was seated are not its records', async () => withHome(async (home) => {
  // forty records with its name on each side, written three days ago: on them it promotes at once
  const old = daysAgoIso(3);
  await writeRecords(home, split(40, 2, 40, 20, old));
  await seat(home);
  const { rows, applied } = await impactReport(home);
  const row = rows.find((r) => r.skill === NAME)!;
  assert.deepEqual([row.target?.exposed.sessions, row.target?.control.sessions, row.trial?.state, row.exposed.sessions, row.control.sessions], [0, 0, 'wait', 0, 0]);
  assert.equal(row.trial!.reason, 'waits for look 1 of 5: 0 of 30 exposed records with a trajectory, control 0 of 30 ("edit-target-miss" exposed 0/0 (0%), control 0/0 (0%))');
  assert.deepEqual(applied, []);
  // new records arrive on top of the old ones: only they are read
  await writeRecords(home, [...split(40, 2, 40, 20, old), ...split(30, 2, 30, 16)]);
  const next = await impactReport(home);
  assert.deepEqual([trialOf(next.rows).state, trialOf(next.rows).look, next.rows.find((r) => r.skill === NAME)!.target?.exposed.sessions], ['promote', 1, 30], 'read on the thirty new records, not on the seventy');
}));

test('a home that shows the mode too rarely: after ninety days the trial is over, unjudged, and the skill leaves the slot', async () => withHome(async (home) => {
  await seat(home, TRIAL_LONG_STOP_DAYS + 5);
  await writeRecords(home, split(12, 2, 50, 10, daysAgoIso(10)));
  const { rows, applied } = await impactReport(home);
  const trial = trialOf(rows);
  assert.deepEqual([trial.state, trial.look, rows.find((r) => r.skill === NAME)!.verdict], ['unjudged', 0, 'insufficient-data'], 'nothing was decided, and the trial is over');
  const reason = `only 12 of 30 exposed records with a trajectory in ${TRIAL_LONG_STOP_DAYS + 5} days: this home shows "${MODE}" too rarely to judge the skill`;
  assert.equal(trial.reason, reason);
  assert.deepEqual(applied, [`trial over (unjudged): ${NAME} leaves the canary slot for the draft - ${reason}`]);
  assert.deepEqual((await listCanary(home)).map((s) => s.name), []);
  assert.deepEqual((await readParetoEntries(home)).map((e) => [e.rejectedReason, e.skillMd]), [[`canary trial over, unjudged: ${reason}`, SKILL_MD]]);
}));

test('a mode no skill may be judged by: the trial is over at once and the skill leaves the slot, whatever the records', async () => withHome(async (home) => {
  await seat(home, 1, UNDECIDABLE, 'verify-after-edit');
  await writeRecords(home, split(40, 2, 40, 20));
  const { rows, applied } = await impactReport(home);
  const row = rows.find((r) => r.skill === 'verify-after-edit')!;
  assert.deepEqual([row.verdict, row.trial?.state, row.undecidable], ['insufficient-data', 'unjudged', 'below-floor']);
  assert.deepEqual(applied, [`trial over (unjudged): verify-after-edit leaves the canary slot for the draft - no skill may be judged by "${UNDECIDABLE}" today, so no number of sessions would settle it`]);
  assert.deepEqual((await listCanary(home)).map((s) => s.name), []);
  assert.match((await readParetoEntries(home))[0]!.rejectedReason!, /^canary trial over, unjudged: no skill may be judged by "unverified-edit" today/);
}));

test('what the user pinned, evolution never moves: the verdict is said - at every run - and nothing is done until the pin is gone', async () => withHome(async (home) => {
  await seat(home, 1);
  assert.equal(await pinSkill(home, NAME), true);
  // nothing to decide yet: a pinned skill on a waiting trial is not spoken of at all
  assert.deepEqual((await impactReport(home)).applied, []);
  await writeRecords(home, split(30, 15, 30, 2));
  const said = `pinned, not moved: ${NAME} stays where the user put it (the failure mode is more frequent with it, one-sided p = <0.001 at look 1 of 5: "edit-target-miss" exposed 15/30 (50%), control 2/30 (7%))`;
  for (let run = 0; run < 2; run++) {
    const { applied } = await impactReport(home);
    assert.deepEqual(applied, [said]);
  }
  assert.deepEqual((await listCanary(home)).map((s) => s.name), [NAME], 'still in the canary slot');
  assert.deepEqual(await readParetoEntries(home), [], 'nothing has left: nothing to remember yet');
  // the pin is gone: what the trial ended on is done, and not read again
  assert.equal(await unpinSkill(home, NAME), true);
  const { applied } = await impactReport(home);
  assert.equal(applied.length, 1);
  assert.ok(applied[0]!.startsWith(`retired to draft: ${NAME} (the failure mode is more frequent with it`), applied.join('\n'));
  assert.deepEqual((await listCanary(home)).map((s) => s.name), []);
  assert.equal((await readParetoEntries(home))[0]?.rejectedReason, `canary trial over, harmful: ${applied[0]!.slice(`retired to draft: ${NAME} (`.length, -1)}`);
  // a skill that names no failure mode is under the same rule
  await writeDraft(home, 'legacy', '# legacy');
  await promoteSkill(home, 'legacy', { canary: true });
  assert.equal(await pinSkill(home, 'legacy'), true);
  await writeRecords(home, [
    ...Array.from({ length: 10 }, (_, i): Row => ({ injected: ['legacy'], outcome: i < 9 ? 'ok' : 'error' })),
    ...Array.from({ length: 10 }, (_, i): Row => ({ injected: [], outcome: i < 5 ? 'ok' : 'error' })),
  ]);
  const { applied: forLegacy, rows } = await impactReport(home);
  assert.deepEqual([rows.find((r) => r.skill === 'legacy')!.verdict, forLegacy], ['promote', ['pinned, not moved: legacy stays where the user put it (promote)']]);
  assert.deepEqual((await listCanary(home)).map((s) => s.name), ['legacy']);
}));

test('a skill that names no failure mode keeps the rule it was promoted under, on every record: no trial, no day', async () => withHome(async (home) => {
  await writeDraft(home, 'legacy', '# legacy');
  await promoteSkill(home, 'legacy', { canary: true });
  // written a hundred days ago, long before anything was seated: 10 with the skill, 9 ending in an answer; 10 without, 5
  const old = daysAgoIso(100);
  await writeRecords(home, [
    ...Array.from({ length: 10 }, (_, i): Row => ({ injected: ['legacy'], time: old, outcome: i < 9 ? 'ok' : 'error' })),
    ...Array.from({ length: 10 }, (_, i): Row => ({ injected: [], time: old, outcome: i < 5 ? 'ok' : 'error' })),
  ]);
  const { rows, applied } = await impactReport(home);
  const row = rows.find((r) => r.skill === 'legacy')!;
  assert.deepEqual([row.verdict, row.decidedBy, row.trial, row.target, row.exposed.sessions, row.control.sessions], ['promote', 'final-answer', undefined, undefined, 10, 10]);
  assert.deepEqual(applied, ['promoted to active: legacy']);
}));

/* ---------- what the loop tells the model, and the log ---------- */

test('to the model, a skill whose trial ended unjudged is a candidate not judged; one whose trial showed no effect is a rejected candidate to vary', async () => withHome(async (home) => {
  const entry = { parentInsights: [], metaModel: '', at: '2026-12-14T00:00:00.000Z', scores: {} };
  const unjudged = `canary trial over, unjudged: only 12 of 30 exposed records with a trajectory in ${TRIAL_LONG_STOP_DAYS + 5} days: this home shows "${MODE}" too rarely to judge the skill`;
  await recordParetoEntry(home, { ...entry, name: 'quiet', skillMd: '# quiet\nreferences not rules', rejectedReason: unjudged });
  await withModel(async ({ provider, prompts }) => {
    await runEvolution({ home, provider, log: () => {}, runCase: async () => 'hdc hvigorw ohpm HMH-OK OK1 OK2' });
    const ask = prompts[0]!;
    assert.ok(ask.user.includes('Past candidate not judged (sampled from the archive - its canary trial ended without a verdict; nothing in it was shown wrong, and nothing showed it helps either)'), ask.user.slice(-700));
    assert.ok(ask.user.includes(`not judged because: ${unjudged}`));
    assert.ok(!ask.user.includes('Past rejected candidate'), 'it was not rejected');
    assert.ok(ask.user.includes('# quiet'), 'its content still travels');
  });
  // control: one whose trial showed no effect is a lesson to vary
  await recordParetoEntry(home, { ...entry, name: 'no-effect', skillMd: '# no-effect', rejectedReason: 'canary trial over, no effect shown: no effect on the failure mode was shown within the trial (one-sided p = 0.611 for benefit, 0.700 for harm) at look 5 of 5' });
  const head = 'Past rejected candidate (sampled from the archive - learn from why it failed, propose a VARIATION that fixes it):\nname: no-effect';
  await withModel(async ({ provider, prompts }) => {
    for (let round = 0; round < 12 && !prompts.some((p) => p.user.includes(head)); round++) await runEvolution({ home, provider, log: () => {}, runCase: async () => 'hdc hvigorw ohpm HMH-OK OK1 OK2' });
    const ask = prompts.find((p) => p.user.includes(head));
    assert.ok(ask, 'sampled as the ancestor in some round');
    assert.ok(ask.user.includes('rejected because: canary trial over, no effect shown: '));
  });
}));

test('the cycle\'s log says where each waiting trial stands, and its report carries the look', async () => withHome(async (home) => {
  await seat(home, 1);
  await writeRecords(home, split(12, 2, 50, 10));
  const said: string[] = [];
  const report = await runEvolution({ home, provider: { name: 'unused', baseUrl: 'http://x', model: 'm', apiKey: 'k' } as never, log: (l: string) => said.push(String(l)), presetProposals: [], runCase: async () => 'hdc hvigorw ohpm HMH-OK OK1 OK2' });
  const row = (report as { impact?: { rows: Array<Record<string, unknown>>; applied: string[] } }).impact!.rows.find((r) => r.skill === NAME)!;
  assert.deepEqual([row.decidedBy, row.verdict, row.trial, row.look], ['failure-mode', 'insufficient-data', 'wait', 0]);
  assert.ok(said.includes(`  canary trial: ${NAME} - waits for look 1 of 5: 12 of 30 exposed records with a trajectory ("edit-target-miss" exposed 2/12 (17%), control 10/50 (20%))`), said.join('\n'));
  assert.deepEqual((report as { impact?: { applied: string[] } }).impact!.applied, []);
}));
