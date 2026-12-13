import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { UNIX_READER, hostSegments, posixEquivOnWindows, runCommandTool, unixPipeOnWindows } from '../tools.ts';

// Windows-first, and every pure part runs anywhere: the translation is a
// mapping, and the reader is plain JavaScript that any OS can call directly.
const onWindows = process.platform === 'win32';
const onlyWindows = onWindows ? {} : { skip: 'cmd.exe is not this host' };
const NODE = 'C:\\tools\\node\\node.exe';
const DECODER = 'file:///kernel/dist/console-encoding.js';
const opts = { platform: 'win32', node: NODE, label: 'gbk', decoder: DECODER };
const read = (file: string, mode: string, ...args: string[]) => [`<node> -e <reader> -- "${file}" "gbk"`, mode, ...args.map((a) => `"${a}"`)].join(' ');
const shape = (command: string) => posixEquivOnWindows(command, opts)?.command.replaceAll(`"${UNIX_READER}"`, '<reader>').replaceAll(`"${NODE}"`, '<node>');

test('hostSegments: cmd cuts a line outside double quotes only', () => {
  assert.deepEqual(hostSegments('cd /d x && git status --short | head -20 && echo ---'), {
    texts: ['cd /d x ', ' git status --short ', ' head -20 ', ' echo ---'], operators: ['&&', '|', '&&'],
  });
  assert.deepEqual(hostSegments('dir /b'), { texts: ['dir /b'], operators: [] });
  assert.deepEqual(hostSegments('a || b & c ; d'), { texts: ['a ', ' b ', ' c ', ' d'], operators: ['||', '&', ';'] });
  // a redirect that duplicates a stream is not a command separator
  assert.deepEqual(hostSegments('git log 2>&1 | head -5'), { texts: ['git log 2>&1 ', ' head -5'], operators: ['|'] });
  // what sits inside double quotes is one argument, whatever it contains
  assert.deepEqual(hostSegments('hdc -t 1.2.3.4:10178 shell "ls /data | grep node | head -5; echo ---"'), { texts: ['hdc -t 1.2.3.4:10178 shell "ls /data | grep node | head -5; echo ---"'], operators: [] });
  assert.deepEqual(hostSegments('docker exec c sh -c "ls /app 2>/dev/null | head -30"'), { texts: ['docker exec c sh -c "ls /app 2>/dev/null | head -30"'], operators: [] });
  // cmd's escape character makes the next one literal
  assert.deepEqual(hostSegments('echo a ^| b'), { texts: ['echo a ^| b'], operators: [] });
  // a pipe the model did mean on the host, inside its own quotes, is still cut around
  assert.deepEqual(hostSegments('findstr /c:"a|b" f | tail -3'), { texts: ['findstr /c:"a|b" f ', ' tail -3'], operators: ['|'] });
  // no space after the operator: the next segment still begins with its own first character
  assert.deepEqual(hostSegments('git log --oneline|head -5&&echo done'), { texts: ['git log --oneline', 'head -5', 'echo done'], operators: ['|', '&&'] });
});

test('unixPipeOnWindows: a Unix word that begins a host segment is named', () => {
  assert.match(unixPipeOnWindows('curl -s http://x | head -100', 'win32') ?? '', /'head' does not exist in cmd\.exe.*more/);
  assert.match(unixPipeOnWindows('cat /app/dist/index.js | grep -i api', 'win32') ?? '', /'cat'/); // first host segment wins
  assert.match(unixPipeOnWindows('which node', 'win32') ?? '', /'which'.*where name/);
  assert.match(unixPipeOnWindows('cd /d x && git log --oneline | tail -5', 'win32') ?? '', /'tail'/);
  // glued to the operator
  assert.match(unixPipeOnWindows('git log --oneline|head -5', 'win32') ?? '', /'head'/);
  // the other side of a chain is checked too, not only the first segment
  assert.match(unixPipeOnWindows('git status --short && wc -l out.txt', 'win32') ?? '', /'wc'/);
  // cmd does not care about case
  assert.match(unixPipeOnWindows('git log --oneline | HEAD -5', 'win32') ?? '', /'head'/);
});

test('unixPipeOnWindows: a Unix word inside double quotes belongs to another shell and passes', () => {
  // 114 of the 294 refusals in the sessions since 2026-11-25 were these
  assert.equal(unixPipeOnWindows('hdc -t 1.2.3.4:10178 shell "ls /data | grep node | grep -v grep | head -5"', 'win32'), null);
  assert.equal(unixPipeOnWindows('docker exec -w /app c sh -c "ls /app/server | head -30; echo ---"', 'win32'), null);
  assert.equal(unixPipeOnWindows('powershell -NoProfile -Command "Get-Content f | Select-Object -Last 10"', 'win32'), null);
  assert.equal(unixPipeOnWindows('node x.cjs "ps -ef | grep -i hmh"', 'win32'), null);
  // a word that an object lookup would have answered for (`UNIX_WORDS['constructor']`)
  assert.equal(unixPipeOnWindows('node x.cjs "class ApiClient|constructor\\(|export class ApiError" net/ApiClient.ets', 'win32'), null);
  assert.equal(unixPipeOnWindows('echo x && constructor foo', 'win32'), null);
  // words inside arguments of a host command are not Unix commands either
  assert.equal(unixPipeOnWindows('docker exec c ls /app | findstr x', 'win32'), null);
  assert.equal(unixPipeOnWindows('echo catalog lattice', 'win32'), null);
  assert.equal(unixPipeOnWindows('netstat -ano | findstr LISTENING', 'win32'), null);
  assert.equal(unixPipeOnWindows('cat x | grep y | head', 'linux'), null);
});

test('posixEquivOnWindows: the segments that begin with a Unix word are rewritten where they stand, the rest is as written', () => {
  assert.equal(
    shape('cd /d G:\\x && grep -n "^## " doc.md | tail -8'),
    `cd /d G:\\x && ${read('doc.md', 'grep', 'n', '^## ')} | ${read('-', 'tail', '8')}`,
  );
  const t = posixEquivOnWindows('cd /d G:\\x && grep -n "^## " doc.md | tail -8', opts);
  assert.deepEqual(t?.words, ['grep', 'tail']);
  // the commonest real shape: a Windows command piped into head, after a cd, in a chain
  const chain = shape('cd /d "G:\\my dir" && git status --short | head -20 && echo --- && git log --oneline -8');
  assert.equal(chain, `cd /d "G:\\my dir" && git status --short | ${read('-', 'head', '20')} && echo --- && git log --oneline -8`);
  // the same word twice is named once
  assert.deepEqual(posixEquivOnWindows('git status --short | head -20 && git log --oneline | head -2', opts)?.words, ['head']);
  // cmd does not care about case, and neither does the translation
  assert.deepEqual(posixEquivOnWindows('git log | HEAD -5', opts)?.words, ['head']);
  // a quoted Unix word is nothing to translate
  assert.equal(posixEquivOnWindows('hdc shell "ls /data | grep x"', opts), null);
  assert.equal(posixEquivOnWindows('dir /b C:\\tools', opts), null);
  // nowhere else
  assert.equal(posixEquivOnWindows('git log | head -5', { ...opts, platform: 'linux' }), null);
});

test('posixEquivOnWindows: head and tail in every plain form, from a file or from the pipe', () => {
  assert.equal(shape('tail -n 120 build.log'), read('build.log', 'tail', '120'));
  assert.equal(shape('head -20 build.log'), read('build.log', 'head', '20'));
  assert.equal(shape('head -n20 build.log'), read('build.log', 'head', '20'));
  assert.equal(shape('head build.log'), read('build.log', 'head', '10')); // ten lines, as on Unix
  assert.equal(shape('head -c 3000 out.txt'), read('out.txt', 'headc', '3000'));
  assert.equal(shape('head -c3000 out.txt'), read('out.txt', 'headc', '3000')); // the count may be glued to the flag
  assert.equal(shape('tail -c 200 out.txt'), read('out.txt', 'tailc', '200'));
  assert.equal(shape('tail -c200 out.txt'), read('out.txt', 'tailc', '200'));
  assert.equal(shape('git log --oneline | head'), `git log --oneline | ${read('-', 'head', '10')}`);
  assert.equal(shape('git status --short | head -c 3000'), `git status --short | ${read('-', 'headc', '3000')}`);
  assert.equal(shape('findstr /i "err" app.log | tail -n 40'), `findstr /i "err" app.log | ${read('-', 'tail', '40')}`);
  // a redirect of the Unix command is kept as written, at the end
  assert.equal(shape('grep -n x f.txt 2>nul | tail -5 2>&1'), `${read('f.txt', 'grep', 'n', 'x')} 2>nul | ${read('-', 'tail', '5')} 2>&1`);
});

test('posixEquivOnWindows: grep, wc, cat, ls and which', () => {
  assert.equal(shape('grep -in "error" server.ts'), read('server.ts', 'grep', 'in', 'error'));
  assert.equal(shape("grep -c 'TODO' a.ts"), read('a.ts', 'grep', 'c', 'TODO'));
  assert.equal(shape('grep -n -v "^#" config'), read('config', 'grep', 'nv', '^#'));
  assert.equal(shape('grep -l import src'), read('src', 'grep', 'l', 'import'));
  assert.equal(shape('grep -n ^export prompt.ts'), read('prompt.ts', 'grep', 'n', '^export')); // an anchor, unquoted
  assert.equal(shape('grep -n "a b" f'), read('f', 'grep', 'n', 'a b'));
  assert.equal(shape('grep -- "-v" f'), read('f', 'grep', '', '-v'));
  assert.equal(shape('git log --oneline | grep -i fix'), `git log --oneline | ${read('-', 'grep', 'i', 'fix')}`);
  assert.equal(shape('wc -l evidence\\notes.md'), read('evidence\\notes.md', 'count'));
  assert.equal(shape('wc -c dump.bin'), read('dump.bin', 'chars'));
  assert.equal(shape('git log | wc -l'), `git log | ${read('-', 'count')}`);
  assert.equal(shape('cat package.json'), read('package.json', 'cat'));
  assert.equal(shape('git log | cat'), `git log | ${read('-', 'cat')}`);
  assert.equal(shape('ls'), 'dir /b');
  assert.equal(shape('ls -la'), 'dir /a');
  assert.equal(shape('ls -1'), 'dir /b');
  assert.equal(shape('ls -a src'), 'dir /b /a "src"');
  assert.equal(shape('ls "C:\\Program Files\\nodejs"'), 'dir /b "C:\\Program Files\\nodejs"');
  assert.equal(shape('which node'), 'where "node"');
  assert.deepEqual(posixEquivOnWindows('cd /d x && wc -l a.md && grep -c "^## " a.md', opts)?.words, ['wc', 'grep']);
});

test('posixEquivOnWindows: a form that does not mean one plain thing is left to the refusal, with its hint', () => {
  for (const command of [
    'tail -f build.log', 'tail -n +5 f', 'head -q a b', 'head a.txt b.txt',
    'awk "{print $1}" f', 'sed -n 1,5p f', 'less f',
    'grep -rn "x" .', 'grep -e x f', 'grep -q x f a b', 'git log | grep -q x f a b', 'ls -la --time-style=+%H:%M', 'ls -R', 'ls a b', 'cat -n f', 'wc -w f', 'wc -m f',
    // a reader with no pipe on its left would wait for an end that never comes
    'head', 'grep x', 'wc -l', 'cat', 'which',
    // `;` does not end a command in cmd.exe; a rewrite around it would only hide that
    'echo --- ; grep -n "x" f',
    // nothing cmd reads may be carried inside the quotes
    'grep -n "%PATH%" f', "grep -n 'done!' f", 'grep -n "a\\"b" f',
    // a backslash before the closing quote would escape it
    'cat "C:\\dir\\', 'tail -n 5 C:\\dir\\',
    // not readable as written
    'grep -n "x f',
    // two of them and one is not translatable: the whole line is refused, nothing half-run
    'grep -n "x" f && sed -n 1p g',
  ]) {
    assert.equal(posixEquivOnWindows(command, opts), null, command);
  }
  // -q is one of the simple flags: with a file it reads the file, on the right of a pipe it reads the pipe
  assert.deepEqual(posixEquivOnWindows('grep -q x f', opts)?.words, ['grep']);
  assert.deepEqual(posixEquivOnWindows('git log | grep -q x', opts)?.words, ['grep']);
  assert.deepEqual(posixEquivOnWindows('cat f', opts)?.words, ['cat']);
});

test('posixEquivOnWindows: without the decoder, or with a node path cmd would read, nothing is sent to the reader', () => {
  // ls and which need no reader
  assert.equal(shape('ls -la'), 'dir /a');
  assert.equal(posixEquivOnWindows('tail -n 5 f', { ...opts, decoder: null }), null);
  assert.equal(posixEquivOnWindows('git log | head', { ...opts, decoder: null }), null);
  assert.equal(posixEquivOnWindows('ls -la', { ...opts, decoder: null })?.command, 'dir /a');
  assert.equal(posixEquivOnWindows('tail -n 5 f', { ...opts, node: 'C:\\%USERNAME%\\node.exe' }), null);
  assert.equal(posixEquivOnWindows('tail -n 5 f', { ...opts, label: null })?.command.includes('"f" "" tail "5"'), true);
});

test('the reader is one line of what cmd carries untouched', () => {
  assert.equal(/["%!`\r\n]/.test(UNIX_READER), false);
  // it must parse: a first version had one parenthesis too many, and nothing but running it showed that
  assert.doesNotThrow(() => new Function(UNIX_READER));
});

async function runReader(file: string, label: string, mode: string, args: string[], input?: Buffer): Promise<{ code: number; out: string; err: string }> {
  const env = { ...process.env, HMH_CONSOLE_DECODER: import.meta.resolve('@hmharness/kernel/console-encoding') };
  if (input === undefined) {
    return new Promise((resolve) => execFile(process.execPath, ['-e', UNIX_READER, '--', file, label, mode, ...args], { env }, (err, stdout, stderr) => {
      resolve({ code: err ? ((err as { code?: number }).code ?? -1) : 0, out: String(stdout), err: String(stderr) });
    }));
  }
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['-e', UNIX_READER, '--', file, label, mode, ...args], { env });
    const out: Buffer[] = [];
    const errs: Buffer[] = [];
    child.stdout.on('data', (c) => out.push(c as Buffer));
    child.stderr.on('data', (c) => errs.push(c as Buffer));
    child.on('close', (code) => resolve({ code: code ?? -1, out: Buffer.concat(out).toString('utf8'), err: Buffer.concat(errs).toString('utf8') }));
    child.stdin.end(input);
  });
}

test('the reader: a file and a pipe read the same, in the console code page when that is what they are', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'unix-reader-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  // "中文" and "笔记" in GBK: the second is the pair of bytes that a byte-by-byte reader breaks
  const gbk = Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 13, 10, 0xb1, 0xca, 0xbc, 0xc7, 13, 10]);
  const text = ['one', 'two Heading', 'three', 'four HEADING', 'five', ''].join('\r\n');
  writeFileSync(join(dir, 'gbk.txt'), gbk);
  writeFileSync(join(dir, 'text.log'), text);

  assert.equal((await runReader(join(dir, 'gbk.txt'), 'gbk', 'cat', [])).out, '中文\r\n笔记\r\n');
  assert.equal((await runReader(join(dir, 'gbk.txt'), '', 'head', ['1'])).out.includes('\ufffd'), true, 'with no code page it is as unreadable as before');
  assert.equal((await runReader(join(dir, 'text.log'), 'gbk', 'count', [])).out, '5\n');
  assert.equal((await runReader(join(dir, 'text.log'), 'gbk', 'chars', [])).out.trim(), String(text.length));
  assert.equal((await runReader(join(dir, 'text.log'), 'gbk', 'head', ['2'])).out, 'one\ntwo Heading\n');
  assert.equal((await runReader(join(dir, 'text.log'), 'gbk', 'tail', ['2'])).out, 'four HEADING\nfive\n');
  // characters, and the file's own line ends count
  assert.equal((await runReader(join(dir, 'text.log'), 'gbk', 'headc', ['7'])).out, 'one\r\ntw');
  assert.equal((await runReader(join(dir, 'text.log'), 'gbk', 'tailc', ['5'])).out, 'ive\r\n');
  // nothing asked for is nothing printed, not the whole text
  assert.equal((await runReader(join(dir, 'text.log'), 'gbk', 'tailc', ['0'])).out, '');
  // counted after decoding: the eight characters of the two lines, not their ten bytes
  assert.equal((await runReader(join(dir, 'gbk.txt'), 'gbk', 'chars', [])).out, '8\n');
  // from a pipe, GBK bytes decoded with the console code page
  assert.deepEqual(await runReader('-', 'gbk', 'head', ['2'], gbk), { code: 0, out: '中文\n笔记\n', err: '' });
  assert.deepEqual(await runReader('-', 'gbk', 'tail', ['1'], Buffer.from('a\nb\n')), { code: 0, out: 'b\n', err: '' });
  // nothing in, nothing out
  assert.deepEqual(await runReader('-', 'gbk', 'head', ['5'], Buffer.alloc(0)), { code: 0, out: '', err: '' });

  const grep = async (flags: string, pattern: string, file = join(dir, 'text.log'), input?: Buffer) => runReader(file, 'gbk', 'grep', [flags, pattern], input);
  assert.equal((await grep('n', 'Heading')).out, '2:two Heading\n');
  assert.equal((await grep('in', 'heading')).out, '2:two Heading\n4:four HEADING\n');
  assert.equal((await grep('c', 'e')).out, '4\n');
  // "four HEADING" is the one line with no lowercase e
  assert.equal((await grep('nv', 'e')).out, '4:four HEADING\n');
  assert.equal((await grep('', 'Heading', '-', Buffer.from('x Heading y\nz\n'))).out, 'x Heading y\n');
  assert.equal((await grep('l', 'e')).out, join(dir, 'text.log') + '\n');
  assert.equal((await grep('x', 'two Heading')).out, 'two Heading\n');
  assert.equal((await grep('x', 'two ')).code, 1, 'a whole-line match only');
  // a dot in a fixed string is a dot
  assert.equal((await grep('', 'a.b', '-', Buffer.from('a.b\naxb\n'))).out, 'a.b\naxb\n');
  assert.equal((await grep('F', 'a.b', '-', Buffer.from('a.b\naxb\n'))).out, 'a.b\n');
  // no match is exit code 1 and no output, as grep
  assert.deepEqual(await grep('n', 'nothing-here'), { code: 1, out: '', err: '' });
  assert.deepEqual(await grep('q', 'one'), { code: 0, out: '', err: '' });
  assert.deepEqual(await grep('cn', 'e'), { code: 0, out: '4\n', err: '' });
});

test('the reader: what cannot be read says so and exits 2', async () => {
  const bad = await runReader('no-such-file.txt', 'gbk', 'cat', []);
  assert.equal(bad.code, 2);
  assert.equal(bad.err, 'read: no-such-file.txt: ENOENT\n');
  const pattern = await runReader('-', 'gbk', 'grep', ['n', 'a('], Buffer.from('x\n'));
  assert.equal(pattern.code, 2);
  assert.match(pattern.err, /not a valid regular expression: a\(/);
  const none = await new Promise<{ code: number; err: string }>((resolve) => execFile(process.execPath, ['-e', UNIX_READER, '--', '-', 'gbk', 'head', '1'], { env: { ...process.env, HMH_CONSOLE_DECODER: '' } }, (err, stdout, stderr) => {
    resolve({ code: err ? ((err as { code?: number }).code ?? -1) : 0, err: String(stderr) });
  }));
  assert.equal(none.code, 2);
  assert.equal(none.err, 'read: the decoder module could not be loaded\n');
  delete process.env.HMH_CONSOLE_DECODER;
});

test('run_command on Windows: the Unix form runs, the output is what it says, and what is not translatable is still refused', onlyWindows, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'unix-tool-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  const lines = Array.from({ length: 30 }, (_, i) => (i % 5 === 4 ? `## Head ${i + 1}` : `line ${i + 1} plain`));
  writeFileSync(join(dir, 'doc.md'), lines.join('\r\n') + '\r\n');
  // the code page the tool reads with, fixed for this test whatever the machine's console is
  process.env.HMH_CONSOLE_ENCODING = '936';
  const ctx = { cwd: dir, home: dir };
  const run = async (command: string) => runCommandTool.execute({ command, timeout_ms: 30_000 }, ctx);
  const body = (output: string) => output.replace(/^\[translated\][^\n]*\n\n/, '');

  const piped = await run('grep -n "^## " doc.md | tail -2');
  assert.ok(!piped.isError);
  assert.match(piped.output, /^\[translated\] "grep -n "\^## " doc\.md \| tail -2": grep, tail are not in cmd\.exe\. The equivalent was run instead\./);
  assert.equal(body(piped.output), '25:## Head 25\n30:## Head 30');

  const file = await run('head -n 2 doc.md');
  assert.equal(body(file.output), 'line 1 plain\nline 2 plain');
  assert.equal(body((await run('wc -l doc.md')).output), '30');
  assert.equal(body((await run('ls -1')).output), 'doc.md');
  // a Windows command piped into head, after a cd, in a chain: the shape most of the real lines had
  const chain = await run(`cd /d "${dir}" && findstr /b "## Head" doc.md | head -2 && echo --- && findstr /c:"Head 30" doc.md | tail -1`);
  assert.ok(!chain.isError);
  // what the reader prints has plain line ends; echo's own has the console's
  assert.equal(body(chain.output), '## Head 5\n## Head 10\n--- \r\n## Head 30');
  // bytes of the console code page arriving through a pipe
  assert.equal(body((await run('node -e "process.stdout.write(Buffer.from([0xd6,0xd0,0xce,0xc4,13,10,0xb1,0xca,0xbc,0xc7,13,10]))" | head -2')).output), '中文\n笔记');
  // a Unix word inside double quotes was never a host pipeline: it runs as written
  const quoted = await run('node -e "console.log(\'ls /data | grep x; head -5\')"');
  assert.ok(!quoted.isError);
  assert.equal(quoted.output.trim(), 'ls /data | grep x; head -5');

  const refused = await run('tail -f doc.md');
  assert.equal(refused.isError, true);
  assert.match(refused.output, /^Refused before running: 'tail' does not exist in cmd\.exe/);
  // grep exits 1 on no match, and the tool does not repeat the whole rewritten line
  const none = await run('grep -n "NOPE" doc.md');
  assert.equal(none.isError, true);
  assert.equal(body(none.output), '(exit code 1)');
  const missing = await run('grep -n x no-such-file.txt');
  assert.equal(missing.isError, true);
  assert.match(missing.output, /read: no-such-file\.txt: ENOENT/);
});

test('run_command on Windows: a translated line that keeps failing is stopped like any other', onlyWindows, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'unix-strikes-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  const ctx = { cwd: dir, home: dir };
  const command = `grep -n x ${join(dir, 'absent.txt')}`;
  const outputs: string[] = [];
  for (let i = 0; i < 3; i++) outputs.push(String((await runCommandTool.execute({ command, timeout_ms: 30_000 }, ctx)).output));
  assert.match(outputs[0], /^\[translated\]/);
  assert.match(outputs[1], /This command failed twice/);
  assert.match(outputs[2], /^Refused: this exact command already failed 2 times/);
});
