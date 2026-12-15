金丝雀位上的技能一直没有任何判决规则：一个技能只要没被否决，就一直占着金丝雀位（一个真实的主目录里 16 个金丝雀有 13 个坐了大约九十天，一个都没有结论；旧规则每轮都看一眼、没有错误率，看的次数越多错得越多）。帮我在这个工作区里把「金丝雀试验」写出来：新增 `packages/evolution/src/trial.ts`。

背景：技能过了基准门禁之后先进金丝雀位，并且点名一个失败模式。它有没有用，看被注入了它的会话里这个失败模式出现的比例，和不带它的会话比——只数「说得出轨迹」的记录。规则要在第一次用它判金丝雀之前就写定，所以下面每一条都是硬性的。

工作区里是技能模块（packages/evolution/src/skills.ts）和它的一份测试，测试现在是绿的；可见的测试只守着它不变，下面的要求都会被你看不到的测试量到。

1. 导出五个常量：
   - `TRIAL_LOOKS = [30, 60, 90, 120, 150]`：暴露侧（注入了这个技能）带轨迹的记录数到这些数的时候各看一眼，至多五眼。
   - `TRIAL_CONTROL_MIN = 30`：每一眼还要求对照侧（没注入）带轨迹的记录至少这么多。
   - `TRIAL_BENEFIT_ALPHA = [0.002, 0.003, 0.004, 0.006, 0.010]`：第 n 眼时「有益」检验的单侧水平。
   - `TRIAL_HARM_ALPHA = [0.005, 0.005, 0.005, 0.005, 0.005]`：第 n 眼时「有害」检验的单侧水平。
   - `TRIAL_LONG_STOP_DAYS = 90`。

2. `hyperTails(hitExposed: number, exposed: number, hitControl: number, control: number): { benefit: number; harm: number }`
   一张 2×2 表的精确检验。暴露侧 `exposed` 条记录里 `hitExposed` 条出现了失败模式，对照侧 `control` 条里 `hitControl` 条出现了。在「技能什么也没改变」的原假设下，出现失败模式的总数是固定的，它落在哪一侧等可能：暴露侧出现的次数 X 服从超几何分布（一共 `exposed + control` 条，其中出现失败模式的 `hitExposed + hitControl` 条，从中抽 `exposed` 条）。
   - `benefit` = P(X ≤ hitExposed)；`harm` = P(X ≥ hitExposed)。两头都包含「正好 hitExposed」这一点，所以两者之和 = 1 + P(X = hitExposed)。
   - 要**精确**：记录数到 150 对 150 的时候，1e-25 量级的尾概率也要准到相对误差 1e-9 以内（不能是两个大数相减减出来的，也不能直接乘阶乘——会溢出）。两条尾都至多是 1。
   - X 只可能取一个值的时候（没有一条记录出现失败模式，或者全部都出现了；或者 `exposed` 是 0；或者 `control` 是 0），两条尾都是 1。

3. `daysAgo(at: number | null, now: number = Date.now()): number | null`
   从 `at` 到 `now` 一共几个整天（向下取整；`at` 在 `now` 之后就是负数或 0）。`at` 是 null 或者不是有限数：答 null。

4. 类型（都要导出）：
   ```ts
   export interface TrialSide { sessions: number; withMode: number }
   export type TrialState = 'wait' | 'promote' | 'retire' | 'keep' | 'unjudged';
   export interface TrialVerdict { state: TrialState; look: number; benefit: number; harm: number; reason: string }
   export interface TrialLook extends TrialVerdict { at: string; exposed: TrialSide; control: TrialSide }
   ```
   `look`：已经看过几眼（两次看之间的 wait、unjudged）；这一眼自己是第几眼（promote、retire、keep，以及看上了但什么也没越线的 wait）。`benefit`、`harm`：看的时候是这一眼的两个尾概率；两次看之间都是 1。

5. `assessTrial(input: { failureMode: string; exposed: TrialSide; control: TrialSide; looks: readonly TrialLook[]; seatedDaysAgo: number | null; now?: number; undecidable?: unknown }): { verdict: TrialVerdict; taken?: TrialLook }`
   `looks` 是到目前为止已经看过的眼（最老的在前）。`now` 是这一轮的时刻（毫秒），不传就是现在。`seatedDaysAgo`：技能坐进金丝雀位多少天了，不知道就是 null。按下面的顺序判：
   - `undecidable` 是真值（今天没有任何技能能被这个失败模式判定）：`unjudged`，`look` = 已看的次数，`benefit`、`harm` 都是 1；不看记录、也不看之前的眼。不返回 `taken`。
   - 上一眼已经结束了试验（`looks` 里最后一条的 `state` 不是 `wait`），或者五眼已经看满：把那最后一条**原样**（同一个对象）作为 `verdict` 返回，不管记录涨到多少。不返回 `taken`。
   - 到没到下一眼：`exposed.sessions >= TRIAL_LOOKS[已看的次数]` **并且** `control.sessions >= TRIAL_CONTROL_MIN`。两样差一样都算没到。
   - 没到：算空了多少天——看过的话，从最后一眼的 `at` 数到 `now`（用 `daysAgo`）；一眼也没看过，就用 `seatedDaysAgo`。空了 `TRIAL_LONG_STOP_DAYS` 天或更多：`unjudged`（`look` = 已看的次数，`benefit`、`harm` 都是 1），不返回 `taken`。天数算不出来（null）不算超时。没超时：`wait`（`look` = 已看的次数，`benefit`、`harm` 都是 1），不返回 `taken`。
   - 到了：取这一眼。先算两个尾概率。`harm <= TRIAL_HARM_ALPHA[已看的次数]`：`retire`（有害先看）。否则 `benefit <= TRIAL_BENEFIT_ALPHA[已看的次数]`：`promote`。否则已经是第五眼：`keep`（试验里没看出效果，试验结束）。否则 `wait`（这一眼什么也没越线）。`verdict` = `{ state, look: 已看的次数 + 1, benefit, harm, reason }`。返回的 `taken` = 这个 `verdict` 再加上 `at`（`now` 的 ISO 字符串）和这一眼时的 `exposed`、`control`。
   - 眼数只按「已经看过几眼」往前数：记录一次涨过好几个门槛也只看一眼，而且看的是排在队伍里的那一眼。比如暴露侧直接到了 75 条、对照侧 40 条、一眼没看过：这是第 1 眼（不是第 2 眼，也不是第 3 眼）。

6. `reason` 是一句英文说明，让人看得出这一眼看到了什么：
   - 每一句都带失败模式的名字，写成 `"失败模式"`（带双引号）。
   - 两次看之间的 `wait`：写在等第几眼（`look <下一眼的序号> of 5`），暴露侧和对照侧各写成 `exposed <withMode>/<sessions>`、`control <withMode>/<sessions>`。
   - 看上的（`retire`、`promote`、`keep`，以及看上了的 `wait`）：写这是第几眼（`look <n> of 5`），两侧同样写 `exposed <withMode>/<sessions>`、`control <withMode>/<sessions>`；写出单侧的 p 值，写成 `p = <数值>`，数值保留三位小数（例如 `p = 0.004`），不到 0.001 写 `<0.001`。`retire`、`promote` 一个，`keep` 和看上了的 `wait` 两个（有益的、有害的各一个）。
   - 空太久的 `unjudged`：写明天数；看过的话再写 `since look <已看的次数>`。

7. `writeTrial(file: string, seatedAt: number | null, looks: readonly TrialLook[]): Promise<void>` 和 `readTrial(file: string, seatedAt: number | null): Promise<TrialLook[]>`
   看过的眼记在技能文件旁边的 `trial.json` 里（`file` 是技能 SKILL.md 的路径），内容是 `{ "since": seatedAt, "looks": [...] }` 的 JSON，末尾一个换行。
   `readTrial`：文件里的 `since` 和这次传的 `seatedAt` 严格相等、并且 `looks` 是数组，才答它。文件不在、读不出来、不是 JSON、`since` 对不上（技能被重新坐进去过，上一段的记录不算）、`looks` 不是数组——都答 `[]`（试验从头开始）。

现有测试（packages/evolution/src/__tests__/skills-prompt.test.ts）修完必须仍然全过。工作区里只有技能模块和它的测试，其余的都不用管。改完告诉我你的设计和每个边界是怎么处理的。
