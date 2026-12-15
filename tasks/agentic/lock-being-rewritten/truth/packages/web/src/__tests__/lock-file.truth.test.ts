import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// 留出真值（判定器专用）。只从模块的两个导出看行为，不规定怎么实现。
// 模块还不存在的时候，每条用例各自去取、各自失败。

type Module = typeof import('../lock-file.ts');

async function load(): Promise<Module> {
  const mod = (await import('../lock-file.ts')) as Partial<Module>;
  assert.equal(typeof mod.parseLockClaim, 'function', 'parseLockClaim must be exported as a function');
  assert.equal(typeof mod.readLockFile, 'function', 'readLockFile must be exported as a function');
  return mod as Module;
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

/** 等一个约定自己落定（不走被拨快的时钟）。等不到，就是它排了等待。 */
async function settled<T>(promise: Promise<T>): Promise<{ ok: true; value: T } | { ok: false }> {
  let done: { value: T } | null = null;
  promise.then((value) => { done = { value }; }, () => { done = { value: undefined as T }; });
  for (let turn = 0; turn < 200 && done === null; turn++) await settle();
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
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    // 没有这个文件（或者读不了）：没有声明，和以前一样，不重试
    const missing = await settled(readLockFile(join(dir, 'none.lock')));
    assert.deepEqual(missing, { ok: true, value: null });
    const folder = join(dir, 'a-folder');
    mkdirSync(folder);
    assert.deepEqual(await settled(readLockFile(folder)), { ok: true, value: null });
    // 已经是一份声明：第一次读就答
    const good = join(dir, 'good.lock');
    writeFileSync(good, '{"pid":7,"port":7000}');
    assert.deepEqual(await settled(readLockFile(good)), { ok: true, value: { pid: 7, port: 7000 } });
    // 文件在、还不是声明，但只许读一次：读了这一次就叫它没有
    const empty = join(dir, 'empty.lock');
    writeFileSync(empty, '');
    assert.deepEqual(await settled(readLockFile(empty, 1)), { ok: true, value: null });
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
    // 60 毫秒之后它才被写成一份声明（默认是至多读 5 次、间隔 20 毫秒）
    setTimeout(() => writeFileSync(file, '{"pid":9,"port":7788}'), 60);
    const answer = readLockFile(file);
    for (let waited = 0; waited < 60; waited += 20) {
      mock.timers.tick(20);
      await settle();
    }
    assert.deepEqual(await answer, { pid: 9, port: 7788 });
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
    for (const gone of [20, 40, 60]) {
      mock.timers.tick(20);
      await settle();
      assert.deepEqual(await settled(answer), { ok: false }, `${gone}ms in: still waiting for the file to become a claim`);
    }
    mock.timers.tick(20);
    await settle();
    assert.deepEqual(await settled(answer), { ok: true, value: null });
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
    assert.deepEqual(await settled(twice), { ok: false });
    mock.timers.tick(5);
    await settle();
    assert.deepEqual(await settled(twice), { ok: true, value: null });
    // 同样的参数，但它在第 5 毫秒被写成了声明
    writeFileSync(file, '[]');
    setTimeout(() => writeFileSync(file, '{"pid":3,"port":3}'), 5);
    const lucky = readLockFile(file, 2, 5);
    assert.deepEqual(await settled(lucky), { ok: false });
    mock.timers.tick(5);
    await settle();
    assert.deepEqual(await lucky, { pid: 3, port: 3 });
    // 次数不到 1：读了这一次就叫它没有，不排等待
    writeFileSync(file, '');
    assert.deepEqual(await settled(readLockFile(file, 0, 5)), { ok: true, value: null });
  } finally {
    mock.timers.reset();
    rmSync(dir, { recursive: true, force: true });
  }
});
