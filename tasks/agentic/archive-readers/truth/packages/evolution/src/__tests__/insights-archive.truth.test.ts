import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readInsights, recentInsights, retrieveInsights } from '../insights.ts';

// 留出真值(判定器专用)。只走公开 API(readInsights / recentInsights / retrieveInsights)。
// 样本都是运行时拼出来的,没有一个是凭据。

const mix = 'a1B2c3D4e5F6g7H8';
/** a key shape every rule knows */
const sk = ['sk', mix.repeat(3)].join('-');
/** a configured credential of a shape no rule knows */
const odd = 'ws_' + 'a1b2c3d4e5f6g7h8'.repeat(2);
const row = (session: string, task: string) => ({ time: '2026-12-05T00:00:00.000Z', session, task, outcome: 'ok', turns: 3, toolUses: 2, toolsUsed: ['read_file', 'edit_file'] });

async function withArchive(run: (home: string) => Promise<void>): Promise<void> {
  const home = await mkdtemp(join(tmpdir(), 'hmh-truth-'));
  try {
    await writeFile(join(home, 'config.json'), JSON.stringify({ providers: { x: { apiKey: odd } } }));
    await mkdir(join(home, 'insights'), { recursive: true });
    await writeFile(
      join(home, 'insights', 'insights.jsonl'),
      [JSON.stringify(row('old-1', `older row that carries ${odd} and ${sk} in it`)), '{not json at all', JSON.stringify(row('new-2', 'a clean row about building the app')), ''].join('\n'),
      'utf8',
    );
    await run(home);
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 5 });
  }
}
const holds = (text: string) => text.includes(odd) || text.includes(sk);

test('truth:repro a row written before redaction existed is returned with the key removed', async () => {
  await withArchive(async (home) => {
    // the control: the archive on disk carries both
    assert.ok(holds(await readFile(join(home, 'insights', 'insights.jsonl'), 'utf8')));
    const rows = await readInsights(home);
    assert.equal(rows.length, 2, 'the corrupt line is skipped');
    assert.deepEqual(rows[0], { ...row('old-1', 'older row that carries [REDACTED:key] and sk-[REDACTED] in it') });
    assert.deepEqual(rows[1], row('new-2', 'a clean row about building the app'));
  });
});

test('truth:general nothing any reader of the archive returns holds the key', async () => {
  await withArchive(async (home) => {
    for (const text of [JSON.stringify(await readInsights(home)), await recentInsights(home), await retrieveInsights(home, 'building the app')]) {
      assert.ok(!holds(text), text);
    }
    assert.ok((await recentInsights(home)).includes('building the app'), 'the brief still says what the row is about');
  });
});

test('truth:general the limit is kept: the newest rows, up to it', async () => {
  await withArchive(async (home) => {
    const last = await readInsights(home, 1);
    assert.deepEqual(last.map((r) => r.session), ['new-2']);
    assert.deepEqual((await readInsights(home)).map((r) => r.session), ['old-1', 'new-2']);
  });
});
