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
const DEV_HOME = path.join(REPO, '.hmh-dev');
const REAL_HOME = path.join(os.homedir(), '.hmharness');
const PROBE = 'process.stdout.write(String(process.env.HMH_HOME || ""))';

/** the preload alone, with a chosen environment (HMH_HOME cleared first) */
function probe(env = {}) {
  const base = { ...process.env };
  delete base.HMH_HOME;
  delete base.HMH_REAL_HOME;
  const r = spawnSync(process.execPath, ['--import', './scripts/dev-home.mjs', '-e', PROBE], { cwd: REPO, encoding: 'utf8', env: { ...base, ...env } });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

test('a source run without HMH_HOME gets the dev home - created, and not the real one', () => {
  assert.equal(probe(), DEV_HOME);
  assert.ok(fs.existsSync(DEV_HOME), 'the dev home is created on first use');
  assert.notEqual(DEV_HOME, REAL_HOME);
});

test('a run that names its home keeps it; HMH_REAL_HOME=1 opts into the real one', () => {
  // the control: without either, the preload sets the home (asserted above)
  const named = path.join(REPO, '.hmh-dev', 'some-test-home');
  assert.equal(probe({ HMH_HOME: named }), named);
  assert.equal(probe({ HMH_REAL_HOME: '1' }), '', 'nothing is set for the real home: the CLI falls back to ~/.hmharness itself');
  assert.ok(!fs.existsSync(named), 'a named home is not created by the preload');
});

test('the npm script and the ignore rule carry the isolation', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8'));
  assert.match(pkg.scripts.hmh, /--import \.\/scripts\/dev-home\.mjs/);
  // .hmh-dev must never be addable to the repository
  let ignored = false;
  try { execFileSync('git', ['check-ignore', '-q', '.hmh-dev/config.json'], { cwd: REPO }); ignored = true; } catch { ignored = false; }
  assert.ok(ignored, '.hmh-dev/ is not in .gitignore');
});
