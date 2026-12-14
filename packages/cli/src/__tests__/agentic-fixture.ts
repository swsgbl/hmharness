/**
 * A task the controls accept, for tests that run the real controls, the real
 * driver or the real command line. `greet("a")` must be `"Hello a"`: the
 * starting workspace greets with a comma, so it fails the truth test and
 * passes the visible one; both references pass both.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const BROKEN = "export const greet = (n) => 'Hello, ' + n;\n";
export const FIXED = "export const greet = (n) => 'Hello ' + n;\n";
export const ALTERNATE = 'export const greet = (n) => `Hello ${n}`;\n';
export const VISIBLE = "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { greet } from './greet.mjs';\ntest('visible: greets by name', () => assert.ok(greet('a').startsWith('Hello')));\n";
export const TRUTH = "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { greet } from './greet.mjs';\ntest('truth: a space, not a comma', () => assert.equal(greet('a'), 'Hello a'));\n";

/** Write the task `id` under `parent` and return its directory. */
export function validTask(parent: string, id: string): string {
  const dir = join(parent, id);
  for (const d of ['ws', 'truth', 'reference', 'reference-alt']) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(dir, 'task.json'), JSON.stringify({ id, visibleTests: ['greet.test.mjs'], truthTests: ['truth.test.mjs'], timeoutMs: 20_000 }));
  writeFileSync(join(dir, 'task.md'), 'Greet without the comma: greet("a") must be "Hello a".\n');
  writeFileSync(join(dir, 'ws', 'greet.mjs'), BROKEN);
  writeFileSync(join(dir, 'ws', 'greet.test.mjs'), VISIBLE);
  writeFileSync(join(dir, 'truth', 'truth.test.mjs'), TRUTH);
  writeFileSync(join(dir, 'reference', 'greet.mjs'), FIXED);
  writeFileSync(join(dir, 'reference-alt', 'greet.mjs'), ALTERNATE);
  return dir;
}
