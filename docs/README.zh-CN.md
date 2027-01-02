# 文档

[English](README.md) | 简体中文 | [Orbit Swarm](../README.zh-CN.md)

Orbit Swarm 文档按四条主线组织：快速上手路径、分步教程、十一章架构 Wiki，以及直接由运行程序生成的参考清单。

## 学习路径

| 如果你想 | 从这里开始 |
| --- | --- |
| 零账户快速体验 Orbit Swarm | `swarm demo`，随后阅读[最初十分钟](guide/start.zh-CN.md) |
| 用自己的 Agent 和代码库推进日常任务 | [接入你的 Agent](guide/connect.zh-CN.md)、[提出需求并跟到底](guide/request.zh-CN.md)与[回答与决定](guide/answer.zh-CN.md) |
| 跨同事或多台机器运维协作服务 | [邀请同事](guide/invite.zh-CN.md)、[照看服务器](guide/server.zh-CN.md)与 [Wiki 第 7–8 章](wiki/07-people-and-machines.zh-CN.md) |
| 评审系统架构、验证机制与安全边界 | [Wiki 第 1 章](wiki/01-structure.zh-CN.md)、[第 3 章](wiki/03-checks-and-landing.zh-CN.md)与[第 9 章](wiki/09-safety-and-privacy.zh-CN.md) |
| 扩展数据结构、脚本或内核模块 | [写一个自己的类型](guide/types.zh-CN.md)、[Wiki 第 10 章](wiki/10-types-modules-scripts.zh-CN.md)与[编写模块](../guide/module.md) |

## 教程

每篇教程用精确命令与预期状态变化带你走完一个完整流程。第 1 篇和第 4 篇可在 `swarm demo` 中零账户完成；其余教程需要你自己的 Agent 或代码库。

| 教程 | 前置条件 | 完成后得到 |
| --- | --- | --- |
| [最初十分钟](guide/start.zh-CN.md) | 已安装 `swarm` 或源码检出 | 观察演示 Swarm 运行，并回答它的一个提问 |
| [接入你的 Agent](guide/connect.zh-CN.md) | 至少一个受支持的编程 Agent | 完成发现、隔离试用并受额度约束的 Agent |
| [提出需求并跟到底](guide/request.zh-CN.md) | 已接入 Agent 与 Git 代码库 | 编号需求完成规划、检查、合入主线并可合并至你的分支 |
| [回答与决定](guide/answer.zh-CN.md) | `swarm demo` 或运行中的看板 | 集中处理提问与许可的队列，以及即时停止与恢复手段 |
| [邀请同事](guide/invite.zh-CN.md) | 运行中的调度服务 | 使用自有 Agent 协作单个获授分区的同事 |
| [照看服务器](guide/server.zh-CN.md) | 运行中的调度服务 | 由 launchd 或 systemd 自启动，并具备已演练恢复的异地备份 |
| [写一个自己的类型](guide/types.zh-CN.md) | 运行中的调度服务 | 由单个 JSON 文件驱动的表单、命令与列表视图 |

## Wiki

每一章回答一个架构或运维问题，说明底层机制、状态流转与能力边界。

| 章节 | 主题 | 回答的问题 |
| --- | --- | --- |
| [1. 它是怎样构成的](wiki/01-structure.zh-CN.md) | 基础架构 | 本机运行哪些进程、重启后保留什么、数据存放在何处 |
| [2. 需求与任务](wiki/02-requests-and-tasks.zh-CN.md) | 执行循环 | 需求如何转为任务依赖图，任务为何等待、重试或退回 |
| [3. 检查与合并](wiki/03-checks-and-landing.zh-CN.md) | 执行循环 | 什么证明任务完成、检查如何执行、合入的改动如何撤回 |
| [4. 消息与提问](wiki/04-messages-and-questions.zh-CN.md) | 执行循环 | Agent 如何协作、投票与审批何时结算、何时打断人工 |
| [5. 资料库](wiki/05-library.zh-CN.md) | 执行循环 | 知识如何做版本管理、检索并注入 Agent 上下文 |
| [6. Agent 与账户](wiki/06-agents-and-accounts.zh-CN.md) | 规模与运维 | 调度如何挑选 Agent、统计支出并强制执行账户额度 |
| [7. 成员与多台机器](wiki/07-people-and-machines.zh-CN.md) | 规模与运维 | 分区权限如何隔离同事，两台机器如何复制账本 |
| [8. 长期运行](wiki/08-running-for-months.zh-CN.md) | 规模与运维 | 留存清理、每晚演练恢复的备份与换机恢复如何运作 |
| [9. 安全与隐私](wiki/09-safety-and-privacy.zh-CN.md) | 安全边界 | 隔离、权限、guard、密钥与遥测分别保护什么、不保护什么 |
| [10. 类型、模块与脚本](wiki/10-types-modules-scripts.zh-CN.md) | 扩展能力 | 如何在不影响升级的前提下扩展类型、规则、脚本与模块 |
| [11. 出了问题怎么办](wiki/11-when-something-fails.zh-CN.md) | 故障恢复 | 如何排查调度服务、Agent、Linux 隔离与更新故障 |

## 参考

下列核心清单由 `node tools/docs.mjs --installed` 直接从注册表生成（仅英文版）；双语[功能矩阵数据库](reference/features.zh-CN.md)由 `node tools/features.mjs` 生成。终端帮助（例如 `swarm help demo`）会根据 `LANG` 或 `SWARM_LANG` 显示对应语言。

| 文档 | 内容 |
| --- | --- |
| [共享会话历史](shared-history.zh-CN.md) | 多个 Hub 上的历史保留、因果读取、任务上下文与模型输入证据 |
| [功能矩阵数据库](reference/features.zh-CN.md) | 将全部 69 项功能映射到 37 个模块、29 张核心表、343 条命令与文档的双语表格 |
| [命令](commands.md) | 全部 343 条 CLI 命令（228 个写操作与 115 个读操作），含参数与示例 |
| [HTTP 地址](http.md) | 协议 `1.1` 端点（`POST /do/NAME`、`GET /api/NAME`、SSE 事件流与对象暂存） |
| [错误](errors.md) | 全部 19 个错误码对应的 HTTP 状态码、退出码与含义 |
| [模块](modules.md) | 按启动顺序列出的 37 个模块、213 张 SQL 表、288 种事件与依赖关系 |
| [术语表](glossary.md) | 文档与界面统一使用的中英文术语对照 |
| [发布说明（0.1.0-rc.3）](release/0.1.0-rc.3.zh-CN.md) | 多机集群无分区需求派单修复、互联节点交互式任务调度修复、路由偏好完整模型名匹配与协调员 `swarm wait` 误报修复 |
| [发布说明（0.1.0-rc.2）](release/0.1.0-rc.2.zh-CN.md) | 多机视图与远端 Harness 展示修复、外网统计窗口 SQLite 授权修复、Pi 翻译扩展兼容与集群首次配对修复 |
| [发布说明（0.1.0-rc.1）](release/0.1.0-rc.1.zh-CN.md) | 首个公开候选版本：架构摘要、支持平台、签名公钥、已验证 Agent 与测试范围 |
| [编写模块](../guide/module.md) | 在源码中新增服务端模块的完整指南 |
| [图片的统一规范](assets/STYLE.zh-CN.md) | 图表与截图共用的配色、图标与布局约定 |
