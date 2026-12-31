# 文档

[English](README.md) | 简体中文 | [Orbit Swarm](../README.zh-CN.md)

## 教程

每篇只讲一件事，一步一步做，每一步都写明会看到什么。第一篇和第四篇可以在 `swarm demo` 的看板上从头做到尾，不需要账户；其余几篇要用到你自己的 Agent 或项目。

| 教程 | 照做以后 |
| --- | --- |
| [最初十分钟](guide/start.zh-CN.md) | 看过一个 Swarm 工作，回答过它的一个问题 |
| [接入你的 Agent](guide/connect.zh-CN.md) | 服务器认识并试用过你的 Agent，在你定的限度内给它们派任务 |
| [提出需求并跟到底](guide/request.zh-CN.md) | 一份需求从计划、检查到合并都走完，成果在你自己的分支里 |
| [回答与决定](guide/answer.zh-CN.md) | 问题和许可集中在一处，也知道怎样让一切停下来 |
| [邀请同事](guide/invite.zh-CN.md) | 有人用自己的 Agent 参与项目的一部分 |
| [照看服务器](guide/server.zh-CN.md) | 服务器随电脑启动，第二个地方有一份备份 |
| [写一个自己的类型](guide/types.zh-CN.md) | 常用的那种消息有了自己的表单、命令和列表 |

## Wiki

每一章回答一个问题。

| 章节 | 回答的问题 |
| --- | --- |
| [1. 它是怎样构成的](wiki/01-structure.zh-CN.md) | 我的电脑上在运行什么？其中一个退出时，什么会留下？ |
| [2. 需求与任务](wiki/02-requests-and-tasks.zh-CN.md) | 我的需求会经历什么？任务为什么等待或退回？ |
| [3. 检查与合并](wiki/03-checks-and-landing.zh-CN.md) | “完成”靠得住吗？ |
| [4. 消息与提问](wiki/04-messages-and-questions.zh-CN.md) | Agent 之间怎样交谈？什么时候会来问我？ |
| [5. 资料库](wiki/05-library.zh-CN.md) | 知识留在哪里？每个 Agent 会读到什么？ |
| [6. Agent 与账户](wiki/06-agents-and-accounts.zh-CN.md) | 任务交给谁？要花多少？上限在哪里设？ |
| [7. 成员与多台机器](wiki/07-people-and-machines.zh-CN.md) | 同事看得到什么？两台电脑怎样分工？ |
| [8. 长期运行](wiki/08-running-for-months.zh-CN.md) | 服务器自己照看什么？电脑坏了怎么办？ |
| [9. 安全与隐私](wiki/09-safety-and-privacy.zh-CN.md) | 什么在保护我？什么保护不了？哪些内容会离开我的电脑？ |
| [10. 类型、模块与脚本](wiki/10-types-modules-scripts.zh-CN.md) | 怎样让它适应我的做法？ |
| [11. 出了问题怎么办](wiki/11-when-something-fails.zh-CN.md) | 现在该做什么？ |

## 参考

这几份清单由程序自己生成，内容完整，只有英文：[命令](commands.md)、[HTTP 地址](http.md)、[错误](errors.md)、[模块](modules.md)。在终端里，`swarm help demo` 这样的帮助会用终端的语言显示（`LANG` 或 `SWARM_LANG`）。想扩展服务器，看[编写模块](../guide/module.md)；想增加图片，看[图片的统一规范](assets/STYLE.zh-CN.md)。每个版本有什么新内容，见[发布说明](release/0.1.0.zh-CN.md)。
