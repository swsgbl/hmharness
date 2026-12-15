/**
 * One goal session through the real runner, with a scripted model (2026-12-15).
 *
 * goal-runner.test.ts runs the runner on fake sessions and fake commands. This
 * one lets the runner do what it does for real: the header in front of the
 * task, the second context manager on, a message said while the session runs
 * entering it, the verification command run in the workspace, what the
 * session leaves put on the goal, and a step nobody can approve ending it.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GOAL_DIR_IN_WORKSPACE, HANDOFF_MARK, createGoal, defaultConfig, readGoal, sayToGoal } from '@hmharness/kernel';
import { runGoal, type GoalEvent } from '../goal-runner.ts';

interface Scripted { url: string; seen: Array<{ messages: any[]; tools: string[] }>; close(): Promise<void> }

/** A model that follows a script, one step per main-loop request, and answers every side call with a handoff text. Every main-loop request is recorded. */
async function scriptedModel(steps: Array<{ call: string; args: Record<string, unknown> } | { text: string }>): Promise<Scripted> {
  const seen: Scripted['seen'] = [];
  const queue = [...steps];
  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => { void handle(req, res); });
  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let body = '';
    for await (const part of req) body += part;
    if (!(req.url || '').includes('/chat/completions')) {
      if ((req.url || '').includes('/models')) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ data: [{ id: 'm' }] })); }
      else { res.writeHead(404); res.end('{}'); }
      return;
    }
    const parsed = JSON.parse(body) as { messages?: any[]; tools?: Array<{ function: { name: string } }>; stream?: boolean };
    const messages = parsed.messages ?? [];
    if (!(parsed.tools ?? []).length) {
      // a side call: the handoff of the context manager, or whatever else asks
      // from the second compaction on, the handoff is rebuilt on top of the previous one, so the kernel's words do not open the message
      const askedForHandoff = messages.some((m: { role: string; content?: unknown }) => m.role === 'user' && String(m.content ?? '').includes('REMOVED FROM THE CONVERSATION'));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: askedForHandoff ? 'HANDOFF: the steps so far' : 'ok' }, finish_reason: 'stop' }] }));
      return;
    }
    seen.push({ messages, tools: (parsed.tools ?? []).map((t) => t.function.name) });
    const step = queue.shift() ?? { text: null };
    const toolCall = 'call' in step ? [{ id: 'call_' + seen.length, type: 'function' as const, function: { name: step.call, arguments: JSON.stringify(step.args ?? {}) } }] : undefined;
    const text = toolCall ? null : (step as { text: string | null }).text;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const chunk = (delta: object, finish: string | null = null): string => `data: ${JSON.stringify({ choices: [{ delta, finish_reason: finish }] })}\n\n`;
    if (toolCall) res.write(chunk({ tool_calls: toolCall.map((c) => ({ index: 0, ...c })) }));
    if (text) res.write(chunk({ content: text }));
    res.write(chunk({}, toolCall ? 'tool_calls' : 'stop'));
    res.write('data: [DONE]\n\n');
    res.end();
  }
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  return { url: `http://127.0.0.1:${port}/v1`, seen, close: () => new Promise<void>((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); }) };
}

const content = (m: { content?: unknown }): string => (typeof m.content === 'string' ? m.content : '');

test('one goal session through the real runner: the header ahead of the task, recall on offer, a message said meanwhile entering it, and the real verification', { timeout: 30_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hmh-goallive-'));
  const home = join(dir, 'home'), workspace = join(dir, 'ws');
  await mkdir(workspace, { recursive: true });
  const prev = process.env.HMH_HOME;
  process.env.HMH_HOME = home;
  // the first call takes two seconds: long enough for a message said meanwhile to be picked up
  const model = await scriptedModel([
    { call: 'run_command', args: { command: 'node -e "setTimeout(()=>{},2000)"' } },
    { text: 'the plan is written; feature one is next' },
  ]);
  try {
    const goal = await createGoal(home, {
      outcome: 'the list view paginates',
      workspace,
      constraints: ['no new dependencies'],
      verify: { command: 'node -e "console.log(42)"', expect: '42' },
    });
    const events: GoalEvent[] = [];
    // yes: a goal session goes through the same gate as any other (the command below needs it), and a runner detached from a terminal has nobody to ask
    const running = runGoal({ home, cfg: { ...defaultConfig(), provider: { baseUrl: model.url, apiKey: 'k', model: 'm', timeoutMs: 20_000 } }, goalId: goal.id, yes: true, onEvent: (e) => events.push(e) });
    // say something once the session is under way
    while (model.seen.length === 0) await new Promise((r) => setTimeout(r, 20));
    await sayToGoal(home, goal.id, 'also keep the old route working');
    const out = await running;
    assert.equal(out!.status, 'done', JSON.stringify(events));
    assert.equal(out!.sessions.length, 1);
    // what the session was asked on, first: the runner's prompt, then the goal's header, then the task
    const first = model.seen[0]!;
    assert.equal(first.messages[0]!.role, 'system');
    assert.match(content(first.messages[0]!), /^You are hmh/);
    assert.equal(first.messages[1]!.role, 'system');
    assert.match(content(first.messages[1]!), /^\[persistent goal g-[0-9a-f-]+ - session 1, which sets the work up\]\n\nOUTCOME - what done means:\nthe list view paginates\n\nCONSTRAINTS:\n- no new dependencies\n/);
    // this session has a grant for its commands: what leaves the machine is still said to be the user's to ask for
    assert.match(content(first.messages[1]!), /WHAT STAYS WITH THE USER:\n[^\n]*Never push, publish, or send anything off the machine unless the outcome or a constraint says so/);
    assert.equal(first.messages[2]!.role, 'user');
    assert.match(content(first.messages[2]!), /^Start the work towards this goal\./);
    assert.equal(first.messages.length, 3);
    // the goal's sessions always run with the second context manager: the recall tool is on offer
    assert.ok(first.tools.includes('recall_context'), first.tools.join(','));
    // the second request carries the tool result, and what the user said meanwhile as a user turn
    const second = model.seen[1]!.messages;
    const shown = second.map((m) => m.role === 'system' ? 'system' : `${m.role}: ${content(m).slice(0, 300)}`).join('\n');
    assert.ok(second.some((m) => m.role === 'tool'), 'the command ran: ' + shown);
    assert.ok(second.some((m) => m.role === 'user' && content(m) === 'also keep the old route working'), 'the message said meanwhile entered the session: ' + shown);
    // the verification command really ran, in the workspace: it printed 42 and exited 0
    assert.ok(out!.log.some((l) => l.event === 'verify' && l.detail === 'passed'));
    // the session is a real one: its log is under sessions/
    const sessionId = out!.sessions[0]!.session;
    assert.ok(sessionId.length > 0);
    const logs = (await readdir(join(home, 'sessions'), { recursive: true })).filter((f) => String(f).endsWith('.jsonl'));
    assert.ok(logs.some((f) => String(f).includes(sessionId)), `the session log of ${sessionId}`);
    // what the session left is on the goal, and in the workspace's handoff file
    assert.equal(out!.handoff, 'the plan is written; feature one is next');
    assert.ok((await readFile(join(workspace, GOAL_DIR_IN_WORKSPACE, 'handoff.md'), 'utf8')).includes('the plan is written; feature one is next'));
    assert.ok(out!.spent.tokens > 0, 'tokens were counted');
    // what the runner reported, in order: the session, and the verification that ended the goal
    assert.deepEqual(events, [
      { type: 'session-starts', index: 1, role: 'initializer', said: 0 },
      { type: 'session-ended', index: 1, reason: 'final', turns: 2, tokens: out!.sessions[0]!.tokens },
      { type: 'verify', passed: true, code: 0 },
    ]);
    assert.equal((await readGoal(home, goal.id))!.status, 'done');
  } finally {
    if (prev === undefined) delete process.env.HMH_HOME; else process.env.HMH_HOME = prev;
    await model.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('a goal whose session outgrows its window carries the handoff its context manager wrote', { timeout: 30_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hmh-goallive-'));
  const home = join(dir, 'home'), workspace = join(dir, 'ws');
  await mkdir(workspace, { recursive: true });
  const prev = process.env.HMH_HOME;
  process.env.HMH_HOME = home;
  // six files of 12,000 chars, read one a turn in a budget of 30,000: the first reads are evicted, and the handoff hook is asked for a handoff
  for (let i = 0; i < 6; i++) await writeFile(join(workspace, `big${i}.txt`), 'x'.repeat(12_000), 'utf8');
  const model = await scriptedModel([
    ...Array.from({ length: 6 }, (_, i) => ({ call: 'read_file', args: { path: `big${i}.txt` } })),
    { text: 'done for now' },
  ]);
  try {
    const goal = await createGoal(home, { outcome: 'write the big files', workspace, verify: { command: 'node -e "console.log(42)"', expect: '42' } });
    const out = await runGoal({ home, cfg: { ...defaultConfig(), provider: { baseUrl: model.url, apiKey: 'k', model: 'm', timeoutMs: 20_000 }, maxContextChars: 30_000 }, goalId: goal.id });
    assert.equal(out!.status, 'done');
    // the handoff the model wrote for the context manager, and how the session ended
    assert.equal(out!.handoff, 'HANDOFF: the steps so far\n\ndone for now');
    assert.ok(model.seen.some((r) => r.messages.some((m: { content?: unknown }) => content(m).startsWith(HANDOFF_MARK))), 'the handoff was in a view of the session');
  } finally {
    if (prev === undefined) delete process.env.HMH_HOME; else process.env.HMH_HOME = prev;
    await model.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('a step nobody can approve ends the session: the model is not asked again, and the goal waits for the user, naming the step', { timeout: 30_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hmh-goallive-'));
  const home = join(dir, 'home'), workspace = join(dir, 'ws');
  await mkdir(workspace, { recursive: true });
  const prev = process.env.HMH_HOME;
  process.env.HMH_HOME = home;
  const model = await scriptedModel([
    { call: 'run_command', args: { command: 'node -e "console.log(1)"' } },
    { text: 'this must never be asked for' },
  ]);
  try {
    const goal = await createGoal(home, { outcome: 'anything that needs a command', workspace, verify: { command: 'node -e "console.log(42)"', expect: '42' } });
    const events: GoalEvent[] = [];
    // no yes, and no terminal to ask on: the gate refuses the command, and that is where the session stops
    const out = await runGoal({ home, cfg: { ...defaultConfig(), provider: { baseUrl: model.url, apiKey: 'k', model: 'm', timeoutMs: 20_000 } }, goalId: goal.id, onEvent: (e) => events.push(e) });
    assert.equal(out!.status, 'awaiting-user');
    assert.equal(model.seen.length, 1, 'one request: the refusal was the end of it');
    assert.equal(out!.sessions[0]!.reason, 'interrupted');
    assert.deepEqual([out!.log.at(-1)!.event, out!.log.at(-1)!.detail], ['awaiting-user', 'blocked: run_command {"command":"node -e \\"console.log(1)\\""}']);
    assert.match(out!.handoff ?? '', /^\[the session before was stopped at run_command \{"command":"node -e \\"console.log\(1\)\\""\}: it needed approval, and nobody could give it just then\]/);
    assert.deepEqual(events.map((e) => e.type), ['session-starts', 'session-ended', 'blocked']);
    // no verification ran, and the handoff file says the goal waits
    assert.ok(!out!.log.some((l) => l.event === 'verify'));
    assert.match(await readFile(join(workspace, GOAL_DIR_IN_WORKSPACE, 'handoff.md'), 'utf8'), /^# Handoff of g-[0-9a-f-]+\n\nStatus: awaiting-user\./);
  } finally {
    if (prev === undefined) delete process.env.HMH_HOME; else process.env.HMH_HOME = prev;
    await model.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});
