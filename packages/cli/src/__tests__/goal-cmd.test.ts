/**
 * `hmh goal` (2026-12-15): the command line around persistent goals - options
 * in, text out - and the entry point as a user meets it. Every goal lives in a
 * temporary home made here; the runner that would be started in the background
 * is a fake that records what it was asked to start, except in the last two
 * tests, where the real entry point runs: once against a home where no session
 * can run, once with a scripted model and a command that needs approval.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  clearBeat, createGoal, defaultConfig, drainInbox, listGoals, readBeat, readGoal, transitionGoal, updateGoal, writeBeat,
  type PersistentGoal,
} from '@hmharness/kernel';
import type { GoalEvent, GoalRunOptions } from '@hmharness/agent';
import { GOAL_USAGE, goalTextTables, goalTime, runGoalCommand, runnerLog, spawnGoalRunner, type GoalCommandDeps } from '../goal-cmd.ts';
import { scriptedModel, text as messageText } from './scripted-model.ts';

const MAIN = fileURLToPath(new URL('../main.ts', import.meta.url));

interface Rig {
  home: string;
  cwd: string;
  out: string[];
  err: string[];
  /** every runner the command asked to start in the background: the goal and whether it was granted */
  spawned: Array<[string, boolean]>;
  deps: GoalCommandDeps;
  run: (args: string[]) => Promise<number>;
}

/** A home with a directory to work in, and what the command says collected in two lists. */
async function withRig<T>(fn: (rig: Rig) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'hmh-goalcmd-'));
  const home = join(dir, 'home'), cwd = join(dir, 'work');
  try {
    await mkdir(cwd, { recursive: true });
    const out: string[] = [], err: string[] = [], spawned: Array<[string, boolean]> = [];
    const deps: GoalCommandDeps = { home, cfg: defaultConfig(), locale: 'zh', cwd, out: (s) => out.push(s), err: (s) => err.push(s), spawnRunner: (id, yes) => { spawned.push([id, yes]); return 4242; }, pause: async () => {} };
    return await fn({ home, cwd, out, err, spawned, deps, run: (args) => runGoalCommand(deps, args) });
  } finally { await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
}

/** The real `main.ts` in a child process, against a temporary home. The child is killed after a minute: a command that never answers must fail its test, not hang the run. */
function cli(args: string[], home: string, limitMs = 60_000): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--import', 'tsx', MAIN, ...args], { env: { ...process.env, HMH_HOME: home, HMH_LOCALE: 'zh' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const timer = setTimeout(() => child.kill(), limitMs);
    let out = '', err = '';
    child.stdout!.on('data', (d: Buffer) => (out += d.toString()));
    child.stderr!.on('data', (d: Buffer) => (err += d.toString()));
    child.on('exit', (code) => { clearTimeout(timer); resolve({ code, out, err }); });
  });
}

test('start writes the goal as the options say it, and starts a runner in the background', async () => {
  await withRig(async ({ home, cwd, out, err, spawned, run }) => {
    const code = await run(['start', 'the list view paginates', '--workspace=.', '--constraint=no new dependencies', '--constraint=keep the API', '--verify=npm test', '--expect=12 passed', '--max-tokens=50000', '--max-sessions=8', '--yes']);
    assert.equal(code, 0, err.join('\n'));
    const goals = await listGoals(home);
    assert.equal(goals.length, 1);
    const g = goals[0]!;
    assert.deepEqual(spawned, [[g.id, true]], 'one runner, with the grant');
    assert.deepEqual([g.outcome, g.workspace, g.constraints, g.verify, g.budget, g.watch, g.status], [
      'the list view paginates', cwd, ['no new dependencies', 'keep the API'], { command: 'npm test', expect: '12 passed', byUser: false }, { tokens: 50_000, sessions: 8 }, null, 'active',
    ]);
    // what it says: the goal, the runner, and how to follow it
    assert.deepEqual(out, [
      `目标 ${g.id} 已建立\n  要做成的: the list view paginates\n  约束:\n  - no new dependencies\n  - keep the API\n  怎么算完成: \`npm test\` 退出 0，且输出里有 "12 passed"\n  预算（已用 / 上限）: 0 / 50,000 令牌 · 0 / 8 会话 · 0 / 不限 时间\n  工作区: ${cwd}\n`,
      `运行器已在后台启动 (pid 4242)，过程记录写在 ${join(home, 'goals', `${g.id}.log`)}\n`,
      `看进度 hmh goal status ${g.id} · 带话 hmh goal say ${g.id} "…" · 暂停 hmh goal pause ${g.id}\n`,
    ]);
  });
});

test('start without --yes says where the goal will stop; a config that approves everything is not warned about', async () => {
  await withRig(async ({ home, cwd, out, spawned, deps }) => {
    assert.equal(await runGoalCommand(deps, ['start', 'make it look right']), 0);
    const id = spawned[0]![0];
    assert.deepEqual(spawned, [[id, false]], 'the runner is started all the same, without the grant');
    assert.equal((await readGoal(home, id))!.workspace, cwd, 'the workspace is where the command ran');
    assert.deepEqual((await readGoal(home, id))!.verify, { byUser: true }, 'with no command to check by, the user confirms');
    assert.equal(out.at(-2), `没有 --yes：会话里遇到需要批准的命令或写文件，目标会停下来等你（hmh goal status ${id} 看是哪一步；hmh goal resume ${id} --yes 接着做）。\n`);
    out.length = 0;
    assert.equal(await runGoalCommand({ ...deps, cfg: { ...defaultConfig(), approval: 'auto' } }, ['start', 'another one']), 0);
    assert.ok(out.every((l) => !l.includes('--yes')), 'nothing to hint: the config approves everything');
  });
});

test('the --yes the entry point took off the line is heard all the same: start, resume and run get the grant, and nothing is hinted at', async () => {
  await withRig(async ({ home, err, out, spawned, deps }) => {
    // the entry point strips --yes / -y / --yolo from the line before the command sees it, and says so this way
    const heard: GoalCommandDeps = { ...deps, yes: true };
    assert.equal(await runGoalCommand(heard, ['start', 'make it look right']), 0, err.join('\n'));
    const id = spawned[0]![0];
    assert.deepEqual(spawned, [[id, true]], 'the runner in the background is started with the grant');
    assert.ok(out.every((l) => !l.includes('没有 --yes')), out.join('\n'));
    assert.equal(await runGoalCommand(heard, ['resume', id]), 0, err.join('\n'));
    assert.deepEqual(spawned.at(-1), [id, true]);
    // the runner in this terminal gets it as the runner's own option
    const asked: boolean[] = [];
    const standing = { ...heard, runGoal: async (o: GoalRunOptions) => { asked.push(o.yes === true); return readGoal(home, id); } };
    assert.equal(await runGoalCommand(standing, ['run', id]), 0, err.join('\n'));
    assert.deepEqual(asked, [true]);
    // said to be absent: nothing is granted
    assert.equal(await runGoalCommand({ ...deps, yes: false }, ['resume', id]), 0, err.join('\n'));
    assert.deepEqual(spawned.at(-1), [id, false]);
  });
});

test('the background runner is started with --yes on its line when the goal was granted, and without it otherwise', { timeout: 30_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hmh-goalargv-'));
  const prev = process.env.HMH_ARGV_FILE;
  try {
    await mkdir(join(dir, 'goals'), { recursive: true });
    // a stand-in for the entry point: it writes down what it was started with, and leaves
    const entry = join(dir, 'entry.mjs');
    await writeFile(entry, "import { writeFileSync } from 'node:fs';\nwriteFileSync(process.env.HMH_ARGV_FILE, JSON.stringify(process.argv.slice(2)));\n");
    const startedWith = async (yes: boolean): Promise<string[]> => {
      const file = join(dir, `argv-${yes}.json`);
      process.env.HMH_ARGV_FILE = file;
      spawnGoalRunner(dir, 'g-20261216-000000-aaaa', yes, entry);
      for (const end = Date.now() + 15_000; ; await new Promise((r) => setTimeout(r, 100))) {
        try { return JSON.parse(await readFile(file, 'utf8')) as string[]; } catch { if (Date.now() > end) throw new Error(`the stand-in entry wrote nothing to ${file}`); }
      }
    };
    assert.deepEqual(await startedWith(true), ['goal', 'run', 'g-20261216-000000-aaaa', '--yes']);
    assert.deepEqual(await startedWith(false), ['goal', 'run', 'g-20261216-000000-aaaa']);
  } finally {
    if (prev === undefined) delete process.env.HMH_ARGV_FILE; else process.env.HMH_ARGV_FILE = prev;
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('a watch is given in minutes, and kept on the goal in milliseconds', async () => {
  await withRig(async ({ home, out, run }) => {
    assert.equal(await run(['start', 'wait for the upstream fix', '--watch=git log -1', '--every', '2.5']), 0);
    assert.deepEqual((await listGoals(home))[0]!.watch, { command: 'git log -1', everyMs: 150_000, last: null });
    assert.ok(out[0]!.includes('看护：每 2.5 分钟 跑一次 `git log -1`，它的输出变了才开下一次会话'), out[0]!);
  });
});

test('what cannot be parsed is said in words, and nothing is started', async () => {
  await withRig(async ({ home, cwd, err, spawned, run }) => {
    const cases: Array<[string[], string, boolean]> = [
      [['start'], 'hmh goal start 要先说清要做成的结果', false],
      [['start', 'x', '--workspace=nowhere'], `hmh: 工作目录不存在：${join(cwd, 'nowhere')}`, false],
      [['start', 'x', '--max-tokens=0'], '--max-tokens 要一个正数，收到的是 "0"', false],
      [['start', 'x', '--max-sessions=many'], '--max-sessions 要一个正数，收到的是 "many"', false],
      [['start', 'x', '--watch=git log -1'], '--watch 要和 --every 一起给', false],
      [['start', 'x', '--every=5'], '--every 要和 --watch 一起给', false],
      [['start', 'x', '--watch=w', '--every=0.01'], '--every 至少 0.02', false],
      [['start', 'x', '--expect=ok'], '--expect 跟着 --verify 一起给', false],
      [['start', 'x', '--nope'], 'hmh: 不认识的选项 --nope', true],
      [['start', 'x', '--verify'], '--verify 后面要跟一个值', true],
      [['bogus'], 'hmh: 不认识的 goal 命令 "bogus"', true],
      [['pause'], 'hmh: 不认识的 goal 命令 "pause"', true],
      [['say', 'g-20261215-150000-abcd'], 'hmh goal say 要带一句话', false],
    ];
    for (const [args, said, usage] of cases) {
      const code = await run(args);
      assert.equal(code, 2, args.join(' '));
      assert.ok(err.at(-1)!.includes(said), `${args.join(' ')}: ${err.at(-1)}`);
      // a word that cannot be understood brings the usage along; a request that cannot be honoured says only why
      assert.equal(err.at(-1)!.includes(GOAL_USAGE), usage, `${args.join(' ')}: ${err.at(-1)}`);
    }
    assert.deepEqual(await listGoals(home), []);
    assert.deepEqual(spawned, []);
  });
});

test('resume starts a runner on a goal that waits, and only on one that can go on', async () => {
  await withRig(async ({ home, cwd, out, err, spawned, run }) => {
    const a = await createGoal(home, { outcome: 'a', workspace: cwd });
    await updateGoal(home, a.id, (g) => transitionGoal(g, 'paused', 'the user paused it'));
    assert.equal(await run(['resume', a.id, '--yes']), 0);
    assert.equal((await readGoal(home, a.id))!.status, 'active', 'a paused goal goes on');
    assert.equal((await readGoal(home, a.id))!.log.at(-1)!.detail, 'the user resumes it');
    assert.deepEqual(spawned, [[a.id, true]]);
    const b = await createGoal(home, { outcome: 'b', workspace: cwd });
    await updateGoal(home, b.id, (g) => transitionGoal(g, 'awaiting-user', 'no command can check this: the user confirms'));
    assert.equal(await run(['resume', b.id]), 0);
    assert.equal((await readGoal(home, b.id))!.status, 'active', 'a goal that waited for the user goes on');
    assert.deepEqual(spawned[1], [b.id, false]);
    // a runner already there: nothing is started twice, and the goal is left alone
    const c = await createGoal(home, { outcome: 'c', workspace: cwd });
    await updateGoal(home, c.id, (g) => transitionGoal(g, 'paused'));
    await writeBeat(home, c.id, 777);
    assert.equal(await run(['resume', c.id]), 0);
    assert.equal(out.at(-1), `${c.id} 已有运行器在跑 (pid 777)\n`);
    assert.equal((await readGoal(home, c.id))!.status, 'paused', 'not written over');
    assert.equal(spawned.length, 2);
    // done is the end; an unknown goal is not there
    const d = await createGoal(home, { outcome: 'd', workspace: cwd });
    await updateGoal(home, d.id, (g) => transitionGoal(g, 'done'));
    assert.equal(await run(['resume', d.id]), 2);
    assert.equal(err.at(-1), `hmh: ${d.id} 的状态是「已完成」，不能再继续\n`);
    assert.equal(await run(['resume', 'g-20261215-150000-abcd']), 2);
    assert.equal(err.at(-1), 'hmh: 没有这个目标：g-20261215-150000-abcd\n');
    assert.equal(spawned.length, 2);
  });
});

test('a heartbeat that shows between two looks is seen: no second runner is started', async () => {
  await withRig(async ({ home, cwd, out, spawned, deps }) => {
    const g = await createGoal(home, { outcome: 'a', workspace: cwd });
    // the runner's first beat lands while the command waits for its second look
    assert.equal(await runGoalCommand({ ...deps, pause: async () => { await writeBeat(home, g.id, 5151); } }, ['resume', g.id]), 0);
    assert.equal(out.at(-1), `${g.id} 已有运行器在跑 (pid 5151)\n`);
    assert.deepEqual(spawned, []);
    assert.equal((await readGoal(home, g.id))!.status, 'active', 'left as it was');
  });
});

test('a goal that failed for its budget does not go on until the budget has room again', async () => {
  await withRig(async ({ home, cwd, out, err, spawned, run }) => {
    const g = await createGoal(home, { outcome: 'a', workspace: cwd, verify: { command: 'test' }, budget: { tokens: 1_000 } });
    await updateGoal(home, g.id, (x) => { x.spent.tokens = 1_200; transitionGoal(x, 'failed', 'the tokens budget is used up'); });
    assert.equal(await run(['resume', g.id]), 2);
    assert.equal(err.at(-1), `hmh: ${g.id} 的令牌预算已经用完。要继续，先加预算：hmh goal edit ${g.id} --max-tokens=N（或 --max-sessions=N、--max-minutes=N），再 hmh goal resume ${g.id}\n`);
    assert.deepEqual(spawned, []);
    assert.equal(await run(['edit', g.id, '--max-tokens=5000']), 0);
    assert.equal(out.at(-1), `${g.id} 已改：预算\n`);
    assert.deepEqual((await readGoal(home, g.id))!.budget, { tokens: 5_000 });
    assert.equal(await run(['resume', g.id, '--yes']), 0);
    assert.equal((await readGoal(home, g.id))!.status, 'active');
    assert.deepEqual(spawned, [[g.id, true]]);
  });
});

test('run keeps the runner in this terminal: what it reports is said as it happens, and how it ended is the last line', async () => {
  await withRig(async ({ home, cwd, out, err, spawned, deps }) => {
    const g = await createGoal(home, { outcome: 'a', workspace: cwd, verify: { command: 'test' } });
    let script: GoalEvent[] = [];
    let endStatus: PersistentGoal['status'] = 'done';
    let fail: Error | null = null;
    const asked: GoalRunOptions[] = [];
    const stop = new AbortController();
    const here = (args: string[]) => runGoalCommand({
      ...deps, stopSignal: stop.signal,
      runGoal: async (opts) => {
        asked.push(opts);
        if (fail) throw fail;
        for (const e of script) opts.onEvent?.(e);
        return updateGoal(home, opts.goalId, (x) => { x.status = endStatus; });
      },
    }, args);
    script = [{ type: 'session-starts', index: 1, role: 'initializer', said: 2 }, { type: 'session-ended', index: 1, reason: 'final', turns: 2, tokens: 9_857 }, { type: 'verify', passed: true, code: 0 }];
    assert.equal(await here(['run', g.id, '--yes']), 0);
    assert.deepEqual(spawned, [], 'nothing is started in the background');
    assert.deepEqual([asked[0]!.yes, asked[0]!.goalId, asked[0]!.signal, asked[0]!.home], [true, g.id, stop.signal, home]);
    assert.equal(out[0], `在前台跑 ${g.id}（Ctrl+C 停下运行器，目标保持现状）\n`);
    assert.match(out[1]!, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}  第 1 次会话开始（搭底子），带 2 句使用者的话\n$/);
    assert.match(out[2]!, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}  第 1 次会话结束：模型收尾，2 轮，9,857 令牌\n$/);
    assert.match(out[3]!, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}  验收通过\n$/);
    assert.equal(out[4], `目标 ${g.id} 完成。\n`);
    // how it ended is the last line, and a failed goal is the one ending that is not a success
    const endings: Array<[PersistentGoal['status'], number, string]> = [
      ['failed', 1, `目标 ${g.id} 停下：预算用完。要继续就先加预算（hmh goal edit ${g.id} --max-tokens=N 等），再 hmh goal resume ${g.id}`],
      ['awaiting-user', 0, `目标 ${g.id} 在等你：hmh goal status ${g.id} 看它停在哪。带话 hmh goal say ${g.id} "…"；接着做 hmh goal resume ${g.id}；够了 hmh goal done ${g.id}`],
      ['paused', 0, `目标 ${g.id} 已暂停。接着做：hmh goal resume ${g.id}`],
      ['active', 0, `运行器停了，目标 ${g.id} 仍是进行中。接着做：hmh goal resume ${g.id}`],
    ];
    for (const [status, code, line] of endings) {
      script = [];
      endStatus = status;
      // each ending is reached from a goal that waits: done is the end, and does not go on
      await updateGoal(home, g.id, (x) => { x.status = 'paused'; });
      assert.equal(await here(['run', g.id]), code, status);
      assert.equal(out.at(-1), `${line}\n`, status);
      assert.equal(asked.at(-1)!.yes, false, 'no grant was asked for');
    }
    // a runner that cannot take the goal says why, and the command fails
    fail = new Error(`another runner is working on ${g.id} (pid 4242)`);
    assert.equal(await here(['run', g.id]), 1);
    assert.equal(err.at(-1), `hmh: another runner is working on ${g.id} (pid 4242)\n`);
  });
});

test('what the user says is queued for the goal, and the answer says whether a runner will pick it up', async () => {
  await withRig(async ({ home, cwd, out, err, run }) => {
    const g = await createGoal(home, { outcome: 'a', workspace: cwd });
    assert.equal(await run(['say', g.id, 'also keep the old route working']), 0);
    assert.equal(out.at(-1), `已记在 ${g.id} 名下，下一次会话开始时带上。现在没有运行器在跑：hmh goal resume ${g.id} 接着做\n`);
    await writeBeat(home, g.id, 31337);
    assert.equal(await run(['say', g.id, 'and the docs']), 0);
    assert.equal(out.at(-1), `已带到 ${g.id}：正在跑的会话下一轮就能看到\n`);
    assert.deepEqual(await drainInbox(home, g.id), ['also keep the old route working', 'and the docs']);
    // an ended goal takes no message
    await updateGoal(home, g.id, (x) => transitionGoal(x, 'done'));
    assert.equal(await run(['say', g.id, 'hello?']), 2);
    assert.equal(err.at(-1), `hmh: ${g.id} 的状态是「已完成」，不能带话\n`);
  });
});

test('pause and done change the status once and say so; what cannot change is refused with its status', async () => {
  await withRig(async ({ home, cwd, out, err, run }) => {
    const g = await createGoal(home, { outcome: 'a', workspace: cwd });
    assert.equal(await run(['pause', g.id]), 0);
    assert.equal(out.at(-1), `${g.id} 已暂停：在跑的会话会停下，运行器随之退出。接着做：hmh goal resume ${g.id}\n`);
    assert.equal((await readGoal(home, g.id))!.log.at(-1)!.detail, 'the user paused it');
    assert.equal(await run(['pause', g.id]), 0, 'pausing a paused goal is the same thing again');
    assert.equal((await readGoal(home, g.id))!.log.length, 2, 'and writes nothing');
    assert.equal(await run(['done', g.id]), 0);
    assert.equal((await readGoal(home, g.id))!.status, 'done');
    assert.equal(out.at(-1), `${g.id} 已标为完成：在跑的会话会停下，运行器随之退出\n`);
    assert.equal(await run(['pause', g.id]), 2);
    assert.equal(err.at(-1), `hmh: ${g.id} 的状态是「已完成」，不能再暂停\n`);
    assert.equal(await run(['done', g.id]), 0, 'done again is done already');
  });
});

test('edit changes what the goal says - once no runner is on it', async () => {
  await withRig(async ({ home, cwd, out, err, run }) => {
    const g = await createGoal(home, { outcome: 'a', workspace: cwd, verify: { command: 'test' } });
    await writeBeat(home, g.id, 5150);
    assert.equal(await run(['edit', g.id, '--outcome=b']), 2);
    assert.equal(err.at(-1), `hmh: ${g.id} 有运行器在跑 (pid 5150)：先暂停（hmh goal pause ${g.id}）再改\n`);
    await clearBeat(home, g.id);
    assert.equal(await run(['edit', g.id]), 2);
    assert.ok(err.at(-1)!.startsWith('hmh goal edit 至少改一样：'), err.at(-1));
    assert.equal(await run(['edit', g.id, '--outcome=b', '--constraint=one', '--constraint=two', '--verify=npm test', '--expect=ok', '--max-tokens=9000', '--watch=git log -1', '--every=1']), 0);
    const after = (await readGoal(home, g.id))!;
    assert.deepEqual([after.outcome, after.constraints, after.verify, after.budget, after.watch, after.status], ['b', ['one', 'two'], { command: 'npm test', expect: 'ok', byUser: false }, { tokens: 9_000 }, { command: 'git log -1', everyMs: 60_000, last: null }, 'active']);
    assert.equal(out.at(-1), `${g.id} 已改：要做的结果、约束、验收命令、预算、看护\n`);
    assert.equal(after.log.at(-1)!.detail, 'outcome, constraints, verify, budget, watch');
    // --no-verify and --no-watch take the command and the watch away
    assert.equal(await run(['edit', g.id, '--no-verify', '--no-watch']), 0);
    const off = (await readGoal(home, g.id))!;
    assert.deepEqual([off.verify, off.watch, off.nextCheckAt], [{ byUser: true }, null, null]);
    assert.equal(await run(['edit', g.id, '--no-verify', '--verify=x']), 2);
    assert.equal(err.at(-1), 'hmh: --no-verify 和 --verify 只能给一个\n');
    // a goal that rests on its watch goes back to work when the watch is new: there is nothing to compare with yet
    await updateGoal(home, g.id, (x) => { x.watch = { command: 'git log -1', everyMs: 60_000, last: 'x' }; transitionGoal(x, 'resting', 'waiting for the watched command to change'); });
    assert.equal(await run(['edit', g.id, '--watch=dir /b', '--every', '0.5']), 0);
    assert.equal((await readGoal(home, g.id))!.status, 'active');
  });
});

test('clear takes a goal that no runner is on, and --ended takes every ended one; what is left stays', async () => {
  await withRig(async ({ home, cwd, out, err, run }) => {
    const a = await createGoal(home, { outcome: 'a', workspace: cwd });
    const b = await createGoal(home, { outcome: 'b', workspace: cwd });
    const c = await createGoal(home, { outcome: 'c', workspace: cwd });
    const d = await createGoal(home, { outcome: 'd', workspace: cwd });
    await updateGoal(home, b.id, (g) => transitionGoal(g, 'done'));
    await updateGoal(home, c.id, (g) => transitionGoal(g, 'done'));
    await writeFile(runnerLog(home, b.id), 'a runner was here\n');
    await writeBeat(home, c.id, 8080);
    assert.equal(await run(['clear', '--ended']), 0);
    assert.equal(out.at(-1), '已清除 1 个已结束的目标\n');
    assert.deepEqual((await listGoals(home)).map((g) => g.id).sort(), [a.id, c.id, d.id].sort(), 'the one with a runner on it stays');
    await assert.rejects(readFile(runnerLog(home, b.id)), "the runner's log goes with the goal");
    await clearBeat(home, c.id);
    assert.equal(await run(['clear', c.id]), 0);
    assert.equal(out.at(-1), `${c.id} 已清除（工作区里的文件不动）\n`);
    await writeBeat(home, a.id, 8080);
    assert.equal(await run(['clear', a.id]), 2);
    assert.equal(err.at(-1), `hmh: ${a.id} 有运行器在跑 (pid 8080)：先暂停或标为完成，再清除\n`);
    await clearBeat(home, a.id);
    assert.equal(await run(['clear', '--nope']), 2);
    assert.equal(await run(['clear', 'g-20261215-150000-abcd']), 2);
    assert.equal(await run(['clear', d.id]), 0, 'a goal that merely stands can be cleared');
    assert.equal(await run(['clear', '--ended']), 0);
    assert.equal(out.at(-1), '没有已结束的目标可清除\n');
    assert.equal((await listGoals(home)).length, 1);
  });
});

test('a session is shown with the role it was given; a record from before the role was kept goes by its number', async () => {
  await withRig(async ({ home, cwd, out, err, run }) => {
    const record = (index: number, role?: 'initializer' | 'developer') => ({ index, ...(role ? { role } : {}), session: `s${index}`, started: '2026-12-15T14:22:00.000Z', ended: '2026-12-15T14:24:00.000Z', reason: 'final', turns: 3, tokens: 10, text: '' });
    const roles = async (id: string): Promise<string[]> => {
      out.length = 0;
      assert.equal(await run(['status', id]), 0, err.join('\n'));
      return out.flatMap((l) => l.split('\n')).map((l) => l.trim()).filter((l) => /^第 \d+ 次（/.test(l)).map((l) => l.slice(0, l.indexOf('：')));
    };
    // the first session was cut before it wrote the feature list: the second set the work up too
    const g = await createGoal(home, { outcome: 'a', workspace: cwd });
    await updateGoal(home, g.id, (x) => { x.sessions.push(record(1, 'initializer'), record(2, 'initializer'), record(3, 'developer')); });
    assert.deepEqual(await roles(g.id), ['第 1 次（搭底子）', '第 2 次（搭底子）', '第 3 次（做一个功能）'], out.join('\n'));
    // a goal from before the role was kept: the first session set the work up, the others did features
    const old = await createGoal(home, { outcome: 'an older one', workspace: cwd });
    await updateGoal(home, old.id, (x) => { x.sessions.push(record(1), record(2)); });
    assert.deepEqual(await roles(old.id), ['第 1 次（搭底子）', '第 2 次（做一个功能）'], out.join('\n'));
  });
});

test('status says where one goal stands; the list and the log say it of every one', async () => {
  await withRig(async ({ home, cwd, out, err, run }) => {
    assert.equal(await run(['status']), 0);
    assert.equal(out.at(-1), '还没有目标。hmh goal start "<要做成的结果>" 开始一个\n');
    assert.equal(await run(['status', 'g-20261215-150000-abcd']), 2);
    assert.equal(await run(['status', '--json']), 2);
    const g = await createGoal(home, {
      outcome: 'the list view\npaginates', workspace: cwd, constraints: ['no new dependencies'], verify: { command: 'npm test', expect: 'ok' },
      budget: { tokens: 20_000, sessions: 4 }, watch: { command: 'git log -1', everyMs: 300_000 },
    });
    await updateGoal(home, g.id, (x) => {
      x.spent = { tokens: 38_210, sessions: 1, minutes: 2 };
      x.sessions.push({ index: 1, session: 's1', started: '2026-12-15T14:22:00.000Z', ended: '2026-12-15T14:24:00.000Z', reason: 'final', turns: 12, tokens: 38_210, text: 'the plan is written;\nfeature one is next' });
      x.handoff = 'H1: the list is features.json\n\nthe plan is written; feature one is next';
    });
    out.length = 0;
    assert.equal(await run(['status', g.id]), 0);
    const at = (iso: string): string => goalTime(new Date(iso));
    assert.deepEqual(out, [[
      `${g.id} | 进行中 | 没有运行器在跑`,
      '  要做成的: the list view\npaginates',
      '  约束:',
      '  - no new dependencies',
      '  怎么算完成: `npm test` 退出 0，且输出里有 "ok"',
      '  预算（已用 / 上限）: 38,210 / 20,000 令牌 · 1 / 4 会话 · 2 / 不限 时间',
      '  看护：每 5 分钟 跑一次 `git log -1`，它的输出变了才开下一次会话',
      `  工作区: ${cwd}`,
      '  会话:',
      `    第 1 次（搭底子）：模型收尾，12 轮，38,210 令牌，${at('2026-12-15T14:22:00.000Z')} → ${at('2026-12-15T14:24:00.000Z')}\n    the plan is written; feature one is next`,
      '  上次交接（下一次会话从这里接上）:',
      '    H1: the list is features.json',
      '',
      '    the plan is written; feature one is next',
    ].join('\n') + '\n']);
    // the list: one line a goal, with the runner if there is one
    const h = await createGoal(home, { outcome: 'third, a short one', workspace: cwd });
    await writeBeat(home, h.id, 99);
    out.length = 0;
    assert.equal(await run(['list']), 0);
    assert.deepEqual(out[0], '2 个目标\n');
    const lines = out.slice(1).join('').split('\n').filter(Boolean);
    assert.equal(lines.length, 2);
    assert.ok(lines.includes(`${g.id} | 进行中 | 1 次会话 | 38,210 令牌 | the list view paginates`), lines.join('\n'));
    assert.ok(lines.includes(`${h.id} | 进行中 (运行器 99) | 0 次会话 | 0 令牌 | third, a short one`), lines.join('\n'));
    // the log: what happened, newest last, as many lines as asked for
    await updateGoal(home, g.id, (x) => transitionGoal(x, 'paused', 'the user paused it'));
    out.length = 0;
    assert.equal(await run(['log', g.id]), 0);
    const [created, pausedAt] = (await readGoal(home, g.id))!.log;
    assert.deepEqual([created!.event, pausedAt!.event, pausedAt!.detail], ['created', 'paused', 'the user paused it']);
    assert.deepEqual(out, [[created!, pausedAt!].map((l) => `${goalTime(new Date(l.time), true)}  ${l.event === 'created' ? '建立' : '暂停'}  ${l.detail}`).join('\n') + '\n']);
    out.length = 0;
    assert.equal(await run(['log', g.id, '-n', '1']), 0);
    assert.match(out.at(-1)!, /  暂停  the user paused it\n$/);
    assert.equal(await run(['log', g.id, '-n', '0']), 2);
    assert.equal(await run(['log', 'g-20261215-150000-abcd']), 2);
  });
});

test('every word is there in both languages, and the command answers in the one asked for', async () => {
  assert.deepEqual(Object.keys(goalTextTables.en).sort(), Object.keys(goalTextTables.zh).sort());
  const en = goalTextTables.en;
  assert.equal(en.evSessionStarts(2, en.roleName('developer'), 1), 'session 2 starts (does one feature), with 1 message(s) from the user');
  assert.equal(en.statusName('awaiting-user'), 'waiting for you');
  assert.equal(en.budgetPart(1200, undefined, 'tokens'), '1,200 / unlimited tokens');
  await withRig(async ({ deps, out, err }) => {
    assert.equal(await runGoalCommand({ ...deps, locale: 'en' }, ['status']), 0);
    assert.equal(out.at(-1), 'no goals yet. hmh goal start "<what done means>" starts one\n');
    assert.equal(await runGoalCommand({ ...deps, locale: 'en' }, ['bogus']), 2);
    assert.ok(err.at(-1)!.startsWith('hmh: unknown goal command "bogus"\nusage: hmh goal start'), err.at(-1));
    assert.equal(await runGoalCommand({ ...deps, locale: 'en' }, ['--help']), 0);
    assert.equal(out.at(-1), `${GOAL_USAGE}\n`);
  });
});

test('the real entry point: `hmh goal start` in a home where no session can run starts a runner, and the goal ends up saying so', { timeout: 150_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), 'hmh-goale2e-'));
  let pid = 0;
  try {
    await mkdir(join(home, 'ws'), { recursive: true });
    // --yes is on the line as a user types it: the entry point takes it off, and the grant has to reach the runner all the same
    const first = await cli(['goal', 'start', 'anything', '--workspace', join(home, 'ws'), '--yes'], home);
    assert.equal(first.code, 0, first.err + first.out);
    const id = /目标 (g-[0-9a-f-]+)/.exec(first.out)?.[1];
    pid = Number(/\(pid (\d+)\)/.exec(first.out)?.[1]);
    assert.ok(id && pid > 0, first.out);
    assert.ok(!first.out.includes('没有 --yes'), `the grant was heard - nothing to hint at:\n${first.out}`);
    // the runner is detached: it goes until three sessions in a row could not run, for no provider is configured here. One that dies leaves the goal where it stood, so the wait ends when the process does - after one more look at the goal, for the last look may be half a second older than the process
    let goal = await readGoal(home, id!);
    for (const end = Date.now() + 90_000; Date.now() < end; await new Promise((r) => setTimeout(r, 250))) {
      goal = await readGoal(home, id!);
      if (goal?.status === 'awaiting-user') break;
      if (!alive(pid)) { await new Promise((r) => setTimeout(r, 250)); goal = await readGoal(home, id!); break; }
    }
    const logOf = async (): Promise<string> => { try { return await readFile(join(home, 'goals', `${id}.log`), 'utf8'); } catch { return '(the runner wrote no log)'; } };
    assert.equal(goal!.status, 'awaiting-user', `${JSON.stringify(goal)}\nwhat the runner wrote:\n${await logOf()}`);
    assert.deepEqual(goal!.sessions.map((s) => s.reason), ['error', 'error', 'error']);
    assert.match(goal!.log.at(-1)!.detail!, /^3 sessions in a row failed to run: /);
    // what it reported is in its log, in words; and it is gone: no heartbeat is left
    const log = await logOf();
    assert.match(log, /在前台跑 g-[0-9a-f-]+（Ctrl\+C 停下运行器，目标保持现状）/);
    assert.match(log, /连续 3 次会话没跑起来，目标等使用者：/);
    for (const end = Date.now() + 10_000; (await readBeat(home, id!)) !== null && Date.now() < end; await new Promise((r) => setTimeout(r, 100)));
    assert.equal(await readBeat(home, id!), null, 'the runner beat its last on the way out');
    // and the process itself is gone: a goal that waits for the user has no runner sitting on it
    for (const end = Date.now() + 15_000; alive(pid) && Date.now() < end; await new Promise((r) => setTimeout(r, 250)));
    assert.equal(alive(pid), false, 'the runner left');
    // `hmh goal status` says where it stands
    const shown = await cli(['goal', 'status', id!], home);
    assert.equal(shown.code, 0, shown.err);
    assert.match(shown.out, new RegExp(`^${id} \\| 等待使用者 \\| 没有运行器在跑\n`));
    assert.ok(shown.out.includes('怎么算完成: 由使用者确认'), shown.out);
    assert.ok(shown.out.includes('第 1 次（搭底子）：出错'), shown.out);
    const helped = await cli(['goal', '--help'], home);
    assert.equal(helped.code, 0);
    assert.ok(helped.out.startsWith('usage: hmh goal start'), helped.out);
  } finally {
    // nothing of the runner may outlive the test
    if (pid > 0 && alive(pid)) { try { process.kill(pid); } catch { /* gone already */ } }
    await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('the real entry point passes the grant on: `hmh goal run <id> --yes` lets the session run its command, and without --yes the goal stops at it', { timeout: 330_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), 'hmh-goalgrant-'));
  const workspace = join(home, 'ws');
  await mkdir(workspace, { recursive: true });
  // a session that runs one command which needs approval, and then has nothing more to say
  const model = await scriptedModel(workspace, undefined, { name: 'run_command', args: { command: 'node -e "console.log(1)"' } });
  try {
    await writeFile(join(home, 'config.json'), JSON.stringify({ ...defaultConfig(), provider: { baseUrl: model.url, apiKey: 'k', model: 'm', timeoutMs: 20_000 } }), 'utf8');
    const ask = { outcome: 'anything that needs a command', workspace, verify: { command: 'node -e "console.log(42)"', expect: '42' } };
    // with the grant: the command runs, the model is asked once more with what it printed, and the check that passes ends the goal.
    // The entry compiles the CLI on the way up: on a loaded runner that alone can take the better part of a minute
    const goal = await createGoal(home, ask);
    const granted = await cli(['goal', 'run', goal.id, '--yes'], home, 150_000);
    assert.equal(granted.code, 0, granted.out + granted.err);
    const requests = model.seen.filter((s) => s.tools > 0);
    assert.equal(requests.length, 2, `the command was allowed - a second request followed. Roles seen: ${JSON.stringify(model.seen.map((s) => s.messages.map((m) => m.role)))}`);
    assert.ok(requests[1]!.messages.some((m) => m.role === 'tool' && messageText(m).includes('1')), 'the second request carries what the command printed');
    assert.equal((await readGoal(home, goal.id))!.status, 'done', granted.out);
    assert.ok(granted.out.includes('验收通过'), granted.out);
    // without it: the gate refuses the command, and that is where the goal stops
    const other = await createGoal(home, ask);
    const refused = await cli(['goal', 'run', other.id], home, 150_000);
    assert.equal(refused.code, 0, refused.out + refused.err);
    assert.equal((await readGoal(home, other.id))!.status, 'awaiting-user', refused.out);
    assert.ok(refused.out.includes('有一步没人能批准'), refused.out);
  } finally {
    await model.close();
    await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

/** Is the process `pid` still there? */
function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}
