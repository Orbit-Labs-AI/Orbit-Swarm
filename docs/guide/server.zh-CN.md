# 照看服务器

[English](server.md) | 简体中文 | [全部教程](../README.zh-CN.md#教程)

写给希望看板明天还在、明年也还在的人。照做以后，服务器随电脑启动，你知道怎样看它是否正常，第二个地方有一份备份，更新时也不用担心。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/diagrams/update-zh-dark.svg">
    <img src="../assets/diagrams/update-zh-light.svg" alt="七步：空闲，版本 0.1.0；核对签名；解包并逐个文件核对；在看板的副本上试运行；改一个链接完成切换；观察十分钟；0.1.2 生效。前几步有一步不过，就清掉新文件，什么都没有变。二十秒内没有就绪，或出错退出三次，自动换回旧版本。之后才发现问题，用 swarm update --back 回到旧程序，其间写入的内容都保留。" width="100%">
  </picture><br>
  <em>新版本先在副本上跑通才切换；十分钟内出问题，自动换回旧版本。</em>
</p>

## 1. 随电脑启动

```sh
swarm service on
swarm service show
```

之后你一登录，服务器就启动，意外退出时也会重新启动。`swarm service off` 取消。如果是一台没有人坐在前面的 Mac，还要在节能设置里关闭睡眠，并选择断电后自动开机。

要在同一台电脑上运行两套互不相干的安装（例如团队看板与遥测接收服务），请分别使用独立的 `SWARM_HOME`、本地端口 `SWARM_PORT` 和各自的服务标签：

```sh
SWARM_HOME="$HOME/.orbit-swarm" SWARM_PORT=4730 swarm service on --label org.example.swarm
SWARM_HOME="$HOME/.orbit-swarm-receiver" SWARM_PORT=4740 swarm service on --label org.example.swarm-receiver
```

## 2. 设好限额并看它是否正常

```sh
swarm doctor
swarm server show
```

```text
machine      ok      648.5 GB of disk and 8.9 GB of memory are free
service      ok      runs since 2026-12-31T04:31; keeper.lock held; hub.lock held
crashes      ok      no crash files in the last day
board        ok      whole, 0 MB, WAL 4 MB
backup       ok      latest backup is 0 h old
```

主人可在本机运行 `swarm doctor --drill`。先在临时示例看板中演练十二类故障，以后每月一次。同一原因连续失败三次就暂停。用 `swarm doctor --no-drill` 关闭。

如果这台电脑同时跑着别的程序，可以明确设置内存和磁盘阈值（自带运行时加后台只读线程常驻约 350–600 MiB RSS，建议 `memoryMost` 至少设为 `768`–`1024` MiB）；`state/logs/hub.log` 会按 10 MiB 自动轮转（保留 5 份，权限 `0600`）：

```sh
swarm set memoryMost 1024
swarm set diskMarks '[20, 10, 2]'
```

断电后，在原目录运行 `swarm up`。如果无法工作，命令会返回错误。用 `swarm server show` 查看原因，运行 `swarm doctor` 检查。磁盘空间不足时，清理后等下一次磁盘检查解除限制，重试前先核对已保存的内容。如果磁盘上的记录落后于上次心跳，服务器会暂停工作。请对照其他设备上的记录和外部操作回执，核实有无遗漏。确认记录完整或排除反复启动失败的原因后，再执行 `swarm server rest --off`。如果数据库损坏，请保留原目录，按第 4 节恢复已校验的备份。

断电时尚未写完的磁盘预留文件，Swarm 会继续补齐。如果日志提示预留文件路径已被占用，请先运行 `swarm down`，将 `state/spare` 移到看板目录之外妥善保管，再运行 `swarm up`。不要删除来历不明的文件。

`swarm doctor` 只检查，不改动。`swarm doctor --install --fix` 会修复可以放心修复的问题，例如指向程序的链接不见了。在网页上，这些内容在**运行**的**服务器**里——其中**遥测**一行会说明正式发行版在首次告知并满 24 小时后默认发送每日匿名计数，展示发出前的完整报告原文，并提供一键**停用**按钮（终端也可用 `swarm telemetry show` 查看、`swarm telemetry off` 关闭，或设置 `DO_NOT_TRACK=1`、`SWARM_TELEMETRY=0`）：

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/server-zh-dark.webp">
    <img src="../assets/steps/server-zh-light.webp" alt="服务器的状况：已经运行 6.7 小时；15:09 做的备份打开并读回过；硬盘还剩多少；公网入口四分钟前从外面试过；程序的版本；遥测状态、开关以及下一份报告原文。" width="868">
  </picture>
</p>

## 3. 在第二个地方放一份备份

每天凌晨四点，服务器复制一份自己的记录，试着恢复一次，保留最近七份，另外保留最近四个星期日的。它们都在同一块硬盘上，所以要再给一个地方：

```sh
swarm server backup-key show
swarm set backupTo /Volumes/Backup/orbit-swarm
swarm server backup
swarm server backups
```

```text
recovery key (shown once, 51a0f397708b4625):
SWB1-C0A5-C9CD-…
ok: Backup 2026-12-31T06-11-34-hand-4ceda62d… verified in 0.44 s.
```

放在第二个地方的备份是加密的。没有恢复密钥，谁也读不了，你自己也一样。现在就把它抄下来，放在这台电脑以外的地方。

## 4. 找回内容

```sh
swarm server try
swarm server fetch ~/.orbit-swarm/data/state/backups/2026-12-31 T14
```

第一行证明最新的备份能够恢复，不会改动任何东西。第二行把一个任务或一份资料作为新的一条取回来。在新电脑上，或者损坏以后要全部恢复时，从一个空文件夹开始：

```sh
export SWARM_ROOT="$HOME/swarm-restored"
swarm server backup-key --import
swarm server restore /Volumes/Backup/orbit-swarm/2026-12-31
swarm up
```

第二行会要你输入恢复密钥。核对设备、邀请和权限之前，其他设备暂时无法连接，`swarm state` 和 `swarm server show` 都会提醒你。核对备份之后的变更后，在本机终端运行 `swarm server access-review --approve` 重新开放入口。

备份保留看板上的记录，不会带回正在运行的 Agent 和它们的工作目录。恢复时中断的任务会暂停，你可以在「待你处理」里看到提醒。用 `swarm task list --state held` 查看暂停的任务，逐项核对备份之后的工作和外部操作回执，避免重复执行。确认后，运行 `swarm task free T1` 重新分配任务，把 T1 换成实际任务号。其他暂停仍然有效。

**从时间机器（Time Machine）或磁盘镜像恢复。** 为了避免两份看板同时写入，副本会暂停工作。`swarm up` 和被拒绝的命令会返回非零退出码。用 `swarm server show` 查看原因。停掉原看板，用 `state/backups` 或第二个备份位置中最新的已校验备份恢复。如果已连接的另一台电脑上有更新的记录，请从那台电脑恢复。

如果单机看板只剩一份镜像，请保留原件，另外复制完整的看板目录。把 `SWARM_ROOT` 指向这份副本，先运行 `swarm down`，再运行 `swarm server backup`。只有校验成功后，才用它打印的备份路径，按上面的步骤恢复到新的空目录。本地未加密备份不用导入密钥。校验失败时请保留文件，改用其他已校验的备份。

## 5. 更新

```sh
swarm update --check
swarm update
```

程序不会自己更新。新版本先经过核对，在看板的副本上试运行，然后才切换，步骤见上面的图。十分钟内出问题，会自动换回旧版本。之后你也可以自己用 `swarm update --back` 换回去，其间写入的内容都保留。

## 6. 收起已经完成的工作

```sh
swarm chapter close spring --zone harbour --dry
swarm chapter close spring --zone harbour
swarm chapter list
```

```text
would: preview chapter spring: 0 tasks, 0 sessions, 0 messages, 0 files
spring  closed  0 tasks  0 sessions  0 messages  0 files
```

收起一个阶段，会把完成的任务连同对话和文件移出视线，没有完成的留在原处。`swarm chapter reopen spring` 可以重新打开。

## 7. 全部带走

```sh
swarm server export ./board-export
swarm uninstall --keep-data
```

导出的内容包括任务、消息和文件，格式都是其他程序能读的。`swarm uninstall` 会列出要删除什么，问一次再执行，不会动你那些 Agent 的设置。

## 8. 运行遥测接收端

把遥测接收端放在独立的一套安装里，和日常看板不共用任何数据与更新。开启收集功能，并在关闭网页与访客的前提下打开本地环回入口：

```sh
swarm set collect true
swarm public on wss://collector.example.org/line --port 4741 --from-header cf-connecting-ip
```

在隧道或反向代理层，只把 `^/(telemetry|report)$` 转发到 `http://127.0.0.1:4741`，其余路径一律直接返回 `404`。客户端地址只保存在内存中用于限流，绝不落盘。接收端对每个来源、每个地址和全局流量限流（返回 `429`），在剩余磁盘触及 `diskMarks` 或数据库达到 `collectDisk` MiB 时以 `507` 暂停接收，并在夜间维护时自动封存每周汇总、清理超过 100 天的每日明细。

打开接收端本地网页：先转发同一端口（`ssh -N -L 4740:127.0.0.1:4740 your-server`），在服务器上运行 `swarm open --no-browser` 获取本地一次性链接，登录后访问 `http://127.0.0.1:4740/#/stats?tab=fleet`，即可查看集群四项统计——上报安装数、版本分布、系统分布与最常见故障——同时不向公网域名暴露任何网页界面。

一块看板需要多大空间，硬盘满了或者电脑坏了会怎样，见 [Wiki 第 8 章](../wiki/08-running-for-months.zh-CN.md)。

## 9. 交给另一位主人

原主人在自己的终端运行 `swarm server handoff ./handover`，核对共享分区名、任务标题和全区公告。隔离分区、私人任务、私信、文件、账户、密钥和授权留在原处。以后的抹除传不到这份记录。核对后在原命令末尾加 `--confirm DIGEST`（把 DIGEST 换成校验值）。内容变了，就要重新核对。

把目录交给继任者，另行核实校验值。继任者在全新安装上，邀请成员之前运行 `swarm server inherit ./handover DIGEST`。分区建好后不会自动派工。旧记录在 `state/previous-校验值.json`，其中的 `previous/user` 是原主人。旧任务不会重新执行。重新邀请成员，核对无误后再停用原来的服务。
