# 接入你的 Agent

[English](connect.md) | 简体中文 | [全部教程](../README.zh-CN.md)

本教程将电脑上已有的编程 Agent（Claude Code、Codex、Pi 等）或 API Key 登记到看板服务，完成七步运行时试用验证，配置路由偏好与预算上限，并启动一个交互式 Agent 会话。

| 项目 | 说明 |
| --- | --- |
| 用时 | 约 10 分钟 |
| 前置条件 | 已通过[最初十分钟](start.zh-CN.md)启动本机看板，且已安装至少一种编程 Agent CLI 或备有 API Key |
| 上一篇 / 下一篇 | [最初十分钟](start.zh-CN.md) / [提出需求并跟到底](request.zh-CN.md) |

## 1. 探测已安装的 Harness

在不调用任何模型的前提下，查看已安装的 Agent CLI 及其登录状态：

```sh
swarm connect --no-try
```

预期输出：

```text
  claude（2.1.358 (Claude Code)）—— 未登录：Run 'claude login' to sign in.
  codex（codex-cli 0.180.0）—— 已登录
  pi（1.12.0）—— 已登录
  agy（1.6.7）—— 已登录
```

这一步只读取版本与登录状态，不会修改任何 CLI 的配置。未登录的程序按提示完成登录后，重新执行上述命令即可。

> **内部机制：** Orbit Swarm 将各个 Harness 的认证文件与凭证保留在看板数据库之外。调度服务只保存能力元数据、版本号、试用结果与并发上限。

## 2. 运行七步试用验证

指定模型运行兼容性试用，并查看注册列表：

```sh
swarm harness try codex --model gpt-5.6-luna --spend
swarm harness list
```

预期输出：

```text
Codex · 0.180.0 · good · 7/7 steps passed
```

试用验证七项必需行为：启动、接收消息、调用工具、回合中途停止、正常退出、恢复会话以及回忆先前上下文。该步骤会产生真实模型调用，因此必须显式传入 `--model` 和 `--spend`。可用 `swarm model list` 查看模型清单；未通过试用的程序会标为 `未试用`，不会被分配任务。

2026 年 12 月 31 日实测中，Codex 耗时 21 秒（0.7 美分），Pi 耗时 8 秒（0.06 美分）。在**运行**的**工具接入**中查看每一步状态：

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/tried-zh-dark.webp">
    <img src="../assets/steps/tried-zh-light.webp" alt="十个编程 Harness（Codex、Claude Code、Pi、Antigravity、OpenCode、DeepSeek Harness、goose、Qwen Code、Kimi 与 GitHub Copilot CLI），写明版本、账户和模型，试用的每一步都打了勾：启动、收到消息、使用工具、可中途停止、结束、可恢复会话、跨会话记忆。" width="1064">
  </picture>
</p>

> **内部机制：** 只有状态为 `good` 的 Harness 才会进入调度候选池。全部七项通过后才派单，可避免把任务交给无法恢复上下文或无法安全中断的程序。

## 3. 没有现成 Agent 时的起步方式

若电脑上尚未安装任何编程 CLI，可安装内置 Pi 并存入 API Key：

```sh
swarm pi install
swarm key add anthropic
```

`swarm pi install` 会把 Pi 安装在 `~/.orbit-swarm/pi/` 下的独立目录中。`swarm key add` 隐藏输入、向服务商校验密钥有效性，再存入系统钥匙串；建议使用带消费上限的密钥。如果不想使用任何账户或密钥，直接运行 `swarm demo`（`SWARM_DEMO=1` 仅用于让自定义自动化测试启用脚本化的 `play` Harness，不用于交互式开发）。

## 4. 按偏好与规则分配任务

为特定任务类别添加路由偏好，并查看规则表：

```sh
swarm prefer add "type == 'docs'" --first pi --why "写得好，也便宜。"
swarm prefer list
```

预期输出：

```text
1  user  type == 'docs'  first  pi  写得好，也便宜。  0 uses  cost unknown
```

| 参数 | 作用 |
| --- | --- |
| `--first` | 软偏好：在可用且未超预算时优先选用 |
| `--only` | 硬约束：匹配任务仅允许使用该 Harness 或模型 |
| `--never` | 硬排除：禁止匹配任务使用该 Harness 或模型 |

无规则命中时，调度器会根据任务类型与价格选择合适模型，并安排不同模型家族执行独立评审。

## 5. 设置预算与并发上限

设置每日预算上限与单个 Harness 的并发上限：

```sh
swarm set dayBudget '$20'
swarm harness set codex --most 2
```

- `swarm set dayBudget` 作用于整块看板（仅管理员可用）。到达上限后，新任务暂停至次日并记录原因。
- 加入他人看板的同事可用 `swarm member budget '$20'` 设置个人每日上限（用 `swarm member budget --off` 清除）。
- `--most` 限制本机同时运行的该 Harness Agent 数量。

各账户配额及重置时间在**运行**的**额度**中查看；历史开销在**统计**中查看。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/limits-zh-dark.webp">
    <img src="../assets/steps/limits-zh-light.webp" alt="四个账户，各有五小时和每周两种额度：用了百分之几、几点重新计算、按现在的速度够不够用，其中一个到 17:02 就会用完；每个账户旁边有“设定上限”和“停用”按钮。" width="100%">
  </picture>
</p>

## 6. 直接协作运行一个 Agent 会话

打开分区、启动独立 Agent 会话并接入其终端界面：

```sh
swarm zone open piers "码头的名称"
swarm agent start "核对两个码头的名称" --zone piers --name scout
swarm attach scout
```

省略 `--name` 时，调度服务会自动生成并打印会话名。从 `swarm attach` 退出不会终止后台运行的 Agent。若已在已登记的代码库目录中打开了自己的对话，运行 `swarm enter` 即可加入（不在已登记目录中时可加 `--zone`）。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/agent-zh-dark.webp">
    <img src="../assets/steps/agent-zh-light.webp" alt="Agent paths-t80-claude 的页面：此刻在做什么、用哪个模型、工作了 34 分钟、Token 和费用，这段时间的输出和上下文，正在做的任务，以及它得到的指令、技能和工具。" width="860">
  </picture>
</p>

> **内部机制：** 每个启动的 Agent 都会在当前用户专属的 `0700` 权限目录中获得一个私有 Unix 域套接字（`SWARM_DOOR`）。该 Agent 的所有看板调用都经由此通道进入，直接绑定身份与分区权限，无需共享令牌。

分区负责人可用 `swarm miss list --skill swarm-task` 按版本对比读过与未读过该 Skill 的会话首轮命令准确率。两边各满 30 次后显示 95% 置信区间（注意两组的任务难度可能不同）。

## 常见问题排查

| 现象 | 原因 | 处理方式 |
| --- | --- | --- |
| Harness 显示未登录 | 外部 CLI 登录失效或未登录 | 执行提示的登录命令（如 `claude login`），再重跑 `swarm connect --no-try` |
| Harness 始终为 `未试用` 且不接单 | 尚未通过七步试用 | 运行 `swarm harness try <名称> --model <模型ID> --spend` |
| Agent 因预算暂停 | 触及 `dayBudget` 或个人 `member budget` | 等待重置、调高上限，或用 `swarm model list` 选用低价模型 |
| `swarm key add` 校验失败 | 密钥无效或网络不可达 | 检查密钥权限与消费上限后重试 |

## 下一步

- **上一篇 / 下一篇：** [最初十分钟](start.zh-CN.md) / [提出需求并跟到底](request.zh-CN.md)。
- **架构原理：** [Wiki 第 6 章：Agent 与账户](../wiki/06-agents-and-accounts.zh-CN.md)，说明调度评分、模型家族隔离与配额窗口。
- **参考手册：** [命令清单](../commands.md)。
