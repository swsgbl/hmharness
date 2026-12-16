# 预注册评估：lock-being-rewritten 题面修中性之后的重跑（2026-12-16）

**问题**：协议第 4 版（`docs/research/prereg-eval-protocol-v4-2026-12-16.md`）把这道题的题面修成中性的（PR #98：去掉
「间隔要能被 `mock.timers` 拨钟验证」那一句，补上「同步、异步随你」）。第 3 版的重跑里余量这道门只高出半个点，靠的是两次
被题面引出来的超时（`lock-rerun.md`）。题面改了，题集指纹变了，这道题在旧题面上的 5 条记录作废：空臂重跑 5 次，并回 24 道
的合并。门怎么读，在重跑之前写下：空臂至多通过 3 次，余量才够 30 个点；4 次或 5 次，照协议第 2 版第 1 节的出口办，一个字不改。

**方法**：`hmh bench --agentic=tasks/agentic --stage0`，种子 20261214，模型同前三轮（DeepSeek-V4.1-Flash）。仪器是第 3 版
重跑的那一个加上题面的提交（`183bd52` = 5ada3de 加 PR #93 与 PR #98，别的没有）。输出目录是新的；发跑之前把留下的 122 条
记录原样写进去（与第 3 版重跑的目录里那 122 条逐字节相同），编排器把它们读作已有判定而跳过，只跑这道题。
2026-12-16 11:49:27 过闸，11:49:47 启动，12:03:43 结束（13 分 55 秒）。装置是第 3 版那一套的副本，只改了目录名、标记名和
写版本的字样（`derive-locktext-rig.mjs`，8 个副本，锚点对不上就一个字不写）。预检 `launch-text-precheck.mjs` 在仪器上放行
（`LAUNCH-TEXT-READY`），在最新主干的检出上拒绝（`packages/` 有 40 个路径不同，其中 20 个不是测试文件）——它既会放行，
也会拒绝。预算 4,000,000 token（协议第 4 版第 1 节），实花 290,167。

**结果**。`lock-text-runs-2026-12-16.json` 是编排器与仪器写下的东西，原样：发跑前的闸、计划文件、结论文件
（`stage0.json`，按 24 道合并）、全部 127 条运行记录、守卫的记录。下面每一条由 `lock-text-table.mjs` 从它和连通记录、
启动日志生成，没有一个是手写的。

仪器:运行宿主的提交 `183bd52b8eff4e358375e5b3dcd7b53cab27d04f`(INSTRUMENT.txt);题集指纹 `ee84756262be32ff`;种子 20261214;模型 DeepSeek-V4.1-Flash。
发跑前的闸(INSTRUMENT.txt 的原话;LAUNCH-TEXT-READY):OK   packages/ against 5ada3de: 1 path(s) differ, 1 of them test files or version numbers;OK   tasks/agentic against 5ada3de: 3 path(s) differ - exactly the held-out tests, the alternate and the text of lock-being-rewritten, so the other 23 tasks are as they were;OK   fingerprint(tasks/agentic) = ee84756262be32ff over 24 task directories (want ee84756262be32ff over 24);OK   the records that stay: 122 lines, 78,192,156 tokens on them (want 122, 78,192,156); sha256 665b51908bb8c002;OK   the records in G:\hmh-eval\lock-text\out: written in from the second round and read back, the 122 that stay, byte for byte (37127 bytes); none of lock-being-rewritten;OK   the config G:\hmh-eval\calibration\config-ds.json: it names the model DeepSeek-V4.1-Flash (want DeepSeek-V4.1-Flash; nothing else of it is read out);输出目录上方的 `node_modules` 0 个。

| 第几次 | 判定 | 真值 | 可见 | 记下的原因 | token | 分钟 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 通过 | 5 / 5 | 13 / 13 | — | 56,783 | 2.1 |
| 2 | 通过 | 5 / 5 | 13 / 13 | — | 70,085 | 4.5 |
| 3 | 通过 | 5 / 5 | 13 / 13 | — | 49,977 | 2.0 |
| 4 | 通过 | 5 / 5 | 13 / 13 | — | 46,701 | 1.5 |
| 5 | 通过 | 5 / 5 | 13 / 13 | — | 66,621 | 2.2 |
这道题新跑 5 次:通过 5 次,没过 0 次;故障 0 次;token 290,167;到了题目时间上限的 0 次。
作废的运行 0 次(3 次尝试都断,不再重取)。
留下的 23 道题的记录(两轮,发跑之前原样写进来):有判定 114 次,通过 75 次,故障 8 次,token 78,192,156。
24 道合并:有判定 119 次,通过 80 次。
这道题的类别,按新跑的记录:天花板;编排器写下的 24 道里:12 道天花板、1 道地板、11 道中间。
结论(编排器写下的原话):`no-room` - 28.9 points of room above the null arm (its upper bound 0.711 over 119 runs): under 30.0, change the task family。
编排器写下的余量:通过率 0.6723(80 / 119),单侧 80% 置信上界 0.7113,余量 28.9 个点 - 不够 30 个点。
阶段 1 要至少 10 道「中间」的题;编排器点名的 11 道:canary-trial、config-bom、console-code-page、object-arguments-only、one-evidence-source、paired-exact-tail、redact-before-cut、rollback-reaches-canary、session-order、skill-list-location、stale-dedup。
编排器收尾的原话:headroom 28.9% (the null arm's upper bound 0.711 over 119 runs)
编排器收尾的原话:spent so far: 78482323 tokens in stage 0, 0 in stage 1
编排器收尾的原话:the null arm: 119 runs judged, median 374958 tokens a run
编排器收尾的原话:instrument faults on record: 1 - listed, not counted as failures
编排器收尾的原话:done: 5 runs started by this call
编排器收尾的原话:exit=0
守卫:暂停 0 次,续跑 0 次。被暂停截断的尝试没有记录,它花掉的 token 不在上面的数里。
结束(守卫记录的原话):2026-12-16T04:03:43.095Z stage 0 has ended on its own (127 records on file)
端点不通:一次也没有记到。

两次重跑留下的字节,同一台仪器读(`lock-text-census.mjs`;原始读数在 `lock-text-census-2026-12-16.json`):
旧题面下的重跑(第 3 版):5 次里锁文件同步读 0 次、回调式 0 次、异步读(Promise)5 次;5 个锁文件里提到假时钟的 5 个;自己写的测试文件 7 个,拨假时钟的 2 个,提到而没有拨的 1 个;轮数 20、18、15、8、14(题目写的上限 25);通过 3 次,到了题目时间上限的 2 次;token 909,649。
中性题面下的重跑(第 4 版,这次):5 次里锁文件同步读 4 次、回调式 1 次、异步读(Promise)0 次;5 个锁文件里提到假时钟的 0 个;自己写的测试文件 5 个,拨假时钟的 0 个;轮数 7、8、6、6、8(题目写的上限 25);通过 5 次,到了题目时间上限的 0 次;token 290,167。

这道题挪动了多少，用协议自己的函数读（`lock-text-room.mjs`）：

门在重跑之前写下的读法(协议第 4 版第 1 节):空臂在这道题上至多通过 3 次,24 道合并的余量才够 30 个点 - 通过 3 次是 30.5 个点,4 次是 29.7 个点。
这次空臂通过 5 次(5 次有判定):24 道合并,通过 80 次、有判定 119 次(67.23%),单侧 80% 置信上界 0.7113,余量 28.9 个点 - 不到 30 个点,与结论文件里的逐位一致。
按写下的读法:p 是 5,超过了 3 - 余量这道门不过。

**读出来什么。**按第 4 版写下的读法，余量这道门不过：空臂 5 次全过，这道题从「中间」变成「天花板」，24 道合并的
通过率 0.6723、单侧 80% 置信上界 0.7113，余量 28.9 个点。编排器自己写下的判定是 `no-room`——换任务族。
照协议第 2 版第 1 节写下的出口办：不跑阶段 1，并且不再往这一族里加题；之后还要评估，另立下一版，换的是任务的种类，不是选法。
中间的题 11 道，够 10 道，这不改变结论：余量这道门先判，不过就不跑。记录一条不改。

**题面那一句引出了什么，现在量出来了。**同一台仪器读两次重跑留下的字节（上面三行）：旧题面下，5 次的锁文件全是异步读，
5 个锁文件里都提到假时钟，自己写的 7 个测试文件里 2 个拨了假时钟、1 个只在文字里提到，
2 次拖到题目的时间上限；题面中性之后，5 次里 4 次是同步读，提到假时钟的锁文件 0 个、
测试文件 0 个，拨了假时钟的测试文件 0 个，测试运行一共 8 次,最长的一次不到 1 秒，
5 次全过，token 是上一次的 32%。（上一轮手读时把这记成了三次；仪器读出来是两次真的拨了，一次只在文字里提到。）
第 3 版重跑里那半个点的余量是题面造出来的：
题面说间隔要能被假时钟验证，agent 就照着写——测试拨假时钟，实现却异步读，挂在自己写的测试上。题面中立了，
这道题对空臂就没有难度。

**这一族任务上的读数，放在一起看。**24 道题都是本仓库里一处真实的修复，带看得见的测试。题目的毛病修掉之后，
空臂在 24 道合并上通过 80 次、有判定 119 次（0.6723），天花板 12 道、地板 1 道、
中间 11 道。这一族留给 harness 的余量是 28.9 个点，不到 30。

**与协议的关系、偏离记录**

- 仪器：第 3 版重跑的那一个加题面的提交。四条预检的原话在页首：`packages/` 只差一个测试文件；题集只差这道题的真值、
  备选解和题面；其余 23 道题逐字节未动；指纹 `ee84756262be32ff`。预检先在仪器上放行，再在最新主干的检出上拒绝。
- 留下的 122 条记录：发跑之前写进新目录，逐字节读回（37,127 字节）。这道题的另外 5 条——旧题面上第 3 版重跑的那 5 条——
  不在新目录里，它们作废（协议第 4 版第 2 节）。
- 轮数上限：照第 4 版第 3 节，重跑用的是阶段 0 的仪器，不加上限，与并进去的 114 次运行是同一台仪器。这次 5 次运行的轮数
  是 7、8、6、6、8，都在题目的上限（25）之内。
- 同一台机器上的别的负载：重跑期间这台机器上只做了读和写（查文档、写脚本），没有跑测试，也没有构建。
- 端点与守卫：供应商的端点 83 / 83 次探测答了;有 2 次对照站点从 node 那一侧超时,curl 照样答,与评测无关;端点不通(从 node 与 curl 都不通)一次也没有记到。守卫:暂停 0 次;故障 0 次。

**接下来做什么**

1. 阶段 1 不跑；不再往这一族里加题。两条理由各自都够：余量这道门不过（28.9 个点，不到 30）；进化臂仍是空的
   （`evolved-arm.md`）。
2. 另立下一版，换的是任务的种类。判断（不是读数）：这一族是「一个包里的一处小修复、带看得见的测试」，对这个模型加上
   这个 harness 来说太容易——题目的毛病修掉之后，这道题空臂 5 次全过。要量 harness 的净贡献，题要落在空臂失败多的地方：
   跨包的改动、动手之前要读很多东西的任务、长到一次会话装不下、必须交接的任务。最后一种正好量这一版新做的上下文管理
   第 2 版和目标模式。先只跑阶段 0 的空臂看余量，读法照旧写在发车之前。
3. 三次修题各留下一条规矩，已写进 `tasks/README.md`：拨钟的真值测试要让真实时间过去；题面只在留出测试需要的限度内点名机制，
   从不说怎么验证；工作区的对照在哪个检出之外都要成立。

**复核**：`node website/evidence/experiments/prereg-eval-2026-12-14/lock-text-table.mjs` 从记录重新打出上面的每一行，加
`--check` 则逐行到本页里找，有一处对不上就报 `lock-text.md DIFFERS FROM THE RECORDS`；`--selftest` 是读探测行、断线窗口、
这一轮的闸与记录拆分在已知答案上的自检（7 项）。`node --import tsx
website/evidence/experiments/prereg-eval-2026-12-14/lock-text-room.mjs` 用协议自己的 `headroomVerdict` 打出「这道题挪动了
多少」的三行，加 `--check` 同样逐行到本页里找。`lock-text-written.mjs` 从普查（`lock-text-census.mjs` 读两次重跑的运行目录
写下的 `lock-text-census-2026-12-16.json`）打出那三行，`--check` 与 `--selftest`（4 项）同理；普查脚本自己有 `--selftest`
（8 项：锁文件怎么读，在编出来的源码上认）。
