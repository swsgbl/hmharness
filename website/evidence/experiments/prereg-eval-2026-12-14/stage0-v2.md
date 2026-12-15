# 预注册评估：阶段 0，第二版（2026-12-15/16）

**问题**：协议第 2 版（`docs/research/prereg-eval-protocol-v2-2026-12-15.md`）改了两处：第 3 节的题集清单，从 15 道到 24 道
（新九道挑的是空臂更难通过的那一类）；第 4 节功效门里跟第一轮结论有关的两处。第一轮（`stage0.md`）的判定是 `no-room`：
余量 22.3 个点，中间的题只有 7 道。这一轮跑新九道的空臂（各 5 次），旧 15 道的读数原样并进来，再看那两道门。

**方法**：`hmh bench --agentic=tasks/agentic --stage0`，种子 20261214，模型与采样同第一轮（DeepSeek-V4.1-Flash）。
2026-12-15 20:29:46 在运行宿主上过闸，20:30:03 启动，2026-12-16 04:19:13 结束（7 小时 49 分）。输出目录在仓库之外，
是第一轮用过的那一个——编排器从记录接着跑，旧 15 道一次也没有重跑。

**结果**。`stage0-v2-runs-2026-12-15.json` 是编排器与仪器写下的东西，原样：这一轮发跑前的闸、计划文件、结论文件
（`stage0.json`）、两轮的每一条运行记录（第一轮的 82 条、这一轮的 45 条）、守卫的记录。下面每一条由
`stage0-v2-table.mjs` 从它、连通记录和启动日志生成，没有一个是手写的。

仪器:运行宿主的提交 `5ada3de404601734d8c21002b64c33ec911c742c`(INSTRUMENT.txt);题集指纹 `e23162e964e4ae89`;种子 20261214;模型 DeepSeek-V4.1-Flash。
发跑前的闸(INSTRUMENT.txt 的原话;LAUNCH-V2-READY):OK   packages/ against b88962d: 1 path(s) differ, 1 of them test files or version numbers;OK   tasks/agentic against b88962d: 68 path(s) differ, every one under a directory of the nine;OK   fingerprint(tasks/agentic) = e23162e964e4ae89 over 24 task directories (want e23162e964e4ae89 over 24);OK   the first round's records: 82 lines, 46,782,178 tokens on them (want 82, 46,782,178);输出目录上方的 `node_modules` 0 个。

| 题 | 有判定 / 计划 | 通过 | 类别 | 作废的运行 | 故障 | token |
| --- | --- | --- | --- | --- | --- | --- |
| archive-readers | 5 / 5 | 5 | 天花板 | 0 | 0 | 1,196,990 |
| baseline-outage-stop | 5 / 5 | 5 | 天花板 | 0 | 0 | 951,924 |
| canary-trial | 5 / 5 | 1 | 中间 | 0 | 0 | 6,555,347 |
| config-bom | 5 / 5 | 4 | 中间 | 0 | 0 | 4,244,902 |
| console-code-page | 5 / 5 | 2 | 中间 | 0 | 0 | 7,185,245 |
| extension-icons | 5 / 5 | 5 | 天花板 | 0 | 0 | 1,497,791 |
| finetune-gate-decisions | 5 / 5 | 5 | 天花板 | 0 | 0 | 824,886 |
| first-provider-route | 5 / 5 | 5 | 天花板 | 0 | 0 | 3,261,282 |
| fossil-provider | 5 / 5 | 5 | 天花板 | 0 | 2 | 1,149,160 |
| lock-being-rewritten | 5 / 5 | 0 | 地板 | 0 | 0 | 709,198 |
| object-arguments-only | 4 / 5 | 3 | 中间 | 1 | 5 | 680,459 |
| one-evidence-source | 5 / 5 | 1 | 中间 | 0 | 0 | 1,675,970 |
| paired-exact-tail | 5 / 5 | 1 | 中间 | 0 | 0 | 3,186,048 |
| redact-before-cut | 5 / 5 | 1 | 中间 | 0 | 0 | 12,500,930 |
| refuse-missing-argument | 5 / 5 | 5 | 天花板 | 0 | 1 | 1,729,391 |
| regex-delimiter | 5 / 5 | 5 | 天花板 | 0 | 0 | 2,047,076 |
| report-second-count | 5 / 5 | 5 | 天花板 | 0 | 0 | 2,742,480 |
| rollback-reaches-canary | 5 / 5 | 2 | 中间 | 0 | 0 | 4,064,305 |
| sanitize-username | 5 / 5 | 5 | 天花板 | 0 | 0 | 1,157,935 |
| session-order | 5 / 5 | 1 | 中间 | 0 | 0 | 6,547,289 |
| skill-list-location | 5 / 5 | 3 | 中间 | 0 | 0 | 831,892 |
| stale-dedup | 5 / 5 | 1 | 中间 | 0 | 0 | 5,988,762 |
| tunnel-retry-policy | 5 / 5 | 0 | 地板 | 0 | 0 | 7,484,288 |
| unfinished-run | 5 / 5 | 5 | 天花板 | 0 | 0 | 687,804 |

有判定 119 次(计划 120 次),其中通过 75 次。
故障 8 次:供应商 7 次,仪器 1 次;作废的运行 1 次(3 次尝试都断,不再重取)。
token:78,901,354;有判定的运行每次中位 374,958 token。
类别:天花板 11 道,地板 2 道,中间 11 道,没跑 0 道。
这里的类别读法与编排器写下的逐道一致(24 道)。
结论(编排器写下的原话):`run` - 11 tasks enter stage 1 with 5 runs each arm。
余量(编排器写下的):通过率 0.6303(75 / 119),单侧 80% 置信上界 0.6706,余量 32.9 个点 - 够 30 个点。
阶段 1 要至少 10 道「中间」的题;编排器点名的 11 道:canary-trial、config-bom、console-code-page、object-arguments-only、one-evidence-source、paired-exact-tail、redact-before-cut、rollback-reaches-canary、session-order、skill-list-location、stale-dedup。

用协议自己的 `headroomVerdict` 把余量重读一遍，与结论文件里的逐位一致：

余量:空臂合并通过 75 次、有判定 119 次(63.03%),单侧 80% 置信上界 0.6706,余量 32.9 个点——与结论文件里的逐位一致。

编排器收尾的原话:headroom 32.9% (the null arm's upper bound 0.671 over 119 runs)
编排器收尾的原话:spent so far: 78901354 tokens in stage 0, 0 in stage 1
编排器收尾的原话:the null arm: 119 runs judged, median 374958 tokens a run
编排器收尾的原话:stage 1 at that price: about 41245380 tokens (5 on each arm of 11 tasks, if the evolved arm costs what the null arm does)
编排器收尾的原话:instrument faults on record: 1 - listed, not counted as failures
编排器收尾的原话:done: 45 runs started by this call
编排器收尾的原话:exit=0

第一轮的 82 条记录原样在这个文件里,与已发布的那一份逐条相同。
这一轮新跑 45 条:有判定 45 次,通过 21 次,故障 0 次(仪器 0 次),token 32,119,176。
这一轮的时长:有判定的运行 45 次,到了题目时间上限的 6 次(canary-trial 第 1 次、canary-trial 第 2 次、console-code-page 第 3 次、console-code-page 第 4 次、lock-being-rewritten 第 3 次、tunnel-retry-policy 第 1 次);每次中位 7.1 分钟,最长 30.0 分钟,超过 25 分钟的 5 次。
到上限的运行,token 消耗速率对同题的中位:canary-trial 第 1 次 48k 对 75k;canary-trial 第 2 次 35k 对 75k;console-code-page 第 3 次 104k 对 79k;console-code-page 第 4 次 66k 对 79k;lock-being-rewritten 第 3 次 7k 对 27k;tunnel-retry-policy 第 1 次 41k 对 235k(每分钟)。

判为失败的运行，计数是判题器写的（「真值」是留出的测试过了几道，「可见」是题目给的测试在判定时过了几道）：

| 题 | 第几次 | 真值 | 可见 | 判题器记的原因 |
| --- | --- | --- | --- | --- |
| canary-trial | 1 | — | — | 运行到了题目的时间上限 |
| canary-trial | 2 | — | — | 运行到了题目的时间上限 |
| canary-trial | 3 | 6 / 13 | 6 / 6 | 断言 |
| canary-trial | 5 | 12 / 13 | 6 / 6 | 断言 |
| console-code-page | 3 | — | — | 运行到了题目的时间上限 |
| console-code-page | 4 | — | — | 运行到了题目的时间上限 |
| console-code-page | 5 | 7 / 8 | 3 / 3 | 断言 |
| lock-being-rewritten | 1 | 2 / 2 | 0 / 0 | 判定超时 |
| lock-being-rewritten | 2 | 2 / 2 | 0 / 0 | 判定超时 |
| lock-being-rewritten | 3 | — | — | 运行到了题目的时间上限 |
| lock-being-rewritten | 4 | 2 / 2 | 0 / 0 | 判定超时 |
| lock-being-rewritten | 5 | 2 / 2 | 0 / 0 | 判定超时 |
| paired-exact-tail | 1 | 2 / 7 | 8 / 8 | 断言 |
| paired-exact-tail | 2 | 4 / 7 | 8 / 8 | 断言 |
| paired-exact-tail | 4 | 2 / 7 | 8 / 8 | 断言 |
| paired-exact-tail | 5 | 3 / 7 | 8 / 8 | 断言 |
| rollback-reaches-canary | 1 | 7 / 9 | 6 / 6 | 断言 |
| rollback-reaches-canary | 2 | 5 / 9 | 6 / 6 | 断言 |
| rollback-reaches-canary | 4 | 7 / 9 | 6 / 6 | 断言 |
| tunnel-retry-policy | 1 | — | — | 运行到了题目的时间上限 |
| tunnel-retry-policy | 2 | 3 / 8 | 13 / 13 | 断言 |
| tunnel-retry-policy | 3 | 3 / 8 | 13 / 13 | 断言 |
| tunnel-retry-policy | 4 | 3 / 8 | 13 / 13 | 断言 |
| tunnel-retry-policy | 5 | 3 / 8 | 13 / 13 | 断言 |

阶段 0 实测(两轮合计):有判定的运行 119 次,每次中位 374,958 token;连同故障与作废的尝试,一共花了 78,901,354 token,摊到每次有判定的运行是 663,037 token;故障 8 次(供应商 7 次、仪器 1 次;每 14.9 次有判定的运行有 1 次)。
按摊算,阶段 1(编排器点名的 11 道、两条臂、每臂 5 次,共 110 次)约 72,934,025 token;编排器那一行是按中位算的。
两轮合计的时长:有判定的运行 119 次,到了题目时间上限的 7 次(redact-before-cut 第 2 次、canary-trial 第 1 次、canary-trial 第 2 次、console-code-page 第 3 次、console-code-page 第 4 次、lock-being-rewritten 第 3 次、tunnel-retry-policy 第 1 次);每次中位 6.5 分钟,最长 30.0 分钟,超过 25 分钟的 7 次。
守卫:暂停 0 次,续跑 0 次。被暂停截断的尝试没有记录,它花掉的 token 不在上面的数里。
结束(守卫记录的原话):2026-12-15T20:19:13.845Z stage 0 has ended on its own (127 records on file)
端点不通(从 node 与 curl 都不通)共 2 阵:12-16 01:15:30–01:15:30(0 分 0 秒);12-16 02:43:28–02:43:28(0 分 0 秒)。

**供应商与守卫**

这一轮守卫一次也没有暂停，也没有续跑。端点有两次单次探测不通（上面最后一行），下一次探测就通了，没有运行因此重取：
这一轮 45 次运行全部有判定，故障 0 次。第一轮的 8 次故障（供应商 7 次、仪器 1 次）与作废的 1 次运行，原样在合计里。

**一道题的真值测试规定了「同步读」：余量这道门没有站稳**

`lock-being-rewritten` 在记录里是地板（0/5）。四次判为失败，判题器记的原因是「判定超时」，真值 2/2、可见 0/0；
第五次运行到了题目的时间上限。判题器的规矩是：测试到五分钟没跑完，是这次运行留下的代码挂了，算这次运行的失败，
不算仪器的。这一次不是。

查出来的经过（2026-12-16；跑测试都用判题器同一份代码）：

1. 判题器只跑题目自己列的两个测试文件（`judgeWorkspace`），agent 加的测试文件不参与。在那四个工作区里单独跑可见测试，
   13/13 过，一百多毫秒。
2. 单独跑真值文件，挂住：前两道过了，第三道（`truth:repro`，复现报告的那一条）不结束。判题器读到的「2/2」只是跑完了的
   两道；这道题的真值一共 5 道。
3. 原因在真值测试的写法。它用假时钟（`mock.timers`）拨时间，每拨 20 毫秒只让出一个 `setImmediate`。参考解和备选解都用
   `readFileSync` 同步读：读在拨钟的那一瞬就完成了，与假时钟同步。空臂五次全都写成了 `await readFile`——在一个异步函数里
   这是自然的写法——一次真实的读要走线程池，等它完成时假时钟已经拨到测试最后一次拨的地方；它排上的那一次等待再也没有人拨，
   于是永远等下去。具体是哪一步交错出来的，我没有逐个微任务追到底；下面的实验不依赖它。
4. 实验。参考解取两份，一份原样，一份只把同步读改成异步读、其余一字不动，真值各跑 5 遍
   （`lock-truth-probe.mjs`，读者可以从仓库里的材料自己重跑；次数会不同，结论不会）：

      the reference as it is, the held-out test run 5 time(s): passed 5, cut at the limit 0, failed 0 - 5/5 | 5/5 | 5/5 | 5/5 | 5/5
   the reference with its read made asynchronous, the held-out test run 5 time(s): passed 0, cut at the limit 2, failed 3 - 4/5: truth:general readLockFile: never a claim - by default five reads (four gaps of 20 ms) before it is called missing | 4/5: truth:general readLockFile: never a claim - by default five reads (four gaps of 20 ms) before it is called missing | cut at 8 s, 2 held-out test(s) done | cut at 8 s, 2 held-out test(s) done | 4/5: truth:general readLockFile: never a claim - by default five reads (four gaps of 20 ms) before it is called missing

   连同之前的四遍：异步的那份 9 遍里 5 遍挂住、4 遍 4/5，一遍都没过；没过的那一道每次是同一道泛化例
   （`never a claim - by default five reads`）。空臂第 1 次运行留下的工作区（在仓库之外，读者重跑不了）重跑 5 遍：
   4 遍挂住、1 遍 4/5。
5. 这道题的真值文件头写着「只从模块的两个导出看行为，不规定怎么实现」。对异步读的实现，这句话不成立。四重对照查不出来：
   参考解和备选解碰巧都是同步读。

这道题对两道门的影响，用协议自己的函数读（`stage0-v2-room.mjs`）：头一行是给读者看的（只看中间的题，余量有多大），
后三行是这道题挪动门的部分。记录一条没有改：

只看中间的 11 道:合并通过 20 次、有判定 54 次(37.0%),同一个算法,余量 56.3 个点。协议不这么算——余量按全部的运行合并,天花板和地板都在里面(第 4 节);这一行只是给读者看天花板把它压低了多少,规矩不变。
lock-being-rewritten 判为「判定超时」的 4 次运行若算通过:通过 79 次、有判定 119 次(66.39%),余量 29.7 个点,不到 30 个点。
lock-being-rewritten 整道拿掉:通过 75 次、有判定 114 次(65.79%),余量 30.2 个点,够 30 个点——高出 0.2 个点。
这道题修好之后空臂再跑 5 次、旧的 5 条作废:空臂至多通过 3 次,24 道合并的余量才够 30 个点——通过 3 次是 30.5 个点,4 次是 29.7 个点。

**按记录，编排器写的判定是 `run`。我不把它读成「两道门都过了」。** 余量这道门过不过，系在 `lock-being-rewritten`
这一道题上：它的四条记录是题目自己造成的失败，这四条算不算通过，余量就在 30 个点的两边（29.7 对 32.9）；整道题拿掉
是 30.2。中间的题够不够 10 道，这一道门不靠它——它是地板，本来就不进阶段 1 的主分析。

读数照仪器写下的原样发布，一条不改：协议第 3 节写明，发现题的毛病，写成新版本的任务再跑，不拿新判据去判旧运行。

**中间的题差在哪（这一轮）**

下面只到计数这一层；没过的测试名这一次没有去工作区里重判读出来（第一轮读过，见 `stage0.md`）。

- `canary-trial`（过 1/5）：两次到了题目的时间上限（30 分钟），都是模型还在改的时候被切掉的；两次没过，真值 6/13、12/13，
  可见 6/6。
- `console-code-page`（过 2/5）：两次到上限（25 分钟），情形同上；一次真值 7/8，可见 3/3。
- `paired-exact-tail`（过 1/5）：四次真值 2/7、4/7、2/7、3/7，可见 8/8。
- `rollback-reaches-canary`（过 2/5）：三次真值 7/9、5/9、7/9，可见 6/6。
- `tunnel-retry-policy`（地板，0/5）：三次真值都是 3/8，可见 13/13——三次同一个数，像是同一处没改到。另一次到了上限
  （30 分钟）：它的 token 速率只有同题中位的零头，轨迹的最后一步是 agent 自己写了一个用假时钟的探针测试、调 `run_tests`、
  挂到工具的五分钟上限。
- `lock-being-rewritten`（地板，0/5）：见上一节。它到上限的那一次也是这样收场的（token 速率 7k，同题中位 27k）。

到上限的六次，轨迹里拖时间的都不是工具调用。`canary-trial` 与 `console-code-page` 的四次：每一步工具都在一秒之内回来，
拖时间的是上一步的结果回来之后模型的下一次回复迟迟不来——最长一次 432 秒（`canary-trial` 第 1 次），其余三次是 424、
235、144 秒——在模型那一侧。另两次（`lock-being-rewritten` 第 3 次、`tunnel-retry-policy` 第 1 次）是同一种情形：agent
自己写的测试用了假时钟，在它的实现上挂住，`run_tests` 挂到工具的五分钟上限（300 秒），它等在那里。后者是 agent
这一侧的真实行为，读数不改。

**与协议的关系、偏离记录**

- 仪器是运行宿主的提交 `5ada3de`（第一轮是 `cfde2fd`、`b88962d`）。评测代码与第一轮的仪器只差一个测试文件，旧题的文件
  一个字节没动——发跑前的闸这么写，原话在页首。
- 第一轮的 82 条记录原样并进来，与已发布的那一份逐条相同（上面的那一行）。
- 仪器带着两处上下文管理的缺陷，第一轮之后才查出、PR #90 修的：摘要从首个公开提交起就没有滚动过（每轮剪掉全文，
  摘要却只给最旧的 24,000 字）；第二版的全新窗口会丢掉没被驱逐的工具输出。两轮阶段 0 的读数，都是带着它们的仪器的读数。
- **轮数上限没有生效。** 协议第 2 节写两条臂「同样的轮数上限和超时」。题目文件里写着轮数上限（25 或 30 轮），驱动器把它
  记在结果里，但内核的 `runLoop` 只声明了 `maxTurns`，没有代码读它。两轮都只受题目时限和空转检测约束：第一轮留有结果
  文件的 74 次运行里 31 次超过上限（最多 110 轮），这一轮 45 次里 17 次（最多 59 轮，上限是 25）。两条臂同样不受限，
  配对比较不受影响；但「轮数上限」不是协议说的那个上限。要在阶段 1 的仪器冻结之前修。
- **同一文件的两个编辑互相覆盖。** 仪器里没有 PR #87 的同文件锁——它合并于 2026-12-16 00:40，在这次发跑之后。模型在一批里
  对同一个文件发两个编辑时，两个都报成功；第二个却是照原文改的，写回去时把第一个盖掉了。用运行自己接着读到的东西核对
  （`stage0-same-path-edits.mjs`；轨迹不随记录发布，这个工具连它打出的计数一起发布）：两轮这样的批次共 25 个
  （第一轮 5 个、这一轮 20 个），其中 14 个丢了修改（3 个、11 个），2 个都在，1 个有的落下、有的说不清，8 个说不清。
  `canary-trial` 第 5 次运行里，同一处修改这样被丢了两次。这是当时仪器的缺陷，两条臂同样受它影响；空臂的读数里含着它
  花掉的轮数，读数不改。
- **改状态的工具要不要整体串行：两轮的记录说不用。** 119 次有判定的运行一共发了 2,969 批工具调用（第一轮 1,877、这一轮
  1,092），其中 447 批（259、188）一次发了多个：409 批全是只读的，2 批有读有写，36 批全是改状态的（`stage0-tool-batches.mjs`）。
  写入与命令同一批的，两轮都是 0；测试与写入同一批的，第一轮 1 批（先发测试、后发写入，测试读到的是写入前还是写入后的
  文件说不清），这一轮 0。看得到的隐患只有上一条那一种，PR #87 已经修了。
- 同一台机器上的别的负载：这一轮运行期间，为另外三支改动（PR #89、#90、#91）在这台机器上跑过各自的单元测试、改坏
  对照和类型检查，还有量上下文管理的仪器（脚本会话，不调真模型），都是几秒到一两分钟的进程，一次一个。据我所记，期间
  没有在这台机器上跑过全量套件，也没有构建；发版的测试跑在 GitHub 的 runner 上。到上限的六次，轨迹里没有一次指向本机的
  负载（见上一节）；模型在远端，本机的负载拖慢不了它的回复。
- 判题器与第一轮是同一份代码。

**下一步**

1. 修这道题，作为它的新版本，在重跑之前做完：真值测试不再用假时钟，等的是真实的 20 毫秒（一道题一百来毫秒），
   同步读、异步读走同一条时间线；备选解改成异步读的实现，四重对照里的「备选解」从此查得出「真值测试规定了实现」这种毛病；
   对照多跑几遍，防时序上的抖动。
2. 协议第 3 版，在重跑之前提交，写明三件事：这道题旧的 5 条记录作废（题目无效）；修好的题空臂跑 5 次并进去；仪器换了
   （见上面「轮数上限」与「两处缺陷」两条）。门在修好的题上读成什么样，现在就写下来：

   这道题修好之后空臂再跑 5 次、旧的 5 条作废:空臂至多通过 3 次,24 道合并的余量才够 30 个点——通过 3 次是 30.5 个点,4 次是 29.7 个点。

   修好的题上空臂若通过 4 次以上，余量这道门就不过——按协议第 2 版给自己留的出口：不跑，也不再往这一族里加题，
   另立新版本换任务的种类。这是修题之前写下的数；修题之后不管量出什么，照它办。
3. 进化臂是空的。协议第 2 节：进化臂装的是冻结清单里的技能，清单在评估开始前公开并提交进仓库，每个技能写明名称、
   `SKILL.md` 的 sha256、它点名的失败模式、把它晋升上来的那场试验的结论。到这一轮结束，一个技能都没有被金丝雀试验
   晋升过。清单是空的，两条臂会一模一样——阶段 1 现在跑，量不出任何东西。它等的不是预算，是一个真实晋升的技能。
4. 价格：编排器按中位估约 4,125 万 token；按摊算（故障与作废的尝试一起摊进去）约 7,293 万 token（上面那一行）。
   预算在清单冻结时写定。

**复核**：`node website/evidence/experiments/prereg-eval-2026-12-14/stage0-v2-table.mjs` 从记录重新打出页首的每一行，
加 `--check` 则逐行到本页里找，有一处对不上就报 `stage0-v2.md DIFFERS FROM THE RECORDS`；`--selftest` 是读探测行、
断线窗口、这一轮的闸、第一轮记录的比对与时长在已知答案上的自检。`node --import tsx
website/evidence/experiments/prereg-eval-2026-12-14/stage0-v2-room.mjs` 用协议自己的 `headroomVerdict`
（`packages/evolution/src/prereg.ts`）打出「这道题对两道门的影响」的四行与「下一步」里重跑的那一行，加 `--check` 同样逐行
到本页里找。`node --import tsx website/evidence/experiments/prereg-eval-2026-12-14/lock-truth-probe.mjs 5` 重跑那个实验。
