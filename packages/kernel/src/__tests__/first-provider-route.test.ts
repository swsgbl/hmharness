/**
 * The first provider a user saves becomes the chat route (2026-12-13). Until
 * then `/config` said "已保存" and the next message died on the empty default
 * with "Failed to parse URL from /v1/chat/completions"; the way out was
 * `/model <name>`, which nothing mentioned. The route moves only when a chat
 * call had nowhere usable to go - a setup that works today stays where it is.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initHome, loadConfig, saveProvider, upsertProvider } from '../config.ts';
import { chat } from '../provider.ts';
import { listProviders, resolveProvider } from '../types.ts';

const KEY = 'SENTINEL-NOT-A-REAL-KEY-7f3a9c';
// a public endpoint: a name with dots, nothing private about it
const CLOUD = 'https://cloud.example/v1';
// the default `hmh init` writes: an address, a key and a model, all empty
const EMPTY_DEFAULT = { baseUrl: '', apiKey: '', model: '' };
const ENV = ['HMH_API_KEY', 'HMH_BASE_URL', 'HMH_MODEL'] as const;

/** A home of its own, with the three environment variables that fill the
 *  default provider taken out for the duration. */
async function withHome<T>(fn: (home: string, file: string) => Promise<T>): Promise<T> {
  const home = await mkdtemp(join(tmpdir(), 'hmh-route-'));
  const prev = process.env.HMH_HOME;
  const env = ENV.map((k) => process.env[k]);
  process.env.HMH_HOME = home;
  for (const k of ENV) delete process.env[k];
  try { return await fn(home, join(home, 'config.json')); }
  finally {
    if (prev === undefined) delete process.env.HMH_HOME; else process.env.HMH_HOME = prev;
    ENV.forEach((k, i) => { if (env[i] === undefined) delete process.env[k]; else process.env[k] = env[i]; });
    await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
}

async function readRaw(file: string): Promise<Record<string, any>> {
  return JSON.parse(await readFile(file, 'utf8'));
}

/** A model service on this machine. It answers every request with the same
 *  words and remembers the key each one carried. */
async function standIn(): Promise<{ baseUrl: string; keys: Array<string | undefined>; close: () => Promise<void> }> {
  const keys: Array<string | undefined> = [];
  const srv: Server = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      keys.push(req.headers.authorization);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        id: 'stand-in', object: 'chat.completion', model: JSON.parse(body || '{}').model,
        choices: [{ index: 0, message: { role: 'assistant', content: 'pong from the stand-in' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }));
    });
  });
  await new Promise<void>((ok) => { srv.listen(0, '127.0.0.1', ok); });
  const port = (srv.address() as { port: number }).port;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    keys,
    close: () => new Promise<void>((ok) => { srv.close(() => ok()); }),
  };
}

test('a fresh home: the first provider saved becomes the chat route, and a chat call reaches it', async () => {
  const svc = await standIn();
  try {
    await withHome(async (_home, file) => {
      await initHome();
      assert.equal(resolveProvider(await loadConfig(), 'chat').baseUrl, '', 'the state a new install starts in');
      const cfg = await saveProvider('demo', { baseUrl: svc.baseUrl, model: 'm-1', apiKey: KEY });
      assert.equal(cfg.routing?.chat, 'demo', 'saved = current');
      assert.equal(resolveProvider(cfg, 'chat').baseUrl, svc.baseUrl);
      assert.equal(cfg.provider.model, 'm-1', 'the legacy provider follows the route');
      assert.deepEqual(listProviders(cfg).find((p) => p.name === 'demo')?.purposes, ['chat', 'evolve', 'bench'], 'the model list marks it');
      assert.equal((await readRaw(file)).routing.chat, 'demo', 'written to config.json');
      // the way the session uses it: no /model in between
      const reply = await chat(resolveProvider(await loadConfig(), 'chat'), [{ role: 'user', content: 'ping' }], undefined, { retry: { attempts: 1, baseMs: 10 }, timeoutMs: 5000 });
      assert.equal(reply.message.content, 'pong from the stand-in');
      assert.deepEqual(svc.keys, ['Bearer ' + KEY], 'one request, carrying the key that was just saved');
    });
  } finally { await svc.close(); }
});

test('the second provider saved does not move the route', async () => {
  await withHome(async (_home, file) => {
    await initHome();
    await saveProvider('demo', { baseUrl: CLOUD, model: 'm-1', apiKey: KEY });
    await saveProvider('other', { baseUrl: 'https://other.example/v1', model: 'm-2', apiKey: KEY });
    const cfg = await loadConfig();
    assert.equal(cfg.routing?.chat, 'demo');
    assert.equal(resolveProvider(cfg, 'chat').model, 'm-1');
    // editing the current one keeps it current
    await saveProvider('demo', { baseUrl: CLOUD, model: 'm-1b' });
    const raw = await readRaw(file);
    assert.equal(raw.routing.chat, 'demo');
    assert.equal(Object.keys(raw.providers).sort().join(','), 'demo,other', 'both providers are still there');
  });
});

test('a preset saved without its key never takes the route; the one the key is pasted into does', async () => {
  await withHome(async (_home, file) => {
    await initHome();
    // the web's "添加预设" and an edit that leaves the key blank
    await saveProvider('first', { baseUrl: CLOUD, model: 'm', apiKey: '' });
    assert.equal((await readRaw(file)).routing, undefined, 'no key, no route');
    await saveProvider('second', { baseUrl: 'https://second.example/v1', model: 'm2' });
    assert.equal((await readRaw(file)).routing, undefined, 'still nothing that can serve');
    const cfg = await saveProvider('second', { baseUrl: 'https://second.example/v1', model: 'm2', apiKey: KEY });
    assert.equal(cfg.routing?.chat, 'second', 'the one that can serve now');
    assert.ok(cfg.providers?.first, 'the other preset is kept');
    assert.equal(cfg.providers.first.apiKey, undefined);
  });
});

test('a local service needs no key: saved without one, it takes the route', async () => {
  for (const baseUrl of [
    'http://127.0.0.1:11434/v1', 'http://localhost:1234/v1', 'http://my-box.localhost:1234/v1', 'http://[::1]:8080/v1',
    'http://10.0.0.5:11434/v1', 'http://172.16.0.9:8000/v1', 'http://172.31.255.254:8000/v1',
    'http://ollama:11434/v1',
  ]) {
    await withHome(async (_home, file) => {
      await initHome();
      const cfg = await saveProvider('local', { baseUrl, model: 'm' });
      assert.equal(cfg.routing?.chat, 'local', `${baseUrl} is a local service`);
      assert.equal((await readRaw(file)).routing.chat, 'local');
    });
  }
});

test('a public endpoint without a key is not a local service, whatever its address looks like', async () => {
  for (const baseUrl of [
    'https://cloud.example/v1', 'https://203.0.113.10/v1', 'https://172.32.0.1/v1', 'https://172.15.0.1/v1',
    'http://[2001:db8::1]:8000/v1', 'http://example.localhost.evil.example/v1',
  ]) {
    await withHome(async (_home, file) => {
      await initHome();
      const cfg = await saveProvider('far', { baseUrl, model: 'm' });
      assert.equal(cfg.routing, undefined, `${baseUrl} wants a key`);
      assert.equal((await readRaw(file)).routing, undefined);
    });
  }
});

test('a setup that works today is never moved, whichever provider gets added', async () => {
  const working: Array<[string, Record<string, unknown>, string]> = [
    ['the old single provider block', { provider: { baseUrl: 'https://old.example/v1', apiKey: 'k-old', model: 'old-model' } }, 'old-model'],
    ['a local service without a key', { provider: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'local-model' } }, 'local-model'],
    ['a route to another named provider', {
      provider: { ...EMPTY_DEFAULT },
      providers: { main: { baseUrl: 'https://main.example/v1', apiKey: 'k-main', model: 'main-model' } },
      routing: { chat: 'main', evolve: 'main' },
    }, 'main-model'],
    ['a route to a local named provider', {
      provider: { ...EMPTY_DEFAULT },
      providers: { box: { baseUrl: 'http://10.0.0.5:11434/v1', model: 'box-model' } },
      routing: { chat: 'box' },
    }, 'box-model'],
  ];
  for (const [what, config, model] of working) {
    await withHome(async (_home, file) => {
      await writeFile(file, JSON.stringify(config, null, 2), 'utf8');
      const cfg = await saveProvider('added', { baseUrl: CLOUD, model: 'added-model', apiKey: KEY });
      assert.equal(resolveProvider(cfg, 'chat').model, model, `${what}: chat stays where it was`);
      const raw = await readRaw(file);
      assert.notEqual(raw.routing?.chat, 'added', `${what}: the route is not written`);
      assert.deepEqual(raw.routing, config.routing, `${what}: routing as it was`);
      assert.equal(raw.provider?.apiKey, (config.provider as { apiKey?: string }).apiKey, `${what}: the default block as it was`);
    });
  }
});

test('a key that comes from the environment serves chat: the route is left alone', async () => {
  await withHome(async (_home, file) => {
    process.env.HMH_BASE_URL = 'https://env.example/v1';
    process.env.HMH_API_KEY = 'k-env';
    try {
      await initHome();
      const cfg = await saveProvider('added', { baseUrl: CLOUD, model: 'added-model', apiKey: KEY });
      assert.equal(resolveProvider(cfg, 'chat').model, '', 'the environment provider, with its empty model');
      assert.equal((await readRaw(file)).routing, undefined);
    } finally {
      delete process.env.HMH_BASE_URL;
      delete process.env.HMH_API_KEY;
    }
  });
});

test('a route to a provider that cannot serve is handed over; the other routing keys are kept', async () => {
  await withHome(async (_home, file) => {
    await writeFile(file, JSON.stringify({
      locale: 'en', maxTurns: 7, provider: { ...EMPTY_DEFAULT },
      providers: { preset: { baseUrl: CLOUD, model: 'preset-model' } },
      routing: { chat: 'preset', vision: 'preset', bench: 'preset' },
    }), 'utf8');
    const cfg = await saveProvider('live', { baseUrl: CLOUD, model: 'live-model', apiKey: KEY });
    assert.equal(cfg.routing?.chat, 'live', 'chat goes to the one with a key');
    assert.equal(resolveProvider(cfg, 'vision').model, 'preset-model', 'vision is not this change to make');
    const raw = await readRaw(file);
    assert.deepEqual(raw.routing, { chat: 'live', vision: 'preset', bench: 'preset' });
    assert.equal(raw.locale, 'en', 'other settings kept');
    assert.equal(raw.maxTurns, 7);
    assert.deepEqual(raw.provider, EMPTY_DEFAULT, 'the default block is not rewritten');
  });
});

test('a route that names a provider nobody has takes the one that arrives', async () => {
  await withHome(async (_home, file) => {
    await writeFile(file, JSON.stringify({ provider: { ...EMPTY_DEFAULT }, routing: { chat: 'ghost' } }), 'utf8');
    const cfg = await saveProvider('real', { baseUrl: CLOUD, model: 'real-model', apiKey: KEY });
    assert.equal(cfg.routing?.chat, 'real');
    assert.equal((await readRaw(file)).routing.chat, 'real');
  });
});

test('a key without an address cannot serve either: the route goes to the one that arrives', async () => {
  await withHome(async (_home, file) => {
    await writeFile(file, JSON.stringify({ provider: { baseUrl: '', apiKey: 'k-orphan', model: 'orphan-model' } }), 'utf8');
    const cfg = await saveProvider('real', { baseUrl: CLOUD, model: 'real-model', apiKey: KEY });
    assert.equal(cfg.routing?.chat, 'real');
    assert.equal(resolveProvider(cfg, 'chat').model, 'real-model');
    assert.equal((await readRaw(file)).routing.chat, 'real');
  });
});

test('upsertProvider follows the same rule', async () => {
  await withHome(async (_home, file) => {
    await initHome();
    const cfg = await upsertProvider({ name: 'demo', baseUrl: CLOUD, model: 'm', apiKey: KEY });
    assert.equal(cfg.routing?.chat, 'demo');
    assert.equal((await readRaw(file)).routing.chat, 'demo');
  });
  await withHome(async (_home, file) => {
    await writeFile(file, JSON.stringify({ provider: { baseUrl: 'https://old.example/v1', apiKey: 'k-old', model: 'old-model' } }), 'utf8');
    const cfg = await upsertProvider({ name: 'demo', baseUrl: CLOUD, model: 'm', apiKey: KEY });
    assert.equal(resolveProvider(cfg, 'chat').model, 'old-model', 'a working default is left alone');
    assert.equal((await readRaw(file)).routing, undefined);
  });
});

test('clearing the key of the current provider is the user\'s own doing: the route stays on it', async () => {
  await withHome(async (_home, file) => {
    await initHome();
    await saveProvider('demo', { baseUrl: CLOUD, model: 'm', apiKey: KEY });
    await saveProvider('spare', { baseUrl: 'https://spare.example/v1', model: 's', apiKey: KEY });
    await saveProvider('demo', { baseUrl: CLOUD, model: 'm', apiKey: '' });
    const raw = await readRaw(file);
    assert.equal(raw.routing.chat, 'demo');
    assert.equal(raw.providers.demo.apiKey, undefined, 'the key is gone, as asked');
    assert.ok(raw.providers.spare.apiKey);
  });
});
