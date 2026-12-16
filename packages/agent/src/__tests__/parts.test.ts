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

test('the second context manager with a number of its own is named by the version of its settings: the same numbers the same version, a default number no version, a number out of range the default again', () => {
  const context = (cm: HmhConfig['contextManager']): string => partsRecord(partsOf({ cfg: cfg({ contextManager: cm }) })).context!;
  const wide = context({ mode: 'v2', summarizeChunkChars: 12_000 });
  assert.match(wide, /^v2 \(config: settings [0-9a-f]{8}\)$/);
  // a number written at its default is no number of its own: the version is the same
  assert.equal(context({ mode: 'v2', summarizeChunkChars: 12_000, maxHandoffChars: 8_000 }), wide);
  // another number moved is another version
  assert.notEqual(context({ mode: 'v2', summarizeChunkChars: 6_000, maxHandoffChars: 500 }), wide);
  // the defaults under another name, and a number the manager clamps to its range: no version
  assert.equal(context({ mode: 'v2', summarizeChunkChars: 6_000 }), 'v2 (config)');
  assert.equal(context({ mode: 'v2', summarizeChunkChars: 1 }), 'v2 (config)');
  // two ways of writing one setting: the same version
  assert.equal(context({ mode: 'v2', maxHandoffChars: 500, summarizeChunkChars: 6_000 }), context({ mode: 'v2', maxHandoffChars: 500 }));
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
