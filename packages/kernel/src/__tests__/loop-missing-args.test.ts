import test from 'node:test';
import assert from 'node:assert/strict';
import { missingArguments, missingArgumentsNote, runLoop } from '../loop.ts';
import { Registry } from '../registry.ts';
import type { Tool } from '../types.ts';

/** A call that leaves out a required argument (2026-12-13, stage 2.3 of the
 *  self-evolution plan). In 243 real sessions, 77 of the 79 "edit path
 *  missing" failures were an `edit_file` call with no `path`: the tool opened
 *  a file called "undefined" - and one of those calls had an approval card
 *  shown first. The schema's `required` is read before the gate, before an
 *  approval and before the tool. */

function scripted(script: Array<{ calls?: Array<{ name: string; args: string }>; text?: string | null }>) {
  let i = 0;
  return async () => {
    const step = script[Math.min(i, script.length - 1)];
    i++;
    const calls = step.calls?.map((c, j) => ({ id: 'call_' + i + '_' + j, type: 'function' as const, function: { name: c.name, arguments: c.args } }));
    return {
      message: { role: 'assistant' as const, content: step.text ?? null, ...(calls ? { tool_calls: calls } : {}) },
      usage: { prompt_tokens: 1, completion_tokens: 1 },
    };
  };
}
const fakeProvider = { name: 'fake', baseUrl: 'http://fake', model: 'fake-m', apiKey: 'k' } as never;

const counters = () => ({ executed: 0, asked: 0, gated: 0 });
function editTool(c: { executed: number; asked: number; gated: number }): Tool {
  return {
    name: 'edit_file', description: 'surgical edit',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string' }, old_string: { type: 'string' }, new_string: { type: 'string' } },
      required: ['path', 'old_string', 'new_string'],
    },
    needsApproval: () => true,
    async execute() { c.executed++; return { output: 'edited' }; },
  };
}
const gates = (c: { asked: number; gated: number }) => ({
  approval: { ask: async () => { c.asked++; return true; } },
  toolGate: { check: async () => { c.gated++; return { allowed: true as const }; } },
});

const noPath = JSON.stringify({ old_string: 'a', new_string: 'b' });
const complete = JSON.stringify({ path: 'f.ts', old_string: 'a', new_string: 'b' });

test('missingArguments: what the schema requires and the call leaves out - absent, null or blank', () => {
  const tool = editTool(counters());
  assert.deepEqual(missingArguments(tool, { old_string: 'a', new_string: 'b' }), ['path']);
  assert.deepEqual(missingArguments(tool, { path: null, old_string: 'a', new_string: 'b' } as never), ['path']);
  assert.deepEqual(missingArguments(tool, { path: '  ', old_string: 'a', new_string: '' }), ['path', 'new_string']);
  assert.deepEqual(missingArguments(tool, { path: 'f.ts', old_string: 'a', new_string: 'b' }), []);
  assert.deepEqual(missingArguments(tool, { path: 'f.ts', old_string: 'a', new_string: 0 }), [], 'a falsy value that is not blank is present');
  const requiresNothing: Tool = { name: 'clock', description: 'time', parameters: { type: 'object', properties: {} }, async execute() { return { output: '12:00' }; } };
  assert.deepEqual(missingArguments(requiresNothing, {}), [], 'a tool that requires nothing refuses nothing');
  assert.deepEqual(missingArguments({}, {}), [], 'a tool with no parameters at all');
});

test('missingArgumentsNote: names what is missing and what is required', () => {
  const note = missingArgumentsNote('edit_file', editTool(counters()), ['path']);
  assert.equal(note, 'edit_file was not run: the call is missing the argument `path` (required: `path`, `old_string`, `new_string`). Repeat the call with it.');
  assert.match(missingArgumentsNote('edit_file', editTool(counters()), ['path', 'old_string']), /the arguments `path`, `old_string` .* Repeat the call with them\.$/);
});

test('a call without a required argument is refused before the gate, before any approval and before the tool', async () => {
  const c = counters();
  const seen: Array<{ isError: boolean; notRun?: string }> = [];
  const reg = new Registry();
  reg.register(editTool(c));
  const r = await runLoop({
    provider: fakeProvider, registry: reg,
    messages: [{ role: 'user', content: 'change a' }],
    ctx: { cwd: '.', home: '.' },
    ...gates(c),
    events: { onToolResult: (_name: string, _output: string, isError: boolean, notRun?: string) => { seen.push({ isError, ...(notRun ? { notRun } : {}) }); } },
    chatImpl: scripted([
      { calls: [{ name: 'edit_file', args: noPath }], text: null },
      { text: 'done another way' },
    ]) as never,
  });
  assert.equal(r.reason, 'final', 'the task survives');
  assert.equal(c.executed, 0, 'the tool never ran: there was no file to edit');
  assert.equal(c.asked, 0, 'nobody was asked to approve a call that could not run');
  assert.equal(c.gated, 0, 'the action gate was not consulted');
  const result = r.messages.filter((m) => m.role === 'tool');
  assert.equal(result.length, 1);
  assert.equal(String(result[0].content), 'edit_file was not run: the call is missing the argument `path` (required: `path`, `old_string`, `new_string`). Repeat the call with it.');
  // marked as an error, and as nobody's refusal: the transcript then shows the call that named no file
  assert.deepEqual(seen, [{ isError: true }], 'one result, an error, for no gate, approval or timeout reason');
});

test('a blank required argument is missing too', async () => {
  const c = counters();
  const reg = new Registry();
  reg.register(editTool(c));
  const r = await runLoop({
    provider: fakeProvider, registry: reg,
    messages: [{ role: 'user', content: 'change a' }],
    ctx: { cwd: '.', home: '.' },
    ...gates(c),
    chatImpl: scripted([{ calls: [{ name: 'edit_file', args: JSON.stringify({ path: '', old_string: 'a', new_string: 'b' }) }], text: null }, { text: 'done' }]) as never,
  });
  assert.equal(c.executed + c.asked + c.gated, 0);
  assert.match(String(r.messages.filter((m) => m.role === 'tool')[0].content), /missing the argument `path`/);
});

test('a complete call is approved and runs as before (the control)', async () => {
  const c = counters();
  const reg = new Registry();
  reg.register(editTool(c));
  const r = await runLoop({
    provider: fakeProvider, registry: reg,
    messages: [{ role: 'user', content: 'change a' }],
    ctx: { cwd: '.', home: '.' },
    ...gates(c),
    chatImpl: scripted([{ calls: [{ name: 'edit_file', args: complete }], text: null }, { text: 'done' }]) as never,
  });
  assert.equal(c.gated, 1);
  assert.equal(c.asked, 1);
  assert.equal(c.executed, 1);
  assert.equal(String(r.messages.filter((m) => m.role === 'tool')[0].content), 'edited');
});

test('a tool whose schema requires nothing is not touched', async () => {
  const c = counters();
  const reg = new Registry();
  reg.register({
    name: 'clock', description: 'time',
    parameters: { type: 'object', properties: {} },
    async execute() { c.executed++; return { output: '12:00' }; },
  } as Tool);
  const r = await runLoop({
    provider: fakeProvider, registry: reg,
    messages: [{ role: 'user', content: 'time?' }],
    ctx: { cwd: '.', home: '.' },
    chatImpl: scripted([{ calls: [{ name: 'clock', args: '{}' }], text: null }, { text: 'noon' }]) as never,
  });
  assert.equal(c.executed, 1);
  assert.equal(String(r.messages.filter((m) => m.role === 'tool')[0].content), '12:00');
});
