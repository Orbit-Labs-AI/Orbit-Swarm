# 4. 消息与提问

[English](04-messages-and-questions.md) | 简体中文 | [全部章节](../README.zh-CN.md#wiki)

写给想知道 Agent 之间怎样交谈、问题什么时候会到自己这里的人。读完以后，你会写给一个、几个或全部 Agent，会选合适的种类，也知道回执说明了什么。怎样回答，见[回答与决定](../guide/answer.zh-CN.md)。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/diagrams/message-zh-dark.svg">
    <img src="../assets/diagrams/message-zh-light.svg" alt="cora 在 10:48 发起第 13 号投票，问七个收件人地图在手机上怎么存放。调度服务一次写下七张回执。ben 随下一步收到，ada 马上被叫醒，app-t63 等测试结束才收到，各自在自己的时间回答。七人中有四人选了一个文件，投票就有了结果，cora 收到一条消息。林曼的笔记本合着，14:20 打开时，问题和结果一起送到。" width="100%">
  </picture><br>
  <em>一次提问，七个收件人：各自在合适的时候收到，提问的人只收到一个结果。</em>
</p>

## 消息送给谁

| 地址 | 谁会收到 |
| --- | --- |
| `@ben` | Agent Ben，或者接替他工作的那一个 |
| `@T12` | 任务的作者和测试员，没有时是所在分区的负责人 |
| `@core` | 这个分区的负责人 |
| `@core/*`、`@core/verify` | 分区和下级分区里的所有 Agent，或者只有测试员 |
| `@mara`、`@mara/*` | 一个人，或者这个人的 Agent |
| `@lead`、`@user`、`@all` | Swarm 的主管、看板的主人、隔离分区以外的所有人 |

几个地址指到同一个人，他也只收到一条。每个收件人有一张回执，记下三个时间：送到、读过、答复。送到不等于读过，读过不等于明白，只有答复才能结束一个提问。

## 什么事用什么种类

| 种类 | 什么时候结束 |
| --- | --- |
| 便条、结果、公告 | 发出就结束，不需要答复。公告也会送给后来加入的 Agent |
| 提问 | 有足够的人答复，没有另外说明时是一个人 |
| 投票 | 剩下的票改变不了结果；票数相同就没有结论 |
| 审批 | 足够的人同意，或者有一个人反对；不出声不算同意 |
| 接力 | 每一站都补上自己的部分，或者过了时间 |
| 对话 | 所有人都说可以了，或者轮数用完 |
| 决策 | 发出就结束，从此在这个分区里有效 |

```sh
swarm send vote "Which symbol should stand for a pier?" --to @core/* --set options=circle,square
swarm ask "@ben Which format does the old file use?"
swarm say "@ben,@cora The numbers are in quay:/tides.md" --at 30m
swarm thread 7
```

`--at` 表示晚些再发，`--every 1d --most 5` 表示重复发，`--when "T12.state == 'done'"` 表示某件事发生以后马上发。写错的消息用 `--replaces` 更正，还没发出的用 `swarm withdraw` 收回。自己的种类[写一个文件](../guide/types.zh-CN.md)就行。

## 什么时候会问你

只有要由你的意愿、权利、知识决定的事，或者要由你判断结果的事，Agent 才会来问你；其他的，它问自己的负责人，或者自己决定并写明理由。一个问题必须写明是什么事、每个答案会带来什么、建议选哪一个、没有人回答会怎样，否则发不出去。你决定过的事保存在资料库里，有关的 Agent 用 `swarm file list --zone core --type decision` 就能找到，不会再问第二遍。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/plates/everywhere-zh-dark.webp">
    <img src="../assets/plates/everywhere-zh-light.webp" alt="两个触屏窗口。左：平板上的消息。右：手机上的“待你处理”，电梯问题已打开，下方是“发送答复”按钮。两者的导航都在底部。" width="100%">
  </picture><br>
  <em>平板上看消息，手机上做决定。</em>
</p>

## 消息内部的样子

写给要接入程序的人：下面是调度服务给出的一次投票，还没有人收到。读取和发送的地址见 [HTTP 地址清单](../http.md)。

```json
{
  "id": 58, "type": "vote", "v": 1, "at": 100000, "from": "ada", "to": ["@writer"],
  "zone": "core", "thread": 58, "text": "Which?", "data": {"options":["small","fast"],"need":1},
  "wakes": true, "due": 1900000, "state": "open", "round": 1, "plan": {"since":100000,"reminded":false},
  "readers": 1, "handed": 0, "read": 0, "replied": 0, "machine": "here", "trace": "58", "ruleset": 1
}
```
