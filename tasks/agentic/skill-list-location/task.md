技能库清单到不了模型眼前，帮我在这个工作区里查清根因并修掉。

现象：系统提示词里有一段「技能库」清单，每行是「- 名字: 描述」。审计真实会话发现两处问题：
1. 一个 107 个技能的库里，有 65 行的「描述」显示成字面的「name: <技能名>」，而不是技能真正的用途。这些 SKILL.md 都带着标准的 frontmatter（开头两行 --- 之间有 description: 这一行），只是文件用的是 Windows 换行（CRLF）。另外还有两种也不对：description 写成折叠块的（「description: >」下面缩进几行），以及 frontmatter 里根本没写 description 的——后者回落取到了 frontmatter 里的 name 字段，而不是正文的第一句。
2. 清单的每行不带文件位置。SKILL.md 实际分布在三个文件夹：skills/<名字>/、skills/active/<名字>/、skills/canary/<名字>/。模型要读技能正文时只能猜路径（会话记录里 77 次读取有 23 次因为路径猜错而失败）。

要求：
1. 找到根因，修根因，要覆盖一般情形，不要只针对某一个文件打补丁。
2. 修完之后：
   - 描述的提取：换行是 LF 还是 CRLF 结果都一样；frontmatter 里的 description 是单行的（可以带引号）、或者折叠块 / 字面块（> 或 |，下面每行缩进）都能取到；frontmatter 里没有 description 时取正文的第一句非标题、非空的行，绝不取 frontmatter 里的别的字段。
   - 清单的每行仍然有名字和描述，并且看得出这个技能在哪个子文件夹：在 active/ 或 canary/ 下的行要带上这个子文件夹的名字，直接放在 skills/ 根下的不带。
   - 没有描述的技能仍然显示 (no description)。
3. 清单里有哪些技能、它们的状态、晋升 / 回滚等其余行为都不能变。现有测试（packages/evolution/src/__tests__/skills.test.ts）修完必须仍然全过。

工作区里只有技能库这一块代码和它的测试，其余文件不用管。改完告诉我根因和你的修复。
