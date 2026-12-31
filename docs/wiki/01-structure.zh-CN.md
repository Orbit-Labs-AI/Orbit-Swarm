# 1. 它是怎样构成的

[English](01-structure.md) | 简体中文 | [全部章节](../README.zh-CN.md#wiki)

写给想知道自己电脑上在运行什么、为什么这样设计的人。读完以后，你知道有哪些进程，其中一个退出时什么会留下，以及各种内容放在哪里。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/diagrams/layers-zh-dark.svg">
    <img src="../assets/diagrams/layers-zh-light.svg" alt="四层像行星的圈层，从外到里是入口、业务、公共机制和记录。蓝线：命令 swarm send vote 到达，权限确认可以发给手机应用分区，guard 没有发现密钥，消息记为 33 号，投递写下七张回执，网页显示四票选一个文件。金线：在网页粘贴三条需求，任务与规划拆成 34 个任务，调度选定模型、账户和机器，Harness 适配启动 Claude Code，检查逐条测试，代码库把成果合入主线。" width="100%">
  </picture><br>
  <em>四层，每一层只依靠下面的层：蓝线是一次投票，金线是一份需求变成代码。</em>
</p>

## 四层

**入口**包括网页、命令 `swarm`、HTTP 和 MCP、各家 Agent 程序，以及成员的设备。它们调用的是同一组功能，命令能做的不比按钮多，也不比按钮少。下面是**业务**：任务、消息、资料库、检查、代码库、团队、故障和统计，各自保管自己的数据表，需要对方时通过函数去问。大家都要用到的是**公共机制**：权限、guard、类型、投递，以及由谁来做。最下面的**记录**把一切写下来。

每次调用走的路都一样：是谁，可不可以，文字有没有问题，执行，写下来，再通知别人。改动、说明改动的事件和给调用者的答复在同一步里保存。答复在路上丢了，用同一个编号再调用一次，得到的是第一次的答复，事情不会做两遍。

## 一台电脑上的进程

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/diagrams/machine-zh-dark.svg">
    <img src="../assets/diagrams/machine-zh-light.svg" alt="同一台机器上的四条线，从左到右约两秒。守护进程一直在，发现调度服务结束，0.6 秒后重新启动它。Agent ferry-t23-claude 是独立的进程，每一步都写进自己的文件，从第 8409 行到第 8420 行没有停顿。第 8412 到 8415 行还没有读，调度服务回来后从 8412 行接着读。" width="100%">
  </picture><br>
  <em>调度服务中断了 0.6 秒：Agent 照常工作，它回来后从漏读的那一行接着读。</em>
</p>

| 进程 | 数量 | 退出以后 |
| --- | --- | --- |
| 守护进程 | 一个 | 执行过 `swarm service on` 时，由系统重新启动 |
| 服务器，也叫调度服务 | 一个 | 守护进程在一秒左右重新启动它 |
| Agent | 每个会话一个 | 从停下的地方接着做 |
| 测试运行、备份 | 按需要 | 算作丢失，归还占用的位置，再做一次 |

Agent 和调度服务之间只有三样东西：一条接收消息的管道，一个写下每一步的文件，一个用来执行命令的套接字。它从不直接打开数据库，所以在 Agent 工作时，调度服务也可以重启或更新。

## 各种内容放在哪里

| 位置 | 内容 |
| --- | --- |
| `~/.orbit-swarm/current` | 正在使用的程序，自带 Node |
| `~/.orbit-swarm/data/state/board.db` | 记录：任务、消息、事件 |
| `~/.orbit-swarm/data/state/objects` | 文件内容，每份只存一次 |
| `~/.orbit-swarm/data/state/backups` | 备份 |
| `~/.orbit-swarm/data/wt` | 各个 Agent 的工作区 |
| `~/.local/bin/swarm` | 指向命令的链接 |

用 `SWARM_ROOT` 指定另一个数据文件夹，用 `SWARM_PORT` 指定 4724 以外的端口，就能同时运行几块看板。

## 为什么只用一个文件

如果数据库、队列和缓存各是一个服务，就有三样东西要照看，而且它们之间总有一刻，一个知道的比另一个多。只有一个进程写的 SQLite 文件没有这样的时刻。对一个团队来说这已经够用：每条命令都是很短的一步，耗时的工作在旁边运行。一台服务器不够用时，可以把一些分区搬到第二台，见[第 7 章](07-people-and-machines.zh-CN.md)。

全部命令、地址、错误和模块的清单都由程序自己生成：[命令](../commands.md)、[HTTP](../http.md)、[错误](../errors.md)、[模块](../modules.md)。
