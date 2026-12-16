# 预注册评估：lock-being-rewritten 的重跑（2026-12-16）

**问题**：协议第 3 版（`docs/research/prereg-eval-protocol-v3-2026-12-16.md`）把这道题旧的 5 条记录作废——它的留出真值
规定了同步读，空臂的异步实现挂在上面（`stage0-v2.md`）——并把题修好（PR #93）重跑：空臂 5 次，并回 24 道的合并。
门怎么读，在重跑之前写下：空臂至多通过 3 次，余量才够 30 个点；4 次以上，照协议第 2 版写下的出口办。

**方法**：`hmh bench --agentic=tasks/agentic --stage0`，种子 20261214，模型同前两轮（DeepSeek-V4.1-Flash）。仪器是阶段 0 的
那一个加上修复的提交（`aa87538` = 5ada3de 加 PR #93，别的没有）。输出目录是新的；发跑之前把留下的 122 条记录（两轮的
127 条减去这道题的 5 条）原样写进去，编排器把它们读作已有判定而跳过，只跑这道题。2026-12-16 08:03:12 过闸，08:03:32
启动，08:54:32 结束（51 分钟）。守卫与连通记录是第二轮那一套的副本，只改了目录名（`derive-lockrerun-rig.mjs`，锚点对不上
就一个字不写）。预算 4,000,000 token（协议第 3 版第 1 节），实花不到它的四分之一。

**结果**。`lock-rerun-runs-2026-12-16.json` 是编排器与仪器写下的东西，原样：发跑前的闸、计划文件、结论文件
（`stage0.json`，按 24 道合并）、全部 127 条运行记录、守卫的记录。下面每一条由 `lock-rerun-table.mjs` 从它和连通记录、
启动日志生成，没有一个是手写的。

仪器:运行宿主的提交 `aa875387e53b0118ce7446e56e1fe1833e567d88`(INSTRUMENT.txt);题集指纹 `78f3e831839d9ac4`;种子 20261214;模型 DeepSeek-V4.1-Flash。
发跑前的闸(INSTRUMENT.txt 的原话;LAUNCH-RERUN-READY):OK   packages/ against 5ada3de: 1 path(s) differ, 1 of them test files or version numbers;OK   tasks/agentic against 5ada3de: 2 path(s) differ - exactly the held-out tests and the alternate of lock-being-rewritten, so the other 23 tasks are as they were;OK   fingerprint(tasks/agentic) = 78f3e831839d9ac4 over 24 task directories (want 78f3e831839d9ac4 over 24);OK   the records that stay: 122 lines, 78,192,156 tokens on them (want 122, 78,192,156); sha256 665b51908bb8c002;OK   the records in G:\hmh-eval\lock-rerun\out: written in from the second round and read back, the 122 that stay, byte for byte (37127 bytes); none of lock-being-rewritten;OK   the config G:\hmh-eval\calibration\config-ds.json: it names the model DeepSeek-V4.1-Flash (want DeepSeek-V4.1-Flash; nothing else of it is read out);输出目录上方的 `node_modules` 0 个。

| 第几次 | 判定 | 真值 | 可见 | 记下的原因 | token | 分钟 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 没过 | — | — | 运行到了题目的时间上限 | 246,663 | 20.0 |
| 2 | 通过 | 5 / 5 | 13 / 13 | — | 266,788 | 1.6 |
| 3 | 通过 | 5 / 5 | 13 / 13 | — | 184,203 | 6.7 |
| 4 | 通过 | 5 / 5 | 13 / 13 | — | 69,604 | 1.1 |
| 5 | 没过 | — | — | 运行到了题目的时间上限 | 142,391 | 20.0 |

这道题新跑 5 次:通过 3 次,没过 2 次;故障 0 次;token 909,649;到了题目时间上限的 2 次。
作废的运行 0 次(3 次尝试都断,不再重取)。
留下的 23 道题的记录(两轮,发跑之前原样写进来):有判定 114 次,通过 75 次,故障 8 次,token 78,192,156。
24 道合并:有判定 119 次,通过 78 次。
这道题的类别,按新跑的记录:中间;编排器写下的 24 道里:11 道天花板、1 道地板、12 道中间。
结论(编排器写下的原话):`run` - 12 tasks enter stage 1 with 4 runs each arm。
编排器写下的余量:通过率 0.6555(78 / 119),单侧 80% 置信上界 0.6950,余量 30.5 个点 - 够 30 个点。
阶段 1 要至少 10 道「中间」的题;编排器点名的 12 道:canary-trial、config-bom、console-code-page、lock-being-rewritten、object-arguments-only、one-evidence-source、paired-exact-tail、redact-before-cut、rollback-reaches-canary、session-order、skill-list-location、stale-dedup。

编排器收尾的原话:headroom 30.5% (the null arm's upper bound 0.695 over 119 runs)
编排器收尾的原话:spent so far: 79101805 tokens in stage 0, 0 in stage 1
编排器收尾的原话:the null arm: 119 runs judged, median 374958 tokens a run
编排器收尾的原话:stage 1 at that price: about 35995968 tokens (4 on each arm of 12 tasks, if the evolved arm costs what the null arm does)
编排器收尾的原话:instrument faults on record: 1 - listed, not counted as failures
编排器收尾的原话:done: 5 runs started by this call
编排器收尾的原话:exit=0
编排器按功效计算写下的 r:每道题每臂 4 次(协议第 5 节:r 在阶段 1 开始之前公开并提交)。

守卫:暂停 0 次,续跑 0 次。被暂停截断的尝试没有记录,它花掉的 token 不在上面的数里。
结束(守卫记录的原话):2026-12-16T00:54:32.772Z stage 0 has ended on its own (127 records on file)
端点不通:一次也没有记到。

这道题挪动了多少，用协议自己的函数读（`lock-rerun-room.mjs`）：

门在重跑之前写下的读法(协议第 3 版第 1 节):空臂在这道题上至多通过 3 次,24 道合并的余量才够 30 个点 - 通过 3 次是 30.5 个点,4 次是 29.7 个点。
这次空臂通过 3 次(5 次有判定):24 道合并,通过 78 次、有判定 119 次(65.55%),单侧 80% 置信上界 0.6950,余量 30.5 个点 - 够 30 个点,与结论文件里的逐位一致。
按写下的读法:p 是 3,不超过 3 - 余量这道门过。

**读出来什么。**按第 3 版写下的读法，两道门都过了：余量 30.5 个点，中间的题 12 道（这道题从地板变成中间），编排器按功效
算出 r = 4。**我不把余量这道门读成站稳了**，理由在下面。

**这道题的题面还在把 agent 往坑里引。**五次运行里，第 1、3、5 次 agent 自己写的测试用了假时钟，而它的实现是异步读：
测试挂在它自己的实现上（轨迹里 `run_tests` 用满了工具的五分钟上限，300 秒）。第 1 次和第 5 次因此到了题目的时间上限
（20 分钟），按协议记未过；第 3 次挂过一回之后收了尾，通过。通过的三次，留出真值都是 5/5、可见 13/13。
来路在题面：它要求等待一律用全局 `setTimeout`，并且说间隔「要能被 `mock.timers` 拨钟验证」。照这句话给自己写测试，
配上异步读，就会挂——与这道题旧真值测试的毛病是同一种情形，只是这次挂在 agent 自己写的测试上。
题面对同步读、异步读仍不中立：真值测试修好了，题面没有。题面若也修成中性的，空臂多半会通过 4 到 5 次，余量就不到
30 个点（通过 4 次是 29.7 个点）。这是我的判断，不是量出来的：没有跑过。

所以这道门高出线 0.5 个点，靠的是两次到时限的运行，而它们是题面引出来的。记录一条不改：第 3 版的读法在重跑之前写下，
量出什么照它办。

**与协议的关系、偏离记录**

- 仪器：阶段 0 的那一个加修复的提交。四条预检的原话在页首：`packages/` 只差一个测试文件；题集只差这道题的真值和
  备选解；其余 23 道题逐字节未动；指纹 `78f3e831839d9ac4`。预检先在仪器上不带货读了一遍（全 OK），再在最新主干的检出上
  读了一遍（拒绝：`packages/` 有 19 个非测试文件不同）——它既会放行，也会拒绝。
- 留下的 122 条记录：发跑之前写进新目录，逐字节读回（37,127 字节）。这道题旧的 5 条不在新目录里。
- 轮数上限：照第 3 版第 3 节，重跑用的是阶段 0 的仪器，不加上限，与并进去的 114 次运行是同一台仪器。这次 5 次运行的轮数
  是 20、18、15、8、14，都在题目的上限（25）之内。
- 同一台机器上的别的负载：重跑期间这台机器上只做了读和写（写脚本、读代码），没有跑测试，也没有构建。等模型最长的一次
  是 42 秒，其余都在 38 秒以内；拖时间的只有那三次 `run_tests` 的 300 秒，是测试自己挂住，不是机器慢。
- 端点一次也没有不通；守卫一次也没有暂停；故障 0 次。

**接下来做什么**

1. 阶段 1 现在仍不发跑，原因只有一个：进化臂是空的（协议第 3 版第 5 节）。一个技能都没有被真实地晋升过，两条臂会
   一模一样。清单有了，再谈阶段 1。
2. 这道题的题面：在清单冻结之前修成中性的（去掉「要能被 `mock.timers` 拨钟验证」那句，或者补一句「异步读的测试要给
   真实的读留时间」），作为这道题的下一个版本；修了就再跑 5 次空臂。数现在写下：题面修中性之后，空臂至多通过 3 次，
   余量这道门才过——和这次一样。多半过不了；过不了就按出口办。
3. 余量这道门在这一族里两次读数都贴着 30 个点：32.9 靠一道有缺陷的题，30.5 靠题面引出来的两次超时。换任务的种类
   （协议第 2 版的出口）迟早要做。先做进化臂：清单空着的时候，门过不过都没有东西可量。

**复核**：`node website/evidence/experiments/prereg-eval-2026-12-14/lock-rerun-table.mjs` 从记录重新打出上面的每一行，加
`--check` 则逐行到本页里找，有一处对不上就报 `lock-rerun.md DIFFERS FROM THE RECORDS`；`--selftest` 是读探测行、断线窗口、
这一轮的闸与记录拆分在已知答案上的自检。`node --import tsx
website/evidence/experiments/prereg-eval-2026-12-14/lock-rerun-room.mjs` 用协议自己的 `headroomVerdict` 打出「这道题挪动了
多少」的三行，加 `--check` 同样逐行到本页里找。
