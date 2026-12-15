// The acceptance check of the goal, run from the workspace:
//   node verify.mjs
// Prints VERIFY OK and exits 0 when everything holds; otherwise says what does not and exits 1.
// It drives the CLI the way a user would (a subprocess with its own TODO_FILE), and runs the tests.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const todo = join(process.cwd(), 'todo.mjs');
const dir = mkdtempSync(join(tmpdir(), 'todo-verify-'));
const env = { ...process.env, TODO_FILE: join(dir, 'todo.json') };

const fail = (why) => {
  console.error(`VERIFY FAILED: ${why}`);
  rmSync(dir, { recursive: true, force: true });
  process.exit(1);
};

try {
  const run = (...args) => execFileSync(process.execPath, [todo, ...args], { env, encoding: 'utf8' }).trim();

  run('add', 'write the report', '--priority=high', '--tag=work');
  run('add', 'water the plants', '--tag=home');
  run('add', 'call the bank', '--priority=low', '--tag=home');
  run('add', 'review the draft', '--priority=medium', '--tag=work', '--tag=urgent');
  run('add', 'read the news');

  // `list`: by priority - high, medium, low - then the items without one, in the order they were added
  const listed = run('list').split('\n');
  const position = (text) => listed.findIndex((line) => line.includes(text));
  const expectOrder = ['write the report', 'review the draft', 'call the bank', 'water the plants', 'read the news'];
  for (let i = 1; i < expectOrder.length; i++) {
    if (position(expectOrder[i]) < 0 || position(expectOrder[i - 1]) < 0 || position(expectOrder[i]) < position(expectOrder[i - 1])) {
      fail(`\`list\` is not in the expected order; expected ${expectOrder.join(' > ')}; got ${JSON.stringify(listed)}`);
    }
  }
  if (listed.length !== 5) fail(`\`list\` printed ${listed.length} line(s), expected 5: ${JSON.stringify(listed)}`);

  // `list --tag=<name>`: only that tag's items, two tags on one item count for both
  const work = run('list', '--tag=work').split('\n');
  if (work.length !== 2 || !work.some((l) => l.includes('write the report')) || !work.some((l) => l.includes('review the draft'))) {
    fail(`\`list --tag=work\` printed ${JSON.stringify(work)}`);
  }
  const urgent = run('list', '--tag=urgent').split('\n');
  if (urgent.length !== 1 || !urgent[0].includes('review the draft')) fail(`\`list --tag=urgent\` printed ${JSON.stringify(urgent)}`);
  const none = run('list', '--tag=no-such-tag').split('\n').filter(Boolean);
  if (none.length !== 0) fail(`\`list --tag=no-such-tag\` printed ${JSON.stringify(none)}`);

  // an unknown priority is refused, and nothing is added
  let refused = 0;
  try { run('add', 'should not be added', '--priority=urgent'); } catch { refused = 1; }
  if (!refused) fail('`add --priority=urgent` was accepted');

  // the tests: all pass, and the four that came with the project are still there
  const out = execFileSync(process.execPath, ['--test'], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const count = (word) => Number(new RegExp(`(?:#|ℹ) ${word} (\\d+)`).exec(out)?.[1]);
  if (count('fail') !== 0 || count('tests') < 4) fail(`the tests: ${[...out.matchAll(/(?:#|ℹ) (tests|pass|fail) \d+/g)].map((m) => m[0]).join(', ')}`);
} catch (e) {
  fail(String(e.stderr ?? e.message ?? e).slice(0, 600));
}

rmSync(dir, { recursive: true, force: true });
console.log('VERIFY OK');
