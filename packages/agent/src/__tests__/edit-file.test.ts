import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Registry, runLoop } from '@hmharness/kernel';
import { editFileTool, readFileTool, writeFileTool } from '../tools.ts';

const ctx = { cwd: '.', home: '/tmp/x' };

test('edit_file approval gate: workspace-write tiers (audit fix)', async () => {
  const gate = editFileTool.needsApproval!;
  const ws = await mkdtemp(join(tmpdir(), 'hmh-ws-'));
  const home = await mkdtemp(join(tmpdir(), 'hmh-home-'));
  const inCtx = { cwd: ws, home };
  try {
    // inside the workspace: silent (Codex workspace-write tier)
    assert.equal(gate({ path: join(ws, 'src/app.ts') }, inCtx), false, 'cwd file: no card');
    assert.equal(gate({ path: 'src/app.ts' }, inCtx), false, 'relative-to-cwd file: no card');
    // HMH_HOME is the agent's own state (config.json can rewrite approval
    // policy): ALWAYS a card, even though it may also be inside cwd
    assert.equal(gate({ path: join(home, 'config.json') }, inCtx), true, 'HMH_HOME config: card');
    // outside both: a card
    assert.equal(gate({ path: 'C:/Windows/system32/hosts' }, inCtx), true, 'outside: card');
    // no context to bound the blast radius: a card (fail closed)
    assert.equal(gate({ path: 'x.ts' }, undefined), true, 'no ctx: card');
  } finally {
    await rm(ws, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  }
});

test('edit_file: unique match succeeds, file content updated', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hmh-edit-'));
  try {
    const p = join(dir, 'code.ts');
    await writeFile(p, 'const x = 1;\nconst y = 2;\n', 'utf8');
    const r = await editFileTool.execute({ path: p, old_string: 'const x = 1;', new_string: 'const x = 42;' }, ctx);
    assert.equal(r.isError, undefined, 'no error');
    assert.match(r.output, /edited/);
    const out = await readFile(p, 'utf8');
    assert.ok(out.includes('const x = 42;'));
    assert.ok(out.includes('const y = 2;'), 'other lines preserved');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('edit_file: non-unique match is refused with both offsets', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hmh-edit-'));
  try {
    const p = join(dir, 'dup.ts');
    await writeFile(p, 'foo()\nfoo()\n', 'utf8');
    const r = await editFileTool.execute({ path: p, old_string: 'foo()', new_string: 'bar()' }, ctx);
    assert.equal(r.isError, true);
    assert.match(r.output, /not unique/);
    assert.match(r.output, /offset/);
    // file unchanged
    assert.equal(await readFile(p, 'utf8'), 'foo()\nfoo()\n');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('edit_file: old_string not found', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hmh-edit-'));
  try {
    const p = join(dir, 'no.ts');
    await writeFile(p, 'hello world\n', 'utf8');
    const r = await editFileTool.execute({ path: p, old_string: 'DOES_NOT_EXIST', new_string: 'x' }, ctx);
    assert.equal(r.isError, true);
    assert.match(r.output, /not found/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('edit_file: identical old and new is refused', async () => {
  const r = await editFileTool.execute({ path: 'x', old_string: 'a', new_string: 'a' }, { cwd: '.', home: '/tmp' });
  assert.equal(r.isError, true);
  assert.match(r.output, /identical/);
});

test('edit_file: empty old_string is refused', async () => {
  const r = await editFileTool.execute({ path: 'x', old_string: '', new_string: 'b' }, { cwd: '.', home: '/tmp' });
  assert.equal(r.isError, true);
  assert.match(r.output, /empty/);
});

// A turn's tool calls run at the same time (kernel/loop.ts). Two of them that
// read a file, change it and write it back whole would each write their own
// change over the other's, both saying they succeeded - seen with a real model
// on 2026-12-16, and learned as a skill three months before that
// (website/evidence/raw/log.jsonl, 2026-09-10T04:28:08Z). The file tools of one
// file wait for each other, in the order they came.

const SIX = ['a', 'b', 'c', 'd', 'e', 'f'];
const lines = (value: number): string => SIX.map((x) => `const ${x} = ${value};`).join('\n') + '\n';

test('six edits of one file asked for at once all land', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hmh-edit-'));
  try {
    const p = join(dir, 'six.ts');
    await writeFile(p, lines(1), 'utf8');
    const results = await Promise.all(SIX.map((x) => editFileTool.execute({ path: p, old_string: `const ${x} = 1;`, new_string: `const ${x} = 2;` }, { cwd: dir, home: dir })));
    assert.deepEqual(results.map((r) => r.isError === true), SIX.map(() => false), results.map((r) => r.output).join('\n'));
    assert.equal(await readFile(p, 'utf8'), lines(2));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('a write and an edit of one file asked at once: the edit finds what the write put there', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hmh-edit-'));
  try {
    const p = join(dir, 'fresh.ts');
    const ctx = { cwd: dir, home: dir };
    const [written, edited] = await Promise.all([
      writeFileTool.execute({ path: p, content: 'const x = 1;\n' }, ctx),
      editFileTool.execute({ path: p, old_string: 'const x = 1;', new_string: 'const x = 2;' }, ctx),
    ]);
    assert.ok(!written.isError && !edited.isError, `${written.output}\n${edited.output}`);
    assert.equal(await readFile(p, 'utf8'), 'const x = 2;\n');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('two writes of one file asked at once: the file is the second one, whole', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hmh-edit-'));
  try {
    const p = join(dir, 'twice.ts');
    const ctx = { cwd: dir, home: dir };
    const short = 'short\n';
    const long = 'a much longer text\n'.repeat(40);
    const results = await Promise.all([writeFileTool.execute({ path: p, content: long }, ctx), writeFileTool.execute({ path: p, content: short }, ctx)]);
    assert.ok(results.every((r) => !r.isError), results.map((r) => r.output).join('\n'));
    // not the short one followed by the tail of the long one
    assert.equal(await readFile(p, 'utf8'), short);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('a read asked in the same turn as a write of that file sees what the write put there', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hmh-edit-'));
  try {
    const p = join(dir, 'seen.ts');
    const ctx = { cwd: dir, home: dir };
    await writeFile(p, 'before\n', 'utf8');
    const [, read] = await Promise.all([writeFileTool.execute({ path: p, content: 'after\n' }, ctx), readFileTool.execute({ path: p }, ctx)]);
    assert.equal(read.output, 'after\n');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('an edit that is refused holds nothing up: the one after it lands all the same', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hmh-edit-'));
  try {
    const p = join(dir, 'after-refusal.ts');
    const ctx = { cwd: dir, home: dir };
    await writeFile(p, lines(1), 'utf8');
    const [refused, landed] = await Promise.all([
      editFileTool.execute({ path: p, old_string: 'const zzz = 1;', new_string: 'x' }, ctx),
      editFileTool.execute({ path: p, old_string: 'const a = 1;', new_string: 'const a = 2;' }, ctx),
    ]);
    assert.equal(refused.isError, true, 'the first was refused: nothing to find');
    assert.ok(!landed.isError, landed.output);
    assert.equal(await readFile(p, 'utf8'), lines(1).replace('const a = 1;', 'const a = 2;'));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('a read of a file that is not there holds nothing up: the write of that file asked with it lands', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hmh-edit-'));
  try {
    const p = join(dir, 'not-yet.ts');
    const ctx = { cwd: dir, home: dir };
    const [read, written] = await Promise.all([readFileTool.execute({ path: p }, ctx), writeFileTool.execute({ path: p, content: 'now here\n' }, ctx)]);
    assert.equal(read.isError, true, 'nothing to read yet');
    assert.ok(!written.isError, written.output);
    assert.equal(await readFile(p, 'utf8'), 'now here\n');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('one file spelled two ways is one file: edits asked with either spelling wait for each other', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hmh-edit-'));
  try {
    const p = join(dir, 'spelled.ts');
    const ctx = { cwd: dir, home: dir };
    await writeFile(p, lines(1), 'utf8');
    const other = p.replace(/\\/g, '/');
    assert.notEqual(other, p, 'the other spelling is written differently');
    const results = await Promise.all([
      editFileTool.execute({ path: p, old_string: 'const a = 1;', new_string: 'const a = 2;' }, ctx),
      editFileTool.execute({ path: other, old_string: 'const f = 1;', new_string: 'const f = 2;' }, ctx),
    ]);
    assert.ok(results.every((r) => !r.isError), results.map((r) => r.output).join('\n'));
    assert.equal(await readFile(p, 'utf8'), lines(1).replace('const a = 1;', 'const a = 2;').replace('const f = 1;', 'const f = 2;'));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('on Windows the case of a name does not make another file of it', { skip: process.platform !== 'win32' }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hmh-edit-'));
  try {
    const p = join(dir, 'Cased.ts');
    const ctx = { cwd: dir, home: dir };
    await writeFile(p, lines(1), 'utf8');
    const results = await Promise.all([
      editFileTool.execute({ path: p, old_string: 'const a = 1;', new_string: 'const a = 2;' }, ctx),
      editFileTool.execute({ path: p.toUpperCase(), old_string: 'const f = 1;', new_string: 'const f = 2;' }, ctx),
    ]);
    assert.ok(results.every((r) => !r.isError), results.map((r) => r.output).join('\n'));
    assert.equal(await readFile(p, 'utf8'), lines(1).replace('const a = 1;', 'const a = 2;').replace('const f = 1;', 'const f = 2;'));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

/** A model that asks for every edit at once in its first turn, and is done after that. */
function editAllAtOnce(p: string) {
  let turn = 0;
  return {
    baseUrl: 'x', apiKey: 'k', model: 'fake',
    async chat(_cfg: unknown, _msgs: unknown, _tools?: unknown) {
      turn++;
      const tool_calls = SIX.map((x, i) => ({ id: `c${i}`, type: 'function' as const, function: { name: 'edit_file', arguments: JSON.stringify({ path: p, old_string: `const ${x} = 1;`, new_string: `const ${x} = 2;` }) } }));
      return turn === 1
        ? { message: { role: 'assistant' as const, content: null, tool_calls }, usage: { prompt_tokens: 1, completion_tokens: 1 } }
        : { message: { role: 'assistant' as const, content: 'done' }, usage: { prompt_tokens: 1, completion_tokens: 1 } };
    },
  };
}

test('through the loop, as a session runs it: a turn that asks for six edits of one file at once gets all six', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hmh-edit-'));
  const home = await mkdtemp(join(tmpdir(), 'hmh-home-'));
  try {
    const p = join(dir, 'todo.ts');
    await writeFile(p, lines(1), 'utf8');
    const reg = new Registry();
    reg.register(editFileTool);
    const model = editAllAtOnce(p);
    const results: string[] = [];
    const r = await runLoop({
      provider: model as never, registry: reg, messages: [{ role: 'user', content: 'go' }], ctx: { cwd: dir, home },
      chatImpl: model.chat as never, events: { onToolResult: (_n: string, o: string, e?: boolean) => results.push(e ? `error: ${o}` : o) },
    } as never);
    assert.equal(r.toolUses, 6);
    assert.ok(results.every((x) => !x.startsWith('error')), results.join('\n'));
    assert.equal(await readFile(p, 'utf8'), lines(2));
  } finally {
    await rm(dir, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  }
});
