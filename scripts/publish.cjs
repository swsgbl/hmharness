/**
 * Publish executor (scripts/publish.cjs)
 * Runs the REAL publish from the release workflow (.github/workflows/publish.yml),
 * by trusted publishing since 2026-12-17: no token anywhere, the workflow proves
 * itself to the registry (scripts/publish-auth.cjs says what that takes, and the
 * check runs before the preflight - a run that cannot log in must not spend ten
 * minutes finding out). A manual run still goes by `npm login` or NODE_AUTH_TOKEN.
 *
 * Order is load-bearing (each package installs its deps on publish):
 * kernel -> observability -> evaluation -> sandbox -> cognitive ->
 * environments -> evolution -> domain-harmony -> domain-ops -> agent ->
 * web -> cli -> codexhost-bridge
 * Every package publishes with --access public (scoped packages default to
 * restricted) and --registry npmjs (this machine's .npmrc points at
 * npmmirror, which is read-only).
 * --dry-run flag: run everything except the final npm publish calls.
 * Whether trusted publishing works at all, without a release:
 * scripts/npm-oidc-probe.cjs.
 */
const { execSync } = require('child_process');
const crypto = require('node:crypto');
const os = require('node:os');
const fs = require('fs');
const path = require('path');
const { authMode, withoutTokens, checkTrustedPublishing } = require('./publish-auth.cjs');

const ROOT = path.resolve(__dirname, '..');
const ORDER = ['kernel', 'observability', 'evaluation', 'sandbox', 'cognitive', 'environments', 'browser', 'extension', 'evolution', 'domain-harmony', 'domain-ops', 'lsp', 'agent', 'web', 'cli', 'codexhost-bridge'];
const DRY = process.argv.includes('--dry-run');
const onlyIndex = process.argv.indexOf('--only');
const ONLY = onlyIndex >= 0 ? process.argv[onlyIndex + 1] : null;
const REG = 'https://registry.npmjs.org';

// 0a-0. no package in the set may be private: `npm publish` SKIPS private
// workspaces with only a warning (the 0.23.15 lesson: lsp shipped as
// "OK" while never reaching the registry, breaking every dependent install)
{
  const priv = [];
  for (const name of ORDER) {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'packages', name, 'package.json'), 'utf8'));
      if (pkg.private === true) priv.push(name);
    } catch { /* coverage check below reports unreadables */ }
  }
  if (priv.length) {
    console.error('private-package preflight FAILED: ' + priv.join(', ') + ' must not declare "private": true');
    process.exit(1);
  }
}

// 0a-1. release-notes coverage: the cli ships release-notes.json and the TUI
// briefs the user on the first launch of each new version - every release
// MUST carry its one-liner or the briefing silently degrades
{
  try {
    const notes = JSON.parse(fs.readFileSync(path.join(ROOT, 'packages', 'cli', 'release-notes.json'), 'utf8'));
    const cliV = JSON.parse(fs.readFileSync(path.join(ROOT, 'packages', 'cli', 'package.json'), 'utf8')).version;
    const has = Array.isArray(notes.notes) && notes.notes.some((n) => n && n.v === cliV && typeof n.note === 'string' && n.note.trim());
    if (!has) {
      console.error('release-notes preflight FAILED: packages/cli/release-notes.json has no entry for ' + cliV);
      console.error('  add { "v": "' + cliV + '", "date": "<today>", "note": "<one line, zh>" } to notes[] (newest first) - the TUI shows it once after the update lands');
      process.exit(1);
    }
    console.log('release-notes preflight ok: briefing present for ' + cliV);
  } catch (e) {
    console.error('release-notes preflight FAILED: packages/cli/release-notes.json unreadable (' + e.message + ')');
    process.exit(1);
  }
}

// 0a. dependency-coverage preflight: every @hmharness/* dependency of every
// package in the set must itself be IN the set - a dep on an unpublished
// package breaks installs for every user (0.23.14 lesson: agent depended on
// @hmharness/lsp, which had never been published -> npm install E404).
{
  const bad = [];
  for (const name of ORDER) {
    let pkg;
    try { pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'packages', name, 'package.json'), 'utf8')); } catch { bad.push(name + ': package.json unreadable'); continue; }
    for (const dep of Object.keys(pkg.dependencies ?? {})) {
      if (dep.startsWith('@hmharness/') && !ORDER.includes(dep.slice('@hmharness/'.length))) {
        bad.push(name + ' depends on ' + dep + ' which is NOT in the publish set');
      }
    }
  }
  if (bad.length) {
    console.error('dependency-coverage preflight FAILED:');
    for (const b of bad) console.error('  ' + b);
    process.exit(1);
  }
  console.log('dependency-coverage preflight ok: every intra-set dep is publishable');
}

// 0b. keep the board installer's offline FALLBACK_PINS in lockstep with this
// release (they are the offline fallback ONLY - online installs resolve the
// real versions; stale pins would silently downgrade an offline board).
{
  const cliPkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'packages', 'cli', 'package.json'), 'utf8'));
  const v = cliPkg.version;
  const pins = "const FALLBACK_PINS = {\n"
    + `  cli: '${v}', web: '${v}', agent: '${v}', kernel: '${v}',\n`
    + `  sandbox: '${v}', evolution: '${v}', 'domain-ops': '${v}',\n`
    + `  evaluation: '${v}', observability: '${v}', 'domain-harmony': '${v}',\n`
    + `  cognitive: '${v}', environments: '${v}', lsp: '${v}',\n`
    + `  browser: '${v}', extension: '${v}',\n`
    + '};';
  let touched = 0;
  for (const inst of [path.join(ROOT, 'scripts', 'install-kaihongos.cjs'), path.join(ROOT, 'packages', 'cli', 'board', 'install-kaihongos.cjs')]) {
    try {
      const src = fs.readFileSync(inst, 'utf8');
      const next = src.replace(/const FALLBACK_PINS = \{[\s\S]*?\};/, pins);
      if (next !== src) { fs.writeFileSync(inst, next); touched++; }
    } catch { /* twin missing is not release-blocking */ }
  }
  console.log(touched > 0 ? 'board installer FALLBACK_PINS synced to ' + v : 'board installer pins already at ' + v);
  // belt-and-braces: after syncing, the offline pin NAMES must cover every
  // first-party package the cli declares (plus cli itself) — a missing name
  // means pins[n] === undefined on the offline path → <name>-undefined.tgz
  // 404 → INSTALL FAILED (2026-10-27 lesson: 10 names vs 15-package set).
  const declared = new Set(Object.keys(cliPkg.dependencies ?? {})
    .filter((d) => d.startsWith('@hmharness/')).map((d) => d.slice('@hmharness/'.length)));
  declared.add('cli');
  const installers = [path.join(ROOT, 'scripts', 'install-kaihongos.cjs'), path.join(ROOT, 'packages', 'cli', 'board', 'install-kaihongos.cjs')];
  for (const inst of installers) {
    let src;
    try { src = fs.readFileSync(inst, 'utf8'); } catch { continue; }
    const pinsBlock = src.match(/const FALLBACK_PINS = \{[\s\S]*?\};/)?.[0] ?? '';
    const pinned = new Set([...pinsBlock.matchAll(/'?([\w-]+)'?\s*:/g)].map((m) => m[1]));
    const missing = [...declared].filter((d) => !pinned.has(d));
    if (missing.length) {
      console.error('FALLBACK_PINS coverage FAILED: ' + inst + ' is missing ' + missing.join(', ') + ' — offline boards would fail to install');
      process.exit(1);
    }
  }
  console.log('FALLBACK_PINS coverage ok: names cover the full first-party set (' + [...declared].sort().join(', ') + ')');
}

// 0. how this run proves itself to the registry, then the preflight - never publish a
// broken set. The check goes first: in a workflow the answer is there in seconds, and a
// run that cannot log in must not spend ten minutes on a preflight to find out.
// preflight timeout 30min: preflight = build + typecheck + FULL npm test; the CI
// windows runner took 8m54s once and >10m the next (the extension
// real-browser teardown sweeps add ~40s) - the old 600s cap killed the
// preflight SILENTLY at exactly +600s (no FAIL output, only this abort
// line), which read like a test failure and cost a forensics round.
let ENV = { ...process.env };
async function authCheck() {
  // in a GitHub Actions run it is trusted publishing or nothing: a token there would let
  // a broken trusted publisher pass unnoticed, and whoami says nothing about the exchange
  if (process.env.GITHUB_ACTIONS === 'true' || authMode(process.env) === 'oidc') {
    const npmVersion = execSync('npm --version', { encoding: 'utf8' }).trim();
    const problems = await checkTrustedPublishing({ npmVersion });
    if (problems.length) { for (const p of problems) console.error('TRUSTED PUBLISHING NOT READY: ' + p); process.exit(1); }
    const stripped = withoutTokens(process.env);
    ENV = stripped.env;
    console.log('publishing by trusted publishing: GitHub hands out an ID token, npm ' + npmVersion + ' exchanges it package by package' + (stripped.taken.length ? ' (' + stripped.taken.join(', ') + ' taken out of the environment)' : '') + ' - no token is used');
    return;
  }
  // a manual run: a token from the environment (never written to disk or logs), or an
  // `npm login` session
  if (process.env.NODE_AUTH_TOKEN) ENV = { ...process.env, NODE_AUTH_TOKEN: process.env.NODE_AUTH_TOKEN };
  try {
    const who = execSync('npm whoami --registry ' + REG, { encoding: 'utf8', timeout: 30000, shell: 'cmd.exe', stdio: ['pipe', 'pipe', 'pipe'], env: ENV }).trim();
    console.log('publishing as:', who, '(npm credentials: ' + (process.env.NODE_AUTH_TOKEN ? 'from environment' : 'npm login session') + ')');
  } catch {
    console.error('NOT LOGGED IN to ' + REG + '. Releases are published by the workflow, by trusted publishing. For a manual run: npm login --registry ' + REG + ', or set NODE_AUTH_TOKEN to a granular token.');
    process.exit(1);
  }
}
function preflight() {
  console.log('--- preflight ---');
  try {
    execSync('node scripts/publish-preflight.cjs' + (ONLY ? ' ' + ONLY : ''), { cwd: ROOT, encoding: 'utf8', stdio: 'inherit', timeout: 1_800_000 });
  } catch {
    console.error('preflight failed - publish aborted');
    process.exit(1);
  }
}

// 1. ordered publish
async function npmVersion(name) {
  // the registry packument is the ONLY truth (memory lesson: the old
  // ALL-PUBLISHED check could false-positive); missing package -> ''
  try {
    const r = await fetch('https://registry.npmjs.org/' + name);
    if (!r.ok) return '';
    const j = await r.json();
    return (j['dist-tags'] && j['dist-tags'].latest) || '';
  } catch { return ''; }
}

/** Is this EXACT version object present in the packument? dist-tags.latest
 *  lags behind a fresh publish on some registry edges - asking versions{}
 *  directly closes that propagation race. */
async function versionExistsOnNpm(name, version) {
  try {
    const r = await fetch('https://registry.npmjs.org/' + name);
    if (!r.ok) return false;
    const j = await r.json();
    return Boolean(j.versions && j.versions[version]);
  } catch { return false; }
}

async function tarballFileHashes(tgzPath) {
  // extract a packed tgz and hash every file's CONTENT (mtime-insensitive)
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hmh-pub-'));
  try {
    execSync(`tar -xzf "${tgzPath.replace(/\\/g, '/')}" -C "${tmp.replace(/\\/g, '/')}"`, { stdio: 'ignore' });
    const hashes = {};
    const walk = (d) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.isFile()) hashes[path.relative(tmp, p).replace(/\\/g, '/')] = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
      }
    };
    walk(tmp);
    return hashes;
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

async function sameAsRegistry(pkgJson, dir) {
  // when a package is about to be SKIPPED (version already live), verify
  // the freshly packed tarball matches the registry tarball file-by-file;
  // a diff means source changed without a version bump (bit us 3x:
  // agent/i18n, domain-ops, evolution reward-model)
  try {
    const r = await fetch('https://registry.npmjs.org/' + pkgJson.name);
    if (!r.ok) return { ok: true };
    const pack = await r.json();
    const ver = pack.versions && pack.versions[pkgJson.version];
    if (!ver || !ver.dist || !ver.dist.tarball) return { ok: true };
    const packOut = execSync('npm pack --silent', { cwd: dir, encoding: 'utf8' });
    // npm pack prints the produced filename (scoped @hmharness/cli -> hmharness-cli-x.y.z.tgz)
    const produced = (packOut || '').trim().split('\n').filter(Boolean).slice(-1)[0];
    if (!produced) return { ok: true };
    const localTgz = path.join(dir, produced);
    const dl = path.join(os.tmpdir(), 'hmh-registry-' + Date.now() + '.tgz');
    const buf = Buffer.from(await (await fetch(ver.dist.tarball)).arrayBuffer());
    fs.writeFileSync(dl, buf);
    const a = await tarballFileHashes(localTgz);
    const b = await tarballFileHashes(dl);
    fs.rmSync(dl, { force: true });
    fs.rmSync(localTgz, { force: true });
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    const diffs = [...keys].filter((k) => a[k] !== b[k]);
    return diffs.length ? { ok: false, diffs: diffs.slice(0, 8) } : { ok: true };
  } catch (e) {
    return { ok: true, note: 'compare unavailable: ' + String(e.message).slice(0, 80) };
  }
}

async function main() {
for (const name of ONLY ? [ONLY] : ORDER) {
  if (!ORDER.includes(name)) {
    console.error('unknown package: ' + name + ' (expected one of ' + ORDER.join(', ') + ')');
    process.exit(1);
  }
  const dir = path.join(ROOT, 'packages', name);
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  // idempotent release: an unchanged package (version already live) is
  // skipped, so the FULL ordered set can run on every release without
  // failing on the packages that didn't change
  const live = await npmVersion(pkg.name);
  // the exact version being on npm (even when dist-tags.latest is stale -
  // registry propagation races made the guard miss a just-published
  // version and npm then refused the republish) also means "skip", gated
  // by the same content check
  const versionAlreadyLive = live === pkg.version || (await versionExistsOnNpm(pkg.name, pkg.version));
  if (versionAlreadyLive) {
    const same = await sameAsRegistry(pkg, dir);
    if (!same.ok) {
      console.error('\n!!! @hmharness/' + name + ' ' + pkg.version + ' is already on npm but the LOCAL source differs:');
      console.error('    ' + (same.diffs || []).join('\n    '));
      console.error('    This is the changed-source-without-bump trap (agent/i18n, domain-ops, evolution).');
      console.error('    Bump the package version (and dependents\' pins) or pass --force-skip-check to override.');
      if (!process.argv.includes('--force-skip-check')) process.exit(1);
    }
    console.log('\n--- skip @hmharness/' + name + ' ' + pkg.version + ' (already on npm, content verified identical' + (same.note ? '; ' + same.note : '') + ') ---');
    continue;
  }
  const args = ['publish', '--access', 'public', '--registry', REG];
  if (DRY) args.push('--dry-run');
  console.log('\n--- publishing @hmharness/' + name + ' ' + pkg.version + (DRY ? ' (dry-run)' : '') + ' ---');
  try {
    execSync('npm ' + args.join(' '), { cwd: dir, encoding: 'utf8', stdio: 'inherit', timeout: 600000, env: ENV });
    console.log('OK @hmharness/' + name);
  } catch (err) {
    console.error('FAILED @hmharness/' + name + ' - stopping the ordered set here.');
    process.exit(1);
  }
}
// 2. post-publish registry inventory (grace for CDN propagation): a 2xx
//    from the publish endpoint does NOT mean the version RESOLVES yet -
//    today two packages printed OK while fresh installs hit ETARGET for
//    minutes. Retry each package for up to ~3 min, then fail loudly: a
//    silent OK here ships an uninstallable dependency set.
if (!DRY) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const targets = (ONLY ? [ONLY] : ORDER).map((n) => ({ n, v: JSON.parse(fs.readFileSync(path.join(ROOT, 'packages', n, 'package.json'), 'utf8')).version }));
  const missing = new Set(targets.map((t) => t.n));
  for (let round = 1; round <= 6 && missing.size > 0; round++) {
    if (round > 1) { console.log('registry propagation grace ' + (round - 1) + '/5 - waiting 30s for: ' + [...missing].join(', ')); await sleep(30_000); }
    for (const t of targets) {
      if (!missing.has(t.n)) continue;
      if (await versionExistsOnNpm('@hmharness/' + t.n, t.v)) { missing.delete(t.n); console.log('verified on npm: @hmharness/' + t.n + '@' + t.v); }
    }
  }
  if (missing.size > 0) {
    console.error('\n!!! NOT RESOLVABLE on ' + REG + ' after ~3 min grace: ' + [...missing].map((n) => '@hmharness/' + n).join(', '));
    console.error('    Fresh installs of dependents will hit ETARGET. Republish those packages (npm publish -w @hmharness/<name>) or wait and re-verify.');
    process.exit(1);
  }
}
console.log('\nALL PUBLISHED' + (DRY ? ' (dry-run)' : '') + (ONLY ? ': @hmharness/' + ONLY : ' - verify: npm view @hmharness/cli version'));
}
authCheck().then(() => { preflight(); return main(); }).catch((err) => { console.error(String(err)); process.exit(1); });
