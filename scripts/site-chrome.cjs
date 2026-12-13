/**
 * The frame of every inner page of the website (scripts/site-chrome.cjs): the bar, the
 * footer, the script that sets the theme before first paint, the mark.
 *
 * Five pages are hand-maintained, the provenance index is written by
 * scripts/audit-evidence-provenance.cjs and 404.html was written once from here
 * (.audit/site-ux/mk-404.mjs). They all carry exactly this text, and
 * scripts/check-website.cjs holds them to it (CHROME-DRIFT): a link added to the bar
 * is added once. The homepage has a bar of its own (two languages).
 *
 * A page is brought in line with:  node scripts/site-chrome.cjs <page> [<page> ...]
 */
const fs = require('fs');
const path = require('path');

const THEME = `<script>(function(){try{var s=localStorage.getItem('hmh-theme');document.documentElement.dataset.theme=s==='light'||s==='dark'?s:(matchMedia('(prefers-color-scheme: light)').matches?'light':'dark');}catch(e){}})();</script>`;
const FAVICON = `<link rel="icon" href="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'><rect width='64' height='64' rx='14' fill='%230B1E3A'/><circle cx='32' cy='18' r='9' fill='%234FD8EB'/><text x='32' y='52' font-size='26' font-weight='bold' text-anchor='middle' fill='white' font-family='monospace'>hm</text></svg>">`;

const SKIP = `<a class="skip" href="#main">跳到主要内容</a>`;

/** the site lives under this path everywhere it is published (GitHub Pages and the mirror) */
const SITE_ROOT = '/hmharness/';

// the link of the page that is open is marked by assets/site.js when the page opens
const NAV = `<header class="site-head"><nav class="site-nav wrap" aria-label="站点导航">
  <a class="brand" href="./" aria-label="hmharness 首页"><svg viewBox="0 0 64 64" aria-hidden="true" focusable="false"><rect width="64" height="64" rx="14" fill="#0B1E3A"/><circle cx="32" cy="18" r="9" fill="#4FD8EB"/><text x="32" y="52" font-size="26" font-weight="bold" text-anchor="middle" fill="#fff" font-family="Consolas,monospace">hm</text></svg><span>hm</span><span class="brand-sub">hmharness</span></a>
  <button class="icon-btn nav-toggle" type="button" aria-expanded="false" aria-controls="site-menu" aria-label="菜单"><i data-icon="menu" aria-hidden="true"></i></button>
  <div class="nav-menu" id="site-menu">
    <ul class="nav-links">
      <li><a href="./#download">下载</a></li>
      <li><a href="./#install">快速开始</a></li>
      <li><a href="./#features">特性</a></li>
      <li><a href="./#cognitive">认知层</a></li>
      <li><a href="faq.html">FAQ</a></li>
      <li><a href="evidence/">证据</a></li>
    </ul>
    <div class="nav-actions">
      <button class="icon-btn" type="button" data-theme-toggle aria-label="切换到浅色"><i data-icon="sun" aria-hidden="true"></i></button>
      <a class="btn btn-ghost btn-sm" href="https://github.com/swsgbl/hmharness" target="_blank" rel="noopener">GitHub<i data-icon="external" aria-hidden="true"></i></a>
    </div>
  </div>
</nav></header>`;

const FOOT = `<footer class="site-foot"><div class="wrap">
  <div class="cols">
    <div><h3>hmharness</h3><ul>
      <li><a href="https://github.com/swsgbl/hmharness" target="_blank" rel="noopener">GitHub 仓库</a></li>
      <li><a href="https://www.npmjs.com/package/@hmharness/cli" target="_blank" rel="noopener">npm 包 @hmharness/cli</a></li>
      <li><a href="https://github.com/swsgbl/hmh-desktop" target="_blank" rel="noopener">桌面版仓库</a></li>
    </ul></div>
    <div><h3>文档</h3><ul>
      <li><a href="https://github.com/swsgbl/hmharness/blob/main/README.md" target="_blank" rel="noopener">README（中文）</a></li>
      <li><a href="https://github.com/swsgbl/hmharness/blob/main/README.en.md" target="_blank" rel="noopener">README（English）</a></li>
      <li><a href="https://github.com/swsgbl/hmharness/blob/main/CONTRIBUTING.md" target="_blank" rel="noopener">参与贡献</a></li>
      <li><a href="llms.txt">llms.txt</a> · <a href="llms-full.txt">llms-full.txt</a></li>
    </ul></div>
    <div><h3>指南与证据</h3><ul>
      <li><a href="./#download">下载中心</a></li>
      <li><a href="quickstart-matrix.html">快速开始验证矩阵</a></li>
      <li><a href="device-loop-proof.html">设备回路证明</a></li>
      <li><a href="ecosystem-radar.html">生态雷达防过时指南</a></li>
      <li><a href="prompt-injection-guardrails.html">Prompt Injection 安全边界</a></li>
      <li><a href="evidence-provenance.html">证据血缘索引</a> · <a href="evidence/">证据页</a></li>
      <li><a href="https://github.com/swsgbl/hmharness/discussions/4" target="_blank" rel="noopener">环境反馈</a></li>
    </ul></div>
  </div>
  <div class="legal"><b>非官方声明：</b>hmharness 是独立社区开源项目（MIT），与华为（Huawei）、开放原子开源基金会均无隶属、合作或背书关系。"HarmonyOS"、"鸿蒙"、"OpenHarmony"、"DevEco Studio" 等名称与标志归各自权利人所有，此处仅为描述性合理使用。<br>© 2026 hmharness contributors · MIT License</div>
</div></footer>`;

/** The head of an inner page, up to where its structured data goes. */
const HEAD = ({ title, desc, canonical }) => `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
<meta name="color-scheme" content="dark light">
<meta name="theme-color" content="#070F1E">
<title>${title}</title>
<meta name="description" content="${desc}">
<link rel="canonical" href="${canonical}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="hmharness">
<meta property="og:locale" content="zh_CN">
<meta property="og:url" content="${canonical}">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${desc}">
<meta name="twitter:card" content="summary">
${FAVICON}
${THEME}`;

/** the pages whose bar and footer are this text (the homepage has a bar of its own) */
const INNER_PAGES = ['faq.html', 'device-loop-proof.html', 'ecosystem-radar.html', 'quickstart-matrix.html',
  'prompt-injection-guardrails.html', 'evidence-provenance.html', '404.html'];

const flat = (s) => s.replace(/\r\n/g, '\n');
/** does the page carry the bar and the footer as written here? Returns what differs. */
function chromeDrift(page) {
  const text = flat(page);
  const out = [];
  for (const [what, want] of [['bar', NAV], ['footer', FOOT]]) {
    const open = want.slice(0, want.indexOf('>')), at = text.indexOf(open);
    if (at < 0) { out.push(`the ${what} is not where it starts with ${open}>`); continue; }
    const close = what === 'bar' ? '</nav></header>' : '</div></footer>';
    const end = text.indexOf(close, at);
    if (end < 0 || text.slice(at, end + close.length) !== want) out.push(`the ${what} differs from scripts/site-chrome.cjs`);
  }
  if (!text.includes(SKIP)) out.push('the skip link is not ' + SKIP);
  return out;
}

/** put the bar and the footer of a page as they are written here */
function bringInLine(file) {
  const page = fs.readFileSync(file, 'utf8');
  const nl = page.includes('\r\n') ? '\r\n' : '\n';
  const text = flat(page);
  let out = text;
  for (const [want, close] of [[NAV, '</nav></header>'], [FOOT, '</div></footer>']]) {
    const open = want.slice(0, want.indexOf('>')), at = out.indexOf(open);
    if (at < 0) throw new Error(`${file}: no ${open}> to replace`);
    const end = out.indexOf(close, at);
    if (end < 0) throw new Error(`${file}: no ${close}`);
    out = out.slice(0, at) + want + out.slice(end + close.length);
  }
  if (!out.includes(SKIP)) throw new Error(`${file}: no skip link`);
  fs.writeFileSync(file, nl === '\n' ? out : out.replace(/\n/g, '\r\n'), 'utf8');
}

module.exports = { THEME, FAVICON, SKIP, SITE_ROOT, NAV, FOOT, HEAD, INNER_PAGES, chromeDrift, bringInLine };

if (require.main === module) {
  for (const name of process.argv.slice(2)) {
    const file = path.join(__dirname, '..', 'website', name);
    const before = chromeDrift(fs.readFileSync(file, 'utf8'));
    bringInLine(file);
    const after = chromeDrift(fs.readFileSync(file, 'utf8'));
    console.log(`${name}: ${before.length ? before.join('; ') + ' -> ' : ''}${after.length ? 'STILL DIFFERS: ' + after.join('; ') : 'in line'}`);
  }
}
