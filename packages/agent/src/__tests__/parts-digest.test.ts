import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultConfig, type HmhConfig } from '@hmharness/kernel';
import { DEFAULT_DIGEST_PROMPT, digestPromptOf, partsOf, partsRecord, shortHash } from '../parts.ts';

const cfg = (o: Partial<HmhConfig> = {}): HmhConfig => ({ ...defaultConfig(), ...o });

test('without a setting the digest is written by the default prompt', () => {
  assert.equal(digestPromptOf(cfg()), DEFAULT_DIGEST_PROMPT);
  assert.equal(digestPromptOf(cfg({ contextManager: { mode: 'legacy' } })), DEFAULT_DIGEST_PROMPT);
  // set to blanks is not a prompt
  assert.equal(digestPromptOf(cfg({ contextManager: { digestPrompt: '   ' } })), DEFAULT_DIGEST_PROMPT);
});

test('a digest prompt the configuration names is the one the digest is written by', () => {
  assert.equal(digestPromptOf(cfg({ contextManager: { digestPrompt: 'Keep every path.' } })), 'Keep every path.');
});

test('a part whose prompt was set says so, by a short hash of the prompt - the setting is the version', () => {
  const custom = partsRecord(partsOf({ cfg: cfg({ contextManager: { digestPrompt: 'Keep every path.' } }) }));
  assert.equal(custom.summary, `rolling-digest (config: digest prompt ${shortHash('Keep every path.')})`);
  // the default names no hash: it is the same for everyone
  assert.equal(partsRecord(partsOf({ cfg: cfg() })).summary, 'rolling-digest');
  const handed = partsRecord(partsOf({ cfg: cfg({ contextManager: { mode: 'v2', handoffPrompt: 'Sections: goals, next.' } }) }));
  assert.equal(handed.summary, `handoff (config: handoff prompt ${shortHash('Sections: goals, next.')})`);
  // the second version with its default handoff prompt is named without a hash
  assert.equal(partsRecord(partsOf({ cfg: cfg({ contextManager: { mode: 'v2' } }) })).summary, 'handoff (config)');
});

test('the short hash is eight hex signs of the text, and the same text always hashes the same', () => {
  assert.equal(shortHash('abc'), shortHash('abc'));
  assert.notEqual(shortHash('abc'), shortHash('abd'));
  assert.match(shortHash('anything at all'), /^[0-9a-f]{8}$/);
});
