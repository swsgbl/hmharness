证据要发布进仓库，可实验的导出（技能快照、门禁主目录的副本、各种清单）带着本机的用户名：绝对路径里有，正文里顺口提到也有。仓库的预推送钩子一见到这个名字就拦下整次推送。修在导出这一环：凡是拷进证据目录的东西，落盘之前先把用户名换成一个占位符。帮我在这个工作区里把这个模块写出来：新增 `packages/evolution/src/sanitize.ts`。

一条总的约束：用户名不许写死在模块里（这个文件自己也是要推送的），一律由调用方传进来。下面的要求都会被你看不到的测试量到。

1. 导出常量 `PLACEHOLDER = '<user>'`。

2. `currentUsername(): string`：本机的用户名，从环境变量取。先看 `HMH_HOME_OVERRIDE_FOR_SANITIZER`；这个变量没设置，就看 `USERPROFILE`；也没设置，就看 `HOME`。设置了就是设置了——空串也算，不再从后面的变量退。把那个路径按反斜杠或正斜杠切开，取最后一段非空的（`C:\Users\<名字>`、`/home/<名字>`、末尾带不带斜杠都是这样取）。三个变量都没设置：空串。原样返回，不改大小写（匹配反正不分大小写）。

3. `sanitizeText(text: string, username: string): string`：把 `username` 的每一次出现换成 `PLACEHOLDER`，不分大小写。所以 `C:\Users\<名字>\`、`C:/Users/<名字>/`、JSON 里转义过的 `C:\\Users\\<名字>\\`，还有正文里光秃秃的名字，都是同一次替换。
   - `username` 为空或者不足 2 个字符：原样返回。一个字符的名字不洗——那会把正文洗烂。
   - 名字里的正则特殊字符按字面处理：名字是 `a.b` 时只替换 `a.b`，`axb` 不动；`c+d`、`x[y`、`p^q`、`a|b`、`(x)`、`{y}`、`$z`、`*w`、`?v` 这些也是一样。
   - 已经洗过的再洗一遍不变（`<user>` 里没有名字）。

4. `isProbablyText(buf: Buffer): boolean`：猜一块字节是文本还是二进制。
   - 含 NUL 字节（0x00）：不是文本。
   - 否则只看前 4096 个字节（不足 4096 就全看）：数「控制字节」——小于 9 的，或者大于 13 且小于 32 的（9、10、13 是制表、换行、回车，不算）。控制字节的占比不到 2% 才是文本；正好 2% 不算。空缓冲算文本（算占比时分母至少按 1）。

5. `sanitizeBuffer(buf: Buffer, username: string): Buffer`：不是文本，一个字节不动地返回；是文本，按 UTF-8 解码、洗、再按 UTF-8 编码。

6. `containsUsername(buf: Buffer, username: string): boolean`：文本里还有没有这个名字，不分大小写。名字为空答 false；二进制一律答 false。这里没有「不足 2 个字符」的豁免。

7. `sanitizeTree(src: string, dst: string, username: string): { filesScanned: number; filesReplaced: number; binaryCopied: number }`：把 `src` 递归地拷到 `dst`（`dst` 和它的父目录不存在就建出来），路上洗净每一个文本文件；二进制文件原样拷贝，一个字节不动。
   - `filesScanned`：走过的文件数（目录不算）。
   - `filesReplaced`：洗了之后内容确实变了的文件数。
   - `binaryCopied`：原样拷贝的二进制文件数。
   - `src` 不存在：抛 `Error`，消息是 `sanitizeTree: source missing: <src>`。

8. `sanitizeFileTo(srcPath: string, dstPath: string, username: string): { replaced: boolean }`：把一个文件洗到 `dstPath`，父目录不存在就建出来。`replaced`：写出的字节和读进的不同。

9. `sanitizedFileName(name: string): string`：洗净副本的文件名。最后一个点之前插 `.sanitized`：`manifest.json` → `manifest.sanitized.json`，`a.b.c` → `a.b.sanitized.c`。没有扩展名就接在末尾：`README` → `README.sanitized`。开头的那个点不算扩展名：`.env` → `.env.sanitized`。

工作区里是进化包的序列检验模块（packages/evolution/src/sequential.ts）和它的测试，测试现在是绿的，写完必须仍然全过。其余的都不用管。改完告诉我你的设计，以及二进制和文本你是怎么分的。
