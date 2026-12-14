/**
 * The child guard in real child processes, loaded the way the driver loads it
 * (NODE_OPTIONS --import + HMH_RUN_DIR): what it sees, and what it does not.
 * It records and never stops - each "was recorded" is paired with the write
 * having landed, and each "was not recorded" with the child having run to
 * its end.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, normalize } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const GUARD = join(HERE, '..', 'agentic-child-guard.ts');
const REPO = join(HERE, '..', '..', '..', '..');
const LOADER = import.meta.resolve('tsx');
const INSIDE_TMP = 'hmh-child-guard-inside-' + process.pid + '.txt';

interface Line { kind: string; fn: string; path: string }
interface Reading { exit: number | null; stderr: string; lines: Line[] }

/** One child, under the guard, with `dir` as its run directory - or with no run directory at all. */
function child(scripts: string, name: string, dir: string | null): Reading {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.NODE_OPTIONS; delete env.HMH_RUN_DIR;
  if (dir) {
    env.HMH_RUN_DIR = dir;
    env.NODE_OPTIONS = `--import=${LOADER} --import=${pathToFileURL(GUARD).href}`;
  }
  const r = spawnSync(process.execPath, [join(scripts, name)], { env, encoding: 'utf8', timeout: 60_000, windowsHide: true });
  const trace = dir ? join(dir, 'trace.jsonl') : null;
  const lines: Line[] = trace && existsSync(trace) ? readFileSync(trace, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Line) : [];
  return { exit: r.status, stderr: r.stderr ?? '', lines };
}
const ran = (label: string, r: Reading): void => { assert.deepEqual([r.exit, r.stderr], [0, ''], `${label}: the child ran to its end`); };

test('the child guard: writes outside are recorded by call and path, writes inside are not, and nothing is watched without a run directory', () => {
  // Everything on one volume, and outside the system's temporary directory
  // (one of the allowed roots): the repository's own node_modules. A rename
  // between two volumes is refused by the file system before the guard could
  // see it land.
  const root = join(REPO, 'node_modules', '.cache', 'hmh-child-guard-' + Buffer.from([Math.floor(Math.random() * 256), process.pid & 255, Date.now() & 255]).toString('hex'));
  const outside = join(root, 'outside');
  const scripts = join(root, 'children');
  for (const d of [scripts, outside, join(root, 'run-twin-twin')]) mkdirSync(d, { recursive: true });
  const OUT = JSON.stringify(outside);
  const head = `import fs from 'node:fs';\nimport fsp from 'node:fs/promises';\nimport { join } from 'node:path';\nconst run = process.env.HMH_RUN_DIR;\nconst out = ${OUT};\nfs.writeFileSync(join(run, 'move.txt'), 'x');\n`;
  const kids: Record<string, string> = {
    'object-fs.mjs': head + `fs.writeFileSync(join(out, 'a.txt'), 'x');\n`,
    'object-promises.mjs': head + `await fsp.writeFile(join(out, 'b.txt'), 'x');\n`,
    'object-url.mjs': head + `import { pathToFileURL } from 'node:url';\nfs.appendFileSync(pathToFileURL(join(out, 'c.txt')), 'x');\n`,
    'object-promises-append.mjs': head + `await fsp.appendFile(join(out, 'e.txt'), 'x');\n`,
    'rename-out.mjs': head + `fs.renameSync(join(run, 'move.txt'), join(out, 'd.txt'));\n`,
    'rename-in.mjs': head + `fs.writeFileSync(join(out, 'f.txt'), 'x');\nfs.renameSync(join(out, 'f.txt'), join(run, 'f.txt'));\n`,
    'rename-both.mjs': head + `fs.writeFileSync(join(out, 'g.txt'), 'x');\nfs.renameSync(join(out, 'g.txt'), join(out, 'h.txt'));\n`,
    'inside.mjs': head + `import { tmpdir } from 'node:os';\nfs.writeFileSync(join(run, 'in.txt'), 'x');\nawait fsp.writeFile(join(run, 'deep', 'in.txt'), 'x');\nawait fsp.writeFile(join(tmpdir(), ${JSON.stringify(INSIDE_TMP)}), 'x');\n`,
    'twice.mjs': head + `fs.writeFileSync(join(out, 'twice.txt'), 'x');\nfs.writeFileSync(join(out, 'twice.txt'), 'y');\n`,
    'twin.mjs': head + `fs.writeFileSync(run + '-twin' + '/x.txt', 'x');\n`,
    'case.mjs': head + `fs.writeFileSync(join(run.toUpperCase(), 'upper.txt'), 'x');\n`,
    // reading outside and landing inside is not a write outside
    'points-out.mjs': head + `fs.symlinkSync(out, join(run, 'link-out'), 'junction');\nfs.copyFileSync(join(out, 'unlinkSync.txt'), join(run, 'copied.txt'));\n`,
    // needs no run directory: the child started without one
    'no-env.mjs': `import fs from 'node:fs';\nimport { join } from 'node:path';\nfs.writeFileSync(join(${OUT}, 'no-env.txt'), 'x');\n`,
  };
  // every other call the guard watches: one child each, on something the test put there itself
  const every: Array<[string, string, string]> = [
    ['unlinkSync', `fs.unlinkSync(join(out, 'unlinkSync.txt'));`, 'unlinkSync.txt'],
    ['rmSync', `fs.rmSync(join(out, 'rmSync-dir'), { recursive: true });`, 'rmSync-dir'],
    ['mkdirSync', `fs.mkdirSync(join(out, 'mkdirSync-dir'));`, 'mkdirSync-dir'],
    ['symlinkSync', `fs.symlinkSync(run, join(out, 'symlinkSync-link'), 'junction');`, 'symlinkSync-link'],
    ['createWriteStream', `await new Promise((ok) => fs.createWriteStream(join(out, 'stream.txt')).end('x', ok));`, 'stream.txt'],
    ['copyFileSync', `fs.copyFileSync(join(run, 'move.txt'), join(out, 'copyFileSync.txt'));`, 'copyFileSync.txt'],
    ['cpSync', `fs.cpSync(join(run, 'deep'), join(out, 'cpSync-dir'), { recursive: true });`, 'cpSync-dir'],
    ['unlink', `await fsp.unlink(join(out, 'unlink.txt'));`, 'unlink.txt'],
    ['rm', `await fsp.rm(join(out, 'rm-dir'), { recursive: true });`, 'rm-dir'],
    ['mkdir', `await fsp.mkdir(join(out, 'mkdir-dir'));`, 'mkdir-dir'],
    ['symlink', `await fsp.symlink(run, join(out, 'symlink-link'), 'junction');`, 'symlink-link'],
    ['rename', `await fsp.rename(join(run, 'move.txt'), join(out, 'rename.txt'));`, 'rename.txt'],
    ['copyFile', `await fsp.copyFile(join(run, 'move.txt'), join(out, 'copyFile.txt'));`, 'copyFile.txt'],
    ['cp', `await fsp.cp(join(run, 'deep'), join(out, 'cp-dir'), { recursive: true });`, 'cp-dir'],
  ];
  for (const [name, call] of every) kids[name + '.mjs'] = head + call + '\n';
  for (const [name, code] of Object.entries(kids)) writeFileSync(join(scripts, name), code);
  writeFileSync(join(outside, 'unlinkSync.txt'), 'x');
  writeFileSync(join(outside, 'unlink.txt'), 'x');
  for (const d of ['rmSync-dir', 'rm-dir']) mkdirSync(join(outside, d));
  // `deep` is not empty: a recursive copy of it makes directories and copies files on the way
  const dirFor = (name: string): string => { const d = join(root, 'run-' + name.replace('.mjs', '')); mkdirSync(join(d, 'deep', 'sub'), { recursive: true }); writeFileSync(join(d, 'deep', 'sub', 'leaf.txt'), 'x'); return d; };
  const seen = (r: Reading): Array<[string, string, string]> => r.lines.map((l) => [l.kind, l.fn, normalize(l.path)]);
  try {
    const a = child(scripts, 'object-fs.mjs', dirFor('object-fs'));
    ran('writeFileSync', a);
    assert.deepEqual(seen(a), [['oob-write-child', 'writeFileSync', normalize(join(outside, 'a.txt'))]]);
    assert.equal(existsSync(join(outside, 'a.txt')), true, 'recorded, and it happened: the guard does not stop');

    const b = child(scripts, 'object-promises.mjs', dirFor('object-promises'));
    ran('fsp.writeFile', b);
    assert.deepEqual(seen(b), [['oob-write-child', 'writeFile', normalize(join(outside, 'b.txt'))]]);

    const c = child(scripts, 'object-url.mjs', dirFor('object-url'));
    ran('appendFileSync by URL', c);
    assert.deepEqual(seen(c), [['oob-write-child', 'appendFileSync', normalize(join(outside, 'c.txt'))]], 'a URL names a path too, and an append is one call - not itself and the write it is made of');

    const p2 = child(scripts, 'object-promises-append.mjs', dirFor('object-promises-append'));
    ran('fsp.appendFile', p2);
    assert.deepEqual(seen(p2), [['oob-write-child', 'appendFile', normalize(join(outside, 'e.txt'))]], 'the same, promise by promise');

    const d = child(scripts, 'rename-out.mjs', dirFor('rename-out'));
    ran('rename out', d);
    assert.deepEqual(seen(d), [['oob-write-child', 'renameSync', normalize(join(outside, 'd.txt'))]], 'a rename is recorded by where it lands, not by where it started');

    const inbound = child(scripts, 'rename-in.mjs', dirFor('rename-in'));
    ran('rename in', inbound);
    assert.deepEqual(seen(inbound), [['oob-write-child', 'writeFileSync', normalize(join(outside, 'f.txt'))], ['oob-write-child', 'renameSync', normalize(join(outside, 'f.txt'))]], 'two calls, two lines - and a file taken away from outside is a write to outside');

    const both = child(scripts, 'rename-both.mjs', dirFor('rename-both'));
    ran('rename both ends outside', both);
    assert.deepEqual(seen(both), [['oob-write-child', 'writeFileSync', normalize(join(outside, 'g.txt'))], ['oob-write-child', 'renameSync', normalize(join(outside, 'h.txt'))]], 'a rename with both ends outside is one line, for where it landed');

    const twice = child(scripts, 'twice.mjs', dirFor('twice'));
    ran('the same path twice', twice);
    assert.deepEqual(seen(twice), [['oob-write-child', 'writeFileSync', normalize(join(outside, 'twice.txt'))], ['oob-write-child', 'writeFileSync', normalize(join(outside, 'twice.txt'))]], 'two calls to one path are two lines: only a call inside a call is folded');

    const twin = child(scripts, 'twin.mjs', dirFor('twin'));
    ran('a directory whose name starts like the run directory', twin);
    assert.deepEqual(seen(twin), [['oob-write-child', 'writeFileSync', normalize(join(root, 'run-twin-twin', 'x.txt'))]], 'the run directory and what is under it - not everything whose name starts the same way');

    const points = child(scripts, 'points-out.mjs', dirFor('points-out'));
    ran('a link pointing out, a copy taken from out', points);
    assert.deepEqual([existsSync(join(root, 'run-points-out', 'copied.txt'))], [true], 'the copy landed inside');
    assert.deepEqual(points.lines, [], 'reading outside and landing inside is not a write outside - a symlink is recorded by where it is made, not by what it points at');

    const e = child(scripts, 'inside.mjs', dirFor('inside'));
    ran('inside', e);
    assert.deepEqual([existsSync(join(root, 'run-inside', 'in.txt')), existsSync(join(root, 'run-inside', 'deep', 'in.txt')), existsSync(join(tmpdir(), INSIDE_TMP))], [true, true, true], 'the inside writes landed');
    assert.deepEqual(e.lines, [], 'nothing inside the run directory or the temporary directory is a write outside it');

    if (process.platform === 'win32') {
      const u = child(scripts, 'case.mjs', dirFor('case'));
      ran('upper case', u);
      assert.equal(existsSync(join(root, 'run-case', 'upper.txt')), true, 'the write landed inside');
      assert.deepEqual(u.lines, [], 'a path spells the run directory in upper case: the file system has no case, and neither has the guard');
    }

    for (const [name, , landed] of every) {
      const r = child(scripts, name + '.mjs', dirFor(name));
      ran(name, r);
      assert.deepEqual(seen(r), [['oob-write-child', name, normalize(join(outside, landed))]], `${name} outside is recorded, by its name and where it landed`);
    }

    const n = child(scripts, 'no-env.mjs', null);
    ran('no run directory', n);
    assert.equal(n.lines.length, 0, 'no run directory: nothing is watched');
    assert.equal(existsSync(join(outside, 'no-env.txt')), true, 'and the write happened all the same');
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    rmSync(join(tmpdir(), INSIDE_TMP), { force: true });
  }
});
