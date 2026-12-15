import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// 留出真值（判定器专用）。尾概率的期望值在这里用大整数独立算出来，不抄任何现成的数；
// 只走模块导出的东西，不规定怎么实现。
// 名字以 truth: 开头：判定器靠这个前缀把隐藏测试和可见测试分开数；truth:repro 是复现报告的那一条，其余是 truth:general。
// 模块还不存在的时候，每条用例各自去取、各自失败。

type Module = typeof import('../trial.ts');
type Side = { sessions: number; withMode: number };
type Look = Module['TrialLook'];
type Verdict = Module['TrialVerdict'];
type Ask = Parameters<Module['assessTrial']>[0];

async function load(): Promise<Module> {
  const mod = (await import('../trial.ts')) as Partial<Module>;
  for (const name of ['hyperTails', 'daysAgo', 'assessTrial', 'readTrial', 'writeTrial'] as const) {
    assert.equal(typeof mod[name], 'function', `${name} must be exported as a function`);
  }
  return mod as Module;
}

const DAY = 86_400_000;
/** A pinned moment, so that no case depends on when the test runs. */
const NOW = Date.parse('2026-12-14T09:30:00.000Z');
const MODE = 'edit-target-miss';
const side = (sessions: number, withMode: number): Side => ({ sessions, withMode });

function choose(n: number, k: number): bigint {
  if (k < 0 || k > n) return 0n;
  k = Math.min(k, n - k);
  let r = 1n;
  for (let i = 1; i <= k; i++) r = (r * BigInt(n - k + i)) / BigInt(i);
  return r;
}
/** 两条尾，用大整数数出来：每一种摆法加在一起，最后只除一次。 */
function exact(hE: number, e: number, hC: number, c: number): { benefit: number; harm: number } {
  const total = e + c;
  const hits = hE + hC;
  let benefit = 0n;
  let harm = 0n;
  for (let k = Math.max(0, hits - c); k <= Math.min(hits, e); k++) {
    const waysOf = choose(hits, k) * choose(total - hits, e - k);
    if (k <= hE) benefit += waysOf;
    if (k >= hE) harm += waysOf;
  }
  const all = choose(total, e);
  return { benefit: Number(benefit) / Number(all), harm: Number(harm) / Number(all) };
}
/** 相对误差在 1e-9 以内（两个数法不同的实现，末位不会一样）。 */
const near = (got: number, want: number, what: string): void => {
  assert.ok(Number.isFinite(got) && Math.abs(got - want) <= 1e-9 * want, `${what}: got ${got}, exact ${want}`);
};
const table = (hE: number, e: number, hC: number, c: number): string => `${hE} of ${e} against ${hC} of ${c}`;

/** 已经看过的 n 眼，什么也没越线——记下来的样子（第 i 眼在 (n-i)*10 天前）。 */
const waits = (n: number): Look[] =>
  Array.from({ length: n }, (_, i) => ({
    at: new Date(NOW - (n - i) * 10 * DAY).toISOString(),
    look: i + 1,
    state: 'wait' as const,
    benefit: 0.4,
    harm: 0.6,
    reason: 'nothing crossed',
    exposed: side(30 * (i + 1), 10),
    control: side(40, 12),
  }));
const at = (hE: number, e: number, hC: number, c: number): { exposed: Side; control: Side } => ({ exposed: side(e, hE), control: side(c, hC) });
const ask = (m: Module, sides: { exposed: Side; control: Side }, looks: Look[] = [], more: Partial<Ask> = {}) =>
  m.assessTrial({ failureMode: MODE, ...sides, looks, seatedDaysAgo: 3, now: NOW, ...more });

/** 两次看之间（或没法判）：没有取走的眼，benefit、harm 都是 1。 */
function betweenLooks(r: { verdict: Verdict }, state: string, look: number): void {
  assert.equal(r.verdict.state, state, r.verdict.reason);
  assert.equal(r.verdict.look, look, r.verdict.reason);
  assert.equal(r.verdict.benefit, 1);
  assert.equal(r.verdict.harm, 1);
  assert.equal('taken' in r, false, 'no look is taken');
}
/** 看了的那一眼：结论、第几眼、这一眼表上的两条尾。 */
function atLook(r: { verdict: Verdict }, state: string, look: number, hE: number, e: number, hC: number, c: number): void {
  assert.equal(r.verdict.state, state, `${table(hE, e, hC, c)} at look ${look}: ${r.verdict.reason}`);
  assert.equal(r.verdict.look, look, table(hE, e, hC, c));
  near(r.verdict.benefit, exact(hE, e, hC, c).benefit, `${table(hE, e, hC, c)}, benefit`);
  near(r.verdict.harm, exact(hE, e, hC, c).harm, `${table(hE, e, hC, c)}, harm`);
}
/** 说明文字里该有的：第几眼、失败模式、两侧的 withMode/sessions。 */
const saysLook = (reason: string, look: number): void => {
  assert.match(reason, new RegExp(`look ${look} of 5`), `the reason names look ${look}: ${reason}`);
  assert.match(reason, /"edit-target-miss"/, 'the reason names the failure mode');
  assert.match(reason, /exposed \d+\/\d+/, 'the reason gives the exposed side as withMode/sessions');
  assert.match(reason, /control \d+\/\d+/, 'the reason gives the control side as withMode/sessions');
};
/** 说明文字里的 p 值：三位小数的数，或 <0.001（百分数、a/b 都不会长成这样）。 */
const pValues = (reason: string): string[] => reason.match(/[0-9]\.[0-9]{3}|<0\.001/g) ?? [];
/** 说明文字写了 p 值：至少一个 `p = `，并且数值的个数够了。 */
function statesP(reason: string, atLeast: number): void {
  assert.match(reason, /p = /, `the reason states a p value: ${reason}`);
  assert.ok(pValues(reason).length >= atLeast, `the reason states ${atLeast} p value(s): ${reason}`);
}

test('truth:general five looks, the level of each, the records a look needs and the long stop: the constants as registered', async () => {
  const m = await load();
  assert.deepEqual([...m.TRIAL_LOOKS], [30, 60, 90, 120, 150]);
  assert.equal(m.TRIAL_CONTROL_MIN, 30);
  assert.deepEqual([...m.TRIAL_BENEFIT_ALPHA], [0.002, 0.003, 0.004, 0.006, 0.010]);
  assert.deepEqual([...m.TRIAL_HARM_ALPHA], [0.005, 0.005, 0.005, 0.005, 0.005]);
  assert.equal(m.TRIAL_LONG_STOP_DAYS, 90);
});

test('truth:general the two tails on small tables: every answer counted by hand, and both ends of the table', async () => {
  const { hyperTails } = await load();
  // 4 对 4，一共 2 条出现：P(X=0) = 6/28，P(X=1) = 16/28，P(X=2) = 6/28
  const even = hyperTails(1, 4, 1, 4);
  near(even.benefit, 22 / 28, 'P(X <= 1)'); // 3/14 + 4/7 = 11/14
  near(even.harm, 22 / 28, 'P(X >= 1)');
  const none = hyperTails(0, 4, 2, 4);
  near(none.benefit, 6 / 28, 'P(X <= 0)');
  near(none.harm, 1, 'P(X >= 0)');
  const all = hyperTails(2, 4, 0, 4);
  near(all.benefit, 1, 'P(X <= 2)');
  near(all.harm, 6 / 28, 'P(X >= 2)');
  // 一共 3 条：P(X=0) = 4/56，P(X=1) = 24/56，P(X=2) = 24/56，P(X=3) = 4/56
  const three = hyperTails(1, 4, 2, 4);
  near(three.benefit, 28 / 56, 'P(X <= 1)');
  near(three.harm, 52 / 56, 'P(X >= 1)');
  // 5 对 5 的每一张表都对得上整数算出来的数；两头之和 = 1 + 正好这一点的概率；两头都不超过 1
  for (let hE = 0; hE <= 5; hE++) {
    for (let hC = 0; hC <= 5; hC++) {
      const got = hyperTails(hE, 5, hC, 5);
      const want = exact(hE, 5, hC, 5);
      near(got.benefit, want.benefit, table(hE, 5, hC, 5));
      near(got.harm, want.harm, table(hE, 5, hC, 5));
      assert.ok(got.benefit <= 1 && got.harm <= 1, `${table(hE, 5, hC, 5)}: no tail above 1`);
      // 正好这一点的概率：把一条出现从暴露侧挪到对照侧（总数不变），两条累积尾之差
      const point = want.benefit - exact(hE - 1, 5, hC + 1, 5).benefit;
      assert.ok(Math.abs(got.benefit + got.harm - 1 - point) <= 1e-9, `${table(hE, 5, hC, 5)}: benefit + harm = 1 + P(X = ${hE})`);
    }
  }
});

test('truth:general the two tails are exact on large tables: tails of 1e-25 to a relative 1e-9', async () => {
  const { hyperTails } = await load();
  for (const [hE, e, hC, c] of [
    [2, 150, 75, 150], [0, 150, 75, 150], [0, 150, 60, 150], [6, 150, 75, 150], [45, 150, 90, 150],
    [70, 120, 60, 150], [8, 30, 40, 120], [110, 150, 100, 150], [20, 150, 5, 30], [10, 150, 1, 150],
  ] as const) {
    const want = exact(hE, e, hC, c);
    const got = hyperTails(hE, e, hC, c);
    near(got.benefit, want.benefit, table(hE, e, hC, c));
    near(got.harm, want.harm, table(hE, e, hC, c));
  }
  // 题面说的那一档确实在这里：150 对 150 时 1e-25 量级的尾
  const tiny = exact(2, 150, 75, 150).benefit;
  assert.ok(tiny > 1e-26 && tiny < 1e-24, `the oracle itself says ${tiny}`);
});

test('truth:general when the count can only be one value both tails are 1', async () => {
  const { hyperTails } = await load();
  for (const [hE, e, hC, c] of [[0, 30, 0, 30], [30, 30, 30, 30], [0, 0, 5, 30], [5, 30, 0, 0], [0, 0, 0, 0]] as const) {
    const got = hyperTails(hE, e, hC, c);
    near(got.benefit, 1, table(hE, e, hC, c));
    near(got.harm, 1, table(hE, e, hC, c));
  }
});

test('truth:general daysAgo: whole days, down; null when there is no moment', async () => {
  const { daysAgo } = await load();
  assert.equal(daysAgo(NOW - 36 * 3_600_000, NOW), 1);
  assert.equal(daysAgo(NOW - 23.5 * 3_600_000, NOW), 0);
  assert.equal(daysAgo(NOW, NOW), 0);
  assert.equal(daysAgo(NOW - 90 * DAY, NOW), 90);
  assert.equal(daysAgo(NOW - 90 * DAY + 1, NOW), 89);
  assert.equal(daysAgo(NOW + 5 * 3_600_000, NOW), -1);
  assert.equal(daysAgo(null, NOW), null);
  assert.equal(daysAgo(NaN, NOW), null);
  assert.equal(daysAgo(Infinity, NOW), null);
});

test('truth:general before its first look the trial waits, and the control side counts as much as the exposed one', async () => {
  const m = await load();
  const few = ask(m, at(20, 29, 5, 200));
  betweenLooks(few, 'wait', 0);
  saysLook(few.verdict.reason, 1);
  assert.match(few.verdict.reason, /exposed 20\/29/);
  assert.match(few.verdict.reason, /control 5\/200/);
  // 对照侧不够：暴露侧再多也不看
  const short = ask(m, at(30, 60, 10, 29));
  betweenLooks(short, 'wait', 0);
  assert.match(short.verdict.reason, /exposed 30\/60/);
  assert.match(short.verdict.reason, /control 10\/29/);
  // 看过一眼之后：等的是第 2 眼
  const second = ask(m, at(20, 45, 5, 40), waits(1));
  betweenLooks(second, 'wait', 1);
  saysLook(second.verdict.reason, 2);
});

test('truth:repro a look that crosses a line ends the trial - retire on harm, promote on benefit - and what ended it is said again, not read again', async () => {
  const m = await load();
  // 第 1 眼：暴露侧出现得多得多
  const harm = ask(m, at(22, 30, 5, 30));
  atLook(harm, 'retire', 1, 22, 30, 5, 30);
  assert.equal(harm.taken?.state, 'retire');
  assert.equal(harm.taken?.look, 1);
  assert.equal(harm.taken?.at, new Date(NOW).toISOString(), 'the look is stamped with the moment of the run');
  assert.deepEqual(harm.taken?.exposed, side(30, 22));
  assert.deepEqual(harm.taken?.control, side(30, 5));
  saysLook(harm.verdict.reason, 1);
  assert.match(harm.verdict.reason, /exposed 22\/30/);
  assert.match(harm.verdict.reason, /control 5\/30/);
  statesP(harm.verdict.reason, 1);
  // 结束了：记录涨到哪儿都只是把那一句原样再说一遍
  const again = ask(m, at(90, 150, 1, 150), [harm.taken!]);
  assert.equal(again.verdict, harm.taken, 'the very look that ended the trial comes back as the verdict');
  assert.equal('taken' in again, false);
  // 有益的一侧：晋升，同样结束
  const good = ask(m, at(5, 30, 22, 30));
  atLook(good, 'promote', 1, 5, 30, 22, 30);
  assert.equal(good.taken?.at, new Date(NOW).toISOString());
  statesP(good.verdict.reason, 1);
  const once = ask(m, at(1, 150, 120, 150), [good.taken!]);
  assert.equal(once.verdict, good.taken);
  assert.equal('taken' in once, false);
  // 五眼看满：最后一句原样再说，哪怕它只是 wait
  const five = waits(5);
  const full = ask(m, at(22, 150, 5, 150), five);
  assert.equal(full.verdict, five[4]);
  assert.equal('taken' in full, false);
});

test('truth:general a look that crosses nothing goes on to the next look, and the fifth look ends the trial as no effect shown', async () => {
  const m = await load();
  const mid = ask(m, at(14, 30, 16, 30));
  atLook(mid, 'wait', 1, 14, 30, 16, 30);
  assert.equal(mid.taken?.look, 1, 'a look that crossed nothing is taken all the same');
  assert.equal(mid.taken?.state, 'wait');
  statesP(mid.verdict.reason, 2);
  // 第 5 眼什么也没越线：keep，试验结束（0.31 / 0.77）
  const last = ask(m, at(50, 150, 55, 150), waits(4));
  atLook(last, 'keep', 5, 50, 150, 55, 150);
  assert.equal(last.taken?.state, 'keep');
  assert.equal(last.taken?.at, new Date(NOW).toISOString());
  assert.deepEqual(last.taken?.exposed, side(150, 50));
  saysLook(last.verdict.reason, 5);
  statesP(last.verdict.reason, 2);
  const after = ask(m, at(1, 150, 149, 150), [...waits(4), last.taken!]);
  assert.equal(after.verdict, last.taken);
  assert.equal('taken' in after, false);
});

test('truth:general the level of a look is the one written for that look', async () => {
  const m = await load();
  // 第 1 眼：有益尾略高于 0.002，不够
  assert.ok(exact(0, 30, 8, 30).benefit > 0.002);
  atLook(ask(m, at(0, 30, 8, 30)), 'wait', 1, 0, 30, 8, 30);
  // 有益尾落在两个相邻的水平之间，记录数够得到两眼：前一眼的水平不够，后一眼的够
  const tables: Array<[number, number, number, number, number, number]> = [
    [7, 60, 12, 30, 0.002, 2],
    [1, 90, 5, 30, 0.003, 3],
    [4, 120, 6, 30, 0.004, 4],
    [2, 150, 4, 30, 0.006, 5],
  ];
  for (const [hE, e, hC, c, lowerLevel, look] of tables) {
    const p = exact(hE, e, hC, c).benefit;
    assert.ok(p > lowerLevel && p < 0.01, `the table sits between the two levels: ${table(hE, e, hC, c)} has benefit ${p}`);
    atLook(ask(m, at(hE, e, hC, c), waits(look - 2)), 'wait', look - 1, hE, e, hC, c);
    atLook(ask(m, at(hE, e, hC, c), waits(look - 1)), 'promote', look, hE, e, hC, c);
  }
  // 有害：五眼都是 0.005——低于它退役（第 4 眼，120 条）
  atLook(ask(m, at(70, 120, 60, 150), waits(3)), 'retire', 4, 70, 120, 60, 150);
  // 略高于它：第 5 眼既不退役也不晋升
  atLook(ask(m, at(10, 150, 1, 150), waits(4)), 'keep', 5, 10, 150, 1, 150);
});

test('truth:general records that jumped past several thresholds take one look - the next one in line', async () => {
  const m = await load();
  const sides = at(40, 160, 13, 40); // 0.22 / 0.88: nothing crosses
  const jumped = ask(m, sides);
  atLook(jumped, 'wait', 1, 40, 160, 13, 40);
  assert.equal(jumped.taken?.look, 1, '160 records with no look taken yet is the first look, not the fifth');
  saysLook(jumped.verdict.reason, 1);
  const twice = ask(m, sides, waits(1));
  assert.equal(twice.verdict.look, 2);
  assert.equal(twice.verdict.state, 'wait');
  atLook(ask(m, sides, waits(4)), 'keep', 5, 40, 160, 13, 40);
});

test('truth:general a failure mode no skill may be judged by: unjudged at once, whatever the records or the looks', async () => {
  const m = await load();
  const why = { undecidable: { reason: 'not verified today' } };
  betweenLooks(ask(m, at(3, 10, 2, 10), [], why), 'unjudged', 0);
  assert.match(ask(m, at(3, 10, 2, 10), [], why).verdict.reason, /"edit-target-miss"/);
  // 记录早就到了某一眼
  betweenLooks(ask(m, at(22, 150, 5, 150), [], why), 'unjudged', 0);
  // 试验已经结束：也不再把结束的那一句说一遍
  const ended = ask(m, at(22, 30, 5, 30)).taken!;
  const closed = ask(m, at(22, 150, 5, 150), [ended], why);
  betweenLooks(closed, 'unjudged', 1);
  assert.notEqual(closed.verdict, ended);
  // 空了很久：一样
  betweenLooks(ask(m, at(3, 10, 2, 10), [], { ...why, seatedDaysAgo: 400 }), 'unjudged', 0);
  // 假值不算：照常判
  for (const falsy of [null, undefined, 0, '']) {
    betweenLooks(ask(m, at(20, 29, 5, 40), [], { undecidable: falsy }), 'wait', 0);
  }
});

test('truth:general ninety days without a look: unjudged, counted from the last look when there was one and from the seating when there was none', async () => {
  const m = await load();
  // 一眼也没看过：从坐进去那天数
  const stale = ask(m, at(20, 29, 5, 40), [], { seatedDaysAgo: 90 });
  betweenLooks(stale, 'unjudged', 0);
  assert.match(stale.verdict.reason, /90/);
  assert.match(stale.verdict.reason, /"edit-target-miss"/);
  assert.doesNotMatch(stale.verdict.reason, /since look/, 'no look was ever taken');
  betweenLooks(ask(m, at(20, 29, 5, 40), [], { seatedDaysAgo: 89 }), 'wait', 0);
  // 不知道哪天坐进去的：不算超时
  betweenLooks(ask(m, at(20, 29, 5, 40), [], { seatedDaysAgo: null }), 'wait', 0);
  // 看过一眼：从那一眼数，不从坐进去那天数
  const idle = waits(1);
  idle[0]!.at = new Date(NOW - 90 * DAY).toISOString();
  const counted = ask(m, at(20, 45, 5, 40), idle, { seatedDaysAgo: 3 });
  betweenLooks(counted, 'unjudged', 1);
  assert.match(counted.verdict.reason, /since look 1/);
  assert.match(counted.verdict.reason, /90/);
  // 差一毫秒不到九十天
  const almost = waits(1);
  almost[0]!.at = new Date(NOW - 90 * DAY + 1).toISOString();
  betweenLooks(ask(m, at(20, 45, 5, 40), almost), 'wait', 1);
  // 坐进去五百天了，但上一眼才三天：不算超时
  const fresh = waits(1);
  fresh[0]!.at = new Date(NOW - 3 * DAY).toISOString();
  betweenLooks(ask(m, at(20, 45, 5, 40), fresh, { seatedDaysAgo: 500 }), 'wait', 1);
  // 到了下一眼：先看
  atLook(ask(m, at(25, 60, 3, 40), fresh, { seatedDaysAgo: 500 }), 'retire', 2, 25, 60, 3, 40);
  // 上一眼的时间读不出来：天数算不出来，不算超时
  const torn = waits(1);
  torn[0]!.at = 'yesterday';
  betweenLooks(ask(m, at(20, 45, 5, 40), torn), 'wait', 1);
});

test('truth:general the record of the trial: kept beside the skill and read back as written; another seating, a torn file or none is no look', async () => {
  const m = await load();
  const home = await mkdtemp(join(tmpdir(), 'trial-truth-'));
  const dir = join(home, 'skills', 'canary', 'x');
  const file = join(dir, 'SKILL.md');
  try {
    await mkdir(dir, { recursive: true });
    await writeFile(file, '# x\n', 'utf8');
    const seated = 1_765_000_000_000;
    const looks = waits(3);
    // 没有记录：从头开始
    assert.deepEqual(await m.readTrial(file, seated), []);
    await m.writeTrial(file, seated, looks);
    const text = await readFile(join(dir, 'trial.json'), 'utf8');
    assert.ok(text.endsWith('\n'), 'the file ends with a newline');
    assert.deepEqual(JSON.parse(text), { since: seated, looks });
    assert.deepEqual(await m.readTrial(file, seated), looks);
    // 技能被重新坐进去过：上一段的记录不算
    assert.deepEqual(await m.readTrial(file, seated + 1), []);
    assert.deepEqual(await m.readTrial(file, null), []);
    // 不知道哪天坐进去的：null 也是一段
    await m.writeTrial(file, null, looks);
    assert.deepEqual(await m.readTrial(file, null), looks);
    assert.deepEqual(await m.readTrial(file, seated), []);
    // 写坏了、不像一份记录
    for (const bad of ['{not json at all', JSON.stringify({ since: seated }), JSON.stringify({ since: seated, looks: 'none' }), JSON.stringify({ looks })]) {
      await writeFile(join(dir, 'trial.json'), bad, 'utf8');
      assert.deepEqual(await m.readTrial(file, seated), [], bad);
    }
    await rm(join(dir, 'trial.json'));
    assert.deepEqual(await m.readTrial(file, seated), []);
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 10 });
  }
});
