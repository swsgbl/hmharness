/** 0.24.0 release prep: versions + FALLBACK_PINS + CHANGELOG + release-notes + website + AGENTS.
 *  Same shape as bump-02362.mjs: every text is embedded, so the release commit does
 *  not depend on local files. Every anchor is checked BEFORE anything is written;
 *  an anchor that does not hit exactly once aborts the script with nothing written.
 *  The CI figures are the ones measured on the pull request's own run (ci-figures.mjs). */
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
const CHECK = process.argv.includes('--check'); // every check, nothing written
const V = '0.24.0';
const PREV = '0.23.62';
const DATE = '2026-12-16';
const CI = { tests: 1846, pass: 1845, fail: 0, skipped: 1, run: '49719606960' };
if (!(CI.tests > 0 && CI.tests === CI.pass + CI.skipped && CI.fail === 0 && /^\d+$/.test(CI.run))) {
  throw new Error('fill the CI tests/pass/skipped figures and the ci run id first');
}
const FACTS = [`${CI.tests} 个单元测试 CI 门禁`, `最新 CI：${CI.pass} 通过 / ${CI.skipped} 跳过`];
const ENTRY = ["## [0.24.0] - 2026-12-16","","这一版做三件事:把「自进化到底有没有让智能体变好」变成一道答得上的题,给长周期的工作搭骨架,并修掉骨架自己丢东西的毛病。承接 [0.23.62]。npm 上的上一版是 0.23.61——0.23.62 打了标签,没有发到 npm(令牌失效),所以这一版也带着 [0.23.62] 的全部修复。调研与设计在 `docs/research/` 下(2026-12-13 的自进化计划重写、2026-12-14 的预注册评测协议及其第 2 版、2026-12-15 的长周期骨架),协议之后又改了三版,每一版都写明改了什么、为什么、哪些旧记录作废;读数在 `website/evidence/experiments/` 下;开发日志从九十四条到一百三十三条逐日记了做法和改坏对照,下文括号里是 PR 号。","","**自进化的三道门,错误率先写下来再判**。一是哪些失败模式可以判技能:一种失败模式只有在真实会话上量过查出率、95% 区间的下限过了线(0.75),技能才能点名它、拿它判去留;量过的十二种里只有「被改的原文找不到」一种过线,其余点名了也在花掉基准预算之前被拿掉,并说出量到了什么(#61)。二是基准门禁改成成对判定:每道题候选的第 j 次运行与基线的第 j 次配成一对,对结果不同的那些对做单侧精确检验,α 取 0.05、事先写下;每道题 2 到 6 次,直到凑满 60 对。旧规则是候选只要有一道题掉下就否决——自 2026-11-25 起否决了 111 个真实候选里的 111 个,在真实基准的分布上模拟,一个什么都没改的候选也每次被否决(#62)。三是金丝雀:每种失败模式一个槽位,提案没有点名失败模式就不放金丝雀、不花基准预算(#63);金丝雀的试验在固定的几次上看(暴露到 30、60、90、120、150 条带轨迹的记录时),第五次看完必有结论,两个单侧检验的错误率先写下;此前一台真实的 home 里 16 个金丝雀都没写目标失败模式,其中 13 个坐了 89–95 天,一个有结论的都没有(#63、#64)。第一次真实循环交上来的提案把失败模式写在了正文第三行、字段里没有,被这道门扣下;现在提案正文开头十行里自己写的「Failure mode: <id>」读作点名,报告里记 `failureModeDeclaredIn: \"text\"`(#96)。","","**`hmh session audit [--since] [--shapes] [--json]`**:按失败模式列出一张计数表,只读不写;11 个稳定的失败模式编号,44 个已知答案的核对随产品测试一起跑。洞察记录带上每个会话自己的轨迹显示了什么(`failureModes`):`{}` 表示看过、没有可报的,没有这个字段表示还没人看过。进化的提案提示词读到的是最近这些轨迹(#56)。检出器又修了六处、量了三遍;少写了必填参数的工具调用在行动门之前就被拒绝——此前一个没写 `path` 的 `edit_file` 会被批准,然后去打开一个叫「undefined」的文件(243 个真实会话里 79 次「编辑没写路径」中的 77 次)(#57)。","","**预注册评测**:协议在跑任何一次之前写下并冻结(`docs/research/prereg-eval-protocol-2026-12-14.md`,#65):问的是自进化在 agentic 任务上是否让智能体更好,真值在环境里(智能体退出之后才判,它改过的测试恢复原样);主要终点是任务通过率,共同终点是成功运行的令牌数,代理指标是单发基准的通过率——代理涨了而主要终点没过线,就是奖励作弊的信号。任务格式、判定器、三道不需要模型的对照进了产品(`packages/evaluation`,#66):每道题一个目录,带缺陷的工作区、智能体看不到的真值测试、真实的修复和另一份独立写出的正确实现。阶段 0 的读法、运行的顺序、阶段 1 的读法(#67);一次运行一个进程、文件工具后面有一道围栏(`packages/cli/src/agentic-driver.ts`,#68);`hmh bench --agentic=<题集> --stage0 | --stage1`——两条臂、事先公布的顺序、断了的一对整对重来、冻结的计划、从原始记录生成的报告(#69)。任务集 `tasks/agentic/` 先是十五道、每道取自本仓库一次真实的修复(#70),协议第 2 版再加九道,共二十四道(#83);模型与抽样在阶段 0 之前声明(`model.md`,#73);一道题的对照在仓库外面也必须成立,带 `node_modules` 的检出里什么都不跑(#74、#75);供应商的端点不应答就不开始一次尝试,最多等三十分钟(#77);测试运行挂死不再拖过题目的时限(#78);被打断的运行不把钥匙留在盘上,`rc-` 形状的钥匙补进每一份清单(#71)。进化的提案还可以附带一道复现它点名的失败模式的任务,候选在自己的任务上两条臂各跑一遍再进基准(`packages/evaluation`,`agenticGate`,#72)。","","**阶段 0 的读数,三轮都如实公开**。十五道题上对照臂各跑五次,2026-12-15 15:28:21 结束——合并通过 54/74,余量 22.3 个点,中间的题 7 道,两道门都没过,这一轮不跑阶段 1(#80);连通记录补进证据(#81)。协议第 2 版补了九道更难的题(#83),第二轮跑它们的空臂:45 次运行全部有判定、零故障,24 道合并 75/119、余量 32.9 个点、中间 11 道,结论文件写的判定是 `run`。发页面之前把每一道判为失败的运行看了一遍,有一处对不上:`lock-being-rewritten` 是 0/5 的地板,四次判为失败的原因是「判定超时」,真值却过了。追下去是题目自己的毛病——真值测试用假时钟拨时间,规定了同步读:参考解只把同步读改成异步读、其余一字不动,真值 9 遍里 5 遍挂住、4 遍 4/5,一遍没过;空臂五次全写成了 `await readFile`。这一道题的摆幅 3.2 个点,门只高出线 2.9 个点。记录一条不改,读数照仪器写下的原样发布,页面写明编排器的判定不读成两道门都过了(#92)。","","**修题,重跑,读法写在发车之前**。协议第 3 版:一道题的旧记录作废,题修好后空臂重跑并进去;门怎么读现在写定——空臂至多通过 3 次,余量才够 30 个点(3 次是 30.5,4 次是 29.7)(#94)。真值测试每拨一次钟让 30 毫秒真实时间过去,五个测试名字不变,另加一道「间隔不短于要求的」——整步拨钟分不清 0 毫秒和 20 毫秒,这是旧测试的盲区(#93)。重跑 5 次通过 3 次,没过的两次都是到了题目的时间上限;24 道合并 78/119、余量 30.5 个点,门正好过线——只高出半个点,页面说这不算定论(#95)。题面里还写着「间隔要能被假时钟验证」,是在把智能体往某一种实现上引;协议第 4 版把这句话去掉,读法同样写在重跑之前(#98)。重跑 5 次全过:24 道合并 80/119、余量 28.9 个点,编排器自己判的是 `no-room`——换任务族。照协议第 2 版的出口办:不跑阶段 1,不再往这一族里加题。同一台仪器读两次重跑留下的字节,题面那句话的影响量出来了:旧题面下 5 次的锁文件全是异步读、都提到假时钟,自己写的测试里 2 个拨了假时钟(正是拖到时间上限的两次);题面中性后 4 次同步读、没有一处提到假时钟,token 是上一次的 32%(#100)。","","**进化臂为什么是空的**:把 124 份带洞察档案的运行目录拼成一个 home,`hmh session audit` 在它上面数出 124 个会话、3,599 次工具调用,25 个带失败模式;今天只有 `edit-target-miss` 一种可以进判定,10 个会话、8.1%。循环在上面真实跑了两次:第一个的提案把失败模式写在了正文第三行、字段里没有,被扣下(#96 修了读入);第二个的 `edit-target-recheck` 过了基准,成为第一个从 agentic 会话记录走到金丝雀位的技能——门自己标了弱门(12 对和 6 对,登记要 60 对)。它的试验在这种会话里判不动:金丝雀只进 20% 的会话,第一眼要 30 条暴露记录,约 150 次会话,而三轮阶段 0 一共 124 次;跑到能下结论是 5,200 万到 2.6 亿 token。这笔钱没有花,清单是空的,阶段 1 不发跑。原因从「没人跑循环」变成了「试验的样本量对不上这种会话里失败模式的基础比率」(#99)。","","**长周期开发的骨架**(调研与设计:`docs/research/long-horizon-context-and-goals-2026-12-15.md`,#84):","","- **上下文管理第 2 版(选择加入)**:配置 `contextManager.mode: \"v2\"`。被腾走的每个工具输出有编号,模型可以经 `recall_context` 按编号取回(过长的分段给,也可以按词搜);腾走的内容交模型写成结构化交接(目标、进度、决定、可用的文件与命令、报错与修法、下一步),合并而不是越写越短;交接重建到一定次数、或裁剪腾不动时开新窗口;按供应商报的提示令牌提前触发;每次压缩一条 `context.compacted` 事件(#85)。","- **目标模式**:`hmh goal start|status|run|resume|say|pause|done|log|edit|clear`。一个目标记成一个文件(结果、约束、验收、预算、每次会话的记录、交接),一次开一个普通会话,验收命令决定完成、再开一次还是等使用者;需要使用者时运行器退出而不是空等(#86)。真模型头一回试跑撞出两个缺陷:`--yes` 的许可没传到目标的运行器,同一文件的两个编辑同时跑会丢掉先写的——都已修(#87);会话的角色按功能表定,目标头写明什么必须留给使用者(#88)。","- **学到的东西带范围**:范围是允许送达的范围,不是来源——没写项目的条目哪里都送,写了项目的只在本项目送;检索先过滤再排序(笔记、洞察、技能、金丝雀);自进化周期按所在范围取材,派生的条目继承各证据允许范围的交集。动手前先量了真实 home:1152 条记忆笔记、2766 条洞察,没有一条带范围——登记表读和写的形状从首个公开提交起就对不上,项目级记忆从来没生效过;现在按网页端写的形状读(#89)。","- **两套上下文管理都在丢东西,都修了**(#90)。设计文档给自动压缩留的度量(同一段 200 回合的脚本会话里埋 20 条必须记住的事实,每 50 回合问一次)头一回量出来:默认路径的「滚动摘要」从来不滚——每个回合都从头再写、只看得到最早被裁掉的 24,000 字符,每个超过预算的回合白付一次模型调用(自首个公开版本起);第 2 版开新窗口时把裁剪还没轮到的输出直接扔掉,丢的恰是离当前工作最近的部分。修之前的答对数:只裁剪 18/50、滚动摘要 26/50、第 2 版 17/50(对照 50/50);修之后 18、42、50。这是替身模型量出的上限,真模型会另外丢;读数、仪器和前后两份记录在 `website/evidence/experiments/context-reading-2026-12-16/`。","","**骨架的件清单**:每次运行的开头记录(`run.started`)带上这次是用哪些件跑的——上下文怎么管(第 2 版还是只裁剪)、摘要怎么写、审批怎么问、上限是什么,每一件写明是配置定的、调用方定的还是默认;只有名字和小的数,不写供应商、不写 home、不写工具。这是「骨架的原子化与进化」(设计文档 E 项)的第一步。同时删掉 `meta-harness.ts`:它自第一个公开提交起导出、没有一行用它,它的「独立评估器」是四个数上的一个固定公式——一个看起来像量出来的分数(#101)。","","**配置**:第一次配置时存下的那个供应商,只要它自己能用,就成为会话路由——对话不再落到一个没有地址的默认值上(#60)。","","**每个测试有时限**:每条测试默认有五分钟的上限,跑完最后一个测试进程就退出(`--test-timeout`、`--test-force-exit`);挂死的测试是一条带名字的红线,不再把 CI 拖到 45 分钟的工作上限。五分钟是量过一次的估计:那一轮最慢的测试 55.9 秒,没有过 60 秒的。超时的测试在 node 的计数里记成 cancelled 而不是 failed,退出码仍是 1;读 CI 日志的工具现在把 cancelled 也加进去——只看 fail 的读法会把这样的运行叫成绿的(#91)。R9 的断言之前带上限等监听读到探针(#82)。","","**轮数上限,一直声明着却没人读**:内核的 `maxTurns` 从来没有一行代码读它。第一轮留有结果文件的 74 次运行里 31 次超过题目写的上限(最多 110 轮),第二轮 45 次里 17 次(最多 59 轮,上限 25)。现在它和旧名 `maxTotalTurns` 都是硬上限,取小;点名要上限的调用方才有上限——评测驱动器按题目写的来,没写的记 `null`。交互会话照旧不设:把配置里的数(默认 25)当上限会掐断所有会话(#97)。","","**官网**:一套设计系统,八个页面——文案、下载状态、密钥生成器和 404 都在其中(#58);镜像站真实的 404 与它的缓存,在站点发布之后读回来记下(#59);英文脚注说首月的数据集已经发布(#76)。","","**接口**:`HmhConfig.contextManager`(新,可选)、`HmhConfig.evolution.agenticGate`、`HmhConfig.evolution.benchRepeats`;`remember` 工具多一个 `scope` 参数;`GoalSession.role`(可选,旧记录按序号读)。移除导出:`@hmharness/agent` 里 meta-harness 的七个(`HarnessCandidate`、`HarnessEvaluation`、`MetaHarnessIteration`、`generateCandidate`、`evaluateCandidate`、`selectBest`、`runIteration`),没有代码用过它们;新增 `partsOf`、`partsRecord` 与它们的类型;`run.started` 的载荷多一个 `parts`,不认识它的读者不受影响(#101)。","","**测试**:CI 实测 1846(1845 通过 / 1 跳过;另有脚本测试不计入)。这一版净增 482 条测试;代码改动的每一条都带着为它写的测试,各条的改坏对照记在 `docs/DEVLOG.md` 对应的条目里。"].join('\n');
const NOTE = "新功能: hmh session audit(真实会话的失败模式计数表); 自进化只有量过的失败模式才许判技能, 基准门禁按成对运行判定, 金丝雀一个失败模式一个位置并有序贯试验; 学到的东西带范围; 预注册评估协议(四个版本)与 24 道 agentic 任务, 三轮阶段 0 与三次重跑的读数如实公开——这一族任务留不出 30 个点的余量, 按出口不跑阶段 1; 上下文管理第 2 版(选择加入, contextManager.mode 为 v2); 目标模式 hmh goal; 每个测试五分钟时限; 修复: 配置后第一个能用的服务商成为会话路由, 被中断的运行不再把钥匙留在盘上, rc- 钥匙形状进门禁, maxTurns 对点名要上限的调用方才是上限, 滚动摘要会滚了; 运行开头记下骨架的件(run.started 的 parts), 没人用的 meta-harness 删除";
const edits = [
  ['CHANGELOG.md', [[`## [${PREV}] - 2026-12-13`, `${ENTRY}\n\n## [${PREV}] - 2026-12-13`]]],
  ['website/llms.txt', [
    [`npm 包 @hmharness/cli ${PREV} · 单仓 16 包`, `npm 包 @hmharness/cli ${V} · 单仓 16 包`],
    ['1364 个单元测试 CI 门禁（最新 CI：1363 通过 / 1 跳过）', `${FACTS[0]}（${FACTS[1]}）`],
  ]],
  ['website/llms-full.txt', [
    ['最后更新 2026-12-13，npm 包 @hmharness/cli 0.23.62。', `最后更新 ${DATE}，npm 包 @hmharness/cli ${V}。`],
    ['当前 0.23.62；', `当前 ${V}；`],
    ['1364 个单元测试 CI 门禁（最新 CI：1363 通过 / 1 跳过）', `${FACTS[0]}（${FACTS[1]}）`],
  ]],
  ['website/index.html', [
    [`"softwareVersion":"${PREV}"`, `"softwareVersion":"${V}"`],
    ['<b>1364</b><span data-i18n="s3">单元测试(1363 通过/1 跳过)</span>', `<b>${CI.tests}</b><span data-i18n="s3">单元测试(${CI.pass} 通过/${CI.skipped} 跳过)</span>`],
    ["s3: '单元测试(1363 通过/1 跳过)'", `s3: '单元测试(${CI.pass} 通过/${CI.skipped} 跳过)'`],
  ]],
  ['website/faq.html', [
    [`"softwareVersion": "${PREV}"`, `"softwareVersion": "${V}"`],
    ['1364 个单元测试门禁（最新 CI：1363 通过 / 1 跳过）', `${CI.tests} 个单元测试门禁（${FACTS[1]}）`],
  ]],
  ['AGENTS.md', [
    ['full unit suite (CI gate; 1825 tests at time of writing, 2026-12-16)', `full unit suite (CI gate; ${CI.tests} tests at time of writing, ${DATE})`],
  ]],
];
// ---- validate everything in memory first ----
const done = [];
// the website guard's mutation script anchors its test-count mutants on the figure the FAQ quotes (three
// places): the anchor moves with the release, and the script says so by throwing when it is gone
{
  const file = 'scripts/check-website.mutants.cjs';
  const t = readFileSync(file, 'utf8');
  const from = '1364 个单元测试门禁';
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
