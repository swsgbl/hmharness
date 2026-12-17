/**
 * Every rule of scripts/check-website.cjs, tried on a page that was broken on purpose.
 * For each: a copy of the site, one change, the guard on the copy, and the rule that
 * must say so. A change whose anchor is not in the copy throws (a mutant that did not
 * apply cannot pass). The unbroken copy must pass, or nothing below means anything.
 *
 * A rule that cannot fail is a rule that is not checking: a rule added to the guard
 * gets its mutant here, and two blocks that must pass stay here as well.
 *
 * Run: node scripts/check-website.mutants.cjs   (CI runs it after the guard.)
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const SRC = path.join(__dirname, '..', 'website');
const GUARD = path.join(__dirname, 'check-website.cjs');

// the pages, the shared files, the text files they link, and the index of each linked folder
const keep = (s) => {
  const rel = path.relative(SRC, s).split(path.sep).join('/');
  if (rel === '') return true;
  if (!rel.includes('/')) return true;
  if (rel.startsWith('assets/')) return true;
  return rel === 'evidence/index.html' || /^evidence-ds-\d{4}-\d{2}\/index\.html$/.test(rel);
};
function copyOf() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hmh-website-mutant-'));
  fs.cpSync(SRC, dir, { recursive: true, filter: keep });
  return dir;
}
const file = (root, name) => path.join(root, name);
const load = (root, name) => fs.readFileSync(file(root, name), 'utf8');
const save = (root, name, text) => fs.writeFileSync(file(root, name), text, 'utf8');

// one change, on a line: the anchor must be there the number of times the change needs
function once(root, name, from, to, times = 1) {
  const text = load(root, name);
  const found = text.split(from).length - 1;
  if (found !== times) throw new Error(`${name}: "${from}" is there ${found} times, not ${times}`);
  save(root, name, text.split(from).join(to));
}
const beforeBody = (root, name, add) => once(root, name, '</body>', add + '\n</body>');
const beforeMainEnd = (root, name, add) => {
  const text = load(root, name), at = text.lastIndexOf('</main>');
  if (at < 0) throw new Error(`${name}: no </main>`);
  save(root, name, text.slice(0, at) + add + '\n' + text.slice(at));
};
// take out the first line of a dictionary (after its opening brace)
const dropKey = (root, which) => {
  const text = load(root, 'index.html');
  const open = text.search(new RegExp('\\n\\s*' + which + ': \\{'));
  if (open < 0) throw new Error(`no "${which}: {" in the homepage`);
  const m = /\n\s+([a-z0-9_]+): /.exec(text.slice(open + 1));
  if (!m) throw new Error(`no key line after "${which}: {"`);
  const lineStart = open + 1 + m.index, lineEnd = text.indexOf('\n', lineStart + 1);
  save(root, 'index.html', text.slice(0, lineStart) + text.slice(lineEnd));
};
const SITE = 'https://swsgbl.github.io/hmharness/';

const FAQ = 'faq.html', PROV = 'evidence-provenance.html', NOTFOUND = '404.html';
// [what was broken, the change, the rule that must say so (null: nothing is broken)]
const MUTANTS = [
  ['the copy as it is', () => {}, null],
  ['a block that does not parse', (r) => beforeBody(r, FAQ, '<script>var = 1;</script>'), 'SCRIPT-SYNTAX-FAIL'],
  ['the shared script does not parse', (r) => save(r, 'assets/site.js', load(r, 'assets/site.js') + '\nvar = ;\n'), 'SCRIPT-SYNTAX-FAIL'],
  // found 2026-12-13: the script before first paint declared `var t`, the page script
  // `const t`; each parsed, the page script was dead
  ['two blocks, one name (var and const)', (r) => beforeBody(r, FAQ, '<script>var clashA = 1;</script>\n<script>const clashA = 2;</script>'), 'SCRIPT-SCOPE'],
  ['two blocks, one name (let twice)', (r) => beforeBody(r, NOTFOUND, '<script>let clashB = 1;</script>\n<script>let clashB = 2;</script>'), 'SCRIPT-SCOPE'],
  ['two blocks, two names', (r) => beforeBody(r, FAQ, '<script>var clashC = 1;</script>\n<script>const clashD = 2;</script>'), null],
  ['a stylesheet from another site', (r) => beforeBody(r, FAQ, '<link rel="stylesheet" href="https://cdn.example.invalid/x.css">'), 'THIRD-PARTY-RESOURCE'],
  ['a script from another site', (r) => beforeBody(r, FAQ, '<script src="https://cdn.example.invalid/x.js"></script>'), 'THIRD-PARTY-RESOURCE'],
  ['an inline handler', (r) => once(r, FAQ, '<a class="skip" href="#main">', '<a class="skip" href="#main" onclick="go()">'), 'INLINE-HANDLER'],
  ['overflow hidden on the body', (r) => beforeBody(r, FAQ, '<style>body{overflow-x:hidden}</style>'), 'OVERFLOW-X-HIDDEN'],
  ['the stylesheet is gone', (r) => once(r, FAQ, '<link rel="stylesheet" href="assets/site.css">', ''), 'SHARED-CSS-MISSING'],
  ['the shared script is gone', (r) => once(r, FAQ, '<script src="assets/site.js" defer></script>', ''), 'SHARED-JS-MISSING'],
  // the page for an unknown address is served from any depth: its two shared files must be
  // named from the root of the site, or a page two levels down loads nothing (found 2026-12-13)
  ['the 404 page names the stylesheet beside it', (r) => once(r, NOTFOUND, '<link rel="stylesheet" href="/hmharness/assets/site.css">', '<link rel="stylesheet" href="assets/site.css">'), 'SHARED-CSS-MISSING'],
  ['the 404 page names the shared script beside it', (r) => once(r, NOTFOUND, '<script src="/hmharness/assets/site.js" defer></script>', '<script src="assets/site.js" defer></script>'), 'SHARED-JS-MISSING'],
  ['the 404 page names a stylesheet that is not there', (r) => once(r, NOTFOUND, '/hmharness/assets/site.css', '/hmharness/assets/other.css'), 'THIRD-PARTY-RESOURCE'],
  ['the script before first paint is another one', (r) => once(r, FAQ, "localStorage.getItem('hmh-theme')", "localStorage.getItem('hmh-theme2')"), 'THEME-SCRIPT'],
  ['the theme button is gone', (r) => once(r, FAQ, ' data-theme-toggle', ''), 'THEME-SWITCH'],
  ['a link of the bar changed on one page', (r) => once(r, FAQ, './#features', './#feature'), 'CHROME-DRIFT'],
  ['a link of the footer changed on one page', (r) => once(r, 'quickstart-matrix.html', '证据血缘索引</a> · <a href="evidence/">证据页</a>', '血缘索引</a> · <a href="evidence/">证据页</a>'), 'CHROME-DRIFT'],
  ['the skip link of an inner page changed', (r) => once(r, FAQ, '<a class="skip" href="#main">跳到主要内容</a>', '<a class="skip" href="#main">跳到内容</a>'), 'CHROME-DRIFT'],
  ['no skip link', (r) => once(r, FAQ, '<a class="skip" href="#main">跳到主要内容</a>', ''), 'CHROME-DRIFT'],
  ['two main landmarks', (r) => beforeBody(r, FAQ, '<main></main>'), 'MAIN-LANDMARK'],
  ['one colour scheme only', (r) => once(r, FAQ, 'content="dark light"', 'content="dark"'), 'COLOR-SCHEME'],
  ['a header cell without a scope', (r) => once(r, PROV, '<th scope="col">标签期(计划)</th>', '<th>标签期(计划)</th>', 3), 'TH-WITHOUT-SCOPE'],
  ['two h1', (r) => beforeMainEnd(r, FAQ, '<h1>again</h1>'), 'H1-COUNT'],
  ['no lang', (r) => once(r, FAQ, '<html lang="zh-CN">', '<html>'), 'HTML-LANG'],
  ['the 404 page may be indexed', (r) => once(r, NOTFOUND, '<meta name="robots" content="noindex">', ''), 'NOINDEX-404'],
  ['a pixel beacon', (r) => beforeBody(r, FAQ, '<script>var px = new Image();</script>'), 'CALL-OUT'],
  ['an iframe', (r) => beforeBody(r, FAQ, '<iframe src="https://example.invalid/"></iframe>'), 'CALL-OUT'],
  ['a third registry', (r) => once(r, 'index.html', "const REGISTRIES = ['https://registry.npmjs.org', 'https://registry.npmmirror.com'];", "const REGISTRIES = ['https://registry.npmjs.org', 'https://registry.npmmirror.com', 'https://registry.example.invalid'];"), 'CALL-OUT'],
  ['a link to a file that is not there', (r) => beforeBody(r, FAQ, '<a href="nope-page.html">x</a>'), 'LOCAL-LINK-BROKEN'],
  ['a link to a folder that is not there', (r) => beforeBody(r, FAQ, '<a href="evidence/nope/">x</a>'), 'LOCAL-LINK-BROKEN'],
  ['a link written from the root of the site leads to nothing', (r) => beforeBody(r, NOTFOUND, '<a href="/hmharness/nope.html">x</a>'), 'LOCAL-LINK-BROKEN'],
  ['the npm version on the page is not the record', (r) => once(r, 'index.html', '"version": "0.24.1"', '"version": "0.23.60"'), 'SITE-DATA'],
  // found 2026-12-17: a release rebuilt the data block and left the words written by hand
  // at the version before - two versions on one page
  ['the version the page shows before the registries answer stayed behind', (r) => once(r, 'index.html', '<span class="ver npm-ver">v0.24.1</span>', '<span class="ver npm-ver">v0.23.60</span>', 2), 'DOWNLOAD-FACT'],
  ['the tarball link of the page stayed behind', (r) => once(r, 'index.html', 'id="dl-tgz" href="https://registry.npmmirror.com/@hmharness/cli/-/cli-0.24.1.tgz"', 'id="dl-tgz" href="https://registry.npmmirror.com/@hmharness/cli/-/cli-0.23.60.tgz"'), 'SITE-DATA'],
  ['a checksum left the page', (r) => once(r, 'index.html', '5746355395b9434a4367598c3da996861fd82cc81a2934b3f9edfea1248c7a15', '00006355395b9434a4367598c3da996861fd82cc81a2934b3f9edfea1248c7a15', (load(r, 'index.html').split('5746355395b9434a4367598c3da996861fd82cc81a2934b3f9edfea1248c7a15').length - 1)), 'DOWNLOAD-FACT'],
  ['the FAQ quotes another test count', (r) => once(r, FAQ, '1897 个单元测试门禁', '1363 个单元测试门禁'), 'TEST-COUNT-DIFFERS'],
  ['the FAQ does not quote a count any more', (r) => once(r, FAQ, '1897 个单元测试门禁', 'many 个单元测试门禁'), 'TEST-COUNT-NOT-FOUND'],
  ['a page is missing', (r) => fs.unlinkSync(file(r, NOTFOUND)), 'PAGE-MISSING'],
  ['a page is not in the sitemap', (r) => {
    const text = load(r, 'sitemap.xml');
    const at = text.indexOf(`<loc>${SITE}evidence-provenance.html</loc>`);
    if (at < 0) throw new Error('the provenance page is not in the sitemap');
    const from = text.lastIndexOf('<url>', at), to = text.indexOf('</url>', at) + '</url>'.length;
    save(r, 'sitemap.xml', text.slice(0, from) + text.slice(to).replace(/^\s*\n/, ''));
  }, 'SITEMAP-PAGE-MISSING'],
  ['the 404 page is in the sitemap', (r) => save(r, 'sitemap.xml', load(r, 'sitemap.xml').replace('</urlset>', `  <url>\n    <loc>${SITE}404.html</loc>\n  </url>\n</urlset>`)), 'SITEMAP-LISTS-404'],
  ['a translation key that is nowhere', (r) => once(r, 'index.html', 'data-i18n="s3"', 'data-i18n="s3x"'), 'MISSING-IN-ZH'],
  ['an English line is missing', (r) => dropKey(r, 'en'), 'EN-MISSING'],
  ['a Chinese line is missing', (r) => dropKey(r, 'zh'), 'ZH-MISSING'],
  ['the script asks for a key that is nowhere', (r) => {
    const text = load(r, 'index.html'), at = text.lastIndexOf('})();');
    if (at < 0) throw new Error('no end of a script block in the homepage');
    save(r, 'index.html', text.slice(0, at) + "t('nope_key_xyz');\n" + text.slice(at));
  }, 'MISSING-IN-ZH'],
  ['the dictionary is not where the guard reads it', (r) => once(r, 'index.html', 'zh: {', 'zh2: {'), 'DICT-NOT-FOUND'],
  ['an accessible name key that is nowhere', (r) => once(r, 'index.html', 'data-i18n-aria="copy_install"', 'data-i18n-aria="copy_install_x"'), 'MISSING-IN-EN'],
  ['the install command is another one', (r) => once(r, 'index.html', 'npm install -g @hmharness/cli', 'npm i -g @hmharness/cli', (load(r, 'index.html').split('npm install -g @hmharness/cli').length - 1)), 'INSTALL-CMD-MISSING'],
  ['the dev npm-link flow is back', (r) => beforeBody(r, 'index.html', '<p>npm link -w</p>'), 'STALE-NPM-LINK'],
];
// four anchors move with the release (the npm version in the record, the version word of
// the page, the tarball link, and the test count): a mutant whose anchor is gone says so
// instead of passing by changing nothing
for (const [name, text] of [['npm version', '"version": "0.24.1"'], ['the version word of the page', '<span class="ver npm-ver">v0.24.1</span>'],
  ['the tarball link', 'cli-0.24.1.tgz'], ['test count', '1897 个单元测试门禁']]) {
  if (!load(SRC, 'index.html').includes(text) && !load(SRC, FAQ).includes(text)) throw new Error(`the mutant "${name}" has no anchor any more: the site no longer carries "${text}" - move it with the release`);
}

if (require.main === module) {
  let failed = 0, caught = 0, passed = 0;
  for (const [name, mutate, want] of MUTANTS) {
    const root = copyOf();
    let line = 'the guard did not run';
    try {
      mutate(root);
      const r = spawnSync(process.execPath, [GUARD, '--root', root], { encoding: 'utf8' });
      const out = ((r.stdout || '') + (r.stderr || '')).replace(/\r/g, '');
      const said = out.split('\n').filter((l) => /^[A-Z0-9-]+ /.test(l));
      const okOut = out.includes('WEBSITE-CHECK-OK');
      if (want === null) line = r.status === 0 && okOut ? 'passes as it must' : `SHOULD PASS BUT: exit ${r.status} ${said.join(' | ').slice(0, 300)}`;
      else line = r.status !== 0 && said.some((l) => l.startsWith(want + ' ')) ? said.find((l) => l.startsWith(want + ' ')).slice(0, 150) : `NOT CAUGHT: exit ${r.status}, the guard said: ${okOut ? 'OK' : said.join(' | ').slice(0, 300) || 'nothing'}`;
    } catch (e) { line = `THE CHANGE DID NOT APPLY: ${e.message}`; }
    finally { fs.rmSync(root, { recursive: true, force: true }); }
    const good = want === null ? line === 'passes as it must' : !/NOT CAUGHT|DID NOT APPLY/.test(line);
    if (!good) failed++; else if (want) caught++; else passed++;
    console.log(`${good ? 'ok  ' : 'FAIL'} [${want || 'must pass'}] ${name}: ${line}`);
  }
  console.log(`\n${caught} of ${caught + failed} broken pages caught, ${passed} of ${passed + failed} whole pages let through${failed ? ` - ${failed} DID NOT BEHAVE` : ''}`);
  process.exit(failed ? 1 : 0);
}
module.exports = { MUTANTS };
