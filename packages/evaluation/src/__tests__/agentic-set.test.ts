/**
 * Is a task set what it says it is (agentic-set.ts): its shape, and the
 * provenance of every workspace and reference file against the history it
 * names. The repository read here is made for the test - two commits, three
 * files - so that a reading can be turned wrong on purpose and the checker
 * seen to say so. The repository's own task set is read for shape at the end.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkProvenance, checkSetShape, fixCommitOf, type GitBlob } from '../agentic-set.ts';
import { listAgenticTasks, loadAgenticTask } from '../agentic-task.ts';

type Fixture = {
  root: string;
  /** the task set: one directory, `task` */
  set: string;
  task: string;
  fix: string;
  blob: GitBlob;
  /** write a file of the task over */
  edit(rel: string, text: string): Promise<void>;
  meta(): Promise<Record<string, unknown>>;
};

async function withFixture(run: (f: Fixture) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'hmh-set-'));
  const repo = join(root, 'repo');
  const set = join(root, 'tasks');
  const task = join(set, 'one');
  try {
    await mkdir(repo, { recursive: true });
    // a repository of the test's own: no configuration of the machine, no line-ending conversion
    const env = { ...process.env, GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'test', GIT_COMMITTER_EMAIL: 'test@example.invalid', GIT_CONFIG_GLOBAL: join(root, 'no-global-config'), GIT_CONFIG_SYSTEM: join(root, 'no-system-config') };
    const g = (args: string[]): string => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    g(['init', '-q']);
    g(['config', 'core.autocrlf', 'false']);
    await mkdir(join(repo, 'src'));
    await mkdir(join(repo, 'cases'));
    await writeFile(join(repo, 'src', 'a.ts'), 'export const a = 1; // the defect\n');
    await writeFile(join(repo, 'src', 'a.test.ts'), "import test from 'node:test';\ntest('sees one', () => {});\n");
    await writeFile(join(repo, 'cases', 'one.txt'), 'a case\n');
    g(['add', '-A']);
    g(['commit', '-q', '-m', 'the defect']);
    await writeFile(join(repo, 'src', 'a.ts'), 'export const a = 2; // the fix\n');
    // a file the fix adds below the cases: at the fix commit only
    await mkdir(join(repo, 'cases', 'sub'));
    await writeFile(join(repo, 'cases', 'sub', 'one.txt'), 'a case the fix added\n');
    g(['add', '-A']);
    g(['commit', '-q', '-m', 'the fix']);
    const fix = g(['rev-parse', 'HEAD']);
    const blob: GitBlob = (spec) => {
      try {
        return execFileSync('git', ['cat-file', 'blob', spec], { cwd: repo, env, maxBuffer: 1 << 20, stdio: ['ignore', 'pipe', 'ignore'] });
      } catch {
        return null;
      }
    };
    // the instrument's own control: the reader reads, and says null for what is not there
    assert.equal(blob(`${fix}^:src/a.ts`)?.toString(), 'export const a = 1; // the defect\n');
    assert.equal(blob(`${fix}:src/a.ts`)?.toString(), 'export const a = 2; // the fix\n');
    assert.equal(blob('0000000:src/a.ts'), null);
    assert.equal(blob(`${fix}:src/nothing.ts`), null);

    // one whole task: the workspace from the parent of the fix, the reference from the
    // fix, one file from a folder that task.json names, and the task's own three texts
    const put = async (rel: string, data: Buffer | string): Promise<void> => {
      await mkdir(dirname(join(task, rel)), { recursive: true });
      await writeFile(join(task, rel), data);
    };
    const meta = { id: 'one', source: `real defect, fixed by commit ${fix} (PR #1)`, visibleTests: ['src/a.test.ts'], truthTests: ['src/a.truth.test.ts'], provenance: { 'cases/': `${fix}^:cases/` } };
    await put('task.json', JSON.stringify(meta) + '\n');
    await put('task.md', 'a is wrong; fix it\n');
    await put('ws/src/a.ts', blob(`${fix}^:src/a.ts`)!);
    await put('ws/src/a.test.ts', blob(`${fix}^:src/a.test.ts`)!);
    await put('ws/cases/one.txt', blob(`${fix}^:cases/one.txt`)!);
    await put('truth/src/a.truth.test.ts', "import test from 'node:test';\ntest('truth:repro', () => {});\n");
    await put('reference/src/a.ts', blob(`${fix}:src/a.ts`)!);
    await put('reference-alt/src/a.ts', 'export const a = 1 + 1;\n');
    await run({
      root,
      set,
      task,
      fix,
      blob,
      edit: async (rel, text) => {
        // a file in a folder that is not there yet is put in with its folder
        await mkdir(dirname(join(task, rel)), { recursive: true });
        await writeFile(join(task, rel), text);
      },
      meta: async () => JSON.parse(await readFile(join(task, 'task.json'), 'utf8')) as Record<string, unknown>,
    });
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10 });
  }
}
const say = (f: Fixture, what: string) => `${f.task}: ${what}`;

test('fixCommitOf: the commit a source names, and nothing when it names none', async () => {
  await withFixture(async ({ fix }) => {
    assert.equal(fixCommitOf(`real defect, fixed by commit ${fix} (PR #1)`), fix);
    assert.equal(fixCommitOf('written for the evaluation'), null);
    assert.equal(fixCommitOf(undefined), null);
  });
});

test('a whole task from a real fix: no problem of shape, none of provenance', async () => {
  await withFixture(async (f) => {
    assert.equal((await loadAgenticTask(f.task)).meta.provenance?.['cases/'], `${f.fix}^:cases/`, 'provenance is carried by the loaded task');
    assert.deepEqual(await checkSetShape(f.set, 1), []);
    assert.deepEqual(await checkProvenance(f.set, f.blob), []);
  });
});

test("a workspace file that is not the file of the fix commit's parent is named, with where it should come from", async () => {
  await withFixture(async (f) => {
    await f.edit('ws/src/a.ts', 'export const a = 1; // the defect, edited by accident\n');
    assert.deepEqual(await checkSetShape(f.set, 1), [], 'the shape reading does not look at bytes');
    assert.deepEqual(await checkProvenance(f.set, f.blob), [say(f, `ws/src/a.ts is not the file at ${f.fix}^:src/a.ts`)]);
  });
});

test('a reference that is not the file of the fix commit is named', async () => {
  await withFixture(async (f) => {
    await f.edit('reference/src/a.ts', 'export const a = 3;\n');
    assert.deepEqual(await checkProvenance(f.set, f.blob), [say(f, `reference/src/a.ts is not the file at ${f.fix}:src/a.ts`)]);
  });
});

test('a file from a folder task.json names is read from that folder; a folder that is not there is said so', async () => {
  await withFixture(async (f) => {
    await f.edit('ws/cases/one.txt', 'another case\n');
    assert.deepEqual(await checkProvenance(f.set, f.blob), [say(f, `ws/cases/one.txt is not the file at ${f.fix}^:cases/one.txt`)]);
  });
  await withFixture(async (f) => {
    await f.edit('task.json', JSON.stringify({ ...(await f.meta()), provenance: { 'cases/': 'deadbee:cases/' } }) + '\n');
    assert.deepEqual(await checkProvenance(f.set, f.blob), [say(f, 'ws/cases/one.txt has no counterpart at deadbee:cases/one.txt in the repository\'s history')]);
  });
  // one file may be named on its own, and that reading wins over the same path at the parent
  await withFixture(async (f) => {
    // the fix's own bytes, not typed by hand: what is typed is compared byte for byte
    await f.edit('ws/src/a.ts', f.blob(`${f.fix}:src/a.ts`)!.toString());
    assert.equal((await checkProvenance(f.set, f.blob)).length, 1, 'the file of the fix is not the file of its parent');
    const meta = await f.meta();
    await f.edit('task.json', JSON.stringify({ ...meta, provenance: { ...(meta.provenance as object), 'src/a.ts': `${f.fix}:src/a.ts` } }) + '\n');
    assert.deepEqual(await checkProvenance(f.set, f.blob), []);
  });
});

test('the shape reading: what a task set lacks, each lack a line', async () => {
  await withFixture(async (f) => {
    assert.deepEqual(await checkSetShape(f.set, 15), ['the set holds 1 task(s); at least 15 are asked for']);
    assert.deepEqual(await checkSetShape(join(f.set, 'nowhere'), 0), [], 'an empty place holds no problem above zero');
  });
  await withFixture(async (f) => {
    await rm(join(f.task, 'reference-alt'), { recursive: true, force: true });
    await rm(join(f.task, 'reference'), { recursive: true, force: true });
    assert.deepEqual(await checkSetShape(f.set, 1), [say(f, 'reference/ holds no file: the reference solution is missing'), say(f, 'reference-alt/ holds no file: the alternate solution is missing (the protocol\'s fourth control)')]);
  });
  await withFixture(async (f) => {
    await f.edit('task.json', JSON.stringify({ ...(await f.meta()), id: 'two', source: 'made up for a test' }) + '\n');
    await f.edit('task.md', '  \n');
    assert.deepEqual((await checkSetShape(f.set, 1)).map((p) => p.slice(f.task.length + 2)), [
      'its id "two" is not its directory name "one"',
      'its source does not name the fix commit ("... fixed by commit <sha> ...")',
      'task.md says nothing',
    ]);
    // with no commit to read against, the provenance reading has nothing to say
    assert.deepEqual(await checkProvenance(f.set, () => null), []);
  });
  await withFixture(async (f) => {
    await f.edit('task.json', '{ not json');
    const shape = await checkSetShape(f.set, 1);
    assert.equal(shape.length, 1);
    assert.match(shape[0]!, /no readable task\.json/);
    assert.deepEqual(await checkProvenance(f.set, f.blob), shape, 'a task that does not load is named the same way by both');
  });
  await withFixture(async (f) => {
    await rm(join(f.task, 'ws'), { recursive: true, force: true });
    // the loader says first that the tests are not in ws/; a set is read through it
    assert.equal((await checkSetShape(f.set, 1)).length, 1);
    assert.match((await checkSetShape(f.set, 1))[0]!, /no ws\/ directory/);
  });
});

test('of two folders a provenance names, the longer one wins for the file under it', async () => {
  await withFixture(async (f) => {
    const meta = await f.meta();
    await f.edit('ws/cases/sub/one.txt', f.blob(`${f.fix}:cases/sub/one.txt`)!.toString());
    // cases/ is read from the parent of the fix, cases/sub/ from the fix: both hold
    await f.edit('task.json', JSON.stringify({ ...meta, provenance: { 'cases/': `${f.fix}^:cases/`, 'cases/sub/': `${f.fix}:cases/sub/` } }) + '\n');
    assert.deepEqual(await checkProvenance(f.set, f.blob), []);
    // named by the outer folder only, the file is looked for where it never was
    await f.edit('task.json', JSON.stringify({ ...meta }) + '\n');
    assert.deepEqual(await checkProvenance(f.set, f.blob), [say(f, `ws/cases/sub/one.txt has no counterpart at ${f.fix}^:cases/sub/one.txt in the repository's history`)]);
  });
});

test('a workspace that holds nothing at all is whole for the loader and named by the shape reading', async () => {
  await withFixture(async (f) => {
    await rm(join(f.task, 'ws'), { recursive: true, force: true });
    await mkdir(join(f.task, 'ws'));
    await f.edit('task.json', JSON.stringify({ ...(await f.meta()), visibleTests: [] }) + '\n');
    assert.doesNotReject(loadAgenticTask(f.task), 'no visible test to be missing: the loader has nothing to say');
    assert.deepEqual(await checkSetShape(f.set, 1), [say(f, 'ws/ holds no file')]);
    assert.deepEqual(await checkProvenance(f.set, f.blob), [], 'nothing under ws/, the reference as it should be');
  });
});

test('the same id on two tasks is said, and so is the directory it does not name', async () => {
  await withFixture(async (f) => {
    await cp(f.task, join(f.set, 'one-copy'), { recursive: true });
    const problems = (await checkSetShape(f.set, 2)).map((p) => p.replace(join(f.set, 'one-copy'), '<one-copy>'));
    assert.deepEqual(problems, ['<one-copy>: its id "one" is not its directory name "one-copy"', '<one-copy>: the id "one" is already used by another task']);
  });
});

test('a provenance that is not a mapping of paths to "<rev>:<path>" is refused when the task is loaded', async () => {
  await withFixture(async (f) => {
    const meta = await f.meta();
    for (const bad of ['cases/', ['abc1234:x'], { 'cases/': 'no-revision-here' }, { '../out/': 'abc1234:x' }, { 'cases/': 7 }, { 'cases/': 'abc1234' }]) {
      await f.edit('task.json', JSON.stringify({ ...meta, provenance: bad }) + '\n');
      await assert.rejects(loadAgenticTask(f.task), /provenance must map workspace paths/);
    }
    await f.edit('task.json', JSON.stringify({ ...meta, provenance: {} }) + '\n');
    assert.equal((await loadAgenticTask(f.task)).meta.provenance, undefined, 'nothing mapped is nothing carried');
  });
});

test("the repository's own task set has its shape: at least fifteen whole tasks", async (t) => {
  const own = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', 'tasks', 'agentic');
  if (!existsSync(own)) return t.skip('no task set next to this package (a published package has none)');
  assert.deepEqual(await checkSetShape(own), []);
  assert.ok((await listAgenticTasks(own)).length >= 15);
});
