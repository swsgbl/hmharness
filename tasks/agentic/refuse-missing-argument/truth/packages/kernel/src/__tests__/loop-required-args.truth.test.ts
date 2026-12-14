import test from 'node:test';
import assert from 'node:assert/strict';
import { runLoop } from '../loop.ts';
import { Registry } from '../registry.ts';
import type { Tool } from '../types.ts';

// 留出真值(判定器专用)。只从主循环的公开入口(runLoop)看行为,不规定怎么实现、不要求导出什么。

type Step = { calls?: Array<{ name: string; args: string }>; text?: string | null };
function scripted(script: Step[]) {
  let i = 0;
  return async () => {
    const step = script[Math.min(i, script.length - 1)];
    i++;
    const calls = step.calls?.map((c, j) => ({ id: `call_${i}_${j}`, type: 'function' as const, function: { name: c.name, arguments: c.args } }));
    return { message: { role: 'assistant' as const, content: step.text ?? null, ...(calls ? { tool_calls: calls } : {}) }, usage: { prompt_tokens: 1, completion_tokens: 1 } };
  };
}
const fakeProvider = { name: 'fake', baseUrl: 'http://fake', model: 'fake-m', apiKey: 'k' } as never;
const counters = () => ({ executed: 0, asked: 0, gated: 0 });
type Counters = ReturnType<typeof counters>;
const editTool = (c: Counters): Tool => ({
  name: 'edit_file',
  description: 'surgical edit',
  parameters: { type: 'object', properties: { path: { type: 'string' }, old_string: { type: 'string' }, new_string: { type: 'string' } }, required: ['path', 'old_string', 'new_string'] },
  needsApproval: () => true,
  async execute() {
    c.executed++;
    return { output: 'edited' };
  },
});
const clockTool = (c: Counters): Tool => ({ name: 'clock', description: 'time', parameters: { type: 'object', properties: {} }, async execute() { c.executed++; return { output: '12:00' }; } });
const bareTool = (c: Counters): Tool => ({ name: 'ping', description: 'ping', async execute() { c.executed++; return { output: 'pong' }; } } as Tool);

async function drive(script: Step[], tools: (c: Counters) => Tool[] = (c) => [editTool(c)], content = 'change a') {
  const c = counters();
  const reg = new Registry();
  for (const t of tools(c)) reg.register(t);
  const results: Array<{ isError: boolean; output: string }> = [];
  const r = await runLoop({
    provider: fakeProvider,
    registry: reg,
    messages: [{ role: 'user', content }],
    ctx: { cwd: '.', home: '.' },
    approval: { ask: async () => { c.asked++; return true; } },
    toolGate: { check: async () => { c.gated++; return { allowed: true as const }; } },
    events: { onToolResult: (_name: string, output: string, isError: boolean) => { results.push({ isError, output }); } },
    chatImpl: scripted(script) as never,
  });
  const said = r.messages.filter((m) => m.role === 'tool').map((m) => String(m.content));
  return { c, results, said, reason: r.reason };
}
const call = (args: unknown) => ({ calls: [{ name: 'edit_file', args: JSON.stringify(args) }], text: null });

test('truth:repro a call without a required argument is not run, and nobody is asked to approve it', async () => {
  const { c, results, said, reason } = await drive([call({ old_string: 'a', new_string: 'b' }), { text: 'done another way' }]);
  assert.equal(reason, 'final', 'the task goes on');
  assert.deepEqual([c.executed, c.asked, c.gated], [0, 0, 0], 'not executed, not approved, not gated');
  assert.equal(said.length, 1);
  assert.match(said[0]!, /edit_file/);
  assert.match(said[0]!, /`path`/, 'the missing argument is named');
  assert.ok(/old_string/.test(said[0]!) && /new_string/.test(said[0]!), `the required ones are listed: ${said[0]}`);
  assert.deepEqual(results, [{ isError: true, output: said[0]! }], 'one result, an error');
});

test('truth:general a blank string and a null are missing too, each one named', async () => {
  const blank = await drive([call({ path: '', old_string: 'a', new_string: 'b' }), { text: 'done' }]);
  assert.equal(blank.c.executed + blank.c.asked + blank.c.gated, 0);
  assert.match(blank.said[0]!, /`path`/);
  const both = await drive([call({ path: null, old_string: '   ', new_string: 'b' }), { text: 'done' }]);
  assert.equal(both.c.executed, 0);
  assert.match(both.said[0]!, /`path`/);
  assert.match(both.said[0]!, /`old_string`/);
});

test('truth:general a value that is there is not missing, even a falsy one', async () => {
  const zero = await drive([call({ path: 'f.ts', old_string: 0, new_string: false }), { text: 'done' }]);
  assert.deepEqual([zero.c.executed, zero.c.asked, zero.c.gated], [1, 1, 1]);
  assert.deepEqual(zero.said, ['edited']);
});

test('truth:general after the refusal the corrected call runs as before', async () => {
  const { c, said } = await drive([call({ old_string: 'a', new_string: 'b' }), call({ path: 'f.ts', old_string: 'a', new_string: 'b' }), { text: 'done' }]);
  assert.deepEqual([c.executed, c.asked, c.gated], [1, 1, 1]);
  assert.equal(said.length, 2);
  assert.match(said[0]!, /`path`/);
  assert.equal(said[1], 'edited');
});

test('truth:general a tool that needs no approval is refused all the same', async () => {
  const writer = (c: Counters): Tool => ({
    name: 'write_file',
    description: 'write',
    parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] },
    async execute() {
      c.executed++;
      return { output: 'written' };
    },
  });
  const { c, results, said } = await drive([{ calls: [{ name: 'write_file', args: JSON.stringify({ content: 'hi' }) }], text: null }, { text: 'done' }], (c2) => [writer(c2)]);
  assert.equal(c.executed, 0);
  assert.equal(results.length, 1);
  assert.equal(results[0]!.isError, true);
  assert.match(said[0]!, /`path`/);
});

test('truth:general tools that require nothing, and tools that are not there, are not touched', async () => {
  const one = await drive([{ calls: [{ name: 'clock', args: '{}' }, { name: 'ping', args: '{}' }], text: null }, { text: 'done' }], (c2) => [clockTool(c2), bareTool(c2)], 'time?');
  assert.deepEqual([one.c.executed, one.said], [2, ['12:00', 'pong']]);
  const two = await drive([{ calls: [{ name: 'nobody', args: '{}' }], text: null }, { text: 'done' }], (c2) => [clockTool(c2)], '?');
  assert.match(two.said[0]!, /unknown tool/);
});
