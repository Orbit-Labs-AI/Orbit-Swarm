# 6. Agent 与账户

[English](06-agents-and-accounts.md) | 简体中文 | [全部章节](../README.zh-CN.md#wiki)

写给为 Agent 付钱的人。读完以后，你知道服务器怎样选定由谁来做，账户会用完什么，上限在哪里设。怎样接入，见[接入你的 Agent](../guide/connect.zh-CN.md)。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/plates/figures-zh-dark.webp">
    <img src="../assets/plates/figures-zh-light.webp" alt="三个窗口。上：一天里完成的 67 个任务。左下：模块“200 毫秒内算出路线”已做两轮，410 毫秒、230 毫秒，虚线是目标，附每轮的用时和费用。右下：一天里按模型划分的在工作的 Agent 数量。" width="100%">
  </picture><br>
  <em>进展到哪里、花了多少、离目标还有多远。</em>
</p>

## 任务交给谁

每个可以开始的任务，服务器都会比较有资格做它的 Agent：这个模型以前做这类工作做得怎样，一次大概要花多少，账户还剩多少，电脑有没有空位。任务宁可等着，也不会交给不允许做它的 Agent，它的页面会写明在等谁。

```sh
swarm dispatch show T34
swarm prefer add "type == 'docs'" --only pi --why "指南要由同一个作者来写。"
swarm prefer list
```

规定可以按任务的类型、分区、标签和优先级来写。检查的人从来不是做的人；只要有另一家的模型，就由它来检查。

## Agent 一直忙，却没进展

如果 Agent 反复调用同一工具，得到的结果相同，期间文件也没变，服务端会直接问它卡在哪里。这一步不用模型。

改了任务范围以外的文件，或用时和花费都远超平常，不一定说明跑题。任务允许且预算足够时，服务端可以通过本机已接入的 Harness 请模型判断。模型只看经过检查和遮盖的片段，不能使用工具，也不能访问工作目录。费用计入原任务。模型说不准，就不打扰 Agent；确认跑题，才先提醒它。连续三次判断失败后，服务端暂停向这个模型提问，直到重新检查 Harness。

## 账户会用完什么

订阅账户有几小时和一星期两个窗口，API Key 用的是钱。服务器读取程序报告的用量，显示在**运行**里，在窗口用完之前就停止派新任务，好给你自己留一些。用完以后，任务交给别的 Agent，或者等到服务商给出的时间。正在做任务的 Agent 保留自己的对话。

## 上限

```sh
swarm set dayBudget '$20'
swarm harness set codex --most 2
swarm task set T12 --line 'budget: $3'
swarm price list
swarm stats show usage --by zone
```

一天、一个任务、一组任务，以及一个 Agent 连同它的全部帮手，都可以有上限。每个新启动的 Agent 会话默认受 `ceiling` 设置限制——`$20`、`300` 轮、`8` 小时实际工作时间（空闲等待和电脑休眠不计入；可用 `swarm setting list ceiling` 查看）。用到八成时通知负责人；达到上限时会话与正在处理的任务一起暂停，并在**等你处理**里发出通知。用 `swarm agent go NAME --more 2` 可将上限翻倍并继续，或用 `swarm agent close NAME` 结束会话。价格来自各服务商的价目表；缺少价格时，统计里写“未知”，不会去猜。使用订阅账户时，金额表示同样的工作通过 API 要花多少钱。

## Agent 可以做什么

| `--trust` | 不用问就能做的事 |
| --- | --- |
| `look` | 只能读，不能改 |
| `work`，通常用这个 | 修改自己工作区里的文件，其他的先问 |
| `all` | 程序允许的一切 |

```sh
swarm harness set pi --trust look
swarm agent set ada --effort high
swarm agent hold ada --why "先谈一谈"
swarm agent go ada --say "接着做西边的码头"
```

帮手的权限不会超过叫它来的 Agent。别家的 Agent 更擅长某件事时，它们会互相请来帮忙，结果以消息的形式送回。

## 支持哪些程序

Claude Code、Codex 和 Pi 各有专门的适配器。Antigravity、Gemini CLI、OpenCode、DeepSeek Harness、goose、Qwen Code、Kimi 和 GitHub Copilot CLI 通过 Agent Client Protocol 接入。哪些试过、什么时候试的，见 [README](../../README.zh-CN.md#哪些-agent-试过)。`swarm harness add FILE` 可以加上另一种程序的说明。
