/** 0.24.2 release prep: versions + FALLBACK_PINS + CHANGELOG + release-notes + website + AGENTS.
 *  Same shape as bump-0241.mjs: every text is embedded, so the release commit does
 *  not depend on local files. Every anchor is checked BEFORE anything is written;
 *  an anchor that does not hit exactly once aborts the script with nothing written.
 *  The CI figures are the ones measured on the pull request's own run (ci-figures.mjs). */
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
const CHECK = process.argv.includes('--check'); // every check, nothing written
const V = '0.24.2';
const PREV = '0.24.1';
const DATE = '2026-12-18';
const CI = { tests: 1899, pass: 1898, fail: 0, skipped: 1, run: '50178613678' };
if (!(CI.tests > 0 && CI.tests === CI.pass + CI.skipped && CI.fail === 0 && /^\d+$/.test(CI.run))) {
  throw new Error('fill the CI tests/pass/skipped figures and the ci run id first');
}
const FACTS = [`${CI.tests} 个单元测试 CI 门禁`, `最新 CI：${CI.pass} 通过 / ${CI.skipped} 跳过`];
const ENTRY = ["## [0.24.2] - 2026-12-18","","这一版做的是长周期工作里上下文管理的一轮实改,外加自进化调它的那道门、发布方式的一次更换。小窗口下,第二个上下文管理器清得动、清掉的东西取得回;写交接不再每一趟重写一整份;自进化多了一道「件的门禁」,拿真实任务读过一件设置好不好,过了才写配置,可以撤回。上下文管理与自进化的这几条,都是拿真模型在真任务上读出数来再定的,七次真实读数的规则、数据与结论全部公开。发布改走可信发布,仓库里和流程里都不再有 npm 令牌。覆盖 #105 到 #143;逐条的起因、做法与数在 `docs/DEVLOG.md` 一百三十七到一百七十三。","","**小窗口下也清得动**(#109、#116;一百四十一、一百四十八)。第二个上下文管理器(`contextManager.mode: 'v2'`)从前只清最后 8 条消息之前的工具输出;窗口小的时候,尾部里装着几回大读取,一趟清完视图仍在预算之上,又没写过交接,连新窗口都开不了。现在清完还在预算之上,接着清尾部里的工具输出,最旧的先走;**最新一轮的结果不动**——那是模型马上要头一次看的东西,换成占位符它只会再去取回来。一个工具结果从前可以到 60,000 字符,比小窗口的整个预算还大;现在至多占预算的一半、至多 60,000 字符。某一轮自己的结果就超预算的,照实交给模型,压缩事件里 `charsAfter` 如实记着,不装作落回了预算。","","**截掉的不等于丢了**(#117、#122、#124、#125、#127;一百四十九、一百五十四、一百五十六、一百五十七、一百五十九)。工具结果超出上限的部分,尾部留在存储里:注记说出怎样取回(`recall_context`),压缩时交给交接的是全文。取回的一页放得进上限——「下一页从哪里起」那一行不再被截掉。去重环只在结果还在对话里时答提示;结果被清出去之后的原样再读,是从存储里给回内容,不是一句「你已经跑过了」。工具调用按真实大小计入预算(从前每个调用都算 80 字符,参数再长也一样),旧的长调用在视图里截成头部。运行转录里每次工具结果一行带全长。","","**写交接:三条新设置,一处缺省改动,两处缺省照旧**(#113、#118、#120、#123、#126、#139、#141;一百四十五、一百五十、一百五十二、一百五十五、一百五十八、一百七十、一百七十二)。","- **攒够了再写**:`handoffMinEvictedChars`,清掉的字符不到这个数就不写交接。**缺省从 0 改成 20,000**——第三次真实读数上四条都成立,是这一轮唯一落地的缺省。","- **分节写**:`handoffSectionChars`,有地方就只追加一节,放不下才整体重写。缺省 8,000,等于从不追加(第五次读数:写是便宜了,交接却滚到上限、丢了一对)。","- **滚动交接**:`handoffRoll`(缺省关)——交接记成底座加底座之后的各节,一节放不下而底座旁边放得下时,把各节与新一批写成一节、底座不动;`handoffRollAfter`(缺省 0)——底座之后站了几节就滚。第六、七次读数的结论见下面。","- 合并式的交接提示词写明上限与「放不下先写什么」;一趟压缩说出上限截掉了多少(`handoffCutChars`)。","- 上下文管理器的写作有了自己的路由:`routing.context`,不写就跟着 chat。","- 写作的令牌与时间计入运行的账:压缩事件、运行记录与 `result.json` 都留下这一趟调了几次、用了多久、花了多少令牌、是哪种写法(`writeKinds`)。","","**自进化去调它**(改进 E;#105、#106、#107、#115、#119;一百三十七、一百三十八、一百三十九、一百四十七、一百五十一)。`hmh bench --skeleton=context.management` 把上下文管理的读数做进产品:两段会话、四行,仪器先对自己的三道检查。进化周期给一件点名提案(`evolution.parts: true`),在工场会话上搜邻居、在留出会话上验收;开了门禁(`{ gate: { tasks, maxTokens, repeats?, maxCostRatio? } }`)就拿它去读任务目录里的每一个任务,只有 `kept` 才写进使用者的 `config.json`,`evolution/parts-applied.jsonl` 记下前后,`hmh evolve --undo-part` 一次一次撤回。门禁要诚实:没用到件的任务不计入;配对不足读成「配对太少」、不落地;小任务目录永远到不了 60 对,读数里说出这件事和出路。README 补了两节:小窗口下怎么配、自进化怎么去调。","","**七次真实读数**(规则都写在发车之前;证据在 `website/evidence/experiments/`):","1. 件门禁的第一次(`part-gate-real-2026-12-16/`):走得通;`kept` 说的只是「没读到反对」——门禁因此改诚实(#115)。","2. 分节写 4,000(`part-gate-sections-2026-12-17/`):不缩短交接,写的次数是被取回赶出来的。","3. 两个杠杆(`part-gate-levers-2026-12-17/`):攒够了再写(0 → 20,000)四条都成立,缺省落地;上限减半不成立。","4. 上限减半在新代码上重读(`part-gate-cap-2026-12-17/`):模型对写明的上限一回照写一回没照,写作时间跟着供应商的速度走;缺省不动。","5. 一节 1,000、不滚动(`part-gate-sections-1000-2026-12-17/`):写便宜了,交接滚到上限、取回翻倍,丢了一对;缺省不动。","6. 滚动交接(`part-gate-roll-2026-12-17/`):写得短、跑得快(每次写的输出令牌是在用的 0.28 倍),交接在第一对仍长了 13%;缺省不动。","7. 滚动来得更早(`handoffRollAfter` 1,`part-gate-roll-after-2026-12-18/`):底座小才管用(第一对交接是在用的 0.74 倍),底座大帮不上(第二对 1.16 倍)——交接的长度由第一份交接有多长定;两条不成立,缺省不动。这条杠杆到此为止。","","**发布改走可信发布**(#137、#138;一百六十八、一百六十九)。发布流程不再读任何令牌:GitHub Actions 用 ID 令牌向 npm 交换一次发布身份(`permissions: id-token: write`、npm ≥ 11.5.1);每个包在自己的 npm 页面上配可信发布方。发版因此是三步:确认 16 个包的可信发布方在 → 派发一次无害的探针(`probe=true`)要 16 OK → 推标签。发布之后等登记处生效,从五次三十秒改到最长二十分钟——上一版三个包八分钟后才可见,被记成假红。同一个 PR 里 `@hmharness/lsp` 的 `package.json` 补上了 `repository`。","","**官网与清树**(#129、#132、#135;一百六十一、一百六十四、一百六十七)。站点同步从一份写死的清单改成整棵树同步:此前九个带个人路径的证据文件在官网上挂了三个月,门禁的新规则第一次跑在站点树上就拦下了,换成了脱敏版(`website/evidence/REDACTION-2026-12-17.md`);账号的目录名离开受控文件,门禁多三条。`scripts/` 清掉 38 个一次性脚本,发版脚本只留最近四版。","","**别的**:#108 目标文件的写入按时间等被占的文件(最多 5 秒,从前八次约 1.4 秒);#112 驱动器把「告诉模型有什么工具」与「实际提供给模型什么」对齐;#128 `hmh provider list` 标出被指去写交接、当裁判的那一家。","","**接口**:`HmhConfig.contextManager` 多 `handoffMinEvictedChars`(缺省 20,000)、`handoffSectionChars`、`handoffRoll`、`handoffRollAfter`;`routing.context`;压缩事件多 `writeKinds`、`handoffCutChars`、`handoffWriteMs`;`evolution.parts`(三种写法)、`evolution.parts.gate`、`applyOnFewPairs`;`hmh bench --skeleton=context.management`;`hmh evolve --undo-part`;`evolution/parts-applied.jsonl`。没有移除导出。","","**测试**:CI 实测 1899(1898 通过 / 1 跳过;另有脚本测试不计入)。相对上一版的条目(1851)净增 48 条测试。"].join('\n');
const NOTE = "新功能: 长周期工作的上下文管理一轮实改——小窗口下第二个上下文管理器清得动、截掉的工具结果留着尾巴取得回; 写交接可以分节、攒够了再写(缺省 20,000)、可以滚动(handoffRoll、handoffRollAfter, 缺省关), 写作有自己的路由 routing.context; 自进化多了一道件的门禁(evolution.parts, 真实任务上读过才写配置, 可撤回)与 hmh bench --skeleton=context.management; 七次真实读数如实公开; 发布改走可信发布——不再有 npm 令牌, 发布后等 npm 生效最长二十分钟";
const edits = [
  ['CHANGELOG.md', [[`## [${PREV}] - 2026-12-16`, `${ENTRY}\n\n## [${PREV}] - 2026-12-16`]]],
  ['website/llms.txt', [
    [`npm 包 @hmharness/cli ${PREV} · 单仓 16 包`, `npm 包 @hmharness/cli ${V} · 单仓 16 包`],
    ['1899 个单元测试 CI 门禁（最新 CI：1898 通过 / 1 跳过）', `${FACTS[0]}（${FACTS[1]}）`],
  ]],
  ['website/llms-full.txt', [
    ['最后更新 2026-12-16，npm 包 @hmharness/cli 0.24.1。', `最后更新 ${DATE}，npm 包 @hmharness/cli ${V}。`],
    ['当前 0.24.1；', `当前 ${V}；`],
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
