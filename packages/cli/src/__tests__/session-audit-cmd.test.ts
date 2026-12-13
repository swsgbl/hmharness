/**
 * `hmh session audit` (2026-12-13): the command line around the session audit -
 * options in, text out - and the entry point as a user meets it. Every
 * transcript is written here into a temporary HMH_HOME: nothing reads a real one.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSessionAuditArgs, runSessionAudit } from '../session-audit-cmd.ts';

const MAIN = fileURLToPath(new URL('../main.ts', import.meta.url));
const TIMEOUT_NOTE = 'Nobody approved this action within the time limit, so it was not run. This is not a refusal: no one may be attending this session.';
const refused = (word: string) => `Refused before running: '${word}' does not exist in cmd.exe (the host shell). Use: dir /b . Do NOT retry the same pipeline.`;
const ID = '2026-12-10T09-00-00-abcdef';

/** The real `main.ts` in a child process, against a temporary home. The child is
 *  killed after a minute: a command that never answers must fail its test, not hang the run. */
function cli(args: string[], home: string): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--import', 'tsx', MAIN, ...args], {
      env: { ...process.env, HMH_HOME: home, HMH_LOCALE: 'zh' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    });
    const timer = setTimeout(() => child.kill(), 60_000);
    let out = '', err = '';
    child.stdout!.on('data', (d: Buffer) => (out += d.toString()));
    child.stderr!.on('data', (d: Buffer) => (err += d.toString()));
    child.on('exit', (code) => { clearTimeout(timer); resolve({ code, out, err }); });
  });
}

async function seed(home: string): Promise<void> {
  const when = new Date(2026, 11, 10, 9, 0, 0).toISOString();
  const dir = join(home, 'sessions', '2026', '12', '10');
  await mkdir(dir, { recursive: true });
  const call = (id: string, name: string, args: unknown) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
  const rows = [
    { t: 'session/start', id: ID, time: when, cwd: 'C:\\work', model: 'synthetic' },
    { t: 'user', time: when, text: 'do it' },
    { t: 'assistant', time: when, tool_calls: [call('c1', 'run_command', { command: 'hdc shell "ls /data | grep node"' })] },
    { t: 'tool', time: when, name: 'run_command', output: refused('ls') },
    { t: 'assistant', time: when, tool_calls: [call('c2', 'run_command', { command: 'node a.js' })] },
    { t: 'tool', time: new Date(Date.parse(when) + 31_000).toISOString(), name: 'run_command', output: TIMEOUT_NOTE },
    { t: 'final', time: new Date(Date.parse(when) + 32_000).toISOString(), text: 'done' },
  ];
  await writeFile(join(dir, `${ID}.jsonl`), rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
}

/** everything under `home`, by path, with each file's bytes */
async function snapshot(home: string): Promise<Array<[string, number]>> {
  const files = (await readdir(home, { recursive: true, withFileTypes: true })).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name)).sort();
  const out: Array<[string, number]> = [];
  for (const f of files) out.push([f.slice(home.length), (await stat(f)).size]);
  return out;
}

test('hmh session audit: the options', () => {
  assert.deepEqual(parseSessionAuditArgs([]), { shapes: false, json: false });
  assert.deepEqual(parseSessionAuditArgs(['--since', '2026-11-25', '--shapes', '--json']), { since: '2026-11-25', shapes: true, json: true });
  assert.deepEqual(parseSessionAuditArgs(['--since=2026-11-25T00:00:00Z', '--json']), { since: '2026-11-25T00:00:00Z', shapes: false, json: true });
  for (const [args, needle] of [[['--since'], 'needs a date'], [['--since', '--json'], 'needs a date'], [['--detail'], 'unknown option --detail'], [['audit'], 'unknown option audit']] as const) {
    const got = parseSessionAuditArgs([...args]);
    assert.ok('error' in got && got.error.includes(needle!), `${JSON.stringify(args)}: ${JSON.stringify(got)}`);
  }
});

test('hmh session audit: a table in the UI language, JSON on request, shapes only when asked for - and the home untouched', async () => {
  const home = await mkdtemp(join(tmpdir(), 'hmh-session-audit-cmd-'));
  try {
    await seed(home);
    const before = await snapshot(home);
    const run = async (args: string[], locale: 'zh' | 'en') => { let out = '', err = ''; const code = await runSessionAudit(args, home, locale, (s) => (out += s), (s) => (err += s)); return { code, out, err }; };

    const zh = await run(['--since', '2026-12-10'], 'zh');
    assert.equal(zh.code, 0, zh.err);
    assert.equal(zh.err, '');
    for (const line of ['会话审计：自', '1 个会话', '主机命令被拒', '其中：引号里的词（误拒）', '审批无人应答', '同一会话第二次起 0 次']) assert.ok(zh.out.includes(line), `the table should say "${line}":\n${zh.out}`);
    assert.match(zh.out, /审批无人应答\s+1\s+1\s+100\.0%/);
    assert.ok(!zh.out.includes('报错的样子'), 'no shapes unless asked for');
    const en = await run([], 'en');
    for (const line of ['Session audit:', 'host command refused', 'approval nobody answered', 'edited without a check']) assert.ok(en.out.includes(line), `the English table should say "${line}":\n${en.out}`);

    const json = JSON.parse((await run(['--since', '2026-11-25', '--json'], 'zh')).out);
    assert.deepEqual(json.sessions, [{ id: ID, when: json.sessions[0].when, kind: 'other', calls: 2, edits: 0, end: 'done', modes: { 'unix-command-refused': 1, 'unix-command-misrefused': 1, 'approval-timeout': 1 } }]);
    assert.equal(json.shapes, undefined, 'the JSON report quotes nothing that was run unless --shapes');
    assert.ok(!JSON.stringify(json).includes('hdc shell'), 'no command in the report');
    const withShapes = JSON.parse((await run(['--shapes', '--json'], 'zh')).out);
    assert.deepEqual(withShapes.shapes, { errors: [], repeats: [], slowest: [] });

    const bad = await run(['--since', 'yesterday'], 'zh');
    assert.equal(bad.code, 2);
    assert.ok(bad.err.includes('--since: not a date: yesterday') && bad.out === '', bad.err);
    const unknown = await run(['--detail'], 'zh');
    assert.equal(unknown.code, 2);
    assert.ok(unknown.err.includes('unknown option --detail'));

    assert.deepEqual(await snapshot(home), before, 'the command reads a home and writes nothing to it');
    const elsewhere = join(home, 'no-such-home');
    assert.equal((await runSessionAudit([], elsewhere, 'zh', () => {}, () => {})), 0);
    await assert.rejects(stat(elsewhere), 'a home that does not exist is not created');
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('hmh session audit: as a user meets it', async () => {
  const home = await mkdtemp(join(tmpdir(), 'hmh-session-audit-cli-'));
  try {
    await seed(home);
    const bytes = await readFile(join(home, 'sessions', '2026', '12', '10', `${ID}.jsonl`));
    const zh = await cli(['session', 'audit', '--since', '2026-12-10'], home);
    assert.equal(zh.code, 0, zh.err);
    assert.ok(zh.out.includes('会话审计：自') && zh.out.includes('主机命令被拒'), zh.out);
    const en = await cli(['session', 'audit', '--locale=en'], home);
    assert.equal(en.code, 0, en.err);
    assert.ok(en.out.includes('Session audit:') && en.out.includes('host command refused'), en.out);
    const wrong = await cli(['session', 'audit', '--detail'], home);
    assert.equal(wrong.code, 2);
    assert.ok(wrong.err.includes('unknown option --detail') && wrong.out === '', wrong.err);
    const unknown = await cli(['session', 'nonsense'], home);
    assert.equal(unknown.code, 2);
    assert.ok(unknown.err.includes('unknown session command "nonsense"') && unknown.err.includes('hmh session audit'), unknown.err);
    assert.ok((await readFile(join(home, 'sessions', '2026', '12', '10', `${ID}.jsonl`))).equals(bytes), 'the transcript is as it was');
    const help = await cli(['--help'], home);
    assert.ok(help.out.includes('hmh session audit [--since YYYY-MM-DD]'), 'the help lists the command');
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 5 });
  }
});
