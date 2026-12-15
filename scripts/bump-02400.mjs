/** 0.24.0 release prep: versions + FALLBACK_PINS + CHANGELOG + release-notes + website + AGENTS.
 *  Same shape as bump-02362.mjs: every text is embedded, so the release commit does
 *  not depend on local files. Every anchor is checked BEFORE anything is written;
 *  an anchor that does not hit exactly once aborts the script with nothing written.
 *  The CI figures are the ones measured on the pull request's own run (ci-figures.mjs).
 *  0.23.62 was tagged on 2026-12-13 and did not reach npm (the latest there was 0.23.61
 *  on 2026-12-15), so this release carries that entry too; NEW is counted against the
 *  figure of the 0.23.62 entry. The download facts (scripts/site-data.cjs) are read
 *  from the registries after the publish, not here.
 *  `--check` runs every check and writes nothing (the figures do not matter there:
 *  they are only what gets written). */
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
const CHECK = process.argv.includes('--check');
const V = '0.24.0';
const PREV = '0.23.62';
/** What the website and AGENTS.md say today (refreshed after the 0.23.62 release): tests / pass / skip. */
const SITE = { tests: 1364, pass: 1363, skipped: 1 };
const PREV_TESTS = 1360;
const DATE = CHECK ? '2026-12-15' : '2026-12-??';
const CI = CHECK ? { tests: PREV_TESTS + 290, pass: PREV_TESTS + 289, fail: 0, skipped: 1, run: '0' } : { tests: 0, pass: 0, fail: 1, skipped: 0, run: '' };
if (!(CI.tests > PREV_TESTS && CI.tests === CI.pass + CI.skipped && CI.fail === 0 && /^\d+$/.test(CI.run))) {
  throw new Error('fill the CI tests/pass/skipped figures and the ci run id first');
}
if (!/^\d{4}-\d{2}-\d{2}$/.test(DATE) || DATE < '2026-12-15') {
  throw new Error('fill the release date first');
}
const NEW = CI.tests - PREV_TESTS;
const FACTS = [`${CI.tests} 个单元测试`, `最新 CI：${CI.pass} 通过 / ${CI.skipped} 跳过`];
const ENTRY = [
  `## [${V}] - ${DATE}`,
  '',
  '自进化这一版有了三道写着错误率的门、一份在任何一次运行之前就冻结的评估协议,和在 agentic 任务上跑评估的命令;官网整体换了一套设计;第一次配置服务商的坑修了。[0.23.62] 打了标签但没有发到 npm(npm 上的上一版是 0.23.61),它的修复随这一版一起发出。审计、模拟和每条计数见 `docs/research/self-evolution-plan-rewrite-2026-12-13.md` 与 `website/evidence/experiments/`,任何人可以重跑。',
  '',
  '**哪些失败模式可以判技能**:一种失败模式只有在真实会话上量过查准率、95% 区间的下界过线(0.75)之后,技能才许点名它、才拿它判去留;框架自己修的那几类,量得再准也不许。十二种里今天只有「要改的原文找不到」一种可以进判定(「改了没验证」9/10、下界 60%,不到线)。点名别的提案在花任何评测预算之前被丢掉,并说出量到的数。线(0.75)是看过三轮数据之后定的,不是事先登记的——代码注释、证据说明和开发日志里都这样写。',
  '',
  '**基准门禁改成成对决策**:原先一题翻掉就拒,自 11 月 25 日起 111 个真实候选一个也没过。现在同一道题在两条臂里跑同样的次数,第 j 次对第 j 次配对,只看结果不同的对,做精确的单侧检验(0.05,写在任何真实候选被它判之前);每题 2 到 6 次,直到凑够 60 对(`evolution.benchRepeats` 是各主目录自己的选择)。模拟(真实基准的通过率分布,每格 2 万场):什么都不改的候选被拒 1.4%–3.3%,老规则是 69%–100%。盲区也写明:92 道题里弄坏 2 道的候选,100 次里只抓到 13 次——这道门判的是「整体更差」,不是「某道题坏了」。',
  '',
  '**金丝雀:一个失败模式一个位置,没有目标不进金丝雀**:没点名失败模式的提案(流程类技能的提案、任何预设)原先照样过门禁进金丝雀,只能按「有没有给出答复」判——这个信号什么也说明不了。现在在花预算之前扣下(`held`)。同一失败模式只有一个金丝雀位置:位置有主时,后来的候选记进档案候位(`deferred`),不跑留出集;对模型来说候位的候选是「没被判过」,不是「被否决、去修补」。在一台真实主目录里只读量到:16 个金丝雀,没有一个点名失败模式,其中 13 个入座 89–95 天至今没有结论。',
  '',
  '**金丝雀的试验**:对点名了失败模式的金丝雀,「两边各 8 条、差 10 个百分点」的老规则(没有错误率,每一轮读一次)换成一场事先写定的序贯试验:实验组攒到 30、60、90、120、150 条记录时各看一次,第五次看完试验就结束;有益一侧每一看的水平是 0.002、0.003、0.004、0.006、0.01,有害一侧每一看 0.005,整场试验两侧各 2.5%。看过的记下来,两次看之间循环来了也不判。结局只有三种:晋升;退回草稿;「没看到效果」,同样让位。90 天没有新的一次看,判不了,也让位。被使用者钉住的技能,判定照说,不动。模拟(每格 2 万场):什么都不改的技能误晋升 1.1%–1.3%、误退休 1.0%–1.1%,被替换的老规则在同一批记录上是 43%–49% 和 41%–47%。`hmh bench --impact` 的徽标改为「试验中 / 晋升 / 退休 / 无效果 / 没判成」。旧金丝雀(没点名失败模式)仍按它晋升时的规则判。到这一版发出,还没有一个真实的金丝雀被这条规则判过。',
  '',
  '**预注册评估协议**:这套自进化有没有让 agent 在 agentic 任务上更好,由一份在冻结时一个运行都没做过的协议来判(`docs/research/prereg-eval-protocol-2026-12-14.md`,修订只出新版本、只管之后的运行)。主终点是任务通过率(真值是留出的测试,agent 退出之后才判,它对测试的改动还原);并列终点是成功运行的 token;空臂与进化臂第 j 次对第 j 次配对,只看一次,0.025。阶段 0 先让空臂每题跑 5 次:空臂通过率的 80% 单侧上界之外不到 30 个点,就不跑阶段 1、换任务族。余量、样本量、配对与判定都在 `packages/evolution/src/prereg.ts`,决定之前和读数之后是同一份代码。',
  '',
  '**agentic 任务与评估命令**:任务格式、判定器和三条不用模型的对照进了产品(`packages/evaluation`);`hmh bench --agentic=<目录>` 逐题跑对照——参考解通过、起始工作区真值失败、备选解通过,没有模型的调用。`hmh bench --agentic=<目录> --stage0|--stage1 --config=<文件> --seed=N` 是协议的两个阶段:每次运行在自己的进程里、在一道写入围栏之后(驱动器);两条臂按公开种子的顺序跑,对子整体重来,计划文件写明种子、模型、题集,之后不许变;报告从记录读出。供应商端点不答的时候不开尝试:每次尝试前先问一次端点(不带钥匙的 GET),不答就等,最多 30 分钟(`--provider-wait=<秒>`),等到上限还不答就停下、不取任何尝试,重新运行同一条命令从记录接着跑。输出目录在 git 检出里面就拒绝;上方有 `node_modules` 而周围没有检出的,明说一句并记进报告。被打断的运行不再把钥匙留在盘上。模型调的 `run_tests` 不再堵住驱动器:测试卡住时到时限把整棵进程树停掉,题目自己的时限一到也切得到它,那次运行照协议记为超时,不再算仪器的故障。',
  '',
  '**agentic 任务集**:十五道题,每道取自这个仓库的一次真实缺陷修复,放在 `tasks/agentic`;一道门逐字节对着提交历史读每一个文件(`AGENTIC-TASKS-OK`)。题集指纹 `d84943c8f1348249`。',
  '',
  '**提案可以附带一个任务**:进化的提案可以带一道复现任务,门禁在命令行上跑它自己的任务(成对门禁、预算按整轮计、每次运行前读)。开关默认关:`evolution.agenticGate: { maxTokens, repeats? }`。开着,就是允许在本机以当前账号运行模型写的测试(没有沙箱)。',
  '',
  '**`hmh session audit`**:按失败模式数过去会话的命令(`[--since] [--shapes] [--json]`),只读。洞察记录多一个字段 `failureModes`,从这次运行自己的轨迹数出来;进化的提案提示词拿到最近轨迹显示了什么,并要求提案点名它针对的失败模式;针对框架自己会修的失败的提案,在花预算之前被丢掉。截断之前先脱敏:一把从中间被截断的钥匙原先哪条规则都认不出,它的前半截过了每一道门;三处改成先脱敏。',
  '',
  '**检测器的查准率**:对着同一批 243 个真实会话量了三次,修了六处。没给路径的编辑调用在动作门之前就被拒(原先会被批准、然后打开一个叫「undefined」的文件——79 次「编辑路径缺失」里有 77 次是这个);「改了没验证」从 107 次、抽 15 条 0 条成立,降到 10 次、9/10 成立;「回答说验证过」的过度声称不再出现。这是一台机器的会话、一个模型一遍标注的结果,不是人工、不是盲标。',
  '',
  '**第一次配置服务商**:新装之后存下第一个服务商,界面说「已保存」,但会话并不切到它——发第一条消息报错,还要再敲一条没人提过的命令。现在存下时,如果会话此刻没有能用的模型、而刚存的这个能用,它就成为会话的路由;终端和网页都说出「已设为当前模型,直接发消息即可」。',
  '',
  '**官网**:八个页面换成同一套设计系统(零第三方依赖):安装命令一键复制(国内镜像开关,选择记在本机)、下载中心每个文件可复制下载地址、点击后按钮走「准备中 → 下载已开始」并写出文件名、大小与校验和、密钥配置生成器(密钥只停在本机内存里)、中英双语、深浅主题、三种屏宽;404 页从任意深度都能带回站内;服务商清单与下载事实各只有一个来源;`check-website` 多了五条规则,46 个改坏对照全部抓到。',
  '',
  `**测试**:CI 实测 ${CI.tests}(${CI.pass} 通过 / ${CI.skipped} 跳过;另有脚本测试不计入)。相对上一条(0.23.62,${PREV_TESTS} 条)净增 ${NEW} 条测试。`,
].join('\n');
const edits = [
  ['CHANGELOG.md', [[`## [${PREV}] - 2026-12-13`, `${ENTRY}\n\n## [${PREV}] - 2026-12-13`]]],
  ['website/llms.txt', [
    [`npm 包 @hmharness/cli ${PREV} · 单仓 16 包`, `npm 包 @hmharness/cli ${V} · 单仓 16 包`],
    [`${SITE.tests} 个单元测试 CI 门禁（最新 CI：${SITE.pass} 通过 / ${SITE.skipped} 跳过）`, `${FACTS[0]} CI 门禁（${FACTS[1]}）`],
  ]],
  ['website/llms-full.txt', [
    ['最后更新 2026-12-13，npm 包 @hmharness/cli 0.23.62。', `最后更新 ${DATE}，npm 包 @hmharness/cli ${V}。`],
    ['当前 0.23.62；', `当前 ${V}；`],
    [`${SITE.tests} 个单元测试 CI 门禁（最新 CI：${SITE.pass} 通过 / ${SITE.skipped} 跳过）`, `${FACTS[0]} CI 门禁（${FACTS[1]}）`],
  ]],
  ['website/index.html', [
    [`"softwareVersion":"${PREV}"`, `"softwareVersion":"${V}"`],
    [`<b>${SITE.tests}</b><span data-i18n="s3">单元测试(${SITE.pass} 通过/${SITE.skipped} 跳过)</span>`, `<b>${CI.tests}</b><span data-i18n="s3">单元测试(${CI.pass} 通过/${CI.skipped} 跳过)</span>`],
    [`s3: '单元测试(${SITE.pass} 通过/${SITE.skipped} 跳过)'`, `s3: '单元测试(${CI.pass} 通过/${CI.skipped} 跳过)'`],
  ]],
  ['website/faq.html', [
    [`"softwareVersion": "${PREV}"`, `"softwareVersion": "${V}"`],
    [`${SITE.tests} 个单元测试门禁（最新 CI：${SITE.pass} 通过 / ${SITE.skipped} 跳过）`, `${FACTS[0]}门禁（${FACTS[1]}）`],
  ]],
  ['AGENTS.md', [
    [`full unit suite (CI gate; ${SITE.tests} tests at time of writing)`, `full unit suite (CI gate; ${CI.tests} tests at time of writing)`],
  ]],
];
// ---- validate everything in memory first ----
const done = [];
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
rn.notes.unshift({ v: V, date: DATE, note: '自进化: 判技能的失败模式先量查准率再点名, 基准门禁改成成对决策, 金丝雀按一场事先写定的序贯试验判, 预注册评估协议与十五道 agentic 任务; 新装后存下第一个服务商即可直接发消息; 测试卡住不再堵住评测; 官网换新设计(含 0.23.62 的修复)' });
done.push([rnPath, JSON.stringify(rn, null, 2) + '\n']);
// ---- all checks passed: write (nothing under --check) ----
if (CHECK) {
  console.log(`release ${V}: every anchor hit exactly once; ${bumped.length} packages, 2 pin tables and ${done.length} files would be written; nothing was`);
  process.exit(0);
}
for (const [f, t] of done) writeFileSync(f, t, 'utf8');
for (const [f, t] of bumped) writeFileSync(f, t, 'utf8');
console.log(`release ${V} prepared with CI ${CI.run}: tests ${CI.tests} / pass ${CI.pass} / skipped ${CI.skipped}; ${NEW} more than the ${PREV_TESTS} of ${PREV}`);
