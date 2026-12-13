import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createContext, runInContext } from 'node:vm';
import { payloadDir } from '../build.ts';

// background.js keeps its bridge binding (port, bearer token) in memory and in
// storage.local. Storage answers in its own time, and the worker asks more than
// once while it starts (its own boot, onStartup, onInstalled): an answer that
// was read before a change can arrive after it. On the release run of
// v0.23.62 (CI run 49042408762, Edge) exactly that happened: the boot had just
// been granted a token, onStartup's load answered 300 ms later with "no token",
// and the extension sat unpaired until the next alarm.
//
// These tests run the real script in a fresh context against a bridge and a
// storage whose every answer is handed out by the test, so the order is chosen,
// not waited for. The script's timers do not keep the process alive, and its
// one long wait (3 s) runs at 30 ms here so that the bounded wait of a save is
// observable without a 3-second test.

type Answer = Record<string, unknown>;
type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void };
const deferred = <T>(): Deferred<T> => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
};
const settle = (ms = 150) => new Promise((r) => setTimeout(r, ms));
const LONG = 3_000; // the bounded wait of a save (background.js); anything this long runs at 30 ms here

/** Poll until the condition holds; a condition that never holds is a failure, not a hang. */
async function until(condition: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 300 && !condition(); i++) await settle(10);
  assert.ok(condition(), `the script did not ${what} within 3 s`);
}

type Worker = {
  gets: Deferred<Answer>[];        // every storage.local.get, in order, waiting for the test's answer
  sets: Deferred<void>[];          // every storage.local.set, in order, waiting for the test to let it land
  setValues: Answer[];             // what each of those writes
  dbg: string[];                   // the step markers the script beams to the bridge
  fetches: string[];               // "METHOD /path header" of every request to the bridge
  announce: Deferred<void>;        // held until the test lets the bridge answer an announce
  listeners: Record<string, (...args: unknown[]) => unknown>;
};

async function startWorker(): Promise<Worker> {
  const script = await readFile(join(payloadDir(), 'background.js'), 'utf8');
  const listeners: Record<string, (...args: unknown[]) => unknown> = {};
  const on = (name: string) => ({ addListener: (fn: (...args: unknown[]) => unknown) => { listeners[name] = fn; } });
  const gets: Deferred<Answer>[] = [];
  const sets: Deferred<void>[] = [];
  const setValues: Answer[] = [];
  const dbg: string[] = [];
  const fetches: string[] = [];
  const announce = deferred<void>();
  const authorization = (h: unknown): string => {
    if (!h || typeof h !== 'object') return '';
    const value = new Headers(h as HeadersInit).get('authorization');
    return value === null ? '' : value;
  };
  const fetch = async (url: string, init?: { method?: string; headers?: unknown; body?: string; signal?: AbortSignal | null }) => {
    const target = new URL(url);
    const path = target.pathname;
    const auth = authorization(init?.headers);
    fetches.push(`${init?.method ?? 'GET'} ${target.host}${path}${auth ? ' ' + auth : ''}`);
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    if (path === '/v1/announce') { await announce.promise; return json({ token: 'tok-granted' }); }
    if (path === '/v1/dbg') { dbg.push(JSON.parse(String(init?.body)).step as string); return json({}); }
    if (path === '/v1/events') {
      // an open downlink: nothing arrives until the request is aborted
      const signal = init?.signal ?? null;
      const body = new ReadableStream<Uint8Array>({ start: (controller) => { signal?.addEventListener('abort', () => controller.close()); } });
      return new Response(body, { status: 200 });
    }
    if (path === '/v1/uplink') return json({ ok: true });
    throw new Error(`unexpected request ${path}`);
  };
  const api = {
    storage: { local: {
      get: () => { const d = deferred<Answer>(); gets.push(d); return d.promise; },
      set: (value: Answer) => { const d = deferred<void>(); sets.push(d); setValues.push(value); return d.promise; },
    } },
    runtime: {
      getManifest: () => ({ version: 'test' }),
      getURL: (p: string) => 'ext://' + p,
      onStartup: on('startup'), onInstalled: on('installed'), onMessage: on('message'),
    },
    alarms: { create() {}, onAlarm: on('alarm') },
    tabs: { onUpdated: on('tabsUpdated'), onActivated: on('tabsActivated'), onRemoved: on('tabsRemoved'), query: async () => [] },
    action: { setBadgeText() {}, setBadgeBackgroundColor() {} },
  };
  /** The script's timers must not keep the test process alive; they still fire while it runs. */
  const detached = (timer: unknown) => { (timer as { unref?: () => void } | null)?.unref?.(); return timer; };
  const sandbox = {
    browser: api, fetch, navigator: { userAgent: 'test-agent' }, console,
    setTimeout: (fn: () => void, ms = 0, ...rest: unknown[]) => detached(setTimeout(fn, ms >= LONG ? 30 : ms, ...rest)),
    clearTimeout: (t: unknown) => clearTimeout(t as ReturnType<typeof setTimeout>),
    setInterval: (fn: () => void, ms = 0) => detached(setInterval(fn, ms)),
    clearInterval: (t: unknown) => clearInterval(t as ReturnType<typeof setInterval>),
    AbortController, TextDecoder, URL, Response, ReadableStream,
  };
  createContext(sandbox);
  runInContext(script, sandbox);
  return { gets, sets, setValues, dbg, fetches, announce, listeners };
}

/** The worker's own boot: its first read is answered at once. */
async function boot(w: Worker, stored: Answer): Promise<void> {
  assert.equal(w.gets.length, 1, 'the worker asks storage once at boot');
  w.gets[0].resolve(stored);
  await settle(20);
}

/** A message from the popup; resolves with the worker's answer (brought into this realm, so that it compares). */
function send(w: Worker, msg: unknown): Promise<unknown> {
  const answer = deferred<unknown>();
  w.listeners.message!(msg, {}, answer.resolve);
  return Promise.race([answer.promise.then((v) => JSON.parse(JSON.stringify(v))), settle(3_000).then(() => 'NO ANSWER')]);
}

/** Waits until the script has asked for its n-th read, and hands that read back. */
async function read(w: Worker, n: number): Promise<Deferred<Answer>> {
  await until(() => w.gets.length >= n, `ask for read ${n}`);
  return w.gets[n - 1];
}

/** Waits until the script has asked for its n-th write, and lets that write land. */
async function land(w: Worker, n = 1): Promise<void> {
  await until(() => w.sets.length >= n, `ask for write ${n}`);
  w.sets[n - 1].resolve();
  await settle(20);
}

const BRIDGE = '127.0.0.1:7789'; // the bridge at its default port (background.js DEFAULT_PORT)
const attachedWith = (w: Worker, token: string) => w.fetches.includes(`GET ${BRIDGE}/v1/events Bearer ${token}`);
const trace = (w: Worker) => `requests: ${w.fetches.join(' | ')}\nsteps: ${w.dbg.join(' | ')}`;

test('background: an answer that is not stale is applied (the stored token attaches)', async () => {
  const w = await startWorker();
  await boot(w, { token: 'tok-stored' });
  assert.ok(attachedWith(w, 'tok-stored'), trace(w));
  assert.ok(!w.fetches.some((f) => f.includes('/v1/announce')), 'nothing to announce: it is paired');
});

test('background: an answer read before a token was granted, arriving after the write landed, does not wipe it', async () => {
  const w = await startWorker();
  await boot(w, {});
  w.listeners.startup!(); // onStartup asks while nothing is stored yet
  const startupRead = await read(w, 2);
  w.announce.resolve(); // granted: the token is set in memory and written
  await land(w); // …the write lands
  startupRead.resolve({}); // …and only now does the older read answer, with what it saw: nothing
  await settle();
  assert.ok(attachedWith(w, 'tok-granted'), `the extension did not attach with the token it was granted\n${trace(w)}`);
});

test('background: an answer arriving while the write is still landing does not wipe the token', async () => {
  const w = await startWorker();
  await boot(w, {});
  w.announce.resolve();
  await until(() => w.setValues.length === 1, 'ask for the write of the granted token'); // the write is in flight
  assert.equal(w.setValues[0].token, 'tok-granted');
  w.listeners.startup!();
  (await read(w, 2)).resolve({}); // storage answers before the write lands
  await settle();
  assert.ok(attachedWith(w, 'tok-granted'), `the extension did not attach while its write was still landing\n${trace(w)}`);
});

test('background: an answer read before a token was cleared, arriving before the clear landed, does not bring it back', async () => {
  const w = await startWorker();
  await boot(w, { token: 'tok-old' });
  assert.ok(attachedWith(w, 'tok-old'));
  const before = w.fetches.length;
  const disconnecting = send(w, { type: 'hmh-disconnect' });
  await until(() => w.setValues.length === 1, 'ask for the write of the cleared token'); // cleared in memory; its clear is in flight
  w.listeners.startup!();
  (await read(w, 2)).resolve({ token: 'tok-old' }); // a read of the state before the clear
  await land(w);
  assert.deepEqual(await disconnecting, { ok: true });
  await settle();
  assert.equal(w.fetches.slice(before).filter((f) => f.includes('/v1/events')).length, 0, `a cleared token was used again\n${trace(w)}`);
});

test('background: a save that lands leaves no "HUNG" marker; a save that hangs still gets one', async () => {
  const w = await startWorker();
  await boot(w, {});
  w.announce.resolve();
  await land(w);
  (await read(w, 2)).resolve({ token: 'tok-granted' }); // the read-back after the save
  await settle(200); // longer than the scaled 3-second wait
  assert.ok(!w.dbg.some((s) => s.startsWith('save HUNG')), `a save that landed was reported as hung\n${trace(w)}`);

  const disconnecting = send(w, { type: 'hmh-disconnect' });
  assert.deepEqual(await disconnecting, { ok: true }, 'a write that never lands must not block the call for good');
  assert.ok(w.dbg.some((s) => s.startsWith('save HUNG')), `a hung save was not reported\n${trace(w)}`);
});

test('background: an answer read before the port was changed, arriving after the change was written, does not undo it', async () => {
  const w = await startWorker();
  await boot(w, { token: 'tok-stored' });
  w.listeners.startup!(); // a read of the state before the change
  const startupRead = await read(w, 2);
  const setting = send(w, { type: 'hmh-setport', port: 7999 });
  await land(w); // the new port is written
  startupRead.resolve({ token: 'tok-stored' }); // …then the older read answers, without the new port
  assert.deepEqual(await setting, { ok: true });
  await settle();
  const last = w.fetches.filter((f) => f.includes('/v1/events')).at(-1) ?? '';
  assert.equal(last, 'GET 127.0.0.1:7999/v1/events Bearer tok-stored', `the port the popup set was undone\n${trace(w)}`);
});
