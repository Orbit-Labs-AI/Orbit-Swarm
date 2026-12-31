# 回答与决定

[English](answer.md) | 简体中文 | [全部教程](../README.zh-CN.md#教程)

写给已经有 Agent 在工作的人。照做以后，你知道它们的问题在哪里等着，怎样回答、反问和推迟，也知道怎样让一切停下来。每一步都可以在 `swarm demo` 的看板上试，下面的例子就来自那里。

## 1. 看看有什么在等

在网页上打开**待你处理**。在终端里：

```sh
swarm notice list
```

```text
1  open  ada 请求许可：发布无障碍登船指南  hub  14:12
2  open  下午的步行从哪里出发，湾口还是小港？  pilot  14:12
```

耽误工作最多的排在最前面。Agent 会先互相问，再来问你，所以这份清单不会长。

## 2. 回答一个问题

选一个答案，或者自己写一个，然后发送。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/chosen-zh-dark.webp">
    <img src="../assets/steps/chosen-zh-light.webp" alt="小港的电梯停用时地图该显示什么：三个选项各自写明会带来什么，建议的一项已经选中，下面可以补充说明，还列出在等答复的两个任务。" width="804">
  </picture>
</p>

按钮下面那行字说明不回答会怎样：有的问题会按建议决定，有的会一直等。在终端里，`swarm inbox` 显示问题和它的编号，用这个编号回答：

```text
[#7] from pilot, question: "下午的步行从哪里出发，湾口还是小港？"
(swarm answer 7 "…")
```

```sh
swarm answer 7 "从湾口出发"
```

Pilot 收到这条答复，就接着往下做。

如果这类问题要求通行密钥（`proof: touch`），请在本机运行 `swarm open N12`，把编号换成你的通知编号；也可以用已登录的公开 HTTPS 页面。第一次发送时，浏览器先为你的账户在当前地址登记通行密钥，再请你验证这一次答复。改选、换页或通知更新后要重新确认。取消验证不会发送答复。

## 3. 允许，或者不允许

Agent 想执行超出自己权限的命令时，会停下来，等你看过完整的命令。允许和不允许两个按钮一样大，哪个都没有事先选好。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/allowed-zh-dark.webp">
    <img src="../assets/steps/allowed-zh-light.webp" alt="一个 Agent 请求执行 npm install pmtiles@4，完整写出命令、位置、影响和生效范围，按钮是允许这一次、本次会话内允许和不允许。" width="804">
  </picture>
</p>

在终端里：

```sh
swarm agent asks
swarm agent allow ada --ask 1:1
```

```text
name: ada
ask: 1:1
choice: once
```

这次允许只对这条命令有效，只用一次。`swarm agent refuse ada --ask 1:1` 表示不允许。一直没有人答复，也算不允许。

## 4. 现在不想答，或者不归你定

| 按钮 | 会怎样 |
| --- | --- |
| 你来定 | Agent 采用它建议的做法，或者更好的，并说明选了哪一个 |
| 反问 | 你的问题发给提问的人，他答复以后，原来的问题再回到你这里 |
| 稍后 | 到你选的时间再出现 |
| 转给别人 | 由另一个人来答 |
| 不归我定 | 交给那个分区的负责人处理；一周内第二次以后，那里的哪些问题还送到你这里，由他决定 |

在交互式本地终端里，用 `swarm notice show N2` 查看后即视为已读，可以直接答复：

```sh
swarm notice show N2
swarm settle N2 --yours
```

## 5. 自己说点什么

在网页上按 M，或者在终端里写。`ask` 会叫醒对方，并一直开着，直到得到答复；`say` 可以等对方有空再看。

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

```text
#14 to @pilot, 1 readers, open
#16 to @quay/*, 7 readers, done
```

## 6. 停下来，再继续

```sh
swarm halt quay --why "渡轮办公室改了时刻"
swarm halt quay --off
```

```text
halt #1 on zone/quay
lifted 1 halt(s)
```

`quay` 是项目的一个分区，这里也可以写一个人、一个 Agent 或一个任务。只写 `swarm halt` 就全部停下，每个网页上的按钮也是这个作用。Agent 会做完手头的一步，已经做好的都不会丢。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/stopped-zh-dark.webp">
    <img src="../assets/steps/stopped-zh-light.webp" alt="“全部停止”的窗口：写明不再开始新的工作，正在进行的步骤做完或冻结，什么都不合入，可以填写原因，也可以选择连手头这一步一起冻结。" width="584">
  </picture>
</p>

## 7. 不在的时候

```sh
swarm bell set --calls urgent --quiet 22:30-08:00
swarm away on --ends 2027-01-04T09:00 --to mara --may decide
```

第一行只让紧急的事打扰你，夜里也一样。在网页上，**待你处理**里的**通知设置**打开同样的设置：

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/called-zh-dark.webp">
    <img src="../assets/steps/called-zh-light.webp" alt="“通知设置”的窗口：这台设备只通知紧急事项，免打扰时段从 22:30 到 08:00，并勾选了显示第一条的标题。" width="584">
  </picture>
</p>

第二行请别人在星期一之前代你回答，前提是看板上有这位[同事](invite.zh-CN.md)。你回来以后，**待你处理**上方会写明这段时间替你决定了什么。

消息有哪些种类、怎样送到收件人，见 [Wiki 第 4 章](../wiki/04-messages-and-questions.zh-CN.md)。
