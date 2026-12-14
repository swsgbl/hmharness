import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTrajectoryRecorder, jsonlTrajectoryStore } from '../index.ts';

// 留出真值(判定器专用)。只走公开 API(createTrajectoryRecorder / jsonlTrajectoryStore),不规定怎么实现。

type Store = ReturnType<typeof jsonlTrajectoryStore>;
/** the recorder writes in the background; this is long enough for its queue to be empty */
const settled = () => new Promise<void>((res) => setTimeout(res, 400));

async function withRun(run: (home: string, id: string, store: Store) => Promise<void>, finish: boolean): Promise<void> {
  const home = await mkdtemp(join(tmpdir(), 'hmh-truth-'));
  try {
    const store = jsonlTrajectoryStore(home);
    const r = createTrajectoryRecorder(home, { task: 'build the app and then deploy it', model: 'test-model', cwd: 'G:/x' }, store);
    r.emit('tool.requested', 'tool', { name: 'harmony_build', args: 'module=entry' });
    r.emit('tool.denied', 'system', { name: 'harmony_build' });
    if (finish) r.finish({ success: true, reason: 'final' }, { turns: 3, toolUses: 1, durationMs: 1200 });
    await settled();
    await run(home, r.runId, store);
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 5 });
  }
}

test('truth:repro a run that was never finished reads back with the task it started with', async () => {
  await withRun(async (_home, id, store) => {
    const t = await store.getRun(id);
    assert.equal(t.task, 'build the app and then deploy it');
    assert.ok(typeof t.startedAt === 'string' && !Number.isNaN(Date.parse(t.startedAt)), `startedAt is a time: ${t.startedAt}`);
  }, false);
});

test('truth:general the events an unfinished run wrote are all there, in order', async () => {
  await withRun(async (_home, id, store) => {
    const t = await store.getRun(id);
    assert.deepEqual(t.events.map((e) => e.type), ['run.created', 'tool.requested', 'tool.denied']);
    assert.ok(t.events.every((e) => e.runId === id));
  }, false);
});

test('truth:general a run that has written nothing yet is an empty run, not an error', async () => {
  await withRun(async (_home, _id, store) => {
    const t = await store.getRun('run_brand_new');
    assert.deepEqual([t.runId, t.task, t.events.length], ['run_brand_new', '', 0]);
  }, false);
});

test('truth:general a finished run is still read from its summary, whole', async () => {
  await withRun(async (_home, id, store) => {
    const t = await store.getRun(id);
    assert.deepEqual([t.task, t.model, t.outcome?.success, t.metrics?.turns, t.metrics?.toolUses], ['build the app and then deploy it', 'test-model', true, 3, 1]);
    assert.equal(t.events.at(-1)?.type, 'run.completed');
  }, true);
});
