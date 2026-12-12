// Known-answer checks for the transcript detectors in traj-features.mjs.
// Exported so that the mutation run can point it at deliberately broken
// copies of that module: every mutant must fail at least one check.
import { kindOf } from './traj-features.mjs';

export function runChecks(analyse, kind = kindOf) {
  const t = (s) => new Date(Date.UTC(2026, 0, 1, 0, 0, s)).toISOString();
  const call = (name, args) => ({ id: 'x', type: 'function', function: { name, arguments: JSON.stringify(args) } });
  const A = [
    { t: 'session/start', time: t(0), model: 'synthetic' },
    { t: 'user', time: t(1), text: 'fix the tests' },
    { t: 'assistant', time: t(2), tool_calls: [call('run_command', { command: 'npm test' }), call('run_command', { command: 'npm test' }), call('run_command', { command: 'npm test' }), call('read_file', { path: 'src/a.ts' }), call('read_file', { path: 'src/a.ts' }), call('read_file', { path: 'src/a.ts' }), call('read_file', { path: 'src/a.ts' }), call('write_file', { path: 'src/b.ts', content: 'x' })] },
    { t: 'tool', time: t(30), name: 'run_command', output: 'Error: 1 test failed at C:\\work\\src\\a.ts:12', isError: true },
    { t: 'tool', time: t(31), name: 'run_command', output: '[you already ran run_command with these exact arguments at turn 3; re-running identical calls wastes time — here is what it returned]\nok' },
    { t: 'tool', time: t(200), name: 'run_command', output: 'z'.repeat(30) + '...[truncated]' },
    { t: 'tool', time: t(201), name: 'read_file', output: '[action gate] not now', isError: true },
    { t: 'tool', time: t(202), name: 'read_file', output: 'content �' },
    { t: 'tool', time: t(203), name: 'read_file', output: 'content' },
    { t: 'tool', time: t(204), name: 'read_file', output: 'content' },
    { t: 'tool', time: t(205), name: 'write_file', output: 'written' },
    { t: 'final', time: t(210), text: '已修完并验证通过', turns: 2, toolUses: 8 },
  ];
  const B = [
    { t: 'session/start', time: t(0), model: 'synthetic' },
    { t: 'user', time: t(1), text: 'go' },
    { t: 'user', time: t(1), text: '[intent only] note' },
    { t: 'approval', time: t(2), tool: 'run_command', granted: false },
    { t: 'assistant', time: t(2), tool_calls: [call('write_file', { path: 'c.ts', content: 'y' }), call('run_command', { command: 'rm -rf x' })] },
    { t: 'tool', time: t(3), name: 'write_file', output: 'written' },
    { t: 'tool', time: t(3), name: 'run_command', output: 'User declined this action. Ask how to proceed or find a non-destructive alternative.', isError: true },
    { t: 'assistant', time: t(4), tool_calls: [call('run_command', { command: 'npm test' })] },
    { t: 'tool', time: t(9), name: 'run_command', output: 'all tests passed' },
    { t: 'final', time: t(10), text: 'Agent appears stuck: 15 consecutive turns with no successful tool calls. The session is preserved.' },
  ];
  // a check that ran BEFORE the last edit must not count as verification of it
  const C = [
    { t: 'session/start', time: t(0), model: 'synthetic' },
    { t: 'user', time: t(1), text: 'c' },
    { t: 'assistant', time: t(2), tool_calls: [call('run_command', { command: 'npm test' })] },
    { t: 'tool', time: t(3), name: 'run_command', output: 'all tests passed' },
    { t: 'assistant', time: t(4), tool_calls: [call('write_file', { path: 'd.ts', content: 'z' })] },
    { t: 'tool', time: t(5), name: 'write_file', output: 'written' },
    { t: 'final', time: t(6), text: 'done' },
  ];
  const a = analyse(A), b = analyse(B), c = analyse(C);
  // a real verification tool AFTER the edit is the positive case
  const D = [
    { t: 'session/start', time: t(0), model: 'synthetic' },
    { t: 'user', time: t(1), text: 'd' },
    { t: 'assistant', time: t(2), tool_calls: [call('run_tests', {})] },
    { t: 'tool', time: t(3), name: 'run_tests', output: 'ok' },
    { t: 'assistant', time: t(4), tool_calls: [call('edit_file', { path: 'e.ts', old: 'a', new: 'b' })] },
    { t: 'tool', time: t(5), name: 'edit_file', output: 'edited' },
    { t: 'assistant', time: t(6), tool_calls: [call('run_tests', {})] },
    { t: 'tool', time: t(7), name: 'run_tests', output: '3 passed' },
    { t: 'final', time: t(8), text: 'done' },
  ];
  // a check between two edits verifies the first edit, not the second
  const E = [
    { t: 'session/start', time: t(0), model: 'synthetic' },
    { t: 'user', time: t(1), text: 'e' },
    { t: 'assistant', time: t(2), tool_calls: [call('write_file', { path: 'f.ts', content: '1' })] },
    { t: 'tool', time: t(3), name: 'write_file', output: 'written' },
    { t: 'assistant', time: t(4), tool_calls: [call('run_command', { command: 'npm test' })] },
    { t: 'tool', time: t(5), name: 'run_command', output: 'all tests passed' },
    { t: 'assistant', time: t(6), tool_calls: [call('write_file', { path: 'g.ts', content: '2' })] },
    { t: 'tool', time: t(7), name: 'write_file', output: 'written' },
    { t: 'final', time: t(8), text: 'done, all tests passed' },
  ];
  const d = analyse(D), e = analyse(E);
  const want = [
    ['A calls', a.calls, 8], ['A repeats', a.repeats, 5], ['A maxRepeat', a.maxRepeat, 4], ['A dedup hit', a.dedup, 1], ['A gate refusal', a.gate, 1], ['A truncated', a.truncated, 1], ['A garbled output', a.mojibake, 1],
    ['A errors run_command', a.errByTool.run_command, 1], ['A errors read_file', a.errByTool.read_file, 1], ['A edits', a.edits, 1], ['A maxReread', a.maxReread, 4], ['A end', a.end, 'done'],
    ['A final claims verification', a.finalClaims, true], ['A command after last edit', a.cmdAfterLastEdit, false], ['A test-like after last edit', a.testLikeAfterLastEdit, false],
    ['A error template hides the path', /^run_command: Error: N test failed at <path>$/.test(a.errors[0]), true],
    ['A slow batch kept', a.slow.length, 1], ['A user messages', a.users, 1], ['A first user', a.firstUser, 'fix the tests'],
    ['B end', b.end, 'idle'], ['B test-like after last edit', b.testLikeAfterLastEdit, true], ['B command after last edit', b.cmdAfterLastEdit, true], ['B verify-tool after last edit', b.verifyAfterLastEdit, false],
    ['B approvals', b.approvals, 1], ['B approval declined', b.approvalsDeclined, 1], ['B declined tool result', b.declined, 1], ['B final not counted as a claim', b.finalClaims, false],
    ['B weak-model note', b.guardNotes, 1], ['B no slow batch', b.slow.length, 0], ['B calls', b.calls, 3], ['B user messages', b.users, 2],
    ['C edits', c.edits, 1], ['C command after last edit', c.cmdAfterLastEdit, false], ['C test-like after last edit', c.testLikeAfterLastEdit, false],
    ['D verify tool after last edit', d.verifyAfterLastEdit, true], ['D test-like after last edit', d.testLikeAfterLastEdit, true], ['D edits', d.edits, 1],
    ['E edits', e.edits, 2], ['E verify tool after last edit', e.verifyAfterLastEdit, false], ['E test-like after last edit', e.testLikeAfterLastEdit, false], ['E command after last edit', e.cmdAfterLastEdit, false], ['E final claims verification', e.finalClaims, true],
    ['kind brief', kind('【新会话 · x】 y'), 'brief'], ['kind other', kind('hello'), 'other'],
  ];
  return want.filter(([, got, exp]) => got !== exp).map(([n, got, exp]) => `${n}: got ${JSON.stringify(got)} want ${JSON.stringify(exp)}`);
}
