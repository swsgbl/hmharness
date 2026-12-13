## [0.23.62] - 2026-12-13

真实会话里最大的三类失败是框架自己造的,自进化门禁另有三处缺陷(承接 [0.23.61])。这一版把它们修在框架里。审计过程、打开核对过的来源和每条计数见 `docs/research/self-evolution-plan-rewrite-2026-12-13.md` 与 `website/evidence/experiments/selfevo-audit-2026-12-13/`,任何人可以重跑。

**命令输出按控制台代码页读**:中文 Windows 上 `dir`、`findstr`、PowerShell 和构建工具用 GBK 输出,一律按 UTF-8 读就成了替换字符(审计的 243 个会话里有 907 条这样的输出)。`run_command` 与环境适配器现在收字节,每一段连续的非 ASCII 字节作为一个整体来读:是合法 UTF-8 就原样保留,不是就按控制台代码页读(进程内探测一次;`HMH_CONSOLE_ENCODING` 可覆盖)。整段输出本来就是合法 UTF-8 时行为不变。

**在 cmd 里写 Unix 读文件命令,照做不拒**:审计里这类拒绝有 294 次,每次白费一轮。现在以 cat / head / tail / wc -l / grep 开头的那一段原地改写成等价命令(读一个文件,或读左边管道的输出),ls、which 同理,其余段原样保留;一段翻译不了就整条拒绝并给提示。对那 294 条逐条回放:175 条翻译执行;114 条本来就不是宿主机命令——被拒的词在双引号里,是设备或容器那条命令的参数——现在原样执行;5 条仍然拒绝并给提示。系统提示词改为如实说明哪些写法会翻译,并有测试保证说的和做的一致。

**审批超时如实说**:没人应答的审批原来以“用户拒绝”交给模型,模型接着再问(审计里 9 个会话、51 次、累计空等 213 分钟)。现在说“时限内无人批准”,工具不运行;同一任务里第二次提示起只等 30 秒,新任务重新等满。

**自进化门禁,两臂抽样对等**:基线原来每题跑一次,候选每题要两次都过,和基线一样的候选看起来更差——修复后的 90 次门禁运行里,什么都没改的候选能通过的概率只有 1.61%。现在基线和候选、训练集和留出集四条臂都是两次都过才算过,成本取两次里较大的那次。

**基线不可用就停**:基线丢了几道题(供应商中途报错),或比之前至少 5 轮的中位数低 25 个百分点以上时,本轮不提候选、不评判、不做代码进化。候选自己那一轮断掉记为“未评判”,不写进被否决存档。

**否决落到槽位上**:候选晋级后被放进金丝雀槽位,留出集没过时的回滚却只去 `skills/active/` 找,被否决的那一版留在金丝雀里(真实日志里发生过 1 次)。现在晋级一律撤回:这一版离开槽位、留作被否决的快照,有旧版本就把旧版本恢复到它原来的槽位(金丝雀回到金丝雀,不会变成全量生效)。

**环境适配器里带引号的命令**:Windows 上 `runShell` 把命令再转义了一层,引号全成了字面量——`node -e "console.log(1)"` 求值的是字符串本身,什么都不输出。鸿蒙适配器的 hdc 命令和终端环境都受影响。

**浏览器扩展的配对不再被过期的存储回答打断**:后台脚本启动时会向存储读不止一次配对信息。一次在修改之前发出、之后才返回的读取,带回来的是“没有令牌”,被当成现状采用,刚拿到的令牌就在内存里被清掉,扩展停在未配对(这一版发版检查时在 Edge 上撞到 1 次)。现在只有读取发出之后内存里没有变化、也没有写入在途的回答才被采用;写入完成之后不再留下误导的“挂起”标记。

**桌面模式的主机不再把“还没写完的锁”当成“没人占用”**:单实例的锁文件是原地改写的,有一瞬间是空文件;另一个主机恰好在这一瞬间读到它,就会当成没有人在用而启动。现在读到空的或不完整的锁会稍等再读几次,仍然读不出才当作没有。同一处的测试也修了:它曾在这个瞬间读到空文件而失败,又因为失败排在清理之前,把拉起的主机进程留在了后台,CI 的测试进程因此永不退出(这一版发版时挂了 17 分钟,手动取消后才拿到日志)。现在它等锁写完再读,并且无论断言是否成立都清理自己拉起的进程;CI 的工作加了 45 分钟的上限。

**测试**:CI 实测 1364(1363 通过 / 1 跳过;另有脚本测试不计入)。这一版净增 77 条测试,140 个突变全部被为它们写的测试抓到。

## [0.23.61] - 2026-12-05

八把真实的密钥在公开仓库里待了三个月(承接 [0.23.60])。这一版把它们从发布出去的证据文件里去掉,并把"凭据进仓库、进提示词"这条路堵在四处。完整记录:`website/evidence/REDACTION-2026-12-05.md`。

**证据文件里的密钥已去掉**:`insights/insights.jsonl` 留存每个完成任务的原文,配供应商时贴进任务里的钥匙随之入档,证据导出脚本又把它原样拷进了仓库和官网。五个 `raw/insights.jsonl` 里 54 处凭据换成 `[REDACTED:key]`,767 处本机用户名换成 `<user>`;行数、JSON 合法性和其余每个字节不变,三个数据集的溯源清单按新字节重新生成。这是"证据只追加"规则唯一的例外,数据旁边留了记录。

**仓库门禁**:新增 `scripts/secret-gate.cjs`,CI、发布预检和 `npm test` 都跑它。三类检测:本机已配置的凭据(按原字节,或拆成几段拼出来)、七种钥匙形状、拼出来的像令牌的字面量;后两类在数据文件里同样查,会话转录也会引用这种代码。报路径、行号和指纹,永不报值。八把里有三把的形状没有任何模式认得,只有第一类看得见。

**产品里按已配置的凭据脱敏**:任务文本写进本地记录(洞察档案、路由记录、数据集导出)之前,除钥匙形状外,本机配置里和凭据同名的环境变量里的值也一并去掉。读回旧记录时同样——通用读取函数和两个回放进提示词的函数各自脱敏;提示词组装处再兜一层,记忆笔记、技能描述、经验教训、认知摘要不管从哪一层读出来,进提示词前都去掉已配置的凭据。三个此前无人认得的形状(智谱、freeLLMApi、NVIDIA)补进形状表。证据导出脚本从主目录读出的一切先脱敏再使用。

**源码运行不再碰真实主目录**:`npm run hmh` 在仓库自己的 `.hmh-dev/` 里工作(被 git 忽略);新增 `npm run test:one -- <文件>`,用 `npm test` 的隔离跑单个测试文件。真实主目录属于安装好的程序。

**机器繁忙时停止守护进程不再扑空**:`hmh web stop`、`hmh extension stop` 和浏览器按端口找进程都靠 `netstat -ano -p tcp`。TCP 连接很多时(开发机实测 15,786 行,约 1.2 MiB)它的输出超过默认的 1 MiB 缓冲,调用失败后被当成"没有归属进程"。三处都放宽了缓冲。

**测试**:CI 实测 1287(1286 通过 / 1 跳过;另有 `scripts/__tests__` 与 codexhost-bridge 的 61 条不计入这个数)。新增 24 条测试(包内 10 条,脚本下 14 条),68 个突变全部被为它们写的测试抓到。

## [0.23.60] - 2026-11-27

修一个让 CI 偶发变红的竞态,顺带修两处检查中发现的旧问题(承接 [0.23.59])。

**运行记录在任务结束前落盘**:运行记录(轨迹和摘要)通过一个"发完不等"的队列写入。运行器以前不等队列排空就返回。在已发布的代码上实测:任务返回的那一刻,40 次里有 22 次记录不完整,再加 8 个占满 CPU 的进程时是 37 次——结尾几条事件或摘要要再过一会儿才到盘上。紧接着去读 `runs/` 的地方(测试、列表刷新、导出)就可能读到缺尾巴的记录;11 月 27 日 CI 上那次门控用例变红,读到的就是还没写完的轨迹。现在运行器等记录落盘后再返回。等待有 2 秒的上限(实测:40 条事件的记录约 10 毫秒,300 条事件的长记录最慢 94 毫秒)——磁盘卡住或写不进去时,任务本身照常成立,答复不被审计记录拖住。任务失败的路径一样:先把失败记下来,再把错误交给调用方。

**评审结论同样**:`evaluateRun` 把评审结论写进可审计记录时也没等落盘就返回,调用方紧接着列 `runs/` 可能看不到这次评审。同一处修复。评测包里一条靠四处写死的等待(合计 1.3 秒)绕开这个问题的老用例,改成等真实的落盘,整条用例现在约 20 毫秒。

**供应商失败时不再多等一分钟**:内核对临时的供应商故障重试 6 次(指数退避,这是刻意的设计:网络抖动、限流、供应商重启不应杀死长任务)。但它在最后一次尝试失败之后还会再退避一次才报错:对一个连不上的地址实测 158.7 秒,而策略自己的等待加起来约 95 秒——最后这一分钟是在等一次不会发生的重试。现在退避只发生在"还有下一次尝试"时,视觉调用里同样的写法一并改了。实测:默认策略从 158.7 秒降到 99.1 秒,只试一次的调用从 3～5 秒降到不到 0.1 秒。

**测试套件从 8 分钟以上降到约半分钟,并修好一条空转的用例**:`runner.test.ts` 里三条用例各跑 159 秒——它们用"连不上的供应商"结束任务,整个套件的耗时由它们决定。换成回环上立即应答的替身模型后,这个文件降到 0.3 秒;本机全量套件实测 32 秒(1321 条)。其中 YOLO 那条(验证开了 `/yolo` 之后不再咨询审批回调)原本是空转的:供应商第一次请求就失败,没有工具调用经过审批门,把 bug 放回去它照样通过。现在它让模型真的调用一个需要审批的工具,并先做阳性对照(不开 `/yolo` 时回调确实被咨询、工具确实没跑)。

**测试**:CI 实测 1277(1276 通过 / 1 跳过)。新增 8 条测试,18 个突变全部被为它们写的测试抓到。

## [0.23.59] - 2026-11-27

上一版报告里"查清了但没改"的四项,逐一推进(承接 [0.23.58])。其中三项落地,一项测完之后决定不改。

**微调环节——更正一个说法,并如实应对供应商下线**:上一版写"偏好对为空所以停着",这是错的:偏好对有 36097 条,评审标签 872 条,冷却期也早已过去。对着真实数据重放判定、并用只读方式查了云端之后,实际情况是:智谱的微调接口从 10 月 8 日起对每一次上传都返回 500(连 3 行的文件也拒),而命令以退出码 0 结束、不写任何记录,守护日志又只保留了输出的前几行——于是它一声不响地空跑了约 200 轮,每轮白读 150 MB、白传 20 MB。更早的 10 月 5 日到 7 日,它每 6 小时上传一次相同的训练文件并尝试创建付费任务,13 次全部被接口以 500 拒绝,在账号里留下了 29 个文件。查官方文档确认:**智谱的微调与部署服务已于 2026 年 11 月 16 日下线**。现在:供应商后端上记录这一事实(附出处和原话),`auto-finetune` 遇到已下线的供应商直接说明,不发任何请求;失败一次之后隔一天再试;偏好对没变时复用上次已上传的文件;上传失败也写一条记录;偏好对改为流式读取,只把这次要用的行放进内存;守护日志记录微调门输出的结尾。本机的评审标签和偏好对原样保留,换用仍提供微调的供应商后可以接着用。

**网页抓取走代理**:记录里 19 次 `web_fetch` 失败有 11 次,是本机只能经代理访问的站点。Node 自带的代理支持在这里用不上(实测:22.23.3 和 24.19 上都只在进程启动前设置才生效,而且会把发往 127.0.0.1 的请求也送进代理——本地模型服务和本地网关就在那里)。现在 `web_fetch` 和 `web_search` 自己走 HTTP 代理:https 用 CONNECT 隧道,普通 http 用绝对地址形式,重定向照常跟随,证书照常校验。代理地址先看标准环境变量(`HTTPS_PROXY`/`HTTP_PROXY`/`ALL_PROXY`,`NO_PROXY` 列例外),环境变量没设时才看操作系统的系统代理(Windows 的 Internet 选项,仅在启用时)。**回环地址永远不走代理**。SOCKS 和 PAC 不支持,遇到时直连。实测:配置代理后抓 GitHub 原始文件 0.3 秒。

**手机访问地址**:网页守护和命令行各写了一份"选哪个局域网地址"的规则,虚拟网卡的名单里没有代理隧道这一类。11 月 26 日重启后,横幅把手机指向了代理虚拟网卡的地址。现在两处合并为内核里的一份规则,名单扩充到隧道、容器、VPN 各族,并在真实网卡里优先无线网卡。本机实测:选中 WLAN 的地址,代理隧道、Tailscale、VMware、WSL 的地址全部跳过。

**技能索引(测完不改)**:每个任务注入 107 个技能的索引,约 14.8K 字符(3.7K token)。用 90 天的真实会话回放"按相关性只列一部分":只按词汇相似度排,前 40 名只能覆盖 63% 的实际使用,computer-use 被排到最后;加上"用过的始终列出"也只到 91%,仍会藏起 6 次首次使用。所以保持全量注入。

**测试**:CI 实测 1269(1268 通过 / 1 跳过)。新增 32 条测试,每条规则都做过逐条突变对照。

## [0.23.58] - 2026-11-26

会话列表:内容与 [0.23.57] 完全相同,另修正一处测试。`0.23.57` 没有发布到 npm——标签推上去之后,发布流程自带的测试门禁里,0.23.56 新增的 REPL 续聊测试等"第二句话到达模型"的 30 秒超时,一个包都没有发出去;标签不移动,改以本版发布。

随本版发布的两处会话列表修复:①**同一时刻更新的两个会话谁排前面**——紧接着写入的两个会话文件,修改时间有四成概率完全相同(落在同一个时钟节拍里),此前按随机的会话号排,恢复列表里约每五对就有一对把较旧的排在前面;现在同一节拍内按创建时间分先后。②**"加载更多"漏行**——与上一页最后一行落在同一毫秒内、略早的会话,翻页时被跳过;现在翻页按上一页末行在排序列表中的位置接着取。

**测试**:同一天暴露的几条对时序敏感的测试一并加固。那条 REPL 续聊测试的等待上限放宽到 3 分钟,第二句话改为在提示符回来之后才输入;扩展包的真实浏览器测试,启动重试由两次各 20 秒放宽到三次各 30 秒(CI 负载高时 Chrome 来不及开出调试端口)。它们验的都是行为,不是速度。CI 实测 1237(1236 通过 / 1 跳过)。

## [0.23.57] - 2026-11-26(未发布到 npm)

> 这一版被发布门禁拒绝(见 [0.23.58]),npm 上不存在 0.23.57;以下内容原样随 0.23.58 发布。

会话列表的小修(承接 [0.23.56]),来自发版当天 CI 上一条偶发失败的追查。

**同一时刻更新的两个会话谁排前面**:紧接着写入的两个会话文件,修改时间有四成概率完全相同(落在同一个时钟节拍里;本机 Windows 实测 600 轮)。此前这种平局按随机的会话号排,于是恢复列表里约每五对就有一对把**较旧的会话排在前面**。现在同一节拍内按创建时间分先后(来自同一次 stat 调用,不多一次磁盘读取),仍相同才按会话号定死。

**"加载更多"漏行**:排序用的是带小数毫秒的文件时间,而下一页的游标只带整毫秒;与上一页最后一行落在同一毫秒内、略早一点的会话,在翻页时被跳过。现在翻页按"上一页最后一行在排序列表中的位置"接着取,与任何排序规则都一致;只有那一行在两页之间被删掉时才退回按时间定位。

**测试**:那条偶发的 TUI 测试(恢复会话选择框)把文件时间固定住,不再依赖时序——在 0.23.56 的代码上循环 25 次失败 2 次,断言与 CI 上那次相同;修复后 25 次全过。CI 实测 1237(1236 通过 / 1 跳过)。新增 3 条回归测试,其中 2 条在 0.23.56 的代码上失败。

## [0.23.56] - 2026-11-26

复查批之二:会话记忆与自进化回路(承接 [0.23.55])。起点是用户在 TUI 里的一个观察——"同一个会话里每发一句都像重新开始"——查下去是一处从 2026-09-28 起就在的缺陷,并顺着它查出了自进化回路里的几个死结。

**会话记忆(根因)**:任务运行器把传给主循环的输入数组当作"本轮的对话"返回了,而不是主循环实际进行的那段。于是每个靠它续接对话的界面带进下一轮的只有用户说过的话——助手做过的每一步、每个工具结果、最终答复,一个都不在里面;主循环自己也从不把最终答复放进工作记录。受影响的是 TUI、REPL、ACP 宿主和浏览器扩展侧栏(侧栏只传会话号,连之前的对话都没有载入过);网页端从会话文件重建,不受影响。用已发布的 0.23.55 实测:续聊时模型收到的只有 `[user, user]`。现在主循环把答复写进对话;运行器返回真实对话;只给会话号时自动载入该会话之前的对话;四个界面通过同一个函数续接;结果配不上调用的工具调用会被整理掉(严格的供应商会因此拒绝整个请求),既没有文字、调用又没有结果的那一步整条去掉。主循环自己的控制提示("上下文快满了,收尾")不再混进要带回下一轮的对话。

**弱模型对照**(本机 9B 模型、同一个项目、同样两句话——先调查一个函数,再把它改名):第二轮里把第一轮已做过的调查原样重做的调用,已发布版本平均 2.7 次,修复后 10 次测试里 9 次为 0;第二轮调用数 17.0 → 6.3。样本很小,成功率(1/3 对 9/10)本身不足以下统计结论。对照同时暴露了弱模型的另外两种失败:模型只回一句"我来重命名…"就停了,或者干完活返回一个空答复。

**弱模型护栏**:主循环把"不带工具调用的回复"当作最终答复,弱模型恰恰在这里翻车。实测到的空答复是:HTTP 200、正常结束、正文 0 字、只有思考内容。现在:只宣布不动手→提醒它现在就调用工具或说明在等什么(每个任务至多一次,计划模式下不提醒);空答复→重问(至多两次),仍为空则明确显示"模型没有返回答复",不再是一片安静。触发条件收得很窄:单行、不超过 120 字、没有冒号/问号/代码块/否定词,且本任务还没调用过工具。近 30 天 78 个真实轮次(glm-5.3 为主)命中 0 次,对正常答复零打扰。带上护栏再测 10 次:一次空答复被重问后拿到了正常答复,10 次做成 9 次;"只宣布不动手"的提醒在这 10 次里没有被触发(它随机出现),其行为由脚本模型的测试证明。

**自进化回路**:① 动作门的死结——被拦的动作永不执行,所以永不产生新的观测。`web_search` 在本机以 0/23 被永久禁用,而且门自己的每次拒绝都被记成一次失败。现在门的拒绝与用户拒绝审批不再记为该工具的失败;证据 30 天过期;每个任务里被拦的动作放行一次真实运行,让它有机会证明自己。② `web_search` 写死了 DuckDuckGo,在它不可达的网络下 100% 失败。现在必应作后备,并记住哪个引擎不通(实测:首次 11.6 秒,之后 0.4 秒)。`web_fetch` 失败时不再只说一句 `fetch failed`,而是报出原因(域名解析失败/连接被重置/超时/证书)并提示本机网络可能需要代理——记录里 19 次失败有 11 次是这一句,抓的都是本机不经代理连不上的站点。③ 进化守护的运行器每一轮都在 30 分钟上限处被杀,日志里只留一句被截断的 "Command failed"。现在上限 3 小时、上一轮没跑完不叠加新一轮、如实记录退出码/是否被杀/耗时/末尾输出。④ 洞察文件里一行旧格式的记录会让每轮进化以未捕获异常崩溃;现在读取时整形。⑤ 进化模块读 `config.json` 不再绕过 BOM 容错(带 BOM 时预算限制曾被静默忽略)。

**配置文件**:开头的 UTF-8 BOM(PowerShell 写出的文件带它)曾让配置加载静默回退到空配置——"19 个供应商全没了"。更糟的是 7 个写配置的入口和网页端的"切换语言"会把读不出的文件当成空对象写回,一次操作就抹掉全部密钥。现在 BOM 被忽略;解析失败时明确告警一次;写操作拒绝执行,绝不覆盖。

**其它**:网页端的工作区文件读不出时不再被默认值覆盖(下次保存前先留副本);仓库的测试套件不再往开发者的真实主目录写会话与运行记录(预加载 `scripts/test-home.mjs`——本机主目录里曾因此多出 683 个假会话)。

**测试**:CI 实测 1234(1233 通过 / 1 跳过)。新增 52 条回归测试,每条修复都做过阴性对照。

## [0.23.55] - 2026-11-26

已安装产品复查批:内容与 [0.23.54] 完全相同,另修正一处测试。`0.23.54` 没有发布到 npm——第一次打标签时,发布流程自带的测试门禁发现新加的 `hmh --version` 回归测试把版本号写死成 0.23.53(发版提交升号之后必红),如实拒绝了发布;已推送的标签不移动,改以 0.23.55 发布。该测试现改为从被测包的 package.json 读取版本号。

**测试**:CI 实测 1182(1181 通过 / 1 跳过)。

## [0.23.54] - 2026-11-26(未发布到 npm)

> 这一版被发布门禁拒绝(见 [0.23.55]),npm 上不存在 0.23.54;以下内容原样随 0.23.55 发布。

全面复查修复批:对已安装的 0.23.53 做了一轮端到端实测与静态审计,修掉查实的缺陷(PR#45)。原始数据一字未动。

**网页端(实测查实,均有回归测试)**:① 配置为"自动"时,网页上选的"询问"被忽略,任务不再询问就执行——现在按每次任务的意图询问;② 页面状态刷新遇到不存在的元素会整段崩溃,其后的所有状态更新丢失(新建会话后空状态标题不更新)——改为逐项空值安全;③ 流式输出进行中点"停止",被显示成供应商报错("task child exit 1")——内核循环识别出这是用户中止,如实记为"已中断";④ 工作区移除接口返回的是移除前的旧列表;⑤ 任务执行器子进程在 Windows 上退出时触发 libuv 断言(退出码 3221226505)——改为排干输出后正常退出;⑥ 体验与可达性:排队提示不再重复出现、回合卡片显示真正运行的任务、文件树各行可用键盘操作、手机端抽屉打开时背景不可点(焦点进出有序,Esc/点外部/放宽窗口都会收起)、当前工作区的"移除"按钮改为禁用并说明原因。

**命令行与守护进程**:`hmh --version` / `-v` 可用(此前会进入交互界面),未知参数直接报错并提示(退出码 2);`hmh web stop` 现在一并停止后台进化守护(此前没有任何命令能停它),`web status` 显示它的状态;`web stop --port=X` 真正按给定端口操作(此前无论给什么都停默认端口上的那个),空的 `--port=` 不再被算成端口 0。三个守护进程都按命令行核对进程身份:被强杀的守护留下的旧 pid 文件若恰好被系统分配给别的程序,此前 `stop` 会误杀它、启动时会误以为"已在运行"而永不重启;扩展桥的停止不再无条件杀掉端口上的占用者,其看门狗也不再向被别的程序占用的端口反复拉起。守护进程不再继承任意工作目录:进化守护在它自己的 scratch 目录里跑基准用例,网页/扩展守护不会在已安装的包目录里运行(Windows 上这会锁住目录,导致下次升级 EBUSY)。另修三处 ESM 模块里的裸 `require()`(运行时才抛错、被 try/catch 吞掉):进化守护的 pid 文件从未被删、`hmh reward train-prep <dir>` 带目录参数直接崩溃;并加了语法树级的守卫测试。

**模型层**:`finish_reason` 此前在供应商层的两条解析路径上都被丢弃,于是被输出上限截断的答复会被当成完整答复。现在贯通到主循环与浏览器扩展侧栏:截断的最终答复带明确提示,被截断的工具调用参数得到"输出上限"的可执行提示(而非笼统的"JSON 不合法"),内容过滤导致的空回复说明原因,扩展侧栏里被截断的答复接续"自动继续",截断的参数消毒后再回写(否则严格供应商会拒绝下一次请求)。`write_file` 自动创建缺失的父目录。

**证据血缘**:三个数据集的 `provenance-manifest.json` 记录的哈希与仓库里的文件不符——清单是对 CRLF 工作副本算的,而提交进仓库的是 LF,所以任何全新克隆跑严格审计都失败(此前该审计不在 CI 里)。审计脚本改为以已提交的字节为准;"首次入库"的查询改为看 `raw/` 下最早的新增(此前重跑 `--write` 会把 sourceCommit 改成清单自己的提交);`.gitattributes` 把原始数据区声明为按字节、不做换行符转换;清单重新生成,只有 sha256/字节数/指纹变化,来源提交与时间等血缘字段与原清单一致;严格审计接入 CI。原始 JSONL 一字未动。

**测试**:CI 实测 1182(1181 通过 / 1 跳过)。

## [0.23.53] - 2026-11-26

现代 Web 改造(基于 modern-web-guidance 技能的全项目升级,PR#44):三处界面全面加固,非界面代码按指南现代化。

**网页端安全**:① nonce 随机数 CSP(`script-src 'nonce-…' 'strict-dynamic'`)+ 基础安全头(X-Content-Type-Options / Referrer-Policy / Cross-Origin-Resource-Policy / Permissions-Policy / frame-ancestors 'none')+ `POST /api/csp-report` 上报接口;② GSAP CDN 脚本移除——入场动效改用 Web Animations API(仅动 opacity 与独立 transform 属性,fill 仅 backwards,实时跟随"减少动效")。

**网页端无障碍**:地标(aside/main)、导航与输入的可访问名称随语言同步、会动作的元素全部原生 button、三个弹层的背景置为 inert(键盘出不去)、右栏标准 tablist(方向键/Home/End)、统一的 focus-visible 焦点环、100dvh、减少动效、强制色、根元素 color-scheme。顺带修掉两个原有缺陷:命令面板的回车缺输入法组合保护(选词即误执行);Shift+Enter 换行被 preventDefault 吞掉(占位文字承诺了换行,0.23.52 实测"第一行第二行"连在一起)。键盘走查:右栏关闭时旧版有 8 个看不见的焦点停靠点,新版 0 个。

**官网(6 页 + 生成页)**:首页去掉 GSAP CDN 改原生动画,并加动效开关(记住偏好);每页都有 <main>、跳转链接与 color-scheme;导航锚点不再被导航栏遮挡;强制色模式下标题与统计数字可见(此前是透明的);表头 scope、可滚动区键盘可达、字号用 rem、打印样式;320–1280 四种宽度零横向溢出(此前首页在 320/768、FAQ 在 320 溢出)。`scripts/check-website.cjs` 新增三组守门规则(无第三方资源/内联事件/横向裁切,页面结构,测试数四处一致),并修正首页过期的测试数。

**浏览器扩展侧栏**:标题与主地标、端口输入有标签、状态点用形状 + 可访问名称区分状态、对话区 role=log 且只追加新消息(此前每条消息重建全部,读屏会重读整段)、输入法回车兜底、统一焦点环。

**非界面代码**:`toSorted`/`toReversed`/`findLast` 13 处、`Error(msg, { cause })` 5 处、`AbortSignal.timeout` 3 处(kernel 新增 `deadlineSignal`)、`structuredClone` 1 处;修复 Git Bash 下恢复检查点必败(tar 把盘符当远程主机)。

**测试**:CI 实测 1126(1125 通过 / 1 跳过)。

## [0.23.52] - 2026-11-25

技能正文可达性(PR#43):自进化晋升的技能在真实会话里基本没被读过。对会话历史的审计(`website/evidence/experiments/skill-reach-2026-11-25/`):注入了技能的 2228 个会话里只有 43 个(1.9%)读到过任何 SKILL.md,77 次读取里 23 次因路径猜错失败。两处修复:①系统提示词的技能清单每行加子目录标记(`[active]` / `[canary]`),并给出"标记 → 路径"的图例,根目录是本次会话真实的 HMH_HOME(不逐行写完整路径:120 行的技能库每次调用会多约 1800 token);②`parseDescription` 规范化换行并支持折叠块标量——此前该库 120 行清单里 65 行的描述是字面的 `name: <技能名>`(CRLF frontmatter 没被解析),修后为 0。新增 7 个回归测试;全套 1090 测试(CI 实测: 1089 通过 / 1 跳过; 本机主套件 1087 + scripts 44, 零失败)。**未证明**:修复后的技能读取率(待带技能的隔离环境做对照实验)。

## [0.23.51] - 2026-11-25

自进化仪器双修轮:①**晋升门控三个叠加缺陷**(PR#41)——`.task` 正则断言不去 `/…/` 定界符(门控集 13/35 题永远判错, train 基线 53.8%→92.5%)、后台环/TUI 的 `runCase` 丢弃 `skillsPrompt`(晋升门控一直比 A 对 A)、洞察 outcome 把"没超时"记成 `ok`(impact 环按错误信号晋升/退役技能);②**内核循环去重环过期缓存**(PR#42)——"相同调用去重环"缓存一切成功调用 20 轮, 且不因写文件/改文件/跑命令而失效; 对会话历史的审计: 命中 151 次, 147 次(97.4%)发生在中间已有改变状态的工具执行之后(`run_command` 98、`read_file` 25、`edit_file` 7、`harmony_build` 4)。修法: `Tool.readOnly` 声明 + 世界版本失效 —— 只有只读工具、且期间没有非只读调用和运行中注入, 才返回缓存; `read_file`/`list_dir` 声明只读, 其余工具一律真执行;③DEVLOG 六十三 + 自进化任务重写计划(三个单发任务族天花板 / 构念效度 / agentic 评测管线), 证据见 `website/evidence/experiments/dedup-staleness-2026-11-25/`。全套 1083 测试(CI 实测: 1082 通过 / 1 跳过; 本机主套件 1080 + scripts 44, 零失败)。

## [0.23.50] - 2026-11-01

TUI 鼠标根修(用户三轮反馈):移除全局鼠标跟踪(1000h/1002h/1006h)——它禁用了终端原生文本选择/复制。现在主输入/阅读模式终端原生选择完全正常;鼠标点击通过 enableMouseForPicker() 在 picker 打开时临时开启。滚轮(?1007 alternate scroll)不受影响。

## [0.23.49] - 2026-10-31

浏览器扩展桥终局轮(用户验收标准:"右侧浏览器交互,AI 交互框,实测发消息,能读懂整个网页",每台浏览器都要过):①**侧栏极简交互界面**(ChatGPT 扩展同款:居中欢迎语+三张建议卡片+单输入框,状态/端口/重连收进 ⚙ 抽屉,SVG 齿轮高对比);②**逐浏览器真 chat E2E 八台全通**(每台真启动→连接→模拟面板发消息→验证 AI 读到网页标题:Edge/Brave/Helium/Tabbit 走快捷方式通道,Chrome 156/Opera 138 品牌 137+ 移除 --load-extension → **pi computer-use GUI 手动装载**自动化三步对话框,夸克 7.4 flag+GUI,Firefox 156 **about:debugging 临时载入**隔离验证连接流 browser=firefox);③**浏览器版本矩阵文档**(扩展 README:通用扩展版=全部 Chromium 系同一份代码/Firefox 特例=XPI 临时载入持久化待 AMO/BrowserOS=ACP 通道不装扩展);④桥三层保活收尾(守护/进程看门狗/Windows 计划任务,强杀 80s 自愈实测);⑤双 bug 修复:面板计时器泄漏(回答后气泡复活)+活动环连接噪音(SW 重连行涌入面板——活动环改大脑步骤专用,取证行移守护日志)。全套 1065 测试(1 跳过=守护占端口正确跳过)。

## [0.23.48] - 2026-10-30

forge 集成——GitHub/AtomGit 仓库操作工具族(PR#39,第十四波 14-A,用户需求"像 VSCode 集成 GitHub 那样在智能体界面直接操作仓库"):①**gh/ag CLI 后端**,shell 调用零新第三方依赖(Windows 上 ag 安装为 ag.cmd,execFile 无法派生故走 exec+平台感知引号加固);②**工具族 15 个**——forge_status/forge_login/repo_list/repo_view/repo_create/pr_list/pr_view/pr_create/pr_merge/issue_list/issue_view/issue_create/release_list/release_view/release_create(host 参数区分 GitHub/AtomGit,两平台参数形态差异全部内化:gh -R+--json 字段表 vs ag 位置参数+布尔 --json);③**7 个写操作接审批卡**(对齐 domain-ops/harmony 写门禁先例);④未装 CLI/未登录返回安装与登录引导(forge_login 走设备码流程并轮询就绪;凭据永远留在 gh/ag 自己的存储,hmharness 不碰令牌);⑤渲染器对 gh 对象字段/ag 字符串字段双形态统一。附:CI verify 作业 preflight 改 --skip-tests(build/typecheck/test 已是独立步骤,同作业重复第二遍全量套件在 windows-latest 撞 30min 超时的假红根修)。全套 1065 测试。

## [0.23.47] - 2026-10-29

chat 传输层 node:http 回退——jitless 板任务全挂根修(PR#38,设备实测取证):深开鸿板禁 RWX 必须 \`--jitless\`,该 node 构建(v24.19.0 musl)jitless 下 \`typeof WebAssembly === 'undefined'\`,而 undici fetch 依赖 wasm → 板上一切 fetch 调用 80ms 内抛 "fetch failed WebAssembly is not defined"(本地无 TLS 同样死),kernel chat 原只走 fetch → 任务全部挂死(runner 0% CPU 挂在重试)。修复:新增 \`packages/kernel/src/http-transport.ts\`——模块级 memo 探测(fetch 为函数且 WebAssembly 存在→原生 fetch 零行为变化;否则 node:http/https 回退,keep-alive Agent 单例,AbortSignal 贯穿 body 消费,错误归一保持 TRANSIENT_RE 重试语义,首次回退一条取证 warn);chat/chatVision/mcp/models 探测全部走统一传输,SSE 泵经 getReader() 零感知差异;测试隔离到子进程+\`__forceTransportForTests\` 钉选(毒化全局在 Node 22 会炸 undici 惰性 wasm 实例化,CI 三轮实证)。全套 1046 测试。

## [0.23.46] - 2026-10-29

隧道重试风暴根治(设备"应用用不了"事故复盘,PR#37):①**指数退避+放弃语义**——受限网络下 cloudflared 下载失败→pinggy 兜底→3s 固定间隔无限重试的整夜循环(资源压力致任务子进程间歇静默死亡)根除:冷启动退避 3s→6s→12s→24s→48s…上限 5min;在线断线前 3 次快速后并入阶梯;连续失败 5 次(含存活<60s 短命)彻底放弃并一次性提示,仅手动重试或重启恢复;稳定在线≥60s 退线只计新回合不误杀。②**板级安装器默认 `web.tunnel=false`**——孪生安装器共享 `board-defaults.cjs`(缺失补 false/显式值绝不覆盖/corrupt 不碰/幂等);板级内网环境不再默认承受互联网隧道风暴。③tui resume picker 闪断根修(轮询条件 alpha→alpha+beta 双行齐,PR#34 内)。④browser startBrowser 测试硬编码 19223=BrowserOS 真实默认口的环境敏感根修→临时空闲口(PR#35,用户机开着 BrowserOS 时翻车)。全套 1042 测试。

## [0.23.45] - 2026-10-29

测试诚实化双收官（审计文档 03 P0-2 验收门关闭 + 本机 DX 债清偿）：①**server close() 句柄全排干与 CI 假绿根修(PR#33)**——旧 close() 路径有无条件 process.exit(0),库上下文里直接击杀测试宿主进程:Windows 上与活着的 libuv async 句柄竞态触发 `UV_HANDLE_CLOSING` 断言(routes-* 四测试本机连崩三轮),Linux CI 同样被提前击杀——**此前的 CI 全绿是假绿**,掩盖自 2026-10-18 拆分起的 5 个潜伏缺陷(port-0 回显/ pair-rotate PRE-rotate 状态/两个守卫断言与产品合同不符/extension-status 环境依赖);修复=统一句柄登记表+closeOnce() LIFO 排干+closed 标志门住 SSE 写入侧+库层绝不 process.exit+close 幂等;新增 server-close 回归(挂起 SSE 连接终止且进程存活);修复后**本机全套首次全绿**(1037 零 fail)。②**clean-room 发版验真自动化(P0-2 收官,PR#34)**——`scripts/cleanroom-verify.cjs`:官方源 tarball 下载(sha256+npm integrity 双指纹)→全新目录+全新缓存隔离安装→15 包钉版核验(第 16 包 codexhost-bridge 依赖图外走 registry 确认)→关键路径实跑(check//api/state/任务受理+interrupt/rollout/resume/bench/evolve,无 key 边界如实记录)→工件归档 `website/evidence/cleanroom/`;工件写入时单点脱敏(OS 用户名→<user>,SANITIZATION.md 记 sha256 前像);单测 11 例接入 npm test 链;v0.23.44 三次运行+指挥者独立真跑均 11/11 PASS。③tui resume picker 闪断根修(轮询条件 alpha→alpha+beta 双行齐)。全套 1037 测试(本地全绿)。

## [0.23.44] - 2026-10-29

结构化结论输出双修 + 可复现性收官（用户三家 CLI 对比实测反馈驱动）：①**TUI 终端 markdown 渲染器(PR#31)**——用户对比 Codex/Claude Code/hmh 三家输出截图:hmh 的 `#` 井号、`**` 星号、`|---|` 管道分隔行原样透传、表格对齐散架;根因是 `mdColor()` 只是 6 行行首着色器。新增零依赖 `packages/cli/src/markdown.ts`(424 行):单遍 O(n) 块扫描(围栏/表格/标题/hr/引用/列表/段落)+行内状态机(粗体/反色代码/下划线链接/转义);表格 box 边框+CJK 双宽等宽对齐+冒号对齐+超宽列截断;流式接入 say 流(未闭合块随 chunk 重排,已闭合块纯函数不变);resume/transcript 同渲染器;28 例新测试。②**系统提示词最终答复结构规范(PR#32)**——移植 openai/codex `gpt_5_2_prompt.md` 尾部 "Final answer structure and style guidelines"(此前只移植了执行纪律类,漏掉输出干净度核心层):冗长度阶梯/要点 4-6 条不嵌套/反引号约定/path:line 文件引用/findings-first/简单事零格式/不贴大段代码;hmh 适配标准 markdown 双渲染+中文条款。③**外部复现包 P2-1(PR#29)**——打包器配方驱动产自包含复现包(skill-gen 47 文件/three-arm-v2 87 文件),仓库外全新目录纯 node reproduce 实测 IDENTICAL;已随 gh-pages 公开。④**web page.ts 3833 行拆分(PR#30)**——13 刀切出 12 个域模块,page.ts 收敛为 55 行装配层,纯结构重构零行为变更。全套 1036 测试。

## [0.23.43] - 2026-10-27

安全诚实化三连（审计文档包 P0-B + 发版列车候载件齐发）：①**沙箱隔离声明诚实化+fail-closed 执行门禁(Issue #21,PR#24,四轮 CI 攻坚)**——MicroVMSandboxProvider 的 Docker 兜底谎言根除:isAvailable() 仅真实 hypervisor 启动并通过 boot 自测才 true(自测未实现→恒 false),exec/copyIn/copyOut/snapshot/restore 全部 fail closed 抛结构化 IsolationGateError;新增 trust.ts 四档 TrustLevel CapabilityContract(escapeVectors 全部 pin 为 source-level fact);broker critical 决策遇 container-only 机器必炸;红队 R9-R11 反剧场(declared bypass 必须实证真实后果);**CI 三连败定位出的真缺陷:runner 的 Docker 守护进程测试中途预热,probe/detect 两次独立探测各说真话合起来矛盾——修复=单一共享证据快照+派生不再探+假探针注入测试缝**。②**演化守护周期超时 600s→30min**——真实 evolve 周期(40+ 真实调用,20min 实测)超旧上限被恰 600s 击杀;401 时代秒完从未暴露。③**板级安装器 FALLBACK_PINS 补全 15 名(PR#25)**——离线路径 5 包 undefined.tgz 404 根除+发版钉名覆盖断言(cli 声明集⊆pins 名集)。全套 993 测试。

## [0.23.42] - 2026-10-27

发版管线钉版事故修复（0.23.40/0.23.41 两轮的隐藏雷）：①**事故**——bump 脚本只升各包 `version` 忘了升 44 根跨包依赖钉,cli@0.23.40/0.23.41 全部以 kernel@0.23.39 等旧件出厂,用户全局安装得到混合版本树——0.23.40 的挂死根修(kernel ChatOptions.signal)与 0.23.41 的 /evolve 401 根修(loadConfig 派生)从未真正到达任何用户;本机npm缓存掩盖了真相,--prefer-online 重装+registry dependencies 复核才抓到。②**修复**——全部 44 钉同步 0.23.42;版本一致性门禁升级:跨包钉必须等于根版本(硬失败),该类事故从此在 preflight 即被拦下。③**验证**——npm pack 逐包复核钉值 + 全新目录安装 16/16 同版本实测。0.23.41 已不可变,latest 即刻指向本版。

## [0.23.41] - 2026-10-27

/evolve 与 /bench 全线 401 根修（密钥轮换后化石配置击穿 TUI 快路径）：①**根因**——config.json 顶层的 legacy `provider` 字段残留已轮换的旧 API key；普通对话走 routing 解析（providers 表新 key）一切正常，而 TUI 的 /evolve、/bench 直接把 `cfg.provider` 传给 chat()，全部 trap 请求带着过期 key 出门 → bigmodel HTTP 401 "身份验证失败" 全线报错。②**三层修复**——kernel loadConfig() 在 routing 可解析时将顶层 provider 派生为路由结果（化石字段永不再过期，所有 legacy 消费方一次治愈：REPL 头显、自适应上下文预算、会话元数据、web 横幅）；TUI /bench、/evolve 改用 resolveProvider(cfg,'bench'/'evolve') 目的路由；`hmh evolve` 命令头显同步。③**测试**——新增化石 provider 回归测试（旧 key 断言派生覆盖 + 无 routing 时透传）；954/954 零回退；用户机器 config 数据已同步修复，已装 0.23.40 实测旧路径调用即恢复。④**扩展真机测试稳定性**——Quark 看守进程逃逸 taskkill /T 形成僵尸扩展，跨子测试/跨 run 重连共享 bridge 抢占 live，致 firefox 子测试 moz-origin 断言被 chrome-extension:// 冒名顶替而闪断；修复=teardown 按本测试临时 profile 标记精确清扫（绝不按镜像名误杀用户浏览器）+ firefox 子测试定序最前，连跑两遍 8/8 全绿。

## [0.23.40] - 2026-10-26

执行器挂死根修（桌面/鸿蒙客户端实测三次实发的"空壳会话永久 busy"）：①**根因**——busy 仅在任务子进程 exit 时清除，/api/interrupt 只向 stdin 写 abort，而该信号不进入飞行中的 provider.chat（chat 自建 AbortController 只接 timeoutMs 计时器）；provider 以 keep-alive ping 挂起 SSE 流时 180s 流空闲保护被持续刷新 → chat 永不返回、子进程永不退出 → busy 永久 true、interrupt 返回 200 但无效（仅重启 web 守护可清）。②**三层修复（最小侵入）**——kernel: ChatOptions.signal 外部取消贯穿飞行中的 fetch 与流读取，abort 后立即失败不重试，loop 每次模型调用与 compaction 摘要均传递 signal；web: interrupt 同时拒绝停靠审批+写 abort，5s 宽限后同一子进程仍 busy 则 kill 兜底（exit→finish→busy 清）；busy 先于 spawn 置位造成的 interrupt 竞态丢失 → abortIntent 锁存、spawn 后补投。③**测试**——新增 interrupt-stuck（挂起 provider→interrupt→busy 清）与 interrupt-race（spawn 前中断竞态）两个测试文件；全量 953/953 零回退；scripts/repro-stuck.mjs 复现实测：修复前永久 busy，修复后 interrupt 后 busy 0s 清除。板级安装器 FALLBACK_PINS 同步 0.23.39（publish.cjs 常规）。

## [0.23.39] - 2026-10-24

TUI 鼠标点击假死根修+/config 密钥配置通道：①**鼠标假死根因**——终端报点击=按下(M)+释放(m)两序列，v0.23.38 的 parseMouse 对按下返回 null→按下序列的 ESC 漏入按键处理→面板被当 Esc 关掉→点击无反应。修复：完整报告永远不返 null（按下/拖拽返 ignore 被消费）+X10 兼容+部分头缓冲；面板行的 addClickRegion 在编辑中丢失已找回。②**新 /config 命令**：一键密钥配置——provider 列表(点击行直达)+编辑表单(名称/地址/模型/密钥，掩码显示，空密钥=保留)+kernel saveProvider 接线；i18n 14 键双语

## [0.23.38] - 2026-10-23

交互三连+远程控制永久化：①**默认多模态策略**——多模态主模型原生收图（ChatMessage.images→OpenAI image_url 组包，content 保持纯文本零破坏），仅 supportsVision:false 显式标记的文本模型走描述链（用户报障"全部转辅助识别"根因修复）；②**TUI 鼠标支持**（dsh-TUI 对标）——SGR 鼠标跟踪+点击区注册，命令面板行/审批卡[y][n]/会话选卡行可点击，滚轮转滚转录；③**远程控制永久化**——配对 cookie 30天→10年（实际永久），hmh web install-daemon 开机自启（Windows Startup/macOS LaunchAgent/Linux systemd user，登录即守护在线零窗口），uninstall-daemon 移除；④扩展桥 page.goto+侧栏 agent 大脑接线（代集成并行会话 21h 静默 WIP）

## [0.23.37] - 2026-10-21

ARC-AGI-3 证据链完备+墙钟压测仪器：①arc3 研究仪器三件（scripts/arc3-{calibration,multiseed,temporal-curve}.mts）——语料 31→111 条（1582 步）全程：随机分割六档晋升恒 5/5（均值 0.971-0.994，p=0.0313）；时间维曲线（训练于过去评分于当桶的部署形态）Brier 1.0→0.0077；与迁移实验 +0.4166（LLM 未参与）三形态一致=harness 层校准净贡献终局定论；②墙钟压测仪器 scripts/wallclock-soak.mjs——2h 档全过（120min 零中断，堆 +5MB）；8h 档三跑两轴终审（服务器侧 PASS：三跑零重启/堆 ≤+10MB/成功连接全 200；本机零错误不可达：宿主网络事件以 ~1%/h 注入聚集连接故障，retry-ok 注记归因）；serverHealth 独立判定轴入仪器；③AGENTS.md 仓库级 AI 协作指引（AEO 基础）；④生产 A/B 启动（gate:{enabled,tau:0.4} 选择性）

## [0.23.36] - 2026-10-18

v33 审计 4.1 架构演进落地+MCP 扩展暴露：①Web server 按路由域拆分六模块——routes/{cognitive(8),settings(7),filesystem(9),remote(8),sessions 运行控制(6),sessions-meta(6)}，44 条路由中 38 条出仓，server.ts 从 116K 降至 65K（-44%）；全部逐字搬运+依赖注入（可变态引用/闭包 setter/按请求快照/活引用 Map 四型）+每域真服务器冒烟测试锁定 API 合约；驻留=task 主入口与 slash-command 执行核心（runOne/execFor/reg 宿主）+桌面桥/SSE/状态装配；②MCP 面暴露浏览器扩展工具族——默认只读三件（status/tabs/page_read），extension_page_act 仅在 HMH_MCP_EXTENSION_ACT=1 显式开启（其审批门在 agent 运行器而非 stdio 面）；迟连桥补注册（MCP 宿主启动时列一次工具的语义下，浏览器后开不留盲区）；每调用经桥 HTTP 重查，无浏览器时诚实失败

## [0.23.35] - 2026-10-16

P0-C 契约闭环+v0.24/v0.29 研究成果生产化：①desktop-host 单实例守卫——HMH_HOME/desktop-host.lock 记 pid+port（绝不记 token 材料），同 home 已有活实例拒启 exit 3 且绝不杀既有进程，优雅退出释放锁，陈旧锁自动回收——v33 审计 P0-C 六条契约（临时端口/loopback 强制/env 高熵 token 全路由/优雅关闭/不误杀/单实例）全闭环；②kernel LoopToolGate 执行前动作门（拒绝→[action gate] 理由成工具结果，模型可见可换路；ALLOW 照走审批；onGate 可观测；重复拒绝计入 idle）+生产 opt-in：config gate:{enabled,tau} 默认 OFF——agent/gate.ts 条件化策略为实验与生产同一实现（配对≥10 双向覆写/类型≥10 回退/无证据放行/拒绝不推进序列态），轨迹三遥测事件（gate.enabled/consulted/summary）供生产 A/B 读取——v0.24 全弧 66 次真实模型运行的交付形态；③v0.29 长时运行压测仪器（scripts/longrun-soak.mts：孪生对照×5 注入崩溃×每百步 checkpoint，状态漂移/重复执行/账本损坏/预算耗尽四类故障全过）+checkpoint 恢复游标契约（重复执行陷阱实锤：朴素重放置信度漂移 0.8055 vs 0.8571，state.version 即现成游标）

## [0.23.34] - 2026-10-15

P0 安全硬化+外部可验证性（v33 审计路线 v0.23.34/v0.27/v0.28 三段汇收）：①Web XSS 残留 sink 全关（loadReplay goal/team/分组头/fs 错误/sparkline 等 9 处改 esc() 转义+page-xss 通用扫描测试守门）与非对象工具参数硬化（"str"/null/数组/数字不再穿透 sanitizeToolCalls）；②Sandbox 2.1 对抗测试套件——DNS-rebinding 相似主机、子域通配边界、URL userinfo/fragment 欺骗、路径穿越、异盘符、跨主体秘密、引用格式伪造、撤销令牌重放、授予混淆，九种真实攻击载荷全被阻；③Desktop 宿主桥：desktop-host 入口（OS 分配临时端口+每次启动高熵 token+优雅关闭，不抢占 7788）、EventEnvelope 事件信封流（runId/per-run seq/断线重放）、只读 /api/diff（git status+stat）、artifact.created 交付物流、stateObject chatProvider 只读字段；④研究可复现性打包器——自包含 JSON 含数据集指纹（sha256）/代码版本/逐种子原始结果/完整实验配置/复现指引，真实运行 6 种子 world_model 6/6 晋升（符号检验 p=0.0156）

## [0.23.33] - 2026-10-08

毒物控制+报错会话不散绑（用户两次实锤复现 2026-10-08）：坏参工具调用零死刑（空串/截断 JSON arguments 不执行+明确重发指引，进 transcript 前消毒为 {}，回放同消毒——一次模型格式失误不再被 provider 400 杀死整个会话）；runAgentTask 抛错携带 sessionId、TUI 报错后绑回会话（/export 立即可用、下一任务续写同一 rollout 而非静默分叉），latestSession 空前缀=真·mtime 最新

## [0.23.32] - 2026-10-08

Web 工作台 UX 三主件（升级包 03 专项）：Turn 卡（final 事件五段汇总卡：请求/计划步数/动作数/验证工具数/回答轮数，全部来自视图已跟踪量零新解析）；Context Dock（右栏五 tab：详情/文件/预览+证据（/api/cognitive 认知谱系结构化事实行）/日志（会话工具日志尾 50 条））；Cognitive HUD（顶栏 #hud-chip：操作相位+验证计数+恢复计数，per-run 重臂，空闲隐藏，绝不显示思考全文）；内核弱模型增强（并行会话轮：headstone 墓碑+repeat-call 去重）随版

## [0.23.31] - 2026-10-07

0.26-0.28 三线齐进：反例生成（holdout 中"全步在场但乱序"的形状=真实反例，去重封顶回填 SkillSpecV2.counterexamples）；Transfer OS 2.0（toSkillIR 抽象动词 IR+ENVIRONMENT_IR 五环境三面映射+transferReadiness 迁移就绪判定，缺动词逐个具名）；Sandbox 2.0（egress 允许表+mount 策略+SecretBroker：引用全场、值仅活授予下可解、redact 洗转录）

## [0.23.30] - 2026-10-07

0.24 研究里程碑：Prediction-to-Action 三臂仪器跨环境证据（训练臂全环境胜空白臂；判别力随动作词表丰富度上升，harmonyos 0.705-0.966）；认知账本 2.0（五新事件类+beliefVersion+descendants=可回放认知 DAG）；Skill 2.0 schema（扩展型六要素，诚实适配器）；泛化实验室首析（0.39 拒绝=触发/前置条件轴主导，修复方向=前置条件挖掘+技能族，非降门槛）；Web 7788 事实地图+运行八态机（规划/验证/恢复/完成/失败可见化）

## [0.23.29] - 2026-10-07

学习 OS 真实数据里程碑（升级包阶段 C 验收）：registerWorldModelTarget（replayIntoWorldModel 训练臂 + 只预测记分器双臂评估，训练集按契约随行）；首个真实学习周期（scripts/real-learning-cycle.mts，555 条真实轨迹种子分割 179/77）——world_model 晋升（Brier 0.118 vs 空白 0.862，2280 未见 holdout 步 86.3% 相对校准改进），skill 诚实拒绝（0.39<0.6，挖掘不泛化）；多种子仪器（real-cycle-multiseed.mts）5/5 种子全晋升（均值 0.871/最小 0.858，符号检验 p=0.031）——分割鲁棒非运气；账本开始积累真实事件

## [0.23.28] - 2026-10-06

评测四层分层（internal/public 只读摄取/real-user/hidden evaluator 独写——「自进化绝不写 Hidden」从文档愿望变成机器门，训练料污染逐项点名）；首个真实学习目标：registerSkillTarget 把技能挖掘器接进学习目标注册表六要素（holdout 连续包含重放，小样本=拒绝）；轨迹记录器 finish() 排空契约（CI 两连挂根因：固定睡眠对慢盘不成立，改为可等待的确定性落盘保证）

## [0.23.27] - 2026-10-06

Cognitive OS 升级包（2026-10-05 pack）P0+P1 九件上线：认知账本（15 类认知事件只增记录+谱系链）、Prediction OS 三预测族统一（outcome/state-delta/edit 一记录形+广义 Brier+学习信号排行）、认知归因（观察 lift，低支持不报数）、学习目标注册表（六要素契约机器强制+model 栏 0.95 严格高于 memory 0.6）、统一评测 12 指标（未测=undefined 绝不补零）、Capability Broker（五资源类八字段令牌+拒认默认+RLM 零继承规则机械化）、Transfer 5×5 矩阵（12 动词抽象空间+重叠≠证据）、Evidence Ledger 统一谱系（canonical lineageId+轴显式可比性）、版本一致性机检（CHANGELOG/门面/简报/16 包全对齐才许发布）

## [0.23.26] - 2026-10-06

会话独立运行（对标 dsh 3080）：多会话真并行——每会话独立子进程/队列/审批/中断，输入区跟随当前会话；端口收复只驱逐自家族守护（extension serve 等不再被误杀）；侧栏各会话显示运行状态点

## [0.23.25] - 2026-10-06

浏览器扩展对话面板：侧栏直接和助手对话（你的 provider 当大脑，page_read/page_act 工具环当面执行留审计），桥守护 install 完即自动拉起；零配对装载即连；Code World Model 三传感器族生产接线（LSP 符号/诊断 + 浏览器观察 + 构建判定）

## [0.23.24] - 2026-10-05

七浏览器真装验证：Chrome/Edge/Brave/Opera/夸克/Firefox/BrowserOS 两连跑全绿；Firefox 走 Marionette 临时装载 + 演示页同源配对；MV3 主机权限边界如实上报，只读命令可重放

## [0.23.23] - 2026-10-04

更新体验：后台更新时 TUI 内轻提示（开始/完成），升级后首次启动显示一行更新简报——无弹窗但不再失联

## [0.23.22] - 2026-10-04

审计研究基建池全量：COG-MEA 长任务循环、版本化评测任务集（数据集指纹+种子+留出）、沙箱红队加固、WM-2 观测因果挖掘、Code World Model

## [0.23.21] - 2026-10-04

BrowserOS AI 浏览器包（第 15 包）+ ACP 服务器（BrowserOS 助手面板可直接驱动 hmh）+ flaky 根因修复

## [0.23.20] - 2026-10-04

认知消融三臂阶梯仪器（ablate --task --ladder3，支持 --difficulty=hard）

## [0.23.19] - 2026-10-04

能力 OS 首片：LSP 源信任 + sha256 钉扎（DevEco 本地 clangd 自动发现并钉扎，PATH 源一次性信任）

## [0.23.18] - 2026-10-04

群体循环远程吸收：absorb --from=<url>（协议墙+大小上限+免内容校验）

## [0.23.17] - 2026-10-04

12 周计划收官特性：DevEco 本地 LSP 服务器发现（官方 clangd 全链路）

## [0.23.16] - 2026-10-03

发布链三防线（private 包/依赖覆盖预检/板级兜底钉随版）；@hmharness/lsp 首发修复全新安装；KaihongOS 板级自动更新通道生效

## [0.23.15] - 2026-10-03

热修：补上 0.23.14 缺失的 lsp 依赖发布；发布预检加入依赖覆盖与 private 检查

## [0.23.14] - 2026-10-02

无垫片更新链（更新弹窗根因修复，node 直跑 npm-cli.js）；KaihongOS 板端随包安装器；长会话队列断路器与崩溃断点召回

## [0.14.10 – 0.23.14 之前] - 2026-09-17 至 2026-10-04

**补账说明**：这一区间的逐轮完整记录以 [docs/DEVLOG.md](docs/DEVLOG.md)（破案式开发日志）与 [docs/ROADMAP.md](docs/ROADMAP.md)（里程碑与终账）为权威——本节不回溯改写历史，只声明权威去处。区间要点：认知 OS 蓝图 M1-M12 全落地（环境协议/世界模型/目标/探索/RLM 工作区/五层记忆/技能编译/持续学习/自进化 2.0/多智能体/GeneralBench+ARC3/迁移实验室）、LSP 包与来源信任钉扎、沙箱红队、EVAL-IND 五件套、COG-MEA 闭环、Code World Model、五环境学习曲线、微调闭环收官。

## [0.14.9] - 2026-09-17

**双交互界面升级计划 M1–M5 全部落地**(对标 deepseek-harness Web 与 codex CLI,
DESIGNS.md W5–W14/T9–T20 定案齐备):
- **Web P0**(A1–A5):设置中心(provider CRUD,apiKey 只回传 hasKey+末4位)、
  `/` 命令面板、`@` 文件模糊搜索(工作区内/symlink 不跟随)、图片附件、
  Ctrl+Enter 注入当前轮、markdown/diff/工具 keyed 渲染、右栏 tab(详情/文件/预览)。
- **TUI P0**(B1–B6):Esc 中断、Ctrl+Enter 注入、`@` 搜索、`!` shell 前缀
  (走 run_command 同一门禁)、Ctrl+R 历史搜索、Ctrl+T 完整转录回放、Esc Esc 编辑并 fork。
- **TUI P1**(B7–B10):/compact /diff /new /fork /copy /plan /goal /usage /review
  命令族(TUI+REPL 全覆盖)、工具 cell(z 展开)、长输出自动 pager、流式 markdown 着色。
- **Web P1**(A6–A11):goal 栏+计划卡、子代理卡、权限预设卡片、交付物 chips、
  👍/👎 反馈(insights/explicit-feedback.jsonl)、dark/light/system 主题。
- **M5 P2**(B11–B14/A13–A15):/statusline 模板、Ctrl+G 外部编辑器、/keymap 重映射、
  轨迹时间线、会话全文搜索、open-in-app。
- **stale-daemon 诚实修复**:daemon 自报服务端版本(/api/state.daemonVersion),
  版本感知比对服务端而非 web.version 文件(文件可被 EADDRINUSE 死掉的 spawn 覆盖)。
- **readiness 修复**:skills 目录式布局(active/<name>/)被旧 .md 检查误判 →
  条件 5(version-provenance)解锁,**RL 门 5/6**。
- 255+2 测试全绿;零运行时依赖新增。

## [0.14.8] - 2026-09-17

- i18n 补 cmdResuming/cmdEvolveHint(TUI /resume 加载横幅与 /evolve 跳过提示);
- readiness provenance 接受目录式技能布局(修复后 RL 门条件 5 解锁)。

## [0.14.7] - 2026-09-16

- AWM(Agent Workflow Memory)从 fallback-only 改为 ADDITIVE:
  `workflowProposals` 与 per-mistake 反思提案合并(簇≥5 才追加);
- 首个晋升工作流 `hmharness-file-read-reply-workflow`(train 68.5%,≥0.6 地板),
  第二个技能候选晋升金丝雀(harmony-hap-page-registry-build-artifact-crosscheck,
  holdout 71%);
- 批跑器持续产轨迹(1013/1000,RL 门条件 1 达成)。

## [0.14.6] - 2026-09-15

**V3 第四切片:Pipeline Architecture 阶段**(ADR-0009,蓝图 V3 DoD 链
Planner→Architecture→Coder 的缺失环节):
- **architect 角色**(roles.ts):charter=结构决策(模块边界/数据流/接口契约/
  技术取舍/风险,编号决策+rationale+blast radius,标最险一项),不执行不写码。
- **pipeline 六阶段**:plan→**architect**→code→test→review→judge;code 的
  directive 携带 plan+architecture 双上下文。
- 团队七角色(原六+architect);pipeline 测试+断言更新;230+2 绿。

## [0.14.5] - 2026-09-15

**实验报告 per-case 结果持久化**(day-56):ExperimentArm 增 results 数组
(逐案例 pass/tokens)——聚合数回答不了"哪个案例翻转"。首份 per-case 报告
定位:双臂同挂全部 15 个对抗/围栏案例(**该 bench 模型对这类 exactness 无能为力,
与技能无关**);-1 净差=易案例运行间噪声(丢 train-regex-hex/train-x-6,得
train-exact-cn)。诚实结论:对抗集对当前模型是"不可教"区,技能可见的提升
只能在"可教"失败类上发生。

## [0.14.4] - 2026-09-15

**围栏约定落地**(day-54/55,杠杆验证→仪器→技能闭环):裸探测证明
模型在代码围栏内逐字保留字面量(prose 中则 prettify)。①bench matchCase 改为
围栏感知(fenceInner:断言围栏内内容,容忍围栏标记尾随空格)——测试 +2;②技能
草稿改为教围栏约定("fence first, paste verbatim");③+5 围栏对抗案例
(train=45)。**首个非零 diff**:control 29/45 vs treatment 28/45(-2.2%,p=0.83,
仍 needs-data)——双臂首次真实分化(方向为负,诚实记录)。

## [0.14.3] - 2026-09-15

**--cases 解析 off-by-one 修复**(day-51,飞轮第三仪器缺陷):
`slice(9)` 比 `--cases=`(8 字符)多切一位,`--cases=30` 解析成 `0`→回退 12——大 n
实验从未真正跑过请求的案例数。修=按字面长度切。30 案例 n 下重跑:
control 29/30 vs treatment 29/30(tokens 396→416 注入可见),p=1.0,诚实 needs-data;
训练集扩至 30(再 +20 确定性案例);双形态草稿规范化(drafts/<n>.md +
draft/<n>/SKILL.md);周度金丝雀五连 needs-data。

## [0.14.2] - 2026-09-15

**实验仪器第二缺陷修复**(day-50):非 tools 案例路径不注入 skills prompt——
makeCaseRunner 的 chat 直呼只带 user 消息,一切 skill 候选对 reply-exact 类案例
测不到(control tokens 恒 268=零信息)。修=skillsPrompt 非空时前置 system 消息。
修复后重跑 cand_mu1k65n7:treatment tokens 236≠268(技能被真正看到),双臂 9/10、
p=1.0、诚实 needs-data——**90% 天花板上 10 点提升需 n≈69/arm**(agent 用真
verdictFor 无 LLM 计算给出),训练集扩容是下一解锁项。测试 230+2 绿。

## [0.14.1] - 2026-09-15

**首个完整实验暴露的两处门禁缺陷修复**(day-49 SELFFEED,当日闭环):

- **skill 目标 treatment 注入真内容**(evolution/skillpayload.ts):payload=技能名,arm
  现在加载 drafts/<name>.md(其次 skills/<name>.md)注入 markdown 本体——旧实现注入
  裸名字串(+34 tokens),"测的是仪器不是技能"。测试 +2。
- **训练集扩到 10 个非 holdout 案例**(scripts 侧 +8 train cases):旧训练集只有 2 个
  < MIN_ARM_N=8,z 检验结构性永远 needs-data、晋升门不可达。
- **M9 全链路端到端首通**:注册(skill 候选 verify-before-claim)→内容注入(双臂 tokens
  268 vs 254 证实不同)→双臂 9/10 vs 9/10→z 检验 p=1.0→**诚实 needs-data 判定落盘**
  (技能无可测提升=真结果,非机器故障)。
- 测试 230+2 绿。

## [0.14.0] - 2026-09-14

**SELFFEED 月 2 基础（30 天复盘修订落地）**：

- **`hmh label` 人工奖励标注通道**(evolution/labels.ts):`hmh label <session-id> <1-5> [note]`
  写入 evolution/reward-human-labels.jsonl(按会话去重,首标生效);`hmh label list`
  从洞察流挑未标注会话。readiness 的 reward-human-correlation 条件(需 100 条)首次有
  写入路径——真机链路验证(1/100)。测试 +2。
- **workflows 版本化激活**:AWM 归纳的 `*-workflow` 技能晋升时同时落
  evolution/workflows/<name>.json(版本=train 通过率,含 md)——readiness 第五条件扫描的
  目录此前永远为空,结构性不可满足;现在随 workflow 晋升自然解锁。
- (0.13.4/0.13.5 条目并入:doctor sdk-version 错误码签名 + DevEco 发现单实现 resolve.ts
  7→1 + knowledge refresh 接线,见各 commit message)
- 测试 226+2 全绿。

## [0.13.3] - 2026-09-13

**bench 历史留档**(day-20 SELFFEED 发现的观测缺口):`runBench` 每次运行把
判定记录(total/passed/passRate/逐案例明细)写入 `evolution/benches/<ts>.json`
——此前该目录只有 readiness 在读没有任何人写,RL 门的"评估回归套件稳定"条件
**永远无法满足**。首条历史已落盘(26 案例 14 过 0.54);两次运行后 readiness
的稳定性条件即可判定。
SELFFEED 第 20 天:任务 14 bench 逐案例判定——24+2 案例 13 过(54%),确认
config 无 minPassRate 键(默认 0.6 生效);agent 建议的留档缺口当日修复。

## [0.13.2] - 2026-09-13

**Emulator 路径可发现性修复**(day-18 SELFFEED 真发现):emulatorExe 与 hdc 同病
——默认 `C:\DevEco-Studio` 在标准安装上不存在,agent 被迫伪造 junction 才能起
模拟器。修=同一探测链(HM_DEVECO_HOME → Program Files Huawei → 旧默认),
无环境变量真机验证:harmony_emulator_list 直接列出 Pura 90 部署态。
SELFFEED 第 18 天:任务池 17 全流程 **9 步全 PASS**(脚手架 22 文件/三页路由
接线/构建 8.3s/模拟器起/签名/装机/启动/EntryAbility onCreate 断言/清理)+
uitest 导航证明(Index→A→B→C)+截图。

## [0.13.0] - 2026-09-13

**晋升质量地板**(day-16 元审计第二发现):旧门只要求"相对基线无回归"——基线
本身很弱时(如 25%),候选 25% 无回归也能晋升。修=绝对质量下限:候选 train
通过率必须 ≥ `evolution.minPassRate`(config.json 可配,默认 0.6),否则拒绝
并写明"对弱基线无回归不算够好";晋升理由带 `floor ≥N%` 供证据页审计。
测试 +2(弱基线 0.5 被地板拒绝/0.4 覆盖放行 0.75);全套 222+3 绿。

## [0.12.0] - 2026-09-13

**V3 Release 切片(ADR-0008)**——裁决通过的产物才配版本号 + 状态备份覆盖 V2 资产:

- **pipeline release 联动**:judge 最终 PASS 后自动执行 M8 动作——projectFor
  (workspace)→attachRun→checkpointProject(label=pipeline id)→releaseProject
  (version 钉住检查点);FAIL/budget 永不触发(无裁决无版本)。release 是
  簿记动作:绑定失败记入 stages,永不推翻 PASS 裁决。report 新增 release
  tick(projectId/version/checkpointId)。CLI:`hmh pipeline --release=<ver>
  [--notes=]`,输出绑定行。
- **state backup 覆盖 V2 资产**:STATE_ITEMS 停留在 0.6 时代——projects/
  (M8 决策日志+检查点引用)与 runs/(M1 轨迹=dataset 源头+readiness 证据,
  均不可再生)入默认集;pipelines/(阶段报告,可再生)随 --full。一次 home
  损坏不再丢 V2 证据链。
- **checkpoint copy fallback 加源/目标重叠守卫**(workspace==home 退化场景
  的 EINVAL → 清晰报错)。
- 测试 +1(PASS 绑定检查点/FAIL 永不释放);全套 219+2 绿。

## [0.11.0] - 2026-09-13

**V3 第二切片(ADR-0007)**——Device Gate:模拟器证据接入流水线:

- **pipeline deviceGate 选项**:test 阶段后(含每轮修复后)执行四步设备验证
  (install/launch/log-marker/uninstall-cleanup,复用 M6 的 runDeviceTest),
  结果记为 'device' stage 并进 judge 证据摘要。**零模型轮次**——纯命令执行,
  四步各带 execFile 超时(120s/30s/轮询 6s/60s),无失控路径。
- **失败语义**:任一步 FAIL 对 judge 可见(`[device #1] FAIL install: ...`),
  但**裁决权在 judge**——设备未连接≠代码错误,机械层只负责让证据可见
  (测试钉住:judge 指令含 device 证据,judge 仍可依全量证据自由裁决)。
- **TDZ 教训**:runDeviceGate 定义在 try 块之后而调用在块内 →
  ReferenceError(调试脚本 5 分钟定位);辅助函数先于使用点定义。
- CLI:`hmh pipeline --device=<hdc> --hap= --bundle= [--ability=] [--target=]
  [--expect-log=]`;domain-harmony 导出补 DeviceTestOptions 类型。
- 测试 +2(device gate 零轮次通过/失败步骤对 judge 可见且裁决权在 judge)。

## [0.10.0] - 2026-09-13

**V3 首切片(ADR-0006,蓝图 M12 方向)**——Pipeline Runtime:六角色流水线编排:

- **agent/pipeline.ts**:plan→code→test→review→judge 五阶段,每阶段一次带
  M7 角色契约的 runLoop;judge 契约的 `VERDICT: PASS|FAIL` 行是**唯一阶段门**;
  FAIL 且未达上限 → reviewer/judge 的问题清单回灌 repairer → test/review 重
  跑(修复循环,默认 2 次)。**机械断言先于 LLM judge**(M2 证据阶梯顺序用于
  编排层):mechanicalGate(工具错误/contains/not-contains)全绿直接 PASS。
- **预算纪律(真机冒烟驱动的修复)**:runLoop 的 maxTurns 只是软提示——首
  次冒烟 review 阶段烧了 47 轮 150 工具打穿总预算,judge 没跑。修=阶段内
  硬阀 maxTotalTurns(钳到剩余预算)+空闲检测收紧(plan 3/其余 4),单阶段
  无法再吃光整条流水线。超预算以 status='budget' 诚实收场,finalVerdict=
  none(无裁决优于编造裁决)。
- **全程留痕**:每阶段 report 落 HMH_HOME/pipelines/<id>/stage-*.json + 汇总
  pipeline.report.json;各阶段 runLoop 自动产生 M1 轨迹。真机冒烟:五阶段
  23 轮完成,judge 引用实际文件内容(module.json5 mainElement/AppScope
  bundleName)且诚实标注未复核项。
- CLI:`hmh pipeline "<task>" [--repairs=N] [--turns=N]`。
- 测试 +5(verdict 解析/机械门/快乐路径/修复循环到顶/预算截断)。

## [0.9.0] - 2026-09-13

**V2 蓝图 P1/P3 收官(M10+M11)**——Trajectory Dataset + Shadow Router + RL 前置门
(ADR-0004/0005)。至此蓝图 M0-M11 全部闭合:

- **M10a Dataset 管线(evolution/dataset.ts)**:runs/ 轨迹 → filter(兼容 M1
  recorder 嵌套 schema 与扁平形态)→ dedupe(task+outcome+turns+tools 指纹,
  重复失败轮只留一条)→ label → reward(**可解释映射**:ok 从 1.0 起每 10% 工具
  失败率扣 0.1(扣减封顶 0.6),非 ok 封顶 0.3,llmJudge 证据等级 ≥5 永不超
  0.7——与 M2 硬顶一致)→ 版本化落盘(manifest 含扫描窗口/过滤指纹/切分种子/
  reward 直方图)→ 确定性 8:2 train/eval 切分。**导出即脱敏**(redactSecrets
  全量过一遍,evidence 页教训)。CLI:`hmh dataset build|list|show`。真机:
  43 轨迹 → 19 样本(15/4)。
- **M10b Shadow Model Router(kernel/router.ts)**:extractFeatures(complexity
  启发式/语言/domain/expectedContext)+routeDecision 纯函数**建议**——不改
  变现有静态路由;runner 每次 run 记录 routing.outcome(任务特征+实际路由+
  建议路由+运行结果回填)到 evolution/routing.jsonl。**影子先行,门禁切换**
  (与 M9 同纪律:统计显著前建议不接流)。CLI:`hmh route`。
- **M11 RL 前置门(evolution/readiness.ts)**:六条件从真实磁盘证据逐条测量
  (≥1000 高质量轨迹/≥100 bench 任务/reward-人工相关性标注/评估回归套件
  稳定/版本可追溯/offline eval+holdout),任何条件不满足即 **optimize-first**
  并点名应做的优化杠杆(data-collection/bench-expansion/reward-calibration/
  eval-suite-stabilization)。**无任何强制进入 RL 的开关**——蓝图红线无绕行。
  CLI:`hmh readiness`。真机:20/1000 轨迹 → optimize-first(data-collection)。
- 测试 +11(dataset 4:reward 映射/确定性切分/过滤去重/脱敏导出;router 3:
  特征提取/建议纯函数/记录统计 n≥8 地板;readiness 3:空仓/全满足/回归阻塞;
  redact 1)。全套 211+2 绿。
- SELFFEED 第 12 天:SelfFeed1 设备端到端(模拟器 install/launch/响应验证)。

## [0.8.4] - 2026-09-13

**V2 蓝图 P1 第二批(M8+M9)**——Project Runtime + Evolution 泛化(ADR-0002/0003 先行):

- **M8 Project Runtime(agent/project.ts)**:Project 实体(状态机 created→active→
  paused→completed→archived,白名单校验)+ 检查点 + 决策日志 + 运行续接 + 发布钉住。
  **检查点=git plumbing 快照**:临时索引(GIT_INDEX_FILE)+read-tree+add -A+
  write-tree,对象落 .git/objects,**用户的索引/引用/分支/工作树零接触**(无需
  commit 即可打点;真机冒烟:hmharness 脏树 191 文件快照,前后 git status 逐字节
  相同);非 git 工作区降级目录拷贝。**恢复=物化沙箱副本**(git archive+tar 到
  sandbox 会话),代码里不存在任何能重置用户工作区的路径。运行续接复用 0.8.2
  rollout append(attachRun/resumeBundle);interrupt=记录+置 paused。CLI:
  `hmh project status|checkpoint|restore|pause|resume|complete|archive|release`。
- **M9 Evolution V2 泛化(evolution/candidates.ts)**:七类候选
  (prompt/skill/context/tool_policy/model_router/workflow/harness)注册表
  (注册即毒检)+ Control/Treatment 双臂实验 runner(ArmRunner 注入式,holdout
  排除)+ 双比例双侧 z 检验(A&S 26.2.17 CDF;每臂<8 needs-data,p<0.05 且
  diff≥+10% 才 promote-eligible,显著负向 reject——与 impact.ts 口径一致)+
  **带门禁的晋升状态机**:无 promote-eligible 报告不晋升、激活前必写 previous
  指针、agent 来源的 prompt/harness 候选需 `--human` 显式人工标记(生产提示词
  不可被生产代理自改)、skill 目标仍走 promoteSkill 金丝雀通道。CLI:
  `hmh experiment list|show|run|promote|rollback`。诚实边界:context/router
  等目标的运行时注入点属 M10,active 登记簿先行。
- ADR-0002/0003 落 docs/adr/;agent 新增 @hmharness/sandbox 依赖(M8 物化)。
- 测试 +10(candidates 5:统计/注册毒检/实验/晋升门禁/回滚;project 5:生命
  周期/find-or-create/git 快照零接触+物化字节比对/拷贝降级/运行续接+release)。
- SELFFEED 第 11 天:SelfFeed1 双构建对比(增量缓存行为诊断:第二次构建
  CompileArkTS/PackageHap 全 UP-TO-DATE,.hap hash 不变;剩余 ~1.2s 是 hvigor
  固定会话成本;4 个任务因声明输出不存在每轮重跑)。evolve 被预算门第 4 次
  生产拦截(5/4,如实留痕,不绕过)。
- **安全修复(insights 密钥脱敏)**:GitHub Push Protection(GH013)拦截发现
  审计数据里有真实 API key——用户把密钥打进任务文本("新增 provider sk-…"),
  recordInsight 原样入库且 evidence 页公开发布。修=evolution/insights.ts 新增
  redactSecrets(sk-/ark-/ghp_/npm_ 四形态),写入路径强制脱敏+存量两处
  (HMH_HOME/insights.jsonl、evidence raw)原位清洗;**已泄露到聊天记录的
  tokenrouter/火山方舟密钥建议用户自行撤换**。

## [0.8.2] - 2026-09-13

- **会话恢复照搬 openai/codex 重设计**(用户指令"直接照搬开源框架 codex 的
  恢复历史会话实现方式",源码调研 openai/codex codex-rs/rollout + tui/resume_picker):
  - **rollout 存储(kernel/session.ts)**:新会话落
    `sessions/YYYY/MM/DD/<id>.jsonl`(codex precompute_new_rollout_path),
    首行 session_meta 带 git 分支(纯 fs 读 .git/HEAD,零依赖红线不破)与
    forkedFrom;旧平铺布局继续可列可恢复(codex legacy rollout 同等待遇)。
  - **Resume=append 语义**:`Session.resume()` 打开同一 rollout 追加而非
    每任务新建文件(codex RolloutRecorderParams::Resume);REPL/TUI/Web 的
    整段对话写同一个文件,`runAgentTask` 新增 sessionId 续写;/clear 开新
    线程;撕裂行尾守卫(codex ensure_rollout_is_newline_terminated)。
  - **listSessions**(codex get_threads 移植):MAX_SCAN_FILES=10000、
    25/页锚点游标分页(新文件中途出现不重页)、updated/created 双排序、
    cwd 过滤、64KB 单读头提取标题+meta(codex HEAD_RECORD_LIMIT 思路)。
  - **Codex 式选择器(cli/resume-picker.ts + TUI 全屏 modal)**:typeahead
    小写子串过滤(标题/id/目录/分支,Row::matches_query)、Filter[Cwd|All]×
    Sort[Updated|Created] 工具栏(Tab 循环焦点,←→ 切值即重载)、❯ 选中标记
    +反色高亮、底部两行快捷键+`pos/total·pct%` 进度、距底 5 行预取下一页
    (LOAD_NEAR_THRESHOLD)、查询无本地命中继续翻页搜索(SearchState::Active)、
    过期分页响应用 token 丢弃(request_token)。
  - **入口全覆盖**:bare `hmh resume`(TTY)= 启动即开选择器(codex
    `codex resume`)、`hmh resume --last` = 当前目录最新(codex --last)、
    `/resume` TUI modal、`/resume <prefix>` 直载、Web /api/sessions 改走
    kernel listSessions(+nextCursor/branch/createdAt 字段)。
- **M5 完成生产接线**:retrieveMemory 的最终选择现在由蓝图权重 ContextRanker
  驱动(旧打分→relevance,时间→recency,distilled→importance 0.8,cost=chars/4),
  RANK_WEIGHTS 从库+测试变成真实检索路径(memory 7/7 回归绿)。
- **SELFFEED 第 10 天**:工具链健康检查发现 **Windows 更新 KB5124114/KB5124108
  弄坏仓颉(cjpm)工具链**(hdc/hvigorw/ohpm 不受影响);完整基线快照+两条教训
  固化进记忆(轨迹只存 120 字符 preview,完整输出须当场固化;%ERRORLEVEL% 对
  崩溃进程撒谎,真实退出码要用 Start-Process -PassThru)。
- 测试 189+2 全绿(+13:kernel rollout/列表分页 5、picker 状态机 9、TUI modal
  2,更新旧 palette 断言 2);typecheck 净。
- evolution 以 **0.8.3** 上架(0.8.2 在一次被中断的发布里已带旧 kernel 依赖
  占位,0.8.3 仅修正依赖钉到 kernel 0.8.2,代码与 0.8.2 相同)。

## [0.8.1] - 2026-09-12

V2 P1 第一批(M5+M7 切片)+SELFFEED 第 9 天:

- **M5 ContextRanker(evolution/ranker.ts)**:蓝图固定权重
  (relevance .30/dependency .20/recency .15/importance .15/similarity .10/
  tokenCost -.10)导出为单一常量供 Evolution 后续优化;rankContext 成本按批
  归一+平手便宜优先;packContext 贪心装填 token 预算;classifyMemory 四类
  记忆(episodic/semantic/procedural/project)按条目形态分类。
- **M7 Agent Team 角色契约(agent/roles.ts)**:六个规范角色
  planner/coder/tester/reviewer/judge/repairer 各带职责契约(判定角色契约
  内嵌 M2 证据优先级:只认证据、自报不算、VERDICT 结尾);spawn_agent 的
  role 参数命中规范名时注入契约到子代理系统提示词,自由标签行为不变;
  角色成功率排行榜(已有)继续积累。
- **SELFFEED 第 9 天**:破坏 module.json5→harmony_schema_check **精确点名
  module.mainElement**(文件::路径+修复语义),恢复字段后复检转绿(闭环);
  预算门第二次拦截(5/4,如实留痕);状态备份完成。
- 测试 +5(ranker 3/roles 2),全套全绿。

## [0.8.0] - 2026-09-12

**V2 蓝图 P0 第二批(M2+M3+M4+M6)**——Evaluation/Sandbox/Capability/HarmonyBench:

- **新包 @hmharness/evaluation(M2)**:Evaluator 契约+证据阶梯(build=1…llmJudge=7,
  self-report=8);三评测器(text-assertion 五模式/command-exit execFile 硬证据/
  llm-judge **分数硬顶 0.7**——裁判单独通过永远不算满分);evaluateRun 从
  **轨迹记录**(outcome/工具完成率/错误观测)判定并把 judge.completed 回写
  进可审计记录;runBenchCase 让进化门与评测共享同一断言核心。
- **新包 @hmharness/sandbox(M3)**:隔离工作区(git 快照/恢复字节级/diff/
  destroy)+ 三权限层(READ_ONLY 拒执行拒写/WORKSPACE_WRITE/FULL_ACCESS);
  execFile 无 shell 字符串(shellgate 教义);恢复=reset --hard+clean 仅在
  沙箱仓库内(ADR-0001 边界)。
- **Capability 清单层(M4,agent/capability.ts)**:全部注册工具投影为
  manifest(id/risk/permissions/requiresApproval/network/sideEffects)+
  PolicyEngine(lockdown 拒绝一切 host/device/process 触达;revoke 覆盖一切
  模式)。声明层叠加在现有执法层(needsApproval/shellgate/DENY)之上。
- **HarmonyBench 3→26 案例(M6 第一批)**:scripts/bench-cases-v2.cjs 安装
  23 个离线可验证案例(确定性金丝雀/工具知识/领域知识/结构化输出纪律),
  全部 holdout——进化门预算不膨胀,构成晋升后复验语料。
- **新 CLI**:hmh eval(评测器面+案例统计)、hmh capability(清单面,--lockdown
  预览锁定模式判定)。
- **SELFFEED 第 8 天**:codelinter 诚实 0 缺陷;**预算门首次生产触发**
  (5/4 轮超限,当日循环如实跳过留痕)。
- 测试:evaluation 5/sandbox 4/capability 2 全绿。

# 更新日志(CHANGELOG)

发布范围:npm org [@hmharness](https://www.npmjs.com/org/hmharness)(`@hmh` scope 已被他人占用,
故以 @hmharness 发布——与仓库名一致)。八包有序依赖:kernel → evolution → domain-harmony
→ domain-ops → agent → web → cli → codexhost-bridge(用户的开源适配器,独立发版节奏)。

## [0.7.0] - 2026-09-12

**V2 蓝图第一阶段(M0+M1)——Trajectory 飞行记录仪**(依据 V2/V3 路线图与施工方案,
外部主张已经全网核实:MCP 2026-07-28 无状态核心/Tasks、OpenAI Agents SDK
Runtime-Sandbox 分离、Zed ACP、Microsoft Agent Lightning):

- **新包 @hmharness/observability(零依赖)**:类型化 RunEvent schema v1
  (22 种事件:run/context/model/tool/error/repair/judge/checkpoint 族)+
  append-only JSONL TrajectoryStore(`HMH_HOME/runs/<run-id>/trajectory.jsonl`
  + summary.json)+ TrajectoryRecorder(best-effort:存储故障永不杀任务,
  串行队列防 JSONL 行交错)。载荷只含摘要(截断的工具名/参数/结果状态),
  密钥永不进 trajectory(ADR-0001 规则 3)。
- **runner 自动接线**:每个任务自动留完整轨迹——run.created/started →
  context.assembled(system 提示词成本)→ model.responded(每轮)→
  tool.requested/approved/denied/completed → error.observed →
  run.completed/failed(带 turns/tools/tokens/outcome)。无需调用方改动。
- **`hmh replay [run-id]`**:裸命令列最近 20 个 run(✓/✗/… + 任务 + 轮次);
  带 id 渲染事件时间线(+偏移ms/图标/类型/载荷);`--json` 导出原始轨迹。
- **kernel LoopResult 增加 `reason`**(final/idle/turn-valve/token-valve/
  interrupted)——Trajectory outcome 的数据源,UI 也可用。
- **M0 工件**:`docs/adr/ADR-0001-runtime-boundaries.md`(Runtime/Capability/
  Sandbox/Observability 四层所有权,采纳已验证的 Agents SDK 分离原则)+
  `docs/architecture/inventory.md`(现有资产盘点:蓝图里被低估的部分——技能
  五态/canary A/B/deny-first/审批分级均已在 0.6.8 存在;真实缺口=M1 Trajectory
  ←本次、M2 Evaluator、M3 Sandbox、M4 Capability、M6 HarmonyBench 规模化)。
  基线 tag `v2-foundation-baseline` 指向 0.6.8。
- 发布链九包:kernel → **observability** → evolution → …;测试 155→160
  (+4 store/recorder/schema +1 runner 接线:provider 失败仍留完整轨迹)。

## [0.6.8] - 2026-09-11

运行时稳定性修复(用户实测日志驱动:反复 `TypeError: terminated`,任务中断、只能
手打"继续"):

- **`TypeError: terminated` 归入可重试(核心)**:这是 undici 在 socket 被中途
  掐断时的报错(网关切长流/代理重置/服务重启)——旧重试正则
  (`abort|fetch failed|ECONN|...`)不含它,于是被当"永久错误"直接抛出,**任务
  当场死亡**。现在 transient 分类覆盖 `terminated|other side closed|
  premature close|UND_ERR|EPIPE|no response body` 等,断流自动重试。
- **重试前发 reset 信号,半截输出不再重复**:断流时已有部分文字上屏,直接重试
  会出现"半句话 + 完整答案"两份。新增 `DeltaKind 'reset'`:内核在重试前通
  知前端丢弃本轮流式块——TUI 的流追加器带 `drop()` 移除该 entry,Web 的
  say/think 块带 `discard()` 移除 DOM 节点。测试验证 deltas 序列为
  `[text 半句, reset, text 完整答案]`。
- **错误信息可读化**:不再抛裸 undici 错,改为
  `provider: failed after N attempts (url): ... - 连接被中途切断(网关丢弃长流
  或代理重置)` / `- 提供商停止发送数据(空闲超时)` / `- 端点不可达(网络/DNS)`。
- **consumeStream 清理修复**:空闲守卫胜出时 `reader.read()` 仍挂起,
  `releaseLock()` 会抛 "Cannot release a readable stream reader..." **掩盖真
  实错误**;改为先 `reader.cancel()` 再释放,并对空 body 明确报错(原先
  `res.body!` 非空断言会在网关异常时空指针)。
- **MCP 传输失败可读化 + 重试一次**:死掉/重启中的 MCP 服务器原先把裸
  `TypeError: fetch failed` 直接当工具结果返回给模型;现在重试一次并注明
  "MCP server 不可达或连接被切断"。
- **附带真实 bug(MCP 审计日志竞态)**:`mcp-server.ts` 未知工具分支
  `void logCall(...)` 不等待就回响应,导致 `insights/mcp-calls.jsonl` 的拒绝
  记录**时有时无**(实测 8 次跑 2 次缺失)。审计日志必须"先落盘再可见",
  改为 log-then-reply。修后 8/8 稳定。
- **重试策略可配置**:`ChatOptions.retry{attempts,baseMs}`(默认 6 次/3s 指数
  退避),供调用方与测试使用。
- 测试:+4 断流韧性(本地假服务器模拟 socket destroy → 断言重试与 reset 顺序)、
  不可达端点报错可读性、非流式回归。

## [0.6.7] - 2026-09-11

外部审核(全部指控经可执行复现核实)+ 全网方案调研(Codex 三层沙箱模型、
CVE 已登记的 allowlist 绕过手法、DGM/AlphaEvolve 安全共识、MDN Retry-After
规范)后的安全与诚实修复批次:

- **死代码工具注册(审核 Critical #1)**:web_search/web_fetch/browser_open/
  desktop_screenshot/click/type/ssh_run 定义了但从未进 baseTools——README
  宣称的"网络原生+桌面自动化"运行时不存在。全部注册,宣称成真。
- **edit_file 审批分级(审核 Critical #2,采 Codex workspace-write 模型)**:
  工作区内免审批;**HMH_HOME 永远审批**(config.json 能改写审批策略本身,
  无门=一枪拆掉整个审批体系);工作区外审批;无 ctx 时失败关闭。kernel
  的 needsApproval 签名加可选 ctx 参数。
- **代码级自进化默认关闭(审核 Critical #3,采 DGM 论文"unsafe by default"
  共识)**:`evolution.autoPatch=true` 显式开启才运行补丁循环;**拒绝在脏
  工作树上运行**(旧版 git stash 吞掉用户未提交工作且从不 pop);revert
  路径不再 `reset --hard`(main 上的硬重置正是毁工作的操作);修
  harmony_devices→devices.ts 幽灵映射(该文件不存在,工具从未被提议)。
- **SSH 门禁重写(kernel 新增 shellgate,双端共用)**:裸探测快速通道=
  白名单动词+纯参数+**零 shell 元字符**;`find -delete`/`echo $(touch)`/
  `>&`/`date -s` 等已登记绕过类(GHSA-cv3g-hj65-pcfh 等)全部阻断;修
  TUI ssh_run 正则空分支死代码(`|>||` 匹配一切→所有探测都弹卡)。
- **Retry-After 规范解析(MDN)**:只认 delta-seconds/HTTP-date 两种合法
  格式,clamp ≤120s;**不再读 x-ratelimit-reset**(野外是 epoch 时间戳,
  旧解析得 1.7e12ms 溢出 setTimeout→立即重试风暴)。
- **token 阀 usage 兜底**:不报 usage 的网关上 50M 阀原先恒计 0(失控循环
  无停点)——现按 chars/4 本地估算计入。
- **matchesRule 全段 `..` 阻断**:边界检查漏掉
  `node scripts/sub/../../evil.js`(首个差异段不是 ..)。
- **诚实三修**:证据页 bench 用例计数 `.task`(原先 .txt/.json 恒显示 0,
  违反导出器自己的"不静默零填充"规则);SELFFEED 预算键双拼写兼容
  (cyclesPerDay 文档键原先完全不生效)且 token 上限真正执行(按日累计
  estTokens 门);publish-preflight 挂 typecheck+单测(原先只查构建新鲜
  度,"能编译"≠"能发布")。
- 测试:shellgate 14 条载荷(全部审核绕过手法)、edit_file 分级 5 断言、
  matchesRule 嵌套穿越、Retry-After 解析。

## [0.6.6] - 2026-09-11

- **Codex 桌面版式极简交互(cli/tui.ts + web)**:发送/停止合一,队列全可视化,
  移除特殊语法:
  - **Web**:发送按钮三态——空闲+空输入=「运行」;有文字=「发送」(运行中发送
    自动排队);**运行中+空输入=红色「⏹ 停止」**(点击打断当前任务,排队任务
    继续)。输入框上方新增**队列栏**:每个排队任务一行(序号+文本+✕ 单独移除),
    底部「清空队列」,SSE 实时刷新,页面中途刷新也能恢复队列与运行状态;
  - **TUI**:同一个 Enter 键承担两个角色——有文字=发送(运行中自动排队),
    **空行 Enter=停止当前任务**(等价于 Web 的停止按钮)。移除 `!` 前缀插队
    与 `/queue skip`(被空行 Enter 取代);运行中提示行实时显示
    `运行中 · 空行回车=停止 · 新输入=排队(N)`;
  - **Web 新端点**:`POST /api/interrupt`(打断当前任务)、`GET/DELETE /api/queue`
    (查看/清空,`?i=N` 单独移除);
  - **server 队列执行重构**:原 finally 块里的续跑代码是主执行逻辑的劣化拷贝
    (缺 onLine/onApproval、事件名不一致),合并为单一 `runOne + pump` 执行路径,
    排队任务与直接任务走完全相同的事件管线。
- **视觉链修复(kernel + agent + domain-harmony)**:`routing.vision` 指向纯文本
  模型时,HTTP 200 返回"我无法查看图片"曾被视为正常描述,UI 回归把视觉故障
  误判成产品缺陷(假阴性 FAIL)。现在:provider 支持 `supportsVision: false`
  标记会被跳过;视觉链(routing.vision → vision 块 → visionFallbacks)逐个
  降级,拒绝性回复(`isVisionRefusal`)按供应商失败处理;see_image 与 UI 回归
  共用链式降级;全部失明时结果标记 `visionUnavailable`,不再给出 UI 判定。
- **测试**:新增 vision 链降级测试、UI 回归注入测试(visionCall 测试缝);
  loop-budget 测试夹具补 `type: 'function'`。

## [0.6.5] - 2026-09-11

- **Web 侧边栏按项目分组**:会话列表按工作区(cwd)分组,当前工作区置顶,
  其余项目各一个可折叠分组;**TUI /resume 完整会话恢复**:从只显示首行改为
  渲染整个会话窗口(尾部 80 条+省略说明)。

## [0.6.4] - 2026-09-11

- **守护进程版本感知自动重启**:常驻 web 守护进程是启动时代码的快照,曾导致
  "最新功能一个都没有"。web.version 记录守护进程版本,ensureWebDaemon 对比
  CLI 版本,陈旧即自动驱逐重启。

## [0.6.3] - 2026-09-11

- **身份锚定**:系统提示词末尾重复身份声明(recency bias),防止底座模型的
  内置身份(如"我是 Agnes")覆盖 hmh 身份;**trivial 任务降级**:打招呼/
  自我介绍类任务跳过记忆/技能/洞察注入,不再为一句问候付出 4K tokens。

## [0.6.2] - 2026-09-11

- **任务打断+插队初版**(0.6.6 已简化为发送/停止合一):Esc 打断、`!` 前缀
  插队、`/queue` 命令组。

## [0.6.1] - 2026-09-11

- **TUI 任务排队(cli/tui.ts)**:AI 运行时输入框**始终可打字**，Enter 提交的
  新任务自动排队(不并发、不拒绝)，当前任务完成后自动启动下一个。斜杠命令
  仍然立即执行。排队时显示 `📋 queued: "..." (N waiting)`。
- **Web 任务排队(web/server.ts)**:运行时 POST /api/task 从 **409 拒绝**改为
  **200 接受并排队**，当前任务完成后自动启动下一个排队任务。SSE 广播排队
  事件(queued/busy with fromQueue)。

## [0.6.0] - 2026-09-11

- **Codex 式无限执行 + 网络韧性(架构变更)**:
  - **去掉轮数上限**:默认无 turn cap,循环跑到模型给出最终答案为止(Codex
    fire-and-forget 哲学——丢任务进去,跑到完再收结果);
  - **空闲检测替代轮数上限**:连续 15 轮没有任何成功的工具调用才判定为"卡住"
    并停止——不是数轮数,而是看agent是否还在有效工作;
  - **Provider 指数退避重试**:从 2 次线性重试升级到 6 次指数退避(2s→4s→8s→
    16s→30s→30s + 随机抖动),429 尊重 Retry-After 头,网络中断(ECONNRESET/
    EAI_AGAIN/socket hang up)自动重试——**网络抖动和 API 限流不再杀死长任务**;
  - Token 安全阀从 10M 提升到 50M(足够几天连续运行);
  - 软检查点提示改为"没有轮数限制,工作到做完为止"。

## [0.5.5] - 2026-09-11

- **自动续跑(kernel/loop.ts)**:轮数上限从"硬停"改为"软检查点"——模型到达
  自适应轮数时收到"continue if not done"提示,如果还在调工具就**自动继续**,
  直到给出最终答案。硬安全阀:总轮数 5x 软上限(封顶 400)或总 token 10M。
  **长任务体验从"25轮停→手动继续"变为"丢进去跑到完"**。

## [0.5.4] - 2026-09-11

- **修复 25 轮自动停止的硬上限(kernel/loop.ts)**:maxTurns 从固定 25 改为
  **随模型上下文窗口自适应**(25~80 轮)——131K 窗口 40 轮,Claude 200K 62 轮,
  Gemini 1M 80 轮。上下文预算系统本身工作正常(用户的 950K token 会话在压缩
  管理下持续运行),瓶颈是轮数上限而非上下文。turn 耗尽消息改为可操作指引。

## [0.5.3] - 2026-09-10

- **evidence 页外推性声明**(scripts/export-evidence.cjs):黄色声明"当前数据全部
  来自自设任务,外推性未验证,待第一批外部用户数据验证"。
- **approved-rules 安全修复**(agent/runner.ts):结构化匹配替代字符串前缀——
  解析规则为 args 对象逐 key 匹配,字符串值前缀匹配但扩展部分检查 `..` 路径
  穿越(附回归测试)。
- **系统提示词 token 计数**(agent/runner.ts):每次任务输出
  `[prompt] system: N chars (~M tokens) · AGENTS.md: yes/no`。
- **预设契约冒烟测试**(scripts/preset-smoke.cjs):每厂商最小 API 调用验证
  endpoint/auth/model 三件套,退出码 1 为 CI 门。
- **雷达源新鲜度自检**(domain-ops/index.ts):扫描时检查源最新数据日期,
  >90 天标 `STALE: Nd old` 为 FAIL。
- **任务池外部信号注入器**(scripts/tasks-from-radar.cjs):雷达"值得关注"
  条目→验证任务→外部池 selffeed-tasks-ext.jsonl,打破自指适应度景观。

## [0.5.2] - 2026-09-10

- **修复 YOLO 模式形同虚设(agent/runner)**:根因是 `approvalAsk`(TUI 弹窗/
  Web 远程审批)无条件优先于 `yes` 标志——TUI 总是提供 `approvalAsk`,所以
  `/yolo` 开了弹窗照样弹。修复:`yes=true` 时跳过 `approvalAsk` 直接走
  自动批准门。这是三字符修复(`&& !opts.yes`)。附回归测试锁死。

## [0.5.1] - 2026-09-10

- **修复生态雷达"永远零新增"(domain-ops)**:根因是四个数据源已死(gitee releases
  停在 2020,github tags 停在 2024-01——OpenHarmony 已不用 releases/tags 发版)。
  源切换为 **GitHub commits API**(按 commit SHA diff),实测第二次扫描即检出
  16 条真实新增、捕捉到 OpenHarmony v7.0 Release/Beta 信号。

## [0.5.0] - 2026-09-09

- **系统提示词重写(agent/prompt.ts)**:新增 9 段工程指令(来源:Codex 开源 + DeepSeek
  Harness + hmh 自研)——持久执行、显式规划协议、并行工具调用提示、Git 工作区纪律、
  代码审查模式、分段执行、合理质疑、编辑纪律、AGENTS.md 发现。
- **edit_file 工具(agent/tools.ts)**:搜索替换替代 write_file 全量覆盖;唯一性校验
  拒绝非唯一匹配;不需审批(爆破范围限于声明的子串)。
- **AGENTS.md 被动发现(agent/runner.ts)**:从 cwd 向上扫描 AGENTS.md/CLAUDE.md/
  .cursorrules,命中自动注入 system prompt。
- **上下文预算收口信号(kernel/loop.ts)**:上下文使用量超 80% 时注入 "wrap up"
  system 消息(Codex token_budget_context + DeepSeek 80% pressure)。
- **审批持久化(agent/runner.ts)**:批准过的命令模式写入 HMH_HOME/approved-rules.json,
  后续同类命令自动放行(采纳 Codex .rules 模式)。

## [0.4.4] - 2026-09-09

- **TUI `/resume` 列出全部历史会话**(用户质询"为什么只有 8 个"):去掉
  任意"最近 N 个"上限——面板自带滚动窗+id 头前缀过滤,长列表无压力;预览
  改用 **64KB 头部窥读**(不整文件解析),实测 295 个会话全部构建预览仅
  53ms。顺带清除文本列表时代遗留的死 i18n 键。

## [0.4.3] - 2026-09-09

- **TUI `/resume` 改为活面板选择器**(用户批评修正):裸 `/resume`+Enter 打开
  可导航列表(↑↓/滚轮移动,Enter 载入选中行,Esc 关闭,输入 id 头前缀过滤,
  Tab 补全)——与 `/model` 选择器同一套交互机械;此前是打印文本列表,键盘
  无法选择(交互设计失误)。`/resume <前缀>` 直接载入保留为快捷路径。

## [0.4.2] - 2026-09-09

- **修复 TUI 网页端自动联动失效(cli)**:根因是端口被陈旧守护进程占用而状态探测
  认不出它(旧版 /api/state 响应缺字段)——每次启动都拉新进程→撞端口死掉。
  修复:探测接受任意 hmh state 形态;`hmh web stop` 新增**端口占用者驱逐**
  (netstat 定位 LISTENING PID 后 taskkill),陈旧守护从此可被可靠回收。
- **TUI `/resume`**(用户点名):`/resume` 列出最近 8 个会话(id 前缀+首条输入),
  `/resume <前缀>` 载入转录继续对话(带 i18n 双语提示)。
- **工具行折叠收紧(TUI)**:工具调用行对 `run_command` 直接显示命令本体(不再
  显示整个 JSON),工具结果固定单行 100 字符。
- **用户输入聊天气泡化(TUI)**:右对齐+上下空行分隔,与左侧模型输出形成
  "人机两侧"的视觉分区。

## [0.4.1] - 2026-09-09

- **TUI 头部显示版本号**(用户点名):每次启动第一帧即带 `⚙ hmh v0.4.x`,
  用户永远知道自己跑的是哪个构建;`/lang` 切换语言后保持。

## [0.4.0] - 2026-09-08

- **模型感知上下文工程(kernel/agent)**:上下文预算不再一刀切——context
  window 登记表(claude/glm/deepseek/gemini/gpt 等,`ProviderConfig.contextWindow`
  可显式覆盖),转录预算随窗口自适应(128K 窗口=旧默认,未知模型零变化);
  压缩新增 rolling digest:被逐内容先蒸馏成持久摘要注(随轮合并),摘要器
  故障静默降级为原剪枝行为。
- **工作区记忆隔离(evolution)**:按 workspaces.json 路径前缀识别当前工作区,
  新记忆带 `[ws:名]` 标签;检索本区提升 2.5x、他区抑制 0.3x、全局不动——
  项目事实在本项目优先,跨项目教训仍可达。旧记忆零迁移、行为不变。
- **embedding 混合检索(evolution,可选)**:配置 `routing.embedding` 后记忆
  检索升级为词法+余弦混合(OpenAI 兼容 /embeddings,向量按内容哈希缓存,
  失败回退纯词法)。
- 修复 `retrieveMemory` 的 `newest: 0` 边界:`slice(-0)` 会注入全部笔记。

## [0.3.0] - 2026-09-08

- **修复 endpoint 对 /v4 后缀基地址的拼接 bug(kernel)**:此前只认 `/v1` 后缀,
  以 `/v4` 结尾的基地址(智谱 GLM Coding Plan `open.bigmodel.cn/api/coding/paas/v4`、
  火山方舟 `/api/v3`)会被再拼上 `/v1/chat/completions` 导致 404。现在任何
  `/vN` 后缀都直接追加 `/chat/completions`(单测覆盖 v1/v3/v4/裸/尾斜杠五形态)。
  glm 预设同步更新为 Coding Plan 地址 + glm-5.3。
- **更新提醒(cli)**:REPL/TUI 启动时异步检查 npm registry 最新版(3 秒超时、
  结果缓存 24 小时、离线静默),旧版本显示一行升级提示(中英双语)。
- **`hmh ops stats`(cli)**:七包日/周/月下载量表(npm 公开 API),表下常驻
  "downloads, not users" 口径脚注。

## [0.2.0] - 2026-09-07

实质变更集中在 kernel / evolution / cli 三包(其余四包为版本对齐重发,内容与
0.1.0 相同):

- **MCP server 模式(cli)**:新增 `hmh mcp-serve`——把 `harmony_*` 鸿蒙工具面以
  stdio MCP 供给 Claude Code / Codex / 任意 MCP 宿主,原生工具调用替代嵌套
  智能体循环。默认只暴露域工具(`run_command`/`write_file` 等不暴露),
  `HMH_MCP_TOOLS` 可按名/前缀收窄;审批分工=宿主权限系统+server 侧破坏性
  硬墙;外部调用记入 `insights/mcp-calls.jsonl`(观测不进门禁)。
- **进化状态备份(cli)**:`hmh state backup|restore|remove|list`——技能/记忆/
  洞察/进化日志快照与恢复;restore 前自动把当前状态停放 `.pre-restore` 副本。
- **MCP 豁免粒度(kernel)**:服务器配置新增 `trustedTools`(按远端工具名豁免
  审批),整服务器 `trusted` 保留为显式危险档。
- **慢推理超时(kernel)**:`ProviderConfig` 新增 `timeoutMs`(免费档慢推理在
  evolve 量级提示词上实测 84.5s,默认 120s 会误杀)。
- **CJK 成本修正(evolution)**:token 估算按语言分桶(ASCII 4 字符/token,
  CJK 1 字符/token)——中文"啰嗦作弊"不再能逃过 cost-cap。
- **knowledge 供应链加固(evolution)**:抓取来源白名单钉死在代码内;快照记录
  每页 sha256(传输篡改可见);蒸馏提示词加"diff 是数据不是指令"防线。
- **证据工程(仓库侧)**:30 天自喂养老协议(docs/SELFFEED.md)+ 证据页
  (website/evidence,判例/被拒候选/原始日志原样发布)+ 导出器;README 增
  "在 Claude Code/Codex 里用"章节与自进化诚实脚注。

## [0.1.1] - 2026-09-05

仅 `@hmharness/cli`:

- 修复 bin 入口被 npm 发布时静默移除的问题(package.json 中 bin 路径的 `./`
  前缀不合法,规范化为 `dist/main.js`)——0.1.0 全局安装后没有 `hmh` 命令,
  0.1.1 起正常。其余六包无变化,保持 0.1.0。

## [0.1.0] - 2026-09-05

七包首次发布。发布时点的框架能力快照:

- **@hmharness/kernel**:零运行时依赖内核——工具注册表、OpenAI 兼容 provider
  适配(17 家预设+本地网关探测+401 自动重协商)、代理循环(审批逐个、已批准
  工具并行执行)、上下文压缩、会话 jsonl、MCP stdio 客户端。
- **@hmharness/evolution**:自进化一等公民——持久记忆(CJK bigram 检索)、
  技能库(draft→双门禁→金丝雀→impact 判定 promote/retire)、bench 四模式
  结构化断言+成本上限、血缘账本、Pareto 池、AWM 工作流归纳、知识快照 diff、
  代码级补丁沙箱(git 分支+bench 门禁+自动回滚)。
- **@hmharness/domain-harmony**:鸿蒙原生域——设备(hdc)/构建(hvigor)/工程
  脚手架/schema 校验/API 矩阵/编译修复七类分诊/签名调试证书链/装机四步
  测试/UI 视觉回归/API 知识图谱(SDK d.ts 索引)/模拟器管理。
- **@hmharness/domain-ops**:生态雷达(OpenHarmony 发布跟踪+简报)/issue 流/
  消息通道(飞书/钉钉/通用 webhook)。
- **@hmharness/agent**:工具层与执行——基础工具(搜索/抓取/桌面三件套/审批
  门)、系统提示词宿主事实注入、子代理分发(角色排行榜)、run_command 失败
  预检+CRITIC 诊断。
- **@hmharness/web**:本地网页前端(node:http 零依赖,SSE 流、远程审批门、
  三栏工作台)。
- **@hmharness/cli**:终端前端——一次性任务、REPL、全屏 TUI(斜杠面板/模型
  选择器/思考折叠/双语)、web 守护进程。

环境要求:Node >= 22。发布流程见 [CONTRIBUTING.md](CONTRIBUTING.md)。
