# 最初十分钟

[English](start.md) | 简体中文 | [全部教程](../README.zh-CN.md)

本教程带你运行一个带有预设脚本 Agent 的实时 Orbit Swarm 演示（看板、Git 仓库、测试与合并全部真实执行），然后启动你自己的空看板。完成后，你会看过运行中的 Swarm、回答过 Agent 提问、追踪过一次测试失败与返工，并启动了一个常驻本机服务。

| 项目 | 说明 |
| --- | --- |
| 用时 | 约 10 分钟 |
| 前置条件 | macOS 或 Linux 终端（安装发行版需要 `curl`，从源码运行需要 Node 26+） |
| 账户 / 密钥 | 第 1 至 4 步无需任何账户或密钥 |
| 上一篇 / 下一篇 | 无 / [接入你的 Agent](connect.zh-CN.md) |

## 1. 安装

安装最新已签名的发行版：

```sh
curl -fsSL https://github.com/Orbit-Labs-AI/Orbit-Swarm/releases/latest/download/install.sh | sh
```

如果安装脚本提示 `~/.local/bin` 不在 `PATH` 中，执行它输出的那一行，再用 `swarm version` 确认版本。从源码仓库直接运行时，需要 Node 26 或更新版本，并用 `bin/swarm` 替代 `swarm`。

> **内部机制：** 安装脚本会校验已签名的发布包，解压到 `~/.orbit-swarm/versions/`，更新 `~/.orbit-swarm/current` 软链接，并在 `~/.local/bin` 创建 `swarm` 入口。系统不依赖外部数据库进程：每块看板直接使用 Node 内置的 `node:sqlite`。

## 2. 运行演示 Swarm

启动一块隔离的演示看板：

```sh
swarm demo
```

预期输出：

```text
Orbit Swarm · 海港地图：http://127.0.0.1:54321/enter#…
在终端里看：SWARM_HOME="…" SWARM_ROOT="…" swarm top
进入一个 Agent 的对话：SWARM_HOME="…" SWARM_ROOT="…" swarm attach ada
不需要密钥和账户。按 Ctrl-C 结束示例，临时看板随之删除。
```

浏览器会在一个临时空闲端口打开看板。按剧本运行的 Agent 用大约四分钟完成海港地图、渡轮时刻和步行导览。只有它们说的话事先写好，SQLite 看板、Git 代码库、测试运行和合并都真实执行。系统语言为中文时，演示内容默认使用中文。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/began-zh-dark.webp">
    <img src="../assets/steps/began-zh-light.webp" alt="示例的总览：海港步行、地图、渡轮时刻和图册四个分区画成四个星系，正在做的任务是蓝色，完成的是金色，“待你处理”旁有一个红色数字，天空下方是时间带和播放按钮。" width="100%">
  </picture>
</p>

在**总览**中，每个任务是一颗星（进行中为冰蓝色，已完成为金色），周围的光点是 Agent。每个分区画成一个星系，形状反映依赖结构：旋臂表示并行推进的任务链，圆环表示多轮迭代或高度并行的模块，零散星群表示任务较少的初期阶段。点击天空下方的问号查看符号说明，连续点击两次星星打开任务详情，拖动时间带可回放历史状态。

要在终端中监控，执行输出里的 `swarm top` 命令；要进入某个 Agent 的实时对话，执行输出里的 `swarm attach ada` 命令。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/plates/terminal-zh-dark.webp">
    <img src="../assets/plates/terminal-zh-light.webp" alt="三个窗口。上：swarm top，列出正在工作的 Agent，写明各自的任务、模型、已经工作多久、上下文和费用；下面是选中的一个和它最近的几步，还有等你处理的事。左下：命令 swarm task show T23 和它的回答。右下：网页上的同一个任务，返工一次后完成，36 项检查全部通过。" width="100%">
  </picture><br>
  <em>在终端里看同一个 Swarm。</em>
</p>

> **内部机制：** `swarm demo` 会在临时 `SWARM_HOME` 和 `SWARM_ROOT` 下启动真实的调度服务（hub）与守护进程（keeper）。使用命令输出里的环境变量，才能让 `swarm top` 和 `swarm attach` 连上演示看板的 Unix 套接字，而不是默认看板。

## 3. 回答问题

几秒后，**待你处理**旁出现红色数字，提示有两项待决事项：

1. Ada 请求许可，发布无障碍登船指南。
2. Pilot 询问下午的步行从湾口还是小港出发，并列出取舍与推荐项（湾口）。

允许 Ada 这一次，再为 Pilot 选择一个选项（或填写自定义答复）。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/waits-zh-dark.webp">
    <img src="../assets/steps/waits-zh-light.webp" alt="“待你处理”页面，有两件事在等：Ada 问可以不可以发布无障碍登船指南；下午的步行从湾口还是小港出发，这个问题已经打开，列出“从湾口出发”（推荐）和“从小港出发”两个选项，下面是“发送答复”按钮。" width="804">
  </picture>
</p>

Pilot 会立即继续执行，并在**资料库**中写入更新后的说明：

```text
下午的步行：在湾口集合，沿栏杆走到水边。
```

> **内部机制：** 人工决定作为只追加事件写入调度服务的 SQLite 事务，并立即唤醒被阻塞的 Agent。敏感权限请求在获得明确批准前保持挂起；超时无应答绝不视为同意。

## 4. 查看失败的测试

打开**任务**，选择“把比例尺放大一倍”。第一轮中开发者把新的比例直接相加，而不是相乘。验证检查捕获了这个缺陷并退回返工。失败输出记录在**运行**的**测试运行**中：

```text
AssertionError [ERR_ASSERTION]: 三个方格应当正好是三个地图单位。

5 !== 6
```

第二轮测试通过，另一名 Agent 复核改动，然后与“标注两个码头”一同合并。任务页保留了完整时间线：

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/failed-zh-dark.webp">
    <img src="../assets/steps/failed-zh-light.webp" alt="任务“把比例尺放大一倍”的经过，逐行写明时间：做出第一版，单元测试没有通过而退回，把相加改成相乘后重做，然后通过。" width="513">
  </picture>
</p>

查看完毕后在终端按 Ctrl-C，演示服务会停止并清理临时目录。

> **内部机制：** 每次任务合入前，自动检查都在干净的工作副本上运行，非命令条件由独立评审员核对。失败轮次与运行日志一并保留在账本中，后续接手的 Agent 能直接看到先前方案为何被退回。

## 5. 启动自己的看板

启动一块常驻的个人看板：

```sh
swarm
```

预期输出：

```text
Orbit Swarm 已在后台启动。
打开看板（一次性登录链接）：http://127.0.0.1:4724/enter#…
以后重新打开看板：swarm open   ·   停止服务器：swarm down

四种开始方式：
  1. 接入已有的 Claude Code / Codex：  swarm connect
  2. 安装内置 Pi 并使用 API Key：      swarm pi install && swarm key add anthropic
  3. 不需要账户和密钥，先看示例：      swarm demo
  4. 加入同事的服务器：                swarm join swarm1-...
```

这会启动一块只有你能访问的空看板，关闭终端后继续运行。打开一次性链接登录，以后随时用 `swarm open` 获取新链接。停止服务运行 `swarm down`，重新启动运行 `swarm up`。

正式发行版首次启动时会打印一次提示，说明每日匿名用量与故障计数默认开启（首份报告至少在 24 小时后发出）。用 `swarm telemetry show` 查看待发内容，或用 `swarm telemetry off`、`DO_NOT_TRACK=1`、`SWARM_TELEMETRY=0` 立即关闭。

所有者命令（`swarm`、`swarm up`、`swarm connect`、`swarm demo`）请在普通终端窗口运行。在 Agent 会话的终端中（设置了 `PI_SESSION_ID` 或 `SWARM_ZONE`），`swarm` 会按该 Agent 身份运行，并要求对应的 `SWARM_DOOR` 套接字。

## 常见问题排查

| 现象 | 原因 | 处理方式 |
| --- | --- | --- |
| `swarm: command not found` | `~/.local/bin` 不在 `PATH` 中 | 执行安装脚本提示的 `export PATH=...` 行并重开终端 |
| 在 Agent 终端里所有者命令报错 | `PI_SESSION_ID` 或 `SWARM_ZONE` 切换了调用身份 | 切换到普通终端窗口再执行所有者命令 |
| 演示看板未自动打开浏览器 | 无图形界面或处于 SSH 会话 | 通过端口转发打开输出的 `http://127.0.0.1:.../enter#...` 地址，或使用 `swarm top` |
| 启动或环境检查失败 | Node 版本不符、端口冲突或残留锁 | 运行 `swarm doctor` 逐项检查 |

## 下一步

- **下一篇教程：** [接入你的 Agent](connect.zh-CN.md)，登记 Claude Code、Codex、Pi 或 API Key。
- **核心流程：** [提出需求并跟到底](request.zh-CN.md)，完成规划、校验与 Git 合入。
- **架构原理：** [Wiki 第 1 章：整体结构](../wiki/01-structure.zh-CN.md)，了解调度服务、守护进程、SQLite 存储与本机套接字。
- **参考手册：** [命令清单](../commands.md)与[错误码](../errors.md)。
