/**
 * The web settings save a provider through POST /api/providers. On a home
 * where a chat call had nowhere to go, the first provider that can serve
 * becomes the chat route (kernel, 2026-12-13). Measured here on a live server
 * on a home of its own: the route is in the file and in the state the page
 * draws from, and the answer says whether this save moved it - the page's
 * only way to know.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../server.ts';

const KEY = 'SENTINEL-NOT-A-REAL-KEY-7f3a9c';
const ENV = ['HMH_API_KEY', 'HMH_BASE_URL', 'HMH_MODEL'] as const;

type State = { model: string; chatProvider: string; providers: Array<{ name: string; model: string; purposes: string[] }> };
type Saved = { ok?: boolean; name?: string; routed?: boolean; error?: string };

test('on a fresh home the first provider saved becomes the chat route, and the answer says so', async () => {
  const home = await mkdtemp(join(tmpdir(), 'hmh-route-web-'));
  await mkdir(join(home, 'sessions'), { recursive: true });
  const prevHome = process.env.HMH_HOME;
  const env = ENV.map((k) => process.env[k]);
  process.env.HMH_HOME = home;
  for (const k of ENV) delete process.env[k];
  let close: (() => Promise<void>) | undefined;
  try {
    const handle = await startServer({ port: 0, host: '127.0.0.1' });
    close = () => handle.close();
    const base = `http://127.0.0.1:${handle.port}`;
    const save = async (body: Record<string, unknown>): Promise<Saved> => {
      const r = await fetch(`${base}/api/providers`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      assert.equal(r.status, 200, 'saved');
      return (await r.json()) as Saved;
    };
    const state = async (): Promise<State> => (await (await fetch(`${base}/api/state`)).json()) as State;

    const atStart = await state();
    assert.equal(atStart.chatProvider, '', 'nothing routed on a fresh home');

    const first = await save({ name: 'demo', baseUrl: 'https://cloud.example/v1', model: 'm-1', apiKey: KEY });
    assert.deepEqual(first, { ok: true, name: 'demo', routed: true }, 'the answer carries the one thing the page cannot see');
    const after = await state();
    assert.equal(after.chatProvider, 'demo', 'the state the page draws from');
    assert.equal(after.model, 'm-1');
    assert.deepEqual(after.providers.find((p) => p.name === 'demo')?.purposes, ['chat', 'evolve', 'bench']);
    assert.equal(JSON.parse(await readFile(join(home, 'config.json'), 'utf8')).routing.chat, 'demo', 'in the file');

    const second = await save({ name: 'spare', baseUrl: 'https://spare.example/v1', model: 'm-2', apiKey: KEY });
    assert.deepEqual(second, { ok: true, name: 'spare', routed: false }, 'a route that works is not moved');
    assert.equal((await state()).chatProvider, 'demo');

    // the current one saved again is not a move either
    const again = await save({ name: 'demo', baseUrl: 'https://cloud.example/v1', model: 'm-1b' });
    assert.deepEqual(again, { ok: true, name: 'demo', routed: false }, 'it was already the route');

    // a preset arrives without its key: no route for it, and no note on screen
    const preset = await save({ name: 'later', baseUrl: 'https://later.example/v1', model: 'm-3', apiKey: '' });
    assert.deepEqual(preset, { ok: true, name: 'later', routed: false });
  } finally {
    if (close) await close();
    if (prevHome === undefined) delete process.env.HMH_HOME; else process.env.HMH_HOME = prevHome;
    ENV.forEach((k, i) => { if (env[i] === undefined) delete process.env[k]; else process.env[k] = env[i]; });
    await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});
