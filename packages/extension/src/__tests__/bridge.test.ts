import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { ExtensionBridgeServer, readBridgeState, stateFilePath, DEFAULT_BRIDGE_PORT, bridgePort } from '../bridge.ts';
import type { BridgeCommand, TabInfo } from '../protocol.ts';

async function tmpHome(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'ext-bridge-'));
}

/**
 * The test-side extension speaks EXACTLY the transport the real
 * background.js speaks: a fetch-stream SSE reader (service workers have
 * no EventSource) + POST uplink. Protocol-level e2e, no browser needed.
 */
async function attachFakeExtension(port: number, token: string, opts: { hello?: boolean } = {}) {
  const ac = new AbortController();
  const res = await fetch(`http://127.0.0.1:${port}/v1/events`, {
    headers: { authorization: `Bearer ${token}` },
    signal: ac.signal,
  });
  if (res.status !== 200) throw new Error(`attach failed HTTP ${res.status}`);
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  const queue: Array<{ event: string; data: unknown }> = [];
  let buf = '';
  void (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let idx: number;
        while ((idx = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          let event = 'message';
          let data = '';
          for (const line of block.split('\n')) {
            if (line.startsWith('event:')) event = line.slice(6).trim();
            else if (line.startsWith('data:')) data = line.slice(5).trim();
          }
          if (data) queue.push({ event, data: JSON.parse(data) });
        }
      }
    } catch { /* aborted */ }
  })();
  const uplink = async (msg: unknown): Promise<void> => {
    const r = await fetch(`http://127.0.0.1:${port}/v1/uplink`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify(msg),
    });
    assert.equal(r.status, 200, `uplink ${JSON.stringify(msg).slice(0, 60)} failed`);
  };
  const next = async (event: string, timeoutMs = 4_000): Promise<{ event: string; data: any }> => {
    const start = Date.now();
    for (;;) {
      const i = queue.findIndex((b) => b.event === event);
      if (i >= 0) return queue.splice(i, 1)[0]!;
      if (Date.now() - start > timeoutMs) throw new Error(`timeout waiting for SSE event '${event}'`);
      await new Promise((r) => setTimeout(r, 15));
    }
  };
  const answerCommands = (handle: (cmd: BridgeCommand) => unknown | Promise<unknown>): void => {
    void (async () => {
      for (;;) {
        try {
          const got = await next('command', 10_000).catch(() => null);
          if (!got) return;
          const cmd = got.data as BridgeCommand;
          try {
            await uplink({ kind: 'result', id: cmd.id, ok: true, data: await handle(cmd) });
          } catch (err) {
            await uplink({ kind: 'result', id: cmd.id, ok: false, error: String(err) });
          }
        } catch { return /* reader closed */ }
      }
    })();
  };
  let pingDrainRunning = true;
  // the bridge heartbeats a REQUIRED-answer ping every 5s (round 40) —
  // drain those continuously so manual scenarios only ever see real commands
  void (async () => {
    while (pingDrainRunning) {
      const i = queue.findIndex((b) => b.event === 'command' && (b.data as BridgeCommand)?.kind === 'ping');
      if (i >= 0) {
        const ping = queue.splice(i, 1)[0]!.data as BridgeCommand;
        await uplink({ kind: 'result', id: ping.id, ok: true, data: { pong: true } }).catch(() => undefined);
        continue;
      }
      await new Promise((r) => setTimeout(r, 20));
    }
  })();
  if (opts.hello !== false) {
    await uplink({ kind: 'hello', protocol: 'hmext/1', extVersion: '0.0.0-test', browser: 'test-chromium' });
  }
  return { next, uplink, answerCommands, close: () => { pingDrainRunning = false; ac.abort(); } };
}

/** raw HTTP request with header control fetch() forbids (Host/Origin attacks) */
function rawRequest(port: number, path: string, headers: Record<string, string>, method: 'GET' | 'POST' = 'GET', body = ''): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      let out = '';
      res.on('data', (c) => (out += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: out }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

test('bridge: e2e — pair over HTTP, attach via fetch-stream SSE, round-trip commands', async () => {
  const home = await tmpHome();
  const bridge = new ExtensionBridgeServer({ home });
  try {
    const { port } = await bridge.start(0);
    assert.ok(port > 0);
    // default port constant + env override sanity
    assert.equal(DEFAULT_BRIDGE_PORT, 7789);
    process.env.HMH_EXTENSION_PORT = '7799';
    assert.equal(bridgePort(), 7799);
    delete process.env.HMH_EXTENSION_PORT;
    assert.equal(bridgePort(), 7789);

    // status before any extension: liveness without secrets
    const st0 = await (await fetch(`http://127.0.0.1:${port}/v1/status`)).json();
    assert.equal(st0.ok, true);
    assert.equal(st0.paired, false);
    assert.equal(st0.connected, false);

    // AUTO-PAIR (the ONLY onboarding path, round 44): an extension-origin
    // announce gets a token in the response — no code, no typing
    const autoGrant = async (origin: string) => {
      const r = await fetch(`http://127.0.0.1:${port}/v1/announce`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin },
        body: JSON.stringify({ extBaseUrl: `${origin}/popup.html`, browser: 'test-chromium' }),
      });
      return await r.json() as { ok: boolean; token?: string };
    };
    const g1 = await autoGrant('chrome-extension://aaa');
    assert.equal(g1.ok, true);
    assert.match(g1.token ?? '', /^[0-9a-f]{64}$/, 'announce must mint');
    const token = g1.token!;
    // a SECOND browser announcing gets its OWN token — both stay valid
    const g2 = await autoGrant('moz-extension://bbb');
    assert.match(g2.token ?? '', /^[0-9a-f]{64}$/, 'multi-browser: second grant');
    assert.notEqual(g2.token, token);
    // a loopback (web page) origin announces fine but NEVER gets a token —
    // the extension scheme is the one claim a page cannot forge
    const g3 = await (await fetch(`http://127.0.0.1:${port}/v1/announce`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:9999' },
      body: JSON.stringify({ extBaseUrl: 'chrome-extension://spoof/popup.html' }),
    })).json() as { token?: string };
    assert.equal(g3.token, undefined, 'loopback origin must not auto-pair');

    // events without a token: 401, no stream
    const unauth = await fetch(`http://127.0.0.1:${port}/v1/events`);
    assert.equal(unauth.status, 401);

    // attach — the FIRST SSE block is the hello ack with the protocol version
    const ext = await attachFakeExtension(port, token);
    const hello = await ext.next('hello');
    assert.equal(hello.data.protocol, 'hmext/1');

    // bridge status now shows a connected extension with the hello's facts
    const st1 = await (await fetch(`http://127.0.0.1:${port}/v1/status`)).json();
    assert.equal(st1.connected, true);
    assert.equal(st1.browser, 'test-chromium');
    assert.equal(st1.paired, true);

    // state file (the agent's sync discovery source) agrees
    const stateFile = readBridgeState(home);
    assert.ok(stateFile, 'state file written');
    assert.equal(stateFile!.connected, true);
    assert.equal(stateFile!.port, port);
    assert.match(stateFile!.agentSecret!, /^[0-9a-f]{64}$/);

    // ---- manual command scenarios FIRST (single consumer of the SSE queue) ----
    // error result rejects the pending command with the extension's message
    const failing = bridge.command('page.act' as never, { act: { action: 'click', selector: '#nope' } }).then(
      () => 'resolved (unexpected)',
      (e: unknown) => String(e instanceof Error ? e.message : e),
    );
    const cmd = await ext.next('command');
    assert.equal((cmd.data as BridgeCommand).kind, 'page.act');
    await ext.uplink({ kind: 'result', id: (cmd.data as BridgeCommand).id, ok: false, error: 'selector 未命中: #nope' });
    assert.match(await failing, /未命中/);

    // timeout path: a command nobody answers rejects honestly
    const slow = bridge.command('page.read', { timeoutMs: 300 }).then(
      () => 'resolved (unexpected)',
      (e: unknown) => String(e instanceof Error ? e.message : e),
    );
    await ext.next('command'); // (received, never answered)
    assert.match(await slow, /timed out/);

    // ---- then the auto-answer loop takes over the queue ----
    const fakeTabs: TabInfo[] = [{ id: 7, index: 0, title: 'Docs', url: 'https://example.com/docs', active: true, windowId: 1 }];
    ext.answerCommands((cmd2) => {
      if (cmd2.kind === 'tabs.list') return fakeTabs;
      if (cmd2.kind === 'ping') return { pong: true };
      throw new Error('unexpected ' + cmd2.kind);
    });
    assert.deepEqual(await bridge.command('tabs.list'), fakeTabs);
    const ping = (await bridge.command('ping')) as { pong: boolean };
    assert.equal(ping.pong, true);

    ext.close();
  } finally {
    await bridge.stop();
    await rm(home, { recursive: true, force: true });
  }
  // graceful stop removes the state file — sync discovery flips to absent
  assert.equal(readBridgeState(home), null);
});

test('bridge: agent channel — state-file secret gates /v1/agent/command; no-extension is an honest 502', async () => {
  const home = await tmpHome();
  const bridge = new ExtensionBridgeServer({ home });
  try {
    const { port } = await bridge.start(0);
    const state = readBridgeState(home)!;
    const secret = state.agentSecret;

    // wrong secret: 401
    const wrong = await fetch(`http://127.0.0.1:${port}/v1/agent/command`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + '0'.repeat(64) }, body: JSON.stringify({ kind: 'tabs.list' }) });
    assert.equal(wrong.status, 401);

    // right secret but NO extension connected: 502 with the actionable reason
    const none = await fetch(`http://127.0.0.1:${port}/v1/agent/command`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${secret}` }, body: JSON.stringify({ kind: 'tabs.list' }) });
    assert.equal(none.status, 502);
    const nj = await none.json() as { error?: string };
    assert.match(nj.error ?? '', /没有已连接的浏览器扩展/);

    // auto-grant + connect, then the agent channel works end-to-end
    const grant = await (await fetch(`http://127.0.0.1:${port}/v1/announce`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'chrome-extension://agenttest' },
      body: JSON.stringify({ extBaseUrl: 'chrome-extension://agenttest/popup.html' }),
    })).json() as { token: string };
    const ext = await attachFakeExtension(port, grant.token);
    await ext.next('hello');
    ext.answerCommands((cmd) => (cmd.kind === 'tabs.list' ? [{ id: 1, index: 0, title: 'A', url: 'https://a.dev', active: true, windowId: 1 }] : { pong: true }));
    const ok = await fetch(`http://127.0.0.1:${port}/v1/agent/command`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${secret}` }, body: JSON.stringify({ kind: 'tabs.list' }) });
    assert.equal(ok.status, 200);
    const oj = await ok.json() as { ok: boolean; data: TabInfo[] };
    assert.equal(oj.data[0]!.title, 'A');

    ext.close();
  } finally {
    await bridge.stop();
    await rm(home, { recursive: true, force: true });
  }
});

test('bridge: host-header and foreign-origin requests are refused (DNS-rebinding posture)', async () => {
  const home = await tmpHome();
  const bridge = new ExtensionBridgeServer({ home });
  try {
    const { port } = await bridge.start(0);
    // forged Host (rebinding style): refused before routing
    const evilHost = await rawRequest(port, '/v1/status', { host: 'evil.example.com' });
    assert.equal(evilHost.status, 403);
    assert.match(evilHost.body, /refused Host/);
    // foreign Origin on announce: refused at the origin guard — no token
    const evilOrigin = await rawRequest(port, '/v1/announce', { origin: 'https://evil.example.com', 'content-type': 'application/json' }, 'POST', JSON.stringify({ extBaseUrl: 'chrome-extension://x/popup.html' }));
    assert.equal(evilOrigin.status, 403);
    assert.match(evilOrigin.body, /refused Origin/);
    // extension origin is WELCOMED on announce: auto-granted a token
    const extOrigin = await rawRequest(port, '/v1/announce', { origin: 'chrome-extension://abcdef', 'content-type': 'application/json' }, 'POST', JSON.stringify({ extBaseUrl: 'chrome-extension://abcdef/popup.html' }));
    assert.equal(extOrigin.status, 200);
    assert.match(extOrigin.body, /"token":"/);
  } finally {
    await bridge.stop();
    await rm(home, { recursive: true, force: true });
  }
});

test('bridge: a stale state file reads as NOT running (bridge killed without cleanup)', async () => {
  const home = await tmpHome();
  const { writeFile, mkdir } = await import('node:fs/promises');
  await mkdir(join(home, 'cognitive'), { recursive: true });
  // a state file that claims running=true but is 10 minutes old
  await writeFile(stateFilePath(home), JSON.stringify({
    kind: 'hmharness-extension-state', version: 1, port: 7789, running: true, connected: true,
    updatedAt: new Date(Date.now() - 10 * 60_000).toISOString(), agentSecret: 'a'.repeat(64),
  }), 'utf8');
  assert.equal(readBridgeState(home), null, 'stale state must not count as a live bridge');
  // corrupt/absent files likewise
  await writeFile(stateFilePath(home), '{oops', 'utf8');
  assert.equal(readBridgeState(home), null);
  await rm(home, { recursive: true, force: true });
});

test('bridge: /v1/chat — token-gated chat panel loop with per-origin history', async () => {
  const home = await tmpHome();
  const bridge = new ExtensionBridgeServer({ home });
  try {
    const { port } = await bridge.start(0);

    // before ANY wiring: no brain → honest 503, never a fake answer
    const anon = await fetch(`http://127.0.0.1:${port}/v1/announce`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'chrome-extension://chat1' },
      body: JSON.stringify({ extBaseUrl: 'chrome-extension://chat1/popup.html', browser: 't' }),
    }).then((r) => r.json()) as { token?: string };
    const token = anon.token!;
    assert.match(token, /^[0-9a-f]{64}$/);

    const chatUrl = `http://127.0.0.1:${port}/v1/chat`;
    const post = (body: unknown, headers: Record<string, string> = {}) =>
      fetch(chatUrl, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

    const unauthed = await post({ message: 'hi' });
    assert.equal(unauthed.status, 401, 'chat is token-gated like uplink');
    const noBrain = await post({ message: 'hi' }, { authorization: `Bearer ${token}` });
    assert.equal(noBrain.status, 503);
    assert.match((await noBrain.json()).error, /hmh extension start/);
    const empty = await post({}, { authorization: `Bearer ${token}` });
    assert.equal(empty.status, 400);

    // wire a brain that records what it received
    const seen: Array<{ message: string; history: unknown[]; page?: { url?: string; title?: string } }> = [];
    bridge.onChat = async (input) => {
      seen.push({ message: input.message, history: [...input.history], page: input.page });
      return `答:${input.message}`;
    };

    const r1 = await post({ message: '你好', page: { url: 'https://example.com/x', title: 'X' } }, { authorization: `Bearer ${token}`, origin: 'chrome-extension://chat1' });
    const j1 = await r1.json();
    assert.equal(j1.ok, true);
    assert.equal(j1.reply, '答:你好');
    assert.equal(seen[0]!.history.length, 0, 'first turn has no history');
    assert.equal(seen[0]!.page!.url, 'https://example.com/x');

    // second turn: the first Q/A pair rides along as history
    await post({ message: '再说一次' }, { authorization: `Bearer ${token}`, origin: 'chrome-extension://chat1' });
    assert.equal(seen[1]!.history.length, 2);
    assert.deepEqual(seen[1]!.history[0], { role: 'user', content: '你好' });

    // a DIFFERENT origin's chat does not see this history (per-origin logs)
    const other = await fetch(`http://127.0.0.1:${port}/v1/announce`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'moz-extension://chat2' },
      body: JSON.stringify({ extBaseUrl: 'moz-extension://chat2/popup.html', browser: 't' }),
    }).then((r) => r.json()) as { token: string };
    await post({ message: '独立会话' }, { authorization: `Bearer ${other.token}`, origin: 'moz-extension://chat2' });
    assert.equal(seen[2]!.history.length, 0, 'history is per-origin');

    // brain throwing surfaces as 500 with the message — no stack, no fake ok
    bridge.onChat = async () => { throw new Error('provider 未配置'); };
    const boom = await post({ message: 'x' }, { authorization: `Bearer ${token}`, origin: 'chrome-extension://chat1' });
    assert.equal(boom.status, 500);
    assert.equal((await boom.json()).error, 'provider 未配置');

    // reset clears ONLY the origin that asked — one browser's clear button
    // must not wipe the conversation another browser is having
    bridge.onChat = async (input) => `答(历史${input.history.length}):${input.message}`;
    await post({ reset: true }, { authorization: `Bearer ${token}`, origin: 'chrome-extension://chat1' });
    const r2 = await post({ message: '重置后' }, { authorization: `Bearer ${token}`, origin: 'chrome-extension://chat1' });
    const j2 = await r2.json();
    assert.equal(j2.reply, '答(历史0):重置后', 'reset wiped the asking origin transcript');
    const r3 = await post({ message: '还在吗' }, { authorization: `Bearer ${other.token}`, origin: 'moz-extension://chat2' });
    const j3 = await r3.json();
    assert.equal(j3.reply, '答(历史2):还在吗', 'the other origin kept its own transcript');

    // the OTHER origin's live conversation survives a foreign reset
    await post({ reset: true }, { authorization: `Bearer ${token}`, origin: 'chrome-extension://chat1' });
    const r4 = await post({ message: '第三条' }, { authorization: `Bearer ${other.token}`, origin: 'moz-extension://chat2' });
    assert.equal((await r4.json()).reply, '答(历史4):第三条', 'a foreign reset left this origin history intact');
  } finally {
    await bridge.stop();
    await rm(home, { recursive: true, force: true });
  }
});

test('bridge: /v1/chat/activity — live step feed for the waiting panel, token-gated', async () => {
  const home = await tmpHome();
  const bridge = new ExtensionBridgeServer({ home });
  try {
    const { port } = await bridge.start(0);
    const t = (await (await fetch(`http://127.0.0.1:${port}/v1/announce`, {
      method: 'POST', headers: { 'content-type': 'application/json', origin: 'chrome-extension://act1' },
      body: JSON.stringify({ extBaseUrl: 'chrome-extension://act1/popup.html' }),
    })).json()).token;
    const unauth = await fetch(`http://127.0.0.1:${port}/v1/chat/activity`);
    assert.equal(unauth.status, 401, 'activity is token-gated');
    // an empty ring answers ok with no lines
    const empty = await (await fetch(`http://127.0.0.1:${port}/v1/chat/activity`, { headers: { authorization: `Bearer ${t}`, origin: 'chrome-extension://act1' } })).json();
    assert.deepEqual(empty.lines, []);
    // a chat turn with a live brain writes steps + start/finish markers
    bridge.onChat = async (input) => { bridge.noteChatActivity(input.origin ?? 'anon', '步骤一'); return '答:' + input.message; };
    await fetch(`http://127.0.0.1:${port}/v1/chat`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${t}`, origin: 'chrome-extension://act1' }, body: JSON.stringify({ message: 'hi' }) });
    const feed = await (await fetch(`http://127.0.0.1:${port}/v1/chat/activity`, { headers: { authorization: `Bearer ${t}`, origin: 'chrome-extension://act1' } })).json();
    assert.ok((feed.lines as string[]).some((l) => /任务开始/.test(l)));
    assert.ok((feed.lines as string[]).some((l) => /步骤一/.test(l)));
    assert.ok((feed.lines as string[]).some((l) => /任务回合完成/.test(l)));
  } finally {
    await bridge.stop();
    await rm(home, { recursive: true, force: true });
  }
});
