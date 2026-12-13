/**
 * runLoop × an approval that nobody answered in time (2026-12-13, found in the
 * session audit).
 *
 * The web daemon waits five minutes for someone to approve and then used to
 * resolve the prompt as "declined" - so the model was told "User declined this
 * action". In 9 real sessions that made 51 such tool results and 213 minutes of
 * waiting, and the model wrote back that the user had refused its commands. A
 * timeout is not a refusal and has to reach the model as what it is.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { APPROVAL_TIMEOUT_NOTE, runLoop } from '../loop.ts';
import { Registry } from '../registry.ts';
import type { Tool } from '../types.ts';

const fakeProvider = { name: 'fake', baseUrl: 'http://fake', model: 'fake-m', apiKey: 'k' } as never;
const DECLINED = 'User declined this action. Ask how to proceed or find a non-destructive alternative.';

/** Turn 1 asks for the gated tool, turn 2 answers. */
function scriptedChat() {
  let turn = 0;
  return async () => {
    turn++;
    return turn === 1
      ? { message: { role: 'assistant' as const, content: null, tool_calls: [{ id: 'c1', type: 'function' as const, function: { name: 'gated', arguments: '{}' } }] }, usage: { prompt_tokens: 1, completion_tokens: 1 } }
      : { message: { role: 'assistant' as const, content: 'done' }, usage: { prompt_tokens: 1, completion_tokens: 1 } };
  };
}

async function run(decision: boolean | { granted: false; timedOut: true } | undefined) {
  const ran: number[] = [];
  const tool: Tool = {
    name: 'gated', description: 'needs approval', parameters: { type: 'object', properties: {} },
    needsApproval: () => true,
    async execute() { ran.push(1); return { output: 'ran' }; },
  };
  const reg = new Registry();
  reg.register(tool);
  const results: Array<{ output: string; isError: boolean; notRun?: string }> = [];
  const grants: boolean[] = [];
  const r = await runLoop({
    provider: fakeProvider,
    registry: reg,
    messages: [{ role: 'user', content: 'go' }],
    ctx: { cwd: '.', home: '.' },
    chatImpl: scriptedChat() as never,
    ...(decision === undefined ? {} : { approval: { ask: async () => decision } }),
    events: {
      onToolResult: (name: string, output: string, isError: boolean, notRun?: string) => { results.push({ output, isError, notRun }); },
      onApproval: (_name: string, _args: Record<string, unknown>, granted: boolean) => { grants.push(granted); },
    } as never,
  });
  const toolMessage = r.messages.find((m) => m.role === 'tool');
  return { ran, results, grants, toolText: String(toolMessage?.content ?? ''), reason: r.reason };
}

test('an approval that timed out is said to be that: the tool does not run and the model is not told the user declined', async () => {
  const r = await run({ granted: false, timedOut: true });
  assert.equal(r.ran.length, 0, 'the action was not run');
  assert.equal(r.toolText, APPROVAL_TIMEOUT_NOTE);
  assert.ok(!r.toolText.includes('User declined'), 'a timeout is not a refusal');
  assert.match(r.toolText, /within the time limit/);
  assert.deepEqual(r.results.map((x) => [x.isError, x.notRun]), [[true, 'timeout']], 'listeners can tell it apart from a refusal');
  assert.deepEqual(r.grants, [false]);
  assert.equal(r.reason, 'final', 'the run goes on: the model may choose read-only tools next');
});

test('control: a refusal is still reported as the user declining', async () => {
  const r = await run(false);
  assert.equal(r.ran.length, 0);
  assert.equal(r.toolText, DECLINED);
  assert.deepEqual(r.results.map((x) => [x.isError, x.notRun]), [[true, 'declined']]);
});

test('an approval given runs the tool', async () => {
  const r = await run(true);
  assert.equal(r.ran.length, 1);
  assert.equal(r.toolText, 'ran');
  assert.deepEqual(r.results.map((x) => [x.isError, x.notRun]), [[false, undefined]]);
});

test('with no approval gate at all the call is still denied (the safe default is unchanged)', async () => {
  const r = await run(undefined);
  assert.equal(r.ran.length, 0);
  assert.equal(r.toolText, DECLINED);
});
