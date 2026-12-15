import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// 留出真值（判定器专用）。只走模块导出的东西，不规定怎么实现；时刻都钉死，不依赖测试什么时候跑。
// 名字以 truth: 开头：判定器靠这个前缀把隐藏测试和可见测试分开数；truth:repro 是复现报告的那一条，其余是 truth:general。
// 模块还不存在的时候，每条用例各自去取、各自失败。

type Module = typeof import('../finetune-gate.ts');
type Row = Record<string, unknown>;
type Decision = Module['GateDecision'];
type GateOptions = Parameters<Module['decideFineTuneGate']>[1];

async function load(): Promise<Module> {
  const mod = (await import('../finetune-gate.ts')) as Partial<Module>;
  for (const name of ['gateNow', 'decideFineTuneGate', 'reusableUploads', 'pairsDigest', 'readDpoPairsHead', 'isFineTuneRetired', 'fineTuneRetirementNotice'] as const) {
    assert.equal(typeof mod[name], 'function', `${name} must be exported as a function`);
  }
  return mod as Module;
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** A pinned moment. */
const NOW = Date.parse('2026-11-27T10:00:00.000Z');
const ago = (ms: number): string => new Date(NOW - ms).toISOString();
const real = (ms: number, status = 'succeeded'): Row => ({ status, time: ago(ms) });
const failed = (ms: number, status = 'upload-failed'): Row => ({ status, time: ago(ms) });
/** The gate asked with a submission, seven days of cooldown, at the pinned moment - unless said otherwise. */
const gate = (m: Module, rows: Row[], more: Partial<GateOptions> = {}): Decision =>
  m.decideFineTuneGate(rows, { submit: true, auto: undefined, cooldownDays: 7, now: NOW, ...more });
const refuse = (d: Decision): string => {
  assert.equal(d.ok, false, 'the gate refuses');
  assert.ok(!d.ok);
  assert.equal(typeof d.reason, 'string');
  return d.reason;
};
const pass = (d: Decision): void => assert.deepEqual(d, { ok: true });

test('truth:general the statuses that mean nothing was trained', async () => {
  const m = await load();
  assert.deepEqual([...m.FAILED_STATUSES], ['staged', 'upload-failed']);
});

test('truth:general the clock the gate reads: the variable when it parses, the real clock otherwise', async () => {
  const m = await load();
  const saved = process.env.HMH_FINETUNE_NOW;
  try {
    process.env.HMH_FINETUNE_NOW = '2026-11-27T10:00:00.000Z';
    assert.equal(m.gateNow(), NOW);
    for (const bad of ['', 'not a moment', '2026-13-45']) {
      process.env.HMH_FINETUNE_NOW = bad;
      const read = m.gateNow();
      assert.ok(Math.abs(read - Date.now()) < 60_000, `${JSON.stringify(bad)}: the real clock was read (${read})`);
    }
    delete process.env.HMH_FINETUNE_NOW;
    assert.ok(Math.abs(m.gateNow() - Date.now()) < 60_000);
  } finally {
    if (saved === undefined) delete process.env.HMH_FINETUNE_NOW;
    else process.env.HMH_FINETUNE_NOW = saved;
  }
});

test('truth:repro the gate: a rehearsal passes, a switched-off switch refuses, a real submission cools down and a failed attempt waits a day', async () => {
  const m = await load();
  // 演练：不提交就不设门，后面什么都不看
  pass(gate(m, [real(HOUR)], { submit: false, auto: false, cooldownDays: 365 }));
  // 关了：只有明确的 false
  assert.match(refuse(gate(m, [], { auto: false })), /finetune\.auto=false/);
  pass(gate(m, [], { auto: undefined }));
  pass(gate(m, [], { auto: true }));
  // 冷却：一次真正的提交之后
  const cooling = refuse(gate(m, [real(2 * DAY)]));
  assert.match(cooling, /冷却/);
  assert.match(cooling, /7/);
  refuse(gate(m, [real(7 * DAY - 1)]));
  pass(gate(m, [real(7 * DAY)]));
  pass(gate(m, [real(7 * DAY)], { cooldownDays: 3 }));
  assert.match(refuse(gate(m, [real(2 * DAY)], { cooldownDays: 30 })), /30/);
  // 越靠后越新
  refuse(gate(m, [real(30 * DAY), real(1 * DAY)]));
  // 没有 status 的记录也算一次真正的提交
  refuse(gate(m, [{ time: ago(HOUR) }]));
  // 失败之后：默认等 24 小时
  const waiting = refuse(gate(m, [failed(23 * HOUR)]));
  assert.match(waiting, /24/);
  assert.match(waiting, /小时/);
  assert.match(waiting, /upload-failed/);
  refuse(gate(m, [failed(24 * HOUR - 1)]));
  pass(gate(m, [failed(24 * HOUR)]));
  // 等多久可以改
  refuse(gate(m, [failed(2 * HOUR)], { retryHours: 3 }));
  pass(gate(m, [failed(3 * HOUR)], { retryHours: 3 }));
  const staged = refuse(gate(m, [failed(2 * HOUR, 'staged')], { retryHours: 3 }));
  assert.match(staged, /3/);
  assert.match(staged, /staged/);
  // 失败不算提交：不进冷却
  pass(gate(m, [failed(2 * DAY)]));
  pass(gate(m, [failed(HOUR)], { retryHours: 0 }));
  // 真正的提交之后又失败过：答冷却那条
  assert.match(refuse(gate(m, [real(1 * DAY), failed(1 * HOUR)])), /冷却/);
  // 上次真正的提交和上次的失败都很久了：放行
  pass(gate(m, [real(30 * DAY), failed(3 * DAY)]));
  // 读不出来的时刻、比现在还晚的时刻：不拦
  pass(gate(m, [{ status: 'succeeded', time: 'yesterday' }]));
  pass(gate(m, [real(-DAY)]));
  pass(gate(m, [{ status: 'upload-failed', time: 'yesterday' }]));
  pass(gate(m, [failed(-HOUR)]));
  pass(gate(m, []));
});

test('truth:general an upload is reused only for the same pairs, only from a failed attempt, only with a file - and the newest such row wins', async () => {
  const { reusableUploads } = await load();
  const d1 = 'digest-one';
  const d2 = 'digest-two';
  assert.deepEqual(reusableUploads([{ status: 'upload-failed', pairsDigest: d1, trainFile: 'f1', evalFile: 'e1' }], d1), { trainFile: 'f1', evalFile: 'e1' });
  assert.deepEqual(reusableUploads([{ status: 'staged', pairsDigest: d1, trainFile: 'f1' }], d1), { trainFile: 'f1', evalFile: null });
  assert.deepEqual(reusableUploads([{ status: 'upload-failed', pairsDigest: d1, trainFile: 'f1', evalFile: 42 }], d1), { trainFile: 'f1', evalFile: null });
  assert.deepEqual(reusableUploads([{ status: 'upload-failed', pairsDigest: d2, trainFile: 'f1' }], d1), {}, 'other pairs');
  assert.deepEqual(reusableUploads([{ status: 'succeeded', pairsDigest: d1, trainFile: 'f1' }], d1), {}, 'an attempt that went through is no upload to reuse');
  assert.deepEqual(reusableUploads([{ status: 'upload-failed', pairsDigest: d1, trainFile: 7 }], d1), {}, 'no file named');
  assert.deepEqual(reusableUploads([], d1), {});
  assert.deepEqual(
    reusableUploads([{ status: 'upload-failed', pairsDigest: d1, trainFile: 'old' }, { status: 'staged', pairsDigest: d1, trainFile: 'new', evalFile: 'e' }], d1),
    { trainFile: 'new', evalFile: 'e' },
    'the newest failed attempt for these pairs',
  );
  assert.deepEqual(
    reusableUploads([{ status: 'staged', pairsDigest: d1, trainFile: 'old' }, { status: 'succeeded', pairsDigest: d1, trainFile: 'done' }], d1),
    { trainFile: 'old', evalFile: null },
    'a later attempt that went through does not hide the earlier upload',
  );
});

test('truth:general one digest for the two files, in their order, with a NUL between', async () => {
  const { pairsDigest } = await load();
  const sha = (text: string): string => createHash('sha256').update(text).digest('hex');
  assert.equal(pairsDigest('', ''), sha('\u0000'));
  assert.equal(pairsDigest('a', 'b'), sha('a\u0000b'));
  assert.match(pairsDigest('train', 'eval'), /^[0-9a-f]{64}$/);
  assert.notEqual(pairsDigest('a', 'b'), pairsDigest('b', 'a'), 'the order of the two files counts');
  assert.notEqual(pairsDigest('a', 'b'), pairsDigest('ab', ''), 'the NUL between them counts');
  assert.notEqual(pairsDigest('a', 'b'), pairsDigest('a', 'c'));
});

test('truth:general the head of a pairs file: the first rows per side in file order, totals over the whole file, torn lines counted and never fatal', async () => {
  const m = await load();
  const home = await mkdtemp(join(tmpdir(), 'finetune-truth-'));
  try {
    const file = join(home, 'pairs.jsonl');
    const row = (prompt: string, extra = ''): string => `{"prompt":"${prompt}","chosen":"c","rejected":"r"${extra}}`;
    // 一行 CRLF、一行只有空白、一行写坏了、最后一行没有换行符；split 大小写敏感
    await writeFile(file, [row('p1'), `${row('e1', ',"split":"eval"')}\r`, '   ', '{not json', row('p2', ',"split":"Eval"'), row('e2', ',"split":"eval","source":"s"')].join('\n'), 'utf8');
    const shape = async (train: number, eval_: number) => {
      const r = await m.readDpoPairsHead(file, { train, eval: eval_ });
      return { train: r.train.map((x) => x.prompt), eval: r.eval.map((x) => x.prompt), trainTotal: r.trainTotal, evalTotal: r.evalTotal, bad: r.bad };
    };
    assert.deepEqual(await shape(1, 1), { train: ['p1'], eval: ['e1'], trainTotal: 2, evalTotal: 2, bad: 1 });
    assert.deepEqual(await shape(10, 10), { train: ['p1', 'p2'], eval: ['e1', 'e2'], trainTotal: 2, evalTotal: 2, bad: 1 });
    assert.deepEqual(await shape(0, 0), { train: [], eval: [], trainTotal: 2, evalTotal: 2, bad: 1 }, 'the totals are over the whole file whatever the quota');
    const first = await m.readDpoPairsHead(file, { train: 5, eval: 5 });
    assert.deepEqual(first.eval[0], { prompt: 'e1', chosen: 'c', rejected: 'r', split: 'eval' });
    assert.deepEqual(first.eval[1], { prompt: 'e2', chosen: 'c', rejected: 'r', split: 'eval', source: 's' });
    // 空文件
    const empty = join(home, 'empty.jsonl');
    await writeFile(empty, '', 'utf8');
    assert.deepEqual(await m.readDpoPairsHead(empty, { train: 3, eval: 3 }), { train: [], eval: [], trainTotal: 0, evalTotal: 0, bad: 0 });
    // 文件不在：报错，不答一份空的
    await assert.rejects(m.readDpoPairsHead(join(home, 'nowhere.jsonl'), { train: 1, eval: 1 }));
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 10 });
  }
});

test('truth:general a provider that switched its fine-tuning off: from the day it says, by the UTC calendar, not the day before', async () => {
  const m = await load();
  const backend = { label: 'Example Lab', retired: { since: '2026-11-16', source: 'the console notice', quote: 'gone from November 16' } } as never;
  const plain = { label: 'Other Lab' } as never;
  assert.equal(m.isFineTuneRetired(plain, new Date('2027-01-01T00:00:00Z')), false);
  assert.equal(m.isFineTuneRetired(backend, new Date('2026-11-16T00:00:00.000Z')), true, 'the day itself, at midnight UTC');
  assert.equal(m.isFineTuneRetired(backend, new Date('2026-11-15T23:59:59.999Z')), false, 'the day before');
  assert.equal(m.isFineTuneRetired(backend, new Date('2026-11-16T00:00:00+08:00')), false, 'midnight eight hours east of UTC is still the day before');
  assert.equal(m.isFineTuneRetired(backend, new Date('2026-11-16T08:00:00+08:00')), true);
  assert.equal(m.fineTuneRetirementNotice(plain, new Date('2027-01-01T00:00:00Z')), null);
  assert.equal(m.fineTuneRetirementNotice(backend, new Date('2026-11-15T23:59:59.999Z')), null);
  const notice = m.fineTuneRetirementNotice(backend, new Date('2026-11-16T00:00:00.000Z'));
  assert.equal(typeof notice, 'string');
  for (const part of ['Example Lab', '2026-11-16', 'the console notice', 'gone from November 16', '已下线']) {
    assert.ok(String(notice).includes(part), `the notice says ${part}: ${notice}`);
  }
  // 不传时刻：现在——这个下线日早就过了
  assert.equal(typeof m.fineTuneRetirementNotice(backend), 'string');
});
