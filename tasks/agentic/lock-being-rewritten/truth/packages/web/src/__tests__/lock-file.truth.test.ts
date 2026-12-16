import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';

// 留出真值（判定器专用）。只从模块的两个导出看行为，不规定怎么实现——包括怎么读文件。
// 等待由假时钟管（题面要求等待走全局的 setTimeout），但每拨一次之后让出一段真实时间：
// 一次真实的文件读要走线程池，不在假时钟上。到 2026-12-16 为止这里每拨一次只让出一个
// setImmediate，异步读文件的实现（await readFile）在复现例上挂住——读还没回来，时钟已经
// 拨到了头（website/evidence/experiments/prereg-eval-2026-12-14/stage0-v2.md）。
// 模块还不存在的时候，每条用例各自去取、各自失败。

type Module = typeof import('../lock-file.ts');

async function load(): Promise<Module> {
  const mod = (await import('../lock-file.ts')) as Partial<Module>;
  assert.equal(typeof mod.parseLockClaim, 'function', 'parseLockClaim must be exported as a function');
  assert.equal(typeof mod.readLockFile, 'function', 'readLockFile must be exported as a function');
  return mod as Module;
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

/** 让出事件循环，直到过去至少 `ms` 毫秒的真实时间。不走 setTimeout：这些用例的时钟是假的。 */
async function pass(ms: number): Promise<void> {
  const until = performance.now() + ms;
  while (performance.now() < until) await settle();
}

/** 一次真实的文件读来得及完成的真实时间（读一个几十字节的小文件通常不到一毫秒）。 */
const READ_MS = 30;

/** 拨一次假时钟 `ms` 毫秒，然后让出真实时间：这一轮里排上的等待被触发，它引发的那次读来得及完成。 */
async function wind(ms: number): Promise<void> {
  mock.timers.tick(ms);
  await pass(READ_MS);
}

/** 最多等 `withinMs` 毫秒的真实时间，看一个约定落定了没有。等不到，就是它还在等。 */
async function settled<T>(promise: Promise<T>, withinMs: number): Promise<{ ok: true; value: T } | { ok: false }> {
  let done: { value: T } | null = null;
  promise.then((value) => { done = { value }; }, () => { done = { value: undefined as T }; });
  await settle(); // a promise that is already settled is seen in the turn after it was asked
  const until = performance.now() + withinMs;
  while (done === null && performance.now() < until) await settle();
  return done ? { ok: true, value: done.value } : { ok: false };
}

function room(): string {
  return mkdtempSync(join(tmpdir(), 'lock-truth-'));
}

// 名字以 truth: 开头：判定器靠这个前缀把隐藏测试和可见测试分开数；truth:repro 是复现报告的那一条，其余是 truth:general。
test('truth:general parseLockClaim: what is a claim and what is not', async () => {
  const { parseLockClaim } = await load();
  assert.deepEqual(parseLockClaim('{"pid":123,"port":7788}'), { pid: 123, port: 7788 });
  assert.deepEqual(parseLockClaim('{\n  "port": 7788,\n  "pid": 123\n}\n'), { port: 7788, pid: 123 }, 'a pretty-printed file is a claim');
  // 是一个 JSON 对象就算，字段原样保留，不校验
  assert.deepEqual(parseLockClaim('{"pid":"not a number","extra":true}'), { pid: 'not a number', extra: true });
  assert.deepEqual(parseLockClaim('{}'), {});
  // 正在被改写的那一瞬间：空的，或者写到一半的
  assert.equal(parseLockClaim(''), undefined);
  assert.equal(parseLockClaim('   \n'), undefined);
  assert.equal(parseLockClaim('{"pid":12'), undefined);
  assert.equal(parseLockClaim('{"pid":12,"port":77'), undefined);
  // 是 JSON，但不是对象
  assert.equal(parseLockClaim('null'), undefined);
  assert.equal(parseLockClaim('[{"pid":1}]'), undefined);
  assert.equal(parseLockClaim('[]'), undefined);
  assert.equal(parseLockClaim('42'), undefined);
  assert.equal(parseLockClaim('"pid"'), undefined);
  assert.equal(parseLockClaim('true'), undefined);
  // 根本不是 JSON
  assert.equal(parseLockClaim('pid 123'), undefined);
});

test('truth:general readLockFile: no file, unreadable, already a claim, one read allowed - none of them waits', async () => {
  const { readLockFile } = await load();
  const dir = room();
  // 时钟拨成假的，一次也不拨：排了等待的就永远等下去
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    // 没有这个文件（或者读不了）：没有声明，和以前一样，不重试
    assert.deepEqual(await settled(readLockFile(join(dir, 'none.lock')), 1000), { ok: true, value: null });
    const folder = join(dir, 'a-folder');
    mkdirSync(folder);
    assert.deepEqual(await settled(readLockFile(folder), 1000), { ok: true, value: null });
    // 已经是一份声明：第一次读就答
    const good = join(dir, 'good.lock');
    writeFileSync(good, '{"pid":7,"port":7000}');
    assert.deepEqual(await settled(readLockFile(good), 1000), { ok: true, value: { pid: 7, port: 7000 } });
    // 文件在、还不是声明，但只许读一次：读了这一次就叫它没有
    const empty = join(dir, 'empty.lock');
    writeFileSync(empty, '');
    assert.deepEqual(await settled(readLockFile(empty, 1), 1000), { ok: true, value: null });
  } finally {
    mock.timers.reset();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('truth:repro readLockFile: the file is there and is not yet a claim - read again after a moment and hand back the claim once it is written', async () => {
  const { readLockFile } = await load();
  const dir = room();
  const file = join(dir, 'host.lock');
  writeFileSync(file, '');
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const answer = readLockFile(file);
    await pass(READ_MS); // 第一次读完了：还不是声明，它在等
    await wind(20);
    await wind(20); // 又读了两次，还是空的
    assert.deepEqual(await settled(answer, 0), { ok: false }, 'called missing before the file had its moment');
    // 第四次读之前它被写成了声明
    writeFileSync(file, '{"pid":9,"port":7788}');
    await wind(20);
    assert.deepEqual(await settled(answer, 1000), { ok: true, value: { pid: 9, port: 7788 } });
  } finally {
    mock.timers.reset();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('truth:general readLockFile: never a claim - by default five reads (four gaps of 20 ms) before it is called missing', async () => {
  const { readLockFile } = await load();
  const dir = room();
  const file = join(dir, 'host.lock');
  writeFileSync(file, '{"pid":12');
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const answer = readLockFile(file);
    await pass(READ_MS); // 第一次读完了
    // 时间在走、时钟没拨：它必须还在等。排了真实计时器的等待这时候早就落定了（四个间隔一共 80 毫秒）
    await pass(150);
    assert.deepEqual(await settled(answer, 0), { ok: false }, 'settled while the clock stood still: its waiting does not go through setTimeout');
    for (const gone of [20, 40, 60]) {
      await wind(20);
      assert.deepEqual(await settled(answer, 0), { ok: false }, `${gone}ms in: still waiting for the file to become a claim`);
    }
    await wind(20);
    assert.deepEqual(await settled(answer, 1000), { ok: true, value: null }, 'four gaps of 20 ms: the fifth read, then missing');
  } finally {
    mock.timers.reset();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('truth:general readLockFile: the count and the gap are what the arguments say', async () => {
  const { readLockFile } = await load();
  const dir = room();
  const file = join(dir, 'host.lock');
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    // 至多读 2 次、间隔 5 毫秒：第一个 5 毫秒之后才有结论
    writeFileSync(file, '');
    const twice = readLockFile(file, 2, 5);
    await pass(READ_MS);
    assert.deepEqual(await settled(twice, 0), { ok: false });
    await wind(5);
    assert.deepEqual(await settled(twice, 1000), { ok: true, value: null });
    // 同样的参数，但两次读之间它被写成了声明
    writeFileSync(file, '[]');
    const lucky = readLockFile(file, 2, 5);
    await pass(READ_MS); // 第一次读完了
    writeFileSync(file, '{"pid":3,"port":3}');
    await wind(5);
    assert.deepEqual(await settled(lucky, 1000), { ok: true, value: { pid: 3, port: 3 } });
    // 间隔不多不少：说好 50 毫秒，49 毫秒的时候不读，50 毫秒的时候读到
    writeFileSync(file, '[]');
    const paced = readLockFile(file, 2, 50);
    await pass(READ_MS); // 第一次读完了
    writeFileSync(file, '{"pid":4,"port":4}');
    mock.timers.tick(49);
    await pass(READ_MS);
    assert.deepEqual(await settled(paced, 0), { ok: false }, 'read again before its 50 ms were up');
    await wind(1);
    assert.deepEqual(await settled(paced, 1000), { ok: true, value: { pid: 4, port: 4 } }, 'no second read after its 50 ms were up');
    // 次数不到 1 也好、等于 1 也好：读了这一次就叫它没有，不排任何等待
    writeFileSync(file, '');
    assert.deepEqual(await settled(readLockFile(file, 0, 5), 1000), { ok: true, value: null });
    assert.deepEqual(await settled(readLockFile(file, 1, 5), 1000), { ok: true, value: null });
  } finally {
    mock.timers.reset();
    rmSync(dir, { recursive: true, force: true });
  }
});
