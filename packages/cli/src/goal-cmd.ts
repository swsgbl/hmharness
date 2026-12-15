/**
 * @hmharness/cli - `hmh goal`
 *
 * Persistent goals from the command line: start one and a runner works
 * towards it in the background, session after session; see where it stands,
 * talk to it, pause it, end it. The work is @hmharness/agent's (`runGoal`) and
 * the kernel's (the goal's record); this file is the command line around them
 * - options in, text out - so that both can be tested without starting the CLI.
 *
 * Two things are the command line's own. The background runner is this same
 * CLI started again, detached (`hmh goal run <id>`), its milestones going to
 * HMH_HOME/goals/<id>.log. And whether a runner is there is read from the
 * heartbeat the runner writes - twice, a moment apart, before "none" is
 * believed: a heartbeat is replaced on every beat, and one read can catch the
 * moment between two.
 */
import { spawn } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';
import { stat, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  GOAL_CONSTRAINT_MAX, GOAL_OUTCOME_MAX, canTransitionGoal, createGoal, deleteGoal, exhaustedBudget, listGoals, logGoal, readBeat, readGoal,
  sayToGoal, transitionGoal, updateGoal,
  type GoalBudget, type GoalSession, type GoalStatus, type HmhConfig, type PersistentGoal,
} from '@hmharness/kernel';
import { runGoal, type GoalEvent, type GoalRole, type GoalRunOptions, type Locale } from '@hmharness/agent';
import { daemonCwd } from './daemon-cwd.ts';

export const GOAL_USAGE = [
  'usage: hmh goal start "<outcome>" [--workspace=<dir>] [--constraint="<text>"]... [--verify=<command> --expect=<text>]',
  '                [--max-tokens=N] [--max-sessions=N] [--max-minutes=N] [--watch=<command> --every=<minutes>] [--yes]',
  '       hmh goal [status] [<id>] | list',
  '       hmh goal run <id> [--yes] | resume <id> [--yes]',
  '       hmh goal say <id> "<text>" | pause <id> | done <id> | log <id> [-n N]',
  '       hmh goal edit <id> [--outcome=<text>] [--constraint=<text>]... [--verify=<command> --expect=<text> | --no-verify]',
  '                [--max-tokens=N] [--max-sessions=N] [--max-minutes=N] [--watch=<command> --every=<minutes> | --no-watch]',
  '       hmh goal clear <id> | clear --ended',
].join('\n');

/** Every word the command says, in one language. */
export interface GoalTexts {
  unknownCommand: (got: string) => string;
  unknownOption: (got: string) => string;
  valueMissing: (option: string) => string;
  badNumber: (option: string, got: string) => string;
  oneOf: (a: string, b: string) => string;
  noSuchGoal: (id: string) => string;
  statusName: (status: GoalStatus) => string;
  roleName: (role: GoalRole) => string;
  reasonName: (reason: string) => string;
  budgetName: (which: 'tokens' | 'sessions' | 'minutes') => string;
  // start
  outcomeMissing: string;
  badWorkspace: (dir: string) => string;
  watchNeedsEvery: string;
  everyNeedsWatch: string;
  everyTooShort: string;
  expectNeedsVerify: string;
  created: (id: string) => string;
  started: (id: string, pid: number, log: string) => string;
  noYesHint: (id: string) => string;
  howTo: (id: string) => string;
  // start, run, resume
  runnerAlive: (id: string, pid: number) => string;
  endedAlready: (id: string, status: string) => string;
  budgetUsedUp: (id: string, which: string) => string;
  foreground: (id: string) => string;
  goalDone: (id: string) => string;
  goalFailed: (id: string) => string;
  goalWaits: (id: string) => string;
  goalPaused: (id: string) => string;
  runnerStopped: (id: string) => string;
  // the runner's milestones
  evSessionStarts: (index: number, role: string, said: number) => string;
  evSessionEnded: (index: number, reason: string, turns: number, tokens: number) => string;
  evVerifyPassed: string;
  evVerifyFailed: (code: number) => string;
  evBlocked: (what: string) => string;
  evWatchChanged: (code: number) => string;
  evBudget: (which: string) => string;
  evWaits: string;
  evSessionFailed: (count: number, error: string) => string;
  evPaused: string;
  // say, pause, done
  textMissing: string;
  saidLive: (id: string) => string;
  saidIdle: (id: string) => string;
  paused: (id: string) => string;
  cannot: (id: string, status: string, verb: string) => string;
  verbPause: string;
  verbMarkDone: string;
  verbSay: string;
  doneByUser: (id: string) => string;
  // edit
  editNothing: string;
  editWhileRunning: (id: string, pid: number) => string;
  edited: (id: string, what: string[]) => string;
  editName: (what: string) => string;
  // clear
  clearWhileRunning: (id: string, pid: number) => string;
  clearNothing: string;
  nothingToClear: string;
  clearedOne: (id: string) => string;
  clearedMany: (n: number) => string;
  // status, list, log
  noGoals: string;
  count: (n: number) => string;
  listLine: (id: string, status: string, live: string, sessions: number, tokens: number, outcome: string) => string;
  runnerLive: (pid: number) => string;
  runnerNone: string;
  outcomeLabel: string;
  constraintsLabel: string;
  checkLabel: string;
  byUser: string;
  checkCommand: (command: string, expect: string | undefined) => string;
  budgetLabel: string;
  budgetPart: (spent: number, limit: number | undefined, what: string) => string;
  workspaceLabel: string;
  watchLine: (command: string, everyMs: number) => string;
  sessionsLabel: string;
  sessionLine: (s: GoalSession, index: number, role: string, status: string, started: string, ended: string) => string;
  handoffLabel: string;
  logName: (event: string) => string;
}

const num = (n: number): string => n.toLocaleString('en-US');
const clip = (text: string, max: number): string => (text.length > max ? text.slice(0, max) : text);
const oneLine = (text: string, max = 120): string => text.replace(/\s+/g, ' ').trim().slice(0, max);
/** Every line moved in by `by`, except the empty ones: an empty line stays empty. */
const indent = (text: string, by: string): string => text.split('\n').map((l) => (l ? `${by}${l}` : l)).join('\n');

/** How long between two looks of a watch, in round units: minutes from a minute up, seconds below. */
const span = (everyMs: number, minute: string, second: string): string => (everyMs >= 60_000 ? `${Math.round(everyMs / 6_000) / 10} ${minute} ` : `${everyMs / 1_000} ${second} `);

const zh: GoalTexts = {
  unknownCommand: (got) => `hmh: 不认识的 goal 命令 "${got}"\n${GOAL_USAGE}`,
  unknownOption: (got) => `hmh: 不认识的选项 ${got}\n${GOAL_USAGE}`,
  valueMissing: (option) => `hmh: ${option} 后面要跟一个值\n${GOAL_USAGE}`,
  badNumber: (option, got) => `hmh: ${option} 要一个正数，收到的是 "${got}"`,
  oneOf: (a, b) => `hmh: ${a} 和 ${b} 只能给一个`,
  noSuchGoal: (id) => `hmh: 没有这个目标：${id}`,
  statusName: (s) => ({ active: '进行中', paused: '已暂停', resting: '看护中', done: '已完成', failed: '失败', 'awaiting-user': '等待使用者' })[s],
  roleName: (r) => (r === 'initializer' ? '搭底子' : '做一个功能'),
  reasonName: (r) => (({ final: '模型收尾', interrupted: '被打断', idle: '空转停下', error: '出错', timeout: '超时' }) as Record<string, string>)[r] ?? r,
  budgetName: (w) => ({ tokens: '令牌', sessions: '会话', minutes: '时间' })[w],
  outcomeMissing: 'hmh goal start 要先说清要做成的结果：hmh goal start "<结果>"',
  badWorkspace: (dir) => `hmh: 工作目录不存在：${dir}`,
  watchNeedsEvery: 'hmh: --watch 要和 --every 一起给（多少分钟看一次）',
  everyNeedsWatch: 'hmh: --every 要和 --watch 一起给',
  everyTooShort: 'hmh: --every 至少 0.02（一秒）',
  expectNeedsVerify: 'hmh: --expect 跟着 --verify 一起给',
  created: (id) => `目标 ${id} 已建立`,
  started: (id, pid, log) => `运行器已在后台启动 (pid ${pid})，过程记录写在 ${log}`,
  noYesHint: (id) => `没有 --yes：会话里遇到需要批准的命令或写文件，目标会停下来等你（hmh goal status ${id} 看是哪一步；hmh goal resume ${id} --yes 接着做）。`,
  howTo: (id) => `看进度 hmh goal status ${id} · 带话 hmh goal say ${id} "…" · 暂停 hmh goal pause ${id}`,
  runnerAlive: (id, pid) => `${id} 已有运行器在跑 (pid ${pid})`,
  endedAlready: (id, status) => `hmh: ${id} 的状态是「${status}」，不能再继续`,
  budgetUsedUp: (id, which) => `hmh: ${id} 的${which}预算已经用完。要继续，先加预算：hmh goal edit ${id} --max-tokens=N（或 --max-sessions=N、--max-minutes=N），再 hmh goal resume ${id}`,
  foreground: (id) => `在前台跑 ${id}（Ctrl+C 停下运行器，目标保持现状）`,
  goalDone: (id) => `目标 ${id} 完成。`,
  goalFailed: (id) => `目标 ${id} 停下：预算用完。要继续就先加预算（hmh goal edit ${id} --max-tokens=N 等），再 hmh goal resume ${id}`,
  goalWaits: (id) => `目标 ${id} 在等你：hmh goal status ${id} 看它停在哪。带话 hmh goal say ${id} "…"；接着做 hmh goal resume ${id}；够了 hmh goal done ${id}`,
  goalPaused: (id) => `目标 ${id} 已暂停。接着做：hmh goal resume ${id}`,
  runnerStopped: (id) => `运行器停了，目标 ${id} 仍是进行中。接着做：hmh goal resume ${id}`,
  evSessionStarts: (index, role, said) => `第 ${index} 次会话开始（${role}）${said ? `，带 ${said} 句使用者的话` : ''}`,
  evSessionEnded: (index, reason, turns, tokens) => `第 ${index} 次会话结束：${reason}，${num(turns)} 轮，${num(tokens)} 令牌`,
  evVerifyPassed: '验收通过',
  evVerifyFailed: (code) => `验收没过（命令退出码 ${code}）`,
  evBlocked: (what) => `有一步没人能批准，会话停在这里：${what}`,
  evWatchChanged: (code) => `看护的命令有了变化（退出码 ${code}），开下一次会话`,
  evBudget: (which) => `${which}预算用完`,
  evWaits: '这个目标没有验收命令：做完一段，等使用者确认',
  evSessionFailed: (count, error) => `连续 ${count} 次会话没跑起来，目标等使用者：${error}`,
  evPaused: '目标被暂停，运行器退出',
  textMissing: 'hmh goal say 要带一句话：hmh goal say <id> "<要说的话>"',
  saidLive: (id) => `已带到 ${id}：正在跑的会话下一轮就能看到`,
  saidIdle: (id) => `已记在 ${id} 名下，下一次会话开始时带上。现在没有运行器在跑：hmh goal resume ${id} 接着做`,
  paused: (id) => `${id} 已暂停：在跑的会话会停下，运行器随之退出。接着做：hmh goal resume ${id}`,
  cannot: (id, status, verb) => `hmh: ${id} 的状态是「${status}」，不能${verb}`,
  verbPause: '再暂停',
  verbMarkDone: '再标为完成',
  verbSay: '带话',
  doneByUser: (id) => `${id} 已标为完成：在跑的会话会停下，运行器随之退出`,
  editNothing: 'hmh goal edit 至少改一样：--outcome / --constraint / --verify / --expect / --max-tokens / --max-sessions / --max-minutes / --watch / --every，或 --no-verify / --no-watch',
  editWhileRunning: (id, pid) => `hmh: ${id} 有运行器在跑 (pid ${pid})：先暂停（hmh goal pause ${id}）再改`,
  edited: (id, what) => `${id} 已改：${what.join('、')}`,
  editName: (w) => (({ outcome: '要做的结果', constraints: '约束', verify: '验收命令', budget: '预算', watch: '看护' }) as Record<string, string>)[w] ?? w,
  clearWhileRunning: (id, pid) => `hmh: ${id} 有运行器在跑 (pid ${pid})：先暂停或标为完成，再清除`,
  clearNothing: 'hmh goal clear 要么给一个目标，要么 --ended（清除所有已结束的目标）',
  nothingToClear: '没有已结束的目标可清除',
  clearedOne: (id) => `${id} 已清除（工作区里的文件不动）`,
  clearedMany: (n) => `已清除 ${n} 个已结束的目标`,
  noGoals: '还没有目标。hmh goal start "<要做成的结果>" 开始一个',
  count: (n) => `${n} 个目标`,
  listLine: (id, status, live, sessions, tokens, outcome) => `${id} | ${status}${live ? ` ${live}` : ''} | ${sessions} 次会话 | ${num(tokens)} 令牌 | ${outcome}`,
  runnerLive: (pid) => `(运行器 ${pid})`,
  runnerNone: '没有运行器在跑',
  outcomeLabel: '要做成的',
  constraintsLabel: '约束',
  checkLabel: '怎么算完成',
  byUser: '由使用者确认（没有能用命令检查的验收条件）',
  checkCommand: (command, expect) => `\`${command}\` 退出 0${expect ? `，且输出里有 "${expect}"` : ''}`,
  budgetLabel: '预算（已用 / 上限）',
  budgetPart: (spent, limit, what) => `${num(spent)} / ${limit === undefined ? '不限' : num(limit)} ${what}`,
  workspaceLabel: '工作区',
  watchLine: (command, everyMs) => `看护：每 ${span(everyMs, '分钟', '秒')}跑一次 \`${command}\`，它的输出变了才开下一次会话`,
  sessionsLabel: '会话',
  sessionLine: (s, index, role, status, started, ended) => `第 ${index} 次（${role}）：${status}，${num(s.turns)} 轮，${num(s.tokens)} 令牌，${started} → ${ended}${s.text ? `\n${oneLine(s.text)}` : ''}`,
  handoffLabel: '上次交接（下一次会话从这里接上）',
  logName: (e) => (({ created: '建立', session: '会话', verify: '验收', watch: '看护', edited: '修改', active: '继续', paused: '暂停', resting: '转入看护', 'awaiting-user': '等待使用者', done: '完成', failed: '失败' }) as Record<string, string>)[e] ?? e,
};

const en: GoalTexts = {
  unknownCommand: (got) => `hmh: unknown goal command "${got}"\n${GOAL_USAGE}`,
  unknownOption: (got) => `hmh: unknown option ${got}\n${GOAL_USAGE}`,
  valueMissing: (option) => `hmh: ${option} needs a value\n${GOAL_USAGE}`,
  badNumber: (option, got) => `hmh: ${option} takes a positive number, got "${got}"`,
  oneOf: (a, b) => `hmh: ${a} and ${b} cannot both be given`,
  noSuchGoal: (id) => `hmh: no such goal: ${id}`,
  statusName: (s) => ({ active: 'active', paused: 'paused', resting: 'watching', done: 'done', failed: 'failed', 'awaiting-user': 'waiting for you' })[s],
  roleName: (r) => (r === 'initializer' ? 'sets the work up' : 'does one feature'),
  reasonName: (r) => r,
  budgetName: (w) => ({ tokens: 'token', sessions: 'session', minutes: 'time' })[w],
  outcomeMissing: 'hmh goal start needs the outcome first: hmh goal start "<what done means>"',
  badWorkspace: (dir) => `hmh: the workspace is not a directory: ${dir}`,
  watchNeedsEvery: 'hmh: --watch comes with --every (how many minutes between two looks)',
  everyNeedsWatch: 'hmh: --every comes with --watch',
  everyTooShort: 'hmh: --every is at least 0.02 (one second)',
  expectNeedsVerify: 'hmh: --expect comes with --verify',
  created: (id) => `goal ${id} created`,
  started: (id, pid, log) => `runner started in the background (pid ${pid}); what it reports goes to ${log}`,
  noYesHint: (id) => `without --yes: at the first command or write that needs approval the goal stops and waits for you (hmh goal status ${id} says which; hmh goal resume ${id} --yes goes on).`,
  howTo: (id) => `where it stands: hmh goal status ${id} · say something: hmh goal say ${id} "..." · pause: hmh goal pause ${id}`,
  runnerAlive: (id, pid) => `${id} already has a runner (pid ${pid})`,
  endedAlready: (id, status) => `hmh: ${id} is ${status}; it does not go on`,
  budgetUsedUp: (id, which) => `hmh: the ${which} budget of ${id} is used up. To go on, raise it first: hmh goal edit ${id} --max-tokens=N (or --max-sessions=N, --max-minutes=N), then hmh goal resume ${id}`,
  foreground: (id) => `running ${id} here (Ctrl+C stops the runner; the goal keeps its status)`,
  goalDone: (id) => `goal ${id} is done.`,
  goalFailed: (id) => `goal ${id} stopped: the budget is used up. To go on, raise it first (hmh goal edit ${id} --max-tokens=N, ...), then hmh goal resume ${id}`,
  goalWaits: (id) => `goal ${id} waits for you: hmh goal status ${id} says where it stopped. Say something: hmh goal say ${id} "..."; go on: hmh goal resume ${id}; enough: hmh goal done ${id}`,
  goalPaused: (id) => `goal ${id} is paused. Go on: hmh goal resume ${id}`,
  runnerStopped: (id) => `the runner stopped; goal ${id} is still active. Go on: hmh goal resume ${id}`,
  evSessionStarts: (index, role, said) => `session ${index} starts (${role})${said ? `, with ${said} message(s) from the user` : ''}`,
  evSessionEnded: (index, reason, turns, tokens) => `session ${index} ended: ${reason}, ${num(turns)} turns, ${num(tokens)} tokens`,
  evVerifyPassed: 'verification passed',
  evVerifyFailed: (code) => `verification failed (exit ${code})`,
  evBlocked: (what) => `a step nobody could approve: the session stopped at ${what}`,
  evWatchChanged: (code) => `the watched command changed (exit ${code}): a session starts`,
  evBudget: (which) => `the ${which} budget is used up`,
  evWaits: 'no command can check this goal: it waits for the user after a session',
  evSessionFailed: (count, error) => `${count} sessions in a row could not run; the goal waits for the user: ${error}`,
  evPaused: 'the goal was paused; the runner leaves',
  textMissing: 'hmh goal say needs the words: hmh goal say <id> "<text>"',
  saidLive: (id) => `said to ${id}: the session running sees it at its next turn`,
  saidIdle: (id) => `queued for ${id}: its next session starts with it. No runner is there now: hmh goal resume ${id} goes on`,
  paused: (id) => `${id} is paused: the session running is cut, and the runner leaves. Go on: hmh goal resume ${id}`,
  cannot: (id, status, verb) => `hmh: ${id} is ${status}; it cannot ${verb}`,
  verbPause: 'be paused again',
  verbMarkDone: 'be marked done',
  verbSay: 'take a message',
  doneByUser: (id) => `${id} is marked done: the session running is cut, and the runner leaves`,
  editNothing: 'hmh goal edit changes at least one thing: --outcome / --constraint / --verify / --expect / --max-tokens / --max-sessions / --max-minutes / --watch / --every, or --no-verify / --no-watch',
  editWhileRunning: (id, pid) => `hmh: ${id} has a runner (pid ${pid}): pause it first (hmh goal pause ${id}), then edit`,
  edited: (id, what) => `${id} changed: ${what.join(', ')}`,
  editName: (w) => w,
  clearWhileRunning: (id, pid) => `hmh: ${id} has a runner (pid ${pid}): pause it or mark it done before clearing it`,
  clearNothing: 'hmh goal clear takes a goal, or --ended (every goal that ended)',
  nothingToClear: 'no ended goal to clear',
  clearedOne: (id) => `${id} cleared (what it wrote in the workspace stays)`,
  clearedMany: (n) => `${n} ended goal(s) cleared`,
  noGoals: 'no goals yet. hmh goal start "<what done means>" starts one',
  count: (n) => `${n} goal(s)`,
  listLine: (id, status, live, sessions, tokens, outcome) => `${id} | ${status}${live ? ` ${live}` : ''} | ${sessions} session(s) | ${num(tokens)} tokens | ${outcome}`,
  runnerLive: (pid) => `(runner ${pid})`,
  runnerNone: 'no runner',
  outcomeLabel: 'outcome',
  constraintsLabel: 'constraints',
  checkLabel: 'checked by',
  byUser: 'the user (no command can check this outcome)',
  checkCommand: (command, expect) => `\`${command}\` exits 0${expect ? ` and prints "${expect}"` : ''}`,
  budgetLabel: 'budget (spent / limit)',
  budgetPart: (spent, limit, what) => `${num(spent)} / ${limit === undefined ? 'unlimited' : num(limit)} ${what}`,
  workspaceLabel: 'workspace',
  watchLine: (command, everyMs) => `watch: every ${span(everyMs, 'minute(s)', 'second(s)')}\`${command}\` runs; a session starts only when its output changes`,
  sessionsLabel: 'sessions',
  sessionLine: (s, index, role, status, started, ended) => `${index} (${role}): ${status}, ${num(s.turns)} turns, ${num(s.tokens)} tokens, ${started} -> ${ended}${s.text ? `\n${oneLine(s.text)}` : ''}`,
  handoffLabel: 'handoff (the next session starts here)',
  logName: (e) => e,
};

export const goalTextTables: Record<Locale, GoalTexts> = { zh, en };
export const goalTexts = (locale: Locale): GoalTexts => (locale === 'en' ? en : zh);

export interface GoalCommandDeps {
  home: string;
  cfg: HmhConfig;
  locale: Locale;
  cwd: string;
  out: (text: string) => void;
  err: (text: string) => void;
  /** Starts the runner in the background: this CLI again, detached. Returns its pid. */
  spawnRunner: (id: string, yes: boolean) => number;
  /**
   * `--yes` / `-y` / `--yolo` as the entry point read it: it takes those off
   * the line before the command sees it, so they arrive this way (2026-12-16:
   * `hmh goal start … --yes` started a runner without a grant, and the goal
   * stopped at its first command).
   */
  yes?: boolean;
  /** Stops the foreground runner, as Ctrl+C does: the session in flight is cut and recorded, and the goal keeps its status. */
  stopSignal?: AbortSignal;
  /** Test seams: the runner itself, and the wait before the heartbeat is read a second time. */
  runGoal?: (opts: GoalRunOptions) => Promise<PersistentGoal | null>;
  pause?: (ms: number) => Promise<void>;
}

/** Where what the background runner reports is written. */
export const runnerLog = (home: string, id: string): string => join(home, 'goals', `${id}.log`);

/** A moment in the machine's own time. */
export function goalTime(date: Date, seconds = false): string {
  const p = (n: number): string => String(n).padStart(2, '0');
  const day = `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`;
  return `${day} ${p(date.getHours())}:${p(date.getMinutes())}${seconds ? `:${p(date.getSeconds())}` : ''}`;
}
const moment = (iso: string, seconds = false): string => (Number.isFinite(Date.parse(iso)) ? goalTime(new Date(iso), seconds) : iso);

/**
 * The background runner: this CLI again, detached, with nowhere to ask on - so
 * a step that needs approval stops the goal. It works in the caller's
 * directory, as the other daemons do, and for the same reason: run from
 * source, the packages resolve through the tsconfig found from the working
 * directory - a runner started anywhere else finds the stale build instead
 * (seen 2026-12-15). Only the installed package's own directory is swapped
 * out, for it is replaced on upgrade (daemon-cwd.ts).
 */
export function spawnGoalRunner(home: string, id: string, yes: boolean, entry: string = process.argv[1] ?? ''): number {
  const log = openSync(runnerLog(home, id), 'a');
  const env = { ...process.env };
  // from source the entry is TypeScript: the child needs the loader too
  if (entry.endsWith('.ts')) env.NODE_OPTIONS = [env.NODE_OPTIONS ?? '', `--import=${import.meta.resolve('tsx')}`].filter(Boolean).join(' ');
  const child = spawn(process.execPath, [entry, 'goal', 'run', id, ...(yes ? ['--yes'] : [])], { detached: true, stdio: ['ignore', log, log], windowsHide: true, cwd: daemonCwd(process.cwd(), entry), env });
  child.unref();
  try { closeSync(log); } catch { /* already gone */ }
  return child.pid ?? 0;
}

type Args =
  | { error: { kind: 'unknown' | 'value'; option: string } }
  | { positional: string[]; flags: Set<string>; values: Record<string, string | undefined>; many: Record<string, string[]> };

/** `--flag`, `--option=value`, `--option value`, and an option given more than once (`many`); everything else is positional. */
function parseArgs(args: string[], spec: { flags?: string[]; values?: string[]; many?: string[] }): Args {
  const positional: string[] = [];
  const flags = new Set<string>();
  const values: Record<string, string> = {};
  const many: Record<string, string[]> = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (!a.startsWith('--')) { positional.push(a); continue; }
    const eq = a.indexOf('=');
    const name = (eq === -1 ? a : a.slice(0, eq)).slice(2);
    const inline = eq === -1 ? undefined : a.slice(eq + 1);
    if (spec.flags?.includes(name)) { flags.add(name); continue; }
    if (spec.values?.includes(name) || spec.many?.includes(name)) {
      const value = inline ?? args[++i];
      if (value === undefined || (inline === undefined && value.startsWith('--'))) return { error: { kind: 'value', option: name } };
      if (spec.many?.includes(name)) (many[name] ??= []).push(value);
      else values[name] = value;
      continue;
    }
    return { error: { kind: 'unknown', option: name } };
  }
  return { positional, flags, values, many };
}

const argError = (error: { kind: 'unknown' | 'value'; option: string }, t: GoalTexts): string => (error.kind === 'unknown' ? t.unknownOption(`--${error.option}`) : t.valueMissing(`--${error.option}`));
const message = (e: unknown): string => String((e as Error)?.message ?? e);
/** Whether this run approves what the sessions ask for: said to the entry point, or still on the line. */
const wantsYes = (deps: GoalCommandDeps, flags: Set<string>): boolean => deps.yes === true || flags.has('yes');
const whole = (got: string): number | null => (/^\d+$/.test(got) && Number(got) > 0 ? Number(got) : null);
const decimal = (got: string): number | null => (/^\d+(\.\d+)?$/.test(got) && Number(got) > 0 ? Number(got) : null);

async function isDir(path: string): Promise<boolean> {
  try { return (await stat(path)).isDirectory(); } catch { return false; }
}

/** The runner that is there, or null: the heartbeat is read twice, a moment apart, before "none" is believed. */
async function runnerThere(deps: GoalCommandDeps, id: string): Promise<{ pid: number } | null> {
  const first = await readBeat(deps.home, id);
  if (first) return first;
  await (deps.pause ?? ((ms) => new Promise((r) => setTimeout(r, ms))))(300);
  return readBeat(deps.home, id);
}

const START_OPTIONS = { flags: ['yes'], values: ['workspace', 'verify', 'expect', 'watch', 'every', 'max-tokens', 'max-sessions', 'max-minutes'], many: ['constraint'] };
const EDIT_OPTIONS = { flags: ['no-verify', 'no-watch'], values: ['outcome', 'verify', 'expect', 'watch', 'every', 'max-tokens', 'max-sessions', 'max-minutes'], many: ['constraint'] };

type Checked =
  | { budget: GoalBudget; watch?: { command: string; everyMs: number } }
  | { bad: [option: string, got: string] }
  | { missing: 'watchNeedsEvery' | 'everyNeedsWatch' | 'everyTooShort' | 'expectNeedsVerify' };

/** What `--max-*`, `--watch`, `--every` and `--expect` say, once it is known to make sense together. */
function checkOptions(v: Record<string, string | undefined>): Checked {
  const budget: GoalBudget = {};
  for (const [option, key] of [['max-tokens', 'tokens'], ['max-sessions', 'sessions'], ['max-minutes', 'minutes']] as const) {
    if (v[option] === undefined) continue;
    const n = whole(v[option]!);
    if (n === null) return { bad: [option, v[option]!] };
    budget[key] = n;
  }
  if (v.expect !== undefined && v.verify === undefined) return { missing: 'expectNeedsVerify' };
  // each of the two is named by the one that is missing
  if ((v.watch === undefined) !== (v.every === undefined)) return { missing: v.every === undefined ? 'watchNeedsEvery' : 'everyNeedsWatch' };
  if (v.watch === undefined) return { budget };
  const minutes = decimal(v.every!);
  if (minutes === null) return { bad: ['every', v.every!] };
  const everyMs = Math.round(minutes * 60_000);
  if (everyMs < 1_000) return { missing: 'everyTooShort' };
  return { budget, watch: { command: v.watch, everyMs } };
}

/** What a goal is, in lines: the outcome, the constraints, how it is checked, the budget, the watch, the workspace. */
export function goalLines(goal: PersistentGoal, t: GoalTexts): string[] {
  const b = goal.budget, s = goal.spent;
  return [
    `${t.outcomeLabel}: ${goal.outcome}`,
    ...(goal.constraints.length ? [`${t.constraintsLabel}:`, ...goal.constraints.map((c) => `- ${c}`)] : []),
    `${t.checkLabel}: ${goal.verify.byUser ? t.byUser : t.checkCommand(goal.verify.command!, goal.verify.expect)}`,
    `${t.budgetLabel}: ${[
      t.budgetPart(s.tokens, b.tokens, t.budgetName('tokens')),
      t.budgetPart(s.sessions, b.sessions, t.budgetName('sessions')),
      t.budgetPart(s.minutes, b.minutes, t.budgetName('minutes')),
    ].join(' · ')}`,
    ...(goal.watch ? [t.watchLine(goal.watch.command, goal.watch.everyMs)] : []),
    `${t.workspaceLabel}: ${goal.workspace}`,
  ];
}

/** One goal as `hmh goal status <id>` shows it. */
export function goalStatusLines(goal: PersistentGoal, live: { pid: number } | null, t: GoalTexts): string[] {
  return [
    `${goal.id} | ${t.statusName(goal.status)} | ${live ? t.runnerLive(live.pid) : t.runnerNone}`,
    ...goalLines(goal, t).map((l) => `  ${l}`),
    ...(goal.sessions.length ? [`  ${t.sessionsLabel}:`, ...goal.sessions.map((s) => indent(t.sessionLine(s, s.index, t.roleName(s.role ?? (s.index === 1 ? 'initializer' : 'developer')), t.reasonName(s.reason), moment(s.started), moment(s.ended)), '    '))] : []),
    ...(goal.handoff ? [`  ${t.handoffLabel}:`, indent(clip(goal.handoff, 800), '    ')] : []),
  ];
}

/** One of the runner's milestones, in words. */
export function goalEventLine(e: GoalEvent, t: GoalTexts): string {
  switch (e.type) {
    case 'session-starts': return t.evSessionStarts(e.index, t.roleName(e.role), e.said);
    case 'session-ended': return t.evSessionEnded(e.index, t.reasonName(e.reason), e.turns, e.tokens);
    case 'verify': return e.passed ? t.evVerifyPassed : t.evVerifyFailed(e.code);
    case 'blocked': return t.evBlocked(e.what);
    case 'watch-changed': return t.evWatchChanged(e.code);
    case 'budget-spent': return t.evBudget(t.budgetName(e.which));
    case 'waits-for-user': return t.evWaits;
    case 'session-failed': return t.evSessionFailed(e.count, e.error);
    case 'paused': return t.evPaused;
  }
}

/** `hmh goal start`. */
async function start(deps: GoalCommandDeps, args: string[], t: GoalTexts): Promise<number> {
  const p = parseArgs(args, START_OPTIONS);
  if ('error' in p) { deps.err(argError(p.error, t) + '\n'); return 2; }
  const v = p.values;
  const outcome = p.positional.join(' ').trim();
  if (!outcome) { deps.err(t.outcomeMissing + '\n'); return 2; }
  const workspace = resolve(deps.cwd, v.workspace ?? '.');
  if (!(await isDir(workspace))) { deps.err(t.badWorkspace(workspace) + '\n'); return 2; }
  const checked = checkOptions(v);
  if ('bad' in checked) { deps.err(t.badNumber(`--${checked.bad[0]}`, checked.bad[1]) + '\n'); return 2; }
  if ('missing' in checked) { deps.err(t[checked.missing] + '\n'); return 2; }
  let goal: PersistentGoal;
  try {
    goal = await createGoal(deps.home, {
      outcome, workspace, constraints: p.many.constraint, budget: checked.budget, watch: checked.watch,
      verify: v.verify !== undefined ? { command: v.verify, expect: v.expect } : undefined,
    });
  } catch (e) {
    deps.err(`hmh: ${message(e)}\n`);
    return 2;
  }
  deps.out(`${t.created(goal.id)}\n${goalLines(goal, t).map((l) => `  ${l}`).join('\n')}\n`);
  const code = await go(deps, goal.id, wantsYes(deps, p.flags), false, t);
  deps.out(`${t.howTo(goal.id)}\n`);
  return code;
}

/** Start a runner on a goal that stands: in the background, or here. */
async function go(deps: GoalCommandDeps, id: string, yes: boolean, foreground: boolean, t: GoalTexts): Promise<number> {
  const goal = await readGoal(deps.home, id);
  if (!goal) { deps.err(t.noSuchGoal(id) + '\n'); return 2; }
  const there = await runnerThere(deps, id);
  if (there) { deps.out(`${t.runnerAlive(id, there.pid)}\n`); return 0; }
  // done is the end; a goal that failed did so for its budget, and goes on only when there is room again
  if (goal.status === 'done') { deps.err(t.endedAlready(id, t.statusName('done')) + '\n'); return 2; }
  const outOf = exhaustedBudget(goal);
  if (outOf) { deps.err(t.budgetUsedUp(id, t.budgetName(outOf)) + '\n'); return 2; }
  if (goal.status !== 'active' && goal.status !== 'resting') await updateGoal(deps.home, id, (g) => transitionGoal(g, 'active', 'the user resumes it'));
  if (foreground) return foregroundRun(deps, id, yes, t);
  deps.out(`${t.started(id, deps.spawnRunner(id, yes), runnerLog(deps.home, id))}\n`);
  // nowhere to ask on: the first step that needs approval is where the goal stops
  if (!yes && deps.cfg.approval !== 'auto') deps.out(`${t.noYesHint(id)}\n`);
  return 0;
}

/** `hmh goal run <id>`: the runner in this terminal. */
async function foregroundRun(deps: GoalCommandDeps, id: string, yes: boolean, t: GoalTexts): Promise<number> {
  deps.out(`${t.foreground(id)}\n`);
  let goal: PersistentGoal | null;
  try {
    goal = await (deps.runGoal ?? runGoal)({
      home: deps.home, cfg: deps.cfg, goalId: id, yes, signal: deps.stopSignal,
      onEvent: (e) => deps.out(`${goalTime(new Date(), true)}  ${goalEventLine(e, t)}\n`),
    });
  } catch (e) {
    deps.err(`hmh: ${message(e)}\n`);
    return 1;
  }
  if (!goal) { deps.err(t.noSuchGoal(id) + '\n'); return 2; }
  // a goal that still stands - active, or resting on its watch - is one the runner left without a word of its own
  const last: Partial<Record<GoalStatus, string>> = { done: t.goalDone(id), failed: t.goalFailed(id), 'awaiting-user': t.goalWaits(id), paused: t.goalPaused(id) };
  deps.out(`${last[goal.status] ?? t.runnerStopped(id)}\n`);
  return goal.status === 'failed' ? 1 : 0;
}

/** `hmh goal run <id>` and `hmh goal resume <id>`: the same, one here and one in the background. */
async function resume(deps: GoalCommandDeps, args: string[], t: GoalTexts, foreground: boolean): Promise<number> {
  const p = parseArgs(args, { flags: ['yes'] });
  if ('error' in p) { deps.err(argError(p.error, t) + '\n'); return 2; }
  const id = p.positional[0];
  if (!id) { deps.err(t.unknownCommand(foreground ? 'run' : 'resume') + '\n'); return 2; }
  return go(deps, id, wantsYes(deps, p.flags), foreground, t);
}

/** `hmh goal say <id> "<text>"`. */
async function say(deps: GoalCommandDeps, args: string[], t: GoalTexts): Promise<number> {
  const p = parseArgs(args, {});
  if ('error' in p) { deps.err(argError(p.error, t) + '\n'); return 2; }
  const [id] = p.positional;
  const text = p.positional.slice(1).join(' ').trim();
  if (!id || !text) { deps.err(t.textMissing + '\n'); return 2; }
  const goal = await readGoal(deps.home, id);
  if (!goal) { deps.err(t.noSuchGoal(id) + '\n'); return 2; }
  if (goal.status === 'done' || goal.status === 'failed') { deps.err(`${t.cannot(id, t.statusName(goal.status), t.verbSay)}\n`); return 2; }
  await sayToGoal(deps.home, id, text);
  deps.out(`${(await runnerThere(deps, id)) ? t.saidLive(id) : t.saidIdle(id)}\n`);
  return 0;
}

/** `hmh goal pause <id>` and `hmh goal done <id>`. */
async function change(deps: GoalCommandDeps, args: string[], t: GoalTexts, to: 'paused' | 'done'): Promise<number> {
  const id = args[0];
  if (!id || id.startsWith('-')) { deps.err(t.unknownCommand(to === 'paused' ? 'pause' : 'done') + '\n'); return 2; }
  const goal = await readGoal(deps.home, id);
  if (!goal) { deps.err(t.noSuchGoal(id) + '\n'); return 2; }
  if (goal.status !== to && !canTransitionGoal(goal.status, to)) { deps.err(`${t.cannot(id, t.statusName(goal.status), to === 'paused' ? t.verbPause : t.verbMarkDone)}\n`); return 2; }
  await updateGoal(deps.home, id, (g) => transitionGoal(g, to, to === 'paused' ? 'the user paused it' : 'the user confirms it is done'));
  deps.out(`${(to === 'paused' ? t.paused(id) : t.doneByUser(id))}\n`);
  return 0;
}

/** `hmh goal edit <id>`. */
async function edit(deps: GoalCommandDeps, args: string[], t: GoalTexts): Promise<number> {
  const p = parseArgs(args, EDIT_OPTIONS);
  if ('error' in p) { deps.err(argError(p.error, t) + '\n'); return 2; }
  const [id] = p.positional;
  if (!id) { deps.err(t.unknownCommand('edit') + '\n'); return 2; }
  const v = p.values;
  const changed: string[] = [];
  if (v.outcome !== undefined) changed.push('outcome');
  if (p.many.constraint) changed.push('constraints');
  if (v.verify !== undefined || v.expect !== undefined || p.flags.has('no-verify')) changed.push('verify');
  if (v['max-tokens'] !== undefined || v['max-sessions'] !== undefined || v['max-minutes'] !== undefined) changed.push('budget');
  if (v.watch !== undefined || v.every !== undefined || p.flags.has('no-watch')) changed.push('watch');
  if (!changed.length) { deps.err(t.editNothing + '\n'); return 2; }
  const goal = await readGoal(deps.home, id);
  if (!goal) { deps.err(t.noSuchGoal(id) + '\n'); return 2; }
  const there = await runnerThere(deps, id);
  if (there) { deps.err(`${t.editWhileRunning(id, there.pid)}\n`); return 2; }
  if (p.flags.has('no-verify') && v.verify !== undefined) { deps.err(`${t.oneOf('--no-verify', '--verify')}\n`); return 2; }
  if (p.flags.has('no-watch') && v.watch !== undefined) { deps.err(`${t.oneOf('--no-watch', '--watch')}\n`); return 2; }
  if (v.outcome !== undefined && !v.outcome.trim()) { deps.err(t.outcomeMissing + '\n'); return 2; }
  const checked = checkOptions(v);
  if ('bad' in checked) { deps.err(t.badNumber(`--${checked.bad[0]}`, checked.bad[1]) + '\n'); return 2; }
  if ('missing' in checked) { deps.err(t[checked.missing] + '\n'); return 2; }
  await updateGoal(deps.home, id, (g) => {
    if (v.outcome !== undefined) g.outcome = clip(v.outcome.trim(), GOAL_OUTCOME_MAX);
    if (p.many.constraint) g.constraints = p.many.constraint.map((c) => clip(c.trim(), GOAL_CONSTRAINT_MAX)).filter(Boolean);
    if (p.flags.has('no-verify')) g.verify = { byUser: true };
    else if (v.verify !== undefined) g.verify = { command: v.verify, ...(v.expect ? { expect: v.expect } : {}), byUser: false };
    Object.assign(g.budget, checked.budget);
    if (p.flags.has('no-watch')) { g.watch = null; g.nextCheckAt = null; }
    else if (checked.watch) {
      // a new watch has nothing to compare with: its first look starts a session
      g.watch = { ...checked.watch, last: null };
      g.nextCheckAt = null;
      if (g.status === 'resting') transitionGoal(g, 'active', 'the watch changed');
    }
    logGoal(g, 'edited', changed.join(', '));
  });
  deps.out(`${t.edited(id, changed.map((c) => t.editName(c)))}\n`);
  return 0;
}

async function removeGoal(deps: GoalCommandDeps, id: string): Promise<void> {
  await deleteGoal(deps.home, id);
  try { await unlink(runnerLog(deps.home, id)); } catch { /* none */ }
}

/** `hmh goal clear <id>` and `hmh goal clear --ended`. */
async function clear(deps: GoalCommandDeps, args: string[], t: GoalTexts): Promise<number> {
  const [a] = args;
  if (a === '--ended') {
    let n = 0;
    for (const g of (await listGoals(deps.home)).filter((g) => g.status === 'done' || g.status === 'failed')) {
      if (await readBeat(deps.home, g.id)) continue;
      await removeGoal(deps, g.id);
      n++;
    }
    deps.out(`${n ? t.clearedMany(n) : t.nothingToClear}\n`);
    return 0;
  }
  if (!a || a.startsWith('-')) { deps.err(t.clearNothing + '\n'); return 2; }
  const goal = await readGoal(deps.home, a);
  if (!goal) { deps.err(t.noSuchGoal(a) + '\n'); return 2; }
  const there = await runnerThere(deps, a);
  if (there) { deps.err(`${t.clearWhileRunning(a, there.pid)}\n`); return 2; }
  await removeGoal(deps, a);
  deps.out(`${t.clearedOne(a)}\n`);
  return 0;
}

/** `hmh goal [status] [<id>]` and `hmh goal list`. */
async function status(deps: GoalCommandDeps, args: string[], t: GoalTexts): Promise<number> {
  const [id] = args;
  if (id?.startsWith('-')) { deps.err(t.unknownOption(id) + '\n'); return 2; }
  if (id) {
    const goal = await readGoal(deps.home, id);
    if (!goal) { deps.err(t.noSuchGoal(id) + '\n'); return 2; }
    deps.out(`${goalStatusLines(goal, await runnerThere(deps, id), t).join('\n')}\n`);
    return 0;
  }
  const goals = await listGoals(deps.home);
  if (!goals.length) { deps.out(`${t.noGoals}\n`); return 0; }
  deps.out(`${t.count(goals.length)}\n`);
  for (const g of goals) {
    const beat = await readBeat(deps.home, g.id);
    deps.out(`${t.listLine(g.id, t.statusName(g.status), beat ? t.runnerLive(beat.pid) : '', g.sessions.length, g.spent.tokens, oneLine(g.outcome, 60))}\n`);
  }
  return 0;
}

/** `hmh goal log <id> [-n N]`. */
async function log(deps: GoalCommandDeps, args: string[], t: GoalTexts): Promise<number> {
  const p = parseArgs(args.map((a) => (a === '-n' ? '--lines' : a)), { values: ['lines'] });
  if ('error' in p) { deps.err(argError(p.error, t) + '\n'); return 2; }
  const [id] = p.positional;
  if (!id) { deps.err(t.unknownCommand('log') + '\n'); return 2; }
  const n = p.values.lines === undefined ? 30 : whole(p.values.lines);
  if (n === null) { deps.err(t.badNumber('-n', p.values.lines!) + '\n'); return 2; }
  const goal = await readGoal(deps.home, id);
  if (!goal) { deps.err(t.noSuchGoal(id) + '\n'); return 2; }
  const lines = goal.log.slice(-n).map((l) => `${moment(l.time, true)}  ${t.logName(l.event)}${l.detail ? `  ${l.detail}` : ''}`);
  if (lines.length) deps.out(`${lines.join('\n')}\n`);
  return 0;
}

/** Exit code 0 = done as asked; 2 = the command or the goal's state does not allow it (the reason is written to `err`); 1 = a runner in this terminal ended on a failed goal. */
export async function runGoalCommand(deps: GoalCommandDeps, args: string[]): Promise<number> {
  const t = goalTexts(deps.locale);
  const [sub = 'status', ...rest] = args;
  if (sub === '--help' || sub === '-h' || sub === 'help') { deps.out(`${GOAL_USAGE}\n`); return 0; }
  switch (sub) {
    case 'start': return start(deps, rest, t);
    case 'run': return resume(deps, rest, t, true);
    case 'resume': return resume(deps, rest, t, false);
    case 'say': return say(deps, rest, t);
    case 'pause': return change(deps, rest, t, 'paused');
    case 'done': return change(deps, rest, t, 'done');
    case 'edit': return edit(deps, rest, t);
    case 'clear': return clear(deps, rest, t);
    case 'status': case 'list': return status(deps, rest, t);
    case 'log': return log(deps, rest, t);
    default: deps.err(`${t.unknownCommand(sub)}\n`); return 2;
  }
}
