# 6. Agent 与账户

[English](06-agents-and-accounts.md) | 简体中文 | [全部章节](../README.zh-CN.md#wiki)

本章说明调度器如何为任务选派 Agent、如何识别停滞与偏航、如何管理订阅额度与费用上限、如何约束信任级别，以及内置适配哪些程序。接入步骤见[连接 Agent](../guide/connect.zh-CN.md)。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/plates/figures-zh-dark.webp">
    <img src="../assets/plates/figures-zh-light.webp" alt="三个窗口。上方：一天内完成 67 个任务。左下：200 毫秒内算出路线的两轮结果，410 毫秒降到 230 毫秒，对照虚线目标，并列出每轮耗时与费用。右下：一天内按模型分开的工作会话。" width="100%">
  </picture><br>
  <em>跨模型的吞吐、单轮花费与量化目标收敛轨迹。</em>
</p>

## 任务交给谁

对于每个 `ready` 任务，`dispatch` 先过滤合规候选，再综合四项指标排序：同类任务历史通过率、预计成本、账户剩余额度与机器空余容量。没有合规账户时任务保持排队，并在页面注明具体等待原因。

```sh
swarm dispatch show T34
swarm prefer add "type == 'docs'" --only pi --why "The guide is written in one voice."
swarm prefer list
```

偏好规则可按任务类型、分区、标签和优先级匹配。验收独立性由系统强制保证：评审会话绝不是作者本人，且在可用时优先选用不同模型家族。

## Agent 一直忙，却没进展

系统区分零成本的确定性停滞检测与按需触发的模型偏航复核：

| 信号 | 机制 | 动作 |
| --- | --- | --- |
| 在未改文件的情况下重复相同调用与返回 | 确定性规则（不消耗 Token） | 追问 Agent 当前阻塞原因 |
| 越界修改或耗时、花费异常 | 将脱敏摘录送往同机已接入的 Harness 复核（无工具、无工作树权限，费用计入本任务） | 结果不确定时不干预；确认偏航先发提醒；连续 3 次复核失败暂停向该模型提问 |

## 账户会用完什么

订阅账户追踪短周期窗口与周额度，API 密钥追踪金额预算。调度服务在**运行**页实时显示剩余配额，并在窗口见底前停止派发新任务，为人工交互留出余量。执行中的会话保留上下文，等待恢复或由其他账户接手新任务。

## 上限

```sh
swarm set dayBudget '$20'
swarm harness set codex --most 2
swarm task set T12 --line 'budget: $3'
swarm price list
swarm stats show usage --by zone
```

限额从全局逐层收紧到单个会话树（含其全部助手会话）：

| 限额层级 | 默认值 / 配置项 | 触发动作 |
| --- | --- | --- |
| 看板日预算 | `dayBudget` | 暂停派发新的付费任务 |
| Harness 并发 | `--most N` | 超出并发上限的任务排队等待 |
| 任务预算 | 任务行 `budget:` | 任务转入 `held`，等待人工决定 |
| 会话 `ceiling` | `$20`、`300` 轮、`8` 小时活跃时长（不含空闲与休眠） | 80% 通知负责人；100% 暂停会话与当前任务并在**待你处理**发出提示 |

通过 `swarm setting list ceiling` 查看默认配置。用 `swarm agent go NAME --more 2` 将上限翻倍并继续，或用 `swarm agent close NAME` 结束会话。缺失定价的服务商显示“未知”而不作猜测；订阅模式显示等效 API 金额。

## Agent 可以做什么

| `--trust` 级别 | 无需确认即可执行的操作 |
| --- | --- |
| `look` | 只读查看，不修改文件 |
| `work`（默认） | 修改自身任务工作树内的文件；其余操作先请示 |
| `all` | 底层程序允许的全部操作 |

```sh
swarm harness set pi --trust look
swarm agent set ada --effort high
swarm agent hold ada --why "Let us talk first"
swarm agent go ada --say "Go on with the west pier"
```

助手会话的信任级别绝不会高于发起它的主会话，其输出以消息形式返回给发起方。

## 支持哪些程序

内置适配器位于 `harness/` 目录（`play` 仅用于确定性测试，`gemini` 已弃用并由 `agy` 替代）：

| 接入方式 | 支持的 Harness |
| --- | --- |
| 原生适配器 | Claude Code（`claude`）、Codex（`codex`）、Pi（`pi`） |
| Agent Client Protocol（ACP） | Antigravity（`agy`）、DeepSeek Harness（`dsh`）、OpenCode（`opencode`）、GitHub Copilot CLI（`copilot`）、Qwen Code（`qwen`）、Kimi（`kimi`）、goose（`goose`） |

实测支持状态与日期见 [README](../../README.zh-CN.md)。自定义适配器可通过 `swarm harness add FILE` 注册。
