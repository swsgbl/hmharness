/**
 * Write the two data blocks of the homepage from their sources
 * (scripts/site-data.cjs says what they are), or compare them.
 *
 *   node scripts/build-site-data.cjs           write the blocks into website/index.html
 *   node scripts/build-site-data.cjs --check   exit 1 when the page differs from the sources
 *
 * The page keeps its line endings. A block that is not in the page yet is an
 * error, not something this script adds: the blocks sit where the page reads them.
 *
 *   --root <dir>   the folder that holds index.html (the website/ of the repository
 *                  unless said; scripts/check-website.cjs names a copy when it
 *                  tries its rules on a page that was broken on purpose)
 */
const fs = require('fs');
const path = require('path');
const { DOC, DOWNLOADS, siteProviders } = require('./site-data.cjs');

const rootAt = process.argv.indexOf('--root');
const PAGE = rootAt > -1 ? path.join(path.resolve(process.argv[rootAt + 1]), 'index.html') : path.join(__dirname, '..', 'website', 'index.html');
const check = process.argv.includes('--check');
const page = fs.readFileSync(PAGE, 'utf8');
const nl = page.includes('\r\n') ? '\r\n' : '\n';
const providers = siteProviders(fs.readFileSync(DOC, 'utf8'));

// one provider per line: a change in the document then shows as one changed line
const providerJson = (list) => '[\n' + list.map((p) => '  ' + JSON.stringify(p)).join(',\n') + '\n]';
const blocks = [
  ['provider-data', providerJson(providers)],
  ['download-data', JSON.stringify(DOWNLOADS, null, 2)],
];

let out = page, bad = 0;
for (const [id, json] of blocks) {
  const open = `<script type="application/json" id="${id}">`;
  const at = out.indexOf(open);
  if (at < 0) { console.log(`DATA-BLOCK-MISSING ${id}: the homepage has no ${open} block`); process.exit(1); }
  const from = at + open.length;
  const to = out.indexOf('</script>', from);
  const now = out.slice(from, to);
  const want = nl === '\r\n' ? json.replace(/\n/g, '\r\n') : json;
  if (now === want) { console.log(`same ${id} (${id === 'provider-data' ? providers.length + ' providers' : 'downloads'})`); continue; }
  if (check) { console.log(`DATA-BLOCK-DIFFERS ${id}: the page is not what ${id === 'provider-data' ? 'docs/PROVIDERS.md' : 'scripts/site-data.cjs'} gives - run node scripts/build-site-data.cjs`); bad = 1; continue; }
  out = out.slice(0, from) + want + out.slice(to);
  console.log(`wrote ${id} (${id === 'provider-data' ? providers.length + ' providers' : 'downloads'})`);
}
if (check) { console.log(bad ? 'SITE-DATA-FAILED' : 'SITE-DATA-OK'); process.exit(bad); }
if (out !== page) fs.writeFileSync(PAGE, out, 'utf8');
