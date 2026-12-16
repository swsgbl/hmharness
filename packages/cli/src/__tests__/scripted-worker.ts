/**
 * A scripted OpenAI-compatible model for tests that start the agentic driver
 * (the REAL entry point, in a child process of its own). It follows a script
 * - one step per request that offers tools - and records every request, so a
 * test can read what the model was actually shown and what it asked for.
 *
 * Step: `{ call }` answers a tool call; `{ text }` answers with that text;
 * `{ hang }` holds the request open and never answers; `{ status }` answers
 * with that status (a permanent provider error). Once the script is used up
 * every request is answered "DONE". A request without tools (a side call)
 * gets "NONE".
 */
import { spawn } from 'node:child_process';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { ChatMessage } from '@hmharness/kernel';

export type Step =
  | { call: { name: string; arguments: Record<string, unknown> } }
  | { text: string }
  | { hang: true }
  | { status: number; body?: string };

export interface Seen { messages: ChatMessage[]; tools: number; stream: boolean }
export interface Worker { url: string; seen: Seen[]; close(): Promise<void> }

const sse = (delta: object, finish: string | null = null): string => `data: ${JSON.stringify({ choices: [{ delta, finish_reason: finish }] })}\n\n`;

/** `sideDelayMs`: how long a side call (no tools on offer - a handoff, a digest) is held before it is answered; a test that reads how long the writes took gives them a time of their own. */
export async function scriptedWorker(steps: readonly Step[], opts: { sideDelayMs?: number } = {}): Promise<Worker> {
  const seen: Seen[] = [];
  const held: ServerResponse[] = [];
  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => { void handle(req, res); });
  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let body = '';
    for await (const part of req) body += part;
    if (!(req.url || '').includes('/chat/completions')) {
      if ((req.url || '').includes('/models')) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ data: [{ id: 'm' }] })); }
      else { res.writeHead(404); res.end('{}'); }
      return;
    }
    const parsed = JSON.parse(body) as { messages?: ChatMessage[]; tools?: unknown[]; stream?: boolean };
    const messages = parsed.messages ?? [];
    const tools = parsed.tools ?? [];
    const stream = Boolean(parsed.stream);
    seen.push({ messages, tools: tools.length, stream });
    if (tools.length === 0) {
      if (opts.sideDelayMs) await new Promise((done) => setTimeout(done, opts.sideDelayMs));
      return answer(res, stream, 'NONE');
    }
    const step = steps[seen.filter((s) => s.tools > 0).length - 1] ?? { text: 'DONE' };
    if ('hang' in step) {
      if (stream) res.writeHead(200, { 'content-type': 'text/event-stream' });
      held.push(res);
      return;
    }
    if ('status' in step) { res.writeHead(step.status, { 'content-type': 'application/json' }); res.end(step.body ?? '{"error":{"message":"scripted failure"}}'); return; }
    if ('call' in step) {
      const call = { id: 'call_' + seen.length, type: 'function' as const, function: { name: step.call.name, arguments: JSON.stringify(step.call.arguments) } };
      if (!stream) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: null, tool_calls: [call] }, finish_reason: 'tool_calls' }] }));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(sse({ tool_calls: [{ index: 0, ...call }] }));
      res.write(sse({}, 'tool_calls'));
      res.end('data: [DONE]\n\n');
      return;
    }
    return answer(res, stream, step.text);
  }
  function answer(res: ServerResponse, stream: boolean, text: string): void {
    if (stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(sse({ content: text }));
      res.write(sse({}, 'stop'));
      res.end('data: [DONE]\n\n');
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: text }, finish_reason: 'stop' }] }));
  }
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  return {
    url: `http://127.0.0.1:${port}/v1`,
    seen,
    close: () => new Promise<void>((resolve) => {
      for (const res of held) { try { res.destroy(); } catch { /* already gone */ } }
      server.closeAllConnections?.();
      server.close(() => resolve());
    }),
  };
}

export const text = (m: ChatMessage): string => (typeof m.content === 'string' ? m.content : '');

/** The main-loop requests (tools on offer), in order. */
export const mainRequests = (model: Worker): Seen[] => model.seen.filter((s) => s.tools > 0);

export interface Run { status: number | null; stdout: string; stderr: string; timedOut: boolean }

/** Start a program and wait for it to end, with this process's event loop
 *  still running: the scripted model lives in THIS process and answers over
 *  loopback. spawnSync cannot be used here - it blocks the loop that has to
 *  answer, the child's request is connected and never served, and the two
 *  wait for each other until one of them is stopped (2026-12-14: every model
 *  request of a first driver probe "hung", and the transport was innocent). */
export function runProgram(args: readonly string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number } = {}): Promise<Run> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd: opts.cwd, env: opts.env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '', stderr = '', timedOut = false, settled = false;
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d: string) => { stdout += d; });
    child.stderr.on('data', (d: string) => { stderr += d; });
    const timer = opts.timeoutMs ? setTimeout(() => { timedOut = true; child.kill(); }, opts.timeoutMs) : null;
    const done = (status: number | null) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({ status, stdout, stderr, timedOut });
    };
    child.on('error', () => done(null));
    child.on('close', (status) => done(status));
  });
}
