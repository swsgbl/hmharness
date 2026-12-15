'use strict';
// Every test in the suite has a time limit of its own, and the run ends when
// the last test is done (2026-12-16): a test that does not end fails in five
// minutes instead of holding the run, and a handle a test leaves behind does
// not keep the process alive. On 2026-12-13 a failing test left a server
// running: the CI job sat for 17 minutes without a line, and its own limit is
// 45. A test that needs longer says so with `{ timeout }`, as some already do.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const REPO = path.join(__dirname, '..', '..');
const pkg = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8'));
const LIMIT_MS = 300_000;

test('every test command gives each test a time limit and ends the run when the tests are done; no limit is shorter than two minutes', () => {
  for (const name of ['test', 'test:one']) {
    const script = pkg.scripts[name];
    // `--test` on its own: not the `--test` that `--test-timeout` starts with
    const runs = script.split(/(?:^|\s)--test(?=\s|$)/).slice(1).map((rest) => rest.trim());
    assert.ok(runs.length >= 1, `${name}: no test run`);
    for (const rest of runs) {
      const limit = /^--test-timeout=(\d+)\s/.exec(rest);
      assert.ok(limit, `${name}: a test run without --test-timeout: ${rest.slice(0, 60)}`);
      assert.ok(Number(limit[1]) >= 120_000 && Number(limit[1]) <= 600_000, `${name}: the limit is ${limit[1]} ms`);
      assert.match(rest.slice(0, 80), /--test-force-exit/, `${name}: a test run without --test-force-exit: ${rest.slice(0, 60)}`);
    }
  }
});

test('on this node: a test past its limit fails the run, one inside it passes, and a handle left behind does not hold the run', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hmh-test-timeout-'));
  try {
    const write = (name, body) => { const file = path.join(dir, name); fs.writeFileSync(file, body); return file; };
    // the child is a test runner started from inside a test: node marks this
    // process with NODE_TEST_CONTEXT, and a runner that inherits it skips
    // every file and exits 0
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    // the guard gives the child far less than the limit it is run with: a child that held would fail here, not hang
    const run = (limit, file) => spawnSync(process.execPath, ['--test', `--test-timeout=${limit}`, '--test-force-exit', file], { encoding: 'utf8', env, timeout: 20_000 });
    const slow = write('slow.test.mjs', "import test from 'node:test';\ntest('slow one', async () => { await new Promise((r) => setTimeout(r, 1000)); });\n");
    const past = run(200, slow);
    assert.equal(past.error, undefined, 'the run ended');
    assert.notEqual(past.status, 0, 'a test that did not end in its time fails the run');
    assert.match(past.stdout + past.stderr, /timed out after 200ms/);
    const inside = run(10_000, slow);
    assert.equal(inside.error, undefined, 'the run ended');
    assert.equal(inside.status, 0, inside.stdout + inside.stderr);
    assert.match(inside.stdout + inside.stderr, /slow one/, 'the child ran the file, and did not skip it');
    const leftover = write('leftover.test.mjs', "import test from 'node:test';\ntest('leaves a timer', () => { setInterval(() => {}, 1000); });\n");
    const ended = run(LIMIT_MS, leftover);
    assert.equal(ended.error, undefined, 'the run ended, though a timer is still there');
    assert.equal(ended.status, 0, ended.stdout + ended.stderr);
    assert.match(ended.stdout + ended.stderr, /leaves a timer/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});
