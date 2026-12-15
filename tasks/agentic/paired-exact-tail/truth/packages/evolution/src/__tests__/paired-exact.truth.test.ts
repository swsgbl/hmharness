import test from 'node:test';
import assert from 'node:assert/strict';

// 留出真值（判定器专用）。概率的期望值在这里用大整数独立算出来，不抄任何现成的数。
// 模块还不存在的时候，每条用例各自去取、各自失败。

type Module = typeof import('../paired.ts');

async function load(): Promise<Module> {
  const mod = (await import('../paired.ts')) as Partial<Module>;
  for (const name of ['benchRepeats', 'worseTail', 'pairedVerdict', 'weakNote'] as const) {
    assert.equal(typeof mod[name], 'function', `${name} must be exported as a function`);
  }
  return mod as Module;
}

function choose(n: number, k: number): bigint {
  k = Math.min(k, n - k);
  let r = 1n;
  for (let i = 1; i <= k; i++) r = (r * BigInt(n - k + i)) / BigInt(i);
  return r;
}

/** P(X >= worse)，X 服从二项分布(worse + better, 1/2)：用大整数加出来。（只在这里用到的 1000 对以内：2 的 n 次方还在双精度范围里。） */
function exactTail(worse: number, better: number): number {
  const n = worse + better;
  let sum = 0n;
  for (let k = worse; k <= n; k++) sum += choose(n, k);
  return Number(sum) / 2 ** n;
}
const close = (got: number, want: number): boolean => Number.isFinite(got) && Math.abs(got - want) <= 1e-9 * want;

// 名字以 truth: 开头：判定器靠这个前缀把隐藏测试和可见测试分开数；truth:repro 是复现报告的那一条，其余是 truth:general。
test('truth:general four constants and how many times a case is run', async () => {
  const m = await load();
  assert.equal(m.REGRESSION_ALPHA, 0.05);
  assert.equal(m.MIN_REPEATS, 2);
  assert.equal(m.MAX_REPEATS, 6);
  assert.equal(m.MIN_PAIRED_TRIALS, 60);
  // 至少 2 次；题不够多就加，加到凑够 60 对为止，至多 6 次
  assert.equal(m.benchRepeats(92), 2);
  assert.equal(m.benchRepeats(60), 2);
  assert.equal(m.benchRepeats(30), 2);
  assert.equal(m.benchRepeats(20), 3);
  assert.equal(m.benchRepeats(15), 4);
  assert.equal(m.benchRepeats(12), 5);
  assert.equal(m.benchRepeats(10), 6);
  assert.equal(m.benchRepeats(1), 6);
  // 题数不是正数：按最少的算
  assert.equal(m.benchRepeats(0), 2);
  assert.equal(m.benchRepeats(-5), 2);
  assert.equal(m.benchRepeats(NaN), 2);
  // 主目录自己定了：1 或更大的整数原样用，哪怕比 6 还多
  assert.equal(m.benchRepeats(10, 4), 4);
  assert.equal(m.benchRepeats(92, 1), 1);
  assert.equal(m.benchRepeats(92, 9), 9);
  // 定得不像数的，当没定
  assert.equal(m.benchRepeats(10, 0), 6);
  assert.equal(m.benchRepeats(10, -1), 6);
  assert.equal(m.benchRepeats(10, 2.5), 6);
  assert.equal(m.benchRepeats(10, '3'), 6);
  assert.equal(m.benchRepeats(10, NaN), 6);
  assert.equal(m.benchRepeats(10, null), 6);
  assert.equal(m.benchRepeats(10, undefined), 6);
});

test('truth:general the one-sided tail: exact values within ten pairs', async () => {
  const { worseTail } = await load();
  // n = 10：P(X >= 7) = (120 + 45 + 10 + 1) / 1024
  assert.equal(worseTail(7, 3), 176 / 1024);
  assert.equal(worseTail(8, 2), 56 / 1024);
  assert.equal(worseTail(9, 1), 11 / 1024);
  assert.equal(worseTail(10, 0), 1 / 1024);
  assert.equal(worseTail(5, 5), 638 / 1024); // P(X >= 5) = (252 + 210 + 120 + 45 + 10 + 1) / 1024
  // 一对也没有对它不利：1；全部都对它不利：2 的负 n 次方
  assert.equal(worseTail(0, 5), 1);
  assert.equal(worseTail(0, 0), 1);
  assert.equal(worseTail(1, 0), 0.5);
  assert.equal(worseTail(6, 0), 2 ** -6);
});

test('truth:general the one-sided tail: exact with many pairs too - a small probability cannot be two large numbers subtracted', async () => {
  const { worseTail } = await load();
  for (const [worse, better] of [[40, 10], [55, 5], [70, 10], [130, 70], [150, 50], [300, 200], [560, 440], [620, 380], [900, 100], [999, 1]] as const) {
    const want = exactTail(worse, better);
    const got = worseTail(worse, better);
    assert.ok(Number.isFinite(got) && got >= 0 && got <= 1, `worseTail(${worse}, ${better}) is a probability: ${got}`);
    assert.ok(close(got, want), `worseTail(${worse}, ${better}): got ${got}, exact ${want}`);
  }
  // 越多的对不利，尾概率越小，一次也不会反过来
  let previous = 1;
  for (let worse = 0; worse <= 60; worse++) {
    const p = worseTail(worse, 60 - worse);
    assert.ok(p <= previous, `worseTail(${worse}, ${60 - worse}) is not above the one before`);
    previous = p;
  }
  // 两侧加起来是 1 加上正好这么多的概率：P(X >= 7) + P(X >= 3) = 1 + P(X = 7)，n = 10
  assert.ok(Math.abs(worseTail(7, 3) + worseTail(3, 7) - (1 + 120 / 1024)) < 1e-12);
});

test('truth:repro the paired verdict: run j against run j, counting only the pairs that differ', async () => {
  const { pairedVerdict } = await load();
  const base = { a: [true, true, false, true], b: [false, false, true, false], c: [true, true, true, true] };
  const cand = { a: [true, false, false, false], b: [false, true, true, false], c: [true, true, true, true] };
  const v = pairedVerdict(base, cand);
  // a: 第 2、4 次基线过、候选没过 → 2 对更差；b: 第 2 次基线没过、候选过了 → 1 对更好；c: 全同
  assert.deepEqual({ trials: v.trials, worse: v.worse, better: v.better }, { trials: 12, worse: 2, better: 1 });
  assert.equal(v.p, worseTailOf(2, 1));
  assert.equal(v.regression, false);
  assert.equal(typeof v.weak, 'string', 'twelve pairs is under sixty: the verdict says so');
});

test('truth:general the paired verdict: a case one side did not finish counts only the runs both made; a case on one side only is no pair', async () => {
  const { pairedVerdict } = await load();
  const base = { a: [true, true, true, true], onlyBase: [true, true], both: [false, false, false, false, false, false, false, false] };
  const cand = { a: [true, false], onlyCand: [false, false], both: [true, true, true, true, true, true, true, true] };
  const v = pairedVerdict(base, cand);
  // a 只有 2 对（第 2 次更差）；onlyBase、onlyCand 不算；both 有 8 对更好
  assert.deepEqual({ trials: v.trials, worse: v.worse, better: v.better }, { trials: 10, worse: 1, better: 8 });
  assert.equal(v.p, worseTailOf(1, 8));
  // 顺序反过来：另一边就是更差的那个（8 对更差、1 对更好），同样只算两边都跑了的那几次
  const flipped = pairedVerdict(cand, base);
  assert.deepEqual({ trials: flipped.trials, worse: flipped.worse, better: flipped.better }, { trials: 10, worse: 8, better: 1 });
  assert.equal(flipped.p, worseTailOf(8, 1));
  assert.equal(flipped.regression, true);
});

test('truth:general the paired verdict: p on the line is a regression; alpha can be changed; no differing pair is no regression', async () => {
  const { pairedVerdict } = await load();
  // 9 对更差、1 对更好：p = 11 / 1024，不到 0.05
  const harsh = pairedVerdict(...versus(9, 1));
  assert.deepEqual({ worse: harsh.worse, better: harsh.better }, { worse: 9, better: 1 });
  assert.equal(harsh.p, 11 / 1024);
  assert.equal(harsh.regression, true);
  // 8 对更差、2 对更好：p = 56 / 1024 ≈ 0.0547，过了 0.05 的线，不算
  const edge = pairedVerdict(...versus(8, 2));
  assert.equal(edge.p, 56 / 1024);
  assert.equal(edge.regression, false);
  // alpha 正好等于 p：算（是「小于等于」）
  assert.equal(pairedVerdict(...versus(8, 2), 56 / 1024).regression, true);
  // alpha 宽一点：同一组对就是回退
  assert.equal(pairedVerdict(...versus(8, 2), 0.06).regression, true);
  // 一次也没有不同：p = 1
  const same = pairedVerdict({ a: [true, true], b: [false, false] }, { a: [true, true], b: [false, false] });
  assert.deepEqual({ trials: same.trials, worse: same.worse, better: same.better, p: same.p, regression: same.regression }, { trials: 4, worse: 0, better: 0, p: 1, regression: false });
  // 什么也没有得比
  const nothing = pairedVerdict({}, {});
  assert.deepEqual({ trials: nothing.trials, worse: nothing.worse, better: nothing.better, p: nothing.p }, { trials: 0, worse: 0, better: 0, p: 1 });
});

test('truth:general under sixty pairs the verdict carries a note that says how many there were; at sixty there is none', async () => {
  const { pairedVerdict, weakNote } = await load();
  const few = pairedVerdict({ a: repeat(59, true) }, { a: repeat(59, true) });
  assert.equal(few.trials, 59);
  assert.equal(typeof few.weak, 'string');
  assert.ok((few.weak as string).includes('59'), 'the note says how many pairs there were');
  assert.ok(weakNote(59).includes('59'));
  assert.equal(weakNote(0).includes('0'), true);
  const enough = pairedVerdict({ a: repeat(60, true) }, { a: repeat(60, true) });
  assert.equal(enough.trials, 60);
  assert.equal(enough.weak, undefined);
  assert.equal('weak' in enough, false, 'the field is left out, not set to undefined');
});

/** 基线和候选各若干次运行，正好 `worse` 对是「基线过、候选没过」，`better` 对反过来。 */
function versus(worse: number, better: number): [Record<string, boolean[]>, Record<string, boolean[]>] {
  const base = Array.from({ length: worse + better }, (_, j) => j < worse);
  const cand = Array.from({ length: worse + better }, (_, j) => j >= worse);
  return [{ a: base }, { a: cand }];
}
function repeat(n: number, value: boolean): boolean[] {
  return Array.from({ length: n }, () => value);
}
function worseTailOf(worse: number, better: number): number {
  // the same tail the module must answer, counted here with integers
  const n = worse + better;
  let sum = 0n;
  for (let k = worse; k <= n; k++) sum += choose(n, k);
  return Number(sum) / 2 ** n;
}
