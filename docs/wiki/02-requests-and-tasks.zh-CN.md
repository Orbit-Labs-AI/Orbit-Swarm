# 2. 需求与任务

[English](02-requests-and-tasks.md) | 简体中文 | [全部章节](../README.zh-CN.md#wiki)

本章说明需求如何拆解为经过校验的任务依赖图、8 态任务状态机、达标循环语法以及计划查询命令。界面操作步骤见[提交需求并跟进](../guide/request.zh-CN.md)。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/diagrams/task-zh-dark.svg">
    <img src="../assets/diagrams/task-zh-light.svg" alt="从左到右六个状态：等待前置、可开始、进行中、测试中、合入中、已完成。条件未通过时从测试退回开发者进入下一轮。不再适配主线时从合入中退回。事后新增条件时已完成的任务会重新测试。任何未结束的状态都可转入已暂停或已取消：三轮未过或预算用尽时暂停，原因消除后从原处继续。" width="100%">
  </picture><br>
  <em>任务沿有向无环图（DAG）单向推进；检查失败、合入冲突或新增条件会按固定路径退回。</em>
</p>

## 从需求到任务

需求原文按行保存为带版本号的条目，修改某一行会递增该条目的版本。规划员编写任务书，让每个任务显式声明自己覆盖的需求条目。调度服务加载前会执行静态校验，若存在未覆盖条目、循环依赖或不可检查的条件，会直接拒绝并指出行号。

```text
### coastline: Print the harbour map
why: Keep map distances and labels in step.
done: chart: Both piers can be located without a key.
#### zoom: Double the scale
areas: map.mjs
tags: feature
budget: 200k tokens, 2 h
why: Make nearby piers easier to tell apart.
covers: 1
done when:
- check: unit
- clear: A reader can tell how distances are converted.
```

| 指令 | 作用范围 | 用途 |
| --- | --- | --- |
| `### id: title` | 顶层 | 声明模块或父任务 |
| `#### id: title` | 子级 | 在所属 `###` 块内声明子任务 |
| `why:` | 任务 | 为评审与后续轮次保留设计动机 |
| `areas:` | 任务 | 预计修改的文件或目录范围 |
| `tags:` | 任务 | 供调度偏好规则匹配的标签 |
| `budget:` | 任务 | 该任务的 Token、时长或金额上限 |
| `covers:` | 子任务 | 完成后满足的需求条目编号 |
| `done:` / `done when:` | 任务 | 命令检查或独立评审条件 |
| `until:` / `most:` | 循环 | 停止表达式与最大迭代轮数 |

运行 `swarm guide swarm-plan` 查看完整语法。人工编写任务书后，先执行 `swarm plan check book.md --request T2`（有错时退出码为 `2`），再用 `swarm plan load book.md --request T2` 加载。所有条目变为 `done` 后，需求进入人工验收。

### 任务状态机

`modules/task.mjs` 定义了八个任务状态。依赖边构成严格的有向无环图（DAG），因此拓扑顺序、最长关键链与完成度始终可计算。

| 状态 | 含义 | 常规下一状态 | 退回 / 终止路径 |
| --- | --- | --- | --- |
| `waiting` | 仍有前置任务未完成 | `ready` | `held`、`dropped` |
| `ready` | 前置已满足，可被调度 | `doing` | `held`、`dropped` |
| `doing` | 已分配给开发者会话 | `verify` | `held`、`dropped` |
| `verify` | 已提交，正在执行命令检查与独立评审 | `landing` | `doing`（条件失败）、`held`、`dropped` |
| `landing` | 排队合入分区目标分支 | `done` | `doing`（合入冲突或批次失败）、`held` |
| `done` | 依据已满足且已合入（绑定代码库时） | — | `verify`（事后新增条件） |
| `held` | 因预算、轮次上限或人工决定暂停 | 恢复原状态 | `dropped` |
| `dropped` | 永久取消，保留审计记录 | — | — |

## 任务为什么不动

任何停滞的任务都会在详情页和 `swarm dispatch show T34` 中给出明确原因。

| 常见原因 | 显示位置 | 处理方式 |
| --- | --- | --- |
| 前置任务未完成 | 依赖图与 `dispatch show` | 完成或取消前置任务 |
| 无可用账户或额度耗尽 | 调度报告与**运行**页 | 等待窗口恢复或补充账户 |
| 模型或偏好规则限制 | `swarm prefer list` | 调整规则或接入匹配程序 |
| 触发轮次或预算上限 | 状态 `held` 与**待你处理**通知 | 查看原因，提高上限或恢复执行 |
| 全局暂停 | `swarm halt list` | 执行 `swarm halt --off` 解除 |

任务从 `verify` 或 `landing` 退回时，会保留轮次计数并附上具体失败输出或冲突摘要，便于下一轮直接针对问题修正。

## 重复做，直到达标

单个任务或父组可以围绕量化指标循环迭代，直到表达式为真或达到上限：

```text
### fast: A route within 200 ms
until: speed.p95 < 200ms
most: 4
budget: $30
```

每轮都会记录实测指标与花费。若在 `until` 达标前耗尽 `most` 或 `budget`，任务自动转入 `held` 并请求人工决定，不会无限空转。由于任务依赖边不允许回指，循环始终收敛在当前任务节点内部。

## 和计划有关的命令

```sh
swarm task list
swarm task graph
swarm task chain T35
swarm module list
swarm task add "The scale is off after zooming twice" --zone core --type fix --tags bug
```

```text
35 open tasks, 3 steps deep
The longest chain: T34 → T35 → T36
Can begin now:
- T34 [ready] key: Explain the legend, 6 behind it
```

在任务图页面点击任务可高亮其上下游整条依赖链，点击标题可打开详情、轮次与依据。模块、分区、Agent、状态和单链都是同一张任务表的不同视图。自定义[任务类型](../guide/types.zh-CN.md)还可追加必填字段与验收规则。
