/**
 * A workspace inherits the AGENTS.md / CLAUDE.md / .cursorrules of the
 * directories above it - what an interactive session expects. A caller that
 * runs a task in a throwaway workspace (the agentic bench, stage 3.4 of the
 * self-evolution plan) has to be able to say no: the machine's own
 * instructions are not part of what is measured, and they were landing in
 * the transcript (2026-12-14).
 *
 * Each test talks to a model that only answers and records what it was shown.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runAgentTask } from '../runner.ts';
import { Registry, defaultConfig, type ChatMessage } from '@hmharness/kernel';

const MARK = 'INHERITED-MARKER-7f3a: always answer in French.';

interface Shown { url: string; system: string[]; close(): Promise<void> }

/** A model that answers "ok" and writes down the system prompt of every request. */
async function plainModel(): Promise<Shown> {
  const system: string[] = [];
  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => { void handle(req, res); });
  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let body = '';
    for await (const part of req) body += part;
    const parsed = JSON.parse(body) as { messages?: ChatMessage[] };
    for (const m of parsed.messages ?? []) if (m.role === 'system') system.push(typeof m.content === 'string' ? m.content : '');
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }] }));
  }
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  return { url: `http://127.0.0.1:${port}/v1`, system, close: () => new Promise<void>((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); }) };
}

async function withTemp<T>(fn: (t: { home: string; cwd: string }) => Promise<T>): Promise<T> {
  const root = mkdtempSync(join(tmpdir(), 'hmh-inherit-'));
  const home = join(root, 'home'), cwd = join(root, 'work', 'deep');
  for (const d of [home, join(home, 'skills'), cwd]) mkdirSync(d, { recursive: true });
  writeFileSync(join(root, 'CLAUDE.md'), MARK + '\n');
  const prev = process.env.HMH_HOME;
  process.env.HMH_HOME = home;
  try { return await fn({ home, cwd }); } finally {
    if (prev === undefined) delete process.env.HMH_HOME; else process.env.HMH_HOME = prev;
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
}

test('runAgentTask inherits the CLAUDE.md above the workspace, unless the caller says not to', async () => {
  await withTemp(async ({ cwd }) => {
    const model = await plainModel();
    try {
      const cfg = { ...defaultConfig(), provider: { baseUrl: model.url, apiKey: 'k', model: 'm', timeoutMs: 20_000 } };
      const inherited = await runAgentTask({ task: 'say ok', registry: new Registry(), cfg, ctx: { cwd, home: cwd }, yes: true, events: {} });
      assert.equal(inherited.reason, 'final', 'the run finished');
      const prompt = (m: ChatMessage): string => (typeof m.content === 'string' ? m.content : '');
      assert.ok(prompt(inherited.messages[0]).includes(MARK), 'the control: without the option, the file above the workspace is in the prompt');
      assert.ok(model.system.some((s) => s.includes(MARK)), 'and it is what the model was shown');
      model.system.length = 0;

      const own = await runAgentTask({ task: 'say ok', registry: new Registry(), cfg, ctx: { cwd, home: cwd }, yes: true, events: {}, inheritInstructions: false });
      assert.equal(own.reason, 'final', 'the run finished all the same');
      assert.equal(prompt(own.messages[0]).includes(MARK), false, 'with the option, it is not in the prompt');
      assert.equal(model.system.some((s) => s.includes(MARK)), false, 'nor in any request the harness made');
      assert.ok(prompt(own.messages[0]).length > 100, 'the rest of the system prompt is still there');
      assert.equal(JSON.stringify(own.messages).includes(MARK), false, 'and it is in no message of the conversation');
    } finally { await model.close(); }
  });
});
