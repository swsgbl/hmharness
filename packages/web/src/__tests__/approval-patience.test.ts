/**
 * Approval patience of one run (2026-12-13, found in the session audit).
 *
 * The first prompt of a run waits the full five minutes - someone may just
 * have stepped away. After one prompt has timed out nobody seems to be
 * attending, and the next prompt of that run waits thirty seconds. A new run
 * in the same session starts over with the full wait: it may have someone.
 *
 * Measured on the real server, in process, with two commands that each ask
 * for an approval and nobody answering; the waits are passed in short, so
 * that the test needs no real minutes. One test per file (startServer).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../server.ts';

const WAITS = { first: 1500, retry: 300 };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Asks for one `run_command` per turn, then answers. */
function scriptedProvider(calls: string[]) {
  return createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      let toolResults = 0;
      try { toolResults = (JSON.parse(body).messages as Array<{ role: string }>).filter((m) => m.role === 'tool').length; } catch { /* step 0 */ }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const send = (delta: unknown, finish: string | null = null) => res.write(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: finish }] })}\n\n`);
      if (toolResults < calls.length) {
        send({ tool_calls: [{ index: 0, id: `call_${toolResults + 1}`, type: 'function', function: { name: 'run_command', arguments: JSON.stringify({ command: calls[toolResults] }) } }] });
        send({}, 'tool_calls');
      } else {
        send({ content: 'done' }, 'stop');
      }
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });
}

interface Seen { event: string; data: Record<string, unknown>; at: number }

/** Everything the server broadcasts, with the moment it arrived. */
async function listen(base: string): Promise<Seen[]> {
  const res = await fetch(`${base}/api/events`);
  const reader = (res.body as ReadableStream<Uint8Array>).getReader();
  const seen: Seen[] = [];
  const decoder = new TextDecoder();
  let buffer = '';
  void (async () => {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      let at: number;
      while ((at = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, at);
        buffer = buffer.slice(at + 2);
        const data = /^data: (.+)$/m.exec(block)?.[1];
        if (!data) continue;
        try { seen.push({ event: (/^event: (.+)$/m.exec(block)?.[1] ?? '').trim(), data: JSON.parse(data), at: Date.now() }); } catch { /* not JSON */ }
      }
    }
  })();
  return seen;
}

test('in one run the first prompt waits in full and the next one briefly; a new run starts over', { timeout: 120_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), 'hmh-patience-'));
  const ws = await mkdtemp(join(tmpdir(), 'hmh-patience-ws-'));
  await mkdir(join(home, 'sessions'), { recursive: true });
  const fake = scriptedProvider(['echo one', 'echo two']);
  await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
  const port = (fake.address() as { port: number }).port;
  await writeFile(join(home, 'config.json'), JSON.stringify({
    provider: { baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: 'k', model: 'm', timeoutMs: 60_000 },
    approval: 'auto',
  }), 'utf8');
  const prevHome = process.env.HMH_HOME;
  const prevCwd = process.cwd();
  process.env.HMH_HOME = home;
  process.chdir(ws);
  try {
    const handle = await startServer({ port: 0, host: '127.0.0.1', approvalWaits: WAITS });
    try {
      const base = `http://127.0.0.1:${handle.port}`;
      const seen = await listen(base);
      const busyNow = async (): Promise<boolean> => Boolean(((await (await fetch(`${base}/api/queue`)).json()) as { busy: boolean }).busy);
      const sid = 'patience-test';
      const oneRun = async () => {
        const r = await fetch(`${base}/api/task`, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          // mode "ask" on purpose: it outranks the saved config on auto
          body: JSON.stringify({ text: 'two commands', mode: 'ask', yes: false, fresh: true, sessionId: sid }),
        });
        assert.equal(r.status, 200);
        // the run starts and ends: nobody answers, both prompts time out, the model goes on
        for (let i = 0; i < 200 && !(await busyNow()); i++) await sleep(25);
        for (let i = 0; i < 800 && (await busyNow()); i++) await sleep(25);
        assert.equal(await busyNow(), false, 'the run finished');
      };
      await oneRun();
      await sleep(150); // let the last events of the run arrive
      await oneRun();
      await sleep(150);

      const inSession = (event: string) => seen.filter((e) => e.event === event && e.data.sessionId === sid);
      const asks = inSession('approvalReq');
      const timeouts = inSession('approvalDone').filter((e) => e.data.timeout === true);
      assert.equal(asks.length, 4, 'two prompts in each of two runs: ' + JSON.stringify(seen.map((e) => e.event)));
      assert.equal(timeouts.length, 4);
      const waited = asks.map((a, i) => timeouts[i].at - a.at);
      // a timer never fires early; it may fire late on a loaded machine, so only the short waits have an upper bound
      const full = (ms: number, which: string) => assert.ok(ms >= WAITS.first - 200, `${which} prompt waited ${ms} ms, the full wait is ${WAITS.first}`);
      const brief = (ms: number, which: string) => assert.ok(ms >= WAITS.retry - 50 && ms < WAITS.first - 500, `${which} prompt waited ${ms} ms, the short wait is ${WAITS.retry} and the full one ${WAITS.first}`);
      full(waited[0], 'the first');
      brief(waited[1], 'the second, after one timed out:');
      full(waited[2], 'the first of the next run (it starts over):');
      brief(waited[3], 'the second of the next run:');

      // and every timed-out prompt reached the model as "nobody approved in time", never as a refusal
      const results = inSession('toolResult').filter((e) => e.data.name === 'run_command');
      assert.equal(results.length, 4, 'four commands were asked for and none ran: ' + JSON.stringify(results.map((e) => e.data.preview)));
      for (const r of results) {
        assert.match(String(r.data.preview), /within the time limit/, String(r.data.preview));
        assert.ok(!String(r.data.full).includes('User declined'), 'a timeout must not read as the user refusing: ' + String(r.data.full));
      }
    } finally {
      await handle.close();
    }
  } finally {
    fake.close();
    process.env.HMH_HOME = prevHome;
    process.chdir(prevCwd);
    await rm(home, { recursive: true, force: true }).catch(() => {});
    await rm(ws, { recursive: true, force: true }).catch(() => {});
  }
});
