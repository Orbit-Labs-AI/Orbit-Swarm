# 回答与决定

[English](answer.md) | 简体中文 | [全部教程](../README.zh-CN.md)

本教程涵盖 Orbit Swarm 的全部人工决策控制：回答提问、批准或拒绝越权命令、推迟或转交待办通知、直接向 Agent 发消息、紧急暂停与恢复，以及配置免打扰时段与代管。每一步都可在 `swarm demo` 看板上直接演练。

| 项目 | 说明 |
| --- | --- |
| 用时 | 约 10 分钟 |
| 前置条件 | 一块有 Agent 在运行的看板（例如 `swarm demo`） |
| 上一篇 / 下一篇 | [提出需求并跟到底](request.zh-CN.md) / [邀请同事](invite.zh-CN.md) |

## 1. 查看待处理通知

在网页打开**待你处理**，或在终端列出待决通知：

```sh
swarm notice list
```

预期输出：

```text
1  open  ada 请求许可：发布无障碍登船指南  hub  14:12
2  open  下午的步行从哪里出发，湾口还是小港？  pilot  14:12
```

阻塞下游工作最多的条目排在最前。Agent 会先互相协调常规问题，只有需要人工授权的决定才会送到这里。

## 2. 回答问题

选定推荐项或填写自定义答复后发送：

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/chosen-zh-dark.webp">
    <img src="../assets/steps/chosen-zh-light.webp" alt="小港的电梯停用时地图该显示什么：三个选项各自写明会带来什么，建议的一项已经选中，下面可以补充说明，还列出在等答复的两个任务。" width="804">
  </picture>
</p>

按钮下方的提示说明超时策略（部分问题会按推荐项自动决定，其余则持续等待）。在终端中，`swarm inbox` 会打印用于回复的消息编号：

```text
[#7] from pilot, question: "下午的步行从哪里出发，湾口还是小港？"
(swarm answer 7 "…")
```

```sh
swarm answer 7 "从湾口出发"
```

Pilot 会立即收到答复并继续执行。

> **内部机制：** 当通知类型要求通行密钥验证（`proof: touch`）时，请在本地执行 `swarm open N12`（替换为实际通知编号）或打开已登录的 HTTPS 页面。浏览器首次使用会为当前地址登记 WebAuthn 通行密钥，并将签名断言直接绑定到本次答复。修改选项、切换地址或通知修订都会使旧断言失效；取消验证不会发送任何答复。

## 3. 允许或拒绝越权操作

当 Agent 尝试执行超出当前权限的命令时，执行会挂起，直到你审阅完整命令原文。允许与不允许按钮尺寸相同，且均不预选：

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/allowed-zh-dark.webp">
    <img src="../assets/steps/allowed-zh-light.webp" alt="一个 Agent 请求执行 npm install pmtiles@4，完整写出命令、位置、影响和生效范围，按钮是允许这一次、本次会话内允许和不允许。" width="804">
  </picture>
</p>

在终端操作：

```sh
swarm agent asks
swarm agent allow ada --ask 1:1
```

预期输出：

```text
name: ada
ask: 1:1
choice: once
```

这只授予该条命令的一次性许可。运行 `swarm agent refuse ada --ask 1:1` 可拒绝；超时无人应答同样视为拒绝。

## 4. 推迟、转交或退回通知

| 按钮 | 行为 |
| --- | --- |
| 你来定 | 指示 Agent 采用建议方案（或更优方案）并记录具体选择 |
| 反问 | 将你的疑问发回提问方，收到回复后原通知自动回到你这里 |
| 稍后 | 在指定时间到来前暂缓显示该通知 |
| 转给别人 | 将通知重新指派给其他成员 |
| 不归我定 | 转交分区负责人；一周内超过两次后，该分区后续哪些问题送达你由负责人筛选 |

在交互式本地终端中，执行 `swarm notice show N2` 会将该通知标为已读，随后即可直接处理：

```sh
swarm notice show N2
swarm settle N2 --yours
```

## 5. 向 Agent 与分区发消息

在网页按 `M`，或在终端发送。`ask` 会唤醒收件人并保持打开直到得到答复；`say` 投递后不阻塞等待：

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/written-zh-dark.webp">
    <img src="../assets/steps/written-zh-light.webp" alt="写消息的表单：选中了“提问”，有一句话说明它的作用；收件人是 @pilot，内容问两个码头的路线什么时候能在手机上试，得到一个答复就结束，最迟一天后。" width="788">
  </picture>
</p>

```sh
swarm ask "@pilot 步行几点开始？"
swarm say "@quay/* 步行改在周六。"
```

预期输出：

```text
#14 to @pilot, 1 readers, open
#16 to @quay/*, 7 readers, done
```

## 6. 暂停与恢复工作

暂停单个分区（也可指定成员、Agent 或任务），随后解除暂停：

```sh
swarm halt quay --why "渡轮办公室改了时刻"
swarm halt quay --off
```

预期输出：

```text
halt #1 on zone/quay
lifted 1 halt(s)
```

> **内部机制：** 不带目标执行 `swarm halt`（或点击任意页面的全局停止按钮）会立即写入持久化停止标记，停下整块看板。运行中的 Agent 会收尾或冻结当前步骤，期间不启动新任务且不合入任何改动。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/stopped-zh-dark.webp">
    <img src="../assets/steps/stopped-zh-light.webp" alt="“全部停止”的窗口：写明不再开始新的工作，正在进行的步骤做完或冻结，什么都不合入，可以填写原因，也可以选择连手头这一步一起冻结。" width="584">
  </picture>
</p>

## 7. 配置免打扰与代管

设置免打扰时段仅允许紧急事项提醒，并在外出期间授权同事代为决策：

```sh
swarm bell set --calls urgent --quiet 22:30-08:00
swarm away on --ends 2027-01-04T09:00 --to mara --may decide
```

网页上在**待你处理**下的**通知设置**中配置相同规则：

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/called-zh-dark.webp">
    <img src="../assets/steps/called-zh-light.webp" alt="“通知设置”的窗口：这台设备只通知紧急事项，免打扰时段从 22:30 到 08:00，并勾选了显示第一条的标题。" width="584">
  </picture>
</p>

代管功能要求看板上已有受邀的[同事](invite.zh-CN.md)。回来后，**待你处理**上方的横幅会汇总外出期间的每一项代决结果。

## 常见问题排查

| 现象 | 原因 | 处理方式 |
| --- | --- | --- |
| `settle` 提示尚未阅读 | 终端处置前需先读取通知正文 | 先执行 `swarm notice show <编号>`，再执行 `swarm settle` |
| 处理时浏览器弹出通行密钥验证 | 通知类型启用了 `proof: touch` | 通过 `swarm open <编号>` 或 HTTPS 页面完成 WebAuthn 确认 |
| 批准后 Agent 仍未继续 | 全局或分区暂停标记仍生效 | 运行 `swarm halt <目标> --off` 解除暂停 |

## 下一步

- **上一篇 / 下一篇：** [提出需求并跟到底](request.zh-CN.md) / [邀请同事](invite.zh-CN.md)。
- **架构原理：** [Wiki 第 4 章：消息与提问](../wiki/04-messages-and-questions.zh-CN.md)说明消息类型、投递路由与升级机制。
- **参考手册：** [命令清单](../commands.md)。
