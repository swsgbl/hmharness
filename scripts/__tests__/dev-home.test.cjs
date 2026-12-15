'use strict';
// `npm run hmh` runs the CLI from source in an isolated HMH_HOME. The real
// home belongs to the installed program (2026-12-05: a source run that wrote
// into the real home put task text - with keys - into the public evidence).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const REPO = path.join(__dirname, '..', '..');
const PRELOAD = path.join(REPO, 'scripts', 'dev-home.mjs');
const REAL_HOME = path.join(os.homedir(), '.hmharness');
const PROBE = 'process.stdout.write(String(process.env.HMH_HOME || ""))';

/** The preload as the repository holds it, copied into an empty directory: its
 *  dev home does not exist yet, whoever runs this and whatever ran before.
 *  `env` is layered over the environment with both home variables cleared. */
function copy() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hmh-dev-home-'));
  fs.mkdirSync(path.join(root, 'scripts'));
  fs.copyFileSync(PRELOAD, path.join(root, 'scripts', 'dev-home.mjs'));
  return { root, devHome: path.join(root, '.hmh-dev'), remove: () => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }) };
}
const probe = (c, env = {}) => {
  const base = { ...process.env };
  delete base.HMH_HOME;
  delete base.HMH_REAL_HOME;
  const r = spawnSync(process.execPath, ['--import', './scripts/dev-home.mjs', '-e', PROBE], { cwd: c.root, encoding: 'utf8', env: { ...base, ...env } });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};

test('a source run without HMH_HOME gets the dev home - created, and not the real one', () => {
  const c = copy();
  try {
    assert.ok(!fs.existsSync(c.devHome), 'the control: the dev home does not exist before the run');
    assert.equal(probe(c), c.devHome);
    assert.ok(fs.existsSync(c.devHome), 'the dev home is created on first use');
    assert.notEqual(c.devHome, REAL_HOME);
  } finally { c.remove(); }
});

test('a run that names its home keeps it; HMH_REAL_HOME=1 opts into the real one', () => {
  const c = copy();
  try {
    // the control: without either, the preload sets the home (asserted above)
    const named = path.join(c.root, '.hmh-dev', 'some-test-home');
    assert.equal(probe(c, { HMH_HOME: named }), named);
    assert.ok(!fs.existsSync(named), 'a named home is not created by the preload');
    assert.equal(probe(c, { HMH_REAL_HOME: '1' }), '', 'nothing is set for the real home: the CLI falls back to ~/.hmharness itself');
    assert.ok(!fs.existsSync(c.devHome), 'the dev home is not created behind the back of a run that asked for the real one');
  } finally { c.remove(); }
});

test('the npm scripts and the ignore rule carry the isolation', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8'));
  assert.match(pkg.scripts.hmh, /--import \.\/scripts\/dev-home\.mjs/);
  // one test file on its own goes through the same isolation as `npm test`
  // (a bare `node --test` works in the real home: it wrote two throwaway tasks
  // into ~/.hmharness on 2026-12-05). Flags may follow `--test` - the time
  // limit and the forced exit do - but the imports must stay in front of it.
  assert.match(pkg.scripts['test:one'], /^node --import tsx --import \.\/scripts\/test-home\.mjs --test( --[a-z-]+(=\w+)?)*$/);
  // .hmh-dev must never be addable to the repository
  let ignored = false;
  try { execFileSync('git', ['check-ignore', '-q', '.hmh-dev/config.json'], { cwd: REPO }); ignored = true; } catch { ignored = false; }
  assert.ok(ignored, '.hmh-dev/ is not in .gitignore');
});
