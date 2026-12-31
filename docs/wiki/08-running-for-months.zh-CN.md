# 8. 长期运行

[English](08-running-for-months.md) | 简体中文 | [全部章节](../README.zh-CN.md#wiki)

本章说明自动维护计划、看守进程恢复与回滚策略、容量规划、灾难恢复、离线签名更新、无中断迁移及时间快进演练。日常运维命令见[照看服务器](../guide/server.zh-CN.md)。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/diagrams/backup-zh-dark.svg">
    <img src="../assets/diagrams/backup-zh-light.svg" alt="凌晨四点备份的各步，按七秒的刻度画出。期间看板照常读写。过期记录分小批清理，无用文件删除，数据库在 0.8 秒内复制完毕。副本在独立目录演练恢复，核对全部文件并读取一条任务。确认无误后才保留新副本、删除最旧副本，并加密送往第二处再读回核验。任一步失败都丢弃新副本，保留旧副本。" width="100%">
  </picture><br>
  <em>备份必须经过隔离演练恢复并校验对象与任务读取后，才会替换旧快照。</em>
</p>

## 它自己照看什么

`modules/watch.mjs` 和 `modules/watch/maintenance.mjs` 调度六项定期维护任务并执行实时阈值检查：

| 检查 / 任务 | 周期 / 默认值 | 动作 |
| --- | --- | --- |
| `backup` | 每日 `04:00`（`backupAt`） | 复制数据库与引用对象，隔离演练恢复，保留最近 7 份日备和 4 份周日备；超过 `26` 小时未备份告警（`backupMaxAge`） |
| `clean` | 每日 `04:00` | 清理 400 天前的普通事件，永久保留投票、决定与权限变更 |
| `check` | 每日 `04:00` | 在子进程中执行 SQLite 完整性检查 |
| `public-probe` | 每 `10` 分钟（`probeEvery`） | 探测外部开放入口的连通性与证书剩余有效期 |
| `wal` | 每分钟 | 监控 WAL 文件膨胀（阈值 `256` 与 `512` MiB） |
| 磁盘余量（`diskMarks`） | 持续监控 | 低于 `20` GiB 告警，低于 `10` GiB 禁止新运行与上传，低于 `2` GiB 禁止成员写入 |
| `memory`（`memoryMost`） | 每分钟 | RSS 超过 `1024` MiB 时静默重启；一天内满 3 次记为故障 |
| 日志轮转 | 写入时 | `state/logs/hub.log` 满 `10` MiB 轮转，保留 `5` 份（`0700` 目录内 `0600` 权限） |

### 看守进程恢复策略

`core/keep-policy.mjs` 定义看守进程对卡死与崩溃的处理逻辑：

| 条件 | 阈值 | 看守动作 |
| --- | --- | --- |
| 服务无响应 | 每 10 秒探测，25 秒无答复 | 终止并重启调度服务 |
| 连续崩溃 | 10 分钟内 5 次（退避 `0`、`1`、`2`、`4` 秒） | 进入 `rest` 模式（仅可读、暂停新工作），直至 `swarm server rest --off` |
| 非安全步骤异常 | 10 分钟内崩溃 2 次 | 跳过该反应或步骤，安全关键模块绝不跳过 |
| 更新后异常 | 未达到就绪即退出，或 10 分钟内崩溃 3 次 | 自动回滚至上一版本（若旧版已撤回停用则停留在 `rest` 保护数据） |

安全关键模块（`rights`、`auth`、`guard`、`isolation`、`store`、`backup`、`restore`、`key`、`member`、`secret`、`watch` 等）永远不会被跳过。

用 `swarm set backupAt 5` 修改夜间备份时刻，用 `swarm setting list backup` 查看全部备份参数。

## 需要多大空间

| 规模 | 每日事件 / 消息 | 一年后数据库体积 | 一年后文件对象体积 |
| --- | --- | --- | --- |
| 1 人 | 5,000 / 500 | 0.8 GB | 1–2 GB |
| 10 人 | 20,000 / 3,000 | 3.4 GB | 5–15 GB |
| 30 人 | 100,000 / 20,000 | 18 GB | 20–60 GB |

数据按单行体积估算。由于同盘保留 7 份快照，请按数据库体积的 8 倍再加上对象体积预留空间。空闲 Agent 进程占用内存远高于调度服务：单个约 75–190 MB。

## 电脑坏了

使用异机备份和恢复密钥在新机器恢复：

```sh
export SWARM_ROOT="$HOME/swarm-restored"
swarm server backup-key --import
swarm server restore /Volumes/Backup/orbit-swarm/2026-12-31
swarm server access-review
swarm up
```

除非另有互联主机保存复制账本，否则备份时刻之后的写入会丢失。重新开放外部入口前，请用 `swarm server access-review --approve` 逐项复核设备与权限，防止备份后被移除的成员重新接入。若旧机器失窃，立即执行 `swarm server key --now` 作废其密钥。

若 Time Machine 恢复或磁盘镜像改变了文件标识导致 `swarm up` 提示存在副本，切勿同时启动两份看板。停止旧副本并将已验证备份恢复到空目录；单机镜像离线抢救步骤见[服务器指南](../guide/server.zh-CN.md)。在**待你处理**核查中断任务后再执行 `swarm task free`。

## 更新

系统绝不自动更新。每次升级都会校验签名、在所有看板的副本上试跑，再原子切换并保留旧版本供 10 分钟内自动回滚。运行 `swarm update --bundle ./offline` 可生成离线安装包，再用 `sh install.sh --from ./offline` 安装。

## 搬到更大的电脑

```sh
swarm server move studio
```

分区会按顺序迁往互联主机，期间工作不中断，旧地址保留转发信息。若主机受算力或内存瓶颈限制，可先将 Agent 执行迁移到成员机，让调度服务独占主机。

## 预演一次

执行 `swarm server try` 可在不改动线上数据的前提下演练备份校验。建议每年一次，仅凭离线保存的恢复密钥在干净硬件上恢复第二处备份。

在演示看板（`SWARM_DEMO=1`）上可用 `swarm demo clock +26h` 快进时钟。不加 `--jump` 时，夜间备份、过期清理与月度结算会按顺序执行且不误触发实时静默超时；加 `--jump` 可直接跃迁墙钟时间以演练时钟跳变。
