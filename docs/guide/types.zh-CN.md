# 写一个自己的类型

[English](types.md) | 简体中文 | [全部教程](../README.zh-CN.md#教程)

写给经常重复写同一种消息、任务或笔记的人。照做以后，看板认识你这一种：有表单、命令和列表，缺了内容就不会发出去。不需要会编程。例子可以在 `swarm demo` 的看板上运行。

## 1. 先找一个相近的

```sh
swarm type list --board message
swarm type show message/relay
```

```text
message/relay@1  Relay
Goes along a route. Each station reads everything before it and adds its part; the whole returns to the sender.
A question reaches all readers at once. A relay builds one text, in order.
```

自己的类型总是从已有的类型来，沿用它的规则，只能收紧，不能放宽。任务、资料和检查也有类型：`--board task`、`--board context`、`--board check`。在网页上，它们都在**资料库**的**类型与标签**里：

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/kinds-zh-dark.webp">
    <img src="../assets/steps/kinds-zh-light.webp" alt="十一种消息里的四种：提问、接力、结果和投票，各自写明用来做什么、和相近的一种差在哪里、用过几次。" width="868">
  </picture>
</p>

## 2. 写文件

假设海港的人经常一起描述一条步行路线。接力很接近，但是会让人忘记写从哪里出发。把下面的内容存为 `walk.json`：

```json
{
  "board": "message", "id": "walk", "base": "relay", "title": "Walk", "zh": "走一遍",
  "about": "每个人写下自己那里的路标，再把路线传给下一个人。",
  "differs": "接力可以写任何内容。走一遍要写明从哪个码头出发，每一站最多等一个小时。",
  "fields": { "from": { "type": "text", "must": true, "zh": "起点", "about": "从哪个码头出发" } },
  "rules": { "due": "1h" }
}
```

`about` 说明它是什么，`differs` 说明它和相近的类型差在哪里，Agent 选择时会读这两句。`fields` 是表单里要填的内容，`rules` 是没有另外说明时采用的设置。

## 3. 加到看板上

```sh
swarm type add walk.json
```

```text
message/walk  valid
```

生效之前会先检查。字段拼错，或者有一条规则比接力还宽松，都不会被接受，并会指出在哪个位置。服务器不需要重启。加上 `--zone quay`，它就只在这个分区里有效，用命令写消息时可以使用。

## 4. 使用

```sh
swarm send walk "从湾口走到集市" --set "from=湾口" --to @ben,@cora --zone quay
```

```text
#4 to @ben, @cora, 1 readers, open
```

这里只有一个收件人，因为接力要等前一个人补上自己的部分，才会传给下一个。不写从哪里出发，就发不出去：

```text
a walk needs from: --set from=…
```

在网页上打开**写消息**，它在**自定义**里，并多出一栏“起点”：

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/own-zh-dark.webp">
    <img src="../assets/steps/own-zh-light.webp" alt="写“走一遍”这种消息的表单：说明它的用途，有收件人和正文，还有来自文件的“起点”一栏。" width="788">
  </picture>
</p>

## 5. 不再使用

```sh
swarm type drop message/walk "步行已经结束"
```

之后不能再写新的。已经有的保持原样，仍按开始时的规则进行。

更多例子在 [examples/types](../../examples/types)，其中有发布审批，也有一直重复到数值达标的任务。规则、命令和脚本的写法，见 [Wiki 第 10 章](../wiki/10-types-modules-scripts.zh-CN.md)。
