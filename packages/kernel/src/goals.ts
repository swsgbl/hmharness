/**
 * @hmharness/kernel - goals
 *
 * A persistent goal outlives the session that started it. HMH_HOME/goals/<id>.json
 * holds the outcome sought, its constraints, how completion is verified, a
 * budget, what was spent, one record per session that ran towards it, and the
 * handoff the last session left. A runner process works towards it one session
 * at a time; other processes read the file and change its status (pause,
 * resume). All IO is plain readFile/writeFile - a missing or corrupt file reads
 * as absent and never throws.
 *
 * The session goal of goals.json (one string per session) is a different thing
 * and stays what it is.
 */
import { appendFile, mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

export type GoalStatus = 'active' | 'paused' | 'resting' | 'done' | 'failed' | 'awaiting-user';

export interface GoalVerify {
  /** A command, run in the workspace: exit code 0 passes, and with `expect` its output must contain that text. */
  command?: string;
  expect?: string;
  /** Nobody can check by command: the user confirms. Such a goal never says it is done on its own. */
  byUser: boolean;
}

export interface GoalBudget { tokens?: number; sessions?: number; minutes?: number }
export interface GoalSpent { tokens: number; sessions: number; minutes: number }

/** What a session was asked to do: set the work up, or do one feature. */
export type GoalRole = 'initializer' | 'developer';

/** One session that ran towards the goal. */
export interface GoalSession {
  index: number;
  /** The hmh session: its log is under sessions/. */
  session: string;
  started: string;
  ended: string;
  /** Why the loop stopped (the kernel's own reason). */
  reason: string;
  turns: number;
  tokens: number;
  /** What the session said last, bounded. */
  text: string;
  /** Kept since 2026-12-16. A record from before has none: its role was its index, the first session being the one that set the work up. */
  role?: GoalRole;
}

export interface GoalLogLine { time: string; event: string; detail?: string }

export interface PersistentGoal {
  v: 1;
  id: string;
  created: string;
  updated: string;
  /** The outcome sought. It is the first prompt of every session and the test of completion. */
  outcome: string;
  constraints: string[];
  verify: GoalVerify;
  budget: GoalBudget;
  spent: GoalSpent;
  status: GoalStatus;
  sessions: GoalSession[];
  /** What the last session left for the next one: the handoff its context manager wrote, and how the session ended. */
  handoff: string | null;
  /** With a watch: between two checks of the command no session runs. */
  watch: { command: string; everyMs: number; last: string | null } | null;
  nextCheckAt: string | null;
  /** Where the sessions run. */
  workspace: string;
  log: GoalLogLine[];
}

/** What a goal keeps in its workspace, under GOAL_DIR_IN_WORKSPACE: the model keeps the first two, the runner writes the third. */
export const GOAL_DIR_IN_WORKSPACE = '.hmh/goal';
export const GOAL_FEATURES_FILE = 'features.json';
export const GOAL_PROGRESS_FILE = 'progress.md';
export const GOAL_HANDOFF_FILE = 'handoff.md';

/** Status changes. Done is the end. A goal that failed - its budget used up, the only way it fails - may go on: whoever resumes it looks at the budget first (the runner before every session, the command line before it starts one). */
const NEXT: Record<GoalStatus, readonly GoalStatus[]> = {
  active: ['paused', 'resting', 'done', 'failed', 'awaiting-user'],
  paused: ['active', 'failed', 'done'],
  resting: ['active', 'paused', 'done', 'failed'],
  'awaiting-user': ['active', 'done', 'failed'],
  done: [],
  failed: ['active'],
};

export const GOAL_OUTCOME_MAX = 4_000;
export const GOAL_CONSTRAINT_MAX = 1_000;
export const GOAL_TEXT_MAX = 4_000;
export const GOAL_HANDOFF_MAX = 20_000;
const LOG_MAX = 200;
const ID_SHAPE = /^g-\d{8}-\d{6}-[0-9a-f]{4}$/;

const goalsDir = (home: string) => join(home, 'goals');
const goalFile = (home: string, id: string) => join(goalsDir(home), `${id}.json`);
const beatFile = (home: string, id: string) => join(goalsDir(home), `${id}.beat`);
const inboxFile = (home: string, id: string) => join(goalsDir(home), `${id}.inbox`);

const clip = (text: string, max: number): string => (text.length > max ? text.slice(0, max) : text);
const positive = (n: unknown): number | undefined => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.floor(n) : undefined);

/** A goal's id: the time it was made and four hex digits, so that it sorts and cannot be mistaken for a path. */
export function newGoalId(now: Date = new Date()): string {
  const p = (n: number, w: number): string => String(n).padStart(w, '0');
  const stamp = `${p(now.getFullYear(), 4)}${p(now.getMonth() + 1, 2)}${p(now.getDate(), 2)}-${p(now.getHours(), 2)}${p(now.getMinutes(), 2)}${p(now.getSeconds(), 2)}`;
  return `g-${stamp}-${randomBytes(2).toString('hex')}`;
}

const isGoalId = (id: string): boolean => ID_SHAPE.test(id);

function shape(goal: unknown): goal is PersistentGoal {
  if (!goal || typeof goal !== 'object') return false;
  const g = goal as Record<string, unknown>;
  return g.v === 1 && typeof g.id === 'string' && isGoalId(g.id) && typeof g.outcome === 'string'
    && Array.isArray(g.constraints) && Array.isArray(g.sessions) && Array.isArray(g.log)
    && typeof g.status === 'string' && g.status in NEXT && typeof g.workspace === 'string'
    && !!g.verify && typeof g.verify === 'object' && !!g.spent && typeof g.spent === 'object';
}

/** How many times a change is re-made after the goal changed underneath it. */
const WRITE_ROUNDS = 5;
/** How long a read or a write refused for a moment is tried again, in all: a virus scanner or a search indexer holding the file passes, and then the operation goes through. Until 2026-12-16 it was eight tries - about 1.4 seconds - and on a slow machine a hold of 0.7 seconds outlived it (one run of CI failed on the test that holds a file). */
const WRITE_PATIENCE_MS = 5_000;
let patienceMs = WRITE_PATIENCE_MS;

/** For the tests: a shorter patience, and the standard one again with null. Returns what stood before. */
export function setGoalWritePatienceForTests(ms: number | null): number {
  const before = patienceMs;
  patienceMs = ms ?? WRITE_PATIENCE_MS;
  return before;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
/** The backoff after the `attempt`-th refusal: 50 ms more each time, up to 350. */
const backoff = (attempt: number): number => Math.min(50 * (attempt + 1), 350);

/** The file's text, or null when it cannot be read - after a moment's refusal has been given time to pass, for a file being replaced this very instant reads as held. */
async function readText(file: string): Promise<string | null> {
  const until = Date.now() + patienceMs;
  for (let attempt = 0; ; attempt++) {
    try { return await readFile(file, 'utf8'); } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      const wait = backoff(attempt);
      if (Date.now() + wait > until || (code !== 'EPERM' && code !== 'EBUSY')) return null;
      await sleep(wait);
    }
  }
}

/**
 * Write through a temporary file and a rename, so that a reader never sees
 * half a goal. On Windows the rename fails for a moment while another program
 * holds the file being replaced - a virus scanner looking at what was just
 * written, a search indexer, a reader of a moment ago. Such a moment passes,
 * and the write is tried again for as long as WRITE_PATIENCE_MS; anything
 * else, or a hold that does not end, is thrown as it was.
 *
 * With `before`, the write lands only while the file still reads as it did
 * when the change was made: the runner recording a session and the user
 * pausing it may write within the same moment, and one must never land over
 * the other. False says it changed underneath, and the change is to be made
 * again, on top of what stands.
 */
async function writeAtomic(file: string, text: string, before?: string): Promise<boolean> {
  const tmp = `${file}.${process.pid}.${randomBytes(3).toString('hex')}.tmp`;
  await writeFile(tmp, text, 'utf8');
  try {
    const until = Date.now() + patienceMs;
    for (let attempt = 0; ; attempt++) {
      // null here is a file that cannot be read at all: not the one this change was made from
      if (before !== undefined && (await readText(file)) !== before) return false;
      try {
        await rename(tmp, file);
        return true;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        const wait = backoff(attempt);
        if (Date.now() + wait > until || (code !== 'EPERM' && code !== 'EBUSY')) throw err;
        await sleep(wait);
      }
    }
  } finally {
    await unlink(tmp).catch(() => { /* landed, or nothing to clean up */ });
  }
}

async function ensureDir(home: string): Promise<void> {
  await mkdir(goalsDir(home), { recursive: true });
}

export interface NewGoal {
  outcome: string;
  workspace: string;
  constraints?: string[];
  /** A command that exits 0 (and prints `expect`) once the outcome holds. Left out: the user confirms. */
  verify?: { command: string; expect?: string };
  budget?: GoalBudget;
  watch?: { command: string; everyMs: number };
}

/** A goal as it starts: active, nothing spent, no session yet. */
export function makeGoal(input: NewGoal, now: Date = new Date()): PersistentGoal {
  const time = now.toISOString();
  return {
    v: 1,
    id: newGoalId(now),
    created: time,
    updated: time,
    outcome: clip(input.outcome.trim(), GOAL_OUTCOME_MAX),
    constraints: (input.constraints ?? []).map((c) => clip(c.trim(), GOAL_CONSTRAINT_MAX)).filter(Boolean),
    verify: input.verify?.command
      ? { command: input.verify.command, ...(input.verify.expect ? { expect: input.verify.expect } : {}), byUser: false }
      : { byUser: true },
    budget: {
      ...(positive(input.budget?.tokens) ? { tokens: positive(input.budget!.tokens) } : {}),
      ...(positive(input.budget?.sessions) ? { sessions: positive(input.budget!.sessions) } : {}),
      ...(positive(input.budget?.minutes) ? { minutes: positive(input.budget!.minutes) } : {}),
    },
    spent: { tokens: 0, sessions: 0, minutes: 0 },
    status: 'active',
    sessions: [],
    handoff: null,
    watch: input.watch?.command && positive(input.watch.everyMs) ? { command: input.watch.command, everyMs: positive(input.watch.everyMs)!, last: null } : null,
    nextCheckAt: null,
    workspace: input.workspace,
    log: [{ time, event: 'created', detail: clip(input.outcome.trim(), 200) }],
  };
}

/** Write a new goal. Fails when the outcome is empty - there is nothing to work towards. */
export async function createGoal(home: string, input: NewGoal): Promise<PersistentGoal> {
  if (!input.outcome.trim()) throw new Error('a goal needs an outcome');
  const goal = makeGoal(input);
  await ensureDir(home);
  await writeAtomic(goalFile(home, goal.id), JSON.stringify(goal, null, 2) + '\n');
  return goal;
}

/** The goal as it stands on disk, with the very text it was read from. */
async function loadGoal(home: string, id: string): Promise<{ raw: string; goal: PersistentGoal } | null> {
  if (!isGoalId(id)) return null;
  const raw = await readText(goalFile(home, id));
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return shape(parsed) ? { raw, goal: parsed } : null;
  } catch { return null; }
}

/** One goal by id; null when there is none, or its file cannot be read as a goal. */
export async function readGoal(home: string, id: string): Promise<PersistentGoal | null> {
  return (await loadGoal(home, id))?.goal ?? null;
}

/** Every goal, newest first. Files that are not goals are not listed. */
export async function listGoals(home: string): Promise<PersistentGoal[]> {
  let names: string[] = [];
  try { names = await readdir(goalsDir(home)); } catch { return []; }
  const goals = await Promise.all(names.filter((n) => n.endsWith('.json') && isGoalId(n.slice(0, -5))).map((n) => readGoal(home, n.slice(0, -5))));
  return goals.filter((g): g is PersistentGoal => g !== null).sort((a, b) => b.id.localeCompare(a.id));
}

/**
 * Read the goal as it is on disk, change it, write it back - the one way a
 * goal is changed, so that what another process set in between is never
 * written over: the write lands only while the file reads as it did when the
 * change was made, and otherwise the change is made again, on top of what
 * stands. So `patch` is a function of the goal it is given, and may be asked
 * for it more than once. Null when there is no such goal.
 */
export async function updateGoal(home: string, id: string, patch: (goal: PersistentGoal) => void): Promise<PersistentGoal | null> {
  for (let round = 0; ; round++) {
    const loaded = await loadGoal(home, id);
    if (!loaded) return null;
    patch(loaded.goal);
    loaded.goal.updated = new Date().toISOString();
    loaded.goal.log = loaded.goal.log.slice(-LOG_MAX);
    if (await writeAtomic(goalFile(home, id), JSON.stringify(loaded.goal, null, 2) + '\n', loaded.raw)) return loaded.goal;
    if (round >= WRITE_ROUNDS - 1) throw new Error(`the goal ${id} kept changing while it was being written`);
  }
}

export async function deleteGoal(home: string, id: string): Promise<void> {
  if (!isGoalId(id)) return;
  for (const file of [goalFile(home, id), beatFile(home, id), inboxFile(home, id)]) {
    try { await unlink(file); } catch { /* gone already */ }
  }
}

/** One line on the goal's record. */
export function logGoal(goal: PersistentGoal, event: string, detail?: string, now: Date = new Date()): void {
  goal.log.push({ time: now.toISOString(), event, ...(detail ? { detail: clip(detail, 400) } : {}) });
  goal.log = goal.log.slice(-LOG_MAX);
}

export function canTransitionGoal(from: GoalStatus, to: GoalStatus): boolean {
  return NEXT[from].includes(to);
}

/** Change the status, if that change is allowed; otherwise throw, and change nothing. */
export function transitionGoal(goal: PersistentGoal, to: GoalStatus, detail?: string, now: Date = new Date()): void {
  if (goal.status === to) return;
  if (!canTransitionGoal(goal.status, to)) throw new Error(`a goal that is ${goal.status} cannot become ${to}`);
  goal.status = to;
  logGoal(goal, to, detail, now);
}

/** The first budget that is used up, or null while every one has room. */
export function exhaustedBudget(goal: PersistentGoal): 'tokens' | 'sessions' | 'minutes' | null {
  if (goal.budget.tokens !== undefined && goal.spent.tokens >= goal.budget.tokens) return 'tokens';
  if (goal.budget.sessions !== undefined && goal.spent.sessions >= goal.budget.sessions) return 'sessions';
  if (goal.budget.minutes !== undefined && goal.spent.minutes >= goal.budget.minutes) return 'minutes';
  return null;
}

/** The runner's heartbeat: a separate small file, so that a runner saying it is alive never writes over the goal. */
export async function writeBeat(home: string, id: string, pid: number = process.pid, now: Date = new Date()): Promise<void> {
  if (!isGoalId(id)) return;
  try { await ensureDir(home); await writeAtomic(beatFile(home, id), `${pid} ${now.toISOString()}\n`); } catch { /* liveness is best-effort */ }
}

/** The runner that beat last, and how long ago; null when none beat within `maxAgeMs`. */
export async function readBeat(home: string, id: string, nowMs: number = Date.now(), maxAgeMs = 5_000): Promise<{ pid: number; ageMs: number } | null> {
  if (!isGoalId(id)) return null;
  try {
    const m = /^(\d+) (\S+)\s*$/.exec(await readFile(beatFile(home, id), 'utf8'));
    const at = m ? Date.parse(m[2]!) : NaN;
    if (!m || !Number.isFinite(at)) return null;
    const ageMs = nowMs - at;
    return ageMs <= maxAgeMs ? { pid: Number(m[1]), ageMs } : null;
  } catch {
    return null;
  }
}

export async function clearBeat(home: string, id: string): Promise<void> {
  if (!isGoalId(id)) return;
  try { await unlink(beatFile(home, id)); } catch { /* none */ }
}

/** A message for the session that runs next: appended to the goal's inbox, which the runner drains. */
export async function sayToGoal(home: string, id: string, text: string): Promise<void> {
  if (!isGoalId(id) || !text.trim()) return;
  await ensureDir(home);
  await appendFile(inboxFile(home, id), JSON.stringify({ time: new Date().toISOString(), text: clip(text.trim(), GOAL_CONSTRAINT_MAX) }) + '\n', 'utf8');
}

/** Take everything said since the last look. The inbox is swapped out under its name first and read after, so a message appended meanwhile goes to a new file and waits for the next look instead of being lost. */
export async function drainInbox(home: string, id: string): Promise<string[]> {
  if (!isGoalId(id)) return [];
  const mine = `${inboxFile(home, id)}.${process.pid}.reading`;
  try { await rename(inboxFile(home, id), mine); } catch { return []; }
  let raw: string;
  try { raw = await readFile(mine, 'utf8'); } catch { return []; } finally {
    try { await unlink(mine); } catch { /* already gone */ }
  }
  return raw.split('\n').filter(Boolean).flatMap((line) => {
    try {
      const p = JSON.parse(line) as { text?: unknown };
      return typeof p.text === 'string' && p.text ? [p.text] : [];
    } catch { return []; }
  });
}
