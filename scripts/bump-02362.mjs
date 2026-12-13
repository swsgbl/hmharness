/** 0.23.62 release prep: versions + FALLBACK_PINS + CHANGELOG + release-notes + website + AGENTS.
 *  Same shape as bump-02361.mjs: every text is embedded, so the release commit does
 *  not depend on local files. Every anchor is checked BEFORE anything is written;
 *  an anchor that does not hit exactly once aborts the script with nothing written.
 *  The CI figures are the ones measured on the pull request's own run (ci-figures.mjs). */
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
const V = '0.23.62';
const PREV = '0.23.61';
const DATE = '2026-12-13';
const CI = { tests: 1360, pass: 1359, fail: 0, skipped: 1, run: '49047823555' };
if (!(CI.tests > 0 && CI.tests === CI.pass + CI.skipped && CI.fail === 0 && /^\d+$/.test(CI.run))) {
  throw new Error('fill the CI tests/pass/skipped figures and the ci run id first');
}
const FACTS = [`${CI.tests} 个单元测试`, `最新 CI：${CI.pass} 通过 / ${CI.skipped} 跳过`];
const ENTRY = [
  `## [${V}] - ${DATE}`,
  '',
  '真实会话里最大的三类失败是框架自己造的,自进化门禁另有三处缺陷(承接 [0.23.61])。这一版把它们修在框架里。审计过程、打开核对过的来源和每条计数见 `docs/research/self-evolution-plan-rewrite-2026-12-13.md` 与 `website/evidence/experiments/selfevo-audit-2026-12-13/`,任何人可以重跑。',
  '',
  '**命令输出按控制台代码页读**:中文 Windows 上 `dir`、`findstr`、PowerShell 和构建工具用 GBK 输出,一律按 UTF-8 读就成了替换字符(审计的 243 个会话里有 907 条这样的输出)。`run_command` 与环境适配器现在收字节,每一段连续的非 ASCII 字节作为一个整体来读:是合法 UTF-8 就原样保留,不是就按控制台代码页读(进程内探测一次;`HMH_CONSOLE_ENCODING` 可覆盖)。整段输出本来就是合法 UTF-8 时行为不变。',
  '',
  '**在 cmd 里写 Unix 读文件命令,照做不拒**:审计里这类拒绝有 294 次,每次白费一轮。现在以 cat / head / tail / wc -l / grep 开头的那一段原地改写成等价命令(读一个文件,或读左边管道的输出),ls、which 同理,其余段原样保留;一段翻译不了就整条拒绝并给提示。对那 294 条逐条回放:175 条翻译执行;114 条本来就不是宿主机命令——被拒的词在双引号里,是设备或容器那条命令的参数——现在原样执行;5 条仍然拒绝并给提示。系统提示词改为如实说明哪些写法会翻译,并有测试保证说的和做的一致。',
  '',
  '**审批超时如实说**:没人应答的审批原来以“用户拒绝”交给模型,模型接着再问(审计里 9 个会话、51 次、累计空等 213 分钟)。现在说“时限内无人批准”,工具不运行;同一任务里第二次提示起只等 30 秒,新任务重新等满。',
  '',
  '**自进化门禁,两臂抽样对等**:基线原来每题跑一次,候选每题要两次都过,和基线一样的候选看起来更差——修复后的 90 次门禁运行里,什么都没改的候选能通过的概率只有 1.61%。现在基线和候选、训练集和留出集四条臂都是两次都过才算过,成本取两次里较大的那次。',
  '',
  '**基线不可用就停**:基线丢了几道题(供应商中途报错),或比之前至少 5 轮的中位数低 25 个百分点以上时,本轮不提候选、不评判、不做代码进化。候选自己那一轮断掉记为“未评判”,不写进被否决存档。',
  '',
  '**否决落到槽位上**:候选晋级后被放进金丝雀槽位,留出集没过时的回滚却只去 `skills/active/` 找,被否决的那一版留在金丝雀里(真实日志里发生过 1 次)。现在晋级一律撤回:这一版离开槽位、留作被否决的快照,有旧版本就把旧版本恢复到它原来的槽位(金丝雀回到金丝雀,不会变成全量生效)。',
  '',
  '**环境适配器里带引号的命令**:Windows 上 `runShell` 把命令再转义了一层,引号全成了字面量——`node -e "console.log(1)"` 求值的是字符串本身,什么都不输出。鸿蒙适配器的 hdc 命令和终端环境都受影响。',
  '**浏览器扩展的配对不再被过期的存储回答打断**:后台脚本启动时会向存储读不止一次配对信息。一次在修改之前发出、之后才返回的读取,带回来的是“没有令牌”,被当成现状采用,刚拿到的令牌就在内存里被清掉,扩展停在未配对(这一版发版检查时在 Edge 上撞到 1 次)。现在只有读取发出之后内存里没有变化、也没有写入在途的回答才被采用;写入完成之后不再留下误导的“挂起”标记。',
  '**桌面模式的主机不再把“还没写完的锁”当成“没人占用”**:单实例的锁文件是原地改写的,有一瞬间是空文件;另一个主机恰好在这一瞬间读到它,就会当成没有人在用而启动。现在读到空的或不完整的锁会稍等再读几次,仍然读不出才当作没有。同一处的测试也修了:它曾在这个瞬间读到空文件而失败,又因为失败排在清理之前,把拉起的主机进程留在了后台,CI 的测试进程因此永不退出(这一版发版时挂了 17 分钟,手动取消后才拿到日志)。现在它等锁写完再读,并且无论断言是否成立都清理自己拉起的进程;CI 的工作加了 45 分钟的上限。',
  '',
  `**测试**:CI 实测 ${CI.tests}(${CI.pass} 通过 / ${CI.skipped} 跳过;另有脚本测试不计入)。这一版净增 77 条测试,140 个突变全部被为它们写的测试抓到。`,
].join('\n');
const edits = [
  ['CHANGELOG.md', [[`## [${PREV}] - 2026-12-05`, `${ENTRY}\n\n## [${PREV}] - 2026-12-05`]]],
  ['website/llms.txt', [
    [`npm 包 @hmharness/cli ${PREV} · 单仓 16 包`, `npm 包 @hmharness/cli ${V} · 单仓 16 包`],
    ['1287 个单元测试 CI 门禁（最新 CI：1286 通过 / 1 跳过）', `${FACTS[0]} CI 门禁（${FACTS[1]}）`],
  ]],
  ['website/llms-full.txt', [
    ['最后更新 2026-12-05，npm 包 @hmharness/cli 0.23.61。', `最后更新 ${DATE}，npm 包 @hmharness/cli ${V}。`],
    ['当前 0.23.61；', `当前 ${V}；`],
    ['1287 个单元测试 CI 门禁（最新 CI：1286 通过 / 1 跳过）', `${FACTS[0]} CI 门禁（${FACTS[1]}）`],
  ]],
  ['website/index.html', [
    [`"softwareVersion":"${PREV}"`, `"softwareVersion":"${V}"`],
    ['<b>1287</b><span data-i18n="s3">单元测试(1286 通过/1 跳过)</span>', `<b>${CI.tests}</b><span data-i18n="s3">单元测试(${CI.pass} 通过/${CI.skipped} 跳过)</span>`],
    ["s3: '单元测试(1286 通过/1 跳过)'", `s3: '单元测试(${CI.pass} 通过/${CI.skipped} 跳过)'`],
  ]],
  ['website/faq.html', [
    [`"softwareVersion": "${PREV}"`, `"softwareVersion": "${V}"`],
    ['1287 个单元测试门禁（最新 CI：1286 通过 / 1 跳过）', `${FACTS[0]}门禁（${FACTS[1]}）`],
  ]],
  ['AGENTS.md', [
    ['full unit suite (CI gate; 1287 tests at time of writing)', `full unit suite (CI gate; ${CI.tests} tests at time of writing)`],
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
rn.notes.unshift({ v: V, date: DATE, note: '修复: 中文 Windows 上命令输出不再乱码(按控制台代码页读); 在 cmd 里写 cat / head / tail / wc / grep / ls / which 会翻译成等价命令照做, 引号里的 Unix 词不再误拒; 审批无人应答时如实说超时, 同一任务后续只等 30 秒; 自进化门禁两臂抽样对等、基线不可用就停、留出集否决后撤回晋级; 环境适配器带引号的命令不再被弄坏; 浏览器扩展的配对不再被过期的存储回答打断; 桌面模式读到没写完的锁不再当成没人占用' });
done.push([rnPath, JSON.stringify(rn, null, 2) + '\n']);
// ---- all checks passed: write ----
for (const [f, t] of done) writeFileSync(f, t, 'utf8');
for (const [f, t] of bumped) writeFileSync(f, t, 'utf8');
console.log(`release ${V} prepared with CI ${CI.run}: tests ${CI.tests} / pass ${CI.pass} / skipped ${CI.skipped}`);
