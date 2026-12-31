# 8. 长期运行

[English](08-running-for-months.md) | 简体中文 | [全部章节](../README.zh-CN.md#wiki)

写给有别人依靠这块看板的人。读完以后，你知道服务器自己照看什么，什么时候会通知你，需要多大空间，电脑坏了怎么办。操作步骤见[照看服务器](../guide/server.zh-CN.md)。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/diagrams/backup-zh-dark.svg">
    <img src="../assets/diagrams/backup-zh-light.svg" alt="凌晨四点的一次备份，按七秒的刻度画出。看板一直可以读写。先分批清理过期的内容，回收没人用的文件，用 0.8 秒复制数据库。副本在单独的文件夹里恢复，清点全部文件并读出一个任务。通过之后才收下它，换掉最旧的一份，再加密送到第二处并在那里读一遍。哪一步不成，就丢掉新的、保留旧的。" width="100%">
  </picture><br>
  <em>一份备份要试着恢复过才算数，其间看板照常读写。</em>
</p>

## 它自己照看什么

| 什么 | 什么时候 | 会怎样 |
| --- | --- | --- |
| 备份 | 每天凌晨四点 | 复制，试着恢复，清点，然后保留最近七份和四个星期日的 |
| 旧事件 | 每天夜里 | 普通事件 400 天后清除，投票、决策和权限记录保留 |
| 硬盘 | 一直 | 少于 20 GB 时提醒，少于 10 GB 时不再开始运行和上传，少于 2 GB 时停止写入 |
| 内存 | 一直 | 超过 1 GB（可通过 `memoryMost` 调低）时安静地重启；一天三次就算一个故障 |
| 日志 | 写入时 | `state/logs/hub.log` 满 10 MiB 自动轮转，保留 5 份（权限 `0600`） |
| 服务器卡住 | 每 10 秒看一次 | 25 秒没有回应就结束并重新启动 |
| 服务器反复出错 | 十分钟内五次 | 进入休息状态，内容照样能看，不开始新的工作，直到执行 `swarm server rest --off` |

备份超过 26 小时没有更新，你会收到通知。`swarm set backupAt 5` 改成别的时间，`swarm setting list backup` 列出还能设置什么。

## 需要多大空间

| 有多少人用 | 每天的事件和消息 | 一年后的数据库 | 一年的文件 |
| --- | --- | --- | --- |
| 一个人 | 5,000 和 500 | 0.8 GB | 1 到 2 GB |
| 十个人 | 20,000 和 3,000 | 3.4 GB | 5 到 15 GB |
| 三十个人 | 100,000 和 20,000 | 18 GB | 20 到 60 GB |

这些数字是按每条记录的大小估算的。同一块硬盘上有七份数据库副本，所以要按数据库的八倍再加上文件来准备。Agent 占用的内存比服务器多得多，空闲时每个 75 到 190 MB。

## 电脑坏了

你需要第二个地方的备份和恢复密钥。在新电脑上：

```sh
export SWARM_ROOT="$HOME/swarm-restored"
swarm server backup-key --import
swarm server restore /Volumes/Backup/orbit-swarm/2026-12-31
swarm server access-review
swarm up
```

备份以后写入的内容就没有了，除非你的另一台电脑上还有一份记录。重新开放入口之前，要把设备和权限看一遍，再用 `swarm server access-review --approve` 确认，因为备份之后可能有人已经被取消权限。如果旧电脑是被偷的，执行 `swarm server key --now`，它的密钥就作废了。

## 更新

程序不会自己更新。新版本先核对签名，在每块看板的副本上试运行，然后切换；之后十分钟里，旧版本随时可以自动换回来。`swarm update --bundle ./offline` 会生成一个文件夹，里面有给不联网的电脑用的全部内容，用 `sh install.sh --from ./offline` 安装。

## 搬到更大的电脑

```sh
swarm server move studio
```

这会把分区一个一个搬到已经连接的另一台电脑，大家照常工作，旧地址上会留下新地址。搬之前，先让 Agent 到别的电脑上运行，往往就够了，服务器可以独占这台电脑。

## 预演一次

没有人恢复过的备份，只能算是希望。`swarm server try` 会试着恢复，不改动任何东西。每年一次，用你抄下来的密钥，把第二个地方的备份恢复到另一台电脑上。
