'use strict';
// Secret gate: planted credentials must be found, clean files must pass, and
// the output must never carry the value. Every sample is built at runtime -
// this file is itself scanned by the gate it tests.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const gate = require('../secret-gate.cjs');

const SCRIPT = path.join(__dirname, '..', 'secret-gate.cjs');
const REPO = path.join(__dirname, '..', '..');
const mix = 'a1B2c3D4e5F6g7H8';
const odd = 'ws_' + mix.repeat(2); // a shape no pattern knows
const fromConfig = 'cfg' + 'Zz90123456789abcdefghij';
const fromContainer = 'ctr' + 'Zz90123456789klmnopqrstuv'; // under a `credentials` object, not a credential-named field

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hmh-secret-gate-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hmh-secret-gate-home-'));
  return {
    root, home,
    put(rel, text) {
      const p = path.join(root, rel);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, text);
      return p;
    },
    cleanup() {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
      fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}
// the fixture's home is the config the gate reads: the developer's real one stays out of the test
const run = (f, env = {}, args = []) => spawnSync(process.execPath, [SCRIPT, '--root', f.root, ...args], {
  encoding: 'utf8', env: { ...process.env, HMH_HOME: f.home, ...env },
});

test('finds a configured key in plain bytes and spelled out from parts; reports where, never the value', () => {
  const f = fixture();
  try {
    fs.writeFileSync(path.join(f.home, 'config.json'), JSON.stringify({ providers: { x: { apiKey: fromConfig } }, credentials: { y: { value: fromContainer } } }));
    f.put('notes/plain.txt', 'before\nuse ' + odd + ' for the relay\n');
    f.put('notes/config-copy.txt', 'apiKey = ' + fromConfig + '\n');
    f.put('notes/container-copy.txt', 'value = ' + fromContainer + '\n');
    f.put('src/split.ts', "const t = ['ws', '" + odd.slice(3) + "'].join('_');\n");
    f.put('clean.txt', 'nothing to see here, ws is a common pair of letters\n');
    const r = run(f, { GATE_PROBE_TOKEN: odd });
    assert.equal(r.status, 1);
    const lines = r.stdout.split('\n');
    assert.ok(lines.includes('notes/plain.txt:2 [configured key] len=' + odd.length + ' fp=' + gate.scanText(odd, [odd])[0].fp), r.stdout);
    // found once, as its plain bytes - not a second time as "spelled out from parts"
    assert.equal(r.stdout.split('\n').filter((l) => l.startsWith('notes/plain.txt:')).length, 1, r.stdout);
    assert.ok(r.stdout.includes('notes/config-copy.txt:1 [configured key]'), r.stdout);
    assert.ok(r.stdout.includes('notes/container-copy.txt:1 [configured key]'), 'a value under a credentials object is a credential too: ' + r.stdout);
    assert.ok(r.stdout.includes('src/split.ts:1 [configured key assembled from parts]'), r.stdout);
    assert.ok(lines.some((l) => l.includes('[token-like literal assembled from parts]')), 'the split literal should also trip the assembled-literal detector');
    assert.ok(!r.stdout.includes('clean.txt'), r.stdout);
    assert.ok(!r.stdout.includes(odd) && !r.stdout.includes(odd.slice(3)) && !r.stdout.includes(fromConfig), 'the gate printed a value');
    assert.ok(r.stdout.includes('SECRET GATE FAILED'), r.stdout);
    // the controls: without the environment variable the env-borne key is unknown and
    // the config-borne one is still found; with --no-config nothing configured is known
    const noEnv = run(f);
    assert.ok(noEnv.stdout.includes('notes/config-copy.txt:1 [configured key]'), 'the key from config.json should still be found');
    assert.ok(!noEnv.stdout.includes('notes/plain.txt') && !noEnv.stdout.includes('configured key assembled'), 'without its environment variable the other key is not known');
    const shapesOnly = run(f, {}, ['--no-config']);
    assert.ok(!shapesOnly.stdout.includes('notes/plain.txt') && !shapesOnly.stdout.includes('notes/config-copy.txt'), 'with --no-config nothing configured is known');
    assert.ok(shapesOnly.stdout.includes('src/split.ts:1 [token-like literal assembled from parts]'), 'the assembled-literal detector needs no local knowledge');
  } finally { f.cleanup(); }
});

test('finds the start of a configured key - a key cut in the middle matches no shape - and not what is merely a word', () => {
  const f = fixture();
  try {
    const keyFile = 'Users/someone/keys/signing-2024a'; // a path under a credential-named field: its start is the start of every path
    fs.writeFileSync(path.join(f.home, 'config.json'), JSON.stringify({ providers: { x: { apiKey: fromConfig } }, ssh: { key: keyFile } }));
    const start = fromConfig.slice(0, 21);
    // the control: no shape knows a cut key, and without the configured value nothing is known
    assert.equal(gate.scanText('x ' + start + ' y', []).length, 0);
    const found = gate.scanText('line one\nuse ' + start + ' for the relay', [fromConfig]).filter((x) => x.detector === 'configured key, cut short');
    assert.deepEqual(found, [{ line: 2, detector: 'configured key, cut short', len: fromConfig.length, fp: gate.scanText(fromConfig, [fromConfig])[0].fp }], 'reported by line, by the configured value\'s length and fingerprint - never the start');
    // a whole key is reported once, as a whole key: not again as a start
    assert.deepEqual(gate.scanText('x ' + fromConfig + ' y', [fromConfig]).map((x) => x.detector), ['configured key']);
    // eleven characters is still a word's length; letters only are not key material until twenty
    assert.equal(gate.scanText('x ' + fromConfig.slice(0, 11) + ' y', [fromConfig]).length, 0);
    const words = 'abcdefghijklmnopqrst' + '9z7';
    assert.equal(gate.scanText('x ' + words.slice(0, 14) + ' y', [words]).length, 0);
    assert.deepEqual(gate.scanText('x ' + words.slice(0, 20) + ' y', [words]).map((x) => x.detector), ['configured key, cut short']);
    assert.equal(gate.scanText('at ' + keyFile.slice(0, 20) + ' now', [keyFile]).length, 0);
    assert.equal(gate.scanText('x aB3dEf7hJk9 y', ['aB3dEf7hJk9m']).length, 0, 'a key with no start long enough to count');
    // through the whole gate, from a file; and the redaction the exporters use removes it
    f.put('notes/cut.txt', 'a task kept to its first characters: ' + start + '\n');
    const r = run(f);
    assert.equal(r.status, 1);
    assert.ok(r.stdout.includes('notes/cut.txt:1 [configured key, cut short]'), r.stdout);
    assert.ok(!r.stdout.includes(start), 'the gate printed a value');
    assert.equal(gate.redact('token ' + start + ' and more', [fromConfig]), 'token [REDACTED:key] and more');
    // two of them: the second is found where it is after the first was replaced
    assert.equal(gate.redact(start + ' x ' + start + ' y', [fromConfig]), '[REDACTED:key] x [REDACTED:key] y');
  } finally { f.cleanup(); }
});

test('finds every key shape without any configured credential', () => {
  const f = fixture();
  try {
    const samples = [
      ['sk', mix.repeat(3)].join('-'),
      ['ark', '00000000-1111-4222-8333-' + '444444444444', 'abcde'].join('-'),
      ['ghp', mix.repeat(2) + 'Zz9'].join('_'),
      ['npm', mix.repeat(2) + 'xy'].join('_'),
      '0123456789abcdef0123456789abcdef.' + mix,
      ['freellmapi', mix.repeat(3)].join('-'),
      ['nvapi', mix.repeat(2) + '-AB'].join('-'),
      // the shape of the AMD Radeon Cloud key (2026-12-14: the fourth provider key
      // reached this machine, and no pattern knew it); built from a repeating run of digits
      ['rc', '0123456789abcdef'.repeat(3)].join('-'),
    ];
    f.put('data/evidence.jsonl', samples.map((s, i) => JSON.stringify({ line: i, text: 'key ' + s + ' end' })).join('\n') + '\n');
    // what is merely a word with the same start: a release candidate's name is not a key
    f.put('data/words.txt', 'release candidate rc-1234abcd; a path src-file; rc-\n');
    const r = run(f, {}, ['--no-config']);
    assert.equal(r.status, 1);
    for (const s of samples) assert.ok(!r.stdout.includes(s), 'the gate printed a sample');
    assert.ok(!r.stdout.includes('data/words.txt'), 'a short rc- word is not a key: ' + r.stdout);
    const found = new Set(r.stdout.split('\n').filter((l) => l.startsWith('data/evidence.jsonl:')).map((l) => l.replace(/^data\/evidence\.jsonl:\d+ \[([^\]]+)\].*$/, '$1')));
    // the eight shapes are named here and not read back from the gate: a shape
    // dropped or loosened in the gate must fail this test, not agree with it
    assert.deepEqual(found, new Set(['sk- key', 'ark key', 'github token', 'npm token', 'zhipu key', 'freellmapi key', 'nvidia key', 'amd key']));
    // every hit is on the line of its own sample
    assert.equal(r.stdout.split('\n').filter((l) => /^data\/evidence\.jsonl:\d+ \[/.test(l)).length, samples.length);
  } finally { f.cleanup(); }
});

test('flags a token-like literal assembled from parts, and not a sample built from pieces', () => {
  const f = fixture();
  try {
    f.put('a/hidden.ts', "const t = ['npm', '" + mix.repeat(2) + "xy'].join('_');\n");
    f.put('b/sample.ts', "const u = ['npm', '" + mix + "'.repeat(2) + 'xy'].join('_');\n");
    f.put('c/pieces.ts', "const v = ['ark', '0000-1111-' + '2222', 'ab'].join('-');\n");
    const r = run(f, {}, ['--no-config']);
    assert.equal(r.status, 1);
    assert.ok(r.stdout.includes('a/hidden.ts:1 [token-like literal assembled from parts]'), r.stdout);
    assert.ok(!r.stdout.includes('b/sample.ts') && !r.stdout.includes('c/pieces.ts'), r.stdout);
  } finally { f.cleanup(); }
});

test('a data file is scanned like code: a literal assembled from parts, and a configured key spelled out from its letters, are found in it too', () => {
  // a session transcript can quote such code. On the day the two detectors were
  // widened from code files (2026-12-05) they reported nothing new in the
  // 2844 non-code text files of the repository.
  const f = fixture();
  try {
    fs.writeFileSync(path.join(f.home, 'config.json'), JSON.stringify({ providers: { x: { apiKey: odd } } }));
    f.put('transcripts/export.jsonl', [
      JSON.stringify({ tool: 'write_file', content: "const t = ['npm', '" + mix.repeat(2) + "xy'].join('_');" }),
      JSON.stringify({ text: 'the relay key is ' + [odd.slice(0, 2), "'" + odd.slice(3) + "'"].join(' ') }),
    ].join('\n') + '\n');
    // with no key known: shapes and assembled literals alone
    const shapes = run(f, {}, ['--no-config']);
    assert.equal(shapes.status, 1);
    assert.ok(shapes.stdout.includes('transcripts/export.jsonl:1 [token-like literal assembled from parts]'), shapes.stdout);
    assert.ok(!shapes.stdout.includes('transcripts/export.jsonl:2'), 'the second line needs the configured key: ' + shapes.stdout);
    // with the key known: the second line, where only its letters appear
    const withKey = run(f);
    assert.ok(withKey.stdout.includes('transcripts/export.jsonl:2 [configured key assembled from parts]'), withKey.stdout);
    assert.ok(!withKey.stdout.includes(odd) && !withKey.stdout.includes(odd.slice(3)) && !withKey.stdout.includes(mix.repeat(2)), 'the gate printed a value');
  } finally { f.cleanup(); }
});

test('a file git ignores, node_modules and binaries are not scanned', () => {
  const f = fixture();
  try {
    execFileSync('git', ['init', '-q'], { cwd: f.root });
    execFileSync('git', ['config', 'user.email', 'probe@example.invalid'], { cwd: f.root });
    execFileSync('git', ['config', 'user.name', 'probe'], { cwd: f.root });
    f.put('.gitignore', 'ignored/\nnode_modules/\n');
    f.put('tracked.txt', 'clean and tracked\n');
    execFileSync('git', ['add', '-A'], { cwd: f.root });
    execFileSync('git', ['commit', '-q', '-m', 'probe'], { cwd: f.root });
    f.put('ignored/secret.txt', 'use ' + odd + ' here\n');
    f.put('node_modules/pkg/index.js', 'module.exports = "' + odd + '";\n');
    f.put('assets/blob.bin', Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(odd), Buffer.from([0])]));
    f.put('untracked-not-ignored.txt', 'a new export, not added yet: ' + odd + '\n');
    // an untracked nested repository: git lists its directory as one entry, and
    // the gate used to try to read it as a file (EISDIR, and nothing else ran)
    const nested = path.join(f.root, 'nested-repo');
    fs.mkdirSync(nested);
    execFileSync('git', ['init', '-q'], { cwd: nested });
    fs.writeFileSync(path.join(nested, 'note.txt'), 'clean\n');
    const r = run(f, { GATE_PROBE_TOKEN: odd });
    assert.equal(r.status, 1, 'an untracked but not ignored file must be scanned (and the nested repository must not stop the gate):\n' + r.stdout + r.stderr);
    assert.ok(!r.stderr.includes('could not run'), 'the gate could not run:\n' + r.stderr);
    assert.ok(r.stdout.includes('untracked-not-ignored.txt:1 [configured key]'), r.stdout);
    for (const skipped of ['ignored/secret.txt', 'node_modules/pkg/index.js', 'assets/blob.bin', 'tracked.txt', 'nested-repo']) {
      assert.ok(!(r.stdout + r.stderr).includes(skipped), skipped + ' should not be scanned: ' + r.stdout + r.stderr);
    }
  } finally { f.cleanup(); }
});

test('a clean tree passes with a count that says what was scanned', () => {
  const f = fixture();
  try {
    f.put('readme.md', '# nothing\n');
    f.put('src/index.ts', 'export const answer = 42;\n');
    const r = run(f, { GATE_PROBE_TOKEN: odd });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    // the count of configured credentials is the developer machine's own: only the scanned count is fixed
    assert.match(r.stdout, /^secret gate ok: 2 text file\(s\) scanned, \d+ configured credential\(s\) known$/m);
  } finally { f.cleanup(); }
});

test('this repository holds none of them', () => {
  // the developer's machine: every credential configured here, spelled either way;
  // CI: no config, so the shapes and assembled literals alone
  const r = spawnSync(process.execPath, [SCRIPT, '--root', REPO], { encoding: 'utf8' });
  assert.equal(r.status, 0, 'the repository holds a credential:\n' + r.stdout);
  assert.match(r.stdout, /^secret gate ok: \d+ text file\(s\) scanned/m);
});

test('the publish preflight refuses a tree that holds a key, and CI runs the gate', () => {
  // 2026-12-05: the preflight called the gate through a function it never
  // imported, the ReferenceError was swallowed by a catch, and CI went red with
  // an empty message - while the source line read as if the gate ran. So this
  // is checked by behaviour: a planted key must make the preflight itself fail
  // and name the file.
  // The key is known only to the preflight's own environment (an unfenced
  // run of the gate sees nothing: no shape, not code) and is built at runtime.
  const name = 'zz-gate-probe-' + process.pid + '.txt';
  const planted = path.join(REPO, name);
  fs.writeFileSync(planted, 'configured somewhere, spelled plainly: ' + odd + '\n');
  try {
    const r = spawnSync(process.execPath, ['scripts/publish-preflight.cjs', '--skip-tests', 'codexhost-bridge'], {
      cwd: REPO, encoding: 'utf8', timeout: 180_000, maxBuffer: 64 << 20,
      env: { ...process.env, GATE_PROBE_TOKEN: odd },
    });
    const out = String(r.stdout || '') + String(r.stderr || '');
    assert.ok(!r.error, 'the preflight could not run: ' + String(r.error));
    assert.notEqual(r.status, 0, 'the preflight passed a tree with a planted key');
    assert.ok(out.includes(name + ':1 [configured key]'), 'the preflight did not name the planted file:\n' + out.slice(-1500));
    assert.ok(out.includes('PREFLIGHT FAILED'), out.slice(-1500));
    assert.ok(!out.includes(odd), 'the preflight printed a value');
  } finally { fs.rmSync(planted, { force: true }); }
  assert.ok(!fs.existsSync(planted), 'the planted file is gone');
  // and the workflow runs the gate as a step of its own
  const ci = fs.readFileSync(path.join(REPO, '.github', 'workflows', 'ci.yml'), 'utf8');
  assert.match(ci, /run: node scripts\/secret-gate\.cjs/);
});
