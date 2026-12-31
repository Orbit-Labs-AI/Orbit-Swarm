# 照看服务器

[English](server.md) | 简体中文 | [全部教程](../README.zh-CN.md)

本教程涵盖长期运行 Orbit Swarm 服务器的运维流程：随系统启动、资源阈值与健康检查、异地加密备份、恢复校验、可自动回滚的安全更新、阶段封存、数据导出、独立遥测接收端以及所有权移交。

| 项目 | 说明 |
| --- | --- |
| 用时 | 约 20 分钟 |
| 前置条件 | 一块运行中的本地看板；异地备份可选外置磁盘或第二个目录 |
| 上一篇 / 下一篇 | [邀请同事](invite.zh-CN.md) / [编写自定义类型](types.zh-CN.md) |

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/diagrams/update-zh-dark.svg">
    <img src="../assets/diagrams/update-zh-light.svg" alt="七步：空闲，版本 0.1.0；核对签名；解包并逐个文件核对；在看板的副本上试运行；改一个链接完成切换；观察十分钟；0.1.2 生效。前几步有一步不过，就清掉新文件，什么都没有变。二十秒内没有就绪，或出错退出三次，自动换回旧版本。之后才发现问题，用 swarm update --back 回到旧程序，其间写入的内容都保留。" width="100%">
  </picture><br>
  <em>新版本先在副本上跑通才切换；十分钟内出问题，自动换回旧版本。</em>
</p>

## 1. 设为随系统启动的服务

将服务器注册为登录后自启，并在意外退出时自动拉起：

```sh
swarm service on
swarm service show
```

运行 `swarm service off` 取消注册。在无人值守的 Mac 上，请关闭节能睡眠并开启断电后自动开机。

要在同一台机器上运行多套互不相干的安装（如团队看板与遥测接收端），请分别指定独立的 `SWARM_HOME`、本地端口 `SWARM_PORT` 和服务标签：

```sh
SWARM_HOME="$HOME/.orbit-swarm" SWARM_PORT=4730 swarm service on --label org.example.swarm
SWARM_HOME="$HOME/.orbit-swarm-receiver" SWARM_PORT=4740 swarm service on --label org.example.swarm-receiver
```

## 2. 设置资源阈值并检查健康状态

查看机器资源、锁文件、数据库完整性与备份时效：

```sh
swarm doctor
swarm server show
```

预期输出：

```text
机器        正常    磁盘可用 648.5 GB，内存可用 8.9 GB
服务        正常    自 2026-12-31 04:31 起运行；keeper.lock 已锁定，hub.lock 已锁定
崩溃记录      正常    最近一天无崩溃记录
看板数据库     正常    完整，0 MB，WAL 4 MB
备份        正常    最近一次备份在 0 小时前
```

> **内部机制：** 调度服务持有独占 SQLite 锁（`hub.lock`），限制 WAL 上限为 8 MiB，并预分配 64 MiB 磁盘应急空间（`state/spare`）。守护进程持有 `keeper.lock`，监控心跳，按 10 MiB 自动轮转 `state/logs/hub.log`（保留 5 份，权限 `0600`），并落盘崩溃记录。

所有者可在本机运行 `swarm doctor --drill`，立即并在之后每月一次于临时看板上演练十二类故障。同一故障连续失败三次会自动暂停，用 `swarm doctor --no-drill` 关闭。

在与其他服务共享资源的机器上，显式设置内存与磁盘阈值（自带运行时与后台读取线程约占 350–600 MiB RSS，建议将 `memoryMost` 设为 `768`–`1024` MiB 或更高）：

```sh
swarm set memoryMost 1024
swarm set diskMarks '[20, 10, 2]'
```

断电后在原目录运行 `swarm up`。若返回错误，先看 `swarm server show` 和 `swarm doctor`，清理磁盘后等待下次检查自动解除限制，并在重试前核对已保存内容。若落盘记录落后于上次心跳，工作会暂停：请对照其他设备记录和外部操作回执核实有无遗漏，确认后再执行 `swarm server rest --off`。数据库损坏时保留原目录并按第 4 节恢复已校验备份。

如果提示磁盘预留文件路径已被占用，先运行 `swarm down`，将 `state/spare` 移到看板目录之外保存，再运行 `swarm up`。切勿盲目删除来历不明的文件。

`swarm doctor` 为只读检查；`swarm doctor --install --fix` 可安全修复缺失软链接等问题。网页上在**运行**的**服务器**中查看同一信息。**遥测**一行会注明正式发行版在首次告知并满 24 小时后默认发送每日匿名计数，展示发出前的完整报告原文，并提供一键**停用**按钮（等价于 `swarm telemetry show`、`swarm telemetry off`、`DO_NOT_TRACK=1` 或 `SWARM_TELEMETRY=0`）：

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/server-zh-dark.webp">
    <img src="../assets/steps/server-zh-light.webp" alt="服务器的状况：已经运行 6.7 小时；15:09 做的备份打开并读回过；硬盘还剩多少；公网入口四分钟前从外面试过；程序的版本；遥测一行注明自行构建的版本不发送任何数据。" width="868">
  </picture>
</p>

## 3. 配置异地加密备份

每天凌晨 04:00，调度服务会生成快照并演练恢复，保留最近 7 份日备份与最近 4 个星期日备份（以及最近 2 份更新前备份）。配置第二处备份位置，防止单盘故障导致全损：

```sh
swarm server backup-key show
swarm set backupTo /Volumes/Backup/orbit-swarm
swarm server backup
swarm server backups
```

预期输出：

```text
recovery key (shown once, 51a0f397708b4625):
SWB1-C0A5-C9CD-…
ok: Backup 2026-12-31T06-11-34-hand-4ceda62d… verified in 0.44 s.
```

> **内部机制：** 异地备份采用 `SWB1` AES-256-GCM 封装格式（4 字节魔数 `SWB1`、8 字节密钥 ID、全新 96 位 nonce、密文与 16 字节校验标签），并将密钥 ID 与 POSIX 相对路径绑定为附加认证数据。请把恢复密钥抄存至本机以外；没有密钥则无法解密任何异地备份。

## 4. 校验与恢复备份

在不改动线上数据的前提下演练恢复最新备份，或将单个任务/资料作为新记录取回：

```sh
swarm server try
swarm server fetch ~/.orbit-swarm/data/state/backups/2026-12-31 T14
```

在新机器或数据库损坏后整库恢复时，先准备一个空的 `SWARM_ROOT`：

```sh
export SWARM_ROOT="$HOME/swarm-restored"
swarm server backup-key --import
swarm server restore /Volumes/Backup/orbit-swarm/2026-12-31
swarm up
```

完成设备、邀请与权限核对前，外部设备会被暂时拦下（`swarm state` 与 `swarm server show` 会给出提醒）。核对备份后的变更后，在本地终端执行 `swarm server access-review --approve` 恢复接入。

备份只保留看板记录，不保留运行中的 Agent 进程与工作目录。**待你处理**会列出恢复期间暂停的任务。用 `swarm task list --state held` 查看，核对外部回执以免重复执行副作用，再按实际任务号执行 `swarm task free T1` 逐项释放。

**从时间机器（Time Machine）或磁盘镜像恢复。** 复制的看板会自动暂停以防双写（`swarm up` 与被拒命令返回非零退出码）。查看 `swarm server show`，停掉原看板，改用最新已校验备份或记录更新的对等机器恢复。若仅剩单机镜像，保留原件并另复制完整目录，将 `SWARM_ROOT` 指向副本，依次执行 `swarm down` 与 `swarm server backup`；仅当校验通过时才按上述步骤恢复到新的空目录（本地未加密备份跳过密钥导入）。

## 5. 安全更新与自动回滚

检查并应用已签名的更新：

```sh
swarm update --check
swarm update
```

程序从不自动更新。每次更新都会校验签名、协商协议兼容性、先行备份、在副本上试运行新版本，最后原子切换 `current` 软链接。若新版本在 10 分钟观察窗口内未能就绪或反复崩溃，自动切回旧版本。日后也可用 `swarm update --back` 手工回退，且保留期间写入的数据。

## 6. 将已完成的工作封存为阶段

预览、封存并列出已完成阶段：

```sh
swarm chapter close spring --zone harbour --dry
swarm chapter close spring --zone harbour
swarm chapter list
```

预期输出：

```text
# swarm chapter close spring --zone harbour --dry
would: preview chapter spring: 0 tasks, 0 sessions, 0 messages, 0 files

# swarm chapter close spring --zone harbour
name: spring
state: closing
…

# swarm chapter list（收起完成后）
spring  closed  0 tasks  0 sessions  0 messages  0 files
```

封存在后台异步完成（`chapter close` 先返回 `state: closing`，完成后在 `swarm chapter list` 中变为 `closed`）。封存会把已完成的任务、会话与文件移出当前视图，未完成工作保持原样。需要时可用 `swarm chapter reopen spring` 重新打开。

## 7. 导出数据与卸载

以通用格式导出看板记录，或在保留数据目录的前提下卸载程序：

```sh
swarm server export ./board-export
swarm uninstall --keep-data
```

`swarm uninstall` 会先列出待删除路径并确认一次，不会修改任何外部编程 Agent 的配置。

## 8. 运行独立的遥测接收端

将遥测接收端部署在独立安装中，不与日常看板共用数据库或更新周期。开启收集并在关闭网页与访客的前提下打开本地环回入口：

```sh
swarm set collect true
swarm public on wss://collector.example.org/line --port 4741 --from-header cf-connecting-ip
```

在隧道或反向代理层仅把 `^/(telemetry|report)$` 转发至 `http://127.0.0.1:4741`，其余路径一律返回 `404`。客户端 IP 仅驻留内存用于限流，绝不落盘。接收端对单地址、单来源与全局流量限流（返回 `429`），剩余磁盘触及 `diskMarks` 或数据库达到 `collectDisk` MiB（默认 `512`）时返回 `507` 暂停接收；夜间维护自动封存每周汇总并清理超过 100 天的每日明细。

要在不暴露公网网页的前提下查看四项汇总统计（上报安装数、版本分布、系统分布与高频故障），先转发端口（`ssh -N -L 4740:127.0.0.1:4740 your-server`），在服务器运行 `swarm open --no-browser` 获取一次性链接，再访问 `http://127.0.0.1:4740/#/stats?tab=fleet`。

## 9. 移交看板所有权

原主人在本地终端运行 `swarm server handoff ./handover`，审阅列出的共享分区名、任务标题与公告（私有分区、私人任务、私信、文件、账户、密钥与授权留在原处，后续抹除不会传播至该快照）。核对无误后加上 `--confirm DIGEST`（填入刚才输出的校验值）；清单一旦变动即需重新审阅。

将目录交给继任者，并通过另一渠道核实校验值。继任者在全新安装且尚未邀请成员前运行 `swarm server inherit ./handover DIGEST`。新分区默认关闭自动化，旧记录保留在 `state/previous-DIGEST.json`（`previous/user` 为原主人），重新邀请成员并核实无误后再停用旧服务。

## 常见问题排查

| 现象 | 原因 | 处理方式 |
| --- | --- | --- |
| 断电后 `swarm up` 暂停 | 预留文件冲突或落盘记录落后于心跳 | 查看 `swarm server show`，移走冲突的 `state/spare`，核对回执后再 `swarm server rest --off` |
| `swarm update` 提示需加 `--all` | 同一 `SWARM_HOME` 下登记了多块看板 | 加上 `--all` 一同更新所有已登记看板 |
| 恢复后外部设备无法连接 | 恢复后安全门禁等待人工核对 | 核对设备与授权后运行 `swarm server access-review --approve` |
| 遥测接收端返回 `507` | 剩余磁盘触及 `diskMarks` 或库大小达到 `collectDisk` MiB | 清理磁盘空间或调高 `collectDisk` |

## 下一步

- **上一篇 / 下一篇：** [邀请同事](invite.zh-CN.md) / [编写自定义类型](types.zh-CN.md)。
- **架构原理：** [Wiki 第 8 章：长期运行](../wiki/08-running-for-months.zh-CN.md)介绍数据保留、磁盘压力与硬件故障。
- **排障手册：** [Wiki 第 11 章：出错时怎么办](../wiki/11-when-something-fails.zh-CN.md)与[错误码](../errors.md)。
