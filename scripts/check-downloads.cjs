/**
 * Ask every address of the download center whether it still gives the file
 * the page lists: same name, same size, and (for the small ones) same SHA-256.
 *
 *   node scripts/check-downloads.cjs                      status + size of every address
 *   node scripts/check-downloads.cjs --hash               also hash every file under 2 MB
 *   node scripts/check-downloads.cjs --hash-all           also hash the large ones (about 110 MB)
 *   node scripts/check-downloads.cjs --selftest           the checker must fail a wrong size and a wrong checksum, and must not follow an address rewrite of the machine
 *   node scripts/check-downloads.cjs --proxy http://127.0.0.1:17892
 *
 * Not part of CI (it needs the network and four outside services): run it
 * before a site sync and after a release. The addresses come from
 * scripts/site-data.cjs, the same records the page is built from.
 */
const { spawnSync } = require('child_process');
const { createHash } = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DOWNLOADS } = require('./site-data.cjs');

const args = process.argv.slice(2);
const proxy = args.includes('--proxy') ? args[args.indexOf('--proxy') + 1] : '';
const hashAll = args.includes('--hash-all');
const SITES = ['https://swsgbl.github.io/hmharness/', 'https://ndtool.cn/hmharness/'];
const ON_GITHUB = (u) => /^https:\/\/(github\.com|raw\.githubusercontent\.com)\//.test(u);
const NULL = process.platform === 'win32' ? 'NUL' : '/dev/null';
// git reads the clone addresses with none of this machine's own configuration (the global
// and the system files are skipped). An address rewrite a developer configured for an
// accelerator (url.<base>.insteadOf) turned the clone line "unreadable" on 2026-12-17
// while the address itself answered in a second: a visitor has no such rewrite. The
// proxy is passed on the command line, as before.
const gitAlone = (args) => spawnSync('git', args, { encoding: 'utf8', timeout: 90000, env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: NULL } });

const curl = (url, extra) => spawnSync('curl', ['-s', '-L', '--max-time', '90', ...(proxy && ON_GITHUB(url) ? ['-x', proxy] : []), ...extra, url],
  { encoding: 'buffer', maxBuffer: 512 << 20 });
// the Windows build of curl ends the lines of a -w report with CRLF: split on either
const report = (r) => r.stdout.toString().split(/\r?\n/).map((s) => s.trim());
// "000" is curl's "no answer at all" (a line that went away for a moment), not a server's
// verdict: one more try before it is reported, an HTTP error status is final
const status = (url, attempt = 0) => {
  const [code = '', type = ''] = report(curl(url, ['-I', '-o', NULL, '-w', '%{http_code}\n%header{content-type}']));
  if (code === '000' && attempt < 1) return status(url, attempt + 1);
  return { code, type: type.split(';')[0].trim() };
};
const size = (url) => {
  const n = Number(report(curl(url, ['-I', '-o', NULL, '-w', '%header{content-length}']))[0]);
  return Number.isFinite(n) && n > 0 ? n : null;
};
const sha256 = (url) => {
  const r = curl(url, ['-o', '-']);
  return r.status === 0 ? createHash('sha256').update(r.stdout).digest('hex') : null;
};
const mb = (n) => (n / 1048576).toFixed(n > 10 * 1048576 ? 0 : 1) + ' MB';

/** One address of one file. `doHash` says whether the bytes are read. */
function checkFile(f, channel, url, doHash) {
  const s = status(url);
  if (s.code !== '200') return { ok: false, line: `${f.name} [${channel}] HTTP ${s.code || 'no answer'}  ${url}` };
  const n = size(url);
  if (n !== null && n !== f.size) return { ok: false, line: `${f.name} [${channel}] size ${n}, the page lists ${f.size}  ${url}` };
  if (f.sha256 && doHash) {
    const h = sha256(url);
    if (h !== f.sha256) return { ok: false, line: `${f.name} [${channel}] sha256 ${h ? 'DIFFERS: ' + h.slice(0, 12) : 'unreadable'}  ${url}` };
    return { ok: true, line: `${f.name} [${channel}] 200 ${n === null ? 'length not declared' : mb(n)}, sha256 matches` };
  }
  return { ok: true, line: `${f.name} [${channel}] 200 ${n === null ? 'length not declared' : mb(n)}` };
}

if (args.includes('--selftest')) {
  // the small attachment, read for real: a record off by one byte and a record with
  // another checksum must both be refused, or the checker proves nothing when it says OK
  const f = DOWNLOADS.desktop.files.find((x) => x.size < 2 * 1048576);
  const url = f.channels[0][1];
  const right = checkFile(f, 'github', url, true);
  const wrongSize = checkFile({ ...f, size: f.size + 1 }, 'github', url, false);
  const wrongHash = checkFile({ ...f, sha256: '0'.repeat(64) }, 'github', url, true);
  const missing = checkFile({ ...f, size: null }, 'github', url.replace(/\.hap$/, '.missing'), false);
  const good = right.ok && !wrongSize.ok && !wrongHash.ok && !missing.ok;
  for (const r of [right, wrongSize, wrongHash, missing]) console.log(`${r.ok ? 'OK ' : 'BAD'} ${r.line}`);
  // and git must not follow an address rewrite of the machine (found 2026-12-17): one
  // written into the file git is pointed at is seen by a plain git, and must not be seen
  // by the one the checker runs. Offline.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hmh-dl-rewrite-'));
  const cfg = path.join(dir, 'gitconfig');
  fs.writeFileSync(cfg, '[url "https://example.invalid/"]\n\tinsteadOf = https://github.com/\n');
  const was = process.env.GIT_CONFIG_GLOBAL;
  process.env.GIT_CONFIG_GLOBAL = cfg;
  const ask = ['config', '--get', 'url.https://example.invalid/.insteadOf'];
  const plain = spawnSync('git', ask, { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' } });
  const alone = gitAlone(ask);
  if (was === undefined) delete process.env.GIT_CONFIG_GLOBAL; else process.env.GIT_CONFIG_GLOBAL = was;
  fs.rmSync(dir, { recursive: true, force: true });
  const plainSees = plain.status === 0 && plain.stdout.includes('https://github.com/');
  const rewriteIgnored = plainSees && alone.status !== 0;
  console.log(rewriteIgnored ? 'OK a global address rewrite is seen by a plain git, and not by the checker'
    : plainSees ? 'BAD the checker follows a global address rewrite' : 'BAD a global address rewrite is not seen even by a plain git - this probe proves nothing here');
  const all = good && rewriteIgnored;
  console.log(all ? 'the checker reads the file and refuses a wrong size, a wrong checksum and a missing file, and does not follow an address rewrite' : 'SELFTEST FAILED: the checker would pass a record it should refuse, or follows an address rewrite');
  process.exit(all ? 0 : 1);
}

let bad = 0;
const say = (r) => { if (!r.ok) bad++; console.log(`${r.ok ? 'OK ' : 'BAD'} ${r.line}`); };
for (const f of [...DOWNLOADS.desktop.files, ...DOWNLOADS.sheets]) {
  const lines = f.channels || SITES.map((site) => [`site: ${site}`, site + f.url]);
  for (const [channel, url] of lines) say(checkFile(f, channel, url, hashAll || args.includes('--hash') && f.size <= 2 * 1048576));
}
// archives that are made on request have no size to compare: only that they are an archive
for (const [channel, url] of DOWNLOADS.source.zip) {
  const s = status(url);
  say({ ok: s.code === '200' && s.type === 'application/zip', line: `source zip [${channel}] HTTP ${s.code} ${s.type}  ${url}` });
}
// the npm record: the page reads it when it opens; the fallback in the data must not be older
for (const [channel, base] of [['npm', 'https://registry.npmjs.org'], ['mirror', 'https://registry.npmmirror.com']]) {
  let j = null;
  try { j = JSON.parse(curl(`${base}/@hmharness/cli/latest`, []).stdout.toString()); } catch { /* said below */ }
  const same = !!(j && j.dist) && j.version === DOWNLOADS.npm.version && j.dist.tarball === DOWNLOADS.npm.tarballs[channel];
  say({ ok: same, line: `npm record [${channel}] latest ${j && j.version}, tarball ${j && j.dist && j.dist.tarball}${same ? '' : ` - the page's fallback in scripts/site-data.cjs says ${DOWNLOADS.npm.version}`}` });
}
// the clone addresses answer with the head of main
for (const [channel, url] of DOWNLOADS.source.clone) {
  const r = gitAlone(['-c', `http.proxy=${proxy && ON_GITHUB(url) ? proxy : ''}`, 'ls-remote', url, 'refs/heads/main']);
  const head = (/^[0-9a-f]{40}(?=\s+refs\/heads\/main)/m.exec(r.stdout || '') || [''])[0];
  say({ ok: head.length === 40, line: `clone [${channel}] main at ${head.slice(0, 7) || 'unreadable'}  ${url}` });
}
console.log(bad ? `${bad} address(es) NOT ok` : 'every download address gives the listed file');
process.exit(bad ? 1 : 0);
