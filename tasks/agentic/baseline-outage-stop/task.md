进化门禁拿候选的基准运行和基线的比；可供应商中途出故障的时候，这次运行什么也没量到，门禁照样比了。帮我把判断「一次基准运行还能不能拿来判候选」的规则在这个工作区里写出来。

现象（来自对生产日志的审计）：11 月 25 日之后的 105 次门禁运行里有 15 次是这样断掉的。一次断掉的运行有两种错判：基线断掉了、通过率只剩 8.7%，候选只要比它好就算过（回退规则对着这样的基线看不见回退，那次是靠之后的留出集才拦住的）；候选自己的运行断掉了，被记成「基准回退」——其实坏的是运行，不是技能。

请新增 `packages/evolution/src/gate-outage.ts`，导出下面这些东西。工作区里是技能模块（packages/evolution/src/skills.ts）和它的测试，测试现在是绿的；可见的测试只守着它不变，下面的要求都会被你看不到的测试量到。测试只看函数答「有原因」（一句非空的说明，怎么写不规定）还是「没有原因」（null）。

1. `median(values: readonly number[]): number | null`
   中位数：空数组给 null；奇数个是排序后中间那个；偶数个是中间两个的平均；不许改动传进来的数组。

2. `runInterrupted(run: BenchRunHealth, minThrew = 3): string | null`
   一次运行是不是被打断了：抛了异常的题到了 `minThrew` 道就算；题集比 `minThrew` 还小的时候，要每一道题都抛了才算；没有题的运行（`cases` 是 0 或负数）答 null。`BenchRunHealth` 是 `{ passRate: number; threw: number; cases: number }`，也导出。

3. `baselineOutage(run: BenchRunHealth, history: readonly number[], opts = {}): string | null`
   一次**基线**运行不能拿来判候选的原因；能拿来判就答 null。
   - 先看打断：按 `minThrew` 被打断的运行就是有原因，不管通过率多高、有没有历史。
   - 再看塌了没有：`history` 是更早几轮基线的通过率，只有**有限的、且在 0 到 1 之间**（含两端）的条目算数。算数的条目不到 `minHistory` 条的时候不比——基线再差也照单全收（候选那边的质量下限照旧管着）。
   - 条目够了：这次的通过率比那些条目的中位数低**超过** `drop` 才算有原因；正好差那么多不算。
   - 三个门槛的默认值在 `OUTAGE_DEFAULTS = { minThrew: 3, minHistory: 5, drop: 0.25 }`（也导出）；第三个参数可以只给其中几个，没给的保持默认。

4. `readBaselineHistory(home: string, limit = 20): Promise<number[]>`
   从 `<home>/evolution/log.jsonl` 读更早几轮的基线通过率，最老的在前。
   - 没有这个文件、读不出来：空数组。空行、不是 JSON 的行、里面没有基线的行，都跳过。
   - 新的行把基线记在顶上（`baseline.passRate`）；老的行只记在结果里（`outcomes` 数组最后一项的 `baseline.passRate`）。同一行两处都有，用顶上那个。
   - 只要有限的数字：字符串、null 都不要。
   - 只要最后 `limit` 条。

现有测试（packages/evolution/src/__tests__/skills.test.ts）修完必须仍然全过。工作区里只有技能模块和它的测试，其余的都不用管。改完告诉我根因和你的修复。
