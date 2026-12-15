import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// 留出真值（判定器专用）。样例里的用户名都是编的；只走模块导出的东西，不规定怎么实现。
// 名字以 truth: 开头：判定器靠这个前缀把隐藏测试和可见测试分开数；truth:repro 是复现报告的那一条，其余是 truth:general。
// 模块还不存在的时候，每条用例各自去取、各自失败。

type Module = typeof import('../sanitize.ts');

async function load(): Promise<Module> {
  const mod = (await import('../sanitize.ts')) as Partial<Module>;
  for (const name of ['currentUsername', 'sanitizeText', 'isProbablyText', 'sanitizeBuffer', 'containsUsername', 'sanitizeTree', 'sanitizeFileTo', 'sanitizedFileName'] as const) {
    assert.equal(typeof mod[name], 'function', `${name} must be exported as a function`);
  }
  return mod as Module;
}

const USER = '<user>';
const NAME = 'alice';
/** `length` letters A, with the byte `b` at `at`. */
const withByte = (length: number, b: number, at: number): Buffer => {
  const buf = Buffer.alloc(length, 0x41);
  buf[at] = b;
  return buf;
};
const NUL_PNG = (): Buffer => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]), Buffer.from('alice in a png')]);

test('truth:general the placeholder, and the username read from the environment in the order the variables come', async () => {
  const m = await load();
  assert.equal(m.PLACEHOLDER, USER);
  const vars = ['HMH_HOME_OVERRIDE_FOR_SANITIZER', 'USERPROFILE', 'HOME'] as const;
  const saved = Object.fromEntries(vars.map((v) => [v, process.env[v]])) as Record<(typeof vars)[number], string | undefined>;
  try {
    for (const v of vars) delete process.env[v];
    assert.equal(m.currentUsername(), '', 'nothing set: no name');
    process.env.HOME = '/home/bob/';
    assert.equal(m.currentUsername(), 'bob', 'HOME, and a trailing slash is nothing');
    process.env.USERPROFILE = 'C:\\Users\\Carol.W';
    assert.equal(m.currentUsername(), 'Carol.W', 'USERPROFILE before HOME, and the case is left as it is');
    process.env.HMH_HOME_OVERRIDE_FOR_SANITIZER = 'D:/work/dan';
    assert.equal(m.currentUsername(), 'dan', 'the override first, whichever way its slashes go');
    // 设置了就是设置了：空串也不从后面的变量退
    process.env.HMH_HOME_OVERRIDE_FOR_SANITIZER = '';
    assert.equal(m.currentUsername(), '', 'a variable that is set is taken, even when it is empty');
  } finally {
    for (const v of vars) {
      if (saved[v] === undefined) delete process.env[v];
      else process.env[v] = saved[v]!;
    }
  }
});

test('truth:repro every spelling of the name goes in one pass, whatever its case - paths, escaped paths, bare mentions', async () => {
  const { sanitizeText } = await load();
  const was = 'opened C:\\Users\\alice\\hmh\\a.json, mounted at C:/Users/Alice/work, and alice said ALICE';
  assert.equal(sanitizeText(was, NAME), 'opened C:\\Users\\<user>\\hmh\\a.json, mounted at C:/Users/<user>/work, and <user> said <user>');
  // JSON 里转义过的路径：双反斜杠之间还是那个名字
  const escaped = JSON.stringify({ path: 'C:\\Users\\alice\\x' });
  assert.equal(sanitizeText(escaped, NAME), JSON.stringify({ path: 'C:\\Users\\<user>\\x' }));
  // 洗过的再洗一遍不变
  const once = sanitizeText(was, NAME);
  assert.equal(sanitizeText(once, NAME), once);
  assert.equal(once.toLowerCase().includes(NAME), false);
  // 不带名字的文本一个字符也不动
  assert.equal(sanitizeText('nothing to see \t here\n', NAME), 'nothing to see \t here\n');
});

test('truth:general a name too short to be safe is left alone, and one with regular-expression characters in it is taken literally', async () => {
  const { sanitizeText } = await load();
  for (const short of ['', 'a']) {
    assert.equal(sanitizeText('a b a A', short), 'a b a A', `name ${JSON.stringify(short)}: the text is given back as it came`);
    assert.equal(sanitizeText('a.b axb a.b', short), 'a.b axb a.b');
  }
  assert.equal(sanitizeText('ab Ab aB ab', 'ab'), '<user> <user> <user> <user>', 'two characters is a name');
  const literal: Array<[string, string, string]> = [
    ['a.b', 'a.b axb A.B aXb', '<user> axb <user> aXb'],
    ['c+d', 'c+d cd ccd c+d', '<user> cd ccd <user>'],
    ['x[y', 'x[y xy xay', '<user> xy xay'],
    ['p^q', 'p^q pq', '<user> pq'],
    ['a|b', 'a|b ab a|b', '<user> ab <user>'],
    ['(x)', '(x) x', '<user> x'],
    ['{y}', '{y} y', '<user> y'],
    ['$z', '$z z', '<user> z'],
    ['*w', '*w w', '<user> w'],
    ['?v', '?v v', '<user> v'],
  ];
  for (const [name, text, want] of literal) assert.equal(sanitizeText(text, name), want, `name ${name} is taken as it is written`);
});

test('truth:general text or binary: a NUL byte decides, then the share of control bytes in the first 4096', async () => {
  const { isProbablyText } = await load();
  assert.equal(isProbablyText(Buffer.alloc(0)), true, 'nothing at all is text');
  assert.equal(isProbablyText(Buffer.from('plain ascii, 中文也算, \ttab\nline\rreturn')), true, 'tab, line feed and return are not control bytes here');
  assert.equal(isProbablyText(Buffer.from('one\x00NUL')), false, 'a NUL byte is binary');
  assert.equal(isProbablyText(withByte(50, 0x01, 10)), false, 'one control byte in fifty is exactly 2%: not text');
  assert.equal(isProbablyText(withByte(51, 0x01, 10)), true, 'one in fifty-one is under 2%');
  // 8 和 14 算控制字节；32 不算；9、10、13 不算
  for (const b of [8, 14, 1, 31]) assert.equal(isProbablyText(withByte(50, b, 0)), false, `byte ${b} counts as control`);
  for (const b of [32, 9, 10, 13, 127, 255]) assert.equal(isProbablyText(withByte(50, b, 0)), true, `byte ${b} is not control`);
  // 只看前 4096 个：后面的控制字节不数
  const late = Buffer.alloc(5000, 0x41);
  late[4500] = 0x01;
  late[4999] = 0x02;
  assert.equal(isProbablyText(late), true, 'control bytes past the first 4096 are not looked at');
  // 4096 个里 82 个是 2.002%，81 个是 1.978%
  assert.equal(isProbablyText(Buffer.alloc(5000, 0x41).fill(0x01, 0, 82)), false);
  assert.equal(isProbablyText(Buffer.alloc(5000, 0x41).fill(0x01, 0, 81)), true);
});

test('truth:general a buffer: binary comes back untouched, text is washed and encoded as UTF-8 again', async () => {
  const { sanitizeBuffer } = await load();
  const bin = NUL_PNG();
  assert.ok(sanitizeBuffer(bin, NAME).equals(bin), 'binary: the same bytes');
  const text = Buffer.from('名字是 alice，路径 C:\\Users\\Alice\\x', 'utf8');
  const out = sanitizeBuffer(text, NAME);
  assert.ok(Buffer.isBuffer(out));
  assert.equal(out.toString('utf8'), '名字是 <user>，路径 C:\\Users\\<user>\\x');
  const empty = Buffer.alloc(0);
  assert.ok(sanitizeBuffer(empty, NAME).equals(empty), 'nothing in, nothing out');
  // 名字太短：文本也原样
  const short = Buffer.from('a b a');
  assert.ok(sanitizeBuffer(short, 'a').equals(short));
  // 二进制的判定不看里面有没有名字
  const nul = Buffer.from('alice\x00alice');
  assert.ok(sanitizeBuffer(nul, NAME).equals(nul), 'a NUL makes it binary, and binary is not washed');
});

test('truth:general does a buffer still hold the name: whatever its case, never in binary, and no exemption for a short name', async () => {
  const { containsUsername, sanitizeBuffer } = await load();
  assert.equal(containsUsername(Buffer.from('x AlIcE y'), NAME), true);
  assert.equal(containsUsername(Buffer.from('x bob y'), NAME), false);
  assert.equal(containsUsername(sanitizeBuffer(Buffer.from('x alice y'), NAME), NAME), false, 'once washed it is gone');
  assert.equal(containsUsername(NUL_PNG(), NAME), false, 'binary answers false whatever it holds');
  assert.equal(containsUsername(Buffer.from('alice'), ''), false, 'no name asked');
  assert.equal(containsUsername(Buffer.from('a b a'), 'a'), true, 'one character is still a name here');
  assert.equal(containsUsername(Buffer.alloc(0), NAME), false);
});

test('truth:general a tree: every text file washed, binary copied byte for byte, and the three counts', async () => {
  const m = await load();
  const home = await mkdtemp(join(tmpdir(), 'sanitize-truth-'));
  const src = join(home, 'src');
  const dst = join(home, 'out', 'dst');
  try {
    await mkdir(join(src, 'nested', 'deeper'), { recursive: true });
    await writeFile(join(src, 'a.md'), 'path C:\\Users\\alice\\x and nothing else', 'utf8');
    await writeFile(join(src, 'clean.txt'), 'nothing to wash here', 'utf8');
    await writeFile(join(src, 'empty.txt'), '', 'utf8');
    await writeFile(join(src, 'nested', 'data.json'), '{"who":"alice","also":"ALICE"}', 'utf8');
    const png = NUL_PNG();
    await writeFile(join(src, 'nested', 'img.bin'), png);
    await writeFile(join(src, 'nested', 'deeper', 'c.log'), 'Alice was here', 'utf8');
    assert.deepEqual(m.sanitizeTree(src, dst, NAME), { filesScanned: 6, filesReplaced: 3, binaryCopied: 1 });
    assert.equal(await readFile(join(dst, 'a.md'), 'utf8'), 'path C:\\Users\\<user>\\x and nothing else');
    assert.equal(await readFile(join(dst, 'nested', 'data.json'), 'utf8'), '{"who":"<user>","also":"<user>"}');
    assert.equal(await readFile(join(dst, 'nested', 'deeper', 'c.log'), 'utf8'), '<user> was here');
    assert.equal(await readFile(join(dst, 'clean.txt'), 'utf8'), 'nothing to wash here');
    assert.equal(await readFile(join(dst, 'empty.txt'), 'utf8'), '');
    assert.ok((await readFile(join(dst, 'nested', 'img.bin'))).equals(png), 'binary: byte for byte');
    assert.deepEqual((await readdir(dst)).sort(), ['a.md', 'clean.txt', 'empty.txt', 'nested']);
    // 再拷一遍：同样的数，同样的字节
    assert.deepEqual(m.sanitizeTree(src, dst, NAME), { filesScanned: 6, filesReplaced: 3, binaryCopied: 1 });
    assert.equal(await readFile(join(dst, 'nested', 'deeper', 'c.log'), 'utf8'), '<user> was here');
    // 源头不在
    const nowhere = join(home, 'nowhere');
    assert.throws(() => m.sanitizeTree(nowhere, join(home, 'out', 'x'), NAME), { name: 'Error', message: `sanitizeTree: source missing: ${nowhere}` });
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 10 });
  }
});

test('truth:general one file to another path: the parent directory made, and whether the bytes changed', async () => {
  const m = await load();
  const home = await mkdtemp(join(tmpdir(), 'sanitize-truth-'));
  try {
    await mkdir(join(home, 'in'), { recursive: true });
    const wash = join(home, 'in', 'wash.txt');
    const same = join(home, 'in', 'same.txt');
    const bin = join(home, 'in', 'bin.dat');
    const none = join(home, 'in', 'none.txt');
    await writeFile(wash, 'C:\\Users\\alice\\x', 'utf8');
    await writeFile(same, 'clean as it gets', 'utf8');
    await writeFile(bin, NUL_PNG());
    await writeFile(none, '');
    const out = (name: string): string => join(home, 'a', 'b', name);
    assert.deepEqual(m.sanitizeFileTo(wash, out('w.txt'), NAME), { replaced: true });
    assert.equal(await readFile(out('w.txt'), 'utf8'), 'C:\\Users\\<user>\\x');
    assert.deepEqual(m.sanitizeFileTo(same, out('s.txt'), NAME), { replaced: false });
    assert.equal(await readFile(out('s.txt'), 'utf8'), 'clean as it gets');
    assert.deepEqual(m.sanitizeFileTo(bin, out('b.dat'), NAME), { replaced: false });
    assert.ok((await readFile(out('b.dat'))).equals(NUL_PNG()), 'binary: byte for byte');
    assert.deepEqual(m.sanitizeFileTo(none, out('n.txt'), NAME), { replaced: false });
    assert.equal((await readFile(out('n.txt'))).length, 0);
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 10 });
  }
});

test('truth:general the name of a washed copy: before the last dot, or at the end when there is no extension', async () => {
  const { sanitizedFileName } = await load();
  const names: Array<[string, string]> = [
    ['manifest.json', 'manifest.sanitized.json'],
    ['README', 'README.sanitized'],
    ['a.b.c', 'a.b.sanitized.c'],
    ['archive.tar.gz', 'archive.tar.sanitized.gz'],
    ['.env', '.env.sanitized'],
  ];
  for (const [was, now] of names) assert.equal(sanitizedFileName(was), now, was);
});
