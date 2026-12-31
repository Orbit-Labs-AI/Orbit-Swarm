# 最初十分钟

[English](start.md) | 简体中文 | [全部教程](../README.zh-CN.md#教程)

写给刚刚见到 Orbit Swarm 的人。读完并照做以后，你看过一个 Swarm 怎样工作，回答过它的一个问题，也知道自己的项目需要准备什么。整个过程不需要任何账户。

## 1. 安装

```sh
curl -fsSL https://github.com/Orbit-Labs-AI/Orbit-Swarm/releases/latest/download/install.sh | sh
```

如果最后几行说 `~/.local/bin` 不在 `PATH` 里，就把那里给出的一行执行一遍。之后 `swarm version` 会答出版本号。也可以直接从源码目录运行，这时需要 Node 26 或更新的版本，命令是 `bin/swarm`。

## 2. 看一个 Swarm 工作

```sh
swarm demo
```

```text
Orbit Swarm · 海港地图：http://127.0.0.1:54321/enter#…
在终端里看：SWARM_HOME="…" SWARM_ROOT="…" swarm top
进入一个 Agent 的对话：SWARM_HOME="…" SWARM_ROOT="…" swarm attach ada
不需要密钥和账户。按 Ctrl-C 结束示例，临时看板随之删除。
```

浏览器会在一个空闲端口打开看板。按剧本行动的 Agent 用大约四分钟演完一个故事：绘制海港地图，整理渡轮时刻，安排一次步行导览。只有它们说的话是事先写好的，看板、Git 仓库、测试和合并都是真的。系统语言是中文时，它们说中文。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/began-zh-dark.webp">
    <img src="../assets/steps/began-zh-light.webp" alt="示例的总览：海港步行、地图、渡轮时刻和图册四个分区画成四个星系，正在做的任务是蓝色，完成的是金色，“待你处理”旁有一个红色数字，天空下方是时间带和播放按钮。" width="100%">
  </picture>
</p>

**总览**把任务画成星星。有人在做的任务是蓝色，完成的是金色，周围的小光点是 Agent。每个分区是项目的一个部分，画成一个星系，形状说明里面的任务怎样相互衔接：并排推进的每一串任务占一条旋臂；分几轮做的模块，或者同时推进许多任务的模块，绕成一个环；任务还少的时候，只是零散的几颗。天空下方的问号解释每一种标识。点一下星星会放大，再点一下就打开它。星图下方的横带是时间，往回拖可以看到事情是怎样变成现在这样的。

习惯用终端的话，第二行会在终端里打开同一块看板，第三行带你进入一个 Agent 的对话。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/plates/terminal-zh-dark.webp">
    <img src="../assets/plates/terminal-zh-light.webp" alt="三个窗口。上：swarm top，列出正在工作的 Agent，写明各自的任务、模型、已经工作多久、上下文和费用；下面是选中的一个和它最近的几步，还有等你处理的事。左下：命令 swarm task show T23 和它的回答。右下：网页上的同一个任务，返工一次后完成，36 项检查全部通过。" width="100%">
  </picture><br>
  <em>在终端里看同一个 Swarm。</em>
</p>

## 3. 回答一个问题

几秒钟以后，**待你处理**旁边会出现红色的数字，那里有两件事在等你。Ada 请你允许它发布无障碍登船指南。Pilot 想知道下午的步行从哪里出发，湾口还是小港，并写明两个选项各自的取舍和推荐项。两件都答复一下：允许 Ada 这一次，再在 Pilot 给出的选项里挑一个（推荐湾口），也可以自己写一条答复。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/waits-zh-dark.webp">
    <img src="../assets/steps/waits-zh-light.webp" alt="“待你处理”页面，有两件事在等：Ada 问可以不可以发布无障碍登船指南；下午的步行从湾口还是小港出发，这个问题已经打开，列出“从湾口出发”（推荐）和“从小港出发”两个选项，下面是“发送答复”按钮。" width="804">
  </picture>
</p>

Pilot 马上就接着做。它根据你的回答写下的内容在**资料库**里：

```text
下午的步行：在湾口集合，沿栏杆走到水边。
```

## 4. 看一次没通过的测试

打开**任务**，选中“把比例尺放大一倍”。第一轮里，作者把新的比例加了上去，而本来应该相乘。测试发现了这个错误，任务就退回给它。测试的输出在**运行**的**测试运行**里：

```text
AssertionError [ERR_ASSERTION]: 三个方格应当正好是三个地图单位。

5 !== 6
```

第二轮测试通过，再由另一个 Agent 读过改动，然后和“标注两个码头”一起合并。任务页留着整个经过：

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/failed-zh-dark.webp">
    <img src="../assets/steps/failed-zh-light.webp" alt="任务“把比例尺放大一倍”的经过，逐行写明时间：做出第一版，单元测试没有通过而退回，把相加改成相乘后重做，然后通过。" width="513">
  </picture>
</p>

看够了，就在终端里按 Ctrl-C，看板和它的文件夹随之删除。

## 5. 你自己的项目

```sh
swarm
```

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

这是你自己的看板，现在还是空的，只有你能打开，关掉终端也不会停。打开上面给出的一次性链接即可登录，以后随时执行 `swarm open` 获取新的登录链接。正式发行版首次启动时还会显示一次告知，说明每日匿名用量与故障计数默认开启（首份报告至少满 24 小时后才发出；随时可用 `swarm telemetry show` 查看下一份报告，或用 `swarm telemetry off`、`DO_NOT_TRACK=1`、`SWARM_TELEMETRY=0` 立即关闭）。接下来先[接入你的 Agent](connect.zh-CN.md)，再[提出需求并跟到底](request.zh-CN.md)。`swarm down` 停止服务器，`swarm up` 重新启动。

哪一步不成功，`swarm doctor` 会说明原因。
