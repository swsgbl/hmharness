import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configuredSecrets, loadConfiguredSecrets, readInsights, recentInsights, recordInsight, redactSecrets, retrieveInsights } from '../insights.ts';

// Every sample is built at runtime and no piece of it is a credential. Until
// 2026-12-05 four samples here were real credentials written the same way to
// keep a complete key out of the source - which put them in the public
// repository for three months (website/evidence/REDACTION-2026-12-05.md). The
// pieces below are built with .repeat() and concatenation on purpose: a quoted
// literal of 20+ mixed characters inside a joined array is what the
// repository's secret gate looks for.
const mix = 'a1B2c3D4e5F6g7H8';
const sk = ['sk', mix.repeat(3)].join('-');
const ark = ['ark', '00000000-1111-4222-8333-' + '444444444444', 'abcde'].join('-');
const ghp = ['ghp', mix.repeat(2) + 'Zz9'].join('_');
const npmTok = ['npm', mix.repeat(2) + 'xy'].join('_');
const zhipu = '0123456789abcdef0123456789abcdef.' + mix;
const freellm = ['freellmapi', mix.repeat(3)].join('-');
const nvapi = ['nvapi', mix.repeat(2) + '-AB'].join('-');
// the AMD Radeon Cloud shape: a run of digits that repeats, so it is no one's key
const amd = ['rc', '0123456789abcdef'.repeat(3)].join('-');
// a key whose shape no pattern knows: lowercase, digits, underscores
const odd = 'ws_' + 'a1b2c3d4e5f6g7h8'.repeat(2);

const gate = createRequire(import.meta.url)('../../../../scripts/secret-gate.cjs');

test('redactSecrets: every key shape is masked, ordinary content untouched', () => {
  const cases: Array<[string, string]> = [
    [`add provider ${sk} to config`, 'add provider sk-[REDACTED] to config'],
    [`volc key ${ark} model ep-1`, 'volc key ark-[REDACTED] model ep-1'],
    [`token ${ghp} use it`, 'token ghp_[REDACTED] use it'],
    [`npm token ${npmTok}`, 'npm token npm_[REDACTED]'],
    [`zhipu ${zhipu} plan`, 'zhipu zhipu-[REDACTED] plan'],
    [`relay ${freellm} v1`, 'relay freellmapi-[REDACTED] v1'],
    [`nvidia ${nvapi} ok`, 'nvidia nvapi-[REDACTED] ok'],
    [`amd ${amd} ok`, 'amd rc-[REDACTED] ok'],
  ];
  for (const [input, want] of cases) {
    // the control: the sample really is in the input, and the output is not the input
    assert.notEqual(input, want);
    assert.equal(redactSecrets(input), want);
  }
  assert.equal(redactSecrets('build the app and run tests'), 'build the app and run tests');
  // the same start, a release candidate's name: too short to be a key, and it stays
  assert.equal(redactSecrets('release candidate rc-1234abcd and v1.0-rc.2'), 'release candidate rc-1234abcd and v1.0-rc.2');
});

test('a configured key of a shape no pattern knows is removed when, and only when, it is known', () => {
  // the control: shapes alone cannot see it
  assert.equal(redactSecrets(`please add ${odd} as the key`), `please add ${odd} as the key`);
  assert.equal(redactSecrets(`please add ${odd} as the key`, [odd]), 'please add [REDACTED:key] as the key');
  // too short to be a key: never used as a replacement
  assert.equal(redactSecrets('aabbccdde aabbccdde', ['aabbccdde']), 'aabbccdde aabbccdde');
});

test('configuredSecrets: credential-named fields at any depth, containers, the environment - not names, paths or placeholders', () => {
  // a relative path under a credential-named field is a path, not a key: it has
  // no leading slash and no backslash, so only its name keeps it out
  const env = { MY_SERVICE_TOKEN: 't0ken0123456789abcdefghij', SSH_AUTH_SOCK: '/tmp/ssh-abc123456/agent.789', SIGNING_KEY_FILE: 'keys/signing-2024.pem', PATH: '/usr/bin' };
  const config = {
    providers: { deepseek: { apiKey: odd, baseUrl: 'https://example.invalid' }, ollama: { apiKey: 'ollama' }, local: { apiKey: 'not-needed' } },
    // the length boundary: 11 characters is not a key, 12 is
    short: { apiKey: 'aB3dEf7hIj9' }, edge: { apiKey: 'aB3dEf7hIj9k' },
    mcpServers: { brave: { env: { BRAVE_API_KEY: 'BSA_key0123456789abcdefghijkl' } } },
    visionFallbacks: [{ apiKey: 'fb98007654321abcdefghijklmnopqrstuvwxyz' }],
    credentials: { github: { value: 'plain0123456789abcdefghijklmnop' } },
    auth: { token_file: 'tokens/bot-2024.json' },
    tui: { keymap: { 'ctrl+t': 'tool.toggle12' } },
    tokenizer: { model: 'sentence-transformers/all-MiniLM-L6-v2' },
    tokenPath: '/var/run/token-abc123456789',
  };
  const want = [odd, 'BSA_key0123456789abcdefghijkl', 'fb98007654321abcdefghijklmnopqrstuvwxyz', 'plain0123456789abcdefghijklmnop', 't0ken0123456789abcdefghij', 'aB3dEf7hIj9k'].sort();
  assert.deepEqual(configuredSecrets(config, env).sort(), want);
  // longest first, so a value that contains a shorter one is replaced whole
  // (sorted as text the short one would come first and cut the long one open)
  const short = 'a-short0123456', long = 'zz-' + short + '-tail0123456789';
  const both = configuredSecrets({ a: { token: long }, b: { token: short } }, {});
  assert.deepEqual(both, [long, short]);
  assert.equal(redactSecrets(`key ${long} end`, both), 'key [REDACTED:key] end');
});

test('loadConfiguredSecrets reads <home>/config.json and survives its absence', async () => {
  const home = await mkdtemp(join(tmpdir(), 'hmh-insights-'));
  try {
    await writeFile(join(home, 'config.json'), JSON.stringify({ providers: { x: { apiKey: odd } } }));
    assert.ok((await loadConfiguredSecrets(home)).includes(odd));
    await rm(join(home, 'config.json'));
    assert.ok(!(await loadConfiguredSecrets(home)).includes(odd));
    await writeFile(join(home, 'config.json'), '{ not json');
    assert.ok(!(await loadConfiguredSecrets(home)).includes(odd));
  } finally { await rm(home, { recursive: true, force: true, maxRetries: 5 }); }
});

test('recordInsight never writes a configured key or a key shape into the archive', async () => {
  const home = await mkdtemp(join(tmpdir(), 'hmh-insights-'));
  try {
    await writeFile(join(home, 'config.json'), JSON.stringify({ providers: { x: { apiKey: odd } } }));
    const task = `please add ${odd} and ${sk} to hmharness`;
    // the control: the raw task carries both
    assert.ok(task.includes(odd) && task.includes(sk));
    await recordInsight(home, { time: '2026-12-05T00:00:00.000Z', session: 's1', task, outcome: 'ok', turns: 1, toolUses: 0, toolsUsed: [] });
    const onDisk = await readFile(join(home, 'insights', 'insights.jsonl'), 'utf8');
    assert.ok(!onDisk.includes(odd) && !onDisk.includes(sk));
    assert.equal((await readInsights(home))[0]?.task, 'please add [REDACTED:key] and sk-[REDACTED] to hmharness');
  } finally { await rm(home, { recursive: true, force: true, maxRetries: 5 }); }
});

test('an older archive that still carries a configured key is not replayed into a prompt', async () => {
  const home = await mkdtemp(join(tmpdir(), 'hmh-insights-'));
  try {
    await writeFile(join(home, 'config.json'), JSON.stringify({ providers: { x: { apiKey: odd } } }));
    await mkdir(join(home, 'insights'));
    await writeFile(join(home, 'insights', 'insights.jsonl'),
      JSON.stringify({ time: '2026-09-10T08:11:33.623Z', session: 's0', task: `please add ${odd} to hmharness`, outcome: 'ok', turns: 1, toolUses: 0, toolsUsed: [] }) + '\n');
    const replayed = [await recentInsights(home), await retrieveInsights(home, 'please add a provider to hmharness')];
    for (const text of replayed) {
      assert.ok(text.includes('[REDACTED:key]'), 'the record should still be offered as experience');
      assert.ok(!text.includes(odd), 'a configured key was replayed into a prompt');
    }
  } finally { await rm(home, { recursive: true, force: true, maxRetries: 5 }); }
});

test('readInsights: an older row that carries a configured key is returned with the key removed', async () => {
  // the general reader: the evolve loop, the labellers and the web UI all go
  // through it (2026-12-05: the two prompt formatters were covered first, this
  // one was not - a release fingerprint check that expected the old line to be
  // gone found it still in use)
  const home = await mkdtemp(join(tmpdir(), 'hmh-insights-'));
  try {
    await writeFile(join(home, 'config.json'), JSON.stringify({ providers: { x: { apiKey: odd } } }));
    await mkdir(join(home, 'insights'));
    await writeFile(join(home, 'insights', 'insights.jsonl'),
      JSON.stringify({ time: '2026-09-10T08:11:33.623Z', session: 's0', task: `please add ${odd} to hmharness`, outcome: 'ok', turns: 1, toolUses: 0, toolsUsed: [] }) + '\n');
    // the control: the record on disk still carries it - reading never edits the archive
    assert.ok((await readFile(join(home, 'insights', 'insights.jsonl'), 'utf8')).includes(odd));
    const rows = await readInsights(home);
    assert.equal(rows.length, 1, 'the record is still offered as experience');
    assert.equal(rows[0]?.task, 'please add [REDACTED:key] to hmharness');
  } finally { await rm(home, { recursive: true, force: true, maxRetries: 5 }); }
});

test('the repository gate and the product know the same key shapes and the same credential fields', () => {
  for (const s of [sk, ark, ghp, npmTok, zhipu, freellm, nvapi, amd]) {
    const shapeHits = gate.scanText(`x ${s} y`, []).filter((f: { detector: string }) => gate.SHAPES.some((x: { name: string }) => x.name === f.detector));
    assert.equal(shapeHits.length, 1, 'the gate does not flag a shape the product redacts');
    assert.notEqual(redactSecrets(`x ${s} y`), `x ${s} y`, 'the product does not redact a shape the gate flags');
    // the evidence exporters redact with the gate's copy: same bytes out
    assert.equal(gate.redact(`x ${s} y, again ${s}.`), redactSecrets(`x ${s} y, again ${s}.`));
  }
  assert.equal(gate.redact(`key ${odd} and text`, [odd]), redactSecrets(`key ${odd} and text`, [odd]));
  // the boundary cases above travel with it: the relative paths kept out by
  // their name alone, an absolute path under a credential-named field, and the
  // 11 / 12 character edge. Compared in order too: the exporters take the list
  // as the gate sorts it, longest first.
  const config = { providers: { x: { apiKey: odd } }, credentials: { y: { value: 'plain0123456789abcdefghijklmnop' } }, tui: { keymap: { a: 'tool.toggle12' } }, auth: { token_file: 'tokens/bot-2024.json' }, tokenPath: '/var/run/token-abc123456789', short: { apiKey: 'aB3dEf7hIj9' }, edge: { apiKey: 'aB3dEf7hIj9k' } };
  const env = { A_TOKEN: 't0ken0123456789abcdefghij', B_AUTH_SOCK: '/tmp/ssh-abc123456/agent.789', C_SIGNING_KEY_FILE: 'keys/signing-2024.pem' };
  assert.deepEqual([...gate.configuredSecrets(config, env)].sort(), configuredSecrets(config, env).sort());
  assert.deepEqual(gate.configuredSecrets(config, env), configuredSecrets(config, env));
  // a credential spelled out from parts is code, not task text: the gate's
  // job. The product removes the exact key, which is what a task carries.
  const spelled = "const t = ['ws', '" + odd.slice(3) + "'].join('_');";
  assert.ok(gate.scanText(spelled, [odd]).some((f: { detector: string }) => f.detector === 'configured key assembled from parts'));
  assert.ok(!redactSecrets(`key ${odd} here`, [odd]).includes(odd));
});

// A key that was cut in the middle (2026-12-13). Text used to be shortened
// before it was redacted - a task to its first 120 characters, a shape to its
// first 90 - and the first half of a key matches neither the whole value nor
// any key shape. Starts of configured keys were found in the local archive a
// few lines below the records that hold the whole key.
test('the start of a configured key is removed - and only a start that can be no ordinary text', () => {
  const start = odd.slice(0, 21);
  // the control: no shape knows a cut key
  assert.equal(redactSecrets(`token ${start} and more`), `token ${start} and more`);
  assert.equal(redactSecrets(`token ${start} and more`, [odd]), 'token [REDACTED:key] and more');
  // two of them, and one at the very end of the text
  assert.equal(redactSecrets(`${start} x ${start} y ${start}`, [odd]), '[REDACTED:key] x [REDACTED:key] y [REDACTED:key]');
  // eleven characters is still a word's length
  assert.equal(redactSecrets(`x ${odd.slice(0, 11)} y`, [odd]), `x ${odd.slice(0, 11)} y`);
  // a whole key goes whole, once: not whole and again as a start
  assert.equal(redactSecrets(`x ${odd} y`, [odd]), 'x [REDACTED:key] y');
  // letters only are not key material until there are enough of them to be no word
  const words = 'abcdefghijklmnopqrst' + '9z7';
  assert.equal(redactSecrets(`x ${words.slice(0, 14)} y`, [words]), `x ${words.slice(0, 14)} y`);
  assert.equal(redactSecrets(`x ${words.slice(0, 20)} y`, [words]), 'x [REDACTED:key] y');
  // a path under a credential-named field: its start is the start of every path in the docs
  const keyFile = 'Users/someone/keys/signing-2024a';
  assert.equal(redactSecrets(`at ${keyFile.slice(0, 20)} now`, [keyFile]), `at ${keyFile.slice(0, 20)} now`);
  // a key with no start long enough to count
  const edge = 'aB3dEf7hJk9m';
  assert.equal(redactSecrets(`x ${edge} y`, [edge]), 'x [REDACTED:key] y');
  assert.equal(redactSecrets(`x ${edge.slice(0, 9)} y`, [edge]), `x ${edge.slice(0, 9)} y`);
  // the repository gate's copy, which the evidence exporters use: same bytes out, same start found
  assert.equal(gate.redact(`token ${start} and more`, [odd]), redactSecrets(`token ${start} and more`, [odd]));
  assert.ok(gate.scanText(`token ${start} and more`, [odd]).some((f: { detector: string }) => f.detector === 'configured key, cut short'));
});

test('recordInsight redacts the whole task before it shortens it: a key straddling the cut leaves nothing behind', async () => {
  const home = await mkdtemp(join(tmpdir(), 'hmh-insights-'));
  try {
    await writeFile(join(home, 'config.json'), JSON.stringify({ providers: { x: { apiKey: odd } } }));
    // the cut falls 8 characters into the key: a start too short for any rule - only the order saves it
    const task = 'x'.repeat(112) + odd + ' y';
    await recordInsight(home, { time: '2026-12-13T00:00:00.000Z', session: 's2', task, outcome: 'ok', turns: 1, toolUses: 0, toolsUsed: [] });
    const row = JSON.parse((await readFile(join(home, 'insights', 'insights.jsonl'), 'utf8')).trim()) as { task: string };
    // the control: the raw task carries the key
    assert.ok(task.includes(odd));
    assert.ok(!row.task.includes(odd.slice(0, 8)), 'the start of the key was written into the archive: ' + JSON.stringify(row.task.slice(100)));
    assert.equal(row.task, 'x'.repeat(112) + '[REDACTED:key]', 'kept to 120 characters, and a label the cut falls inside is kept whole');
    // a label finished before the cut is not extended past it
    await recordInsight(home, { time: '2026-12-13T00:00:02.000Z', session: 's4', task: 'x'.repeat(100) + ' [REDACTED:key] ' + 'z'.repeat(30), outcome: 'ok', turns: 1, toolUses: 0, toolsUsed: [] });
    assert.equal((await readInsights(home, 500)).find((r) => r.session === 's4')?.task, 'x'.repeat(100) + ' [REDACTED:key] zzzz');
    // a task with nothing to redact is still kept to 120 characters
    await recordInsight(home, { time: '2026-12-13T00:00:01.000Z', session: 's3', task: 'y'.repeat(400), outcome: 'ok', turns: 1, toolUses: 0, toolsUsed: [] });
    const rows = (await readInsights(home, 500));
    assert.equal(rows[1]?.task.length, 120);
  } finally { await rm(home, { recursive: true, force: true, maxRetries: 5 }); }
});

test('an older archive row that holds the start of a configured key is not replayed into a prompt', async () => {
  const home = await mkdtemp(join(tmpdir(), 'hmh-insights-'));
  try {
    await writeFile(join(home, 'config.json'), JSON.stringify({ providers: { x: { apiKey: odd } } }));
    await mkdir(join(home, 'insights'));
    const start = odd.slice(0, 21);
    await writeFile(join(home, 'insights', 'insights.jsonl'),
      JSON.stringify({ time: '2026-09-10T08:11:33.623Z', session: 's0', task: `token ${start} and more`, outcome: 'ok', turns: 1, toolUses: 0, toolsUsed: [] }) + '\n');
    for (const text of [await recentInsights(home), await retrieveInsights(home, 'add a token to hmharness'), (await readInsights(home))[0]?.task ?? '']) {
      assert.ok(text.includes('[REDACTED:key]'), 'the record should still be offered as experience: ' + text);
      assert.ok(!text.includes(start), 'the start of a configured key was replayed');
    }
  } finally { await rm(home, { recursive: true, force: true, maxRetries: 5 }); }
});
