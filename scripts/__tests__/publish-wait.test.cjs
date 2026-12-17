'use strict';
// Waiting for the registry to show a release (2026-12-17): the wait is played out on a
// clock the test turns, so every case below takes no time at all.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EVERY_MS, MAX_MS, waitForRegistry } = require('../publish-wait.cjs');

const REPO = path.join(__dirname, '..', '..');
const KERNEL = { name: '@hmharness/kernel', version: '1.0.0' }, EXTENSION = { name: '@hmharness/extension', version: '1.0.0' };

// a registry that has each version from the moment `showsAt` names, a clock the sleeper
// turns, and a log; the sleeper refuses to go past 200 rounds, so a wait that never ends
// fails here in milliseconds instead of the suite's five minutes
function world(showsAt = {}) {
  const w = { time: 0, sleeps: [], asked: [], lines: [] };
  w.exists = async (name, version) => { w.asked.push(name); const at = showsAt[name]; return at !== undefined && w.time >= at && version === '1.0.0'; };
  w.sleep = async (ms) => { w.sleeps.push(ms); w.time += ms; if (w.sleeps.length > 200) throw new Error('the wait went past every limit'); };
  w.run = (targets, options = {}) => waitForRegistry({ targets, exists: w.exists, sleep: w.sleep, now: () => w.time, log: (l) => w.lines.push(l), ...options });
  return w;
}
const SEC = 1000, MIN = 60 * SEC;

test('when every package is there at once, nothing is waited for and each is named with its time', async () => {
  const w = world({ [KERNEL.name]: 0, [EXTENSION.name]: 0 });
  const r = await w.run([KERNEL, EXTENSION]);
  assert.deepEqual(r, { missing: [], waitedMs: 0 });
  assert.deepEqual(w.sleeps, []);
  assert.equal(w.asked.length, 2, 'each asked once');
  assert.deepEqual(w.lines, ['verified on npm: @hmharness/kernel@1.0.0 (0s after the publish)', 'verified on npm: @hmharness/extension@1.0.0 (0s after the publish)']);
});

test('a package that shows late is asked again every half minute, the others are left alone, and the log says what is still waited for', async () => {
  const w = world({ [KERNEL.name]: 0, [EXTENSION.name]: 90 * SEC });
  const r = await w.run([KERNEL, EXTENSION]);
  assert.deepEqual(r, { missing: [], waitedMs: 90 * SEC });
  assert.deepEqual(w.sleeps, [30 * SEC, 30 * SEC, 30 * SEC]);
  assert.equal(w.asked.filter((n) => n === KERNEL.name).length, 1, 'what is there is not asked again');
  assert.equal(w.asked.filter((n) => n === EXTENSION.name).length, 4, 'asked at 0, 30, 60 and 90 seconds');
  const waiting = w.lines.filter((l) => l.startsWith('registry propagation:'));
  assert.deepEqual(waiting, [
    'registry propagation: 0s so far, waiting 30s more for: @hmharness/extension',
    'registry propagation: 30s so far, waiting 30s more for: @hmharness/extension',
    'registry propagation: 60s so far, waiting 30s more for: @hmharness/extension',
  ]);
  assert.equal(w.lines.at(-1), 'verified on npm: @hmharness/extension@1.0.0 (90s after the publish)');
});

test('a package that never shows: the wait ends at the limit, with the package named', async () => {
  const w = world({ [KERNEL.name]: 0 });
  const r = await w.run([KERNEL, EXTENSION]);
  assert.deepEqual(r, { missing: ['@hmharness/extension'], waitedMs: MAX_MS });
  assert.equal(w.sleeps.length, MAX_MS / EVERY_MS, 'one sleep per half minute up to the limit, and none past it');
});

test('a package that shows exactly at the limit is seen: the registry is asked once more at the deadline, before the wait gives up', async () => {
  const w = world({ [EXTENSION.name]: MAX_MS });
  const r = await w.run([EXTENSION]);
  assert.deepEqual(r, { missing: [], waitedMs: MAX_MS });
  assert.equal(w.sleeps.length, MAX_MS / EVERY_MS);
  assert.equal(w.lines.filter((l) => l.startsWith('registry propagation:')).length, MAX_MS / EVERY_MS);
});

test('a package that shows just after the limit is missed, and the caller can set both numbers', async () => {
  const w = world({ [EXTENSION.name]: 5 * MIN + 1 });
  const r = await w.run([EXTENSION], { everyMs: MIN, maxMs: 5 * MIN });
  assert.deepEqual(r, { missing: ['@hmharness/extension'], waitedMs: 5 * MIN });
  assert.deepEqual(w.sleeps, [MIN, MIN, MIN, MIN, MIN]);
});

test('the limits are as long as the slowest package on record, and the executor acts on what is still missing', () => {
  assert.equal(EVERY_MS, 30 * SEC);
  assert.ok(MAX_MS >= 18 * MIN, '18 minutes is the slowest on record (2026-11-26): ' + MAX_MS);
  const executor = fs.readFileSync(path.join(REPO, 'scripts', 'publish.cjs'), 'utf8');
  assert.match(executor, /const waited = await waitForRegistry\(\{ targets, exists: versionExistsOnNpm, sleep: /);
  assert.match(executor, /if \(waited\.missing\.length\) \{\s+console\.error\('\\n!!! NOT ON ' \+ REG/);
  assert.match(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8'), /--test-force-exit scripts\/__tests__\/publish-wait\.test\.cjs/, 'this file runs with the suite');
});
