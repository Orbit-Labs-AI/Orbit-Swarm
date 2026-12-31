# 编写自定义类型

[English](types.md) | 简体中文 | [全部教程](../README.zh-CN.md)

本教程无需编写代码即可定义一种自定义看板类型。完成后，看板会自动校验必填字段、在网页生成专属表单、拦截缺少参数的命令行发送，并支持在不破坏历史记录的前提下安全停用该类型。

| 项目 | 说明 |
| --- | --- |
| 用时 | 约 10 分钟 |
| 前置条件 | 一块运行中的看板（本例可直接在 `swarm demo` 上执行） |
| 上一篇 / 下一篇 | [照看服务器](server.zh-CN.md) / [Wiki 第 10 章](../wiki/10-types-modules-scripts.zh-CN.md) |

## 1. 查看基础类型

列出消息看板的内置类型，并查看最接近的候选定义：

```sh
swarm type list --board message
swarm type show message/relay
```

预期输出：

```text
message/relay@1  接力
依次交给各站，每站先读前文再补充自己的内容，最后交还发件人。
提问同时发给所有读者，接力则按顺序合写一份内容。
```

自定义类型必须继承自已有基础类型：沿用其规则，且只能收紧约束、不能放宽。任务、资料和检查同样支持该机制（`--board task`、`--board context`、`--board check`）。在网页上，可在**资料库**的**类型与标签**中浏览全部定义：

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/kinds-zh-dark.webp">
    <img src="../assets/steps/kinds-zh-light.webp" alt="十一种消息里的四种：提问、接力、结果和投票，各自写明用来做什么、和相近的一种差在哪里、用过几次。" width="868">
  </picture>
</p>

## 2. 编写类型定义文件

假设团队经常按顺序记录步行路线，需要强制填写起点码头并把每站等待上限收紧到 1 小时。将以下内容保存为 `walk.json`：

```json
{
  "board": "message", "id": "walk", "base": "relay", "title": "Walk", "zh": "走一遍",
  "about": "每个人写下自己那里的路标，再把路线传给下一个人。",
  "differs": "接力可以写任何内容。走一遍要写明从哪个码头出发，每一站最多等一个小时。",
  "fields": { "from": { "type": "text", "must": true, "zh": "起点", "about": "从哪个码头出发" } },
  "rules": { "due": "1h" }
}
```

| 字段 | 作用 |
| --- | --- |
| `about` / `differs` | 同时展示给人与 Agent，帮助模型选对类型 |
| `fields` | 表单输入项，在命令行与网页端同时校验 |
| `rules` | 默认约束，仅在比基础类型更严格时允许覆盖 |

## 3. 校验并注册类型

将 `walk.json` 注册到运行中的调度服务：

```sh
swarm type add walk.json
```

预期输出：

```text
message/walk  valid
```

> **内部机制：** 校验器在写入 SQLite 之前会检查字段名、类型以及规则单调性。字段拼写错误或比基础类型更宽松的规则会被拒绝，并指出具体路径。注册完成后实时生效，无需重启服务。加上 `--zone quay` 可将类型限定在该分区内供命令行发送。

## 4. 使用自定义类型发送消息

按路线发送一条 `walk` 消息：

```sh
swarm send walk "从湾口走到集市" --set "from=湾口" --to @ben,@cora --zone quay
```

预期输出：

```text
#4 to @ben, @cora, 1 readers, open
```

初始只有 `1 readers` 收到消息，因为 `relay` 按顺序传递：`@ben` 补充完毕后才会转给 `@cora`。缺少必填字段 `from` 时会被立即拒绝：

```text
a walk needs from: --set from=…
```

在网页上打开**写消息**，新类型会出现在**自定义**下，并自动生成“起点”输入框：

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/own-zh-dark.webp">
    <img src="../assets/steps/own-zh-light.webp" alt="写“走一遍”这种消息的表单：说明它的用途，有收件人和正文，还有来自文件的“起点”一栏。" width="100%">
  </picture>
</p>

## 5. 停用自定义类型

不再使用时，停用该类型：

```sh
swarm type drop message/walk "步行已经结束"
```

此后无法创建新的 `message/walk` 消息。已有记录保持不变，并继续按创建时的版本规则执行。

## 常见问题排查

| 现象 | 原因 | 处理方式 |
| --- | --- | --- |
| 规则被拒且提示比基础类型宽松 | 自定义规则放宽了 `base` 约束（如更长的 `due`） | 将规则收紧至不宽松于 `base` |
| `a walk needs from: --set from=…` | 命令行调用漏填必填字段 | 补充 `--set "from=<值>"` |
| 其他分区找不到该类型 | 注册时限定了 `--zone` | 全局注册，或在发送时使用匹配的 `--zone` |

## 下一步

- **更多示例：** 浏览 [examples/types](../../examples/types)，其中包含发布审批（`release.json`）、不稳定测试标签（`flaky.json`）以及达标循环任务。
- **深入原理：** [Wiki 第 10 章：类型、模块与脚本](../wiki/10-types-modules-scripts.zh-CN.md)介绍规则、自定义命令与脚本写法。
- **上一篇教程：** [照看服务器](server.zh-CN.md)。
