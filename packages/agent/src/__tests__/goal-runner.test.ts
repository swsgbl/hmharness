/**
 * The goal runner (2026-12-15): sessions towards a persistent goal, one at a
 * time, until the verification command passes, the budget runs out, the user
 * is needed, or somebody stops it.
 *
 * The sessions and the commands are fakes here, and so is the clock where the
 * runner waits on it.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { setTimeout as sleepTimer } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  GOAL_DIR_IN_WORKSPACE, GOAL_FEATURES_FILE, GOAL_HANDOFF_FILE, createGoal, deleteGoal, defaultConfig, readBeat, readGoal, sayToGoal, transitionGoal, updateGoal, writeBeat,
  type GoalSession, type PersistentGoal,
} from '@hmharness/kernel';
import { GOAL_TICK_MS, goalHeader, goalTask, runGoal, type GoalEvent, type GoalSessionInput, type GoalSessionResult } from '../goal-runner.ts';

const done = (text: string, tokens = 100, handoff: string | null = null): GoalSessionResult => ({ sessionId: 's', reason: 'final', turns: 3, tokens, text, handoff });
const cutOff: GoalSessionResult = { sessionId: '', reason: 'interrupted', turns: 1, tokens: 1, text: '', handoff: null };
/** What an initializer leaves in the workspace first of all: the feature list. */
async function writeFeatureList(workspace: string): Promise<void> {
  await mkdir(join(workspace, GOAL_DIR_IN_WORKSPACE), { recursive: true });
  await writeFile(join(workspace, GOAL_DIR_IN_WORKSPACE, GOAL_FEATURES_FILE), '[]', 'utf8');
}
/** A session that hangs until somebody cuts it - or, with a deadline, until that passes. A test about where a session stops must fail on its assertion, not hang the suite. One cut before it started hanging returns at once. */
const hang = async (input: GoalSessionInput, deadlineMs = 0): Promise<GoalSessionResult> => {
  const cut = await new Promise<boolean>((resolve) => {
    if (input.signal.aborted) { resolve(true); return; }
    input.signal.addEventListener('abort', () => resolve(true), { once: true });
    if (deadlineMs) void sleepTimer(deadlineMs, undefined, { signal: input.signal }).then(() => resolve(false), () => undefined);
  });
  return cut ? cutOff : { sessionId: 's', reason: 'final', turns: 1, tokens: 1, text: 'went on', handoff: null };
};

/** A runner that stops itself after `limit` sessions. A test about when the runner stops on its own must fail on its assertion if it does not, not hang the suite. */
function capped(limit: number): { signal: AbortSignal; session: (run: () => Promise<GoalSessionResult> | GoalSessionResult) => Promise<GoalSessionResult> } {
  const stop = new AbortController();
  let n = 0;
  return { signal: stop.signal, session: async (run) => { if (++n > limit) stop.abort(); return run(); } };
}
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

interface GoalSpec { outcome: string; verify?: { command: string; expect?: string }; budget?: { tokens?: number; sessions?: number; minutes?: number }; watch?: { command: string; everyMs: number } }
interface Rig {
  home: string; workspace: string; id: string;
  goal: () => Promise<PersistentGoal | null>;
  /** A clock the test moves: `sleep` advances it instead of waiting. */
  clock: { at: number; now: () => number; sleep: (ms: number) => Promise<void> };
}

/** A home with a goal in it, and a workspace next to it. */
async function withGoal<T>(spec: GoalSpec, fn: (rig: Rig) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'hmh-goalrun-'));
  const home = join(dir, 'home'), workspace = join(dir, 'ws');
  try {
    const g = await createGoal(home, { outcome: spec.outcome, workspace, verify: spec.verify, budget: spec.budget, watch: spec.watch });
    // a clock the test moves, starting where the real one stands: a heartbeat is about the clock on the wall
    const clock = { at: Date.now(), now: () => clock.at, sleep: async (ms: number) => { clock.at += ms; } };
    return await fn({ home, workspace, id: g.id, goal: () => readGoal(home, g.id), clock });
  } finally { await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
}

test('three sessions towards the goal: the first sets the work up, each after does one feature, and the verification ends it', { timeout: 20_000 }, async () => {
  await withGoal({ outcome: 'the list view paginates', verify: { command: 'npm test', expect: '12 passed' } }, async ({ home, workspace, id, goal, clock }) => {
    const inputs: GoalSessionInput[] = [];
    const checks: string[] = [];
    const script = [() => done('plan written, first feature started', 1_000, 'H1: the list is features.json'), () => done('feature one passes', 2_000, 'H2: feature one done'), () => done('feature two passes', 3_000)];
    const out = await runGoal({
      home, cfg: defaultConfig(), goalId: id, now: clock.now, sleep: clock.sleep,
      // the first session does what an initializer does first of all: it writes the feature list
      runSession: async (input) => { inputs.push(input); if (input.role === 'initializer') await writeFeatureList(workspace); return script[inputs.length - 1]!(); },
      runCommand: async (command) => { checks.push(command); return checks.length === 3 ? { code: 0, output: '12 passed' } : { code: 1, output: '1 failed' }; },
    });
    assert.equal(out!.status, 'done');
    assert.equal(out!.sessions.length, 3);
    assert.deepEqual(out!.sessions.map((s) => [s.index, s.session, s.reason, s.turns, s.tokens]), [[1, 's', 'final', 3, 1_000], [2, 's', 'final', 3, 2_000], [3, 's', 'final', 3, 3_000]]);
    assert.deepEqual(inputs.map((i) => [i.index, i.role]), [[1, 'initializer'], [2, 'developer'], [3, 'developer']]);
    // what each session was asked to do is kept on the goal, for whoever reads it later
    assert.deepEqual(out!.sessions.map((s) => s.role), ['initializer', 'developer', 'developer']);
    // the first session is told the outcome and how completion is checked, and nothing from before
    assert.match(inputs[0]!.header, /OUTCOME - what done means:\nthe list view paginates/);
    assert.match(inputs[0]!.header, /`npm test`, run in the workspace, must exit 0 and print `12 passed`/);
    assert.doesNotMatch(inputs[0]!.header, /HANDOFF FROM THE SESSION BEFORE/);
    assert.equal(inputs[0]!.task, goalTask('initializer'));
    // the second starts from what the first left: its handoff, and how it ended
    assert.match(inputs[1]!.header, /HANDOFF FROM THE SESSION BEFORE:\nH1: the list is features\.json\n\nplan written, first feature started/);
    assert.match(inputs[1]!.header, /- session 2\]/);
    assert.equal(inputs[1]!.task, goalTask('developer'));
    assert.match(inputs[2]!.header, /H2: feature one done\n\nfeature one passes/);
    // the verification ran after every session
    assert.deepEqual(checks, ['npm test', 'npm test', 'npm test']);
    assert.deepEqual(out!.spent, { tokens: 6_000, sessions: 3, minutes: 0 });
    // the last session wrote no handoff of its own: its last words are what the goal carries
    assert.equal(out!.handoff, 'feature two passes');
    assert.deepEqual(out!.log.map((l) => l.event), ['created', 'session', 'verify', 'session', 'verify', 'session', 'verify', 'done']);
    assert.equal(out!.log.at(-1)!.detail, 'verified by `npm test`');
    // and the handoff file in the workspace says the same as the goal
    const file = await readFile(join(workspace, '.hmh/goal', GOAL_HANDOFF_FILE), 'utf8');
    assert.match(file, /^# Handoff of g-[0-9a-f-]+\n\nStatus: done\. 3 session\(s\) so far; the last ended [0-9T:.Z-]+ \(final\)\. Verification: `npm test`\.\n\nfeature two passes\n$/);
    assert.equal((await goal())!.status, 'done');
  });
});

test('an initializer cut off before it wrote the feature list: the next session sets the work up too, and is named so', { timeout: 20_000 }, async () => {
  await withGoal({ outcome: 'the list view paginates', verify: { command: 'npm test', expect: 'ok' } }, async ({ home, workspace, id, clock }) => {
    const inputs: GoalSessionInput[] = [];
    const out = await runGoal({
      home, cfg: defaultConfig(), goalId: id, now: clock.now, sleep: clock.sleep,
      // the first session is cut after one turn, as one stopped at a step nobody could approve is; the session after writes the list, as an initializer does
      runSession: async (input) => {
        inputs.push(input);
        if (input.index === 1) return cutOff;
        if (input.role === 'initializer') await writeFeatureList(workspace);
        return done(`session ${input.index}`, 10);
      },
      runCommand: async () => ({ code: inputs.length >= 3 ? 0 : 1, output: 'ok' }),
    });
    assert.equal(out!.status, 'done');
    assert.deepEqual(inputs.map((i) => [i.index, i.role]), [[1, 'initializer'], [2, 'initializer'], [3, 'developer']]);
    assert.equal(inputs[1]!.task, goalTask('initializer'), 'no list to pick a feature from: it sets the work up again');
    assert.match(inputs[1]!.header, /- session 2, which sets the work up\]/);
    assert.deepEqual(out!.sessions.map((s) => [s.index, s.role]), [[1, 'initializer'], [2, 'initializer'], [3, 'developer']]);
  });
});

test('a feature list left in the workspace by an earlier goal does not keep the first session from setting the work up', { timeout: 20_000 }, async () => {
  await withGoal({ outcome: 'a', verify: { command: 'test', expect: 'ok' } }, async ({ home, workspace, id, clock }) => {
    await writeFeatureList(workspace);
    const roles: string[] = [];
    const out = await runGoal({
      home, cfg: defaultConfig(), goalId: id, now: clock.now, sleep: clock.sleep,
      runSession: async (input) => { roles.push(input.role); return done('done', 10); },
      runCommand: async () => ({ code: 0, output: 'ok' }),
    });
    assert.equal(out!.status, 'done');
    assert.deepEqual(roles, ['initializer']);
  });
});

test('the budget used up fails the goal, and the handoff stays', { timeout: 20_000 }, async () => {
  await withGoal({ outcome: 'a', verify: { command: 'test' }, budget: { sessions: 2 } }, async ({ home, id, clock }) => {
    let n = 0;
    const cap = capped(12);
    const out = await runGoal({
      home, cfg: defaultConfig(), goalId: id, now: clock.now, sleep: clock.sleep, signal: cap.signal,
      runSession: async () => cap.session(() => done(`session ${++n}`, 500, `handoff ${n}`)),
      runCommand: async () => ({ code: 1, output: 'no' }),
    });
    assert.equal(out!.status, 'failed');
    assert.equal(out!.sessions.length, 2, 'no third session: the sessions budget is two');
    assert.equal(out!.handoff, 'handoff 2\n\nsession 2');
    assert.deepEqual([out!.log.at(-2)!.event, out!.log.at(-1)!.event, out!.log.at(-1)!.detail], ['verify', 'failed', 'the sessions budget is used up']);
    assert.equal(out!.spent.sessions, 2);
  });
  await withGoal({ outcome: 'a', verify: { command: 'test' }, budget: { tokens: 700 } }, async ({ home, id, clock }) => {
    // spend is counted after a session, so one may overshoot; the next one does not start
    const cap = capped(12);
    const out = await runGoal({
      home, cfg: defaultConfig(), goalId: id, now: clock.now, sleep: clock.sleep, signal: cap.signal,
      runSession: async () => cap.session(() => done('x', 400)),
      runCommand: async () => ({ code: 1, output: 'no' }),
    });
    assert.equal(out!.status, 'failed');
    assert.equal(out!.spent.tokens, 800);
    assert.equal(out!.sessions.length, 2);
    assert.equal(out!.log.at(-1)!.detail, 'the tokens budget is used up');
  });
});

test('the verification needs what is expected: exit 0 without the expected text is no pass', { timeout: 20_000 }, async () => {
  await withGoal({ outcome: 'a', verify: { command: 'test', expect: 'ok' } }, async ({ home, id, clock }) => {
    const outputs = ['nothing yet', '', 'ok'];
    const out = await runGoal({
      home, cfg: defaultConfig(), goalId: id, now: clock.now, sleep: clock.sleep,
      runSession: async () => done('again'),
      runCommand: async () => ({ code: 0, output: outputs.shift()! }),
    });
    assert.equal(out!.status, 'done');
    assert.equal(out!.sessions.length, 3, 'two sessions passed nothing, the third passed');
    assert.deepEqual(out!.log.filter((l) => l.event === 'verify').map((l) => l.detail), ['failed (exit 0)', 'failed (exit 0)', 'passed']);
  });
});

test('while the runner waits between two looks of a watch, its heartbeat goes on beating', { timeout: 20_000 }, async () => {
  await withGoal({ outcome: 'a', verify: { command: 'test' }, watch: { command: 'git log -1', everyMs: 4_000 } }, async ({ home, id }) => {
    const running = runGoal({
      home, cfg: defaultConfig(), goalId: id,
      runSession: async () => done('x'),
      runCommand: async (command) => (command === 'git log -1' ? { code: 0, output: 'same' } : { code: 1, output: '' }),
    });
    // the first look of the watch has nothing to compare with: a session runs, fails its verification, and the goal rests
    for (const end = Date.now() + 5_000; (await readGoal(home, id))!.status !== 'resting' && Date.now() < end; ) await wait(50);
    assert.equal((await readGoal(home, id))!.status, 'resting');
    // the beat that stands is let grow a second and a half old ...
    let oldest = 0;
    for (const end = Date.now() + 6_000; oldest < 1_500 && Date.now() < end; ) {
      const beat = await readBeat(home, id);
      assert.ok(beat && beat.pid === process.pid, `the beat as read: ${JSON.stringify(beat)}`);
      oldest = Math.max(oldest, beat!.ageMs);
      await wait(50);
    }
    assert.ok(oldest >= 1_500, `the beat never grew older than ${oldest} ms in six seconds`);
    // ... and then a younger one turns up: no session is running, and the runner is there all the same
    let young: number | null = null;
    for (const end = Date.now() + 6_000; young === null && Date.now() < end; ) {
      const beat = await readBeat(home, id);
      assert.ok(beat && beat.pid === process.pid, `the beat as read: ${JSON.stringify(beat)}`);
      if (beat!.ageMs < oldest - 1_000) young = beat!.ageMs;
      await wait(50);
    }
    assert.notEqual(young, null, `no beat younger than ${oldest - 1_000} ms in six seconds: the heartbeat stopped while nothing ran`);
    await updateGoal(home, id, (g) => transitionGoal(g, 'paused', 'the user paused it'));
    assert.equal((await running)!.status, 'paused');
  });
});

test('the handoff file in the workspace is written after every session, not only when the runner leaves', { timeout: 20_000 }, async () => {
  await withGoal({ outcome: 'a', verify: { command: 'test' } }, async ({ home, workspace, id }) => {
    let inSecond!: () => void;
    const secondStarted = new Promise<void>((r) => { inSecond = r; });
    const running = runGoal({
      home, cfg: defaultConfig(), goalId: id,
      runSession: async (input) => { if (input.index === 2) { inSecond(); return hang(input, 5_000); } return done('plan written', 10, 'H1: the list'); },
      runCommand: async () => ({ code: 1, output: '' }),
    });
    await secondStarted;
    // while the second session runs, the file already says what the first left
    assert.match(
      await readFile(join(workspace, '.hmh/goal', GOAL_HANDOFF_FILE), 'utf8'),
      /^# Handoff of g-[0-9a-f-]+\n\nStatus: active\. 1 session\(s\) so far; the last ended [0-9T:.Z-]+ \(final\)\. Verification: `test`\.\n\nH1: the list\n\nplan written\n$/,
    );
    await updateGoal(home, id, (g) => transitionGoal(g, 'paused', 'the user paused it'));
    assert.equal((await running)!.status, 'paused');
  });
});

test('time spent is counted by the clock, rounded to minutes - and a minutes budget ends the goal like any other', { timeout: 20_000 }, async () => {
  await withGoal({ outcome: 'a', verify: { command: 'test' }, budget: { minutes: 5 } }, async ({ home, id, clock }) => {
    const cap = capped(12);
    const out = await runGoal({
      home, cfg: defaultConfig(), goalId: id, now: clock.now, sleep: clock.sleep, signal: cap.signal,
      // each session takes 100 seconds of the clock: a minute and two thirds, rounded to two
      runSession: async (input) => cap.session(() => { clock.at += 100_000; return done(`session ${input.index}`); }),
      runCommand: async () => ({ code: 1, output: '' }),
    });
    assert.equal(out!.status, 'failed');
    assert.equal(out!.sessions.length, 3, 'the budget of five minutes is used up by the third session, not before');
    assert.deepEqual(out!.spent, { tokens: 300, sessions: 3, minutes: 6 });
    assert.equal(out!.log.at(-1)!.detail, 'the minutes budget is used up');
  });
});

test('with no command to check by, the goal waits for the user after a session - and goes on when the user says so', { timeout: 20_000 }, async () => {
  await withGoal({ outcome: 'make it look right' }, async ({ home, id, clock, goal }) => {
    const inputs: GoalSessionInput[] = [];
    const run = () => runGoal({
      home, cfg: defaultConfig(), goalId: id, now: clock.now, sleep: clock.sleep,
      runSession: async (input) => { inputs.push(input); return done(`session ${input.index}`, 10); },
      runCommand: async () => { throw new Error('no command may run for a goal the user checks'); },
    });
    const first = await run();
    assert.equal(first!.status, 'awaiting-user');
    assert.equal(first!.sessions.length, 1);
    assert.match(inputs[0]!.header, /By the user - no command can check this outcome\. Never say the goal is done/);
    assert.equal(first!.log.at(-1)!.detail, 'no command can check this: the user confirms');
    // the runner returns; a resumed goal runs again, and its session is a developer's
    await updateGoal(home, id, (g) => transitionGoal(g, 'active', 'the user says: go on'));
    const second = await run();
    assert.equal(second!.status, 'awaiting-user');
    assert.deepEqual(second!.sessions.map((s: GoalSession) => [s.index, s.text]), [[1, 'session 1'], [2, 'session 2']]);
    assert.equal(second!.handoff, 'session 2');
    // and it is the user who ends it; a runner on a finished goal does nothing
    await updateGoal(home, id, (g) => transitionGoal(g, 'done', 'the user confirms'));
    assert.equal((await run())!.status, 'done');
    assert.equal(inputs.length, 2);
    assert.equal((await goal())!.sessions.length, 2);
  });
});

test('a pause aborts the session in flight, nothing is checked, and the runner leaves the goal paused; a runner started after the resume goes on', { timeout: 20_000 }, async () => {
  await withGoal({ outcome: 'a', verify: { command: 'test' }, budget: { sessions: 3 } }, async ({ home, workspace, id }) => {
    const inputs: GoalSessionInput[] = [];
    let inSecond!: () => void;
    const secondStarted = new Promise<void>((r) => { inSecond = r; });
    let checks = 0;
    const options = {
      home, cfg: defaultConfig(), goalId: id,
      runSession: async (input: GoalSessionInput) => {
        inputs.push(input);
        if (input.index === 1) await writeFeatureList(workspace);
        if (input.index === 2) { inSecond(); return hang(input, 5_000); }
        return done(`session ${input.index}`, 10);
      },
      runCommand: async () => { checks++; return { code: 1, output: 'no' }; },
    };
    const events: GoalEvent[] = [];
    const running = runGoal({ ...options, onEvent: (e) => events.push(e) });
    await secondStarted;
    // another process pauses the goal: the runner sees it at its next look, within one tick
    await updateGoal(home, id, (g) => transitionGoal(g, 'paused', 'the user paused it'));
    const paused = await running;
    assert.equal(paused!.sessions.length, 2);
    assert.equal(paused!.sessions[1]!.reason, 'interrupted');
    assert.equal(paused!.status, 'paused', 'a pause is not written over by the runner');
    assert.equal(checks, 1, 'an interrupted session is not verified');
    assert.equal(await readBeat(home, id), null, 'the runner beat its last on the way out: none sits on a paused goal');
    assert.deepEqual(events.map((e) => e.type), ['session-starts', 'session-ended', 'verify', 'session-starts', 'session-ended', 'paused']);
    // the resume starts a runner again: it goes on with the next session, from what the session before the cut left
    await updateGoal(home, id, (g) => transitionGoal(g, 'active', 'the user resumed it'));
    const out = await runGoal(options);
    assert.deepEqual(out!.sessions.map((s) => [s.index, s.reason]), [[1, 'final'], [2, 'interrupted'], [3, 'final']]);
    assert.equal(inputs[2]!.role, 'developer');
    assert.match(inputs[2]!.header, /HANDOFF FROM THE SESSION BEFORE:\nsession 1\n$/);
    assert.equal(checks, 2, 'the third session was verified; it failed, and the budget of three sessions was used up');
    assert.equal(out!.status, 'failed');
    assert.equal(await readBeat(home, id), null);
  });
});

test('a step nobody can approve ends the session: nothing is checked, the goal waits for the user, and the handoff says where it stopped', { timeout: 20_000 }, async () => {
  await withGoal({ outcome: 'a', verify: { command: 'test' } }, async ({ home, id, clock }) => {
    const inputs: GoalSessionInput[] = [];
    let checks = 0;
    const events: GoalEvent[] = [];
    const options = {
      home, cfg: defaultConfig(), goalId: id, now: clock.now, sleep: clock.sleep,
      runCommand: async () => { checks++; return { code: 0, output: '' }; },
      runSession: async (input: GoalSessionInput, _said: string[], onBlocked: (what: string) => void) => {
        inputs.push(input);
        if (input.index === 1) { onBlocked('run_command {"command":"git push"}'); return hang(input, 5_000); }
        return done('went on without it', 10);
      },
    };
    const first = await runGoal({ ...options, onEvent: (e) => events.push(e) });
    assert.equal(first!.status, 'awaiting-user');
    assert.equal(checks, 0, 'a blocked session is not verified, whatever the command would have said');
    assert.equal(first!.sessions[0]!.reason, 'interrupted');
    assert.deepEqual([first!.log.at(-1)!.event, first!.log.at(-1)!.detail], ['awaiting-user', 'blocked: run_command {"command":"git push"}']);
    assert.deepEqual(events, [
      { type: 'session-starts', index: 1, role: 'initializer', said: 0 },
      { type: 'session-ended', index: 1, reason: 'interrupted', turns: 1, tokens: 1 },
      { type: 'blocked', what: 'run_command {"command":"git push"}' },
    ]);
    // the user resumes: the next session is told where the one before stopped, and goes on
    await updateGoal(home, id, (g) => transitionGoal(g, 'active', 'the user resumed it'));
    const second = await runGoal(options);
    assert.equal(second!.status, 'done');
    assert.equal(checks, 1);
    assert.match(inputs[1]!.header, /HANDOFF FROM THE SESSION BEFORE:\n\[the session before was stopped at run_command \{"command":"git push"\}: it needed approval, and nobody could give it just then\]/);
  });
  // a pause decided while the blocked session ran is not written over by the wait
  await withGoal({ outcome: 'a', verify: { command: 'test' } }, async ({ home, id }) => {
    const out = await runGoal({
      home, cfg: defaultConfig(), goalId: id, runCommand: async () => ({ code: 0, output: '' }),
      runSession: async (input: GoalSessionInput, _said: string[], onBlocked: (what: string) => void) => {
        await updateGoal(home, id, (g) => transitionGoal(g, 'paused', 'the user paused it'));
        onBlocked('write_file {"path":"x"}');
        return hang(input, 5_000);
      },
    });
    assert.equal(out!.status, 'paused');
    assert.ok(!out!.log.some((l) => l.event === 'awaiting-user'));
  });
});

test('a runner on a goal that is paused, or that waits for the user, leaves it as it is and starts no session', { timeout: 20_000 }, async () => {
  await withGoal({ outcome: 'a' }, async ({ home, id, clock }) => {
    let sessions = 0;
    const events: GoalEvent[] = [];
    const run = () => runGoal({ home, cfg: defaultConfig(), goalId: id, now: clock.now, sleep: clock.sleep, onEvent: (e) => events.push(e), runSession: async () => { sessions++; return done('x'); } });
    await updateGoal(home, id, (g) => transitionGoal(g, 'paused', 'the user paused it'));
    const before = (await readGoal(home, id))!;
    assert.equal((await run())!.status, 'paused');
    assert.deepEqual((await readGoal(home, id))!.log, before.log, 'nothing is written to the goal');
    assert.deepEqual(events, [{ type: 'paused' }]);
    await updateGoal(home, id, (g) => { transitionGoal(g, 'active', 'the user resumed it'); transitionGoal(g, 'awaiting-user', 'no command can check this: the user confirms'); });
    assert.equal((await run())!.status, 'awaiting-user');
    assert.deepEqual(events, [{ type: 'paused' }]);
    assert.equal(sessions, 0);
  });
});

test('what the user says is told to the next session, once', { timeout: 20_000 }, async () => {
  await withGoal({ outcome: 'a', verify: { command: 'test' } }, async ({ home, id, clock }) => {
    await sayToGoal(home, id, 'keep the old route working');
    const inputs: GoalSessionInput[] = [];
    const out = await runGoal({
      home, cfg: defaultConfig(), goalId: id, now: clock.now, sleep: clock.sleep,
      runSession: async (input) => { inputs.push(input); return done('ok'); },
      runCommand: async () => ({ code: inputs.length === 2 ? 0 : 1, output: '' }),
    });
    assert.equal(out!.status, 'done');
    assert.match(inputs[0]!.header, /THE USER SAID, since the session before:\n- keep the old route working/);
    assert.doesNotMatch(inputs[1]!.header, /THE USER SAID/);
  });
});

test('with a watch, nothing runs between two checks of the command; a change starts a session', { timeout: 20_000 }, async () => {
  await withGoal({ outcome: 'a', verify: { command: 'test' }, watch: { command: 'git log -1', everyMs: 60_000 } }, async ({ home, id, clock }) => {
    const seen: string[] = [];
    const outputs = ['a', 'a', 'b'];
    let sessions = 0;
    const t0 = clock.at;
    const out = await runGoal({
      home, cfg: defaultConfig(), goalId: id, now: clock.now, sleep: clock.sleep,
      runSession: async () => { sessions++; return done(`session ${sessions}`, 10); },
      runCommand: async (command) => {
        seen.push(command);
        return command === 'git log -1' ? { code: 0, output: outputs.shift()! } : { code: sessions >= 2 ? 0 : 1, output: '' };
      },
    });
    assert.equal(out!.status, 'done');
    assert.equal(sessions, 2);
    // the first check has nothing to compare with, and starts a session; then the runner waits a whole interval for each look
    assert.deepEqual(seen, ['git log -1', 'test', 'git log -1', 'git log -1', 'test']);
    assert.equal(clock.at - t0, 2 * 60_000);
    assert.equal(out!.watch!.last, '0\nb');
    assert.deepEqual(out!.log.map((l) => [l.event, l.detail]).filter(([e]) => ['watch', 'resting', 'active'].includes(e!)), [
      ['watch', 'changed (exit 0)'],
      ['resting', 'waiting for the watched command to change'],
      ['watch', 'unchanged'],
      ['watch', 'changed (exit 0)'],
      ['active', 'the watched command changed'],
    ]);
  });
});

test('a runner on a goal another runner works on throws, and touches nothing', { timeout: 20_000 }, async () => {
  await withGoal({ outcome: 'a', verify: { command: 'test' } }, async ({ home, id, clock, goal }) => {
    const before = await goal();
    await writeBeat(home, id, 4242, new Date(clock.at));
    await assert.rejects(
      runGoal({ home, cfg: defaultConfig(), goalId: id, now: clock.now, sleep: clock.sleep, runSession: async () => done('never') }),
      /another runner is working on g-[0-9a-f-]+ \(pid 4242\)/,
    );
    assert.deepEqual(await goal(), before);
    assert.deepEqual(await readBeat(home, id, clock.at), { pid: 4242, ageMs: 0 }, "the other runner's heartbeat is left standing");
  });
});

test('a runner that finds a heartbeat written after its own gives way: the session is cut and recorded, nothing is decided, and the heartbeat is left standing', { timeout: 20_000 }, async () => {
  await withGoal({ outcome: 'a', verify: { command: 'test' } }, async ({ home, id, goal }) => {
    let inSession!: () => void;
    const started = new Promise<void>((r) => { inSession = r; });
    let checks = 0;
    const running = runGoal({ home, cfg: defaultConfig(), goalId: id, runSession: async (i) => { inSession(); return hang(i, 5_000); }, runCommand: async () => { checks++; return { code: 0, output: '' }; } });
    await started;
    // a second runner started within a second of this one and beat after it
    await writeBeat(home, id, 4242);
    await assert.rejects(running, /another runner is working on g-[0-9a-f-]+ \(pid 4242\)/);
    const out = (await goal())!;
    assert.equal(out!.status, 'active', 'the goal is left to the other runner as it stood');
    assert.deepEqual(out!.sessions.map((s) => [s.index, s.reason]), [[1, 'interrupted']]);
    assert.equal(checks, 0, 'nothing is verified by a runner that gave way');
    assert.equal((await readBeat(home, id))?.pid, 4242, 'the heartbeat on the floor is the other runner\'s');
  });
});

test('a goal deleted while a session runs ends the run with nothing', { timeout: 20_000 }, async () => {
  await withGoal({ outcome: 'a', verify: { command: 'test' } }, async ({ home, id }) => {
    let inSession!: () => void;
    const started = new Promise<void>((r) => { inSession = r; });
    const running = runGoal({ home, cfg: defaultConfig(), goalId: id, runSession: async (i) => { inSession(); return hang(i, 5_000); }, runCommand: async () => ({ code: 1, output: '' }) });
    await started;
    await deleteGoal(home, id);
    assert.equal(await running, null);
  });
});

test('a runner stopped by its own signal records the session cut and leaves the goal as it is', { timeout: 20_000 }, async () => {
  await withGoal({ outcome: 'a', verify: { command: 'test' } }, async ({ home, id, goal }) => {
    const stop = new AbortController();
    let inSession!: () => void;
    const started = new Promise<void>((r) => { inSession = r; });
    const running = runGoal({ home, cfg: defaultConfig(), goalId: id, signal: stop.signal, runSession: async (i) => { inSession(); return hang(i, 5_000); }, runCommand: async () => ({ code: 1, output: '' }) });
    await started;
    stop.abort();
    const out = await running;
    assert.equal(out!.status, 'active', 'stopping the runner is not the goal failing');
    assert.equal(out!.sessions.length, 1);
    assert.equal(out!.sessions[0]!.reason, 'interrupted');
    assert.equal((await goal())!.handoff, null, 'a cut session leaves no handoff');
  });
});

test('a session that throws is recorded as an error, and one that says nothing leaves the handoff that stood', { timeout: 20_000 }, async () => {
  await withGoal({ outcome: 'a', verify: { command: 'test' } }, async ({ home, id, clock }) => {
    let n = 0;
    const out = await runGoal({
      home, cfg: defaultConfig(), goalId: id, now: clock.now, sleep: clock.sleep,
      runSession: async () => {
        n++;
        if (n === 1) throw new Error('provider down');
        if (n === 2) return { sessionId: 's', reason: 'idle', turns: 2, tokens: 5, text: '', handoff: null };
        return done('third');
      },
      runCommand: async () => ({ code: n === 3 ? 0 : 1, output: '' }),
    });
    assert.equal(out!.status, 'done');
    assert.deepEqual(out!.sessions.map((s) => [s.reason, s.session, s.tokens]), [['error', '', 0], ['idle', 's', 5], ['final', 's', 100]]);
    assert.equal(out!.sessions[0]!.text, 'Error: provider down');
    assert.equal(out!.handoff, 'third');
  });
});

test('sessions in a row that cannot run leave the goal waiting for the user instead of a tight loop; once what was down is back, a runner goes on', { timeout: 20_000 }, async () => {
  await withGoal({ outcome: 'a', verify: { command: 'test' } }, async ({ home, id, clock }) => {
    let down = true;
    let checks = 0;
    const cap = capped(12);
    const events: GoalEvent[] = [];
    const options = {
      home, cfg: defaultConfig(), goalId: id, now: clock.now, sleep: clock.sleep, signal: cap.signal,
      runCommand: async () => { checks++; return { code: 0, output: '' }; },
      runSession: async () => cap.session(() => { if (down) throw new Error('provider down'); return done('back'); }),
    };
    const out = await runGoal({ ...options, onEvent: (e) => events.push(e) });
    assert.equal(out!.status, 'awaiting-user');
    assert.deepEqual(out!.sessions.map((s) => s.reason), ['error', 'error', 'error'], 'the third is the last');
    assert.equal(out!.log.at(-1)!.detail, '3 sessions in a row failed to run: Error: provider down');
    assert.deepEqual(events.at(-1), { type: 'session-failed', count: 3, error: 'Error: provider down' });
    assert.equal(checks, 0, 'nothing is verified while nothing ran');
    // the provider is back: the next runner goes on, and the count starts again
    down = false;
    await updateGoal(home, id, (g) => transitionGoal(g, 'active', 'the user resumes it'));
    const again = await runGoal(options);
    assert.equal(again!.status, 'done');
    assert.deepEqual(again!.sessions.map((s) => s.reason), ['error', 'error', 'error', 'final']);
  });
  // two in a row are retried: it is the third that waits
  await withGoal({ outcome: 'a', verify: { command: 'test' } }, async ({ home, id, clock }) => {
    let n = 0;
    const cap = capped(12);
    const out = await runGoal({
      home, cfg: defaultConfig(), goalId: id, now: clock.now, sleep: clock.sleep, signal: cap.signal,
      runSession: async () => cap.session(() => { n++; if (n <= 2) throw new Error('provider down'); return done('back'); }),
      runCommand: async () => ({ code: 0, output: '' }),
    });
    assert.equal(out!.status, 'done');
    assert.deepEqual(out!.sessions.map((s) => s.reason), ['error', 'error', 'final']);
  });
});

test('the header says what a session needs', () => {
  const g = {
    v: 1, id: 'g-20261215-150000-abcd', created: 'x', updated: 'x', outcome: 'paginate', constraints: ['no new dependencies', 'keep the API'],
    verify: { command: 'npm test', expect: 'ok', byUser: false }, budget: { sessions: 4, tokens: 9_000 }, spent: { tokens: 1_200, sessions: 1, minutes: 3 },
    status: 'active', sessions: [], handoff: 'do feature two', watch: null, nextCheckAt: null, workspace: 'G:/w', log: [],
  } as PersistentGoal;
  const header = goalHeader(g, 2, ['also the docs']);
  for (const part of [
    '[persistent goal g-20261215-150000-abcd - session 2]\n', 'OUTCOME - what done means:\npaginate', 'CONSTRAINTS:\n- no new dependencies\n- keep the API',
    'HOW COMPLETION IS CHECKED:\n`npm test`, run in the workspace, must exit 0 and print `ok`. It runs after every session.',
    'BUDGET: 9000 tokens, 4 sessions, time unlimited. Spent so far: 1200 tokens in 1 session(s), 3 minute(s).',
    'under .hmh/goal/ in the workspace: features.json', 'HANDOFF FROM THE SESSION BEFORE:\ndo feature two', 'THE USER SAID, since the session before:\n- also the docs',
  ]) assert.ok(header.includes(part), part);
  // the first session is named as the one that sets the work up - and so is any other session that does
  assert.match(goalHeader({ ...g, handoff: null }, 1), /- session 1, which sets the work up\]/);
  assert.match(goalHeader({ ...g, handoff: null }, 2, [], true), /- session 2, which sets the work up\]/);
  // whatever the grant covers, what leaves the machine is the user's to ask for
  assert.match(header, /- keep the API\n\nWHAT STAYS WITH THE USER:\nCommit in the workspace as the work goes, where the project uses git\. Never push, publish, or send anything off the machine unless the outcome or a constraint says so - that is for the user to ask for\.\n\nHOW COMPLETION IS CHECKED:/);
  assert.match(goalHeader({ ...g, budget: {}, verify: { byUser: true } }, 3), /BUDGET: tokens unlimited, sessions unlimited, time unlimited\. Spent so far: 1200 tokens in 1 session\(s\), 3 minute\(s\)\./);
  // the tasks: one to set up, one to do a feature
  assert.match(goalTask('initializer'), /\.hmh\/goal\/features\.json/);
  assert.match(goalTask('initializer'), /init\.sh/);
  assert.match(goalTask('developer'), /Pick the first feature whose `passes` is false/);
  assert.doesNotMatch(goalTask('developer'), /init\.sh` at the root/);
  assert.equal(GOAL_TICK_MS, 1_000);
});
