import test from 'node:test';
import assert from 'node:assert/strict';
import { runLoop } from '../loop.ts';
import { transcriptChars } from '../context.ts';
import type { ChatMessage } from '../types.ts';

// real glm-class window -> budget 163,840 chars (131072 * 2.5 * 0.5)
const glmWindow = { baseUrl: 'x', apiKey: 'k', model: 'glm-5.3' };

function fakeChat() {
  let turn = 0;
  return async (_cfg: unknown, msgs: ChatMessage[]) => {
    turn++;
    if (turn === 1) {
      return {
        message: {
          role: 'assistant' as const,
          content: null,
          tool_calls: [{ id: 'c1', type: 'function' as const, function: { name: 'noop', arguments: '{}' } }],
        },
        usage: { prompt_tokens: 10, completion_tokens: 10 },
      };
    }
    return { message: { role: 'assistant' as const, content: `turn-${turn}-done` }, usage: { prompt_tokens: 1, completion_tokens: 1 } };
  };
}

test('loop injects budget wrap-up message when context exceeds 80%', async () => {
  // preload transcript with enough content to exceed 80% of the glm budget
  // after the first noop call adds ~50k chars of tool output
  const noop = { name: 'noop', description: 'noop', parameters: { type: 'object' as const, properties: {} },
    async execute() { return { output: 'x'.repeat(50_000) }; },
  };
  const registry = { toOpenAITools: () => [], get: () => noop };
  // prefill with large content to simulate a long-running session
  const filler = 'a'.repeat(90_000);
  const messages: ChatMessage[] = [
    { role: 'system', content: filler },
    { role: 'user', content: 'do it' },
  ];
  const seen: ChatMessage[][] = [];
  const base = fakeChat();
  const result = await runLoop({
    provider: glmWindow,
    registry: registry as never,
    messages,
    ctx: { cwd: '.', home: '.' },
    chatImpl: async (cfg: unknown, msgs: ChatMessage[]) => { seen.push(msgs); return base(cfg, msgs); },
  });
  // after noop executes: 90k filler + 50k tool output > 80% of 163k budget
  const wrapup = seen.flat().find((m) => (m.content ?? '').includes('Context is running low'));
  assert.ok(wrapup, 'the model was shown the wrap-up note');
  assert.equal(wrapup!.role, 'system');
  // the note steers THIS run only. Handed back inside the conversation it would
  // be read by every later task in the thread as a standing order to wrap up.
  assert.ok(!result.messages.some((m) => (m.content ?? '').includes('Context is running low')), 'the note is not part of the conversation a follow-up continues from');
});

test('auto-continue: model calling tools past the soft limit keeps going until it gives a final answer', async () => {
  const noop = { name: 'noop', description: 'noop', parameters: { type: 'object' as const, properties: {} },
    async execute() { return { output: 'ok' }; },
  };
  const registry = { toOpenAITools: () => [], get: () => noop };
  let callCount = 0;
  const chat = async () => {
    callCount++;
    if (callCount <= 50) {
      return {
        message: { role: 'assistant' as const, content: null, tool_calls: [{ id: `c${callCount}`, type: 'function' as const, function: { name: 'noop', arguments: '{}' } }] },
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      };
    }
    return { message: { role: 'assistant' as const, content: 'all done after 50 productive turns' }, usage: { prompt_tokens: 10, completion_tokens: 5 } };
  };
  const seen: ChatMessage[][] = [];
  const result = await runLoop({
    provider: glmWindow, // soft limit 40
    registry: registry as never,
    messages: [{ role: 'user', content: 'long task' }],
    ctx: { cwd: '.', home: '.' },
    chatImpl: async (_cfg: unknown, msgs: ChatMessage[]) => { seen.push(msgs); return chat(); },
  });
  assert.equal(result.turns, 51, 'ran past the 40-turn soft limit to 51 (50 tool calls + 1 final)');
  assert.match(result.text, /all done/);
  const checkpoint = seen.flat().find((m) => (m.content ?? '').includes('turn checkpoint'));
  assert.ok(checkpoint, 'the model was shown the soft checkpoint');
  assert.ok(!result.messages.some((m) => (m.content ?? '').includes('turn checkpoint')), 'the checkpoint is not carried into the conversation');
  // the conversation a follow-up continues from ends with the answer
  const last = result.messages[result.messages.length - 1];
  assert.equal(last.role, 'assistant');
  assert.match(last.content ?? '', /all done after 50 productive turns/);
});

test('hard turn valve: safety cap stops even if the model keeps calling tools', async () => {
  const noop = { name: 'noop', description: 'noop', parameters: { type: 'object' as const, properties: {} },
    async execute() { return { output: 'loop' }; },
  };
  const registry = { toOpenAITools: () => [], get: () => noop };
  const runaway = async () => ({
    message: { role: 'assistant' as const, content: null, tool_calls: [{ id: 'c', type: 'function' as const, function: { name: 'noop', arguments: '{}' } }] },
    usage: { prompt_tokens: 10, completion_tokens: 5 },
  });
  const result = await runLoop({
    provider: glmWindow,
    registry: registry as never,
    messages: [{ role: 'user', content: 'infinite loop' }],
    ctx: { cwd: '.', home: '.' },
    chatImpl: runaway,
    maxTotalTurns: 10,
  });
  assert.equal(result.turns, 10, 'stopped at hard cap');
  assert.match(result.text, /Turn limit reached/);
});

test('maxTurns is the cap it always said it was: a caller that names it is stopped there, one that names nothing is not (until 2026-12-16 nobody read it)', async () => {
  const ok = { name: 'ok', description: 'ok', parameters: { type: 'object' as const, properties: {} },
    async execute() { return { output: 'ok' }; },
  };
  const broken = { name: 'broken', description: 'always fails', parameters: { type: 'object' as const, properties: {} },
    async execute() { return { output: 'error: something broke', isError: true }; },
  };
  const call = (id: string, name: string) => ({ message: { role: 'assistant' as const, content: null, tool_calls: [{ id, type: 'function' as const, function: { name, arguments: '{}' } }] }, usage: { prompt_tokens: 10, completion_tokens: 5 } });
  let calls = 0;
  // a model that never stops calling tools: only a cap or idle detection ends it
  const runaway = async () => call(`c${++calls}`, 'broken');
  const run = (extra: Record<string, unknown>) => runLoop({ provider: glmWindow, registry: { toOpenAITools: () => [], get: () => broken } as never, messages: [{ role: 'user', content: 'go' }], ctx: { cwd: '.', home: '.' }, chatImpl: runaway, maxIdleTurns: 6, ...extra });
  calls = 0;
  const capped = await run({ maxTurns: 3 });
  assert.deepEqual([capped.reason, capped.turns, calls], ['turn-valve', 3, 3], 'three turns, then the valve: the fourth model call is never made');
  assert.match(capped.text, /Turn limit reached \(3 turns\)/);
  calls = 0;
  const both = await run({ maxTurns: 5, maxTotalTurns: 2 });
  assert.deepEqual([both.reason, both.turns, calls], ['turn-valve', 2, 2], 'the cap under its two names: the smaller is the cap');
  calls = 0;
  assert.deepEqual([(await run({ maxTurns: 2.9 })).turns, calls], [2, 2], 'a fraction is a whole number of turns, rounded down');
  for (const notACap of [0, -3, NaN, Infinity, undefined]) {
    calls = 0;
    const free = await run({ maxTurns: notACap });
    assert.deepEqual([free.reason, free.turns, calls], ['idle', 6, 6], `maxTurns ${String(notACap)} is no cap: the run goes on until idle detection stops it`);
  }
  // the turn checkpoint, met while a cap is in force, no longer tells the model there is no turn limit
  calls = 0;
  const seen: string[] = [];
  const toTheCap = await runLoop({ provider: glmWindow, registry: { toOpenAITools: () => [], get: () => ok } as never, messages: [{ role: 'user', content: 'go' }], ctx: { cwd: '.', home: '.' }, chatImpl: async (_cfg: unknown, msgs: ChatMessage[]) => { seen.push(msgs.map((m) => String(m.content ?? '')).join('\n')); return call(`c${++calls}`, 'ok'); }, maxTurns: 41 });
  assert.deepEqual([toTheCap.reason, toTheCap.turns], ['turn-valve', 41]);
  const note = seen.find((t) => t.includes('turn checkpoint'));
  assert.ok(note && note.includes('You have been working for 40 turns of the 41 this run may take') && !note.includes('there is no turn limit'), 'said at the checkpoint (40 for this window): ' + String(note));
});

test('idle detection: 15 consecutive all-fail turns stops the loop (stuck agent)', async () => {
  // A tool that ALWAYS fails → idle detector should stop after 15 turns
  const brokenTool = { name: 'broken', description: 'always fails', parameters: { type: 'object' as const, properties: {} },
    async execute() { return { output: 'error: something broke', isError: true }; },
  };
  const registry = { toOpenAITools: () => [], get: () => brokenTool };
  const stuckModel = async () => ({
    message: { role: 'assistant' as const, content: null, tool_calls: [{ id: 'c', type: 'function' as const, function: { name: 'broken', arguments: '{}' } }] },
    usage: { prompt_tokens: 5, completion_tokens: 5 },
  });
  const result = await runLoop({
    provider: glmWindow,
    registry: registry as never,
    messages: [{ role: 'user', content: 'do something' }],
    ctx: { cwd: '.', home: '.' },
    chatImpl: stuckModel,
  });
  assert.equal(result.turns, 15, 'stopped after 15 idle turns');
  assert.match(result.text, /stuck/);
});
