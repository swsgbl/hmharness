import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../config.ts';
import { resolveProvider } from '../types.ts';

// 留出真值(判定器专用)。只走公开 API(loadConfig / resolveProvider),不规定怎么实现。
// 样本都是运行时拼出来的,没有一个是凭据。

const fossil = { baseUrl: 'https://old.example.test/v4', apiKey: ['fossil', 'value', 'q1w2e3r4t5y6u7i8'].join('-'), model: 'old-model' };
const live = { baseUrl: 'https://live.example.test/v4', apiKey: ['live', 'value', 'z9x8c7v6b5n4m3l2'].join('-'), model: 'live-model' };

async function withConfig<T>(config: unknown, run: (home: string) => Promise<T>): Promise<T> {
  const home = await mkdtemp(join(tmpdir(), 'hmh-truth-'));
  const prev = process.env.HMH_HOME;
  process.env.HMH_HOME = home;
  try {
    await writeFile(join(home, 'config.json'), JSON.stringify(config));
    return await run(home);
  } finally {
    if (prev === undefined) delete process.env.HMH_HOME;
    else process.env.HMH_HOME = prev;
    await rm(home, { recursive: true, force: true, maxRetries: 5 });
  }
}
const top = (p: { baseUrl: string; apiKey: string; model: string }) => [p.baseUrl, p.apiKey, p.model];

test('truth:repro the top-level provider is the routed one: a key that was rotated away never ships out', async () => {
  await withConfig({ provider: fossil, providers: { live }, routing: { chat: 'live', evolve: 'live' } }, async () => {
    const cfg = await loadConfig();
    assert.deepEqual(top(cfg.provider), top(live));
    assert.equal(resolveProvider(cfg, 'evolve').apiKey, live.apiKey);
    assert.equal(resolveProvider(cfg, 'chat').apiKey, live.apiKey);
  });
});

test('truth:general with only evolve routed, the top-level provider follows it', async () => {
  await withConfig({ provider: fossil, providers: { live }, routing: { evolve: 'live' } }, async () => {
    assert.deepEqual(top((await loadConfig()).provider), top(live));
  });
});

test('truth:general without a routing, the top-level provider is what the file says', async () => {
  await withConfig({ provider: fossil, providers: { live } }, async () => {
    assert.deepEqual(top((await loadConfig()).provider), top(fossil));
  });
});

test('truth:general a routing that names nothing with an address leaves the top-level provider alone', async () => {
  await withConfig({ provider: fossil, providers: { live }, routing: { chat: 'ghost', evolve: 'ghost' } }, async () => {
    assert.deepEqual(top((await loadConfig()).provider), top(fossil));
  });
  await withConfig({ provider: fossil, providers: { broken: { model: 'no-address' } }, routing: { chat: 'broken' } }, async () => {
    assert.deepEqual(top((await loadConfig()).provider), top(fossil));
  });
});

test('truth:general the routed provider comes whole, with its own optional settings', async () => {
  const tuned = { ...live, timeoutMs: 240_000, authHeader: 'X-Api-Key' };
  await withConfig({ provider: fossil, providers: { tuned }, routing: { chat: 'tuned' } }, async () => {
    const p = (await loadConfig()).provider;
    assert.deepEqual([p.timeoutMs, p.authHeader], [240_000, 'X-Api-Key']);
  });
});

test('truth:general reading the configuration writes nothing', async () => {
  await withConfig({ provider: fossil, providers: { live }, routing: { chat: 'live' } }, async (home) => {
    const before = await readFile(join(home, 'config.json'), 'utf8');
    await loadConfig();
    await loadConfig();
    assert.equal(await readFile(join(home, 'config.json'), 'utf8'), before);
  });
});
