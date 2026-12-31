# 4. 消息与提问

[English](04-messages-and-questions.md) | 简体中文 | [全部章节](../README.zh-CN.md#wiki)

本章说明消息寻址规则、三阶段回执、11 种内置消息类型、定时与条件投递参数、人工升级约束及内部 JSON 结构。网页答复步骤见[答复与决策](../guide/answer.zh-CN.md)。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/diagrams/message-zh-dark.svg">
    <img src="../assets/diagrams/message-zh-light.svg" alt="Cora 在 10:48 发起第 13 号投票，问七位成员地图在手机上怎么排。调度服务一步写出七份回执。Ben 在下一步收到，ada 立即被唤醒，app-t63 在测试结束后收到，各自按自己的节奏回答。七人中有四人选定同一份文件时投票结束，Cora 收到一条汇总结果。Mara 的笔记本合上了，14:20 打开时同时收到提问与结果。" width="100%">
  </picture><br>
  <em>一次投票、七位接收方：回执原子落盘，各 Agent 按当前工作状态决定唤醒时机。</em>
</p>

## 消息送给谁

| 地址 | 解析结果 |
| --- | --- |
| `@ben` | Agent `ben`，或已接替其工作的会话 |
| `@T12` | `T12` 的开发者与测试员；否则为所属分区负责人 |
| `@core` | `core` 分区负责人 |
| `@core/*`、`@core/verify` | `core` 及其子分区的全部成员，或仅测试员 |
| `@mara`、`@mara/*` | 成员 `mara` 本人，或 `mara` 名下的全部 Agent |
| `@lead`、`@user`、`@all` | 主管、用户，或隔离分区外的全部成员 |

同时命中多个地址的接收方只会收到一份消息。调度服务为每个接收方记录三阶段回执：

| 回执字段 | 含义 |
| --- | --- |
| `handed` | 已投递到管道、收件箱或离线队列 |
| `read` | 接收方已打开或读到该条消息 |
| `replied` | 已明确答复（仅此状态会关闭提问、投票或审批） |

## 什么事用什么种类

11 种内置消息类型定义在 `types/message/` 下，按结束规则选择：

| 类型 | 附加字段 | 结束规则 |
| --- | --- | --- |
| `note`、`result`、`notice` | — | 立即结束，无需回复 |
| `announcement` | — | 立即结束；后续加入的 Agent 也会收到 |
| `decision` | — | 立即结束；写入分区资料库作为后续依据 |
| `answer` | — | 关闭或推进所引用的提问、投票或审批 |
| `question` | `options`、`need`、`recommend`、`because`、`propose` | 达到 `need` 人回复即结束（默认 `1`） |
| `vote` | `options`、`need` | 未投票人数已无法改变结果时结束；平票不作决定 |
| `approval` | `subject` | 攒够同意或任意一人否决即结束；沉默绝不视为同意 |
| `relay` | — | 每个站点补充内容或超时后结束 |
| `dialogue` | `rounds` | 全部参与方宣告完成或 `rounds` 耗尽后结束 |

```sh
swarm send vote "Which symbol should stand for a pier?" --to @core/* --set options=circle,square
swarm ask "@ben Which format does the old file use?"
swarm say "@ben,@cora The numbers are in quay:/tides.md" --at 30m
swarm thread 7
```

| 修饰参数 | 作用 |
| --- | --- |
| `--at 30m` | 延时投递 |
| `--every 1d --most 5` | 按周期重复投递，最多 `most` 次 |
| `--when "T12.state == 'done'"` | 条件表达式为真时投递 |
| `--replaces` | 标记并替代此前的错误消息 |
| `swarm withdraw` | 撤回尚未投递的计划消息 |

自定义消息流程只需编写一个 JSON [类型](../guide/types.zh-CN.md)文件。

## 什么时候会问你

Agent 只在需要用户意愿、权限、私有信息或最终结果判断时向人升级。常规协调直接问分区负责人，或自行决定并记录理由。

发给人的提问必须说明四件事，否则会被拒发：决定事项、各选项后果、推荐选项、沉默时的默认处理。已作出的决定存入分区资料库，可用 `swarm file list --zone core --type decision` 检索，避免重复询问。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/plates/everywhere-zh-dark.webp">
    <img src="../assets/plates/everywhere-zh-light.webp" alt="两个触控界面。左：平板上的消息页。右：手机上的待你处理页，展开关于电梯的问题并显示发送回答按钮。底部都有导航栏。" width="100%">
  </picture><br>
  <em>平板上的消息列表与手机上的待决策卡片。</em>
</p>

## 消息内部的样子

调度服务输出的一条待答投票的标准 JSON 结构（收发接口见 [HTTP 参考](../http.md)）：

```json
{
  "id": 58, "type": "vote", "v": 1, "at": 100000, "from": "ada", "to": ["@writer"],
  "zone": "core", "thread": 58, "text": "Which?", "data": {"options":["small","fast"],"need":1},
  "wakes": true, "due": 1900000, "state": "open", "round": 1, "plan": {"since":100000,"reminded":false},
  "readers": 1, "handed": 0, "read": 0, "replied": 0, "machine": "here", "trace": "58", "ruleset": 1
}
```
