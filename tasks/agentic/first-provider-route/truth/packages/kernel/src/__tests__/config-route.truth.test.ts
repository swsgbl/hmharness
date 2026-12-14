import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, saveProvider, upsertProvider } from '../config.ts';
import { resolveProvider } from '../types.ts';

// 留出真值(判定器专用)。只走公开 API(saveProvider / upsertProvider / loadConfig / resolveProvider),
// 不规定怎么实现。样本都是运行时拼出来的,没有一个是凭据。

/** a value standing in for a key: of no shape any rule knows */
const KEY = ['not', 'a', 'key', 'q7w8e9r0t1y2u3i4o5p6'].join('-');
const CLOUD = 'https://api.example.test/v1';
const LOCAL = 'http://127.0.0.1:11434/v1';
/** what a fresh install has: the provider `hmh init` leaves, empty */
const FRESH = { provider: { baseUrl: '', apiKey: '', model: '' }, maxTurns: 30 };

async function withHome<T>(config: unknown, run: (home: string) => Promise<T>): Promise<T> {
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
/** where a chat call goes now: address and model of the provider it resolved to */
const chatNow = async () => {
  const p = resolveProvider(await loadConfig(), 'chat');
  return [p.baseUrl, p.model] as const;
};

test('truth:repro after a fresh install, the first provider that is saved is where a chat call goes', async () => {
  await withHome(FRESH, async () => {
    await saveProvider('acme', { baseUrl: CLOUD, model: 'acme-one', apiKey: KEY });
    assert.deepEqual(await chatNow(), [CLOUD, 'acme-one']);
  });
});

test('truth:general a route that works today is never moved, whichever provider is added later', async () => {
  await withHome(
    { ...FRESH, providers: { old: { baseUrl: 'https://old.example.test/v1', apiKey: KEY, model: 'old-model' } }, routing: { chat: 'old' } },
    async () => {
      await saveProvider('added', { baseUrl: CLOUD, model: 'added-model', apiKey: KEY });
      assert.deepEqual(await chatNow(), ['https://old.example.test/v1', 'old-model']);
    },
  );
});

test('truth:general a provider saved without its key does not take the route; the same provider with the key does', async () => {
  await withHome(FRESH, async () => {
    await saveProvider('preset', { baseUrl: CLOUD, model: 'preset-model' });
    assert.deepEqual(await chatNow(), ['', ''], 'a public address with no key is not a way to go');
    await saveProvider('preset', { baseUrl: CLOUD, model: 'preset-model', apiKey: KEY });
    assert.deepEqual(await chatNow(), [CLOUD, 'preset-model']);
  });
});

test('truth:general a local model service needs no key: it takes the route, and nothing moves it', async () => {
  await withHome(FRESH, async () => {
    await saveProvider('local', { baseUrl: LOCAL, model: 'local-model' });
    assert.deepEqual(await chatNow(), [LOCAL, 'local-model']);
    await saveProvider('cloud', { baseUrl: CLOUD, model: 'cloud-model', apiKey: KEY });
    assert.deepEqual(await chatNow(), [LOCAL, 'local-model']);
  });
});

test('truth:general the settings page saves by the same rule, and the other routes are kept', async () => {
  await withHome({ ...FRESH, routing: { evolve: 'somewhere' } }, async (home) => {
    await upsertProvider({ name: 'web', baseUrl: CLOUD, model: 'web-model', apiKey: KEY });
    assert.deepEqual(await chatNow(), [CLOUD, 'web-model']);
    const raw = JSON.parse(await readFile(join(home, 'config.json'), 'utf8')) as { routing: Record<string, string>; providers: Record<string, { apiKey?: string; model: string }> };
    assert.deepEqual(raw.routing, { evolve: 'somewhere', chat: 'web' });
    assert.equal(raw.providers.web?.apiKey, KEY);
    assert.equal(raw.providers.web?.model, 'web-model');
  });
});
