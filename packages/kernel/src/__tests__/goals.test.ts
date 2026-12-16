import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  GOAL_CONSTRAINT_MAX, GOAL_OUTCOME_MAX, canTransitionGoal, clearBeat, createGoal, deleteGoal, drainInbox,
  exhaustedBudget, listGoals, logGoal, makeGoal, newGoalId, readBeat, readGoal, sayToGoal, setGoalWritePatienceForTests, transitionGoal, updateGoal, writeBeat,
  type GoalStatus,
} from '../goals.ts';

async function withHome<T>(fn: (home: string) => Promise<T>): Promise<T> {
  const home = await mkdtemp(join(tmpdir(), 'hmh-goals-'));
  try { return await fn(home); } finally { await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
}
/** A clock time on 2026-12-15, in this machine's zone: an id is stamped in local time, for humans to read. */
const at = (s: string) => new Date(2026, 11, 15, Number(s.slice(0, 2)), Number(s.slice(3, 5)), Number(s.slice(6, 8)));

test('a goal is created as given, and read back whole', async () => {
  await withHome(async (home) => {
    const goal = await createGoal(home, {
      outcome: '  every list view paginates  ',
      workspace: 'G:/work/app',
      constraints: [' no new dependencies ', '', 'keep the API'],
      verify: { command: 'npm test', expect: '42 passed' },
      budget: { tokens: 1_500_000.7, sessions: 4, minutes: 0 },
      watch: { command: 'git log -1', everyMs: 30_000 },
    });
    assert.match(goal.id, /^g-2026\d{4}-\d{6}-[0-9a-f]{4}$/);
    assert.equal(goal.status, 'active');
    assert.equal(goal.outcome, 'every list view paginates');
    assert.deepEqual(goal.constraints, ['no new dependencies', 'keep the API']);
    assert.deepEqual(goal.verify, { command: 'npm test', expect: '42 passed', byUser: false });
    assert.deepEqual(goal.budget, { tokens: 1_500_000, sessions: 4 });
    assert.deepEqual(goal.spent, { tokens: 0, sessions: 0, minutes: 0 });
    assert.deepEqual(goal.watch, { command: 'git log -1', everyMs: 30_000, last: null });
    assert.equal(goal.sessions.length, 0);
    assert.equal(goal.handoff, null);
    assert.equal(goal.workspace, 'G:/work/app');
    assert.deepEqual(goal.log.map((l) => l.event), ['created']);
    assert.deepEqual(await readGoal(home, goal.id), goal);
  });
});

test('without a verification command the user confirms, and the goal never claims completion on its own', async () => {
  await withHome(async (home) => {
    const goal = await createGoal(home, { outcome: 'make the dashboard look right', workspace: 'G:/w' });
    assert.deepEqual(goal.verify, { byUser: true });
    assert.deepEqual(goal.budget, {});
    assert.equal(goal.watch, null);
    assert.equal(goal.nextCheckAt, null);
  });
});

test('a goal needs an outcome; a long one is cut, and so is a long constraint', async () => {
  await withHome(async (home) => {
    await assert.rejects(createGoal(home, { outcome: '   ', workspace: 'G:/w' }), /needs an outcome/);
    assert.deepEqual(await listGoals(home), []);
    const goal = await createGoal(home, { outcome: 'x'.repeat(GOAL_OUTCOME_MAX + 50), workspace: 'G:/w', constraints: ['y'.repeat(GOAL_CONSTRAINT_MAX + 5)] });
    assert.equal(goal.outcome.length, GOAL_OUTCOME_MAX);
    assert.equal(goal.constraints[0]!.length, GOAL_CONSTRAINT_MAX);
  });
});

test('ids are made of the time and four hex digits, and only a shaped id opens a file', async () => {
  assert.match(newGoalId(at('12:34:56')), /^g-20261215-123456-[0-9a-f]{4}$/);
  assert.notEqual(newGoalId(), newGoalId());
  await withHome(async (home) => {
    await createGoal(home, { outcome: 'a', workspace: 'G:/w' });
    for (const bad of ['..', '../../config', 'g-20261215-123456-zzzz', 'g-20261215-123456', '', 'goals']) {
      assert.equal(await readGoal(home, bad), null, bad);
      assert.equal(await updateGoal(home, bad, () => undefined), null, bad);
      assert.deepEqual(await drainInbox(home, bad), [], bad);
    }
    // a file shaped like a goal, but outside the goals directory: an id that climbs out of it must not open it, still less write it
    await mkdir(join(home, 'elsewhere'), { recursive: true });
    const file = join(home, 'elsewhere', 'goal.json');
    await writeFile(file, JSON.stringify(makeGoal({ outcome: 'outside', workspace: 'G:/w' }, at('12:34:56'))));
    assert.equal(await readGoal(home, '../elsewhere/goal'), null);
    assert.equal(await updateGoal(home, '../elsewhere/goal', (g) => { g.outcome = 'changed'; }), null);
    assert.equal(JSON.parse(await readFile(file, 'utf8')).outcome, 'outside');
  });
});

test('a file that is not a goal reads as absent, in every way', async () => {
  await withHome(async (home) => {
    await mkdir(join(home, 'goals'), { recursive: true });
    const id = newGoalId();
    await writeFile(join(home, 'goals', `${id}.json`), '{not json', 'utf8');
    await writeFile(join(home, 'goals', 'g-20261215-000000-abcd.json'), JSON.stringify({ v: 1, id: 'no', outcome: 'x' }), 'utf8');
    await writeFile(join(home, 'goals', 'notes.json'), JSON.stringify({ v: 1, id, outcome: 'x' }), 'utf8');
    await writeFile(join(home, 'goals', `${id}.beat`), 'not a beat\n');
    assert.equal(await readGoal(home, id), null);
    assert.equal(await readGoal(home, 'g-20261215-000000-abcd'), null);
    assert.deepEqual(await listGoals(home), []);
    assert.equal(await readBeat(home, id), null);
  });
});

test('goals are listed newest first, and only goals', async () => {
  await withHome(async (home) => {
    const a = await createGoal(home, { outcome: 'first', workspace: 'G:/w' });
    const b = await createGoal(home, { outcome: 'second', workspace: 'G:/w' });
    await writeFile(join(home, 'goals', 'stray.txt'), 'x', 'utf8');
    assert.deepEqual((await listGoals(home)).map((g) => g.id), [b.id, a.id].sort().reverse());
  });
});

test('a goal is changed through updateGoal: read as it is on disk, patched, written back', async () => {
  await withHome(async (home) => {
    const goal = await createGoal(home, { outcome: 'a', workspace: 'G:/w' });
    const before = goal.updated;
    await new Promise((r) => setTimeout(r, 5));
    const out = await updateGoal(home, goal.id, (g) => { g.spent.tokens = 99; });
    assert.equal(out!.spent.tokens, 99);
    assert.ok(out!.updated > before, 'the time of the last change moves');
    assert.equal((await readGoal(home, goal.id))!.spent.tokens, 99);
    // a patch that throws changes nothing on disk
    await assert.rejects(updateGoal(home, goal.id, (g) => { g.spent.tokens = 1; throw new Error('stop'); }), /stop/);
    assert.equal((await readGoal(home, goal.id))!.spent.tokens, 99);
  });
});

test('status changes follow one table; done is the end, and a goal that failed for its budget may go on', () => {
  const g = makeGoal({ outcome: 'a', workspace: 'G:/w' }, at('00:00:00'));
  const allowed: Array<[GoalStatus, GoalStatus[]]> = [
    ['active', ['paused', 'resting', 'done', 'failed', 'awaiting-user']],
    ['paused', ['active', 'failed', 'done']],
    ['resting', ['active', 'paused', 'done', 'failed']],
    ['awaiting-user', ['active', 'done', 'failed']],
    ['done', []],
    ['failed', ['active']],
  ];
  const all = allowed.map(([from]) => from);
  for (const [from, to] of allowed) {
    for (const candidate of all) assert.equal(canTransitionGoal(from, candidate), to.includes(candidate), `${from} -> ${candidate}`);
  }
  // and the record is kept: each change is a line on the goal
  transitionGoal(g, 'paused', 'the user paused it', at('00:00:01'));
  transitionGoal(g, 'active', undefined, at('00:00:02'));
  transitionGoal(g, 'active', 'no-op');
  assert.equal(g.status, 'active');
  assert.deepEqual(g.log.map((l) => [l.event, l.detail]), [['created', 'a'], ['paused', 'the user paused it'], ['active', undefined]]);
  // a goal that used up its budget goes on when there is room again - the table allows it, and says nothing about the budget: that is looked at by whoever resumes it
  transitionGoal(g, 'failed', 'the tokens budget is used up', at('00:00:03'));
  transitionGoal(g, 'active', 'the user raised the budget', at('00:00:04'));
  assert.equal(g.status, 'active');
  transitionGoal(g, 'done', undefined, at('00:00:05'));
  assert.throws(() => transitionGoal(g, 'active'), /a goal that is done cannot become active/);
  assert.equal(g.status, 'done');
  assert.equal(g.log.length, 6);
});

test('the record is bounded', () => {
  const g = makeGoal({ outcome: 'a', workspace: 'G:/w' }, at('00:00:00'));
  for (let i = 0; i < 260; i++) transitionGoal(g, 'paused', undefined, at('00:00:00')), transitionGoal(g, 'active', undefined, at('00:00:00'));
  assert.equal(g.log.length, 200);
  assert.equal(g.log.at(-1)!.event, 'active');
});

test('the first budget that is used up is named; with none set, nothing is', () => {
  const g = makeGoal({ outcome: 'a', workspace: 'G:/w', budget: { tokens: 1_000, sessions: 3, minutes: 10 } });
  assert.equal(exhaustedBudget(g), null);
  g.spent.tokens = 1_000;
  assert.equal(exhaustedBudget(g), 'tokens');
  g.spent.tokens = 999;
  g.spent.sessions = 3;
  assert.equal(exhaustedBudget(g), 'sessions');
  g.spent.sessions = 2;
  g.spent.minutes = 10;
  assert.equal(exhaustedBudget(g), 'minutes');
  assert.equal(exhaustedBudget(makeGoal({ outcome: 'a', workspace: 'G:/w' })), null);
});

test('the heartbeat is a file of its own: a runner saying it is alive never writes over the goal', async () => {
  await withHome(async (home) => {
    const goal = await createGoal(home, { outcome: 'a', workspace: 'G:/w' });
    const t0 = at('10:00:00').getTime();
    assert.equal(await readBeat(home, goal.id, t0), null, 'no runner yet');
    await writeBeat(home, goal.id, 4242, at('10:00:00'));
    assert.deepEqual(await readBeat(home, goal.id, t0 + 2_000), { pid: 4242, ageMs: 2_000 });
    assert.equal(await readBeat(home, goal.id, t0 + 60_000), null, 'a beat a minute old is no runner');
    assert.equal(await readBeat(home, goal.id, t0 + 2_000, 1_000), null, 'unless the limit is tighter than its age');
    assert.deepEqual(await readGoal(home, goal.id), goal, 'the goal is as it was');
    await clearBeat(home, goal.id);
    assert.equal(await readBeat(home, goal.id, t0), null);
  });
});

/** Another program holding a file for a moment, as a virus scanner or a search indexer does: it says when it has the file, and lets go on its own. */
function holdFor(file: string, ms: number): { held: Promise<void>; gone: Promise<void> } {
  const child = spawn('powershell', ['-NoProfile', '-NonInteractive', '-Command',
    `$f=[System.IO.File]::Open('${file.replace(/'/g, "''")}','Open','Read','Read'); [Console]::Out.WriteLine('held'); Start-Sleep -Milliseconds ${ms}; $f.Close()`],
    { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  return { held: new Promise((r) => child.stdout!.once('data', () => r())), gone: new Promise((r) => child.once('exit', () => r())) };
}

test('a file held by another program for two seconds is waited for, and two changes made at once both land - one on top of the other, never over it', { skip: process.platform === 'win32' ? false : 'the hold is a Windows thing' }, async () => {
  await withHome(async (home) => {
    const goal = await createGoal(home, { outcome: 'a', workspace: 'G:/w' });
    const file = join(home, 'goals', `${goal.id}.json`);
    // for two seconds nothing can replace the file - longer than the 1.4 seconds of patience this once had - and both writes wait for that to pass
    const hold = holdFor(file, 2_000);
    await hold.held;
    const t0 = Date.now();
    const first = updateGoal(home, goal.id, (g) => logGoal(g, 'first'));
    await new Promise((r) => setTimeout(r, 150));
    const second = updateGoal(home, goal.id, (g) => logGoal(g, 'second'));
    const [a, b] = await Promise.all([first, second]);
    await hold.gone;
    assert.ok(Date.now() - t0 >= 1_500, 'the writes waited for the hold to pass');
    const stood = (await readGoal(home, goal.id))!.log.map((l) => l.event);
    assert.deepEqual(stood.slice(-2).sort(), ['first', 'second'], stood.join(','));
    // each caller is given the goal as its own change left it
    assert.ok(a!.log.some((l) => l.event === 'first') && b!.log.some((l) => l.event === 'second'));
    assert.deepEqual((await readdir(join(home, 'goals'))).filter((n) => n.endsWith('.tmp')), [], 'nothing temporary is left');
  });
});

test('a hold that does not end is thrown as it was, nothing temporary is left behind, and the goal is as it was', { skip: process.platform === 'win32' ? false : 'the hold is a Windows thing' }, async () => {
  // a patience far shorter than the hold: the standard one is five seconds, and no test waits that long
  const stood = setGoalWritePatienceForTests(200);
  try {
    await withHome(async (home) => {
      const goal = await createGoal(home, { outcome: 'a', workspace: 'G:/w' });
      const file = join(home, 'goals', `${goal.id}.json`);
      const hold = holdFor(file, 1_200);
      await hold.held;
      await assert.rejects(updateGoal(home, goal.id, (g) => logGoal(g, 'never')), (err: NodeJS.ErrnoException) => err.code === 'EPERM' || err.code === 'EBUSY');
      assert.deepEqual((await readdir(join(home, 'goals'))).filter((n) => n.endsWith('.tmp')), [], 'nothing temporary is left');
      await hold.gone;
      assert.deepEqual(await readGoal(home, goal.id), goal, 'the goal is as it was');
    });
  } finally { setGoalWritePatienceForTests(stood); }
});

test('the patience set for a test is the standard one again on null, and what stood before is returned', () => {
  const stood = setGoalWritePatienceForTests(200);
  try {
    assert.deepEqual([setGoalWritePatienceForTests(null), setGoalWritePatienceForTests(300), setGoalWritePatienceForTests(null)], [200, 5_000, 300]);
  } finally { setGoalWritePatienceForTests(stood); }
});

test('what the user says is queued for the next look, in order, and each look takes only what came before it', async () => {
  await withHome(async (home) => {
    const goal = await createGoal(home, { outcome: 'a', workspace: 'G:/w' });
    assert.deepEqual(await drainInbox(home, goal.id), []);
    await sayToGoal(home, goal.id, 'also keep the old route working');
    await sayToGoal(home, goal.id, '   ');
    await sayToGoal(home, goal.id, 'and the docs');
    // an empty message is not even written
    assert.equal((await readFile(join(home, 'goals', `${goal.id}.inbox`), 'utf8')).split('\n').filter(Boolean).length, 2);
    assert.deepEqual(await drainInbox(home, goal.id), ['also keep the old route working', 'and the docs']);
    assert.deepEqual(await drainInbox(home, goal.id), []);
    await sayToGoal(home, goal.id, 'x'.repeat(GOAL_CONSTRAINT_MAX + 10));
    assert.equal((await drainInbox(home, goal.id))![0]!.length, GOAL_CONSTRAINT_MAX);
    await sayToGoal(home, goal.id, 'fine');
    await deleteGoal(home, goal.id);
    assert.equal(await readGoal(home, goal.id), null);
    assert.deepEqual(await drainInbox(home, goal.id), []);
    await assert.rejects(readFile(join(home, 'goals', `${goal.id}.inbox`)));
  });
});

test('a handoff is text the runner puts on the goal, and the sessions are a list of records', async () => {
  await withHome(async (home) => {
    const goal = await createGoal(home, { outcome: 'a', workspace: 'G:/w' });
    const text = 'h'.repeat(50_000);
    const out = await updateGoal(home, goal.id, (g) => { g.handoff = text; g.sessions.push({ index: 1, session: 's1', started: 'x', ended: 'y', reason: 'final', turns: 3, tokens: 12, text: 'done' }); });
    assert.equal(out!.handoff, text);
    const back = await readGoal(home, goal.id);
    assert.equal(back!.handoff, text);
    assert.equal(back!.sessions.length, 1);
    assert.equal(back!.sessions[0]!.reason, 'final');
  });
});
