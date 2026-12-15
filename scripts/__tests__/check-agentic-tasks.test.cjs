'use strict';
// scripts/check-agentic-tasks.mts, run the way CI runs it (node --import tsx). The
// guard reads a task set against the history it names, so it is tried on a repository
// and a set made for the test - two merges before the defect, the fix on a branch, the
// merge that brings the fix into the main line as the third pull request, one task -
// where a byte can be changed on purpose, a pull request number written wrong and the
// history taken away (a shallow clone); then on the repository's own set.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const REPO = path.join(__dirname, '..', '..');
const SCRIPT = path.join('scripts', 'check-agentic-tasks.mts');
const OK = 'AGENTIC-TASKS-OK';
const COUNTED = '1 task(s), 3 workspace and reference file(s), each the bytes of the commit it names; each pull request number read against the merges';
const MERGE_3 = 'Merge pull request #3 from test/fix-a';

/** A repository and one whole task beside it. The repository: two pull requests
 *  merged, then a defect, the fix on a branch, and a merge that brings the fix into
 *  the main line as "pull request #3". The task: the workspace from the parent of
 *  the fix, the reference from the fix.
 *  `direct`: the fix sits on the main line itself and a later branch is merged after
 *  it as "pull request #4" - no pull request brought the fix in. */
function fixture({ direct = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hmh-agentic-guard-'));
  const repo = path.join(root, 'repo');
  const set = path.join(root, 'tasks');
  const task = path.join(set, 'one');
  const remove = () => fs.rmSync(root, { recursive: true, force: true, maxRetries: 10 });
  // a repository of the test's own: no configuration of the machine, no line-ending conversion
  const env = { ...process.env, GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'test', GIT_COMMITTER_EMAIL: 'test@example.invalid', GIT_CONFIG_GLOBAL: path.join(root, 'no-global-config'), GIT_CONFIG_SYSTEM: path.join(root, 'no-system-config') };
  const g = (args, cwd = repo) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const bytes = (spec) => execFileSync('git', ['cat-file', 'blob', spec], { cwd: repo, env });
  const write = (rel, text) => fs.writeFileSync(path.join(repo, rel), text);
  const commit = (message) => {
    g(['add', '-A']);
    g(['commit', '-q', '-m', message]);
  };
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  g(['init', '-q', '-b', 'main']);
  g(['config', 'core.autocrlf', 'false']);
  write('src/a.ts', 'export const a = 0; // before the defect\n');
  write('src/a.test.ts', "import test from 'node:test';\ntest('sees one', () => {});\n");
  commit('the start');
  // two pull requests merged before the defect: the fix's is the third merge, not the first
  for (const [n, name] of [[1, 'one'], [2, 'two']]) {
    g(['checkout', '-q', '-b', `pr/${name}`]);
    write(`${name}.txt`, `change ${n}\n`);
    commit(`change ${n}`);
    g(['checkout', '-q', 'main']);
    g(['merge', '-q', '--no-ff', `pr/${name}`, '-m', `Merge pull request #${n} from test/${name}`]);
  }
  write('src/a.ts', 'export const a = 1; // the defect\n');
  commit('the defect');
  if (!direct) g(['checkout', '-q', '-b', 'fix/a']);
  write('src/a.ts', 'export const a = 2; // the fix\n');
  commit('the fix');
  const fix = g(['rev-parse', 'HEAD']);
  if (direct) {
    g(['checkout', '-q', '-b', 'side']);
    write('side.txt', 'another change\n');
    commit('a change on a branch');
    g(['checkout', '-q', 'main']);
    g(['merge', '-q', '--no-ff', 'side', '-m', 'Merge pull request #4 from test/side']);
  } else {
    g(['checkout', '-q', 'main']);
    g(['merge', '-q', '--no-ff', 'fix/a', '-m', MERGE_3]);
  }
  // the instrument: the main line is checked out, the parent of the fix is where the
  // workspace is read from, and three merges stand on the main line - in the direct
  // case the last of them (#4) holds the fix on its first-parent side already
  assert.equal(g(['rev-parse', '--abbrev-ref', 'HEAD']), 'main');
  assert.equal(g(['rev-parse', `${fix}^`]), g(['rev-parse', direct ? 'main~2' : 'main~1']));
  assert.equal(g(['rev-list', '--first-parent', '--merges', 'HEAD']).split('\n').length, 3);

  const put = (rel, data) => {
    fs.mkdirSync(path.dirname(path.join(task, rel)), { recursive: true });
    fs.writeFileSync(path.join(task, rel), data);
  };
  const meta = { id: 'one', source: `real defect, fixed by commit ${fix} (PR #${direct ? 1 : 3})`, visibleTests: ['src/a.test.ts'], truthTests: ['src/a.truth.test.ts'] };
  put('task.json', JSON.stringify(meta) + '\n');
  put('task.md', 'a is wrong; fix it\n');
  put('ws/src/a.ts', bytes(`${fix}^:src/a.ts`));
  put('ws/src/a.test.ts', bytes(`${fix}^:src/a.test.ts`));
  put('truth/src/a.truth.test.ts', "import test from 'node:test';\ntest('truth: sees one', () => {});\n");
  put('reference/src/a.ts', bytes(`${fix}:src/a.ts`));
  put('reference-alt/src/a.ts', 'export const a = 1 + 1;\n');
  return {
    root, repo, set, task, fix, remove, env, g,
    /** the task's task.json, written over with what `change` returns */
    edit: (change) => put('task.json', JSON.stringify(change(JSON.parse(fs.readFileSync(path.join(task, 'task.json'), 'utf8')))) + '\n'),
  };
}

/** the guard, as CI runs it */
const run = (args) => {
  const r = spawnSync(process.execPath, ['--import', 'tsx', SCRIPT, ...args], { cwd: REPO, encoding: 'utf8' });
  return { status: r.status, lines: `${r.stdout}${r.stderr}`.split('\n').filter(Boolean) };
};
const last = (r) => r.lines[r.lines.length - 1];
const mine = (f) => ['--repo', f.repo, '--min', '1', f.set];
const failed = (n) => `AGENTIC-TASKS-FAILED ${n} problem(s)`;

test("the repository's own task set passes, as CI runs it", (t) => {
  if (!fs.existsSync(path.join(REPO, 'tasks', 'agentic'))) return t.skip('no task set in this checkout (a published package has none)');
  const r = run(['tasks/agentic']);
  assert.equal(r.status, 0, r.lines.join('\n'));
  assert.equal(last(r), OK);
  // fifteen as frozen on 2026-12-14, nine added on 2026-12-15 (protocol v2)
  assert.match(r.lines[0], /^tasks\/agentic: 24 task\(s\), \d+ workspace and reference file\(s\), each the bytes of the commit it names; each pull request number read against the merges$/);
});

test('a whole task read against its history: exit 0, one line of counts and the OK line', () => {
  const f = fixture();
  try {
    // the set first, last and by name: whichever way it is given, that set is the one read
    // (2026-12-14: given last it was passed over and the default set was read instead)
    for (const args of [[f.set, ...mine(f)], [...mine(f), f.set], [...mine(f), '--set', f.set]]) {
      const r = run(args);
      assert.deepEqual(r.lines, [`${f.set}: ${COUNTED}`, OK], args.join(' '));
      assert.equal(r.status, 0);
    }
  } finally {
    f.remove();
  }
});

test('one byte added to a workspace file, or to the reference: exit 1, that file named with the commit it should be', () => {
  for (const [side, rev] of [['ws', '^'], ['reference', '']]) {
    const f = fixture();
    try {
      const file = path.join(f.task, side, 'src', 'a.ts');
      const original = fs.readFileSync(file);
      fs.writeFileSync(file, Buffer.concat([original, Buffer.from('\n')]));
      const r = run(mine(f));
      assert.equal(r.status, 1, `${side}: ${r.lines.join('\n')}`);
      assert.deepEqual(r.lines, [`PROVENANCE ${f.task}: ${side}/src/a.ts is not the file at ${f.fix}${rev}:src/a.ts`, failed(1)]);
    } finally {
      f.remove();
    }
  }
});

test('a task that does not load is named once, by the shape reading alone', () => {
  const f = fixture();
  try {
    fs.writeFileSync(path.join(f.task, 'task.json'), '{ not json');
    const r = run(mine(f));
    assert.equal(r.status, 1, r.lines.join('\n'));
    assert.deepEqual(r.lines, [`SHAPE ${f.task}: no readable task.json`, failed(1)]);
  } finally {
    f.remove();
  }
});

test('the pull request a source names is the one whose merge brought the fix in: a wrong number is named, no number is not asked', () => {
  const f = fixture();
  try {
    const read = (source) => {
      f.edit((m) => ({ ...m, source }));
      return run(mine(f));
    };
    // a real pull request of this history, and one merged before the fix: not the one
    const earlier = read(`real defect, fixed by commit ${f.fix} (PR #2)`);
    assert.deepEqual(earlier.lines, [`SOURCE ${f.task}: its source says PR #2; the merge that brought ${f.fix} into the main line is "${MERGE_3}"`, failed(1)]);
    assert.equal(earlier.status, 1);
    // names no number: nothing to read it against
    const bare = read(`real defect, fixed by commit ${f.fix}`);
    assert.deepEqual(bare.lines, [`${f.set}: ${COUNTED}`, OK]);
  } finally {
    f.remove();
  }
  // the fix on the main line itself, a later branch merged after it: no merge brought it
  const d = fixture({ direct: true });
  try {
    const r = run(mine(d));
    assert.deepEqual(r.lines, [`SOURCE ${d.task}: its source says PR #1; the merge that brought ${d.fix} into the main line is none`, failed(1)]);
    assert.equal(r.status, 1);
    d.edit((m) => ({ ...m, source: `real defect, fixed by commit ${d.fix} (on the main line directly; no pull request)` }));
    assert.deepEqual(run(mine(d)).lines, [`${d.set}: ${COUNTED}`, OK]);
  } finally {
    d.remove();
  }
});

test('a history without the commits the set names says so (exit 2) and calls no file wrong', () => {
  const f = fixture();
  try {
    // a shallow clone holds the last merge and neither the fix nor the commit before it
    const clone = path.join(f.root, 'clone');
    f.g(['clone', '-q', '--depth', '1', '--no-local', f.repo, clone], f.root);
    assert.equal(f.g(['rev-parse', '--is-shallow-repository'], clone), 'true');
    const r = run(['--repo', clone, '--min', '1', f.set]);
    assert.equal(r.status, 2, r.lines.join('\n'));
    assert.equal(r.lines.length, 3, r.lines.join('\n'));
    assert.equal(r.lines[0], `HISTORY-MISSING commit ${f.fix}, named by ${f.task}, is not in this clone (a shallow clone? git fetch --unshallow)`);
    assert.equal(r.lines[1], `HISTORY-MISSING commit ${f.fix}^, named by ${f.task}, is not in this clone (a shallow clone? git fetch --unshallow)`);
    assert.equal(last(r), 'AGENTIC-TASKS-NOT-READ 2 commit(s) the set names are not here');
  } finally {
    f.remove();
  }
});

test('too few tasks is a shape problem; a set that is not there is a set with no task', () => {
  const f = fixture();
  try {
    const few = run(['--repo', f.repo, '--min', '2', f.set]);
    assert.equal(few.status, 1, few.lines.join('\n'));
    assert.deepEqual(few.lines, ['SHAPE the set holds 1 task(s); at least 2 are asked for', failed(1)]);
  } finally {
    f.remove();
  }
  const nowhere = run(['--repo', REPO, 'tasks/nowhere']);
  assert.equal(nowhere.status, 1, nowhere.lines.join('\n'));
  assert.equal(nowhere.lines[0], 'SHAPE the set holds 0 task(s); at least 15 are asked for');
});
