/** 0.24.3 release prep: versions + FALLBACK_PINS + CHANGELOG + release-notes + website + AGENTS.
 *  Same shape as bump-0242.mjs: every text is embedded, so the release commit does
 *  not depend on local files. Every anchor is checked BEFORE anything is written;
 *  an anchor that does not hit exactly once aborts the script with nothing written.
 *  The CI figures are the ones measured on the pull request's own run (#147). */
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
const CHECK = process.argv.includes('--check'); // every check, nothing written
const V = '0.24.3';
const PREV = '0.24.2';
const DATE = '2026-12-20';
const CI = { tests: 1900, pass: 1899, fail: 0, skipped: 1, run: '50507850579' };
if (!(CI.tests > 0 && CI.tests === CI.pass + CI.skipped && CI.fail === 0 && /^\d+$/.test(CI.run))) {
  throw new Error('fill the CI tests/pass/skipped figures from run 50507850579 first');
}
const FACTS = [`${CI.tests} 个单元测试 CI 门禁`, `最新 CI：${CI.pass} 通过 / ${CI.skipped} 跳过`];
const ENTRY = ["## [0.24.3] - 2026-12-20","","浏览器扩展的一轮全面体检,落点是三层保活整链的静默死亡:扩展桥的守护进程死了没人拉,一层一层查下去,三处缺陷一起修掉,并在真机上实测杀桥三十秒复活。另有桥服务的三处小修与 AMO 上架的收尾准备。逐条的起因、做法与实测在 `docs/DEVLOG.md` 一百七十五。","","**看门狗入口不再住在 npm 包目录里**。计划任务的入口脚本此前由 `hmh extension start` 运行时生成在 CLI 入口旁边——全局安装树里;npm 升级到 0.24.2 时 `dist/` 整个被替换,入口随之消失,任务每分钟照常触发、包装层的退出码恒 0,node 对着不存在的文件 ENOENT,保活链静默死亡(真机上桥已死了数日)。入口迁到 `~/.hmharness/extension-watchdog-task.cjs`,npm 永远不碰;回归测试钉住「必须在 HMH_HOME 之下、不得在 node_modules 里」。","","**守护模块不再从 CLI 入口猜路径**。进程看门狗与任务入口都从 `entry/../extension-daemon.js` 推导要 import 的模块——npm 安装树成立,源码树(入口 `src/main.ts`)必死,两个看门狗出生即崩。现在用 `import.meta.url` 自述位置:安装树里是自己的 `.js`,源码树优先已构建的 `dist/` 兄弟,再退到 `.ts`(node ≥23 类型剥离)。顺带修掉 `existsSync` 收 file:// 字符串恒 false 的一坑(fs 的字符串参数是路径不是 URL)。","","**看门狗给自己看家**。循环每趟免费检查入口文件在不在、每小时最多一次查任务注册还在不在,缺哪个补哪个——入口被清理、任务被误删,下一个整点自愈。`hmh extension stop` 先杀进程看门狗再卸任务,不会被自愈顶回。真机实测:杀掉桥的进程树,约 30 秒自动复活(修复前同样实验 140 秒无人拉)。","","**桥服务三处小修**:`/v1/chat` 的 reset 只清请求者自己 Origin 的对话(多浏览器各有各的对话;别家的清空动不了我的历史);401 文案从指引已删除的配对码改为自动重配对提示;`/v1/dbg` 补 Origin 闸(原先唯一不设防的路由,本机网页可刷守护日志)。扩展版本升到 `0.23.33`(AMO 上架的那份 XPI 同号)。","","**接口**:`installScheduledWatchdog(port, entry?)` 多一个可选参数;新增导出 `scheduledWatchdogEntryPath()`。没有移除导出。","","**测试**:CI 实测 " + `${CI.tests}(${CI.pass} 通过 / ${CI.skipped} 跳过)` + ";另有脚本测试不计入。本轮净增「看门狗入口位置」回归一条、桥 reset 语义改钉并补两条断言。"].join('\n');
const NOTE = "修复: 浏览器扩展三层保活整链静默死亡——看门狗入口迁出 npm 包目录(npm 升级不再抹掉)、守护模块改用 import.meta.url 自述位置(源码跑法不再出生即崩)、看门狗每小时自检自愈; 真机实测杀桥约 30 秒自动复活; /v1/chat 重置只清请求者自己的对话; /v1/dbg 补 Origin 闸; 扩展版本 0.23.33(AMO 上架同号)";
const edits = [
  ['CHANGELOG.md', [[`## [${PREV}] - 2026-12-18`, `${ENTRY}\n\n## [${PREV}] - 2026-12-18`]]],
  ['website/llms.txt', [
    [`npm 包 @hmharness/cli ${PREV} · 单仓 16 包`, `npm 包 @hmharness/cli ${V} · 单仓 16 包`],
    ['1899 个单元测试 CI 门禁（最新 CI：1898 通过 / 1 跳过）', `${FACTS[0]}（${FACTS[1]}）`],
  ]],
  ['website/llms-full.txt', [
    ['最后更新 2026-12-18，npm 包 @hmharness/cli 0.24.2。', `最后更新 ${DATE}，npm 包 @hmharness/cli ${V}。`],
    ['当前 0.24.2；', `当前 ${V}；`],
    ['1899 个单元测试 CI 门禁（最新 CI：1898 通过 / 1 跳过）', `${FACTS[0]}（${FACTS[1]}）`],
  ]],
  ['website/index.html', [
    [`"softwareVersion":"${PREV}"`, `"softwareVersion":"${V}"`],
    ['<b>1899</b><span data-i18n="s3">单元测试(1898 通过/1 跳过)</span>', `<b>${CI.tests}</b><span data-i18n="s3">单元测试(${CI.pass} 通过/${CI.skipped} 跳过)</span>`],
    ["s3: '单元测试(1898 通过/1 跳过)'", `s3: '单元测试(${CI.pass} 通过/${CI.skipped} 跳过)'`],
  ]],
  ['website/faq.html', [
    [`"softwareVersion": "${PREV}"`, `"softwareVersion": "${V}"`],
    ['1899 个单元测试门禁（最新 CI：1898 通过 / 1 跳过）', `${CI.tests} 个单元测试门禁（${FACTS[1]}）`],
  ]],
  ['AGENTS.md', [
    ['full unit suite (CI gate; 1899 tests at time of writing, 2026-12-18)', `full unit suite (CI gate; ${CI.tests} tests at time of writing, ${DATE})`],
  ]],
];
// ---- validate everything in memory first ----
const done = [];
// the website guard's mutation script anchors its test-count mutants on the figure the FAQ quotes (three
// places): the anchor moves with the release, and the script says so by throwing when it is gone
{
  const file = 'scripts/check-website.mutants.cjs';
  const t = readFileSync(file, 'utf8');
  const from = '1899 个单元测试门禁';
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
