# 7. 成员与多台机器

[English](07-people-and-machines.md) | 简体中文 | [全部章节](../README.zh-CN.md#wiki)

写给看板上不止自己一个人，或者有第二台电脑的人。读完以后，你知道分区把什么隔开，成员的电脑上有什么，线路断开时会怎样。操作步骤见[邀请同事](../guide/invite.zh-CN.md)。2026 年 12 月 31 日，我们用两台 Mac 在私有网络里、用按剧本行动的 Agent 试过：两边的记录始终一致，线路断开一分钟时各自照常工作，恢复以后互相补齐；强行结束主管所在的服务器，另一台接手，旧的回来时被挡在外面；成员的 Agent 在他自己的电脑上工作，只看得到他的分区，权限收回后一秒之内就看不到了。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/diagrams/reach-zh-dark.svg">
    <img src="../assets/diagrams/reach-zh-light.svg" alt="左：一台笔记本，记录和 Agent 都在里面。中：一台 Mac mini 和一台笔记本各有一份完整的记录，mini 负责渡轮时刻和地图，笔记本负责手机应用，双方按日志互相补齐。右：团队服务器保存唯一一份记录，林曼和西奥的笔记本上只有自己的 Agent，手机用来查看和答复。" width="100%">
  </picture><br>
  <em>同一个程序，三种规模：区别只在完整的记录放在哪台机器上。</em>
</p>

## 分区与权限

项目分成若干分区，分区下面还可以有分区。Agent、任务、消息和文件都属于某一个。权限按分区授予，对下面的分区同样有效；隔离的分区例外，需要单独授权。

```sh
swarm zone open harbour.signs "地图标识"
swarm zone open survey "测绘数据" --isolated
swarm member grant mara lead --zone harbour
swarm member who harbour
```

五种权限是 `see`、`say`、`work`、`lead` 和 `admin`，后一种包含前面的全部。一个人无权看到的内容，不会出现在列表、计数、搜索结果和错误提示里，所以他连一点迹象也看不到。Agent 能做的不会超过它的主人。

## 成员的电脑

成员运行的是同一个程序（如果同一台电脑上还要保留个人看板，可以单独指定 `SWARM_ROOT`）。他的电脑保存自己的密钥、自己 Agent 的对话和工作区，不保存看板的副本；离开或被移除后，执行 `swarm down` 再运行 `swarm server leave` 即可解绑并保留本机 Agent 配置。他领取的任务在那里完成，费用从他的账户里出；他可以用 `swarm member budget '$20'` 在看板全局 `dayBudget` 之外为自己设置更严的个人每日上限，服务器从不保管他的密钥。他可以在限度内把 Agent、账户或机器借给别人，并看到谁用了多少。`--yes` 表示已经读过服务商的条款，因为很多服务商不允许共用账户：

```sh
swarm share add mini/codex @harbour/* --most '$5' --hours 09:00-18:00 --yes
swarm share list
```

线路断开时，他的 Agent 接着做手头的工作。这期间他写的内容先等着，线路恢复以后再发出，每一条只发一次。如果任务在这期间交给了别人，他的成果也不会丢，会和另一份并排放着，并通知双方。

## 自己的第二台电脑

自己的两台电脑可以各有一份完整的记录。每个分区由其中一台来写，两边互相补齐，所以在火车上，笔记本也能接着做它负责的分区。给两台电脑各取一个名字，由一直开着的那台主导：

```sh
# 在一直开着的那台上
swarm link init studio --bind 192.168.1.20 --port 4545

# 在笔记本上
swarm link init laptop --lead studio
```

```text
studio=ddfe94430455… 192.168.1.20:4545
laptop=2c291df74b9c…
```

两边各显示自己的名字和一长串代码。把代码告诉另一台，笔记本还要知道对方的地址：

```sh
# 在一直开着的那台上
swarm link add laptop=2c291df74b9c…

# 在笔记本上
swarm link add studio=ddfe94430455… --at 192.168.1.20:4545
```

```text
listening for laptop
linked to studio
```

之后，`swarm link show` 显示两台电脑从什么时候起连着，`swarm zone move harbour --home laptop` 把一个分区交给笔记本。

只有两台时，由一直开着的那台主导。它坏了，另一台分不清是它坏了还是线路断了，所以会等你说一声再接手。有第三个投票的，哪怕是只负责投票的小设备，就能自动接手。

## 给别人开的门

默认没有任何入口。`swarm public on` 只给受邀的设备开一个；挂在 Cloudflare Tunnel 等本地环回隧道后面时，加上 `--from-header cf-connecting-ip`，让限流按每个外部访客而不是 `127.0.0.1` 计数。加上 `--pages`，成员还可以用浏览器打开网页（手机端用 `swarm open --phone` 生成五分钟内有效的一次性登录码）。加上 `--guests` 才允许无账户只读旁观，而且只开放显式执行过 `swarm member grant guest see --zone harbour` 的普通分区：访客只能看到获授权分区里的公开任务、分区消息、非私有文件和进度计数，看不到隔离分区、未授权分区、全局消息、提醒、成员账户与费用、密钥，也不能写入。`swarm public off` 一次全部关闭。
