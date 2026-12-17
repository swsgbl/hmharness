/**
 * Does trusted publishing work for every package, without publishing anything?
 * (scripts/npm-oidc-probe.cjs)
 *
 *   node scripts/npm-oidc-probe.cjs [--only <directory under packages/>] [--registry <url>]
 *
 * The publish workflow runs this when it is dispatched with probe=true; a GitHub Actions
 * run is the only place where the exchange can happen. For each package of the publish
 * set whose version is already on npm, it runs `npm publish --dry-run` and reads what the
 * CLI said: with the exchanged token the CLI goes on and refuses to publish over the
 * version that is there; without one it says the run is not logged in
 * (scripts/publish-auth.cjs, classifyProbe).
 *
 * Nothing is published: --dry-run is not optional here, and a version that is not on npm
 * yet is left alone - a dry run of it prints a tarball listing and proves nothing. A token
 * found in the environment is taken out first: with one around, a broken trusted publisher
 * would read as fine.
 *
 * What it cannot see: whether the trusted publisher may publish directly or only stage.
 * The first real publish shows that.
 */
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { checkTrustedPublishing, withoutTokens, classifyProbe, redactTokens } = require('./publish-auth.cjs');

const ROOT = path.resolve(__dirname, '..');
// the registry that is asked, and named in the dry run. --registry points the tests at a
// stand-in; the workflow passes nothing
const regIndex = process.argv.indexOf('--registry');
const REG = regIndex >= 0 ? process.argv[regIndex + 1] : 'https://registry.npmjs.org';
const onlyIndex = process.argv.indexOf('--only');
const ONLY = onlyIndex >= 0 ? process.argv[onlyIndex + 1] : null;

// every package that would be published: one directory under packages/, not private
function publishSet() {
  const out = [];
  for (const dirName of fs.readdirSync(path.join(ROOT, 'packages'))) {
    const dir = path.join(ROOT, 'packages', dirName);
    if (!fs.existsSync(path.join(dir, 'package.json'))) continue;
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    if (pkg.private === true) continue;
    out.push({ dirName, dir, name: pkg.name, version: pkg.version });
  }
  return ONLY ? out.filter((p) => p.dirName === ONLY) : out;
}

async function versionOnNpm(name, version) {
  try {
    const r = await fetch(REG + '/' + name);
    if (!r.ok) return false;
    const j = await r.json();
    return Boolean(j.versions && j.versions[version]);
  } catch { return false; }
}

async function main() {
  const npmVersion = execSync('npm --version', { encoding: 'utf8' }).trim();
  const problems = await checkTrustedPublishing({ npmVersion });
  if (problems.length) {
    for (const p of problems) console.error('TRUSTED PUBLISHING NOT READY: ' + p);
    return 1;
  }
  console.log('npm ' + npmVersion + ' and an ID token from GitHub: asking the registry, package by package, publishing nothing');
  const { env, taken } = withoutTokens(process.env);
  if (taken.length) console.log('taken out of the environment for this probe: ' + taken.join(', '));
  const set = publishSet();
  if (!set.length) { console.error('nothing to probe' + (ONLY ? ': no such package directory under packages/: ' + ONLY : '')); return 1; }

  const ok = [], failed = [], skipped = [];
  for (const p of set) {
    if (!(await versionOnNpm(p.name, p.version))) {
      skipped.push(p);
      console.log('SKIPPED ' + p.name + ' ' + p.version + ': not on npm yet - there is nothing to prove credentials against');
      continue;
    }
    let output = '';
    try {
      output = execSync('npm publish --dry-run --access public --registry ' + REG, { cwd: p.dir, encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'], timeout: 180000 });
    } catch (e) {
      output = String((e && e.stdout) || '') + String((e && e.stderr) || '');
    }
    const verdict = classifyProbe(output);
    if (verdict === 'ok') { ok.push(p); console.log('OK      ' + p.name + ': the registry took this workflow\'s proof'); continue; }
    failed.push(p);
    const why = verdict === 'no-credentials'
      ? 'no credential: the trusted publisher is missing, expired or does not match this run'
      : 'the CLI said nothing this probe can read (exit without the usual lines)';
    console.log('FAIL    ' + p.name + ': ' + why);
    for (const line of redactTokens(output).split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(-6)) console.log('          ' + line.slice(0, 200));
  }
  console.log(`\nPROBE ${ok.length} ok, ${failed.length} failed, ${skipped.length} skipped` + (skipped.length ? ' (not on npm yet)' : ''));
  if (ok.length === 0) { console.error('NOTHING PROVED: no package had a version on npm to prove credentials against'); return 1; }
  console.log('The probe sees the exchange only: whether each trusted publisher may publish directly, or only stage, the first real publish shows.');
  return failed.length ? 1 : 0;
}

main().then((code) => { process.exitCode = code; }).catch((err) => { console.error(redactTokens(String(err))); process.exitCode = 1; });
