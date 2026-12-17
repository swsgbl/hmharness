'use strict';
// Trusted publishing, as far as it can be checked off GitHub (2026-12-17): which credential
// a run uses, the GitHub side of the exchange, the npm the CLI needs, what the probe reads
// in the CLI's output, what the workflow must carry, and that nothing runs `npm publish`
// before the run has proved it can prove itself. The exchange itself is tried in one place
// only: the probe job of .github/workflows/publish.yml.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const auth = require('../publish-auth.cjs');

const REPO = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8');
const OIDC = {
  GITHUB_ACTIONS: 'true',
  ACTIONS_ID_TOKEN_REQUEST_URL: 'https://example.invalid/token?api-version=2.0&request-token=abc',
  ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'the-request-secret',
};
// what a fake GitHub answers, and what it was asked
function fakeGitHub(answer) {
  const asked = [];
  const fetchImpl = async (url, init) => { asked.push({ url, init }); return answer(); }
  return { asked, fetchImpl };
}
const okAnswer = () => ({ ok: true, json: async () => ({ value: 'a.b.c' }) });

test('the npm on the path is new enough only from 11.5.1 on, on the 11 line and the 12', () => {
  for (const v of ['11.5.1', '11.21.3', '12.2.3', '13.0.0', 'v11.6.0']) assert.equal(auth.npmIsNewEnough(v), true, v);
  for (const v of ['11.5.0', '11.4.9', '10.9.3', '11.5.1-beta.1', '11', 'garbage', '']) assert.equal(auth.npmIsNewEnough(v), false, String(v));
  assert.equal(auth.MIN_NPM, '11.5.1', 'npm\'s documentation: trusted publishing needs 11.5.1 or later');
});

test('a run goes by the exchange when GitHub gave it what the CLI needs - a token next to it changes nothing; a token alone is a manual run', () => {
  assert.equal(auth.authMode(OIDC), 'oidc');
  assert.equal(auth.authMode({ ...OIDC, NODE_AUTH_TOKEN: 'npm_one' }), 'oidc', 'the CLI tries the exchange before any token');
  assert.equal(auth.authMode({ NODE_AUTH_TOKEN: 'npm_one' }), 'token');
  assert.equal(auth.authMode({}), 'login');
  // one of the two variables: not a run that can exchange (GitHub sets both or neither)
  assert.notEqual(auth.authMode({ ACTIONS_ID_TOKEN_REQUEST_URL: OIDC.ACTIONS_ID_TOKEN_REQUEST_URL }), 'oidc');
  assert.notEqual(auth.authMode({ ACTIONS_ID_TOKEN_REQUEST_TOKEN: OIDC.ACTIONS_ID_TOKEN_REQUEST_TOKEN }), 'oidc');
});

test('the environment a release publishes in carries no token, whichever names it came under, and the run\'s own environment is left as it was', () => {
  const run = { PATH: 'x', NODE_AUTH_TOKEN: 'npm_one', NPM_TOKEN: 'npm_two' };
  const { env, taken } = auth.withoutTokens(run);
  assert.deepEqual(env, { PATH: 'x' });
  assert.deepEqual(taken.sort(), ['NODE_AUTH_TOKEN', 'NPM_TOKEN']);
  assert.equal(run.NODE_AUTH_TOKEN, 'npm_one', 'the caller\'s environment is not touched');
  assert.deepEqual(auth.withoutTokens({ PATH: 'x' }), { env: { PATH: 'x' }, taken: [] });
});

test('GitHub is asked the way the CLI asks: the URL it was given, the audience npm:registry.npmjs.org added, its request token as the bearer', async () => {
  const g = fakeGitHub(okAnswer);
  const id = await auth.githubIdToken(g.fetchImpl, OIDC);
  assert.deepEqual(id, { ok: true });
  assert.equal(g.asked.length, 1);
  const [url, init] = [new URL(g.asked[0].url), g.asked[0].init];
  assert.equal(url.origin + url.pathname, 'https://example.invalid/token');
  assert.equal(url.searchParams.get('api-version'), '2.0', 'what GitHub put there stays');
  assert.deepEqual(url.searchParams.getAll('audience'), ['npm:registry.npmjs.org']);
  assert.equal(init.headers.Authorization, 'Bearer the-request-secret');
  assert.equal(init.headers.Accept, 'application/json');
});

test('when GitHub answers with no token, that is all the caller learns - never a token, never a secret', async () => {
  const value = await auth.githubIdToken(fakeGitHub(okAnswer).fetchImpl, OIDC);
  assert.equal(JSON.stringify(value).includes('a.b.c'), false, 'the ID token stays inside');
  const noValue = await auth.githubIdToken(fakeGitHub(() => ({ ok: true, json: async () => ({}) })).fetchImpl, OIDC);
  assert.equal(noValue.ok, false);
  const refused = await auth.githubIdToken(fakeGitHub(() => ({ ok: false, status: 404 })).fetchImpl, OIDC);
  assert.deepEqual(refused, { ok: false, why: 'HTTP 404' });
  const thrown = await auth.githubIdToken(async () => { throw new Error('connection reset'); }, OIDC);
  assert.deepEqual(thrown, { ok: false, why: 'connection reset' });
});

test('before a preflight: a GitHub run without the permission says so and asks GitHub nothing; an old npm says so and asks nothing; a run that can exchange is clear', async () => {
  const noPermission = fakeGitHub(okAnswer);
  const problems = await auth.checkTrustedPublishing({ env: { GITHUB_ACTIONS: 'true' }, fetchImpl: noPermission.fetchImpl, npmVersion: '11.21.3' });
  assert.equal(problems.length, 1, problems.join(' | '));
  assert.match(problems[0], /id-token: write/);
  assert.equal(noPermission.asked.length, 0, 'nothing to ask: GitHub sets the variables only with the permission');

  const oldNpm = fakeGitHub(okAnswer);
  const old = await auth.checkTrustedPublishing({ env: OIDC, fetchImpl: oldNpm.fetchImpl, npmVersion: '10.9.3' });
  assert.equal(old.length, 1, old.join(' | '));
  assert.match(old[0], /npm 10\.9\.3/);
  assert.match(old[0], /11\.5\.1 or later/);
  assert.equal(oldNpm.asked.length, 0, 'the version is known before any request');
  const missing = await auth.checkTrustedPublishing({ env: OIDC, fetchImpl: oldNpm.fetchImpl });
  assert.equal(missing.length, 1);
  assert.match(missing[0], /not found/);

  const good = fakeGitHub(okAnswer);
  assert.deepEqual(await auth.checkTrustedPublishing({ env: OIDC, fetchImpl: good.fetchImpl, npmVersion: '11.5.1' }), []);
  assert.equal(good.asked.length, 1);

  const silent = fakeGitHub(() => ({ ok: false, status: 404 }));
  const unanswered = await auth.checkTrustedPublishing({ env: OIDC, fetchImpl: silent.fetchImpl, npmVersion: '12.2.3' });
  assert.equal(unanswered.length, 1);
  assert.match(unanswered[0], /GitHub did not hand out an ID token.*HTTP 404/);

  const elsewhere = fakeGitHub(okAnswer);
  const local = await auth.checkTrustedPublishing({ env: { PATH: 'x' }, fetchImpl: elsewhere.fetchImpl, npmVersion: '12.2.3' });
  assert.equal(local.length, 1);
  assert.match(local[0], /GitHub Actions run only/);
  assert.equal(elsewhere.asked.length, 0);
});

test('the probe reads what the CLI printed for a version that is on npm: the usual refusal alone means a credential was there, the warning about logging in means none was', () => {
  const refusal = 'npm error code E403\nnpm error 403 Forbidden - You cannot publish over the previously published versions: 0.24.1.\n';
  assert.equal(auth.classifyProbe(refusal), 'ok');
  const loggedOut = 'npm warn publish This command requires you to be logged in to https://registry.npmjs.org (dry-run)\n' + refusal;
  assert.equal(auth.classifyProbe(loggedOut), 'no-credentials', 'a dry run goes on after the warning; the warning is the verdict');
  assert.equal(auth.classifyProbe(''), 'unknown');
  assert.equal(auth.classifyProbe('npm notice Publishing to https://registry.npmjs.org with tag latest and public access (dry-run)\n+ @hmharness/kernel@0.24.2'), 'unknown', 'a version that was never published says nothing about credentials');
  assert.equal(auth.classifyProbe(undefined), 'unknown');
});

test('a line about to be printed loses anything shaped like a signed token', () => {
  assert.equal(auth.redactTokens('Authorization: Bearer eyJhbGciOi.eyJzdWIiOiIxMjMifQ.SflKxwRJSMeKKF2QT4f'), 'Authorization: Bearer <token>');
  assert.equal(auth.redactTokens('npm error code ENEEDAUTH\nnothing to hide'), 'npm error code ENEEDAUTH\nnothing to hide');
});

test('the workflow: the permission, no token, the npm both jobs install, and the probe is a job of its own that never publishes', () => {
  const wf = read('.github/workflows/publish.yml').replace(/\r\n/g, '\n');
  assert.match(wf, /^permissions:\n  contents: read\n  id-token: write\n/m);
  assert.ok(wf.indexOf('id-token: write') < wf.indexOf('\njobs:'), 'granted to every job, at the top');
  assert.doesNotMatch(wf, /secrets\./, 'no secret is read anywhere');
  assert.doesNotMatch(wf, /^\s*NODE_AUTH_TOKEN:/m, 'no token is handed to any step');
  const specs = [...wf.matchAll(/npm@\^(\d+\.\d+\.\d+)/g)].map((m) => m[1]);
  assert.deepEqual(specs, [auth.MIN_NPM, auth.MIN_NPM], 'both jobs install the npm the documentation names, before anything else');
  assert.match(wf, /type: boolean\n\s+default: false/);
  assert.match(wf, /  probe:\n    if: "github\.event_name == 'workflow_dispatch' && inputs\.probe"\n/);
  assert.match(wf, /run: node scripts\/npm-oidc-probe\.cjs\n/);
  assert.match(wf, /  publish:\n    if: "github\.event_name == 'push' \|\| inputs\.probe != true"\n/);
  assert.match(wf, /run: node scripts\/publish\.cjs\n/);
  assert.match(wf, /fetch-depth: 0/, 'the task set gate reads the history');
  const probeJob = wf.slice(wf.indexOf('\n  probe:'), wf.indexOf('\n  publish:'));
  assert.doesNotMatch(probeJob, /scripts\/publish\.cjs|npm publish/, 'the probe job cannot publish');
});

test('the probe always publishes in a dry run, and the executor proves the run first and preflights after', () => {
  const probe = read('scripts/npm-oidc-probe.cjs').replace(/\r\n/g, '\n');
  const publishes = [...probe.matchAll(/execSync\('npm publish[^\n']*/g)].map((m) => m[0]);
  assert.equal(publishes.length, 1, 'one place where the probe asks the CLI to publish');
  assert.match(publishes[0], /^execSync\('npm publish --dry-run --access public --registry /);
  assert.equal([...probe.matchAll(/npm publish (?!--dry-run)/g)].length, 0, 'nowhere is the CLI asked to publish for real');
  const executor = read('scripts/publish.cjs').replace(/\r\n/g, '\n');
  assert.match(executor, /authCheck\(\)\.then\(\(\) => \{ preflight\(\); return main\(\); \}\)/);
  assert.match(executor, /process\.env\.GITHUB_ACTIONS === 'true' \|\| authMode\(process\.env\) === 'oidc'/, 'in a workflow it is the exchange or nothing');
  assert.match(executor, /const stripped = withoutTokens\(process\.env\);\s+ENV = stripped\.env;/, 'and no token travels with it');
  assert.match(executor, /const ORDER = \[[^\]]+\]/, 'what publish-preflight.cjs reads');
  assert.match(read('package.json'), /--test-force-exit scripts\/__tests__\/publish-auth\.test\.cjs/, 'this file runs with the suite');
});

test('every package that is published names the repository npm has to match against', () => {
  const seen = [];
  for (const dirName of fs.readdirSync(path.join(REPO, 'packages'))) {
    const file = path.join(REPO, 'packages', dirName, 'package.json');
    if (!fs.existsSync(file)) continue;
    const pkg = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (pkg.private === true) continue;
    seen.push(pkg.name);
    assert.equal(pkg.repository && pkg.repository.url, 'git+https://github.com/swsgbl/hmharness.git', pkg.name + ' has no repository npm can match (the lsp package had none until 2026-12-17)');
  }
  assert.equal(seen.length, 16, 'the publish set');
});

// The only npm on the path: it records every call (its arguments, the directory it ran in,
// and whether a token was still in the environment when it ran) and says it is 11.21.3.
// Asked to publish, it answers as the CLI does for a version that is on the registry -
// without a credential for one package (extension), with one for the others.
function standInNpm(dir) {
  const log = path.join(dir, 'npm-calls.txt');
  fs.writeFileSync(path.join(dir, 'npm.cmd'), [
    '@echo off',
    'for %%i in ("%CD%") do set HERE=%%~ni',
    'set MARK=clean',
    'if defined NODE_AUTH_TOKEN set MARK=token-around',
    '>> "%FAKE_NPM_LOG%" echo %* %HERE% %MARK%',
    'echo %*|findstr /C:"--version">nul',
    'if not errorlevel 1 (',
    '  echo 11.21.3',
    '  exit /b 0',
    ')',
    'echo %CD%|findstr /C:"\\extension">nul',
    'if not errorlevel 1 echo npm warn publish This command requires you to be logged in to https://registry.npmjs.org ^(dry-run^)',
    'echo npm error You cannot publish over the previously published versions: 0.24.1.',
    'exit /b 1',
    '',
  ].join('\r\n'));
  return log;
}
// what the probe is run with off GitHub: the stand-in npm first on the path, no identity
// and no token of this process left in it
function standInEnv(dir, extra = {}) {
  const env = { ...process.env, PATH: dir + path.delimiter + process.env.PATH, FAKE_NPM_LOG: path.join(dir, 'npm-calls.txt'), ...extra };
  for (const name of ['GITHUB_ACTIONS', 'ACTIONS_ID_TOKEN_REQUEST_URL', 'ACTIONS_ID_TOKEN_REQUEST_TOKEN', 'NODE_AUTH_TOKEN', 'NPM_TOKEN', 'NODE_TEST_CONTEXT']) {
    if (!(name in extra)) delete env[name];
  }
  return env;
}
// the probe, run once. Not spawnSync: the stand-ins live in this process, and a blocked
// event loop answers nobody - the first version of this test timed out that way
const runProbe = (env, args = []) => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, ['scripts/npm-oidc-probe.cjs', ...args], { cwd: REPO, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (d) => { output += d; });
  child.stderr.on('data', (d) => { output += d; });
  const limit = setTimeout(() => child.kill(), 120_000);
  child.on('error', (e) => { clearTimeout(limit); reject(e); });
  child.on('close', (status) => { clearTimeout(limit); resolve({ status, output }); });
});

test('off GitHub the probe stops at its first check and never asks the CLI to publish - with no run identity, and with one GitHub refuses', { skip: process.platform !== 'win32' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hmh-oidc-probe-'));
  try {
    const log = standInNpm(dir);
    const calls = () => fs.readFileSync(log, 'utf8').split(/\r?\n/).filter(Boolean);

    const noRun = await runProbe(standInEnv(dir));
    assert.equal(noRun.status, 1, noRun.output);
    assert.match(noRun.output, /TRUSTED PUBLISHING NOT READY: this run has no ACTIONS_ID_TOKEN_REQUEST_URL/);
    assert.deepEqual(calls(), ['--version ' + path.basename(REPO) + ' clean'], 'the CLI was asked its version, nothing more');

    fs.rmSync(log);
    const refused = await runProbe(standInEnv(dir, { ...OIDC, ACTIONS_ID_TOKEN_REQUEST_URL: 'http://127.0.0.1:1/token' }));
    assert.equal(refused.status, 1, refused.output);
    assert.match(refused.output, /TRUSTED PUBLISHING NOT READY: GitHub did not hand out an ID token/);
    assert.deepEqual(calls(), ['--version ' + path.basename(REPO) + ' clean'], 'no token from GitHub, no publish: not even a dry one');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('with a stand-in GitHub, registry and npm: every package on the registry is probed in a dry run, one not on it is skipped, a package without a credential fails the run, a token found in the environment is taken out first, and nothing proved is not a pass', { skip: process.platform !== 'win32' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hmh-oidc-full-'));
  const log = standInNpm(dir);
  // what the registry holds: every package at its version (as the repository has them), or
  // - with `live` off, or for one package - nothing
  let live = true;
  const NOT_LIVE = '@hmharness/cli';
  const versionOf = new Map();
  for (const dirName of fs.readdirSync(path.join(REPO, 'packages'))) {
    const file = path.join(REPO, 'packages', dirName, 'package.json');
    if (!fs.existsSync(file)) continue;
    const pkg = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (pkg.private === true) continue;
    assert.equal(pkg.name, '@hmharness/' + dirName, 'the directory is the name, as the log of the stand-in npm will show it');
    versionOf.set(pkg.name, pkg.version);
  }
  const server = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url.startsWith('/token')) { res.end(JSON.stringify({ value: 'a.b.c' })); return; }
    const name = decodeURIComponent(req.url.slice(1));
    const version = versionOf.get(name);
    res.end(JSON.stringify({ versions: live && version && name !== NOT_LIVE ? { [version]: {} } : {} }));
  });
  try {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = 'http://127.0.0.1:' + server.address().port;
    // a token is in the environment on purpose: the probe must take it out before any publish
    const env = standInEnv(dir, { GITHUB_ACTIONS: 'true', ACTIONS_ID_TOKEN_REQUEST_URL: base + '/token?api-version=2.0', ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'the-request-secret', NODE_AUTH_TOKEN: 'npm_one' });
    const calls = () => fs.readFileSync(log, 'utf8').split(/\r?\n/).filter(Boolean);

    const probed = await runProbe(env, ['--registry', base]);
    const out = probed.output;
    assert.equal(probed.status, 1, out);
    assert.match(out, /taken out of the environment for this probe: NODE_AUTH_TOKEN/);
    assert.match(out, /npm 11\.21\.3 and an ID token from GitHub: asking the registry, package by package, publishing nothing/);
    assert.match(out, /OK      @hmharness\/kernel: the registry took this workflow's proof/);
    assert.match(out, /FAIL    @hmharness\/extension: no credential: the trusted publisher is missing, expired or does not match this run/);
    assert.match(out, /npm warn publish This command requires you to be logged in/, 'the lines the CLI said, with anything token-shaped taken out');
    assert.match(out, /SKIPPED @hmharness\/cli [\d.]+: not on npm yet - there is nothing to prove credentials against/);
    assert.match(out, /PROBE 14 ok, 1 failed, 1 skipped \(not on npm yet\)/, 'sixteen packages: one not on the registry, one without a credential');
    const lines = calls();
    assert.equal(lines.filter((l) => l === '--version ' + path.basename(REPO) + ' token-around').length, 1, 'the version once, before anything - and before the token was taken out');
    const publishes = lines.filter((l) => l.startsWith('publish '));
    assert.equal(publishes.length, 15, 'every package on the registry, in a dry run');
    const askedOf = [];
    for (const l of publishes) {
      const m = /^publish --dry-run --access public --registry (\S+) (\S+) clean$/.exec(l);
      assert.ok(m, 'each call is a dry run of one package, with no token around: ' + l);
      assert.equal(m[1], base);
      askedOf.push(m[2]);
    }
    assert.deepEqual(askedOf.sort(), [...versionOf.keys()].map((n) => n.slice('@hmharness/'.length)).filter((d) => d !== 'cli').sort());

    fs.rmSync(log);
    live = false;
    const nothing = await runProbe(env, ['--registry', base]);
    const out2 = nothing.output;
    assert.equal(nothing.status, 1, out2);
    assert.match(out2, /PROBE 0 ok, 0 failed, 16 skipped/);
    assert.match(out2, /NOTHING PROVED/);
    assert.deepEqual(calls().filter((l) => l.startsWith('publish')), [], 'nothing on the registry, nothing asked of the CLI');
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});
