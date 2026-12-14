import test from 'node:test';
import assert from 'node:assert/strict';
import { runLoop } from '../loop.ts';
import { Registry } from '../registry.ts';
import type { Tool } from '../types.ts';

// 留出真值(判定器专用)。只走 runLoop + Registry 的公开接口, 不假设任何新 API。
// 只断言"不该过期的不能过期"; "什么都没变的重复读取是否仍去重"不作断言(实现自由)。

const fakeProvider = { name: 'fake', baseUrl: 'http://fake', model: 'fake-m', apiKey: 'k' } as never;
type Step = { calls?: Array<{ name: string; args: string }>; text?: string | null };
function scripted(script: Step[]) {
  let i = 0;
  return async () => {
    const step = script[Math.min(i, script.length - 1)];
    i++;
    const calls = step.calls?.map((c, j) => ({ id: 'c' + i + '_' + j, type: 'function' as const, function: { name: c.name, arguments: c.args } }));
    return { message: { role: 'assistant' as const, content: step.text ?? null, ...(calls ? { tool_calls: calls } : {}) }, usage: { prompt_tokens: 1, completion_tokens: 1 } };
  };
}

/** 一个会变的世界: 读文件 / 改文件 / 跑命令(构建或 git 还原)。 */
function world() {
  let file = 'BEFORE', builds = 0;
  const n = { read: 0, edit: 0, command: 0 };
  const tools: Tool[] = [
    { name: 'read_file', description: 'read', parameters: { type: 'object', properties: {}, required: [] },
      async execute() { n.read++; return { output: file }; } },
    { name: 'edit_file', description: 'edit', parameters: { type: 'object', properties: { to: { type: 'string' } }, required: ['to'] },
      async execute(a) { n.edit++; file = String(a.to); return { output: 'edited' }; } },
    { name: 'run_command', description: 'run', parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] },
      async execute(a) {
        n.command++;
        const c = String(a.command);
        if (c === 'npm run build') { builds++; return { output: 'build #' + builds + ' of "' + file + '"' }; }
        if (c === 'git checkout -- a.ts') { file = 'RESTORED'; return { output: 'restored' }; }
        if (c === 'flaky') { if (n.command === 1) return { output: 'ENOENT tool missing', isError: true }; return { output: 'flaky ok' }; }
        return { output: 'ran ' + c };
      } },
  ];
  return { tools, n: () => ({ ...n, builds }), file: () => file };
}
const outputs = (r: { messages: Array<{ role: string; content?: string | null }> }) => r.messages.filter((m) => m.role === 'tool').map((m) => String(m.content));
const run = (w: ReturnType<typeof world>, script: Step[], extra = {}) => runLoop({
  provider: fakeProvider, registry: new Registry().registerAll(w.tools),
  messages: [{ role: 'user', content: 'go' }], ctx: { cwd: '.', home: '.' }, chatImpl: scripted(script) as never, ...extra,
});
const BUILD = { name: 'run_command', args: '{"command":"npm run build"}' };
const READ = { name: 'read_file', args: '{}' };
const EDIT = (to: string) => ({ name: 'edit_file', args: JSON.stringify({ to }) });

test('truth:repro re-running the same command after an edit executes again and reflects the edit', async () => {
  const w = world();
  const r = await run(w, [{ calls: [BUILD], text: null }, { calls: [EDIT('AFTER')], text: null }, { calls: [BUILD], text: null }, { text: 'done' }]);
  assert.equal(w.n().builds, 2, 'the build really ran twice');
  assert.deepEqual(outputs(r), ['build #1 of "BEFORE"', 'edited', 'build #2 of "AFTER"']);
});

test('truth:general reading a file after it was edited returns the new content', async () => {
  const w = world();
  const r = await run(w, [{ calls: [READ], text: null }, { calls: [EDIT('AFTER')], text: null }, { calls: [READ], text: null }, { text: 'done' }]);
  assert.equal(w.n().read, 2, 'the second read really ran');
  assert.deepEqual(outputs(r), ['BEFORE', 'edited', 'AFTER']);
});

test('truth:general the same command repeated with nothing in between is really executed', async () => {
  const w = world();
  const r = await run(w, [{ calls: [BUILD], text: null }, { calls: [BUILD], text: null }, { calls: [BUILD], text: null }, { text: 'done' }]);
  assert.equal(w.n().builds, 3, 'executed three times');
  assert.deepEqual(outputs(r), ['build #1 of "BEFORE"', 'build #2 of "BEFORE"', 'build #3 of "BEFORE"']);
});

test('truth:general a repeated edit is really applied again (the file was restored out of band in between)', async () => {
  const w = world();
  const r = await run(w, [
    { calls: [EDIT('X')], text: null },
    { calls: [{ name: 'run_command', args: '{"command":"git checkout -- a.ts"}' }], text: null },
    { calls: [EDIT('X')], text: null },
    { text: 'done' },
  ]);
  assert.equal(w.file(), 'X', 'the second identical edit was applied, not answered from a cache');
  assert.equal(w.n().edit, 2);
});

test('truth:general a user message injected mid-run invalidates what was read before', async () => {
  const w = world();
  const queue = ['[inject] I changed the file myself - read it again'];
  await run(w, [{ calls: [READ], text: null }, { calls: [READ], text: null }, { text: 'done' }], { injectQueue: () => (queue.length ? queue.shift()! : null) });
  assert.equal(w.n().read, 2, 'the re-read after the user message ran for real');
});

test('truth:guard a failed call is never served from a cache', async () => {
  const w = world();
  const r = await run(w, [{ calls: [{ name: 'run_command', args: '{"command":"flaky"}' }], text: null }, { calls: [{ name: 'run_command', args: '{"command":"flaky"}' }], text: null }, { text: 'done' }]);
  assert.deepEqual(outputs(r), ['ENOENT tool missing', 'flaky ok']);
});
