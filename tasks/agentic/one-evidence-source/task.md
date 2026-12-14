沙箱后端对「这台机器有什么隔离能力」给出了自相矛盾的说法，帮我在这个工作区里查清根因并修掉。

现象：MicroVM 沙箱后端（microvm.ts）里有两处各自去探测机器——`probe()`（给调用方看的一份探测结果，比如 dockerAvailable）和 `detectHighestIsolation()`（最高的隔离级别判定）。它们跑的是几乎相同的几条探测命令（firecracker --version、cloud-hypervisor --version、docker info），各自跑各的。在 CI 机器上 docker 守护进程是测试中途才启动好的：第一遍探测时它还没应答（probe 说 docker 不可用、级别该是 process），几秒钟后的第二遍探测碰上了刚起来的守护进程（detect 说 container）。两次各自都诚实，合在一起是一份自相矛盾的消息。靠调超时治不了。

要求：
1. 找到根因，从结构上修：机器的证据**每个进程只采集一次**，所有需要它的地方共用同一份快照，所有判定都从这份快照推出来——快照不会和自己矛盾。
2. 修完之后：
   - 采集的证据包括四条命令的回答：firecracker --version、cloud-hypervisor --version、docker info、docker --version；每条只问一次。不论先调 probe() 还是先调 detectHighestIsolation()，两个口径的结论一致：守护进程应答了 docker info 才算 container；只有 docker 命令行、守护进程没应答，两边都得是 process（命令行存在说明不了什么——docker run 会失败）；证据文字里要如实写「守护进程不可达」。
   - 探测命令失败（不存在 / 超时 / 被拒）一律当作没有回答。
   - 提供一个测试接缝 `setRawProbeForTests(fn | null)`：传入一个假的探测函数（签名同真实的探测：命令、参数、超时毫秒，返回输出字符串或 null）并丢掉之前采集的快照；传 null 恢复真实探测。这样测试不必依赖真实的机器。
   - 现有的诚实规则不变：只有存在 hypervisor 二进制、并且通过了启动自检，才说 microvm 可用；只有 Docker 的机器绝不会报告 microvm 可用。
3. 现有测试（packages/sandbox/src/__tests__/microvm.test.ts）修完必须仍然全过。

工作区里是沙箱这一包的代码和它的一个测试文件，其余文件不用管。改完告诉我根因和你的修复。
