# 7. 成员与多台机器

[English](07-people-and-machines.md) | 简体中文 | [全部章节](../README.zh-CN.md#wiki)

本章说明 Orbit Swarm 的三种部署拓扑、五级分区权限、成员机器边界、多机账本复制与见证节点故障切换，以及对外入口控制。邀请操作步骤见[邀请协作者](../guide/invite.zh-CN.md)。

2026 年 12 月 31 日已在内网两台 Mac 上用脚本 Agent 实测双机复制：两机保持一致记录，断网一分钟期间各自继续写入并在重连后追平；主节点停止后由另一台接管并隔离返回的旧主；撤销成员分区权限后，该成员 Agent 在一秒内失去访问权。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/diagrams/reach-zh-dark.svg">
    <img src="../assets/diagrams/reach-zh-light.svg" alt="左：一台笔记本保存记录并运行自己的 Agent。中：一台 Mac mini 和一台笔记本各存完整记录，Mac mini 管 ferry 和 map 分区，笔记本管 app 分区，双方通过日志补齐。右：团队服务器独存记录，Mara 和 Theo 的笔记本只留自己的 Agent，手机用于查看与答复。" width="100%">
  </picture><br>
  <em>同一套程序支持三种拓扑，区别仅在于哪些机器保存完整数据库。</em>
</p>

| 拓扑 | 存放完整 `board.db` 的节点 | 适用场景 |
| --- | --- | --- |
| 单机 | 1 台笔记本或工作站 | 个人开发者与本地 Agent |
| 多机互联 | 2 台及以上主机（可选见证节点） | 常开主机与便携本按分区协作 |
| 团队服务 + 成员机 | 1 台中心服务（或复制集群） | 多人协作，密钥与对话留在各自电脑 |

## 分区与权限

项目按层级划分为分区，任务、Agent、消息和文件都归属于一个分区。授权默认向下继承到子分区，但带有 `--isolated` 的隔离分区必须单独授权。

```sh
swarm zone open harbour.signs "Signs on the map"
swarm zone open survey "Survey data" --isolated
swarm member grant mara lead --zone harbour
swarm member who harbour
```

`core/rights.mjs` 定义了五个递增权限级别（外加 `none`），高级别包含低级别全部权限：

| 级别 | 允许的操作 |
| --- | --- |
| `none` | 不可见；从列表、计数、检索与报错信息中彻底剔除 |
| `see` | 查看任务、消息、文件与进度统计 |
| `say` | 发送消息与答复 |
| `work` | 认领任务、使用工作树并提交依据 |
| `lead` | 规划、调度、处理分区决策与撤回 |
| `admin` | 修改分区配置、代码库绑定与成员授权 |

任何 Agent 的权限都不会高于其所属成员。

## 成员的电脑

成员运行同一个程序（若同机另有个人看板，需指定独立的 `SWARM_ROOT`）。数据按归属严格隔离：

| 保存在成员本机 | 保存在调度服务 |
| --- | --- |
| 设备密钥、模型 API 密钥、Agent 对话转录、任务工作树 | 看板数据库、任务图、分区资料库与共享回执 |

退出或被移除后，依次执行 `swarm down` 和 `swarm server leave` 即可干净解绑看板，同时保留本地 Agent 配置。成员可用 `swarm member budget '$20'` 单独设定个人日预算，与看板级 `dayBudget` 并行生效。

成员可将 Agent、账户或机器在金额与时段上限内借出。`--yes` 用于确认已阅读服务商条款（部分订阅禁止共享）：

```sh
swarm share add mini/codex @harbour/* --most '$5' --hours 09:00-18:00 --yes
swarm share list
```

断线期间，本地 Agent 继续推进手头工作，外发写操作暂存并在重连后幂等补发。若离线期间任务已被改派，返回的结果会并排保留并通知双方。

## 自己的第二台电脑

两台及以上自有主机可以各自保存完整记录。每个分区同一时刻只有一个写入主机，主机间通过日志复制保持一致（Git bundle v2 传输上限为 `50 MiB`，且在发送前扫描密钥）。

```sh
# on the computer that is always on
swarm link init studio --bind 192.168.1.20 --port 4545

# on the notebook
swarm link init laptop --lead studio
```

```text
studio=ddfe94430455… 192.168.1.20:4545
laptop=2c291df74b9c…
```

交换配对码，并为拨号端提供监听地址：

```sh
# on the computer that is always on
swarm link add laptop=2c291df74b9c…

# on the notebook
swarm link add studio=ddfe94430455… --at 192.168.1.20:4545
```

```text
listening for laptop
linked to studio
```

用 `swarm link show` 查看复制状态，用 `swarm zone move harbour --home laptop` 转移分区写入权。

| 集群规模 | 故障切换方式 | 仲裁与见证机制 |
| --- | --- | --- |
| 2 台主机 | 人工接管（`swarm lead take`） | 断连时无法区分对端宕机与网络分区，避免脑裂 |
| 3 票及以上（含见证节点） | 自动选举 | 轻量见证节点使用 AES-256-GCM（12 字节 IV、16 字节标签）封存选票，不保存完整看板 |

## 给别人开的门

系统默认不开放外部入口。`swarm public on` 仅为受邀设备打开监听端口，`swarm public off` 立即关闭所有外部入口。

| 参数 | 作用 | 安全说明 |
| --- | --- | --- |
| `--from-header cf-connecting-ip` | 在本地回环隧道（如 Cloudflare Tunnel）后读取访客真实 IP | 避免所有外部客户端共享 `127.0.0.1` 触发同一 `429` 限流 |
| `--pages` | 允许受邀成员用浏览器访问网页 | 要求 `wss:`；`swarm open --phone` 生成的登录码单次有效、5 分钟过期 |
| `--guests` | 允许无账户只读访问 | 要求 `wss:` 并显式执行 `swarm member grant guest see --zone harbour`；排除隔离分区、未授权分区、全局消息、通知、费用、密钥与写操作 |
