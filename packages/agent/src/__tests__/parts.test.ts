import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultConfig, type HmhConfig } from '@hmharness/kernel';
import { partsOf, partsRecord } from '../parts.ts';

const cfg = (o: Partial<HmhConfig> = {}): HmhConfig => ({ ...defaultConfig(), ...o });

test('a run started with nothing named runs every part as its default', () => {
  assert.deepEqual(partsOf({ cfg: cfg() }), [
    { role: 'context', name: 'prune', source: 'default' },
    { role: 'summary', name: 'rolling-digest', source: 'default' },
    { role: 'verification', name: 'ask', source: 'default' },
    { role: 'limits', name: 'no-turn-cap', source: 'default' },
  ]);
});

test("the second context manager brings its own summary, and both are the configuration's", () => {
  assert.deepEqual(partsRecord(partsOf({ cfg: cfg({ contextManager: { mode: 'v2' } }) })), { context: 'v2 (config)', summary: 'handoff (config)', verification: 'ask', limits: 'no-turn-cap' });
});

test("a mode named as legacy is still the prune, and is named as the configuration's", () => {
  assert.deepEqual(partsRecord(partsOf({ cfg: cfg({ contextManager: { mode: 'legacy' } }) })), { context: 'prune (config)', summary: 'rolling-digest', verification: 'ask', limits: 'no-turn-cap' });
});

test("approval: the configuration's auto, then the caller's grant, then asking", () => {
  assert.equal(partsRecord(partsOf({ cfg: cfg({ approval: 'auto' }), yes: true })).verification, 'auto (config)');
  assert.equal(partsRecord(partsOf({ cfg: cfg(), yes: true })).verification, 'yes (caller)');
  assert.equal(partsRecord(partsOf({ cfg: cfg(), yes: false })).verification, 'ask');
});

test("a cap the caller named is the caller's; none is named as none", () => {
  assert.equal(partsRecord(partsOf({ cfg: cfg(), maxTurns: 20 })).limits, 'max-turns (caller: 20)');
  // the configuration's own maxTurns is a checkpoint for a session, not a cap on a run
  assert.equal(partsRecord(partsOf({ cfg: cfg() })).limits, 'no-turn-cap');
});

test('the record keeps the roles in the order of the catalogue', () => {
  assert.deepEqual(Object.keys(partsRecord(partsOf({ cfg: cfg() }))), ['context', 'summary', 'verification', 'limits']);
});
