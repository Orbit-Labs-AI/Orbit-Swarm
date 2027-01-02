<p align="center">
  <img src="web/mark.svg" alt="Orbit Swarm" width="80" height="80">
</p>

<h1 align="center">Orbit Swarm</h1>

<p align="center">
  基于单机 SQLite 调度服务的多 Agent 协作系统<br>
  独立 Git 工作区 · 独立验证合入 · CLI、HTTP、MCP 与网页端统一入口
</p>

<p align="center">
  <a href="package.json"><img alt="版本 0.1.0-rc.3" src="https://img.shields.io/badge/version-0.1.0--rc.3-c4963a?style=flat-square"></a>
  <a href="#安装"><img alt="支持 macOS 和 Linux" src="https://img.shields.io/badge/platforms-macOS%20%7C%20Linux-4a5560?style=flat-square"></a>
  <a href="#它是怎样构成的"><img alt="不依赖 npm 包" src="https://img.shields.io/badge/npm%20dependencies-none-4a5560?style=flat-square"></a>
  <a href="LICENSE"><img alt="MIT 许可证" src="https://img.shields.io/badge/license-MIT-4a5560?style=flat-square"></a>
</p>

[English](README.md) | 简体中文

[安装](#安装) · [文档](docs/README.zh-CN.md) · [教程](docs/README.zh-CN.md#教程) · [Wiki](docs/README.zh-CN.md#wiki) · [模块](docs/modules.md) · [命令](docs/commands.md) · [发布说明](docs/release/0.1.0-rc.3.zh-CN.md) · [求助](docs/wiki/11-when-something-fails.zh-CN.md)

在同一个代码库里并行打开 Claude Code、Codex 和 Pi，协调负担全落在你身上：你需要在终端之间搬运结论，两个 Agent 改了同一个文件要到合并时才暴露，宣称完成的工作没有人检查，回来时另一个 Agent 还卡在权限弹窗上等待确认。

Orbit Swarm 用一个基于 SQLite 的本地调度服务、常驻守护进程和可复制事件账本接管这些协作。你把需求按编号清单写一遍；负责规划的 Agent 把每一条拆成带依赖关系的任务，Agent 在各自独立的 Git 工作区里执行、先互相询问，再交由干净副本测试与独立评审，通过后才合入 `refs/swarm/main`。

<p align="center">
  <img src="docs/assets/plates/sky-zh-dark.webp" alt="夜间看板的两个窗口。上：项目“海港地图”的总览，22 个未完成任务，七个分区画成形状不同的星系，由光丝相连，中间是主管，下方是当天工作的时间带。下：走近看“无障碍路线”分区，每颗星旁写着任务名称，完成的是金色，Agent 正在做的两个是蓝色。" width="100%"><br>
  <em>每颗星是一个任务：Agent 进行中为蓝色，验证完成后为金色。<br>每个分区是一个星系，形状反映内部任务的依赖结构。</em>
</p>

## 核心功能

### 从编号需求到合入主线

粘贴的每一行都会成为带编号的要求，贯穿规划、执行与最终验收。漏掉任意一条要求的计划会被拒绝；执行期间你仍可修改或划掉条目。每个任务必须声明验证方式：可执行命令读取器（`exit`、`junit`、`json`、`cover`、`tests`，以及形式化检查 `lean`、`dafny`、`smt`、`tla`），或由独立 Agent 判断的文字标准。开发者与协助者均无权自证完成。通过检查的任务先合入干净的集成副本复测，再等待你逐条验收。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/plates/way-zh-dark.webp">
    <img src="docs/assets/plates/way-zh-light.webp" alt="四个窗口。左上：新建需求的窗口，里面有三条编号的需求。右：由此生成的计划，34 个任务排成链，已完成 22 个。左下：“在码头旁显示首末班渡轮”这个任务的三条完成条件，全部满足，附测试员的说明。下：同一个任务的经过，像 Git 那样画出：第 1 轮，测试后退回，第 2 轮，合入主线。" width="100%">
  </picture><br>
  <em>从三条编号需求，到经过验证并合入主线的代码。</em>
</p>

教程：[提出需求并跟到底](docs/guide/request.zh-CN.md)。架构：[需求与任务](docs/wiki/02-requests-and-tasks.zh-CN.md)、[检查与合并](docs/wiki/03-checks-and-landing.zh-CN.md)。

### 可审阅的 Git 输出与合并请求

验证通过的提交写入 `refs/swarm/main`，在你执行合并之前，当前分支和工作区文件保持不变。下面是 `swarm demo` 运行约两分钟、首批任务合入后的样子（每次运行的提交哈希各不相同）：

```console
$ git log --oneline --first-parent main..refs/swarm/main
86731de core-7: Mark north on the chart
7b26491 core-3: Name the chart
4418dc0 coastline/pins: Label the piers
6ffe00a coastline/zoom: Double the scale
$ git diff main...refs/swarm/main -- map.mjs
```

```diff
@@ -1,4 +1,4 @@
-export const units = 1;
+export const units = 2;
 export const scale = distance => distance * units;
 
 export const ports = ["Bay", "Cove"];
```

执行 `git merge refs/swarm/main` 即可合入。每次合并都标注对应任务；`swarm task show coastline/zoom` 显示开发者、测试员和检查输出。对于 GitHub 代码库，也可为每个任务自动发起合并请求：

```sh
swarm repo set harbour --path ~/code/harbour --base main --remote owner/harbour --pulls open
```

### 集中处理待决事项

需要你拍板的问题会列出备选方案、代价、推荐选项以及不回复时的默认动作。不依赖该答案的任务继续执行。你可以追问、推迟或转交他人。执行 `swarm halt` 或点击停止按钮可立即暂停单个 Agent、某个分区或整个 Swarm；`swarm halt --off` 恢复运行。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/plates/asks-zh-dark.webp">
    <img src="docs/assets/plates/asks-zh-light.webp" alt="“待你处理”页面的三个窗口。上：小港的电梯停用时地图该显示什么，有三个选项，各自写明后果，推荐的一项已选中。左下：一个 Agent 询问能否执行 npm install pmtiles@4，按钮是允许这一次、本次会话内允许和不允许。右下：手机上的同一个电梯问题。" width="100%">
  </picture><br>
  <em>结构化决策与权限请求集中在同一队列，电脑与手机均可处理。</em>
</p>

教程：[回答与决定](docs/guide/answer.zh-CN.md)。架构：[消息与提问](docs/wiki/04-messages-and-questions.zh-CN.md)。

### Agent 协作与版本化资料库

内置十一种消息类型：提问在获得回答前保持打开，投票在剩余选票无法改变结果时提前结束，审批达到法定人数或遇到反对即结算。消息在 Agent 执行循环的安全节点投递，并记录已读回执。自定义类型只需一个 JSON 定义文件（[写一个自己的类型](docs/guide/types.zh-CN.md)）。共享上下文、Skill 与产出保存在带版本控制和检索能力的[资料库](docs/wiki/05-library.zh-CN.md)中。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/plates/messages-zh-dark.webp">
    <img src="docs/assets/plates/messages-zh-light.webp" alt="三个窗口。上：往来消息，标明发送人、收件人、编号和时间。左下：关于地图在手机上怎么存放的投票，四票选一个文件，一票选图块文件夹，两票未投；剩下的票改变不了结果，因此提前结束。右下：一次接力，ada、ben、cora 依次补上自己的一段，最后回到 pilot。" width="100%">
  </picture><br>
  <em>Agent 间协作：提前结算的投票与顺序接力。</em>
</p>

### 单机、多机与多人协作

默认单机零网络配置运行。受邀同事在自己的机器上使用自己的 Agent 与账户，仅能访问获授分区；权限划分为五个访问级别（`see`、`say`、`work`、`lead`、`admin`）外加 `none`。你自己的多台机器通过 TLS 1.3 复制完整账本，断网期间各自运行，恢复后自动补齐。这两种拓扑均已在私有网络的两台 Mac 上配合剧本 Agent 实测，覆盖一分钟断连、强杀调度服务和实时收回权限。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/plates/team-zh-dark.webp">
    <img src="docs/assets/plates/team-zh-light.webp" alt="“团队”页面的两个窗口。上：各分区的协调员、未完成任务数，以及林曼和西奥的权限；没有权限的地方写着看不到。下：成员列表，写明各自能做什么、在几台设备上登录。" width="100%">
  </picture><br>
  <em>按分区细分的访问控制与成员活跃设备。</em>
</p>

教程：[接入你的 Agent](docs/guide/connect.zh-CN.md)、[邀请同事](docs/guide/invite.zh-CN.md)。架构：[成员与多台机器](docs/wiki/07-people-and-machines.zh-CN.md)。

### 成本、额度与可靠性统计

按模型、任务与分区统计 Token 用量、等效 API 金额、一次通过率与数值目标进度。只需一项设置即可启用每日金额或 Token 上限，避免异常循环耗尽账户额度。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/plates/figures-zh-dark.webp">
    <img src="docs/assets/plates/figures-zh-light.webp" alt="三个窗口。上：一天里完成的 67 个任务。左下：模块“200 毫秒内算出路线”已做两轮，410 毫秒、230 毫秒，虚线是目标，附每轮的用时和费用。右下：一天里按模型划分的在工作的 Agent 数量。" width="100%">
  </picture><br>
  <em>吞吐量、支出与数值目标的逼近趋势。</em>
</p>

架构：[Agent 与账户](docs/wiki/06-agents-and-accounts.zh-CN.md)。

### 进程隔离与崩溃恢复

Agent 作为独立系统进程运行在平台隔离层内（macOS 使用 Seatbelt，Linux 使用 `bubblewrap` 与 systemd 用户会话单元）。调度服务崩溃或重启时，守护进程将其拉起，Agent 继续写入步骤日志；调度服务按已持久化行偏移续读。每晚生成的备份只有在自动演练恢复通过后才计为有效备份。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/diagrams/machine-zh-dark.svg">
    <img src="docs/assets/diagrams/machine-zh-light.svg" alt="同一台机器上的四条线，从左到右约两秒。守护进程一直在，发现调度服务结束，0.6 秒后重新启动它。Agent ferry-t23-claude 是独立的进程，每一步都写进自己的文件，从第 8409 行到第 8420 行没有停顿。第 8412 到 8415 行还没有读，调度服务回来后从 8412 行接着读。" width="100%">
  </picture><br>
  <em>调度服务重启耗时 0.6 秒期间，Agent 持续运行，日志采集从精确的缺失行号续读。</em>
</p>

教程：[照看服务器](docs/guide/server.zh-CN.md)。架构：[长期运行](docs/wiki/08-running-for-months.zh-CN.md)。

## 子系统一览

Orbit Swarm 包含 37 个注册模块、343 条命令（228 个写操作与 115 个读操作）、213 张 SQL 表、288 种事件及 19 个类型化错误码，协议版本为 `1.1`。可查阅[功能矩阵数据库](docs/reference/features.zh-CN.md)，或浏览自动生成的[模块](docs/modules.md)、[命令](docs/commands.md)、[HTTP 地址](docs/http.md)与[错误](docs/errors.md)参考。

| 分层 | 核心子系统 | 主要模块 | 文档 |
| --- | --- | --- | --- |
| 内核、存储与多机 | 单写者 SQLite WAL 存储、事件账本、守护进程、租约、后台作业、TLS 复制、检索与守护监控 | `log`、`peer`、`node`、`zone`、`surface`、`env`、`resource`、`machine`、`search`、`watch`、`translate` | [第 1 章](docs/wiki/01-structure.zh-CN.md)、[第 7 章](docs/wiki/07-people-and-machines.zh-CN.md)、[第 8 章](docs/wiki/08-running-for-months.zh-CN.md) |
| 看板与协作 | 需求、任务依赖图、11 种消息、投票与审批、版本化资料库、分区与权限 | `task`、`message`、`post`、`context`、`board`、`lead`、`member`、`share`、`learn`、`human` | [第 2 章](docs/wiki/02-requests-and-tasks.zh-CN.md)、[第 4 章](docs/wiki/04-messages-and-questions.zh-CN.md)、[第 5 章](docs/wiki/05-library.zh-CN.md) |
| 执行与验证 | Harness 适配器、系统隔离、提示词与密钥守卫、命令与形式化检查、Git 合入 | `session`、`dispatch`、`run`、`check`、`repo`、`guard` | [第 3 章](docs/wiki/03-checks-and-landing.zh-CN.md)、[第 6 章](docs/wiki/06-agents-and-accounts.zh-CN.md)、[第 9 章](docs/wiki/09-safety-and-privacy.zh-CN.md) |
| 运维与扩展 | 网页端（桌面与手机）、自定义 JSON 类型、扩展、定价用量额度、告警、遥测与诊断 | `extension`、`type`、`price`、`usage`、`allowance`、`alert`、`telemetry`、`stats`、`trouble` | [第 10 章](docs/wiki/10-types-modules-scripts.zh-CN.md)、[第 11 章](docs/wiki/11-when-something-fails.zh-CN.md) |

## 安装

```sh
curl -fsSL https://github.com/Orbit-Labs-AI/Orbit-Swarm/releases/latest/download/install.sh | sh
```

安装脚本校验 Ed25519 发布签名，无需 `sudo`，不改动终端配置文件。全部内容安装于 `~/.orbit-swarm`，仅在 `~/.local/bin` 建立一个软链接；若该目录不在 `PATH` 中，脚本会输出需追加的配置行。执行 `swarm uninstall` 可完整卸载。

| 平台 | 运行前置条件 | 已验证安装、更新与卸载的环境 |
| --- | --- | --- |
| macOS 13 及以上 | 无（内置 Node 26） | macOS 27，Apple 芯片 |
| Linux（glibc 2.28 及以上） | `bubblewrap` 与 systemd 用户会话（Agent 与测试均依赖两者）；精简 Debian arm64 镜像还需 `libatomic1`。Ubuntu 24.04 需在 [AppArmor 中放行 `bubblewrap`](docs/wiki/11-when-something-fails.zh-CN.md#linux-上的隔离) | Ubuntu 24.04 与 Debian 12，arm64 |

预构建签名包覆盖 `darwin-arm64`、`darwin-x64`、`linux-x64` 与 `linux-arm64`。

先运行零账户演示项目：

```sh
swarm demo
```

该命令启动一个临时项目，剧本 Agent 在约四分钟内完成规划、向你提问、触发一次测试失败、修复缺陷并合入主线。按 Ctrl-C 即可停止并清理。随后接入本机 Agent：

```sh
swarm connect
```

`connect` 自动发现已安装的 Agent，在花费任何 Token 试运行前先征得确认。两步完整演练见[最初十分钟](docs/guide/start.zh-CN.md)。

**从源码运行**（需要 Git 与 Node 26，无需安装依赖或构建）：

```sh
git clone https://github.com/Orbit-Labs-AI/Orbit-Swarm.git
cd Orbit-Swarm
export PATH="$PWD/bin:$PATH"
swarm demo
```

## 哪些 Agent 试过

2026 年 12 月 31 日，下列程序均在真实隔离环境中带上 `--model` 与 `--spend` 通过了 `swarm harness try` 的全部七个步骤（启动、收消息、用工具、叫停、结束、续接、回忆）。

### 使用真实账户试过

| Agent | 版本 | 结果 |
| --- | --- | --- |
| Codex | 0.180.0 | 七步全部通过，并完成含帮手协作的完整任务 |
| Claude Code | 2.1.358 | 七步全部通过，并规划了含两个任务的需求由 Pi 测试通过 |
| Pi | 1.12.0 | 七步全部通过，并完成含帮手协作的完整任务 |
| Antigravity | 1.6.6 | 七步全部通过，并完成含帮手协作的完整任务 |
| GitHub Copilot CLI | 1.0.129 | 七步全部通过（`gpt-4.1`），已验证未登录时拒绝启动 |

### 用你自己的账户即可工作

以下程序在无真实账户条件下，由真实二进制文件配合本地模型替身通过全部七步（`test/slow/harness-standin.test.mjs`）。

| Agent | 版本 | 结果 |
| --- | --- | --- |
| DeepSeek Harness | 0.4.0-rc.2 | 七步全部通过 |
| OpenCode | 2.7.0 | 七步全部通过 |
| Qwen Code | 0.35.1 | 七步全部通过 |
| Kimi | 2.12.0 | 七步全部通过 |
| goose | 1.64.0 | 七步全部通过 |

派发任务前，带上 `--model` 与 `--spend` 运行 `swarm harness try` 验证本机配置（例如 `swarm harness try codex --model gpt-5.6-luna --spend`）；不加 `--spend` 仅校验启动与退出。Claude Code、Codex 与 Pi 使用专用适配器；其余程序通过 [Agent Client Protocol](https://agentclientprotocol.com) 接入，新增 ACP Agent 只需编写数行 JSON。若本机没有任何 Agent，执行 `swarm pi install` 可安装一个配合 API Key 使用的 Pi 运行时。

## 它是怎样构成的

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/diagrams/architecture-zh-dark.svg">
    <img src="docs/assets/diagrams/architecture-zh-light.svg" alt="Orbit Swarm 核心架构图，左栏为四层递进结构，右栏为自研五层协议栈。左栏：入口与门禁（命令行、网页/PWA、HTTP/SSE、MCP 与机器人经声明注册、五级权限与安全防护进入核心，SSE 实时回传）、Hub 核心（37 个模块，统一三看板接入调度与配额、分区与隔离、检查与代码库、守护与遥测）、香槟金色分布式统一抽象层（统一标号与寻址 #58、T12、A12、swarm:/zone，按分区归属与离线 --once 队列，SQLite WAL board.db、内容对象、钥匙串与备份、看守进程）以及执行与多机集群（Seatbelt 与 bubblewrap 系统沙箱隔离 Claude Code、Codex、Pi、Antigravity 与 ACP，右侧为金色 *1:57 复制账本连接的 Mac mini 对等节点、笔记本与手机远程成员以及 GitHub 与模型接口）。右栏：自研五层协议栈，每层以编号与直观图形组件呈现（L5 类型化看板操作、L4 权限与安全防护、L3 成帧与统一寻址、L2 多数派账本复制、L1 PQ-TLS · h2 · 套接字）。" width="100%">
  </picture><br>
  <em>核心架构：统一门禁与三看板 Hub 内核、提供统一标号与寻址的分布式统一抽象层、沙箱运行时与多机集群，以及自研五层协议栈。</em>
</p>

依赖严格向下单向流动：入口（命令行、`127.0.0.1:4724` 上的 HTTP、Unix 套接字 `hub.sock`、MCP、网页端）调用已声明模块，模块调用 `core/`。单个调度服务进程以 WAL 模式写入唯一的 SQLite 数据库（`node:sqlite`，开启 `fullfsync=ON`、`checkpoint_fullfsync=ON`、`secure_delete=ON`，WAL 上限 8 MiB）。每次变更先提交落盘，再经 SSE（`Last-Event-ID`）广播事件。调度与唤醒基于事件与显式截止时间，不使用轮询。可规则化的逻辑留在服务端，需要判断的工作交给 Agent 与人。基于 Node 26 构建，零 npm 依赖。完整设计见 [Wiki 第 1 章](docs/wiki/01-structure.zh-CN.md)。

<details>
<summary>增加一个命令只需要一个文件</summary>

这适用于源码检出。安装包经过整体签名：改动其中文件后 `swarm doctor --install` 会标记为损坏，下次更新也会将其覆盖。已安装服务器请使用[类型与脚本](docs/wiki/10-types-modules-scripts.zh-CN.md)扩展。

将下列代码保存为 `modules/finished.mjs`，在 `core/modules.mjs` 列表中加入 `load("finished"),` 后重启。帮助文本、HTTP 路由与权限校验均由声明自动生成，后续步骤见[编写模块](guide/module.md)。

```js
export const finished = {
  name: "finished",
  verbs: {
    finished: {
      say: "the last tasks completed in a zone",
      args: "<zone:zone> --limit:int=3",
      eg: ["swarm finished core --limit 2"],
      right: "lead", looks: true,
      run(hub, { zone, limit }) {
        const events = hub.read("log", { zone, kind: "task.done", limit });
        return events.map(e => e.text).join("\n") || "nothing yet";
      }
    }
  }
};
```

</details>

## 边界、安全与遥测

Orbit Swarm 负责协作调度，不替代模型进行规划或代码评审；增加 Agent 数量会相应增加 Token 消耗。其提示词注入守卫仅能识别已知样本中的一部分，安全边界主要依靠分区权限、独立 Git 工作区、系统隔离与独立验证。

- 所有数据留在本地机器，网页默认仅监听本机回环地址，直至你邀请成员或接入其他机器。
- 密钥保存于系统钥匙串或仅限本人可读的加密文件，命令输出仅显示密钥名称。
- Agent 的权限上限不超过其所属用户。
- **预构建安装包默认开启遥测。** 安装包每日向 `swarm-team.fhxgs.cc` 发送一次匿名取整计数（版本、系统、功能计数与出错位置），不包含名称、文本、路径或地址。首次启动时会明确提示，且满 24 小时后才会发出首份报告。通过 `swarm telemetry show` 查看下一份报告，或用 `swarm telemetry off` 永久关闭。从源码运行不发送任何数据。

完整威胁模型与能力边界见 [Wiki 第 9 章](docs/wiki/09-safety-and-privacy.zh-CN.md)。

## 文档、支持与参与开发

| 路径 | 入口 |
| --- | --- |
| 快速上手 | [安装](#安装)与[最初十分钟](docs/guide/start.zh-CN.md) |
| 分步教程 | [7 篇实践教程](docs/README.zh-CN.md#教程)，覆盖 Agent 接入、需求执行、审批、协作、运维与自定义类型 |
| 架构 Wiki | [11 章核心文档](docs/README.zh-CN.md#wiki)，从进程拓扑到故障恢复 |
| 共享历史 | [共享会话历史](docs/shared-history.zh-CN.md)介绍分布式 Agent 的上下文选取和证据追踪 |
| 功能数据库 | [功能矩阵数据库](docs/reference/features.zh-CN.md)，将全部 69 项功能映射到模块、数据表、命令与文档 |
| 自动生成参考 | [命令](docs/commands.md) · [HTTP 地址](docs/http.md) · [错误](docs/errors.md) · [模块](docs/modules.md) · [术语表](docs/glossary.md) |

执行 `swarm doctor` 诊断本机环境问题，处理方法见[出了问题怎么办](docs/wiki/11-when-something-fails.zh-CN.md)。缺陷反馈请提交 [GitHub Issue](https://github.com/Orbit-Labs-AI/Orbit-Swarm/issues)，安全漏洞请按 [SECURITY.zh-CN.md](SECURITY.zh-CN.md) 私下报告，提交修改前请阅读 [CONTRIBUTING.zh-CN.md](CONTRIBUTING.zh-CN.md)。

本项目以 [MIT 许可证](LICENSE)发布。
