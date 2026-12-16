import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { contextPack, makeApproval, runAgentTask } from '../runner.ts';
import { baseTools, rememberTool } from '../tools.ts';
import { Registry, defaultConfig, type ChatMessage, type Tool } from '@hmharness/kernel';
import { readNotes, sessionGetsCanary } from '@hmharness/evolution';

/** A model on the loopback that answers at once. It replaces a provider that
 *  cannot be reached at all: the kernel retries that with backoff for 159 s
 *  (measured 2026-11-27 - 6 attempts, and on Windows each connect takes ~4 s
 *  despite a 300 ms timeout), and three tests here used to spend that long
 *  EACH - which is what set the wall-clock time of the whole suite.
 *    fail:  every request gets HTTP 401 - not retried, the task fails at once
 *    call:  each request that carries tools gets one call to it until it has
 *           been answered `times` times (1 unless given), then 'done' */
async function standInModel(opts: { fail?: boolean; call?: Tool; times?: number } = {}): Promise<{ url: string; close(): Promise<void> }> {
  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => { void handle(req, res); });
  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let body = '';
    for await (const part of req) body += part;
    if (!(req.url ?? '').includes('/chat/completions')) { res.writeHead(404); res.end('{}'); return; }
    if (opts.fail) { res.writeHead(401, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'Invalid API key', type: 'authentication_error' } })); return; }
    const parsed = JSON.parse(body) as { messages?: ChatMessage[]; tools?: unknown[]; stream?: boolean };
    const messages = parsed.messages ?? [];
    const withTools = (parsed.tools ?? []).length > 0;
    const answered = messages.slice(messages.map((m) => m.role).lastIndexOf('user') + 1).filter((m) => m.role === 'tool').length;
    const call = opts.call && withTools && answered < (opts.times ?? 1) ? [{ id: `call_${answered + 1}`, type: 'function' as const, function: { name: opts.call.name, arguments: '{}' } }] : undefined;
    const text = call ? null : 'done';
    // the runner streams; answer in whichever form the request asked for
    if (parsed.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const chunk = (delta: object, finish: string | null = null): string => `data: ${JSON.stringify({ choices: [{ delta, finish_reason: finish }] })}\n\n`;
      if (call) res.write(chunk({ tool_calls: call.map((c) => ({ index: 0, ...c })) }));
      if (text) res.write(chunk({ content: text }));
      res.write(chunk({}, call ? 'tool_calls' : 'stop'));
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: text, ...(call ? { tool_calls: call } : {}) }, finish_reason: call ? 'tool_calls' : 'stop' }] }));
  }
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  return { url: `http://127.0.0.1:${port}/v1`, close: () => new Promise<void>((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); }) };
}

const providerFor = (url: string): { baseUrl: string; apiKey: string; model: string } => ({ baseUrl: url, apiKey: 'k', model: 'm' });
const registryWith = (extra?: Tool): Registry => { const r = new Registry(); for (const t of baseTools) r.register(t); if (extra) r.register(extra); return r; };

test('approval gate: yes / config-auto pass without a TTY; ask denies headless', async () => {
  // --yes / --yolo: every gate passes, nothing may block the loop
  const yolo = makeApproval(defaultConfig(), true);
  assert.equal(await yolo.ask('run_command', { command: 'x' }), true);
  assert.equal(await yolo.ask('write_file', { path: 'a' }), true);

  // config-level approval:'auto' behaves the same even with yes=false
  const auto = makeApproval({ ...defaultConfig(), approval: 'auto' }, false);
  assert.equal(await auto.ask('run_command', { command: 'x' }), true);

  // default 'ask' in a non-TTY (how the web server / pipes run): deny-first
  const ask = makeApproval(defaultConfig(), false);
  if (!process.stdin.isTTY) {
    assert.equal(await ask.ask('run_command', { command: 'x' }), false);
  }
});

test('YOLO fix: when yes=true, caller-provided approvalAsk must NOT override auto-approve', async () => {
  // this is the exact bug: the TUI always passes approvalAsk for its nice
  // dialog, but that used to take precedence over the yes flag - so /yolo
  // was cosmetic and the dialog kept popping (user-reported "still asks")
  //
  // The model has to CALL a gated tool for the gate to matter. This test used
  // to run against a provider that fails on the very first request: nothing
  // ever reached the gate, `asked` was 0 whatever the code did - it passed
  // with the bug put back (checked 2026-11-27), after 159 s of retries.
  let ran = 0;
  const gated: Tool = {
    name: 'gated', description: 'a tool that always needs approval',
    parameters: { type: 'object', properties: {} }, needsApproval: () => true,
    async execute() { ran++; return { output: 'ran' }; },
  };
  const model = await standInModel({ call: gated });
  let asked = 0;
  const run = (yes: boolean): Promise<unknown> => runAgentTask({
    task: 'call the gated tool', registry: registryWith(gated), cfg: { ...defaultConfig(), provider: providerFor(model.url) },
    yes,
    approvalAsk: () => { asked++; return Promise.resolve(false); }, // would deny if consulted
    events: {},
  } as never);
  try {
    // positive control first: without /yolo the caller's gate IS consulted
    const denied = await run(false);
    assert.equal(asked, 1, 'without /yolo the caller-supplied gate is consulted exactly once');
    assert.equal(ran, 0, 'and its denial holds: the gated tool did not run');
    assert.equal((denied as { reason?: string }).reason, 'final', 'the task still finishes');

    // now with /yolo: the approvalAsk is never consulted, the tool runs
    await run(true);
    assert.equal(asked, 1, 'approvalAsk must not be consulted when yes=true');
    assert.equal(ran, 1, 'the gated tool ran without asking');
  } finally { await model.close(); }
});

test('trajectory wiring: runAgentTask leaves a typed, replayable trajectory even when the provider fails', async () => {
  const home = await mkdtemp(join(tmpdir(), 'hmh-trajwire-'));
  const prevHome = process.env.HMH_HOME;
  process.env.HMH_HOME = home;
  // the provider rejects the task at once (HTTP 401 is never retried)
  const model = await standInModel({ fail: true });
  try {
    await runAgentTask({
      task: 'probe task',
      registry: registryWith(),
      cfg: { ...defaultConfig(), provider: providerFor(model.url) },
      yes: true,
      events: {},
    } as never).catch(() => null);
    // read at once - the run record is on disk by the time the task returns
    // (it used to need a 3 s drain here: the appends queued behind 159 s of
    // retry backoff)
    const runsDir = join(home, 'runs');
    const ids = await readdir(runsDir);
    assert.ok(ids.length >= 1, 'a run directory exists');
    const dir = join(runsDir, ids[0]!);
    const raw = await readFile(join(dir, 'trajectory.jsonl'), 'utf8');
    const events = raw.trim().split('\n').map((l) => JSON.parse(l) as { type: string; actor: string; id?: string; ts?: string });
    const types = events.map((e) => e.type);
    assert.equal(types[0], 'run.created');
    assert.ok(types.includes('context.assembled'), 'context event recorded');
    assert.equal(types[types.length - 1], 'run.failed', 'provider failure recorded as run.failed');
    assert.ok(events.every((e) => e.id && e.ts), 'events carry id+ts');
    const summary = JSON.parse(await readFile(join(dir, 'summary.json'), 'utf8')) as { task: string; outcome: { success: boolean } };
    assert.equal(summary.task, 'probe task');
    assert.equal(summary.outcome.success, false);
  } finally {
    process.env.HMH_HOME = prevHome;
    await model.close();
    await rm(home, { recursive: true, force: true });
  }
});

test('a session is not capped by the config\'s maxTurns; a caller that names a cap for its own run is stopped there (the loop read no cap until 2026-12-16)', async () => {
  const home = await mkdtemp(join(tmpdir(), 'hmh-turncap-'));
  const prevHome = process.env.HMH_HOME;
  process.env.HMH_HOME = home;
  const tick: Tool = { name: 'tick', description: 'a tool that does nothing', parameters: { type: 'object', properties: {} }, async execute() { return { output: 'ok' }; } };
  // a model that calls the tool forty times, then answers
  const model = await standInModel({ call: tick, times: 40 });
  try {
    const cfg = { ...defaultConfig(), provider: providerFor(model.url), maxTurns: 2 };
    const free = await runAgentTask({ task: 'keep working', registry: registryWith(tick), cfg, yes: true, events: {} } as never);
    assert.deepEqual([free.reason, free.turns], ['final', 41], 'forty tool calls and the answer: the config\'s number (2 here) is not a cap on a session');
    const capped = await runAgentTask({ task: 'keep working', registry: registryWith(tick), cfg, yes: true, events: {}, maxTurns: 3 } as never);
    assert.deepEqual([capped.reason, capped.turns], ['turn-valve', 3], 'the caller named three: the run stopped there');
    assert.match(capped.text, /Turn limit reached \(3 turns\)/);
  } finally {
    process.env.HMH_HOME = prevHome;
    await model.close();
    await rm(home, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('the routing records never carry a configured key from the task text (2026-12-05)', async () => {
  const home = await mkdtemp(join(tmpdir(), 'hmh-routing-'));
  const prevHome = process.env.HMH_HOME;
  process.env.HMH_HOME = home;
  // built at runtime; not a credential. Its shape is one no pattern knows, so
  // only the copy of it configured in this home can find it.
  const odd = 'ws_' + 'a1b2c3d4e5f6g7h8'.repeat(2);
  await writeFile(join(home, 'config.json'), JSON.stringify({ providers: { x: { apiKey: odd } } }), 'utf8');
  // a task that completes: only then is the second record (the outcome) written
  const model = await standInModel();
  try {
    await runAgentTask({
      task: `add ${odd} as the key`,
      registry: registryWith(),
      cfg: { ...defaultConfig(), provider: providerFor(model.url) },
      yes: true,
      events: {},
    } as never);
    // two records per task (the shadow route before it, the outcome after it),
    // each written without being waited for: wait for the second one to land
    const file = join(home, 'evolution', 'routing.jsonl');
    const rows = async (): Promise<Array<{ task: string }>> => (await readFile(file, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as { task: string });
    let written = await rows();
    for (const end = Date.now() + 5_000; written.length < 2 && Date.now() < end;) { await new Promise((resolve) => setTimeout(resolve, 20)); written = await rows(); }
    assert.equal(written.length, 2, 'both routing records are written');
    for (const row of written) assert.equal(row.task, 'add [REDACTED:key] as the key', 'a configured key reached the routing record');
  } finally {
    process.env.HMH_HOME = prevHome;
    await model.close();
    await rm(home, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('nothing replayed into a prompt from an older home carries a configured key, whichever layer wrote it down (2026-12-05)', async () => {
  const home = await mkdtemp(join(tmpdir(), 'hmh-context-'));
  const prevHome = process.env.HMH_HOME;
  process.env.HMH_HOME = home;
  // built at runtime; not a credential. Its shape is one no pattern knows, so
  // only the copy of it configured in this home can find it.
  const odd = 'ws_' + 'a1b2c3d4e5f6g7h8'.repeat(2);
  try {
    await writeFile(join(home, 'config.json'), JSON.stringify({ providers: { x: { apiKey: odd } } }), 'utf8');
    // two layers whose own readers do not redact: a memory note and a skill description
    await mkdir(join(home, 'memory'), { recursive: true });
    await writeFile(join(home, 'memory', 'memory.md'), `- [2026-09-10T08:00:00.000Z] the relay key for search is ${odd}\n`, 'utf8');
    await mkdir(join(home, 'skills', 'active', 'relay-setup'), { recursive: true });
    await writeFile(join(home, 'skills', 'active', 'relay-setup', 'SKILL.md'), `---\nname: relay-setup\ndescription: how to add the relay provider, its key is ${odd}\n---\nbody\n`, 'utf8');
    const pack = await contextPack('add the relay provider for search and continue', undefined, {});
    // the control: both layers are still offered - the key goes, the lesson stays
    assert.ok(pack.memory.includes('[REDACTED:key]'), 'the memory note should still be injected: ' + JSON.stringify(pack));
    assert.ok(pack.skills.includes('[REDACTED:key]'), 'the skill should still be injected: ' + JSON.stringify(pack));
    for (const block of [pack.memory, pack.skills, pack.insights, pack.cognitive]) assert.ok(!block.includes(odd), 'a configured key was replayed into a prompt');
    assert.deepEqual(pack.skillsInjected, ['relay-setup']);
  } finally {
    process.env.HMH_HOME = prevHome;
    await rm(home, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('a skill of another workspace is not on offer here; one that holds everywhere is (2026-12-16)', async () => {
  const home = await mkdtemp(join(tmpdir(), 'hmh-context-'));
  const prevHome = process.env.HMH_HOME;
  process.env.HMH_HOME = home;
  const skill = async (name: string, front: string): Promise<void> => {
    await mkdir(join(home, 'skills', 'active', name), { recursive: true });
    await writeFile(join(home, 'skills', 'active', name, 'SKILL.md'), `---\n${front}description: what ${name} does\n---\nbody\n`, 'utf8');
  };
  try {
    // the library as it stands says nothing of where a skill may go, and holds everywhere; what evolution writes in a workspace says so
    await skill('everywhere', 'name: everywhere\n');
    await skill('of-site', 'name: of-site\nscope: "site"\n');
    await skill('of-hmh', 'name: of-hmh\nscope: hmh\n');
    // in a workspace: its own, and what holds everywhere
    assert.deepEqual((await contextPack('fix the build', undefined, { workspace: 'hmh' })).skillsInjected, ['everywhere', 'of-hmh']);
    assert.deepEqual((await contextPack('fix the build', undefined, { workspace: 'site' })).skillsInjected, ['everywhere', 'of-site']);
    // outside every workspace: only what holds everywhere
    for (const workspace of [undefined, null]) {
      assert.deepEqual((await contextPack('fix the build', undefined, { workspace })).skillsInjected, ['everywhere'], `workspace ${workspace}`);
    }
    // canary skills go by the same rule. One in five sessions is given the canary block: find one
    let canarySession = '';
    for (let i = 0; i < 500 && !canarySession; i++) if (sessionGetsCanary(`s${i}`)) canarySession = `s${i}`;
    assert.ok(canarySession, 'some session gets the canary block');
    await mkdir(join(home, 'skills', 'canary', 'of-hmh-canary'), { recursive: true });
    await writeFile(join(home, 'skills', 'canary', 'of-hmh-canary', 'SKILL.md'), '---\nname: of-hmh-canary\nscope: hmh\ndescription: what the canary does\n---\nbody\n', 'utf8');
    assert.deepEqual((await contextPack('fix the build', canarySession, { workspace: 'hmh' })).skillsInjected, ['everywhere', 'of-hmh', 'of-hmh-canary']);
    assert.deepEqual((await contextPack('fix the build', canarySession, { workspace: 'site' })).skillsInjected, ['everywhere', 'of-site'], 'another workspace\'s canary is not on offer');
  } finally {
    process.env.HMH_HOME = prevHome;
    await rm(home, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('remember keeps a note to the workspace it is written in, unless the model says it holds everywhere', async () => {
  const home = await mkdtemp(join(tmpdir(), 'hmh-remember-'));
  const prevHome = process.env.HMH_HOME;
  process.env.HMH_HOME = home;
  // the registry as the web server writes it; a folder of the workspace to write from
  const work = join(home, 'work');
  await mkdir(work, { recursive: true });
  await writeFile(join(home, 'workspaces.json'), JSON.stringify({ current: 'w0', items: [{ id: 'w0', name: 'proj', path: work }] }), 'utf8');
  try {
    // inside the workspace: the note is the workspace's, and the answer says so
    assert.equal((await rememberTool.execute({ note: 'the report is built with the legacy flag' }, { cwd: work, home } as never)).output, 'remembered (workspace: proj).');
    // said to hold everywhere - the model's own call, in the open: it is written as a global one, and the answer says so
    assert.equal((await rememberTool.execute({ note: 'npm needs the proxy on this machine', scope: 'global' }, { cwd: work, home } as never)).output, 'remembered (global, as asked - written from workspace proj).');
    // outside every workspace: global, whichever is asked
    assert.equal((await rememberTool.execute({ note: 'a general lesson' }, { cwd: home, home } as never)).output, 'remembered.');
    assert.deepEqual((await readNotes(home)).map((n) => n.text), [
      'the report is built with the legacy flag [ws:proj]',
      'npm needs the proxy on this machine',
      'a general lesson',
    ]);
  } finally {
    process.env.HMH_HOME = prevHome;
    await rm(home, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('a thrown task error carries sessionId: the rollout stays bound for /export and resume (2026-10-08)', async () => {
  // regression: a provider HTTP 400 killed the task AFTER the session file
  // was created and the user event written — but the throw hid the id, the
  // TUI never bound currentSessionId on the error path, and /export said
  // "还没有可导出的会话内容" while the rollout sat complete on disk.
  const home = await mkdtemp(join(tmpdir(), 'hmh-siderr-'));
  const prevHome = process.env.HMH_HOME;
  process.env.HMH_HOME = home;
  // any provider error the kernel does not retry does; 401 is the fastest one
  const model = await standInModel({ fail: true });
  try {
    const err = await runAgentTask({
      task: 'probe task',
      registry: registryWith(),
      cfg: { ...defaultConfig(), provider: providerFor(model.url) },
      yes: true,
      events: {},
    } as never).then(() => null, (e: unknown) => e);
    assert.ok(err instanceof Error, 'the failing provider surfaces as an error');
    const sid = (err as Error & { sessionId?: string }).sessionId;
    assert.ok(typeof sid === 'string' && sid.length > 0, 'the error carries the sessionId the runner created');
    // the rollout lands in a date-nested dir (sessions/YYYY/MM/DD/<id>.jsonl)
    // - find it without hard-coding today's date
    const findRollout = async (d: string): Promise<string | null> => {
      for (const e of await readdir(d, { withFileTypes: true }).catch(() => [])) {
        const f = join(d, e.name);
        if (e.isDirectory()) { const hit = await findRollout(f); if (hit) return hit; }
        else if (e.name === sid + '.jsonl') return f;
      }
      return null;
    };
    const file = await findRollout(join(home, 'sessions'));
    assert.ok(file, 'that exact rollout file exists on disk (sid=' + sid + ')');
  } finally {
    process.env.HMH_HOME = prevHome;
    await model.close();
    await rm(home, { recursive: true, force: true });
  }
});

test('approved-rules: structured matching blocks path traversal (review security fix)', async () => {
  const mod = await import('../runner.ts');
  const matchesRule = (mod as unknown as { matchesRule: (r: Array<{tool:string;argPrefix:string;time:string}>, t: string, a: Record<string, unknown>) => boolean }).matchesRule;
  assert.equal(typeof matchesRule, 'function', 'matchesRule exported');
  const rules = [{ tool: 'run_command', argPrefix: '{"command":"node scripts/"}', time: 'now' }];
  assert.equal(matchesRule(rules, 'run_command', { command: 'node scripts/publish.cjs' }), true, 'path-safe extension passes');
  assert.equal(matchesRule(rules, 'run_command', { command: 'node scripts/../../evil.js' }), false, 'path traversal blocked');
  assert.equal(matchesRule(rules, 'run_command', { command: 'node scripts/sub/../../evil.js' }), false, 'NESTED traversal blocked (first differing segment is not ..)');
  assert.equal(matchesRule(rules, 'run_command', { command: 'node scripts/a/b/../../../evil.js' }), false, 'deep traversal blocked');
  assert.equal(matchesRule(rules, 'run_command', { command: 'node scripts/a\\b\\..\\..\\evil.js' }), false, 'windows-separator traversal blocked');
  assert.equal(matchesRule(rules, 'write_file', { command: 'node scripts/x' }), false, 'different tool blocked');
});

test("the catalogue of the harness's parts rides on run.started: names of what the run was started with", async () => {
  const home = await mkdtemp(join(tmpdir(), 'hmh-parts-'));
  const prevHome = process.env.HMH_HOME;
  process.env.HMH_HOME = home;
  const model = await standInModel();
  try {
    await runAgentTask({
      task: 'probe task',
      registry: registryWith(),
      cfg: { ...defaultConfig(), provider: providerFor(model.url), approval: 'auto', contextManager: { mode: 'v2' } },
      maxTurns: 20,
      events: {},
    } as never).catch(() => null);
    const runsDir = join(home, 'runs');
    const ids = await readdir(runsDir);
    const raw = await readFile(join(runsDir, ids[0]!, 'trajectory.jsonl'), 'utf8');
    const started = raw.trim().split('\n').map((l) => JSON.parse(l) as { type: string; payload: { task?: string; parts?: Record<string, string> } }).find((e) => e.type === 'run.started');
    assert.equal(started?.payload.task, 'probe task');
    // names only: nothing of the provider, of the home or of the tools is in the record
    assert.deepEqual(started?.payload.parts, { context: 'v2 (config)', summary: 'handoff (config)', verification: 'auto (config)', limits: 'max-turns (caller: 20)' });
  } finally {
    process.env.HMH_HOME = prevHome;
    await model.close();
    await rm(home, { recursive: true, force: true });
  }
});
