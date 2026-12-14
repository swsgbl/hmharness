import test from 'node:test';
import assert from 'node:assert/strict';
import { runLoop, sanitizeToolCalls } from '../loop.ts';
import { Registry } from '../registry.ts';
import type { Tool } from '../types.ts';

// 留出真值(判定器专用)。只从主循环的公开入口和回放前的整理函数看行为,不规定怎么实现。

type Step = { calls?: Array<{ name: string; args: string }>; text?: string | null };
function scripted(script: Step[]) {
  let i = 0;
  return async () => {
    const step = script[Math.min(i, script.length - 1)];
    i++;
    const calls = step.calls?.map((c, j) => ({ id: `c${i}_${j}`, type: 'function' as const, function: { name: c.name, arguments: c.args } }));
    return { message: { role: 'assistant' as const, content: step.text ?? null, ...(calls ? { tool_calls: calls } : {}) }, usage: { prompt_tokens: 1, completion_tokens: 1 } };
  };
}
const fakeProvider = { name: 'fake', baseUrl: 'http://fake', model: 'fake-m', apiKey: 'k' } as never;
const reader: Tool = { name: 'read_file', description: 'read', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] }, async execute() { return { output: 'contents' }; } };
const clock: Tool = { name: 'clock', description: 'time', parameters: { type: 'object', properties: {} }, async execute() { return { output: '12:00' }; } };

async function run(script: Step[], tools: Tool[] = [reader]) {
  let executed = 0;
  const reg = new Registry();
  for (const t of tools) reg.register({ ...t, async execute(...a) { executed++; return t.execute(...a); } });
  const results: Array<{ isError: boolean; output: string }> = [];
  const r = await runLoop({
    provider: fakeProvider,
    registry: reg,
    messages: [{ role: 'user', content: 'go' }],
    ctx: { cwd: '.', home: '.' },
    events: { onToolResult: (name: string, output: string, isError: boolean) => { results.push({ isError, output: `${name}: ${output}` }); } },
    chatImpl: scripted(script) as never,
  });
  return { executed, results, reason: r.reason };
}
const call = (args: string, name = 'read_file') => ({ calls: [{ name, args }], text: null });

test('truth:repro arguments that are valid JSON but not an object never reach the tool', async () => {
  for (const args of ['"str"', 'null', '[1,2]', '42']) {
    const { executed, results, reason } = await run([call(args), { text: 'done' }]);
    assert.equal(executed, 0, `${args}: the tool did not run`);
    assert.equal(reason, 'final', `${args}: the task goes on`);
    assert.equal(results.length, 1, args);
    assert.equal(results[0]!.isError, true, args);
    assert.match(results[0]!.output, /read_file/, `${args}: the result says which call it is about`);
  }
});

test('truth:general what could not run before still cannot: unparseable and empty', async () => {
  for (const args of ['{bad json', '']) {
    const { executed, results } = await run([call(args), { text: 'done' }]);
    assert.equal(executed, 0, args);
    assert.deepEqual([results.length, results[0]!.isError], [1, true], args);
  }
});

test('truth:general an object is an object: nested values, an empty object, a falsy value', async () => {
  const { executed, results } = await run([call('{"path": "a.ts", "n": 0, "flag": false, "list": [1, {"x": null}]}'), call('{}', 'clock'), { text: 'done' }], [reader, clock]);
  assert.deepEqual([executed, results.map((x) => x.isError)], [2, [false, false]]);
});

test('truth:general before a replay, such arguments are made harmless; proper ones are kept', () => {
  const call0 = { id: 'c', type: 'function' as const, function: { name: 'read_file', arguments: '{"path": "a.ts"}' } };
  assert.deepEqual(sanitizeToolCalls([call0]), [call0], 'a proper object is untouched');
  for (const args of ['"str"', 'null', '[1,2]', '42', '{bad json', '']) {
    const out = sanitizeToolCalls([{ ...call0, function: { name: 'read_file', arguments: args } }])[0]!;
    assert.equal(out.function.arguments, '{}', args);
    assert.deepEqual([out.id, out.type, out.function.name], ['c', 'function', 'read_file'], 'the rest of the call is kept');
  }
  // a list with nothing in it is nothing to do
  assert.deepEqual(sanitizeToolCalls([]), []);
  // an empty object is proper
  assert.deepEqual(sanitizeToolCalls([{ ...call0, function: { name: 'read_file', arguments: '{}' } }]), [{ ...call0, function: { name: 'read_file', arguments: '{}' } }]);
});
