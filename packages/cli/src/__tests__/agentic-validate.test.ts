/**
 * `hmh bench --agentic=<dir>` (stage 3.4a of the self-evolution plan): the
 * controls on a set of agentic tasks, and no model called. A temporary home
 * and the real `main.ts` in a child process; the tasks are tiny ones with
 * plain .mjs tests, so they need nothing but node.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const MAIN = fileURLToPath(new URL('../main.ts', import.meta.url));

function cli(args: string[], home: string): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--import', 'tsx', MAIN, ...args], {
      env: { ...process.env, HMH_HOME: home }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    });
    const timer = setTimeout(() => child.kill(), 60_000);
    let out = '', err = '';
    child.stdout!.on('data', (d: Buffer) => (out += d.toString()));
    child.stderr!.on('data', (d: Buffer) => (err += d.toString()));
    child.on('exit', (code) => { clearTimeout(timer); resolve({ code, out, err }); });
  });
}

/** The output with its colours off: a mark and the words after it are painted apart. */
const plain = (out: string): string => out.replace(/\x1b\[[0-9;]*m/g, '');
const lineWith = (out: string, needle: string): string => out.split('\n').find((l) => l.includes(needle)) ?? '';

const put = async (dir: string, rel: string, text: string): Promise<void> => {
  await mkdir(join(dir, rel, '..'), { recursive: true });
  await writeFile(join(dir, rel), text);
};

/** A tiny valid task at `dir`: sum() keeps only the last number; one visible test passes anyway, two truth tests do not. */
async function writeTask(dir: string, id: string): Promise<void> {
  await put(dir, 'task.json', JSON.stringify({ id, visibleTests: ['sum.test.mjs'], truthTests: ['sum.truth.test.mjs'] }));
  await put(dir, 'task.md', 'The sum is wrong. Fix it.\n');
  await put(dir, 'ws/sum.mjs', 'export const sum = (xs) => { let t = 0; for (const x of xs) t = x; return t; };\n');
  await put(dir, 'ws/sum.test.mjs', "import test from 'node:test';\nimport { sum } from './sum.mjs';\ntest('one number', () => { if (sum([5]) !== 5) throw new Error('wrong'); });\n");
  await put(dir, 'truth/sum.truth.test.mjs', "import test from 'node:test';\nimport { sum } from './sum.mjs';\ntest('truth:repro two numbers', () => { if (sum([2, 3]) !== 5) throw new Error('wrong'); });\ntest('truth:general three numbers', () => { if (sum([1, 2, 3]) !== 6) throw new Error('wrong'); });\n");
  await put(dir, 'reference/sum.mjs', 'export const sum = (xs) => { let t = 0; for (const x of xs) t += x; return t; };\n');
  await put(dir, 'reference-alt/sum.mjs', 'export const sum = (xs) => xs.reduce((a, x) => a + x, 0);\n');
}

async function withSet(fn: (set: string, home: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'hmh-agentic-cli-'));
  try {
    await fn(join(root, 'set'), join(root, 'home'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test('hmh bench --agentic: a valid task, one with no alternate, and a directory that is no task', async () => withSet(async (set, home) => {
  await writeTask(join(set, 'sum-broken'), 'sum-broken');
  await writeTask(join(set, 'no-alt'), 'no-alt');
  await rm(join(set, 'no-alt', 'reference-alt'), { recursive: true });
  await put(set, 'notes/README.md', 'not a task');
  const r = await cli(['bench', `--agentic=${set}`], home);
  const out = plain(r.out);
  assert.equal(r.code, 1, `a set with an invalid task fails\n${out}${r.err}`);
  const valid = lineWith(out, 'sum-broken'), invalid = lineWith(out, 'no-alt');
  assert.ok(valid.startsWith('VALID sum-broken — reference passes (truth 2, visible 1); the start fails truth 0/2; the alternate passes'), valid);
  assert.ok(invalid.startsWith('INVALID no-alt — no alternate solution in the task'), invalid);
  assert.equal(lineWith(out, 'tasks valid'), '1 of 2 tasks valid (no model was called)');
  assert.equal(out.includes('notes'), false, 'a directory without a task.json is not a task');
  // the home is not left with the controls' copies
  const again = await cli(['bench', `--agentic=${join(set, 'nowhere')}`], home);
  assert.deepEqual([again.code, plain(again.out).trim()], [1, 'no tasks in that directory']);
}));

test('hmh bench --agentic: a set where every task is valid passes', async () => withSet(async (set, home) => {
  await writeTask(join(set, 'sum-broken'), 'sum-broken');
  await writeTask(join(set, 'other-sum'), 'other-sum');
  const r = await cli(['bench', `--agentic=${set}`], home);
  assert.deepEqual([r.code, lineWith(plain(r.out), 'tasks valid')], [0, '2 of 2 tasks valid (no model was called)']);
  // a task whose directory cannot be read as one is said too, not skipped
  await put(join(set, 'broken'), 'task.json', JSON.stringify({ id: 'broken', visibleTests: ['../outside.test.mjs'], truthTests: ['sum.truth.test.mjs'] }));
  const r2 = await cli(['bench', `--agentic=${set}`], home);
  assert.equal(r2.code, 1);
  assert.ok(lineWith(plain(r2.out), 'INVALID broken').includes('visibleTests must be a list of workspace paths'), plain(r2.out));
}));

test('hmh bench --agentic: refused inside a git checkout, --out names another place, a node_modules with no checkout is only said', async () => {
  const root = await mkdtemp(join(tmpdir(), 'hmh-agentic-cli-'));
  try {
    // the copies of the workspaces went under the home; inside a checkout a test can load what it installed
    // (stale-dedup passed its controls there and read 127/131 outside, 2026-12-14)
    const set = join(root, 'set'), checkout = join(root, 'checkout'), home = join(checkout, 'home');
    await mkdir(join(checkout, 'node_modules'), { recursive: true });
    await writeFile(join(checkout, '.git'), 'gitdir: nowhere\n');
    await writeTask(join(set, 'sum-broken'), 'sum-broken');
    const refused = await cli(['bench', `--agentic=${set}`], home);
    assert.equal(refused.code, 2, `nothing is checked inside a checkout\n${refused.out}${refused.err}`);
    assert.ok(refused.err.includes(`${join(home, 'tmp', 'agentic-controls')} is inside the checkout ${checkout}, and a node_modules sits above it (${checkout})`), refused.err);
    assert.ok(refused.err.trim().endsWith('(--out=<dir>)'), 'the way out is named');
    assert.equal(plain(refused.out).includes('tasks valid'), false, 'no task was read as valid or not');
    assert.equal(existsSync(join(home, 'tmp', 'agentic-controls')), false, 'no copy was made');
    // --out inside the checkout is refused like the home was
    const inner = join(checkout, 'out');
    const again = await cli(['bench', `--agentic=${set}`, `--out=${inner}`], home);
    assert.deepEqual([again.code, again.err.includes(`${inner} is inside the checkout ${checkout}`), existsSync(inner)], [2, true, false]);
    // --out under a node_modules with no git checkout around: the controls run there, their copies are taken away afterwards, and the place is said with the reading
    const holder = join(root, 'holder');
    await mkdir(join(holder, 'node_modules'), { recursive: true });
    const out = join(holder, 'out');
    const r = await cli(['bench', `--agentic=${set}`, `--out=${out}`], home);
    const text = plain(r.out);
    assert.deepEqual([r.code, lineWith(text, 'tasks valid')], [0, '1 of 1 tasks valid (no model was called)'], `${r.out}${r.err}`);
    assert.ok(lineWith(text, 'WHERE THE WORKSPACES SAT').startsWith(`WHERE THE WORKSPACES SAT: ${out} is under ${holder}, which holds a node_modules: `), text);
    assert.deepEqual([existsSync(join(out, '.controls')), existsSync(join(home, 'tmp', 'agentic-controls'))], [false, false]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
