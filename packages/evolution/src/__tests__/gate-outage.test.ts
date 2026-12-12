import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { baselineOutage, median, readBaselineHistory, runInterrupted } from '../gate-outage.ts';

const STEADY = [0.9, 0.89, 0.92, 0.91, 0.88];

test('median: odd, even and empty', () => {
  assert.equal(median([0.3, 0.9, 0.5]), 0.5);
  assert.equal(median([0.9, 0.7, 0.5, 0.3]), 0.6);
  assert.equal(median([]), null);
});

test('runInterrupted: a run that lost cases to a thrown runner is named; one that did not is a measurement', () => {
  assert.equal(runInterrupted({ passRate: 0.5, threw: 3, cases: 92 }), '3 of 92 cases threw while it ran');
  assert.equal(runInterrupted({ passRate: 0.5, threw: 2, cases: 92 }), null);
  // a set smaller than the threshold: every case must have thrown
  assert.equal(runInterrupted({ passRate: 0, threw: 2, cases: 2 }), '2 of 2 cases threw while it ran');
  assert.equal(runInterrupted({ passRate: 0, threw: 1, cases: 2 }), null);
  assert.equal(runInterrupted({ passRate: 0, threw: 0, cases: 0 }), null);
});

test('baselineOutage: a baseline that collapsed against earlier cycles is an outage', () => {
  // the shape of the real run of 2026-11-25: 8.7% against a band near 90%
  assert.equal(baselineOutage({ passRate: 0.087, threw: 0, cases: 92 }, STEADY), 'baseline pass rate 9% is far below the 5 earlier baselines (median 90%)');
  assert.ok(baselineOutage({ passRate: 0.6, threw: 0, cases: 92 }, STEADY), 'a 30-point drop is outside the band');
  assert.equal(baselineOutage({ passRate: 0.7, threw: 0, cases: 92 }, STEADY), null, 'a dip inside the band is a measurement');
  assert.equal(baselineOutage({ passRate: 0.9, threw: 0, cases: 92 }, STEADY), null);
});

test('baselineOutage: without a history to compare with, a weak baseline is taken at face value', () => {
  assert.equal(baselineOutage({ passRate: 0.087, threw: 0, cases: 92 }, []), null);
  assert.equal(baselineOutage({ passRate: 0.087, threw: 0, cases: 92 }, STEADY.slice(0, 4)), null, 'four earlier baselines are not enough');
  assert.equal(baselineOutage({ passRate: 0.087, threw: 0, cases: 92 }, [NaN, 2, -1, 0.5, 0.9]), null, 'only real pass rates count, and one is not a history');
  assert.match(baselineOutage({ passRate: 0.087, threw: 0, cases: 92 }, [NaN, 2, -1, 0.5, 0.9, 0.9, 0.9, 0.9, 0.9]) ?? '', /far below the 6 earlier baselines \(median 90%\)/, 'junk in the log is not a baseline: only the six real rates count');
});

test('baselineOutage: an interrupted baseline is an outage whatever its rate or history', () => {
  assert.match(baselineOutage({ passRate: 1, threw: 3, cases: 92 }, []) ?? '', /threw/);
  assert.match(baselineOutage({ passRate: 0.95, threw: 5, cases: 92 }, STEADY) ?? '', /threw/);
});

test('readBaselineHistory: earlier baselines from the log, newest last, unreadable rows skipped', async () => {
  const home = await mkdtemp(join(tmpdir(), 'hmh-gate-'));
  try {
    assert.deepEqual(await readBaselineHistory(home), [], 'no log yet');
    await mkdir(join(home, 'evolution'), { recursive: true });
    await writeFile(join(home, 'evolution', 'log.jsonl'), [
      JSON.stringify({ time: 't1', outcomes: [{ action: 'rejected', baseline: { passRate: 0.7 } }] }), // older row: the rate sits on an outcome
      'not json',
      JSON.stringify({ time: 't2', baseline: { passRate: 0.9 }, outcomes: [] }),
      JSON.stringify({ time: 't3', baseline: { passRate: 'nope' }, outcomes: [{ baseline: {} }] }),
      JSON.stringify({ time: 't4', outcomes: [] }),
      JSON.stringify({ time: 't5', baseline: { passRate: 0.85 } }),
    ].join('\n') + '\n', 'utf8');
    assert.deepEqual(await readBaselineHistory(home), [0.7, 0.9, 0.85]);
    assert.deepEqual(await readBaselineHistory(home, 2), [0.9, 0.85], 'limited to the most recent');
  } finally { await rm(home, { recursive: true, force: true }); }
});
