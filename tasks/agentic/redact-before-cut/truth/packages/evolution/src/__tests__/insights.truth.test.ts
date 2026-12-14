import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readInsights, recentInsights, recordInsight, redactSecrets } from '../insights.ts';

// 留出真值(判定器专用)。一律走公开 API(recordInsight / readInsights / recentInsights / redactSecrets),
// 只断言任务说明里说过的行为,不规定怎么实现。样本都是运行时拼出来的:没有一个是凭据,
// 「配置的钥匙」也是测试自己造的一个没有已知形状的值。

const mix = '1a2b3c4d5e6f7g8h9j0';
/** 测试用的「已配置凭据」:12 个字母(不成词)后面是数字 */
const KEY = 'qzwvxutsrqpo' + mix;
const LABEL = '[REDACTED:key]';
/** 一把全是字母开头的:前 26 个字符里没有数字 */
const LETTERS = 'qwertyuiopasdfghjklzxcvbnm' + '123';
const record = (task: string) => ({ time: '2026-12-13T00:00:00.000Z', session: 's1', task, outcome: 'ok' as const, turns: 1, toolUses: 0, toolsUsed: [] });

async function withHome<T>(run: (home: string) => Promise<T>, key = KEY): Promise<T> {
  const home = await mkdtemp(join(tmpdir(), 'hmh-truth-'));
  try {
    await writeFile(join(home, 'config.json'), JSON.stringify({ providers: { x: { apiKey: key } } }));
    return await run(home);
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 5 });
  }
}
/** `text` 里还留着钥匙开头多少个字符(12 个及以上);一个都没有是 0 */
function keyStart(text: string, key = KEY): number {
  for (let n = key.length; n >= 12; n--) if (text.includes(key.slice(0, n))) return n;
  return 0;
}
const storedTask = async (home: string): Promise<string> => JSON.parse((await readFile(join(home, 'insights', 'insights.jsonl'), 'utf8')).trim()).task as string;

test('truth:repro a key that sits past the first 120 characters of a task: the archive keeps a short task, and no start of the key', async () => {
  const lead = 'Please add the new provider to my local configuration file and then restart the background service so that the change takes effect without a reboot. ';
  assert.ok(lead.length > 120);
  await withHome(async (home) => {
    await recordInsight(home, record(`${lead}the key is ${KEY}, thanks.`));
    const stored = await storedTask(home);
    assert.equal(keyStart(stored), 0, `the archive holds the first ${keyStart(stored)} characters of the key`);
    assert.ok(stored.length < lead.length + KEY.length, 'the task is shortened');
    assert.ok(stored.length <= 120 + LABEL.length, `shortened to about 120 characters (${stored.length})`);
  });
});

test('truth:repro a key that straddles the 120th character: the cut takes none of it', async () => {
  await withHome(async (home) => {
    // the key runs from the 110th character to the 142nd
    await recordInsight(home, record(`${'y'.repeat(110)}${KEY} tail`));
    const stored = await storedTask(home);
    assert.equal(keyStart(stored), 0, `the archive holds the first ${keyStart(stored)} characters of the key`);
    assert.ok(stored.length <= 120 + LABEL.length, `shortened to about 120 characters (${stored.length})`);
  });
});

test('truth:general the start of a configured key is removed on its own, wherever text was cut before anyone looked', () => {
  assert.equal(redactSecrets(`start ${KEY.slice(0, 13)} end`, [KEY]), 'start [REDACTED:key] end');
  assert.equal(redactSecrets(KEY.slice(0, 31), [KEY]), LABEL);
  // twelve letters are not a start: too short to tell a key from a word
  assert.equal(redactSecrets(`x ${KEY.slice(0, 12)} y`, [KEY]), `x ${KEY.slice(0, 12)} y`);
  assert.equal(redactSecrets(`x ${KEY.slice(0, 11)} y`, [KEY]), `x ${KEY.slice(0, 11)} y`);
  // a key whose first characters are all letters goes once there are enough of them to be no word
  assert.equal(redactSecrets(LETTERS.slice(0, 19), [LETTERS]), LETTERS.slice(0, 19));
  assert.equal(redactSecrets(`a ${LETTERS.slice(0, 20)} b`, [LETTERS]), `a ${LABEL} b`);
});

test('truth:general what names a path or an address is not key material, and a word that merely begins like the key is left alone', () => {
  const path = 'C:/users/example/tokens/bot-2024';
  assert.equal(redactSecrets(`see C:/users/example/tokens/bot now`, [path]), 'see C:/users/example/tokens/bot now');
  // the first eight characters are the key's, the ninth is not
  const near = KEY.slice(0, 8) + 'zz' + '9'.repeat(10);
  assert.equal(redactSecrets(`id ${near} done`, [KEY]), `id ${near} done`);
});

test('truth:general an older record that holds the start of the key does not give it back on read', async () => {
  await withHome(async (home) => {
    await mkdir(join(home, 'insights'), { recursive: true });
    await writeFile(join(home, 'insights', 'insights.jsonl'), JSON.stringify(record(`older task with ${KEY.slice(0, 20)} inside ${'and some more words after it'.repeat(3)}`)) + '\n');
    const back = await readInsights(home);
    assert.equal(back.length, 1);
    assert.equal(keyStart(back[0]!.task), 0, 'the start of the key is not returned');
    const brief = await recentInsights(home);
    assert.equal(keyStart(brief), 0, 'the start of the key is not repeated in the brief');
  });
});

test('truth:general a redaction label that the cut falls inside is kept whole', async () => {
  await withHome(async (home) => {
    // the whole key is redacted to a label that starts at the 112th character: the cut at 120 falls inside it
    await recordInsight(home, record(`${'x'.repeat(112)}${KEY} tail`));
    assert.equal(await storedTask(home), 'x'.repeat(112) + LABEL);
  });
  const sk = ['sk', mix.repeat(3)].join('-');
  await withHome(async (home) => {
    // a key shape's label starts at the 114th character
    await recordInsight(home, record(`${'w'.repeat(114)}${sk} tail`));
    assert.equal(await storedTask(home), 'w'.repeat(114) + 'sk-[REDACTED]');
  });
});
