/** 0.24.1 release prep: versions + FALLBACK_PINS + CHANGELOG + release-notes + website + AGENTS.
 *  Same shape as bump-0240.mjs: every text is embedded, so the release commit does
 *  not depend on local files. Every anchor is checked BEFORE anything is written;
 *  an anchor that does not hit exactly once aborts the script with nothing written.
 *  The CI figures are the ones measured on the pull request's own run (ci-figures.mjs). */
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
const CHECK = process.argv.includes('--check'); // every check, nothing written
const V = '0.24.1';
const PREV = '0.24.0';
const DATE = '2026-12-16';
const CI = { tests: 1851, pass: 1850, fail: 0, skipped: 1, run: '49725351582' };
if (!(CI.tests > 0 && CI.tests === CI.pass + CI.skipped && CI.fail === 0 && /^\d+$/.test(CI.run))) {
  throw new Error('fill the CI tests/pass/skipped figures and the ci run id first');
}
const FACTS = [`${CI.tests} 个单元测试 CI 门禁`, `最新 CI：${CI.pass} 通过 / ${CI.skipped} 跳过`];
const ENTRY = ["## [0.24.1] - 2026-12-16","","内容与 [0.24.0] 相同,多两处:滚动摘要的提示词成为设置(`contextManager.digestPrompt`,#103),以及发布流程的一处修正——检出带完整历史(`fetch-depth: 0`)。","","**0.24.0 没有发布到 npm**:第一次打标签时,发布流程自带的测试门禁拒绝了它。预检的全量测试里有一条红:任务集门禁(`the repository's own task set passes`)要对着历史提交逐字节读每个任务的文件,而发布流程的检出是浅克隆,历史不在,测试自己说了原因(`HISTORY-MISSING … is not in this clone (a shallow clone? git fetch --unshallow)`)。CI 的流程一直带着完整历史,所以同一段代码在 PR 和发版提交上都是绿的;这条门禁是 12 月 14 日加的,上一次发布在它之前。按发版的规矩,被拒绝的版本不移动标签,改发下一版;修正的是流程本身。npm 上的上一版仍是 0.23.61,所以这一版也带着 [0.23.62] 与 [0.24.0] 的全部内容。","","**滚动摘要的提示词成为设置**:交接的提示词自第 2 版落地起就是设置,摘要的这一份原来写死在运行器里;现在从配置里读,缺省就是原来那一段,没写它的 home 行为不变。被设置过提示词的件,在运行开头的记录里用提示词的短哈希点名——设置就是件的版本。改进 E 的设计文档(件的目录、按件择留、四步落地)随同入库,带落地记录。","","**接口**:`HmhConfig.contextManager.digestPrompt`(新,可选);`@hmharness/agent` 新增导出 `DEFAULT_DIGEST_PROMPT`、`shortHash`、`digestPromptOf`。没有移除导出。","","**测试**:CI 实测 1851(1850 通过 / 1 跳过;另有脚本测试不计入)。相对上一版的条目(1846)净增 5 条测试。"].join('\n');
const NOTE = "修复: 发布流程的检出带完整历史(任务集门禁要对着历史提交逐字节读每个任务的文件, 0.24.0 因此被自己的发布门禁拒绝, 没有发到 npm; 这一版带着 0.24.0 的全部内容); 新功能: 滚动摘要的提示词成为设置(contextManager.digestPrompt)";
const edits = [
  ['CHANGELOG.md', [[`## [${PREV}] - 2026-12-16`, `${ENTRY}\n\n## [${PREV}] - 2026-12-16(未发布到 npm)`]]],
  ['website/llms.txt', [
    [`npm 包 @hmharness/cli ${PREV} · 单仓 16 包`, `npm 包 @hmharness/cli ${V} · 单仓 16 包`],
    ['1846 个单元测试 CI 门禁（最新 CI：1845 通过 / 1 跳过）', `${FACTS[0]}（${FACTS[1]}）`],
  ]],
  ['website/llms-full.txt', [
    ['最后更新 2026-12-16，npm 包 @hmharness/cli 0.24.0。', `最后更新 ${DATE}，npm 包 @hmharness/cli ${V}。`],
    ['当前 0.24.0；', `当前 ${V}；`],
    ['1846 个单元测试 CI 门禁（最新 CI：1845 通过 / 1 跳过）', `${FACTS[0]}（${FACTS[1]}）`],
  ]],
  ['website/index.html', [
    [`"softwareVersion":"${PREV}"`, `"softwareVersion":"${V}"`],
    ['<b>1846</b><span data-i18n="s3">单元测试(1845 通过/1 跳过)</span>', `<b>${CI.tests}</b><span data-i18n="s3">单元测试(${CI.pass} 通过/${CI.skipped} 跳过)</span>`],
    ["s3: '单元测试(1845 通过/1 跳过)'", `s3: '单元测试(${CI.pass} 通过/${CI.skipped} 跳过)'`],
  ]],
  ['website/faq.html', [
    [`"softwareVersion": "${PREV}"`, `"softwareVersion": "${V}"`],
    ['1846 个单元测试门禁（最新 CI：1845 通过 / 1 跳过）', `${CI.tests} 个单元测试门禁（${FACTS[1]}）`],
  ]],
  ['AGENTS.md', [
    ['full unit suite (CI gate; 1846 tests at time of writing, 2026-12-16)', `full unit suite (CI gate; ${CI.tests} tests at time of writing, ${DATE})`],
  ]],
];
// ---- validate everything in memory first ----
const done = [];
// the website guard's mutation script anchors its test-count mutants on the figure the FAQ quotes (three
// places): the anchor moves with the release, and the script says so by throwing when it is gone
{
  const file = 'scripts/check-website.mutants.cjs';
  const t = readFileSync(file, 'utf8');
  const from = '1846 个单元测试门禁';
  const n = t.split(from).length - 1;
  if (n !== 3) throw new Error(`${file}: the test-count anchor is not there 3 times (found ${n})`);
  done.push([file, t.split(from).join(`${CI.tests} 个单元测试门禁`)]);
}
for (const [file, pairs] of edits) {
  let t = readFileSync(file, 'utf8');
  for (const [from, to] of pairs) {
    const n = t.split(from).length - 1;
    if (n !== 1) throw new Error(`${file}: anchor must hit exactly once (hit ${n}): ${from.slice(0, 70)}`);
    t = t.replace(from, () => to);
  }
  done.push([file, t]);
}
const bumped = [];
for (const dir of readdirSync('packages')) {
  const p = `packages/${dir}/package.json`;
  let j;
  try { j = JSON.parse(readFileSync(p, 'utf8')); } catch { continue; }
  let dirty = false;
  if (j.version === PREV) { j.version = V; dirty = true; }
  for (const key of ['dependencies', 'devDependencies']) {
    const deps = j[key]; if (!deps) continue;
    for (const [dep, spec] of Object.entries(deps)) {
      if (dep.startsWith('@hmharness/') && spec === PREV) { deps[dep] = V; dirty = true; }
    }
  }
  if (dirty) bumped.push([p, JSON.stringify(j, null, 2) + '\n']);
}
const rootP = JSON.parse(readFileSync('package.json', 'utf8'));
if (rootP.version === PREV) bumped.push(['package.json', JSON.stringify({ ...rootP, version: V }, null, 2) + '\n']);
if (bumped.length !== 17) throw new Error(`expected 17 package versions bumped (root + 16), got ${bumped.length}`);
const pins = "const FALLBACK_PINS = {\n"
  + `  cli: '${V}', web: '${V}', agent: '${V}', kernel: '${V}',\n`
  + `  sandbox: '${V}', evolution: '${V}', 'domain-ops': '${V}',\n`
  + `  evaluation: '${V}', observability: '${V}', 'domain-harmony': '${V}',\n`
  + `  cognitive: '${V}', environments: '${V}', lsp: '${V}',\n`
  + `  browser: '${V}', extension: '${V}',\n`
  + '};';
for (const inst of ['scripts/install-kaihongos.cjs', 'packages/cli/board/install-kaihongos.cjs']) {
  const s = readFileSync(inst, 'utf8');
  const n = s.replace(/const FALLBACK_PINS = \{[\s\S]*?\};/, pins);
  if (n === s) throw new Error(`${inst}: FALLBACK_PINS not changed`);
  done.push([inst, n]);
}
const rnPath = 'packages/cli/release-notes.json';
const rn = JSON.parse(readFileSync(rnPath, 'utf8'));
if (rn.notes.some((n) => n.v === V)) throw new Error('release-notes.json already carries ' + V);
rn.notes.unshift({ v: V, date: DATE, note: NOTE });
done.push([rnPath, JSON.stringify(rn, null, 2) + '\n']);
// ---- all checks passed: write ----
if (CHECK) { console.log(`release ${V}: every anchor hit exactly once, ${bumped.length} package versions to bump; nothing written (--check)`); process.exit(0); }
for (const [f, t] of done) writeFileSync(f, t, 'utf8');
for (const [f, t] of bumped) writeFileSync(f, t, 'utf8');
console.log(`release ${V} prepared with CI ${CI.run}: tests ${CI.tests} / pass ${CI.pass} / skipped ${CI.skipped}`);
