import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// 留出真值（判定器专用）。只看这几个函数答「有原因」还是「没有原因」，不规定原因那句话怎么写。
// 模块还不存在的时候，每条用例各自去取、各自失败。

type Module = typeof import('../gate-outage.ts');

async function load(): Promise<Module> {
  const mod = (await import('../gate-outage.ts')) as Partial<Module>;
  for (const name of ['median', 'runInterrupted', 'baselineOutage', 'readBaselineHistory'] as const) {
    assert.equal(typeof mod[name], 'function', `${name} must be exported as a function`);
  }
  return mod as Module;
}

/** 一次基准运行的健康状况：多少道题、通过率、跑的时候抛了异常的题数。 */
const run = (passRate: number, threw: number, cases: number) => ({ passRate, threw, cases });

async function withHome(fn: (home: string) => Promise<void>): Promise<void> {
  const home = await mkdtemp(join(tmpdir(), 'outage-truth-'));
  try {
    await fn(home);
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
}
async function log(home: string, lines: string[]): Promise<void> {
  await mkdir(join(home, 'evolution'), { recursive: true });
  await writeFile(join(home, 'evolution', 'log.jsonl'), lines.join('\n') + '\n', 'utf8');
}

// 名字以 truth: 开头：判定器靠这个前缀把隐藏测试和可见测试分开数；truth:repro 是复现报告的那一条，其余是 truth:general。
test('truth:general median: empty, one, odd, even, unsorted; the array it is given is not changed', async () => {
  const { median } = await load();
  assert.equal(median([]), null);
  assert.equal(median([0.5]), 0.5);
  assert.equal(median([0.3, 0.7]), 0.5);
  assert.equal(median([0.9, 0.1, 0.5]), 0.5, 'odd count: the middle one once sorted');
  assert.equal(median([0.2, 0.4, 0.4, 0.9]), 0.4, 'even count: the mean of the two middle ones');
  assert.equal(median([0.6, 0.9]), 0.75);
  const unsorted = [0.9, 0.1, 0.5];
  median(unsorted);
  assert.deepEqual(unsorted, [0.9, 0.1, 0.5], 'the array it was given is left as it was');
});

test('truth:general runInterrupted: thrown cases count once there are enough of them; with fewer cases than the bar every one must throw', async () => {
  const { runInterrupted } = await load();
  // 没有题的运行谈不上被打断
  assert.equal(runInterrupted(run(0, 0, 0)), null);
  // 默认门槛是 3 道题
  assert.equal(runInterrupted(run(0.96, 2, 50)), null);
  assert.ok(runInterrupted(run(0.94, 3, 50)) !== null);
  // 题集比门槛小：整个题集都抛了才算
  assert.equal(runInterrupted(run(0.5, 1, 2)), null);
  assert.ok(runInterrupted(run(0, 2, 2)) !== null);
  // 门槛由参数说了算
  assert.equal(runInterrupted(run(0.82, 9, 50), 10), null);
  assert.ok(runInterrupted(run(0.8, 10, 50)) !== null);
  assert.equal(runInterrupted(run(0.2, 4, 5), 10), null, '4 of a set of 5: not every case threw');
  assert.ok(runInterrupted(run(0, 5, 5), 10) !== null);
});

test('truth:general baselineOutage: an interrupted run counts as interrupted first; with too short a history any pass rate is taken as it is', async () => {
  const { baselineOutage } = await load();
  // 被打断的运行：不管通过率多高、有没有历史，都不能拿来判候选
  assert.ok(baselineOutage(run(1.0, 3, 50), []) !== null);
  assert.ok(baselineOutage(run(1.0, 5, 5), [0.9, 0.9, 0.9, 0.9, 0.9]) !== null);
  // 默认要至少 5 次更早的基线；不够的时候不比
  assert.equal(baselineOutage(run(0.01, 0, 50), [0.9, 0.9, 0.9, 0.9]), null);
  assert.equal(baselineOutage(run(0, 0, 50), []), null);
});

test('truth:repro baselineOutage: more than 25 points below is an outage; exactly 25 points is not', async () => {
  const { baselineOutage } = await load();
  const five = [0.8, 0.8, 0.8, 0.8, 0.8];
  assert.equal(baselineOutage(run(0.55, 0, 50), five), null, 'exactly 25 points below the median: not far below');
  assert.ok(baselineOutage(run(0.549, 0, 50), five) !== null);
  assert.equal(baselineOutage(run(0.79, 0, 50), five), null);
  assert.equal(baselineOutage(run(1, 0, 50), five), null);
  // 偶数个历史：中位数是中间两个的平均
  const six = [0.6, 0.9, 0.6, 0.8, 0.9, 0.8];
  assert.ok(baselineOutage(run(0.54, 0, 50), six) !== null, 'median 0.8: 0.54 is more than 25 points below');
  assert.equal(baselineOutage(run(0.56, 0, 50), six), null);
});

test('truth:general baselineOutage: history entries that are not finite numbers between 0 and 1 do not count', async () => {
  const { baselineOutage } = await load();
  // 四条有效的加三条不算数的：还是不够 5 条
  assert.equal(baselineOutage(run(0, 0, 50), [0.9, 0.9, NaN, 1.4, -0.1, 0.9, 0.9]), null);
  assert.equal(baselineOutage(run(0, 0, 50), [0.9, 0.9, 0.9, 0.9, Infinity]), null);
  // 第五条有效的到了：中位数 0.9，通过率 0 塌了
  assert.ok(baselineOutage(run(0, 0, 50), [0.9, 0.9, NaN, 1.4, -0.1, 0.9, 0.9, 0.9]) !== null);
  // 算不算数的是过滤之后的条目，坏条目不拉低中位数
  assert.equal(baselineOutage(run(0.7, 0, 50), [0.9, 0.9, 0.9, 0.9, NaN, 0.9]), null);
});

test('truth:general baselineOutage: all three bars can be changed by the third argument; the ones left out keep their defaults', async () => {
  const { baselineOutage } = await load();
  // 一条历史也比；掉 10 个点就算塌
  assert.ok(baselineOutage(run(0.35, 0, 50), [0.5], { minHistory: 1, drop: 0.1 }) !== null);
  assert.equal(baselineOutage(run(0.4, 0, 50), [0.5], { minHistory: 1, drop: 0.1 }), null, 'exactly 10 points below');
  // 只改历史条数：掉多少仍按默认的 25 个点
  assert.equal(baselineOutage(run(0, 0, 50), [0.9], { minHistory: 2 }), null);
  assert.ok(baselineOutage(run(0.5, 0, 50), [0.9, 0.9], { minHistory: 2 }) !== null);
  // 只改「掉多少」：掉 90 个点才算，一条通过率 0.05 的基线不算塌
  assert.equal(baselineOutage(run(0.05, 0, 50), [0.8, 0.8, 0.8, 0.8, 0.8], { drop: 0.9 }), null);
  // 改打断的门槛：一道题抛了就算被打断
  assert.ok(baselineOutage(run(0.98, 1, 50), [0.9, 0.9, 0.9, 0.9, 0.9], { minThrew: 1 }) !== null);
  assert.equal(baselineOutage(run(0.98, 1, 50), [0.9, 0.9, 0.9, 0.9, 0.9]), null);
});

test('truth:general readBaselineHistory: the baseline pass rates of earlier rounds, read from the evolution log, oldest first', async () => withHome(async (home) => {
  const { readBaselineHistory } = await load();
  // 没有日志、读不出来：空
  assert.deepEqual(await readBaselineHistory(home), []);
  await log(home, []);
  assert.deepEqual(await readBaselineHistory(home), []);
  await log(home, [
    '{"baseline":{"passRate":0.8}}',
    'not json at all',
    '{"outcomes":[{"baseline":{"passRate":0.5}}]}',
    '{"outcomes":[{"baseline":{"passRate":0.5}},{"baseline":{"passRate":0.7}}]}',
    '{"baseline":{"passRate":"0.9"}}',
    '',
    '{"baseline":{"passRate":0.6},"outcomes":[{"baseline":{"passRate":0.1}}]}',
    '{"foo":1}',
    '{"baseline":{"passRate":null}}',
  ]);
  // 新的行把基线记在顶上；老的行只记在结果上，取最后一个；不是有限数的条目不要
  assert.deepEqual(await readBaselineHistory(home), [0.8, 0.5, 0.7, 0.6]);
  // 只要最后 limit 条，默认 20
  await log(home, Array.from({ length: 25 }, (_, i) => JSON.stringify({ baseline: { passRate: i / 100 } })));
  const last20 = await readBaselineHistory(home);
  assert.equal(last20.length, 20);
  assert.deepEqual(last20.map((v) => Math.round(v * 100)), Array.from({ length: 20 }, (_, k) => k + 5));
  assert.deepEqual((await readBaselineHistory(home, 3)).map((v) => Math.round(v * 100)), [22, 23, 24]);
  assert.equal((await readBaselineHistory(home, 100)).length, 25);
}));
