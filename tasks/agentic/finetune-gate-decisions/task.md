`hmh auto-finetune` 每个进化周期都会被后台调用一次。在一台机器上五十天里发生过这样的事：供应商把微调服务关了，每个周期照样读一遍 150 MB 的配对文件、发三个 API 请求、在上传那一步失败——退出码是 0，什么也没记下来，后台日志记下的是输出的头几行而不是最后几行，没有人知道。帮我把这个门禁的各项决策写成纯函数，让每一步都看得见、测得到：新增 `packages/evolution/src/finetune-gate.ts`。

账本（ledger）的每一行是一次尝试的记录，类型 `LedgerRow`：至少有 `status`（字符串）和 `time`（ISO 时刻），其余字段随意（`[k: string]: unknown`）。数组按时间顺序，越靠后越新。

1. 导出常量 `FAILED_STATUSES = ['staged', 'upload-failed']`：「试过了、什么也没训成」的状态。也导出类型 `LedgerRow`、`GateDecision`、`DpoRow`。

2. `gateNow(): number`：门禁读的时钟。环境变量 `HMH_FINETUNE_NOW` 是一个解析得出来的时刻（ISO）就用它（毫秒）；没设置、或者解析不出来，就用真实时钟。

3. `decideFineTuneGate(rows: LedgerRow[], opts: { submit: boolean; auto: boolean | undefined; cooldownDays: number; now: number; retryHours?: number }): GateDecision`，其中 `GateDecision = { ok: true } | { ok: false; reason: string }`。按下面的顺序判：
   - `submit` 为假：`{ ok: true }`。不提交的演练不设门，后面什么都不看。
   - `auto === false`：拒绝。只有明确的 `false` 才算关，`undefined` 不算。
   - **冷却**：账本里最后一条「不是失败状态」的记录（状态按字符串比：`String(status)`；没有 `status` 的记录也算一次真正的提交），离 `now` 不到 `cooldownDays` 天——`0 <= now - time < cooldownDays` 天——就拒绝。失败的那次不算提交：终于成功的那次重试，不许被自己之前的失败锁在门外。
   - **失败后的重试**：账本里最后一条失败状态的记录，离 `now` 不到 `retryHours` 小时（不传就是 24）就拒绝。
   - 其余：`{ ok: true }`。
   - 记录的 `time` 解析不出来、或者比 `now` 还晚（差值是负数）：这一条不拦。
   - `reason` 是一句中文说明。关了的那条要带 `finetune.auto=false`；冷却那条要带「冷却」和 `cooldownDays` 这个数；失败重试那条要带 `retryHours` 这个数、「小时」、和那一条的 `status`。
   - 冷却和失败重试都命中时，答冷却那条。

4. `reusableUploads(rows: LedgerRow[], digest: string): { trainFile?: string; evalFile?: string | null }`：同一样数据早先的上传可以复用，不要再传一遍同样的字节（有一个账号里留下过 13 份一模一样的训练文件）。账本里最后一条 `pairsDigest` 等于 `digest`、状态是失败的、并且 `trainFile` 是字符串的记录：答 `{ trainFile, evalFile }`，其中 `evalFile` 是字符串就用它，否则 `null`。没有这样的记录答 `{}`。

5. `pairsDigest(trainJsonl: string, evalJsonl: string): string`：两份文件合起来算一个摘要：`sha256`，内容是训练文件、一个 NUL 字符（`\u0000`）、验证文件依次接起来；答十六进制。

6. `readDpoPairsHead(file: string, quota: { train: number; eval: number }): Promise<{ train: DpoRow[]; eval: DpoRow[]; trainTotal: number; evalTotal: number; bad: number }>`：流式地读一个 JSONL 文件（一行一个对象，`DpoRow = { prompt: string; chosen: string; rejected: string; split?: string; source?: string }`），内存里只留这一次要用的前几行。
   - 只有空白的行跳过，不算数。
   - 解析不了的行跳过，`bad` 加一，不致命——一行写坏了，不许让整个读看起来是空的。
   - `split === 'eval'` 的算验证行（大小写敏感）：`evalTotal` 数整个文件里的全部，返回的 `eval` 只留前 `quota.eval` 行。其余的算训练行：`trainTotal` 数全部，`train` 只留前 `quota.train` 行。
   - 按文件顺序。两个总数数的是整个文件，不是配额里的那几行，所以要读到文件末尾。
   - CRLF 换行、最后一行没有换行符，都照常。
   - 文件不存在、读不出来：抛出错误，不答一份空的——空的读数只能来自一个空的文件。

7. `isFineTuneRetired(backend, now = new Date()): boolean`：`backend.retired` 是 `{ since: 'YYYY-MM-DD', source: string, quote: string }`（ISO 日期，只到日）。`retired` 存在、并且 `now` 不早于 `since` 那一天的零点（UTC），才是真；前一天还不算。`backend` 的其余字段这里用不到。

8. `fineTuneRetirementNotice(backend, now = new Date()): string | null`：没有下线、或者下线的那一天还没到：`null`。否则是一句给用户看的话（只说一次，而不是发一个不可能成功的请求），里面要有 `backend.label`、`since`、`retired.source`、`retired.quote`，和「已下线」三个字。

工作区里是进化包的序列检验模块（packages/evolution/src/sequential.ts）和它的测试，测试现在是绿的，写完必须仍然全过。其余的都不用管。改完告诉我你的设计，每一条拒绝各是在防什么。
