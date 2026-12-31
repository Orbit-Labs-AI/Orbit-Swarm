# 接入你的 Agent

[English](connect.md) | 简体中文 | [全部教程](../README.zh-CN.md#教程)

写给电脑上已经有 Claude Code、Codex、Pi 或其他编程 Agent 的人，只有 API Key 也可以。照做以后，服务器认识它们，试用过它们，并在你定的限度内给它们派任务。

## 1. 看看已经有哪些

```sh
swarm connect --no-try
```

```text
  claude (2.1.358 (Claude Code)) — not signed in: Run 'claude login' to sign in.
  codex (codex-cli 0.180.0) — signed in
  pi (1.12.0) — signed in
  agy (1.6.7) — signed in
```

这一步只是查看，不调用模型，也不改这些程序的设置。哪个没有登录，就照平时的方法登录，再执行一遍。

## 2. 试用

```sh
swarm harness try codex --model gpt-5.6-luna --spend
swarm harness list
```

```text
Codex · 0.180.0 · good · 7/7 steps passed
```

试用共七步：Agent 要启动，收到消息，使用工具，在一轮中间被叫停，结束，之后接着做，还要记得先前说过的话。这会用到你的账户，所以要写明用哪个模型，并加上 `--spend`；有哪些模型，用 `swarm model list` 查看（尚未通过试用的程序会标为 `未试用`，通过后才会派发任务）。2026 年 12 月 31 日试用一次，Codex 用了 21 秒、0.7 美分，Pi 用了 8 秒、0.06 美分。通过试用的程序才会得到任务。网页上在**运行**里可以看到：

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/tried-zh-dark.webp">
    <img src="../assets/steps/tried-zh-light.webp" alt="三个 Harness：Codex、Claude Code 和 Pi，写明版本、账户和模型，试用的每一步都打了勾：启动、收到消息、使用工具、中途停下、结束、接着做、记得之前。" width="1064">
  </picture>
</p>

## 3. 还没有 Agent

```sh
swarm pi install
swarm key add anthropic
```

第一行装上 Pi，放在服务器旁边单独的文件夹里。第二行请你输入密钥，输入时不显示，验证以后存进系统的钥匙串。最好用一个设了消费上限的密钥。如果不想用任何账户或密钥，可以直接运行 `swarm demo` 体验完整流程（或在临时看板设置 `SWARM_DEMO=1`，使用内置的 `play` 脚本 Harness 试跑）。

## 4. 规定谁做什么

```sh
swarm prefer add "type == 'docs'" --first pi --why "写得好，也便宜。"
swarm prefer list
```

```text
1  user  type == 'docs'  first  pi  写得好，也便宜。  0 uses  cost unknown
```

`--first` 是优先，`--only` 和 `--never` 是必须遵守的规定。什么都不写时，服务器选很可能做好、价格也值得的 Agent，再让另一种模型来检查。

## 5. 设定上限

```sh
swarm set dayBudget '$20'
swarm harness set codex --most 2
```

`swarm set dayBudget` 是管理员调整整块看板每日预算的设置；当天的钱用完以后，任务会等到第二天并写明原因。加入别人看板的同事可以用 `swarm member budget '$20'` 设置自己的每日消费上限（用 `swarm member budget --off` 清除），也可以用 `--most` 控制自己这台电脑上该程序同时最多运行几个 Agent。每个账户的额度用了多少、什么时候重新计算，在**运行**里看；工作花了多少钱，在**统计**里看。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/limits-zh-dark.webp">
    <img src="../assets/steps/limits-zh-light.webp" alt="四个账户，各有五小时和每周两种额度：用了百分之几、几点重新计算、按现在的速度够不够用，其中一个到 17:02 就会用完；每个账户旁边有“设定上限”和“停用”按钮。" width="100%">
  </picture>
</p>

## 6. 自己和它一起做

```sh
swarm zone open piers "码头的名称"
swarm agent start "核对两个码头的名称" --zone piers --name scout
swarm attach scout
```

第一行开一个分区，也就是项目里有自己的 Agent 的一部分。第二行让一个 Agent 在那里做一件需求以外的事；不写 `--name` 时，服务器会取一个名字并显示出来。第三行在你的终端里打开这个 Agent 自己的界面，整段对话都在；你离开以后它接着做。你自己已经开着的对话，在已登记的代码仓库目录里输入 `swarm enter`（在其他目录可加上 `--zone`），也能参加进来。每个 Agent 都有自己的一页，写明它在做什么、花了多少、开始时得到了什么；下面这一页来自一个更大的项目：

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/agent-zh-dark.webp">
    <img src="../assets/steps/agent-zh-light.webp" alt="Agent paths-t80-claude 的页面：此刻在做什么、用哪个模型、工作了 34 分钟、Token 和费用，这段时间的输出和上下文，正在做的任务，以及它得到的说明、技能和工具。" width="860">
  </picture>
</p>

接下来：[提出需求并跟到底](request.zh-CN.md)。怎样选定 Agent、账户会用完什么，见 [Wiki 第 6 章](../wiki/06-agents-and-accounts.zh-CN.md)。

分区负责人可运行 `swarm miss list --skill swarm-task`，按版本查看读过这份 Skill 和没读过的会话各调用了多少次任务命令。两边各满 30 次，才显示一次写对的比例和 95% 区间。两组的任务难度可能不同，不能只凭差距判断这份说明是否有效。
