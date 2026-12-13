/**
 * Website guard (scripts/check-website.cjs)
 * The marketing site (website/) is eight pages and two shared files (assets/site.css,
 * assets/site.js). Seven of the pages carry one bar and one footer, written once in
 * scripts/site-chrome.cjs; the homepage has a bar of its own because it speaks two
 * languages. This gate catches, before merge:
 *   1. a syntax error in any inline <script> block of any page, or in the shared script,
 *      and two blocks of one page that cannot run in the one scope they share,
 *   2. data-i18n="key" references missing from either dictionary of the homepage,
 *   3. zh/en dictionary key drift (one side missing a key -> undefined UI),
 *   4. a stale install command (quick start must ship the published
 *      `npm install -g @hmharness/cli`, not the old dev `npm link` flow).
 *   5. a script or stylesheet from anywhere but this site,
 *   6. a page that lost the shared files, the theme, the structure every page keeps, or
 *      the bar and footer the other pages carry,
 *   7. a call to a third party (the homepage reads two npm registries; nothing else),
 *   8. a link to a file of this site that is not there,
 *   9. a fact on the homepage that drifted from where it lives (the providers, the downloads),
 *  10. the unit-test count quoted differently in the places that quote it,
 *  11. a page missing from the sitemap, or the page for an unknown address listed in it.
 * Run locally: node scripts/check-website.cjs  (CI runs it on every push.)
 *   --root <dir>  the folder that holds the pages, for trying a rule on a page that was
 *                 broken on purpose. scripts/check-website.mutants.cjs does, one rule at
 *                 a time: a rule added here gets its broken page there.
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { DOWNLOADS } = require('./site-data.cjs');
const CHROME = require('./site-chrome.cjs');

const rootAt = process.argv.indexOf('--root');
const WEB = rootAt > -1 ? path.resolve(process.argv[rootAt + 1]) : path.join(__dirname, '..', 'website');
const read = (name) => fs.readFileSync(path.join(WEB, name), 'utf8');
const may = (name) => (fs.existsSync(path.join(WEB, name)) ? read(name) : '');
let fail = 0;
const bad = (rule, line) => { console.log(`${rule} ${line}`); fail = 1; };

// every page that is not under a folder of its own; 404.html is served for an unknown address
const PAGES = ['index.html', 'faq.html', 'device-loop-proof.html', 'ecosystem-radar.html',
  'quickstart-matrix.html', 'prompt-injection-guardrails.html', 'evidence-provenance.html', '404.html'];
for (const name of PAGES) if (!fs.existsSync(path.join(WEB, name))) bad('PAGE-MISSING', name);
if (!fs.existsSync(path.join(WEB, 'index.html'))) { console.log('WEBSITE-CHECK-FAILED'); process.exit(1); }
const html = read('index.html');

/** the inline script blocks of a page that are code (data blocks are skipped by design) */
const codeBlocks = (page) => [...page.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)]
  .filter((m) => !/\btype\s*=\s*["'](?:application\/|text\/json|module)/i.test(m[1]))
  .map((m) => m[2]).filter((s) => s.trim());

// 1. every inline <script> block of every page, and the shared script, must parse; and the
//    blocks of one page must run together. They are classic scripts: all of them share one
//    global scope, so a name declared in two collides although each parses on its own
//    (found 2026-12-13: `var t` before first paint, `const t` in the page script - the
//    whole page script was dead, and every block parsed).
{
  let count = 0;
  for (const name of PAGES) {
    if (!fs.existsSync(path.join(WEB, name))) continue;
    const blocks = codeBlocks(read(name));
    blocks.forEach((code, i) => {
      count++;
      try { new Function(code); } catch (e) { bad('SCRIPT-SYNTAX-FAIL', `${name} block ${i}: ${e.message}`); }
    });
    if (blocks.length > 1) {
      try { new Function(blocks.join('\n;\n')); } catch (e) { bad('SCRIPT-SCOPE', `${name}: its script blocks cannot run in one scope: ${e.message}`); }
    }
  }
  if (fs.existsSync(path.join(WEB, 'assets', 'site.js'))) {
    count++;
    try { new Function(read('assets/site.js')); } catch (e) { bad('SCRIPT-SYNTAX-FAIL', `assets/site.js: ${e.message}`); }
  }
  console.log('script blocks ok:', count);
}

// 2/3. data-i18n keys must exist in BOTH dictionaries; zh/en key sets identical.
// The dict lives in the script block of the homepage that carries it; eval the object literal
// directly (balanced-brace slice) so one-key-per-line formatting and colons inside
// translated strings cannot fool the parser.
const dictSrc = codeBlocks(html).find((b) => b.includes('I18N') || b.includes('ins_title')) || '';
function keysOf(name) {
  const start = dictSrc.search(new RegExp('\\b' + name + '\\s*:\\s*\\{'));
  if (start < 0) return null;
  const open = dictSrc.indexOf('{', start);
  let end = -1, depth = 0;
  for (let j = open; j < dictSrc.length; j++) {
    if (dictSrc[j] === '{') depth++;
    else if (dictSrc[j] === '}') { depth--; if (depth === 0) { end = j; break; } }
  }
  if (end < 0) return null;
  try { return new Set(Object.keys(eval('(' + dictSrc.slice(open, end + 1) + ')'))); }
  catch { return null; }
}
const zh = keysOf('zh'), en = keysOf('en');
if (!zh || !en) { bad('DICT-NOT-FOUND', '(expected zh:/en: object literals)'); }
else {
  // a key is read for text, for an accessible name, for a tooltip and for a placeholder
  const refs = [...html.matchAll(/data-i18n(?:-aria|-title|-ph)?="([a-z0-9_]+)"/gi)].map((m) => m[1]);
  for (const k of refs) {
    if (!zh.has(k)) bad('MISSING-IN-ZH', k);
    if (!en.has(k)) bad('MISSING-IN-EN', k);
  }
  for (const k of zh) if (!en.has(k)) bad('EN-MISSING', k);
  for (const k of en) if (!zh.has(k)) bad('ZH-MISSING', k);
  // the script looks keys up by name too (t('key')): each of those must exist as well
  for (const m of dictSrc.replace(/^(?:\s*const I18N = \{[\s\S]*?\n\};)/, '').matchAll(/\bt\('([a-z0-9_]+)'\)/g)) {
    if (!zh.has(m[1])) bad('MISSING-IN-ZH', `${m[1]} (looked up by the script)`);
    if (!en.has(m[1])) bad('MISSING-IN-EN', `${m[1]} (looked up by the script)`);
  }
  console.log('i18n refs:', refs.length, 'zh keys:', zh.size, 'en keys:', en.size);
}

// 4. quick start ships the published command; the dev npm-link flow must not regress into it
if (!html.includes('npm install -g @hmharness/cli')) bad('INSTALL-CMD-MISSING', '(npm install -g @hmharness/cli)');
if (html.includes('npm link -w')) bad('STALE-NPM-LINK', 'published packages must not instruct npm link');

// 5/6 (2026-11-26, the modern-web-guidance pass; 2026-12-13, one design system for every page).
//    These hold the site to what those passes fixed; each rule failed on the pages before it.
const attrs = (tag) => Object.fromEntries([...tag.matchAll(/([a-zA-Z-]+)\s*=\s*["']([^"']*)["']/g)].map((m) => [m[1].toLowerCase(), m[2]]));
const SHARED_CSS = 'assets/site.css', SHARED_JS = 'assets/site.js';
// the page for an unknown address is served from any depth (/hmharness/a/b/), so it names
// the two shared files from the root of the site; a page at the root names them beside it
const beside = (name, p) => (name === '404.html' ? CHROME.SITE_ROOT + p : p);
for (const name of PAGES) {
  if (!fs.existsSync(path.join(WEB, name))) continue;
  const page = read(name);
  // 5. no script or stylesheet from anywhere else: the two shared files of this site are all there is
  for (const m of page.matchAll(/<link\b[^>]*>/gi)) {
    const a = attrs(m[0]);
    if (a.rel !== 'stylesheet') continue;
    if (a.href !== beside(name, SHARED_CSS)) bad('THIRD-PARTY-RESOURCE', `${name}: a stylesheet other than ${beside(name, SHARED_CSS)}: ${a.href}`);
  }
  for (const m of page.matchAll(/<script\b[^>]*>/gi)) {
    const a = attrs(m[0]);
    if (a.src !== undefined && a.src !== beside(name, SHARED_JS)) bad('THIRD-PARTY-RESOURCE', `${name}: a script other than ${beside(name, SHARED_JS)}: ${a.src}`);
  }
  if (/<[a-z][^>]*\son(?:click|load|error|submit|input|change|mouseover|keydown)\s*=/i.test(page)) bad('INLINE-HANDLER', `${name}: use addEventListener`);
  if (/(?:html|body)\s*\{[^}]*overflow-x\s*:\s*(?:hidden|clip)/i.test(page)) bad('OVERFLOW-X-HIDDEN', `${name}: fix the element that is too wide`);
  // 6. every page carries the two shared files and the theme switch, and keeps the structure
  if (!page.includes(`<link rel="stylesheet" href="${beside(name, SHARED_CSS)}">`)) bad('SHARED-CSS-MISSING', name);
  if (!page.includes(`<script src="${beside(name, SHARED_JS)}" defer></script>`)) bad('SHARED-JS-MISSING', name);
  // the theme is set before first paint by one script, the same on every page (a page that
  // writes its own flashes the wrong one); the button in the bar lets a reader change it
  if (!page.includes(CHROME.THEME)) bad('THEME-SCRIPT', `${name}: the script that sets the theme before first paint is not the one every page carries (scripts/site-chrome.cjs)`);
  if (!/data-theme-toggle/.test(page)) bad('THEME-SWITCH', `${name}: the button in the bar is missing`);
  // seven pages carry the bar and the footer as they are written once; a link added to one
  // of them and not to the module is a reader getting a different site per page
  if (CHROME.INNER_PAGES.includes(name)) for (const diff of CHROME.chromeDrift(page)) bad('CHROME-DRIFT', `${name}: ${diff}`);
  const mains = (page.match(/<main\b/g) || []).length;
  if (mains !== 1) bad('MAIN-LANDMARK', `${name}: expected exactly one <main>, found ${mains}`);
  // a skip link is for getting past a navigation bar; a page without one needs none.
  // (The homepage's link is translated; the inner pages carry the one of the module.)
  if (/<nav[\s>]/.test(page) && (!/<a\s+class="skip"\s+href="#main"/.test(page) || !/id="main"/.test(page))) bad('SKIP-LINK', `${name}: missing, or its #main target does not exist`);
  // the supported colour schemes are declared before first paint: the page follows the system
  if (!/<meta\s+name="color-scheme"\s+content="dark light">/.test(page)) bad('COLOR-SCHEME', `${name}: expected <meta name="color-scheme" content="dark light">`);
  const unscoped = (page.match(/<th(?![^>]*\bscope=)[\s>]/g) || []).length;
  if (unscoped) bad('TH-WITHOUT-SCOPE', `${name}: ${unscoped} header cell(s)`);
  const h1 = (page.match(/<h1[\s>]/g) || []).length;
  if (h1 !== 1) bad('H1-COUNT', `${name}: expected exactly one <h1>, found ${h1}`);
  if (!/<html\s+lang="[a-zA-Z-]+"/.test(page)) bad('HTML-LANG', `${name}: <html> has no lang`);
  // the page for an unknown address is served for many addresses: a search engine must not keep it
  if (name === '404.html' && !/<meta\s+name="robots"\s+content="noindex">/.test(page)) bad('NOINDEX-404', 'the page for an unknown address must carry <meta name="robots" content="noindex">');
}

// 7. the only places the site talks to are the two npm registries (the version on the homepage)
{
  const code = PAGES.filter((n) => fs.existsSync(path.join(WEB, n))).map((n) => codeBlocks(read(n)).join('\n')).join('\n')
    + (fs.existsSync(path.join(WEB, SHARED_JS)) ? read(SHARED_JS) : '');
  for (const word of ['XMLHttpRequest', 'sendBeacon', 'WebSocket(', 'EventSource(', 'new Image(']) {
    if (code.includes(word)) bad('CALL-OUT', `the site does not use ${word}`);
  }
  for (const name of PAGES) {
    if (fs.existsSync(path.join(WEB, name)) && /<iframe\b|<img\b[^>]*\ssrc\s*=\s*["']https?:/i.test(read(name))) bad('CALL-OUT', `${name}: an element that loads from another site`);
  }
  const reg = /const REGISTRIES = \[([^\]]*)\]/.exec(html);
  const hosts = reg ? [...reg[1].matchAll(/https:\/\/([^'"\/]+)/g)].map((m) => m[1]) : [];
  if (hosts.length !== 2 || hosts.some((h) => !['registry.npmjs.org', 'registry.npmmirror.com'].includes(h))) bad('CALL-OUT', 'the homepage reads its version from registry.npmjs.org and registry.npmmirror.com only');
}

// 8. a link to a file of this site must find it. The two cheat sheets live on the published
//    site only; scripts/check-downloads.cjs is what asks whether they are still there.
{
  const publishedOnly = new Set(DOWNLOADS.sheets.map((s) => s.url));
  // the monthly datasets are published under evidence/ but sit beside it in the repository;
  // a link written from the root of the site (/hmharness/…) is a file of the site as well
  const fromRoot = new RegExp('^' + CHROME.SITE_ROOT);
  const inRepo = (rel) => rel.replace(fromRoot, '').replace(/^evidence\/(?=ds-\d{4}-\d{2}(\/|$))/, 'evidence-');
  let count = 0;
  for (const name of PAGES) {
    if (!fs.existsSync(path.join(WEB, name))) continue;
    for (const m of read(name).matchAll(/\b(?:href|src)\s*=\s*["']([^"']*)["']/g)) {
      const u = m[1];
      if (!u || u[0] === '#' || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(u)) continue;
      const rel = decodeURIComponent(u.split(/[?#]/)[0]);
      const abs = path.join(WEB, inRepo(rel));
      count++;
      if (/\/$/.test(rel) ? !fs.existsSync(path.join(abs, 'index.html')) : !fs.existsSync(abs) && !publishedOnly.has(rel)) bad('LOCAL-LINK-BROKEN', `${name}: ${u}`);
    }
  }
  console.log('local links checked:', count);
}

// 9. what the homepage states about providers and downloads is built from where it lives
{
  const r = spawnSync(process.execPath, [path.join(__dirname, 'build-site-data.cjs'), '--check', '--root', WEB], { encoding: 'utf8' });
  if (r.status !== 0) bad('SITE-DATA', (r.stdout || r.stderr || '').trim().split('\n').slice(-2).join(' | '));
  // and the words written by hand around it: each file's name, size and checksum
  const mb = (n) => (n >= 1048576 ? Math.round(n / 1048576) + ' MB' : Math.round(n / 1024) + ' KB');
  for (const f of [...DOWNLOADS.desktop.files, ...DOWNLOADS.sheets]) {
    for (const [what, want] of [['name', f.name], ['SHA-256', f.sha256], ['size in bytes', f.size.toLocaleString('en-US')], ['size', mb(f.size)]]) {
      if (!html.includes(want)) bad('DOWNLOAD-FACT', `the homepage does not carry the ${what} of ${f.id}: ${want}`);
    }
  }
  for (const [what, want] of [['the date of the check', DOWNLOADS.checkedOn], ['the npm version of the fallback', 'v' + DOWNLOADS.npm.version],
    ['the release of the desktop files', DOWNLOADS.desktop.releasePage]]) {
    if (!html.includes(want)) bad('DOWNLOAD-FACT', `the homepage does not carry ${what}: ${want}`);
  }
}

// 10. the unit-test count is quoted in four places. They drifted before (the homepage still
//     said 1068 while the FAQ said 1090): every place must carry the same numbers, and the
//     release bump must update all of them.
{
  const faq = may('faq.html'), llms = may('llms.txt');
  const stat = /<b>(\d+)<\/b><span data-i18n="s3">单元测试\((\d+) 通过\/(\d+) 跳过\)<\/span>/.exec(html);
  const zhS3 = /s3: '单元测试\((\d+) 通过\/(\d+) 跳过\)'/.exec(html);
  const faqN = /(\d+) 个单元测试门禁（最新 CI：(\d+) 通过 \/ (\d+) 跳过）/.exec(faq);
  const llmsN = /· (\d+) 个单元测试 CI 门禁（最新 CI：(\d+) 通过 \/ (\d+) 跳过）/.exec(llms);
  const all = [stat, zhS3, faqN, llmsN];
  if (all.some((m) => !m)) {
    bad('TEST-COUNT-NOT-FOUND', 'index stat / index zh s3 / faq / llms.txt (an unfilled placeholder counts as not found)');
  } else {
    // the statistic, the FAQ and llms.txt quote tests/pass/skip; the zh dictionary text
    // under the statistic quotes pass/skip only
    const triples = [stat, faqN, llmsN].map((m) => m.slice(1).join('/'));
    const same = new Set(triples).size === 1 && zhS3.slice(1).join('/') === stat[2] + '/' + stat[3];
    if (!same) bad('TEST-COUNT-DIFFERS', `index stat / index s3 / faq / llms.txt = ${stat.slice(1).join('/')} vs ${zhS3.slice(1).join('/')} vs ${faqN.slice(1).join('/')} vs ${llmsN.slice(1).join('/')}`);
    else console.log('test count (tests/pass/skip) agrees in 4 places:', triples[0]);
  }
}

// 11. every page a reader can land on is in the sitemap (the provenance index was not,
//     until this rule); the page for an unknown address is not a place to send a crawler
{
  const ORIGIN = 'https://swsgbl.github.io';
  if (!fs.existsSync(path.join(WEB, 'sitemap.xml'))) bad('SITEMAP-MISSING', 'website/sitemap.xml');
  else {
    const map = read('sitemap.xml');
    let listed = 0;
    for (const name of PAGES) {
      if (name === '404.html' || !fs.existsSync(path.join(WEB, name))) continue;
      const url = ORIGIN + CHROME.SITE_ROOT + (name === 'index.html' ? '' : name);
      if (map.includes(`<loc>${url}</loc>`)) listed++; else bad('SITEMAP-PAGE-MISSING', url);
    }
    if (map.includes(`<loc>${ORIGIN}${CHROME.SITE_ROOT}404.html</loc>`)) bad('SITEMAP-LISTS-404', `${ORIGIN}${CHROME.SITE_ROOT}404.html`);
    console.log('sitemap lists', listed, 'of the pages');
  }
}

console.log(fail ? 'WEBSITE-CHECK-FAILED' : 'WEBSITE-CHECK-OK');
process.exit(fail);
