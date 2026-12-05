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
  ];
  for (const [input, want] of cases) {
    // the control: the sample really is in the input, and the output is not the input
    assert.notEqual(input, want);
    assert.equal(redactSecrets(input), want);
  }
  assert.equal(redactSecrets('build the app and run tests'), 'build the app and run tests');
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
  for (const s of [sk, ark, ghp, npmTok, zhipu, freellm, nvapi]) {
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
