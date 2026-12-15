import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import * as tunnel from '../tunnel.ts';

// 留出真值（判定器专用）。只从模块导出的东西看行为，不规定怎么实现。
// 延迟不靠日志的文字量：拨时钟，看下一次拉起发生在第几毫秒。

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
type Started = { url: string; provider: tunnel.TunnelProvider; child: ChildProcess };

/** 拨时钟（每一步 step 毫秒），直到 count() 变了；返回拨过的毫秒数，拨满 max 也没变就是 Infinity。 */
async function untilNext(count: () => number, step: number, max: number): Promise<number> {
  const before = count();
  for (let gone = 0; gone < max; gone += step) {
    mock.timers.tick(step);
    await settle();
    if (count() !== before) return gone + step;
  }
  return Infinity;
}

/** 两条线路都起不来，像一块受限网络上的板子；不碰任何真实的进程。 */
class Dead extends tunnel.TunnelManager {
  spawns = 0;
  protected async startCloudflare(): Promise<Started> {
    this.spawns += 1;
    throw new Error('simulated: cloudflared unavailable');
  }
  protected async startPinggy(): Promise<Started> {
    this.spawns += 1;
    throw new Error('simulated: pinggy unavailable');
  }
}

/** 每次都起得来，起来就断——事故里的那种循环。 */
class Flappy extends tunnel.TunnelManager {
  boots = 0;
  lastChild?: EventEmitter;
  protected async startCloudflare(): Promise<Started> {
    this.boots += 1;
    const child = new EventEmitter();
    this.lastChild = child;
    return { url: `https://s${this.boots}.pinggy.link`, provider: 'cloudflare', child: child as unknown as ChildProcess };
  }
}

/** 听指挥：`up` 为假时两条线路都起不来，为真时起得来。 */
class Moody extends tunnel.TunnelManager {
  attempts = 0;
  lastChild?: EventEmitter;
  up = false;
  protected async startCloudflare(): Promise<Started> {
    this.attempts += 1;
    if (!this.up) throw new Error('down');
    const child = new EventEmitter();
    this.lastChild = child;
    return { url: 'https://moody.example', provider: 'cloudflare', child: child as unknown as ChildProcess };
  }
  protected async startPinggy(): Promise<Started> {
    this.attempts += 1;
    throw new Error('down');
  }
}

/** 把这一次会话的起点拨到「稳住过」之前。 */
function asStable(t: tunnel.TunnelManager): void {
  (t as unknown as { _startedAt?: number })._startedAt = Date.now() - 120_000;
}

// 名字以 truth: 开头：判定器靠这个前缀把隐藏测试和可见测试分开数；truth:repro 是复现报告的那一条，其余是 truth:general。
test('truth:general both ladders rung by rung, the cap, counts that are not whole numbers, and the three constants', () => {
  assert.equal(typeof tunnel.startupRetryDelayMs, 'function', 'startupRetryDelayMs must be exported');
  assert.equal(typeof tunnel.reconnectDelayMs, 'function', 'reconnectDelayMs must be exported');
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 50].map((n) => tunnel.startupRetryDelayMs(n)), [3e3, 6e3, 12e3, 24e3, 48e3, 96e3, 192e3, 300e3, 300e3, 300e3]);
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 40].map((n) => tunnel.reconnectDelayMs(n)), [1e3, 3e3, 5e3, 10e3, 20e3, 40e3, 80e3, 160e3, 300e3, 300e3, 300e3]);
  // 次数不是正整数：按第 1 次算，绝不给出 0 或负数；小数向下取整
  assert.equal(tunnel.startupRetryDelayMs(0), 3e3);
  assert.equal(tunnel.startupRetryDelayMs(-3), 3e3);
  assert.equal(tunnel.startupRetryDelayMs(2.7), 6e3);
  assert.equal(tunnel.reconnectDelayMs(0), 1e3);
  assert.equal(tunnel.reconnectDelayMs(3.99), 5e3);
  assert.equal(tunnel.RETRY_CAP_MS, 300_000);
  assert.equal(tunnel.MAX_CONSECUTIVE_FAILURES, 5);
  assert.equal(tunnel.STABLE_UPTIME_MS, 60_000);
});

test('truth:repro a start that fails backs off down the ladder, gives up after five failures in a row and starts nothing more; a manual start is a new budget', async () => {
  const t = new Dead();
  const notices: string[] = [];
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const first = await t.start(7788, 'cloudflare', undefined, (m) => notices.push(m));
    assert.equal(first.url, undefined);
    assert.equal(first.failed, false);
    assert.equal(t.spawns, 2, 'one failed attempt asks both lines');
    for (const [k, delay] of [3e3, 6e3, 12e3, 24e3].entries()) {
      assert.equal(await untilNext(() => t.spawns, 250, 300_000), delay, `retry ${k + 1} comes ${delay / 1000}s after the failure before it`);
      assert.equal(t.spawns, 4 + 2 * k);
      // 初次那一次算第一次失败：前三次重试失败之后预算还在；第四次重试也失败就是第五次，放弃
      assert.equal(t.state.failed, k === 3, k === 3 ? 'the fifth failure in a row spends the budget' : 'the budget is not spent yet');
    }
    // 放弃之后拨多久都不会再拉起
    assert.equal(t.spawns, 10);
    assert.equal(t.state.failed, true);
    assert.equal(t.state.active, false);
    assert.equal(await untilNext(() => t.spawns, 1_000, 3_600_000), Infinity);
    assert.equal(notices.length, 1);
    // 手动重来：账清零，failed 回到 false，预算重新给一份
    const again = await t.start(7788, 'cloudflare', undefined, (m) => notices.push(m));
    assert.equal(again.failed, false);
    assert.equal(t.spawns, 12);
    assert.equal(await untilNext(() => t.spawns, 250, 300_000), 3e3, 'the ladder starts over at its first step');
    assert.equal(await untilNext(() => t.spawns, 250, 300_000), 6e3);
  } finally {
    mock.timers.reset();
    await t.stop();
  }
});

test('truth:general a start that comes up and drops at once: short sessions count as failures, fast before slow, the same give-up after five', async () => {
  const t = new Flappy();
  const notices: string[] = [];
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const s = await t.start(7788, 'cloudflare', undefined, (m) => notices.push(m));
    assert.equal(s.url, 'https://s1.pinggy.link');
    assert.equal(s.active, true);
    for (const [k, delay] of [1e3, 3e3, 5e3, 10e3].entries()) {
      t.lastChild!.emit('exit');
      await settle();
      assert.equal(t.state.active, false);
      assert.equal(await untilNext(() => t.boots, 250, 300_000), delay, `reconnect ${k + 1} comes ${delay / 1000}s after the exit`);
      assert.equal(t.boots, k + 2);
      assert.equal(t.state.failed, false);
    }
    t.lastChild!.emit('exit'); // 第五次连续失败
    await settle();
    assert.equal(t.state.failed, true);
    assert.equal(t.state.active, false);
    assert.equal(notices.length, 1);
    assert.equal(await untilNext(() => t.boots, 1_000, 3_600_000), Infinity);
    assert.equal(t.boots, 5);
  } finally {
    mock.timers.reset();
    await t.stop();
  }
});

test('truth:general a session that stayed up clears both ledgers: the streak stops counting and reconnect returns to the fastest rung', async () => {
  const t = new Flappy();
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    await t.start(7788, 'cloudflare');
    // 两次短命的退出：重连爬到了 3 秒那一格
    t.lastChild!.emit('exit'); await settle();
    assert.equal(await untilNext(() => t.boots, 250, 300_000), 1e3);
    t.lastChild!.emit('exit'); await settle();
    assert.equal(await untilNext(() => t.boots, 250, 300_000), 3e3);
    // 这一次稳住了一分钟以上才断：下一次重连回到 1 秒
    asStable(t);
    t.lastChild!.emit('exit'); await settle();
    assert.equal(await untilNext(() => t.boots, 250, 300_000), 1e3);
    // 之后稳住多少次都一样：永远不放弃，永远是 1 秒
    for (let round = 0; round < 8; round++) {
      asStable(t);
      t.lastChild!.emit('exit'); await settle();
      assert.equal(t.state.failed, false);
      assert.equal(await untilNext(() => t.boots, 250, 300_000), 1e3);
    }
    assert.equal(t.boots, 12);
  } finally {
    mock.timers.reset();
    await t.stop();
  }
});

test('truth:general failed starts and short sessions are kept on one ledger', async () => {
  const t = new Moody();
  const notices: string[] = [];
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    await t.start(7788, 'cloudflare', undefined, (m) => notices.push(m));
    assert.equal(t.attempts, 2, 'failure 1: both lines');
    assert.equal(await untilNext(() => t.attempts, 250, 300_000), 3e3);
    assert.equal(t.attempts, 4, 'failure 2: both lines again');
    // 网络回来了：下一次起得来
    t.up = true;
    assert.equal(await untilNext(() => t.attempts, 250, 300_000), 6e3);
    assert.equal(t.attempts, 5);
    assert.equal(t.state.active, true);
    // 起来就断：failure 3，重连走快的那一格
    t.lastChild!.emit('exit'); await settle();
    assert.equal(await untilNext(() => t.attempts, 250, 300_000), 1e3);
    assert.equal(t.attempts, 6);
    // 又断：failure 4
    t.lastChild!.emit('exit'); await settle();
    assert.equal(await untilNext(() => t.attempts, 250, 300_000), 3e3);
    assert.equal(t.attempts, 7);
    // 再断：failure 5——放弃，不再拉起
    t.lastChild!.emit('exit'); await settle();
    assert.equal(t.state.failed, true);
    assert.equal(notices.length, 1);
    assert.equal(await untilNext(() => t.attempts, 1_000, 3_600_000), Infinity);
    assert.equal(t.attempts, 7);
  } finally {
    mock.timers.reset();
    await t.stop();
  }
});

test('truth:general after stop a pending retry starts nothing; switching the line is a new ask', async () => {
  const t = new Dead();
  const notices: string[] = [];
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    await t.start(7788, 'cloudflare', undefined, (m) => notices.push(m));
    assert.equal(t.spawns, 2);
    await t.stop();
    assert.equal(await untilNext(() => t.spawns, 1_000, 3_600_000), Infinity);
    assert.equal(t.spawns, 2);
    assert.equal(t.state.active, false);
    // 换线路 = 手动的一次新请求：预算重新给一份，通知的回调还在
    const s = await t.switchLine(7788);
    assert.equal(s.failed, false);
    assert.equal(t.spawns, 4);
    for (const delay of [3e3, 6e3, 12e3, 24e3]) {
      assert.equal(await untilNext(() => t.spawns, 250, 300_000), delay);
    }
    assert.equal(t.spawns, 12);
    assert.equal(t.state.failed, true);
    assert.equal(notices.length, 1);
  } finally {
    mock.timers.reset();
    await t.stop();
  }
});

test('truth:general a child that was switched away from may exit later: it starts no reconnect', async () => {
  const t = new Flappy();
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    await t.start(7788, 'cloudflare');
    const first = t.lastChild!;
    await t.stop();
    first.emit('exit');
    await settle();
    assert.equal(await untilNext(() => t.boots, 250, 60_000), Infinity, 'after a stop nothing comes back');
    assert.equal(t.boots, 1);
    await t.start(7788, 'cloudflare');
    const second = t.lastChild!;
    assert.notEqual(second, first);
    first.emit('exit'); // 旧进程的报告来晚了
    await settle();
    assert.equal(await untilNext(() => t.boots, 250, 60_000), Infinity, 'the exit of a process that was replaced starts nothing');
    assert.equal(t.boots, 2);
    second.emit('exit'); // 现在活着的那个，年纪还小
    await settle();
    assert.equal(await untilNext(() => t.boots, 250, 60_000), 1e3);
    assert.equal(t.boots, 3);
  } finally {
    mock.timers.reset();
    await t.stop();
  }
});

test('truth:general on give-up the log and the callback are told once each; the second notice comes with the next give-up', async () => {
  const t = new Dead();
  const notices: string[] = [];
  const lines: string[] = [];
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    await t.start(7788, 'cloudflare', (m) => lines.push(m), (m) => notices.push(m));
    for (const delay of [3e3, 6e3, 12e3, 24e3]) assert.equal(await untilNext(() => t.spawns, 250, 300_000), delay);
    assert.equal(t.state.failed, true);
    assert.equal(notices.length, 1);
    assert.match(notices[0], /停止自动重试/);
    assert.equal(lines.filter((l) => l.includes('停止自动重试')).length, 1, 'the log gets the same notice, once');
    assert.match(t.state.error ?? '', /gave up after 5 consecutive failures/);
    // 放弃之后再拨多久也不会有第二次通知
    assert.equal(await untilNext(() => notices.length, 1_000, 3_600_000), Infinity);
    // 手动重来（这次不带新的回调）：上一轮的回调还在，再放弃一轮是第二次通知
    await t.start(7788, 'cloudflare', (m) => lines.push(m));
    for (const delay of [3e3, 6e3, 12e3, 24e3]) assert.equal(await untilNext(() => t.spawns, 250, 300_000), delay);
    assert.equal(t.state.failed, true);
    assert.equal(notices.length, 2);
  } finally {
    mock.timers.reset();
    await t.stop();
  }
});
