基准门禁原先「一道题翻掉就拒」：11 月 25 日以来 111 个真实候选一个也没过。帮我把成对决策在这个工作区里写出来。

现象：两条臂（基线和候选）每道题本来就各跑两次；规则是「两次都过才算这题过了」，于是什么都没改的候选也会丢掉几道题——对 92 道题的真实基准，每一次都是拒绝。

做法：每一次运行配成对——同一道题在基线下的第 j 次运行，对候选下的第 j 次运行；只看结果不同的对，问一个精确的单侧问题：不同的对里，「候选更差」的是不是多到不像是巧合。

请新增 `packages/evolution/src/paired.ts`，导出下面这些东西。工作区里是技能模块（packages/evolution/src/skills.ts）和它的测试，测试现在是绿的；可见的测试只守着它不变，下面的要求都会被你看不到的测试量到。

1. 四个常量：`REGRESSION_ALPHA = 0.05`、`MIN_REPEATS = 2`、`MAX_REPEATS = 6`、`MIN_PAIRED_TRIALS = 60`。

2. `benchRepeats(cases: number, configured?: unknown): number`
   每道题跑几次。`configured` 是主目录自己的配置：是 1 或更大的整数就原样用（比 6 大也用）。题数不是正数：答 `MIN_REPEATS`。其余：至少 `MIN_REPEATS` 次，并且多到让 `cases` 道题凑得出 `MIN_PAIRED_TRIALS` 对（向上取整），至多 `MAX_REPEATS`。配置不是「1 或更大的整数」的（0、负数、小数、字符串、null、undefined）当没配置。

3. `worseTail(worse: number, better: number): number`
   在「候选并不更差」的原假设下，看到「`worse` 对或更多对对候选不利」的概率：X 服从二项分布（`worse + better` 次，每次 1/2），答 P(X ≥ worse)。要求**精确**：
   - `worse` 不是正数：答 1。全部的对都对它不利：答 2 的负 n 次方（n = worse + better）。
   - 对数到一千的时候，1e-25 量级的尾概率也要准到相对误差 1e-9 以内。也就是说不能是两个大数相减减出来的，也不能靠阶乘去乘（会溢出）。

4. `pairedVerdict(base, cand, alpha = REGRESSION_ALPHA): PairedVerdict`
   `base` 和 `cand` 按题名给出每道题每一次运行过没过（布尔值，按顺序）。对每道题：只在一边出现的题不算；取两边都有的那几次运行，第 j 次对第 j 次。答一个对象 `{ trials, worse, better, p, regression, weak? }`：
   - `worse`：基线过、候选没过的对数；`better`：反过来的对数；两次结果相同的对计入 `trials`，不计入 `worse` 或 `better`。
   - `p = worseTail(worse, better)`；`regression` 是 `p ≤ alpha`（正好落在线上算回退）。
   - `trials` 不到 `MIN_PAIRED_TRIALS` 的时候带一个 `weak` 字段：一句话，里面写明是几对（用 `weakNote`）；到了就不带这个字段。

5. `weakNote(trials: number): string`
   「只有 n 对，不到登记的 60 对，这时门禁有多弱」的说明：答一句非空的话，里面要有这个对数。

现有测试（packages/evolution/src/__tests__/skills.test.ts）修完必须仍然全过。工作区里只有技能模块和它的测试，其余的都不用管。改完告诉我根因和你的修复。
