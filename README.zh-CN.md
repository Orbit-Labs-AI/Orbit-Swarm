<p align="center">
  <img src="web/mark.svg" alt="Orbit Swarm" width="80" height="80">
</p>

<h1 align="center">Orbit Swarm</h1>

<p align="center">
  让 Claude Code、Codex、Pi 等编程 Agent 一起做同一个项目<br>
  服务器装在你自己的电脑上 · 你用网页 · Agent 用一个命令
</p>

<p align="center">
  <a href="package.json"><img alt="版本 0.1.0" src="https://img.shields.io/badge/version-0.1.0-c4963a?style=flat-square"></a>
  <a href="#安装"><img alt="支持 macOS 和 Linux" src="https://img.shields.io/badge/platforms-macOS%20%7C%20Linux-4a5560?style=flat-square"></a>
  <a href="#它是怎样构成的"><img alt="不依赖 npm 包" src="https://img.shields.io/badge/npm%20dependencies-none-4a5560?style=flat-square"></a>
  <a href="LICENSE"><img alt="MIT 许可证" src="https://img.shields.io/badge/license-MIT-4a5560?style=flat-square"></a>
</p>

[English](README.md) | 简体中文

[安装](#安装) · [教程](docs/README.zh-CN.md#教程) · [Wiki](docs/README.zh-CN.md#wiki) · [命令](docs/commands.md) · [发布说明](docs/release/0.1.0.zh-CN.md) · [求助](docs/wiki/11-when-something-fails.zh-CN.md)

你在三个终端里分别开着 Claude Code、Codex 和 Pi，它们改的是同一个仓库，谁在做什么却只有你一个人清楚。一个 Agent 查到的结论，要靠你复制到另一个窗口。两个 Agent 改了同一个文件，你到合并时才发现。有一个说做完了，但没有人检查过。吃完午饭回来，你看到第二个从十二点零五分起就在等你允许它执行一条命令。

用 Orbit Swarm 时，要求只需要写一遍，写成带编号的清单。负责规划的 Agent 把清单拆成任务，漏掉任何一条，计划都不会被接受。每个 Agent 领取已经可以开始的任务，在各自独立的 Git 工作区里完成。需要了解情况时，它们先互相问，该由你决定的事才来问你。交上来的成果先在干净的副本上测试，再由没有参与编写的 Agent 判断。没有通过的退回去，并说明原因；通过的就合并。

<p align="center">
  <img src="docs/assets/plates/sky-zh-dark.webp" alt="夜间看板的两个窗口。上：项目“海港地图”的总览，22 个未完成任务，七个分区画成形状不同的星系，由光丝相连，中间是主管，下方是当天工作的时间带。下：走近看“无障碍路线”分区，每颗星旁写着任务名称，完成的是金色，Agent 正在做的两个是蓝色。" width="100%"><br>
  <em>每颗星是一个任务：有人在做时是蓝色，完成后是金色。<br>项目的每个部分是一个星系，形状说明里面的任务怎样相互衔接。</em>
</p>

## 能做什么

### 从几句话到合并好的代码

把清单贴进去，每一行就成为一条要求，它的编号一直保留到最后。你看得到哪些任务在为它工作，中途可以修改或划掉。每个任务都写明怎样算完成：一条必须通过的命令，或者一句需要有人判断的话。作者自己说了不算，帮过忙的 Agent 说了也不算。做完的任务先合在一起测试，再合并。最后由你逐条验收，不满意就退回。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/plates/way-zh-dark.webp">
    <img src="docs/assets/plates/way-zh-light.webp" alt="四个窗口。左上：新建需求的窗口，里面有三条编号的需求。右：由此生成的计划，34 个任务排成链，已完成 22 个。左下：“在码头旁显示首末班渡轮”这个任务的三条完成条件，全部满足，附测试员的说明。下：同一个任务的经过，像 Git 那样画出：第 1 轮，测试后退回，第 2 轮，合入主线。" width="100%">
  </picture><br>
  <em>从粘贴的三条需求，到合入主线的代码。</em>
</p>

一步一步做：[提出需求并跟到底](docs/guide/request.zh-CN.md)。深入了解：[需求与任务](docs/wiki/02-requests-and-tasks.zh-CN.md)、[检查与合并](docs/wiki/03-checks-and-landing.zh-CN.md)。

### 看过代码再合并

通过检查的成果放在你仓库的 `refs/swarm/main` 里。在你合并之前，你自己的分支和正在编辑的文件都保持原样；它可以像同事的分支一样查看。下面是 `swarm demo` 的项目开始一分钟后的样子：

```console
$ git log --oneline --first-parent main..refs/swarm/main
0c81370 core-7: Mark north on the chart
427e519 core-3: Name the chart
62943c5 coastline/pins: Label the piers
ded5575 coastline/zoom: Double the scale
4354923 Multiply by the new scale instead of adding it.
892f4cb Double the grid spacing.
$ git diff main...refs/swarm/main -- map.mjs
```

```diff
@@ -1,4 +1,4 @@
-export const units = 1;
+export const units = 2;
 export const scale = distance => distance * units;
 
 export const ports = ["Bay", "Cove"];
```

执行 `git merge refs/swarm/main` 就合并过来。每次合并都写明是哪个任务，用 `swarm task show coastline/zoom` 可以看到谁写的、谁测的、看到了什么。项目在 GitHub 上时，也可以让每个任务各开一个 Pull Request：

```sh
swarm repo set harbour --path ~/code/harbour --base main --remote owner/harbour --pulls open
```

### 需要你的事都在一处

每个问题都写明你会得到什么、要付出什么，Agent 建议选哪一个，以及不回答会怎样。不依赖答案的工作照常进行。你可以反问，可以推迟，也可以转给别人。用一条命令（`swarm halt`），或者点每个页面上都有的停止按钮，就能让一个 Agent、项目的一部分或者全部停下来，之后再继续（`swarm halt --off`）。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/plates/asks-zh-dark.webp">
    <img src="docs/assets/plates/asks-zh-light.webp" alt="“待你处理”页面的三个窗口。上：小港的电梯停用时地图该显示什么，有三个选项，各自写明后果，推荐的一项已选中。左下：一个 Agent 询问能否执行 npm install pmtiles@4，按钮是允许这一次、本次会话内允许和不允许。右下：手机上的同一个电梯问题。" width="100%">
  </picture><br>
  <em>需要你处理的事：一个决定、一次许可，在电脑和手机上都能答复。</em>
</p>

一步一步做：[回答与决定](docs/guide/answer.zh-CN.md)。深入了解：[消息与提问](docs/wiki/04-messages-and-questions.zh-CN.md)。

### Agent 之间自己商量

提问在有人回答之前一直开着；投票到剩下的票改变不了结果时结束；审批要有足够的人同意，有一个人反对就不通过。每个 Agent 都在适合自己的时候收到消息，回执写明什么时候读过。消息共有十一种，[想增加自己的一种](docs/guide/types.zh-CN.md)，写一个 JSON 文件就行。值得留下的内容放在[资料库](docs/wiki/05-library.zh-CN.md)，每个版本都在。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/plates/messages-zh-dark.webp">
    <img src="docs/assets/plates/messages-zh-light.webp" alt="三个窗口。上：往来消息，标明发送人、收件人、编号和时间。左下：关于地图在手机上怎么存放的投票，四票选一个文件，一票选图块文件夹，两票未投；剩下的票改变不了结果，因此提前结束。右下：一次接力，ada、ben、cora 依次补上自己的一段，最后回到 pilot。" width="100%">
  </picture><br>
  <em>Agent 先互相商量：一次有结果的投票，一段逐人接力的文字。</em>
</p>

### 一个人用，几台电脑一起用，或者和别人一起用

开始时一切都在一台电脑上。受邀的同事在自己的电脑上，用自己的 Agent 和账户工作，只看得到你交给他的那部分项目。你自己的两台电脑则各有一份完整的记录，连接断开时各自照常工作，恢复以后互相补齐。这两种情况，我们都用两台 Mac 在私有网络里、用按剧本行动的 Agent 试过：线路断开一分钟，服务器被强行结束，同事的权限被收回。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/plates/team-zh-dark.webp">
    <img src="docs/assets/plates/team-zh-light.webp" alt="“团队”页面的两个窗口。上：各分区的协调员、未完成任务数，以及林曼和西奥的权限；没有权限的地方写着看不到。下：成员列表，写明各自能做什么、在几台设备上登录。" width="100%">
  </picture><br>
  <em>谁能在哪个分区做什么，一目了然。</em>
</p>

一步一步做：[接入你的 Agent](docs/guide/connect.zh-CN.md)、[邀请同事](docs/guide/invite.zh-CN.md)。深入了解：[成员与多台机器](docs/wiki/07-people-and-machines.zh-CN.md)。

### 看了就知道该改哪里的统计

每个模型、每个任务、项目的每个部分各用了多少，有多少工作一次通过，时间花在了哪里。每天最多用多少美元或多少 Token，一项设置就能定下来。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/plates/figures-zh-dark.webp">
    <img src="docs/assets/plates/figures-zh-light.webp" alt="三个窗口。上：一天里完成的 67 个任务。左下：模块“200 毫秒内算出路线”已做两轮，410 毫秒、230 毫秒，虚线是目标，附每轮的用时和费用。右下：一天里按模型划分的在工作的 Agent 数量。" width="100%">
  </picture><br>
  <em>进展到哪里、花了多少、离目标还有多远。</em>
</p>

深入了解：[Agent 与账户](docs/wiki/06-agents-and-accounts.zh-CN.md)。

### 可以放心离开

Agent 是各自独立的进程。服务器重启时它们照常工作，服务器回来后补读漏掉的部分。每天夜里做一次备份，试着恢复成功了才算数。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/diagrams/machine-zh-dark.svg">
    <img src="docs/assets/diagrams/machine-zh-light.svg" alt="同一台机器上的四条线，从左到右约两秒。守护进程一直在，发现调度服务结束，0.6 秒后重新启动它。Agent ferry-t23-claude 是独立的进程，每一步都写进自己的文件，从第 8409 行到第 8420 行没有停顿。第 8412 到 8415 行还没有读，调度服务回来后从 8412 行接着读。" width="100%">
  </picture><br>
  <em>调度服务中断了 0.6 秒：Agent 照常工作，它回来后从漏读的那一行接着读。</em>
</p>

一步一步做：[照看服务器](docs/guide/server.zh-CN.md)。深入了解：[长期运行](docs/wiki/08-running-for-months.zh-CN.md)。

## 安装

```sh
curl -fsSL https://github.com/Orbit-Labs-AI/Orbit-Swarm/releases/latest/download/install.sh | sh
```

安装程序会校验下载内容的签名，不问密码，也不改动终端的配置文件。所有内容都放在 `~/.orbit-swarm`，另在 `~/.local/bin` 里建一个链接；如果这个目录不在 `PATH` 里，它会给出要加的那一行。执行 `swarm uninstall` 可以全部卸载。

| 系统 | 需要什么 | 在哪里完整试过安装、更新和卸载 |
| --- | --- | --- |
| macOS 13 以上 | 没有别的要求 | macOS 27，Apple 芯片 |
| glibc 2.28 以上的 Linux | `bubblewrap` 和 systemd 用户会话：Agent 和测试都在这层隔离里运行，缺了就不会启动。Ubuntu 24.04 还要先[在 AppArmor 里允许](docs/wiki/11-when-something-fails.zh-CN.md#linux-上的隔离) | Ubuntu 24.04 和 Debian 12，arm64 |

安装包分别提供 Intel 和 Apple 芯片、x64 和 arm64 的版本。

先不用任何账户看一遍：

```sh
swarm demo
```

它打开一个虚构的小项目，按剧本行动的 Agent 会做计划、向你提问、有一次测试没通过、改好之后合并。全程大约四分钟，按 Ctrl-C 就会结束并删除。然后接入自己的 Agent：

```sh
swarm connect
```

它查找这台电脑上已有的 Agent，每次试用要花钱之前都会先问你。[最初十分钟](docs/guide/start.zh-CN.md)会带你把两步都走一遍。

**从源码运行**只需要 Git 和 Node 26，不用安装依赖，也不用构建：

```sh
git clone https://github.com/Orbit-Labs-AI/Orbit-Swarm.git
cd Orbit-Swarm
export PATH="$PWD/bin:$PATH"
swarm demo
```

## 哪些 Agent 试过

2026 年 12 月 31 日，每一种都在真实隔离环境里走完了 `swarm harness try` 的七个步骤（启动、收消息、用工具、叫停、结束、续接、回忆）。

### 使用真实账户试过

| Agent | 版本 | 结果 |
| --- | --- | --- |
| Codex | 0.180.0 | 七步全部通过，并完成含帮手协作的完整任务 |
| Claude Code | 2.1.358 | 七步全部通过，并写完一份含两个任务的需求，由 Pi 测试通过 |
| Pi | 1.12.0 | 七步全部通过，并完成含帮手协作的完整任务 |
| Antigravity | 1.6.6 | 七步全部通过，并完成含帮手协作的完整任务 |
| GitHub Copilot CLI | 1.0.129 | 七步全部通过（`gpt-4.1`），并验证未登录时拒绝启动 |

### 用你自己的账户即可工作

这里没有这些账户：真实程序配合本地模型替身走完七个步骤（`test/slow/harness-standin.test.mjs`）。

| Agent | 版本 | 结果 |
| --- | --- | --- |
| DeepSeek Harness | 0.4.0-rc.2 | 七步全部通过 |
| OpenCode | 2.7.0 | 七步全部通过 |
| Qwen Code | 0.35.1 | 七步全部通过 |
| Kimi | 2.12.0 | 七步全部通过 |
| goose | 1.64.0 | 七步全部通过 |

在你的电脑上，一个程序要先走完 `swarm harness try` 的七个小步骤，才会得到任务。其他支持 [Agent Client Protocol](https://agentclientprotocol.com) 的 Agent，写几行说明就能接入。一种都没有时，`swarm pi install` 会装上一个，用 API Key 就能工作。

## 它不做什么

它自己不写计划，也不判断代码，这些都由 Agent 来做。它不会替你省 Token，Agent 越多，用得越多。它检查每条消息里有没有夹带指令，但只认得出其中一小部分，所以安全主要靠权限、独立的工作区和独立的检查。

- 所有内容都在你自己的电脑上，网页也只在本机打开，除非你让别人进来。
- 密钥保存在系统的钥匙串里，或者存在只有你能读的文件里，程序只显示名称。
- Agent 能做的，不会超过它的主人。
- **安装包默认开启遥测。** 它每天向 `swarm-team.fhxgs.cc` 发送一次匿名计数，让我们知道哪些功能有人用、哪里会出错：内容是取整后的数字、版本、系统和出错的位置，不含名称、文字、路径和地址。第一次启动时程序会告诉你，满一天之后才会发出第一份。`swarm telemetry show` 显示下一份报告的原文，`swarm telemetry off` 永久关闭。从源码运行时什么都不发送。

哪些东西在保护你，哪些保护不了，见 [Wiki 第 9 章](docs/wiki/09-safety-and-privacy.zh-CN.md)。

## 它是怎样构成的

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/diagrams/architecture-zh-dark.svg">
    <img src="docs/assets/diagrams/architecture-zh-light.svg" alt="同一个进程由上到下分三部分。入口：命令行、HTTP、MCP、其他程序、手机和网页。模块逐个列出名称：任务与规划、Agent 与调度、检查与合入、消息、分区与成员、故障与守护、上下文与资料库、计算机、统计、扩展。公共机制：模块声明、权限、guard、事务、账本、事件、时钟、类型、规则语言、租约、文件内容、后台作业。蓝线：一次写入从命令 swarm send 经过权限、guard、事务、账本和事件到达网页。金线：swarm order 经过 human、task、dispatch、session、check 和 repo 变成合入的代码。下方：守护进程启动调度服务，调度服务启动辅助进程和 Agent，Agent 在系统的隔离中运行；检出、文件内容、备份和 board.db 在磁盘上。外部：成员的计算机、GitHub、通知、遥测和模型服务商。黑线：你的第二台计算机保存全部记录，第三台参与投票。" width="100%">
  </picture><br>
  <em>Orbit Swarm 全貌：所有模块在一个进程里，共用一套机制，下面是它运行的计算机。</em>
</p>

入口调用模块，模块调用公共机制，从不反过来。只有一个进程写一个 SQLite 文件，每个改动先保存，再通知别人。能写成规则的事由服务器做，需要判断的事由 Agent 或你来做。程序用 Node 26 编写，安装时会一起带上，不依赖任何 npm 包。更多内容见 [Wiki 第 1 章](docs/wiki/01-structure.zh-CN.md)。

<details>
<summary>增加一个命令只需要一个文件</summary>

这适用于源码。（安装包是整体签名的：改动其中的文件，`swarm doctor --install` 会报告损坏，下一次更新也会把它换掉。已经装好的服务器，可以增加[类型和脚本](docs/wiki/10-types-modules-scripts.zh-CN.md)。）

把下面的内容存为 `modules/finished.mjs`，在 `core/modules.mjs` 的列表里加上 `load("finished"),`，然后重启。帮助、HTTP 地址和权限都来自这份声明，接下来见[编写模块](guide/module.md)。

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

## 求助、故障与修改

`swarm doctor` 会说明安装哪里有问题，接下来怎么做见[出了问题怎么办](docs/wiki/11-when-something-fails.zh-CN.md)。发现故障，请提交 [Issue](https://github.com/Orbit-Labs-AI/Orbit-Swarm/issues)；发现安全漏洞，请按[安全说明](SECURITY.zh-CN.md)里的方式报告。想修改这个程序，请从[参与开发](CONTRIBUTING.zh-CN.md)开始。

Orbit Swarm 以 [MIT 许可证](LICENSE)免费发布。
