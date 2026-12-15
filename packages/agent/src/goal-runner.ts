/**
 * @hmharness/agent - goal-runner
 *
 * Works towards a persistent goal (kernel/goals.ts) one session at a time.
 * A session is one ordinary run - the same tools, the same approvals, a fresh
 * context - told the outcome, the constraints, the handoff the session before
 * left, and what the user has said since. After it, the verification command
 * decides: passed, the goal is done; not passed and the budget has room, the
 * next session starts; the budget used up, the goal fails and the handoff
 * stays. With no command to check by, the goal waits for the user.
 *
 * The first session sets the work up (the feature list, the progress file,
 * init.sh, a first commit); every session after does one feature and verifies
 * it. What other processes decide while a session runs is honoured: a pause
 * cuts the session, and the runner leaves - no process sits on a goal that
 * waits; a resume starts a runner again.
 *
 * A step that needs approval and nobody can give it is where a session stops:
 * told "declined", a model looks for other ways and spends the goal on them.
 * The goal then waits for the user, saying which step it stopped at.
 *
 * Sessions always run with the second context manager: a session that
 * outgrows its window hands off what matters, and that handoff is what the
 * next session starts from.
 */
import { exec } from 'node:child_process';
import { access, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  GOAL_DIR_IN_WORKSPACE, GOAL_FEATURES_FILE, GOAL_HANDOFF_FILE, GOAL_HANDOFF_MAX, GOAL_PROGRESS_FILE, GOAL_TEXT_MAX,
  clearBeat, drainInbox, exhaustedBudget, logGoal, readBeat, readGoal, transitionGoal, updateGoal, writeBeat,
  type GoalRole, type HmhConfig, type PersistentGoal,
} from '@hmharness/kernel';
import { nativeRegistry, runAgentTask } from './runner.ts';

/** How often the runner looks at the goal and the inbox, while it waits and while a session runs. */
export const GOAL_TICK_MS = 1_000;
/** The heartbeat is written on every look while a session runs, and this often while none does: a runner may rest for days on a watch. */
const IDLE_BEAT_MS = 2_000;
/** Sessions in a row that could not run before the goal waits for the user. */
const ERROR_SESSIONS_MAX = 3;
const COMMAND_TIMEOUT_MS = 300_000;
const OUTPUT_MAX = 4_000;

export type { GoalRole };

export interface GoalSessionInput {
  goal: PersistentGoal;
  /** 1 for the first session. */
  index: number;
  /** What the session is asked to do. The first session sets the work up - and so does the first one to find no feature list, whatever its number. */
  role: GoalRole;
  /** The task of the session. */
  task: string;
  /** What rides in front of the task: the outcome, the constraints, the handoff, what the user said. */
  header: string;
  /** Aborted when the goal is paused, ended or deleted while the session runs, or when a step is blocked. */
  signal: AbortSignal;
}

export interface GoalSessionResult {
  /** The hmh session: its log is under sessions/. Empty when the session never started. */
  sessionId: string;
  /** Why the session stopped (the kernel's own reason; 'error' when it threw). */
  reason: string;
  turns: number;
  tokens: number;
  text: string;
  /** What the session's context manager wrote for whoever continues. */
  handoff: string | null;
}

/** What the runner has to report, in the order it happens. The words are the caller's: a terminal, a log file and a web page each say them their own way. */
export type GoalEvent =
  | { type: 'session-starts'; index: number; role: GoalRole; said: number }
  | { type: 'session-ended'; index: number; reason: string; turns: number; tokens: number }
  | { type: 'verify'; passed: boolean; code: number }
  /** A step of the session needed approval and nobody could give it: the session was cut, and the goal waits for the user. */
  | { type: 'blocked'; what: string }
  | { type: 'watch-changed'; code: number }
  | { type: 'budget-spent'; which: 'tokens' | 'sessions' | 'minutes' }
  /** No command can check the outcome: after a session the goal waits for the user. */
  | { type: 'waits-for-user' }
  /** Sessions in a row could not even run - a provider that is down, a home without a key. After the third the goal waits, instead of a tight loop. */
  | { type: 'session-failed'; count: number; error: string }
  /** The goal was paused while the runner was there. */
  | { type: 'paused' };

export interface GoalCommandResult { code: number; output: string }

export interface GoalRunOptions {
  home: string;
  cfg: HmhConfig;
  goalId: string;
  /** Approve every action of the sessions. Without it an unattended goal whose config asks before risky tools stops at the first step nobody approves. */
  yes?: boolean;
  /** Stops the runner itself: the session in flight is aborted and recorded, and the goal keeps its status. */
  signal?: AbortSignal;
  onEvent?: (event: GoalEvent) => void;
  /** Test seams: the default runs a real agent session, and a command in the workspace. */
  runSession?: (input: GoalSessionInput, said: string[], onBlocked: (what: string) => void) => Promise<GoalSessionResult>;
  runCommand?: (command: string, cwd: string) => Promise<GoalCommandResult>;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}\n…[cut: ${text.length} chars in all]` : text);
const stoppedNote = (what: string): string => `[the session before was stopped at ${what}: it needed approval, and nobody could give it just then]`;

/** What a session is told first, ahead of its task. */
export function goalHeader(goal: PersistentGoal, index: number, said: readonly string[] = [], setsUp = index === 1): string {
  const b = goal.budget;
  const budget = [
    b.tokens ? `${b.tokens} tokens` : 'tokens unlimited',
    b.sessions ? `${b.sessions} sessions` : 'sessions unlimited',
    b.minutes ? `${b.minutes} minutes of sessions` : 'time unlimited',
  ].join(', ');
  const check = goal.verify.byUser
    ? 'By the user - no command can check this outcome. Never say the goal is done: do the work, leave it in a state the user can check, and stop.'
    : `\`${goal.verify.command}\`, run in the workspace, must exit 0${goal.verify.expect ? ` and print \`${goal.verify.expect}\`` : ''}. It runs after every session.`;
  return [
    `[persistent goal ${goal.id} - session ${index}${setsUp ? ', which sets the work up' : ''}]`,
    '',
    'OUTCOME - what done means:',
    goal.outcome,
    '',
    ...(goal.constraints.length ? ['CONSTRAINTS:', ...goal.constraints.map((c) => `- ${c}`), ''] : []),
    // the session may have a grant for every command it asks for: what leaves the machine is still not its call
    'WHAT STAYS WITH THE USER:',
    'Commit in the workspace as the work goes, where the project uses git. Never push, publish, or send anything off the machine unless the outcome or a constraint says so - that is for the user to ask for.',
    '',
    'HOW COMPLETION IS CHECKED:',
    check,
    '',
    `BUDGET: ${budget}. Spent so far: ${goal.spent.tokens} tokens in ${goal.spent.sessions} session(s), ${goal.spent.minutes} minute(s).`,
    '',
    `FILES OF THE GOAL, under ${GOAL_DIR_IN_WORKSPACE}/ in the workspace: ${GOAL_FEATURES_FILE} (the feature list), ${GOAL_PROGRESS_FILE} (what is done, how it was verified, what is next) and ${GOAL_HANDOFF_FILE} (what the session before left - the same text as below). Keep the first two current. They belong to the goal and not to the project: leave that directory out of commits.`,
    '',
    ...(goal.handoff ? ['HANDOFF FROM THE SESSION BEFORE:', goal.handoff, ''] : []),
    ...(said.length ? ['THE USER SAID, since the session before:', ...said.map((s) => `- ${s}`), ''] : []),
  ].join('\n');
}

/** The task of a session: the first one sets the work up, every one after does one feature. */
export function goalTask(role: GoalRole): string {
  const dir = GOAL_DIR_IN_WORKSPACE;
  const tail = 'Leave the work in a clean state as you go - this session can be cut short at any point.';
  return role === 'initializer'
    ? [
      'Start the work towards this goal. The sessions after this one continue it, each with a fresh context and one feature at a time; this one sets that up.',
      '',
      '1. Look at the workspace as it is: what is there, how it is built, how its tests run. If the project uses git, commit what stands before changing anything, so that the work after has a base.',
      `2. Write \`${dir}/${GOAL_FEATURES_FILE}\`: a JSON array of features, each {"id": "...", "title": "...", "steps": ["the end-to-end check that proves it"], "passes": false} - ordered so that each can be done and verified on its own, and so that all of them together are the outcome. If the outcome is one change rather than a list, make it one entry whose steps check that change end to end.`,
      `3. Write \`${dir}/${GOAL_PROGRESS_FILE}\`: what is done, how each step was verified, what is next.`,
      '4. Write `init.sh` at the root of the workspace: how the project is started and how its tests are run - one command each, so that a fresh session needs nothing else.',
      "5. Make the first commit (where the project uses git; the goal's own directory stays out of it).",
      '6. If there is room left in this session, do the first feature the way the sessions after will: one feature, verified exactly as its steps say, its `passes` set to true only then, committed, progress updated.',
      '',
      `${tail} End by saying what the next session should do first.`,
    ].join('\n')
    : [
      'Continue the work towards this goal. Do ONE feature in this session, the way every session does:',
      '',
      `1. Read \`${dir}/${GOAL_PROGRESS_FILE}\`, \`${dir}/${GOAL_FEATURES_FILE}\` and the git log. Start the project as \`init.sh\` says and run its basic end-to-end check once, so that you know the state you are continuing from.`,
      '2. Pick the first feature whose `passes` is false. Do it. Verify it end to end, exactly as its steps say - by running them, not by reading the code. Only then set its `passes` to true; change nothing else in the list.',
      `3. Commit, and update \`${dir}/${GOAL_PROGRESS_FILE}\`: what is done, how it was verified, what is next.`,
      '',
      `${tail} When the verification command passes, or when nothing is left to do, say so and stop; otherwise end by saying what the next session should do first.`,
    ].join('\n');
}

const sleepDefault = (ms: number, signal?: AbortSignal): Promise<void> => new Promise((resolve) => {
  if (signal?.aborted) { resolve(); return; }
  const stop = (): void => { clearTimeout(t); resolve(); };
  const t = setTimeout(() => { signal?.removeEventListener('abort', stop); resolve(); }, ms);
  signal?.addEventListener('abort', stop, { once: true });
});

/** A command in a directory: its exit code and its output (stderr included), bounded. */
function execIn(command: string, cwd: string): Promise<GoalCommandResult> {
  return new Promise((resolve) => {
    try {
      exec(command, { cwd, timeout: COMMAND_TIMEOUT_MS, windowsHide: true, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' }, (err, stdout, stderr) => {
        const e = err as (Error & { code?: number | string; killed?: boolean }) | null;
        resolve({
          code: e ? (typeof e.code === 'number' ? e.code : 1) : 0,
          output: `${stdout}${stderr ? `\n[stderr]\n${stderr}` : ''}${e?.killed ? '\n(timed out)' : ''}`.slice(0, OUTPUT_MAX),
        });
      });
    } catch (err) {
      resolve({ code: 1, output: String(err).slice(0, OUTPUT_MAX) });
    }
  });
}

/** One real agent session, in the goal's workspace: the header in front of the task, the goal's context management, and what the user says while it runs entering it at its next turn. A step nobody approves ends it. */
async function agentSession(opts: GoalRunOptions, input: GoalSessionInput, pending: string[], onBlocked: (what: string) => void): Promise<GoalSessionResult> {
  const controller = new AbortController();
  input.signal.addEventListener('abort', () => controller.abort(), { once: true });
  const cfg: HmhConfig = { ...opts.cfg, contextManager: { mode: 'v2', ...(opts.cfg.contextManager?.mode === 'v2' ? opts.cfg.contextManager : {}) } };
  const result = await runAgentTask({
    task: input.task,
    registry: nativeRegistry(0, { workspaceRoot: input.goal.workspace }),
    cfg,
    ctx: { cwd: input.goal.workspace, home: opts.home },
    yes: opts.yes,
    // the header is not conversation: it rides in front of the task, and is not replayed into a thread
    resumeMessages: [{ role: 'system', content: input.header }],
    goal: null,
    signal: controller.signal,
    inject: { poll: () => pending.splice(0).map((text) => ({ text })) },
    events: { onApproval: (name, args, granted) => { if (!granted) onBlocked(`${name} ${JSON.stringify(args).slice(0, 160)}`); } },
  });
  return {
    sessionId: result.sessionId,
    reason: result.reason,
    turns: result.turns,
    tokens: result.usage.promptTokens + result.usage.completionTokens,
    text: result.text,
    handoff: result.handoff ?? null,
  };
}

/** The goal's handoff file in the workspace: what the next session - or the user - reads first. Best-effort: the goal file holds the same text. */
async function writeHandoffFile(goal: PersistentGoal): Promise<void> {
  if (!goal.handoff) return;
  const last = goal.sessions.at(-1);
  try {
    const dir = join(goal.workspace, GOAL_DIR_IN_WORKSPACE);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, GOAL_HANDOFF_FILE), `# Handoff of ${goal.id}\n\nStatus: ${goal.status}. ${goal.sessions.length} session(s) so far; the last ended ${last?.ended ?? 'never'} (${last?.reason ?? 'no session'}). Verification: ${goal.verify.byUser ? 'by the user' : `\`${goal.verify.command}\``}.\n\n${goal.handoff}\n`, 'utf8');
  } catch { /* the workspace may be read-only or gone */ }
}

/**
 * Is the feature list in the workspace? The sessions after the first work down
 * it, so the first session to find none sets the work up, whatever its number.
 * An initializer that is cut short leaves none: on 2026-12-16 the session after
 * it was a developer with nothing to pick, and did everything at once.
 */
async function featureListThere(goal: PersistentGoal): Promise<boolean> {
  try { await access(join(goal.workspace, GOAL_DIR_IN_WORKSPACE, GOAL_FEATURES_FILE)); return true; } catch { return false; }
}

/**
 * Run towards the goal until it is done, fails, waits for the user, is paused, or the runner is stopped.
 * Returns the goal as it stands, or null when there is no such goal. Throws when another runner is working on it.
 */
export async function runGoal(opts: GoalRunOptions): Promise<PersistentGoal | null> {
  const { home } = opts;
  const id = opts.goalId;
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? sleepDefault;
  const runCommand = opts.runCommand ?? execIn;
  const iso = (ms: number): string => new Date(ms).toISOString();
  const emit = (event: GoalEvent): void => { opts.onEvent?.(event); };
  // on the way out the handoff file says the status the goal ended in; after a session it said the one it had then
  const leave = async (goal: PersistentGoal | null): Promise<PersistentGoal | null> => { if (goal) await writeHandoffFile(goal); return goal; };

  const first = await readGoal(home, id);
  if (!first) return null;
  // two runners on one goal would interleave their sessions, and two may start within a second of each other. The heartbeat says who is there, and is looked at before every beat of this one's: a beat by another runner means it wrote after this one did, and the runner that wrote last stays. So this one gives way at its next look, and a beat goes stale by itself five seconds after a runner dies
  const another = (pid: number): Error => new Error(`another runner is working on ${id} (pid ${pid})`);
  const other = await readBeat(home, id);
  if (other && other.pid !== process.pid) throw another(other.pid);

  // the session in flight; what the user said while it runs (for its next turn) and between sessions (for the next one)
  let live: AbortController | null = null;
  let said: string[] = [];
  const pending: string[] = [];
  let gone = false;
  let evicted = 0;
  let failedRuns = 0;
  let beatAt = 0;
  const runSession = opts.runSession ?? ((input: GoalSessionInput, _said: string[], onBlocked: (what: string) => void) => agentSession(opts, input, pending, onBlocked));
  // the runner itself stopped: the session in flight is cut too, and recorded as interrupted
  const stop = (): void => { live?.abort(); };
  opts.signal?.addEventListener('abort', stop, { once: true });
  const look = async (): Promise<void> => {
    const beat = await readBeat(home, id);
    if (beat && beat.pid !== process.pid) { evicted = beat.pid; live?.abort(); return; }
    // the heartbeat is about the clock on the wall, not about the runner's own
    if (live || Date.now() - beatAt >= IDLE_BEAT_MS) {
      await writeBeat(home, id, process.pid);
      beatAt = Date.now();
    }
    const got = await drainInbox(home, id);
    if (live) pending.push(...got); else said.push(...got);
    const disk = await readGoal(home, id);
    // deleted, paused or ended while a session runs: the session is cut, and recorded as interrupted
    if (!disk || (disk.status !== 'active' && disk.status !== 'resting')) { gone = !disk; live?.abort(); }
  };
  const ticker = setInterval(() => { void look(); }, GOAL_TICK_MS);
  await look();
  if (evicted) throw another(evicted);

  try {
    while (true) {
      if (evicted) throw another(evicted);
      if (gone || opts.signal?.aborted) break;
      const goal = await readGoal(home, id);
      if (!goal) return null;
      if (goal.status === 'done' || goal.status === 'failed') return leave(goal);
      // paused, or waiting for the user: nothing runs until another process says otherwise, and no runner waits for it
      if (goal.status === 'paused') { emit({ type: 'paused' }); return leave(goal); }
      if (goal.status === 'awaiting-user') return leave(goal);

      // with a watch, nothing runs between two checks of the command
      if (goal.watch) {
        const due = goal.nextCheckAt ? Date.parse(goal.nextCheckAt) : 0;
        if (now() < due) { await sleep(Math.max(1, Math.min(GOAL_TICK_MS, due - now())), opts.signal); continue; }
        const seen = await runCommand(goal.watch.command, goal.workspace);
        const signature = `${seen.code}\n${seen.output}`;
        if (signature === goal.watch.last) {
          await updateGoal(home, id, (g) => { g.nextCheckAt = iso(now() + g.watch!.everyMs); logGoal(g, 'watch', 'unchanged'); });
          continue;
        }
        emit({ type: 'watch-changed', code: seen.code });
        const woke = await updateGoal(home, id, (g) => {
          g.watch!.last = signature;
          g.nextCheckAt = iso(now() + g.watch!.everyMs);
          logGoal(g, 'watch', `changed (exit ${seen.code})`);
          if (g.status === 'resting') transitionGoal(g, 'active', 'the watched command changed');
        });
        if (!woke || woke.status !== 'active') continue;
      }

      const ready = await readGoal(home, id);
      if (!ready) return null;
      if (ready.status !== 'active') continue;
      const out = exhaustedBudget(ready);
      if (out) {
        emit({ type: 'budget-spent', which: out });
        return leave(await updateGoal(home, id, (g) => { transitionGoal(g, 'failed', `the ${out} budget is used up`); }));
      }

      // one session
      said.push(...await drainInbox(home, id));
      const index = ready.sessions.length + 1;
      // the first session sets the work up, and so does the first one to find no feature list
      const role: GoalRole = index === 1 || !(await featureListThere(ready)) ? 'initializer' : 'developer';
      let blocked: string | null = null;
      live = new AbortController();
      const t0 = now();
      emit({ type: 'session-starts', index, role, said: said.length });
      let result: GoalSessionResult;
      try {
        result = await runSession(
          { goal: ready, index, role, task: goalTask(role), header: goalHeader(ready, index, said, role === 'initializer'), signal: live.signal },
          said,
          (what) => { blocked ??= what; live?.abort(); },
        );
      } catch (err) {
        result = { sessionId: '', reason: 'error', turns: 0, tokens: 0, text: String(err), handoff: null };
      }
      live = null;
      said = [];
      const minutes = Math.max(0, Math.round((now() - t0) / 60_000));
      // what the session left: the handoff of its context manager, where it was stopped if it was, and how it ended
      const left = [result.handoff, ...(blocked ? [stoppedNote(blocked)] : []), result.text].filter(Boolean).join('\n\n') || null;
      const cut = result.reason === 'interrupted' || result.reason === 'error';
      const recorded = await updateGoal(home, id, (g) => {
        g.sessions.push({ index, role, session: result.sessionId, started: iso(t0), ended: iso(now()), reason: result.reason, turns: result.turns, tokens: result.tokens, text: clip(result.text, GOAL_TEXT_MAX) });
        g.spent.tokens += result.tokens;
        g.spent.sessions += 1;
        g.spent.minutes += minutes;
        if (left) g.handoff = clip(left, GOAL_HANDOFF_MAX);
        logGoal(g, 'session', `#${index} ${role}: ${result.reason}, ${result.turns} turns, ${result.tokens} tokens`);
        if (g.watch) g.nextCheckAt = iso(now() + g.watch.everyMs);
      });
      if (!recorded) return null;
      await writeHandoffFile(recorded);
      emit({ type: 'session-ended', index, reason: result.reason, turns: result.turns, tokens: result.tokens });
      // another runner took the goal while this session ran: nothing more is decided here
      if (evicted) throw another(evicted);

      // a step nobody could approve: nothing is checked, and the goal waits for the user - unless they decided something else while the session ran
      if (blocked && !opts.signal?.aborted) {
        const latest = await readGoal(home, id);
        if (!latest) return null;
        emit({ type: 'blocked', what: blocked });
        if (latest.status !== 'active') return leave(latest);
        return leave(await updateGoal(home, id, (g) => { if (g.status === 'active') transitionGoal(g, 'awaiting-user', `blocked: ${blocked}`); }));
      }
      // sessions in a row that could not even run - a provider that is down, a home without a key - are not retried in a tight loop: after the third the goal waits for the user
      failedRuns = result.reason === 'error' ? failedRuns + 1 : 0;
      if (failedRuns >= ERROR_SESSIONS_MAX && !opts.signal?.aborted) {
        const latest = await readGoal(home, id);
        if (!latest) return null;
        const why = `${failedRuns} sessions in a row failed to run: ${result.text.slice(0, 200)}`;
        emit({ type: 'session-failed', count: failedRuns, error: result.text.slice(0, 200) });
        return leave(await updateGoal(home, id, (g) => { if (g.status === 'active') transitionGoal(g, 'awaiting-user', why); }));
      }
      // cut short - paused, deleted, or the runner itself stopped: nothing is checked and nothing starts
      if (cut || opts.signal?.aborted) continue;

      // what other processes decided while the session ran comes first
      const latest = await readGoal(home, id);
      if (!latest) return null;
      if (latest.status !== 'active') continue;
      if (latest.verify.byUser) {
        emit({ type: 'waits-for-user' });
        return leave(await updateGoal(home, id, (g) => { if (g.status === 'active') transitionGoal(g, 'awaiting-user', 'no command can check this: the user confirms'); }));
      }
      const check = await runCommand(latest.verify.command!, latest.workspace);
      const passed = check.code === 0 && (!latest.verify.expect || check.output.includes(latest.verify.expect));
      emit({ type: 'verify', passed, code: check.code });
      if (passed) {
        return leave(await updateGoal(home, id, (g) => { logGoal(g, 'verify', 'passed'); if (g.status === 'active') transitionGoal(g, 'done', `verified by \`${g.verify.command}\``); }));
      }
      await updateGoal(home, id, (g) => {
        logGoal(g, 'verify', `failed (exit ${check.code})`);
        // with a watch, the next session waits for the command to change
        if (g.watch && g.status === 'active') transitionGoal(g, 'resting', 'waiting for the watched command to change');
      });
    }
    return leave(await readGoal(home, id));
  } finally {
    clearInterval(ticker);
    opts.signal?.removeEventListener('abort', stop);
    live?.abort();
    // the heartbeat left standing after a give-way is the other runner's
    if (!evicted) await clearBeat(home, id);
  }
}
