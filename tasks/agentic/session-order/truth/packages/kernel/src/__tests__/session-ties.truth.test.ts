import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listSessions } from '../session.ts';

// 留出真值(判定器专用)。只走公开 API(listSessions),不规定怎么实现。

type Page = { items: Array<{ id: string }>; nextCursor: string | null };
const ids = (page: Page) => page.items.map((i) => i.id.slice(-4));
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
/** longer than a clock tick: two files made with this pause have distinct creation times */
const TICK = 25;

async function withHome(run: (home: string) => Promise<void>): Promise<void> {
  const home = await mkdtemp(join(tmpdir(), 'hmh-truth-'));
  try {
    await mkdir(join(home, 'sessions'), { recursive: true });
    await run(home);
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
}
async function write(home: string, id: string, title: string): Promise<string> {
  const file = join(home, 'sessions', `${id}.jsonl`);
  await writeFile(file, JSON.stringify({ t: 'session/start', id, time: '2026-02-03T11:00:00Z', cwd: '/w/x', model: 'm' }) + '\n' + JSON.stringify({ t: 'user', time: 'x', text: title }) + '\n', 'utf8');
  return file;
}
const sameMoment = new Date('2026-07-01T00:00:00Z');

test('truth:repro the very same modification time: the session created later is first, whichever ids they have', async () => {
  await withHome(async (home) => {
    // the older session carries the larger id
    const older = await write(home, '2026-02-03T11-00-00-kkkk', 'older one');
    await pause(TICK);
    const newer = await write(home, '2026-02-03T11-00-00-bbbb', 'newer one');
    assert.notEqual((await stat(older)).birthtimeMs, (await stat(newer)).birthtimeMs, 'distinct creation times on this file system');
    await utimes(older, sameMoment, sameMoment);
    await utimes(newer, sameMoment, sameMoment);
    assert.equal((await stat(older)).mtimeMs, (await stat(newer)).mtimeMs, 'the very same modification time');
    assert.deepEqual(ids(await listSessions(home, { sort: 'updated' })), ['bbbb', 'kkkk']);
    assert.deepEqual(ids(await listSessions(home, { sort: 'created' })), ['bbbb', 'kkkk']);
  });
});

test('truth:general without a tie nothing changes: newest first by the full modification time', async () => {
  await withHome(async (home) => {
    const p = await write(home, '2026-02-03T11-00-00-1111', 'P');
    const q = await write(home, '2026-02-03T11-00-00-2222', 'Q');
    const r = await write(home, '2026-02-03T11-00-00-3333', 'R');
    const at = (s: number) => new Date(Date.parse('2026-07-01T00:00:00Z') + s * 1000);
    await utimes(p, at(50), at(50));
    await utimes(q, at(10), at(10));
    await utimes(r, at(30), at(30));
    assert.deepEqual(ids(await listSessions(home, { sort: 'updated' })), ['1111', '3333', '2222']);
  });
});

test('truth:general "load more" does not skip a session last written in the anchor row\'s own millisecond, a moment earlier', async () => {
  await withHome(async (home) => {
    const a = await write(home, '2026-02-03T11-00-00-aaaa', 'A');
    const b = await write(home, '2026-02-03T11-00-00-bbbb', 'B');
    const d = await write(home, '2026-02-03T11-00-00-dddd', 'D');
    const c = await write(home, '2026-02-03T11-00-00-cccc', 'C');
    // A, B and D were last written inside ONE millisecond, in this order; C a second earlier
    const base = Date.parse('2026-07-01T00:00:00Z') / 1000;
    await utimes(a, base + 0.0008, base + 0.0008);
    await utimes(b, base + 0.0006, base + 0.0006);
    await utimes(d, base + 0.0003, base + 0.0003);
    await utimes(c, base - 2, base - 2);
    const ms = (f: string) => stat(f).then((s) => s.mtimeMs);
    const [ma, mb, md, mc] = await Promise.all([ms(a), ms(b), ms(d), ms(c)]);
    assert.ok(ma > mb && mb > md && md > mc, `${ma} > ${mb} > ${md} > ${mc}`);
    assert.equal(Math.floor(ma), Math.floor(md), 'A, B and D share one millisecond');
    assert.deepEqual(ids(await listSessions(home, { sort: 'updated' })), ['aaaa', 'bbbb', 'dddd', 'cccc']);
    const p1 = await listSessions(home, { sort: 'updated', limit: 2 });
    assert.deepEqual(ids(p1), ['aaaa', 'bbbb']);
    assert.ok(p1.nextCursor, 'there is a next page');
    const p2 = await listSessions(home, { sort: 'updated', limit: 2, cursor: p1.nextCursor! });
    assert.deepEqual(ids(p2), ['dddd', 'cccc'], "the page after B starts with the row in B's own millisecond");
    assert.equal(p2.nextCursor, null);
    // a one-row page in turn: A, then B, then D, then C - no row twice
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 6; page++) {
      const got = await listSessions(home, { sort: 'updated', limit: 1, cursor });
      seen.push(...ids(got));
      cursor = got.nextCursor ?? undefined;
      if (!cursor) break;
    }
    assert.deepEqual(seen, ['aaaa', 'bbbb', 'dddd', 'cccc']);
  });
});

test('truth:general a page after an anchor that was deleted in between still starts in the right place', async () => {
  await withHome(async (home) => {
    const a = await write(home, '2026-02-03T11-00-00-aaaa', 'A');
    const b = await write(home, '2026-02-03T11-00-00-bbbb', 'B');
    const d = await write(home, '2026-02-03T11-00-00-dddd', 'D');
    const at = (s: string) => new Date(`2026-07-01T00:00:${s}Z`);
    await utimes(a, at('07'), at('07'));
    await utimes(b, at('06'), at('06'));
    await utimes(d, at('05'), at('05'));
    const p1 = await listSessions(home, { sort: 'updated', limit: 2 });
    assert.deepEqual(ids(p1), ['aaaa', 'bbbb']);
    await rm(b);
    const p2 = await listSessions(home, { sort: 'updated', limit: 2, cursor: p1.nextCursor! });
    assert.deepEqual(ids(p2), ['dddd'], 'neither the deleted anchor nor anything older than it comes back twice');
    assert.equal(p2.nextCursor, null);
  });
});
