/**
 * Publish preflight (scripts/publish-preflight.cjs)
 * npm publish in this repo is a THIRTEEN-package ordered set: kernel ->
 * observability -> evaluation -> sandbox -> cognitive -> environments ->
 * evolution -> domain-harmony -> domain-ops -> agent -> web -> cli ->
 * codexhost-bridge. This
 * script verifies everything npm pack/publish would complain about,
 * WITHOUT publishing anything:
 *   0. unit tests + typecheck pass (a compiling-but-broken build used to be
 *      publishable: freshness != correctness)
 *   1. every package builds (dist/ newer than every src file, or bin/ for source-only packages)
 *   2. the main/bin entry exists, bin shebang present where declared
 *   3. workspace deps referenced by shipped packages are declared in
 *      package.json (npm cannot resolve undeclared @hmharness/* on install)
 *   4. npm pack --dry-run succeeds per package (tarball contents sane)
 *   5. no secrets under any dist/ (the repo-publication red line)
 * Exit code 0 = safe to run the real `npm publish -w <pkg>` sequence.
 * (--skip-tests skips step 0 for offline republishing of an unchanged tree.)
 */
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const ORDER = ['kernel', 'observability', 'evaluation', 'sandbox', 'cognitive', 'environments', 'browser', 'extension', 'evolution', 'domain-harmony', 'domain-ops', 'lsp', 'agent', 'web', 'cli', 'codexhost-bridge'];
// TRAP GUARD (third recurrence — now machine-enforced): both publish
// manifests must stay in sync; a divergence means some package would skip
// preflight checks or ordered publishing. Fail loudly BEFORE any work.
{
  const publishSrc = fs.readFileSync(path.join(ROOT, 'scripts', 'publish.cjs'), 'utf8');
  const publishOrderMatch = /const ORDER = \[([^\]]+)\]/.exec(publishSrc);
  if (!publishOrderMatch) throw new Error('publish.cjs ORDER not found — manifest sync guard cannot run');
  const publishSet = new Set(publishOrderMatch[1].split(',').map((s) => s.trim().replace(/'/g, '')).filter(Boolean));
  const preflightSet = new Set(ORDER);
  const missingInPreflight = [...publishSet].filter((p) => !preflightSet.has(p));
  const missingInPublish = [...preflightSet].filter((p) => !publishSet.has(p));
  if (missingInPreflight.length || missingInPublish.length) {
    throw new Error(`ORDER manifests diverge: preflight missing [${missingInPreflight.join(', ')}], publish missing [${missingInPublish.join(', ')}] — fix BOTH lists`);
  }
}
// VERSION CONSISTENCY (2026-10-05 upgrade pack P0-Hygiene): the whole
// version surface must agree before anything ships — packages, CHANGELOG
// head, briefing note, website facade. Tag presence is warn-only until
// tag discipline covers every release.
{
  try {
    execSync('node scripts/version-consistency.cjs', { cwd: ROOT, encoding: 'utf8', stdio: 'inherit', timeout: 60_000 });
  } catch {
    console.error('  FAIL version consistency - refusing to publish a version-confused set');
    process.exit(1);
  }
}
const requested = process.argv.slice(2).filter((arg) => !arg.startsWith('-'));
const packages = requested.length ? requested : ORDER;
let failures = 0;
const fail = (msg) => { console.error('  FAIL ' + msg); failures++; };

// 0. build once (workspace packages resolve each other through dist/*.d.ts,
//    so typecheck needs the artifacts on a fresh checkout), then tests +
//    typecheck, before any per-package checks
if (!process.argv.includes('--skip-tests')) {
  console.log('== build + unit tests + typecheck');
  for (const cmd of ['npm run build', 'npm run typecheck', 'npm test']) {
    try {
      // 30min: the full suite took 8min on a fast runner and >15min on a slow
      // one — the old 900s cap killed npm test mid-run (exit!=0 with ZERO
      // "not ok" lines = the timeout signature), reading like a test failure
      // (2026-10-28 main CI false-red). Same lesson as publish.cjs's 600s.
      execSync(cmd, { cwd: ROOT, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 1800000 });
      console.log('  ' + cmd + ': ok');
    } catch (e) {
      // surface the FAILING TESTS, not just the output tail: node:test emits
      // "not ok N - name" mid-stream, which a tail-only dump silently loses
      // (this exact blind spot hid a flaky test from CI forensics for a day)
      const out = String(e.stdout || '') + String(e.stderr || '');
      const lines = out.split('\n');
      const blocks = [];
      lines.forEach((l, i) => {
        if (/^\s*not ok /.test(l) || /^# fail [1-9]/.test(l)) {
          blocks.push(lines.slice(Math.max(0, i - 2), i + 16).join('\n'));
        }
      });
      fail(cmd + ' failed - refusing to publish a broken build:\n' + (blocks.length ? blocks.join('\n----\n') : out.slice(-3000)));
    }
  }
}

for (const name of packages) {
  if (!ORDER.includes(name)) {
    fail('unknown package: ' + name + ' (expected one of ' + ORDER.join(', ') + ')');
    continue;
  }
  console.log('== @hmharness/' + name);
  const dir = path.join(ROOT, 'packages', name);
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  if (pkg.private === true) fail(name + ': package.json must not set private=true for npm publishing');
  const isSourcePackage = name === 'codexhost-bridge';
  const dist = path.join(dir, isSourcePackage ? 'bin' : 'dist');
  const sourceRoot = path.join(dir, isSourcePackage ? 'bin' : 'src');

  // 1. shipped implementation exists and is newer than its source input
  if (!fs.existsSync(dist)) { fail(name + ': no shipped implementation - run the build first'); continue; }
  let newestSrc = 0;
  const walk = (d) => {
    for (const f of fs.readdirSync(d, { withFileTypes: true })) {
      if (['node_modules', '__tests__'].includes(f.name)) continue;
      const p = path.join(d, f.name);
      if (f.isDirectory()) walk(p);
      else if (/\.(ts|mts)$/.test(f.name)) newestSrc = Math.max(newestSrc, fs.statSync(p).mtimeMs);
    }
  };
  walk(sourceRoot);
  const entry = pkg.main || (pkg.bin && Object.values(pkg.bin)[0]);
  const mainFile = path.join(dir, entry || '');
  if (!fs.existsSync(mainFile)) { fail(name + ': declared entry missing (' + entry + ')'); }
  else if (fs.statSync(mainFile).mtimeMs < newestSrc) { fail(name + ': shipped implementation is STALE (source newer) - rebuild before publish'); }

  // 2. bin shebang
  if (pkg.bin) {
    const binPath = path.join(dir, Object.values(pkg.bin)[0]);
    const head = fs.readFileSync(binPath, 'utf8').slice(0, 30);
    if (!head.startsWith('#!')) fail(name + ': bin ' + binPath + ' lacks a shebang');
  }

  // 3. workspace deps declared
  const deps = { ...pkg.dependencies };
  const shippedFiles = [];
  const collectFiles = (d) => {
    for (const f of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, f.name);
      if (f.isDirectory()) collectFiles(p);
      else if (/\.(js|mjs|cjs)$/.test(f.name)) shippedFiles.push(p);
    }
  };
  collectFiles(dist);
  const shippedDeps = shippedFiles
    .flatMap((f) => [...fs.readFileSync(f, 'utf8').matchAll(/['"](@hmharness\/[a-z-]+)['"]/g)].map((m) => m[1]));
  for (const d of new Set(shippedDeps)) {
    if (!deps[d]) fail(name + ': dist imports ' + d + ' but package.json does not declare it');
  }

  // 4. npm pack --dry-run
  try {
    const out = execSync('npm pack --dry-run', { cwd: dir, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 120000 });
    const m = out.match(/package size:\s*(.+)/);
    console.log('  pack: ' + (m ? m[1].trim() : 'ok'));
  } catch (e) { fail(name + ': npm pack --dry-run failed: ' + String(e.stderr || '').slice(0, 200)); }

  // 5. secret scan on dist (coarse)
  const secretRe = /(?:sk-[A-Za-z0-9]{20,}|nvapi-[A-Za-z0-9]{20,}|freellmapi-[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{30,}|\brc-[0-9a-f]{32,})/;
  let leaked = false;
  const scan = (d) => {
    for (const f of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, f.name);
      if (f.isDirectory()) scan(p);
      else if (/\.(js|mjs|cjs)$/.test(f.name) && secretRe.test(fs.readFileSync(p, 'utf8'))) { leaked = true; console.error('  LEAK in ' + p); }
    }
  };
  scan(dist);
  if (leaked) fail(name + ': secret-looking string in dist');
}

// 6. the repository itself (2026-12-05): the dist scan above looks for four
// shapes in shipped code only. Eight credentials were published from raw
// evidence exports and from a unit test that held them split into parts. The
// gate covers every file git knows, with the credentials configured on this
// machine as exact values, plain or spelled out from parts.
console.log('== repository secret gate');
// in process: the gate's main() prints its findings (path, line, fingerprint)
// and returns the exit code. No child process, so nothing can be swallowed.
try {
  const gateCode = require('./secret-gate.cjs').main(['--root', ROOT]);
  if (gateCode !== 0) fail('the repository secret gate did not pass (exit ' + gateCode + ') - see its findings above');
} catch (e) {
  fail('the repository secret gate could not run: ' + String((e && e.message) || e));
}

console.log(failures === 0 ? '\nPREFLIGHT OK - safe to publish in order: ' + packages.map((o) => '@hmharness/' + o).join(' -> ') : '\nPREFLIGHT FAILED: ' + failures + ' issue(s)');
process.exit(failures ? 1 : 0);
