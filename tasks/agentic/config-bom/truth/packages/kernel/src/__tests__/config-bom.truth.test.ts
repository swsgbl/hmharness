import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as config from '../config.ts';

// 留出真值(判定器专用)。只走公开 API,不规定怎么实现。样本都是运行时拼出来的,没有一个是凭据。
// 这个文件在起始工作区上也要能加载(对照要求真值真的跑了):修复才导出的函数按名字取,
// 缺了就让用到它的那一条用例失败,而不是整个文件加载不了。

const exported = (name: string): ((...args: never[]) => unknown) => {
  const f = (config as unknown as Record<string, unknown>)[name];
  assert.equal(typeof f, 'function', `${name} is exported`);
  return f as (...args: never[]) => unknown;
};
const resetWarnings = (): void => {
  const f = (config as unknown as Record<string, unknown>).setConfigWarningSinkForTests;
  if (typeof f === 'function') (f as (sink: null) => void)(null);
};
const loadConfig = config.loadConfig;
const patchConfig = config.patchConfig;
const saveProvider = config.saveProvider;
const setChatRoute = config.setChatRoute;
const setLocale = config.setLocale;
const readConfigObjectSafe = (file: string) => exported('readConfigObjectSafe')(file) as Promise<Record<string, unknown>>;
const parseJsonText = (text: string) => exported('parseJsonText')(text);
const setWarningSink = (sink: (line: string) => void) => exported('setConfigWarningSinkForTests')(sink);

const BOM = String.fromCharCode(0xfeff);
const KEY = ['not', 'a', 'key', 'q7w8e9r0t5y4u3i2'].join('-');
const ACME = { baseUrl: 'https://api.example.test/v1', apiKey: KEY, model: 'acme-one' };
const WHOLE = { provider: { baseUrl: '', apiKey: '', model: '' }, maxTurns: 44, providers: { acme: ACME }, routing: { chat: 'acme' } };
const BROKEN = '{"provider": {"baseUrl": "https://api.example.test/v1", "apiKey": "cut-off-here';

async function withFile<T>(content: string | null, run: (home: string, file: string) => Promise<T>): Promise<T> {
  const home = await mkdtemp(join(tmpdir(), 'hmh-truth-'));
  const prev = process.env.HMH_HOME;
  process.env.HMH_HOME = home;
  const file = join(home, 'config.json');
  try {
    if (content !== null) await writeFile(file, content, 'utf8');
    return await run(home, file);
  } finally {
    resetWarnings();
    if (prev === undefined) delete process.env.HMH_HOME;
    else process.env.HMH_HOME = prev;
    await rm(home, { recursive: true, force: true, maxRetries: 5 });
  }
}

test('truth:repro a config.json with a byte order mark in front of it is read', async () => {
  await withFile(BOM + JSON.stringify(WHOLE), async () => {
    const cfg = await loadConfig();
    assert.equal(cfg.maxTurns, 44);
    assert.equal(cfg.provider.baseUrl, ACME.baseUrl);
    assert.equal(cfg.provider.apiKey, KEY);
    assert.equal(cfg.providers?.acme?.model, 'acme-one');
  });
});

test('truth:repro one change on a config with a byte order mark keeps the providers that were in it', async () => {
  await withFile(BOM + JSON.stringify(WHOLE), async (_home, file) => {
    await saveProvider('second', { baseUrl: 'https://second.example.test/v1', model: 'second-model', apiKey: KEY });
    const raw = JSON.parse(await readFile(file, 'utf8')) as { providers: Record<string, { apiKey?: string; model: string }>; maxTurns: number };
    assert.deepEqual([raw.providers.acme?.apiKey, raw.providers.acme?.model, raw.maxTurns], [KEY, 'acme-one', 44]);
    assert.equal(raw.providers.second?.model, 'second-model');
  });
});

test('truth:general a config that cannot be parsed stops the change: nothing is written over it', async () => {
  await withFile(BROKEN, async (_home, file) => {
    const change = { baseUrl: 'https://x.example.test/v1', model: 'm' };
    await assert.rejects(saveProvider('a', { ...change, apiKey: KEY }), (e: Error) => e.message.includes(file));
    await assert.rejects(setLocale('en'), (e: Error) => e.message.includes(file));
    await assert.rejects(setChatRoute('a'), (e: Error) => e.message.includes(file));
    await assert.rejects(patchConfig({ maxTurns: 9 }), (e: Error) => e.message.includes(file));
    assert.equal(await readFile(file, 'utf8'), BROKEN, 'the file is as it was');
  });
  await withFile('[1, 2, 3]', async (_home, file) => {
    await assert.rejects(setLocale('en'));
    assert.equal(await readFile(file, 'utf8'), '[1, 2, 3]');
  });
});

test('truth:general a config that cannot be parsed reads as the defaults, and that is said once', async () => {
  await withFile(BROKEN, async (_home, file) => {
    const said: string[] = [];
    setWarningSink((line) => said.push(line));
    assert.equal((await loadConfig()).maxTurns, 25);
    assert.equal((await loadConfig()).maxTurns, 25);
    assert.equal(said.length, 1, said.join('\n'));
    assert.ok(said[0]!.includes(file), said[0]);
  });
});

test('truth:general an empty file is a config not filled in yet, and the read-only helpers never throw', async () => {
  await withFile('', async (_home, file) => {
    const said: string[] = [];
    setWarningSink((line) => said.push(line));
    assert.equal((await loadConfig()).maxTurns, 25);
    assert.equal(said.length, 0);
  });
  await withFile(BOM + JSON.stringify({ a: 1 }), async (_home, file) => {
    assert.deepEqual(await readConfigObjectSafe(file), { a: 1 });
    assert.deepEqual(parseJsonText(BOM + '{"b": 2}'), { b: 2 });
  });
  await withFile(BROKEN, async (_home, file) => assert.deepEqual(await readConfigObjectSafe(file), {}));
  await withFile(null, async (_home, file) => {
    assert.deepEqual(await readConfigObjectSafe(file), {});
    assert.deepEqual(parseJsonText('{"c": 3}'), { c: 3 });
  });
});
