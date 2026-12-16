/**
 * `hmh bench --skeleton=context.management`: the reading of one part of the
 * harness on a scripted session, through the real `main.ts` in a child process
 * with a home of its own. No model is called and nothing of the home is read:
 * the home holds no provider and no key.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const MAIN = fileURLToPath(new URL('../main.ts', import.meta.url));

function cli(args: string[], home: string): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--import', 'tsx', MAIN, ...args], {
      env: { ...process.env, HMH_HOME: home }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    });
    // both sessions take about ten seconds on a development machine; a slower one gets four times that
    const timer = setTimeout(() => child.kill(), 120_000);
    let out = '', err = '';
    child.stdout!.on('data', (d: Buffer) => (out += d.toString()));
    child.stderr!.on('data', (d: Buffer) => (err += d.toString()));
    child.on('exit', (code) => { clearTimeout(timer); resolve({ code, out, err }); });
  });
}

const plain = (out: string): string => out.replace(/\x1b\[[0-9;]*m/g, '');

async function withHome(fn: (home: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'hmh-bench-skeleton-'));
  try {
    await fn(join(root, 'home'));
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
}

test('hmh bench --skeleton=context.management --json: the reading as JSON on the session named, valid, and the exit code 0', async () => withHome(async (home) => {
  const r = await cli(['bench', '--skeleton=context.management', '--session=tuning', '--json'], home);
  assert.equal(r.code, 0, r.out + r.err);
  const report = JSON.parse(r.out) as { valid: boolean; sessions: Array<{ name: string; heldOut: boolean; rows: Array<{ name: string; complete: boolean }> }> };
  assert.equal(report.valid, true);
  assert.deepEqual(report.sessions.map((s) => [s.name, s.heldOut, s.rows.map((row) => [row.name, row.complete])]), [['tuning', false, [['control', true], ['prune', true], ['default', true], ['v2', true]]]]);
}));

test('hmh bench --skeleton: both sessions in words, the held-out one marked as held out and naming every session a proposal may be tuned on, in the language of the run', async () => withHome(async (home) => {
  const r = await cli(['bench', '--skeleton', '--locale=en'], home);
  assert.equal(r.code, 0, r.out + r.err);
  const out = plain(r.out);
  assert.match(out, /^skeleton reading · context\.management - no real model was called/m);
  assert.match(out, /session tuning: 200 turns, 20 facts to keep, budget 60,000 chars - a proposal may be tuned on it/);
  assert.match(out, /session held-out: 320 turns, 30 facts to keep, budget 90,000 chars - HELD OUT: it only judges; tune on tuning and workshop/);
  for (const name of ['control', 'prune', 'default', 'v2']) assert.equal(out.split('\n').filter((l) => l.trimStart().startsWith(name)).length, 2, `a line for ${name} in each session`);
  assert.match(out, /the reading stands/);
}));

test('hmh bench --skeleton --session=<one held out> in the other language: only the session named is read, and its line names every session a proposal may be tuned on', async () => withHome(async (home) => {
  const r = await cli(['bench', '--skeleton', '--session=held-out', '--locale=zh'], home);
  assert.equal(r.code, 0, r.out + r.err);
  const out = plain(r.out);
  assert.equal(out.split('\n').filter((l) => l.trimStart().startsWith('control')).length, 1, 'the one session named is read');
  assert.match(out, /留出:只用来验收,调参只用 tuning 和 workshop/);
}));

test('hmh bench --skeleton=<a part that cannot be read>: said in words, the exit code 2, nothing is run', async () => withHome(async (home) => {
  const r = await cli(['bench', '--skeleton=context.assembly'], home);
  assert.equal(r.code, 2);
  assert.equal(r.out.trim(), '');
  assert.match(r.err, /没有叫 context\.assembly 的件;现在能读的是 context\.management/);
}));

test('hmh bench --skeleton --session=<a session that is not>: said in words, with every session there is, the exit code 2, nothing is run', async () => withHome(async (home) => {
  const r = await cli(['bench', '--skeleton', '--session=acceptance'], home);
  assert.equal(r.code, 2);
  assert.equal(r.out.trim(), '');
  assert.match(r.err, /no session named "acceptance" - the sessions are tuning, workshop and held-out/);
}));

test('hmh help: the reading names its three sessions', async () => withHome(async (home) => {
  const r = await cli(['help'], home);
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /hmh bench --skeleton=context\.management \[--session=tuning\|workshop\|held-out\]/);
}));
